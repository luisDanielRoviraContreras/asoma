//! La llamada: quién está sentado, qué se ha escrito y a quién va cada mensaje.
//! Aquí no hay red. `web.rs` trae y lleva los mensajes.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::mpsc;

use crate::own::Own;

/// Personas a la vez. Con más, cada una tendría que subir su vídeo demasiadas veces. La página lleva el mismo número en
/// `protocol.ts`.
pub const SEATS: usize = 4;
/// Personas que pueden estar pidiendo entrar a la vez.
const ASKING: usize = 6;
/// Quien se queda sin conexión conserva su sitio este rato. Da tiempo a que el túnel se rehaga solo.
const GRACE: Duration = Duration::from_secs(45);
const CONNECTIONS: usize = 64;
const CHAT_KEPT: usize = 300;
const NAME_MAX: usize = 32;
const TEXT_MAX: usize = 4000;
const FILE_NAME_MAX: usize = 160;

pub type ConnId = u64;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Media {
    pub mic: bool,
    pub cam: bool,
    pub screen: bool,
    /// Está grabando la llamada: los demás tienen que saberlo.
    #[serde(default)]
    pub rec: bool,
    /// Y es solo para tomar notas.
    #[serde(default)]
    pub notes: bool,
}

/// Servidores que usa el navegador para encontrar el camino directo entre dos personas.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Ice {
    pub urls: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credential: Option<String>,
}

impl Ice {
    pub fn stun() -> Self {
        Ice {
            urls: vec!["stun:stun.cloudflare.com:3478".into(), "stun:stun.l.google.com:19302".into()],
            username: None,
            credential: None,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Person {
    pub id: String,
    pub name: String,
    pub host: bool,
    /// Orden de llegada. Entre dos, quien llegó después abre la conexión de vídeo.
    pub order: u32,
    /// Cambia cuando la persona recarga la página: su vídeo hay que montarlo de nuevo.
    pub session: String,
    pub media: Media,
    pub away: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct Line {
    pub id: u64,
    pub from: String,
    pub name: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<Attached>,
    /// Milisegundos desde 1970.
    pub at: u64,
}

/// La ficha de un archivo que alguien ofrece en el chat. Por aquí solo pasa esto: lo que lleva dentro va directo de una
/// persona a otra.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Attached {
    pub id: String,
    pub name: String,
    pub size: u64,
    #[serde(rename = "type")]
    pub kind: String,
    /// Lo que mide, si es una imagen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub w: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h: Option<u32>,
}

impl Attached {
    fn clean(self) -> Option<Self> {
        let short = |text: String, max| text.chars().take(max).collect::<String>();
        let id: String = self.id.chars().filter(char::is_ascii_alphanumeric).take(40).collect();
        let kind = short(self.kind, 100).chars().filter(|c| c.is_ascii_graphic()).collect();
        (!id.is_empty()).then(|| Attached { id, name: file_name(&self.name), kind, ..self })
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "t", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum FromClient {
    /// Mirar desde la puerta, sin entrar.
    Look {
        room: String,
        /// La página está a la vista: hay alguien esperando, no una pestaña olvidada.
        #[serde(default)]
        here: bool,
    },
    Join {
        room: String,
        name: String,
        session: String,
        media: Media,
        /// Para volver al mismo sitio tras un corte.
        key: Option<String>,
        /// Solo la tiene la app de quien crea la llamada.
        host_key: Option<String>,
        /// La llamada en la que ya se estaba. Con link fijo, el mismo código sirve para la siguiente.
        call: Option<String>,
    },
    State { media: Media },
    Signal { to: String, data: Value },
    Chat {
        text: String,
        file: Option<Attached>,
    },
    /// Alguien se ha quedado sin servidor, pero su vídeo sigue llegando.
    Sees { id: String },
    /// Quien invita contesta a quien quiere entrar.
    Admit { id: String, ok: bool },
    /// Quien invita saca a alguien de la llamada.
    Expel { id: String },
    Ping,
    Leave,
    End,
}

#[derive(Serialize)]
#[serde(tag = "t", rename_all = "kebab-case", rename_all_fields = "camelCase")]
enum ToClient<'a> {
    Room { state: Door, host: &'a str, people: Vec<&'a str> },
    Welcome { id: &'a str, key: &'a str, call: &'a str, people: Vec<&'a Person>, chat: &'a VecDeque<Line>, ice: &'a [Ice], lasted: Option<u64> },
    Joined { person: &'a Person, lasted: Option<u64> },
    Back { person: &'a Person },
    Away { id: &'a str },
    Left { id: &'a str },
    State { id: &'a str, media: Media },
    Signal { from: &'a str, data: &'a Value },
    Chat { line: &'a Line },
    Ice { ice: &'a [Ice] },
    /// A quien quiere entrar: se le ha preguntado a quien invita.
    Asking,
    /// A quien invita: alguien quiere entrar, y ya no.
    Knock { id: &'a str, name: &'a str },
    Unknock { id: &'a str },
    Denied { why: Door },
    /// `again`: el link sirve también para la próxima.
    Ended { again: bool },
    Pong,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Door {
    Open,
    Full,
    /// El link vale, pero ahora mismo no hay llamada.
    Waiting,
    Gone,
    /// Quien invita no le ha dejado entrar.
    No,
    /// Quien invita le ha sacado.
    Out,
}

struct Conn {
    tx: mpsc::Sender<String>,
    /// La dirección por la que ha llegado.
    host: String,
    /// El código del link que mira desde la puerta.
    looking: Option<String>,
    here: bool,
    /// Ha pedido entrar y espera a que le contesten.
    asking: Option<Knock>,
    seat: Option<String>,
}

/// Alguien que quiere entrar.
struct Knock {
    id: String,
    name: String,
    session: String,
    media: Media,
}

struct Seat {
    person: Person,
    key: String,
    conn: Option<ConnId>,
    gone: Option<Instant>,
}

struct Room {
    id: String,
    /// Distingue esta llamada de otra con el mismo código.
    call: String,
    host_key: String,
    host_name: String,
    /// Antes de dejar entrar a alguien se pregunta a quien invita.
    ask: bool,
    /// Las llaves de quienes salieron por su cuenta: si vuelven, pasan sin preguntar.
    passes: HashSet<String>,
    seats: Vec<Seat>,
    chat: VecDeque<Line>,
    next_order: u32,
    next_line: u64,
    /// Cuándo hubo por primera vez dos personas.
    began: Option<u64>,
    ice_host: Vec<Ice>,
    ice_guest: Vec<Ice>,
}

#[derive(Default)]
struct Inner {
    room: Option<Room>,
    /// El link fijo. Existe aunque no haya llamada: quien llega antes de tiempo espera en la puerta.
    standing: Option<Own>,
    conns: HashMap<ConnId, Conn>,
    next_conn: ConnId,
}

#[derive(Default)]
pub struct Calls(Mutex<Inner>);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub room: String,
    pub host_key: String,
}

impl Calls {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        // Un pánico en otro hilo no debe dejar la llamada bloqueada.
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Pone, cambia o quita el link fijo. Quien mirara el anterior se entera.
    pub fn stand(&self, link: Option<Own>) {
        let mut inner = self.lock();
        inner.standing = link.map(|own| Own { name: host_name(&own.name), ..own });
        inner.tell_door();
    }

    /// Cuántas personas esperan en la puerta del link fijo a que haya llamada.
    pub fn waiting(&self) -> usize {
        let inner = self.lock();
        if inner.room.is_some() {
            return 0;
        }
        inner.conns.values().filter(|c| c.here && c.looking.is_some()).count()
    }

    /// Crea la llamada. Si había otra, termina. Con `ask`, nadie entra sin permiso. Solo se llama desde la app, nunca
    /// desde la red.
    pub fn open(&self, host: &str, ask: bool) -> Opened {
        let mut inner = self.lock();
        inner.end();
        let room = Room {
            id: inner.standing.as_ref().map_or_else(room_id, |s| s.room.clone()),
            call: secret()[..10].into(),
            host_key: secret(),
            host_name: host_name(host),
            ask,
            passes: HashSet::new(),
            seats: Vec::new(),
            chat: VecDeque::new(),
            next_order: 1,
            next_line: 1,
            began: None,
            ice_host: vec![Ice::stun()],
            ice_guest: vec![Ice::stun()],
        };
        let opened = Opened { room: room.id.clone(), host_key: room.host_key.clone() };
        inner.room = Some(room);
        inner.tell_door();
        opened
    }

    /// El código de la llamada que hay y una llave para que alguien entre en ella una vez sin que se pregunte.
    pub fn pass(&self) -> Option<(String, String)> {
        let mut inner = self.lock();
        let room = inner.room.as_mut()?;
        let key = secret();
        room.passes.insert(key.clone());
        Some((room.id.clone(), key))
    }

    pub fn close(&self) {
        self.lock().end();
    }

    /// Nombre de quien invita, para la vista previa del link en WhatsApp y demás.
    pub fn host_of(&self, room: &str) -> Option<String> {
        let inner = self.lock();
        let now = inner.room.as_ref().filter(|r| r.id == room).map(|r| &r.host_name);
        now.or_else(|| inner.standing.as_ref().filter(|s| s.room == room).map(|s| &s.name)).cloned()
    }

    /// Cambia los servidores de conexión de la llamada y avisa a quien ya está dentro.
    pub fn set_ice(&self, room: &str, host: Vec<Ice>, guest: Vec<Ice>) {
        let mut inner = self.lock();
        let Some(r) = inner.room.as_mut().filter(|r| r.id == room) else { return };
        r.ice_host = host;
        r.ice_guest = guest;
        let targets: Vec<(ConnId, bool)> = r.seats.iter().filter_map(|s| Some((s.conn?, s.person.host))).collect();
        for (conn, host) in targets {
            let Some(r) = inner.room.as_ref() else { return };
            let msg = json(&ToClient::Ice { ice: r.ice(host) });
            inner.push(conn, msg);
        }
    }

    pub fn connect(&self, tx: mpsc::Sender<String>, host: &str) -> Option<ConnId> {
        let mut inner = self.lock();
        if inner.conns.len() >= CONNECTIONS {
            return None;
        }
        inner.next_conn += 1;
        let id = inner.next_conn;
        inner.conns.insert(id, Conn { tx, host: host.into(), looking: None, here: false, asking: None, seat: None });
        Some(id)
    }

    pub fn disconnect(&self, conn: ConnId) {
        self.lock().drop_conn(conn);
    }

    /// Si está dentro o ha enseñado un link que vale. El fijo se puede visitar a cualquier hora: quien no traiga el
    /// código no debe quedarse ocupando una conexión.
    pub fn knows(&self, conn: ConnId) -> bool {
        self.lock().conns.get(&conn).is_some_and(|c| c.seat.is_some() || c.looking.is_some())
    }

    /// Libera el sitio de quien no ha vuelto a tiempo.
    pub fn sweep(&self) {
        let mut inner = self.lock();
        let Some(room) = inner.room.as_ref() else { return };
        let late: Vec<String> = room
            .seats
            .iter()
            .filter(|s| s.gone.is_some_and(|at| at.elapsed() >= GRACE))
            .map(|s| s.person.id.clone())
            .collect();
        for id in late {
            inner.free(&id);
        }
    }

    pub fn handle(&self, conn: ConnId, msg: FromClient) {
        let mut inner = self.lock();
        match msg {
            FromClient::Ping => inner.push(conn, json(&ToClient::Pong)),
            FromClient::Look { room, here } => inner.look(conn, &room, here),
            FromClient::Join { room, name, session, media, key, host_key, call } => {
                inner.join(conn, &room, &name, session, media, key, host_key, call)
            }
            FromClient::State { media } => {
                let Some(id) = inner.seat_of(conn) else { return };
                let Some(seat) = inner.seat_mut(&id) else { return };
                if seat.person.media != media {
                    seat.person.media = media;
                    inner.tell_others(&id, json(&ToClient::State { id: &id, media }));
                }
            }
            FromClient::Signal { to, data } => {
                let Some(from) = inner.seat_of(conn) else { return };
                let target = inner.seat_mut(&to).and_then(|s| s.conn);
                if let Some(target) = target.filter(|_| to != from) {
                    inner.push(target, json(&ToClient::Signal { from: &from, data: &data }));
                }
            }
            FromClient::Chat { text, file } => inner.chat(conn, &text, file.and_then(Attached::clean)),
            FromClient::Sees { id } => {
                let inside = inner.seat_of(conn).is_some();
                if let Some(seat) = inner.seat_mut(&id).filter(|s| inside && s.gone.is_some()) {
                    seat.gone = Some(Instant::now());
                }
            }
            FromClient::Admit { id, ok } => {
                if inner.hosts(conn) {
                    inner.answer(&id, ok);
                }
            }
            FromClient::Expel { id } => {
                if inner.hosts(conn) {
                    inner.expel(&id);
                }
            }
            FromClient::Leave => match inner.seat_of(conn) {
                Some(id) => inner.free(&id),
                None => inner.give_up(conn),
            },
            FromClient::End => {
                if inner.hosts(conn) {
                    inner.end();
                }
            }
        }
    }
}

impl Room {
    fn ice(&self, host: bool) -> &[Ice] {
        if host { &self.ice_host } else { &self.ice_guest }
    }

    /// Milisegundos de llamada. No se manda la hora: el reloj del invitado puede ir a otra.
    fn lasted(&self) -> Option<u64> {
        self.began.map(|at| now().saturating_sub(at))
    }

    fn door(&self) -> String {
        json(&ToClient::Room {
            state: if self.seats.len() >= SEATS { Door::Full } else { Door::Open },
            host: &self.host_name,
            people: self.seats.iter().map(|s| s.person.name.as_str()).collect(),
        })
    }
}

impl Inner {
    /// Manda sin esperar. Quien no da abasto se desconecta: volverá a entrar en su sitio.
    fn push(&mut self, conn: ConnId, msg: String) {
        let full = self.conns.get(&conn).is_some_and(|c| c.tx.try_send(msg).is_err());
        if full {
            self.drop_conn(conn);
        }
    }

    fn seat_of(&self, conn: ConnId) -> Option<String> {
        self.conns.get(&conn)?.seat.clone()
    }

    fn seat_mut(&mut self, id: &str) -> Option<&mut Seat> {
        self.room.as_mut()?.seats.iter_mut().find(|s| s.person.id == id)
    }

    /// Por esa conexión habla quien creó la llamada.
    fn hosts(&mut self, conn: ConnId) -> bool {
        self.seat_of(conn).and_then(|id| self.seat_mut(&id)).is_some_and(|s| s.person.host)
    }

    fn tell_host(&mut self, msg: String) {
        let host = self.room.as_ref().and_then(|r| r.seats.iter().find(|s| s.person.host)?.conn);
        if let Some(host) = host {
            self.push(host, msg);
        }
    }

    fn tell_others(&mut self, except: &str, msg: String) {
        let Some(room) = self.room.as_ref() else { return };
        let conns: Vec<ConnId> = room.seats.iter().filter(|s| s.person.id != except).filter_map(|s| s.conn).collect();
        for c in conns {
            self.push(c, msg.clone());
        }
    }

    /// El link fijo, si es por el que ha llegado. Con ese mismo código, una dirección de repuesto dura una llamada.
    fn lasting(&self, conn: ConnId, room: &str) -> Option<&Own> {
        let host = &self.conns.get(&conn)?.host;
        self.standing.as_ref().filter(|own| own.room == room && own.host == *host)
    }

    /// Lo que se ve desde la puerta del link `room`, si ese link vale.
    fn door(&self, conn: ConnId, room: &str) -> Option<String> {
        if let Some(r) = self.room.as_ref().filter(|r| r.id == room) {
            return Some(r.door());
        }
        let own = self.lasting(conn, room)?;
        Some(json(&ToClient::Room { state: Door::Waiting, host: &own.name, people: Vec::new() }))
    }

    /// Pone al día a quien mira desde la puerta.
    fn tell_door(&mut self) {
        let looking: Vec<(ConnId, String)> = self.conns.iter().filter_map(|(id, c)| Some((*id, c.looking.clone()?))).collect();
        for (conn, room) in looking {
            self.show_door(conn, &room);
        }
    }

    fn look(&mut self, conn: ConnId, room: &str, here: bool) {
        if let Some(c) = self.conns.get_mut(&conn).filter(|c| c.seat.is_none()) {
            c.here = here;
            self.show_door(conn, room);
        }
    }

    fn show_door(&mut self, conn: ConnId, room: &str) {
        let door = self.door(conn, room);
        if let Some(c) = self.conns.get_mut(&conn) {
            c.looking = door.is_some().then(|| room.into());
        }
        self.push(conn, door.unwrap_or_else(|| json(&ToClient::Denied { why: Door::Gone })));
    }

    #[allow(clippy::too_many_arguments)]
    fn join(
        &mut self,
        conn: ConnId,
        room: &str,
        name: &str,
        session: String,
        media: Media,
        key: Option<String>,
        host_key: Option<String>,
        call: Option<String>,
    ) {
        if self.seat_of(conn).is_some() {
            return;
        }
        // Volver a la llamada en la que se estaba no puede meter a nadie, con la cámara encendida, en la siguiente.
        let same = |r: &Room| r.id == room && call.as_ref().is_none_or(|c| *c == r.call);
        let Some(r) = self.room.as_mut().filter(|r| same(r)) else {
            return self.look(conn, room, true);
        };
        let session: String = session.chars().take(40).collect();
        let host = host_key.is_some_and(|k| k == r.host_key);
        // Vuelve a su sitio con su llave. Quien invita siempre recupera el suyo.
        let back = r.seats.iter_mut().find(|s| key.as_deref() == Some(s.key.as_str()) || (host && s.person.host));
        if let Some(seat) = back {
            let stale = seat.conn.replace(conn);
            seat.gone = None;
            seat.person = Person { away: false, session, media, ..seat.person.clone() };
            let id = seat.person.id.clone();
            if let Some(old) = stale {
                self.conns.remove(&old);
            }
            return self.settle(conn, &id, true);
        }
        if r.seats.len() >= SEATS {
            self.push(conn, json(&ToClient::Denied { why: Door::Full }));
            return self.look(conn, room, true);
        }
        // La página no deja entrar sin nombre. Si alguien se la salta, se queda en la puerta.
        let Some(name) = clean_name(name) else { return self.look(conn, room, true) };
        let pass = key.filter(|k| r.passes.remove(k));
        if r.ask && !host && pass.is_none() {
            return self.knock(conn, room, Knock { id: secret()[..10].into(), name, session, media });
        }
        self.seat(conn, &name, session, media, host, pass);
    }

    /// Le da un sitio a alguien que acaba de llegar. Con `pass`, la llave que ya tenía.
    fn seat(&mut self, conn: ConnId, name: &str, session: String, media: Media, host: bool, pass: Option<String>) {
        let Some(r) = self.room.as_mut() else { return };
        let name = free_name(name, &r.seats);
        if host {
            r.host_name = name.clone();
        }
        let person = Person { id: secret()[..10].into(), name, host, order: r.next_order, session, media, away: false };
        r.next_order += 1;
        let id = person.id.clone();
        r.seats.push(Seat { person, key: pass.unwrap_or_else(secret), conn: Some(conn), gone: None });
        if r.seats.len() == 2 && r.began.is_none() {
            r.began = Some(now());
        }
        self.settle(conn, &id, false);
    }

    /// Ya está dentro: se le cuenta cómo va todo, y a los demás, que ha llegado o que ha vuelto.
    fn settle(&mut self, conn: ConnId, id: &str, back: bool) {
        if let Some(c) = self.conns.get_mut(&conn) {
            c.looking = None;
            c.seat = Some(id.into());
        }
        let Some(r) = self.room.as_ref() else { return };
        let Some(seat) = r.seats.iter().find(|s| s.person.id == id) else { return };
        let welcome = json(&ToClient::Welcome {
            id,
            key: &seat.key,
            call: &r.call,
            people: r.seats.iter().map(|s| &s.person).collect(),
            chat: &r.chat,
            ice: r.ice(seat.person.host),
            lasted: r.lasted(),
        });
        let news = match back {
            true => json(&ToClient::Back { person: &seat.person }),
            false => json(&ToClient::Joined { person: &seat.person, lasted: r.lasted() }),
        };
        let host = seat.person.host;
        self.push(conn, welcome);
        self.tell_others(id, news);
        self.tell_door();
        if host {
            let asking: Vec<String> = self.conns.values().filter_map(|c| c.asking.as_ref()).map(Knock::news).collect();
            for news in asking {
                self.push(conn, news);
            }
        }
    }

    /* Pedir permiso para entrar */

    fn knock(&mut self, conn: ConnId, room: &str, who: Knock) {
        // Muchas a la vez no son personas.
        if self.conns.values().filter(|c| c.asking.is_some()).count() >= ASKING {
            return self.look(conn, room, true);
        }
        self.give_up(conn);
        let news = who.news();
        if let Some(c) = self.conns.get_mut(&conn) {
            // Sigue mirando desde la puerta: así se entera si la llamada termina.
            c.looking = Some(room.into());
            c.asking = Some(who);
        }
        self.push(conn, json(&ToClient::Asking));
        self.tell_host(news);
    }

    /// Ya no quiere entrar, o se ha ido.
    fn give_up(&mut self, conn: ConnId) {
        if let Some(who) = self.conns.get_mut(&conn).and_then(|c| c.asking.take()) {
            self.tell_host(json(&ToClient::Unknock { id: &who.id }));
        }
    }

    fn answer(&mut self, id: &str, ok: bool) {
        let asked = |c: &Conn| c.asking.as_ref().is_some_and(|k| k.id == id);
        let Some(conn) = self.conns.iter().find(|(_, c)| asked(c)).map(|(conn, _)| *conn) else { return };
        let Some(who) = self.conns.get_mut(&conn).and_then(|c| c.asking.take()) else { return };
        if !ok {
            return self.push(conn, json(&ToClient::Denied { why: Door::No }));
        }
        if self.room.as_ref().is_some_and(|r| r.seats.len() >= SEATS) {
            self.push(conn, json(&ToClient::Denied { why: Door::Full }));
            return self.tell_door();
        }
        self.seat(conn, &who.name, who.session, who.media, false, None);
    }

    /// Fuera, y para volver tendrá que pedirlo, aunque en esta llamada no se preguntara.
    fn expel(&mut self, id: &str) {
        let Some(seat) = self.seat_mut(id).filter(|s| !s.person.host) else { return };
        let (conn, key) = (seat.conn, seat.key.clone());
        self.free(id);
        if let Some(r) = self.room.as_mut() {
            r.passes.remove(&key);
            r.ask = true;
        }
        if let Some(conn) = conn {
            self.push(conn, json(&ToClient::Denied { why: Door::Out }));
        }
    }

    fn chat(&mut self, conn: ConnId, text: &str, file: Option<Attached>) {
        let Some(id) = self.seat_of(conn) else { return };
        let text: String = text.trim().chars().take(TEXT_MAX).collect();
        let Some(room) = self.room.as_mut().filter(|_| !text.is_empty() || file.is_some()) else { return };
        let Some(name) = room.seats.iter().find(|s| s.person.id == id).map(|s| s.person.name.clone()) else { return };
        let line = Line { id: room.next_line, from: id, name, text, file, at: now() };
        room.next_line += 1;
        let msg = json(&ToClient::Chat { line: &line });
        room.chat.push_back(line);
        if room.chat.len() > CHAT_KEPT {
            room.chat.pop_front();
        }
        // También a quien lo escribió: así todos ven el mismo orden.
        self.tell_others("", msg);
    }

    fn drop_conn(&mut self, conn: ConnId) {
        self.give_up(conn);
        let Some(id) = self.conns.remove(&conn).and_then(|c| c.seat) else { return };
        let Some(seat) = self.seat_mut(&id).filter(|s| s.conn == Some(conn)) else { return };
        seat.conn = None;
        seat.gone = Some(Instant::now());
        seat.person.away = true;
        self.tell_others(&id, json(&ToClient::Away { id: &id }));
    }

    fn free(&mut self, id: &str) {
        let Some(room) = self.room.as_mut() else { return };
        let Some(i) = room.seats.iter().position(|s| s.person.id == id) else { return };
        let seat = room.seats.remove(i);
        room.passes.insert(seat.key);
        if let Some(c) = seat.conn.and_then(|c| self.conns.get_mut(&c)) {
            c.seat = None;
        }
        self.tell_others(id, json(&ToClient::Left { id }));
        self.tell_door();
    }

    fn end(&mut self) {
        let Some(room) = self.room.take() else { return };
        for c in self.conns.values_mut() {
            c.asking = None;
        }
        for conn in room.seats.iter().filter_map(|s| s.conn) {
            let again = self.lasting(conn, &room.id).is_some();
            if let Some(c) = self.conns.get_mut(&conn) {
                c.seat = None;
                let _ = c.tx.try_send(json(&ToClient::Ended { again }));
            }
        }
        self.tell_door();
    }
}

impl Knock {
    fn news(&self) -> String {
        json(&ToClient::Knock { id: &self.id, name: &self.name })
    }
}

fn json(msg: &ToClient) -> String {
    serde_json::to_string(msg).unwrap_or_default()
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or_default()
}

/// El nombre sin espacios de más ni caracteres raros, si queda algo.
pub fn clean_name(name: &str) -> Option<String> {
    let name: String = name.chars().filter(|c| !c.is_control()).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
    let name: String = name.chars().take(NAME_MAX).collect();
    (!name.is_empty()).then_some(name)
}

/// El nombre de un archivo sin carpetas ni caracteres que engañen: hay uno invisible que da la vuelta al texto, y con él
/// un programa puede parecer una foto.
pub fn file_name(name: &str) -> String {
    let bad = |c: char| c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || matches!(c as u32, 0x200B..=0x200F | 0x202A..=0x202E | 0x2066..=0x2069);
    let name: String = name.chars().map(|c| if bad(c) { ' ' } else { c }).collect();
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let name = name.trim_matches(['.', ' ']);
    let long = name.chars().count();
    if long <= FILE_NAME_MAX {
        return if name.is_empty() { "archivo".into() } else { name.into() };
    }
    // Se acorta por en medio: lo del final dice qué es.
    let (start, end): (String, String) = (name.chars().take(FILE_NAME_MAX - 21).collect(), name.chars().skip(long - 20).collect());
    format!("{start}…{end}")
}

/// El link fijo se puede conectar antes de decir cómo se llama uno.
fn host_name(name: &str) -> String {
    clean_name(name).unwrap_or_else(|| "Quien te invitó".into())
}

/// Dos personas con el mismo nombre no se distinguen en el chat.
fn free_name(name: &str, seats: &[Seat]) -> String {
    let taken = |n: &str| seats.iter().any(|s| s.person.name.eq_ignore_ascii_case(n));
    if !taken(name) {
        return name.into();
    }
    (2..).map(|n| format!("{name} {n}")).find(|n| !taken(n)).unwrap_or_else(|| name.into())
}

fn random(letters: &[u8], len: usize) -> String {
    let mut rng = rand::rng();
    (0..len).map(|_| letters[rng.random_range(0..letters.len())] as char).collect()
}

/// Como «kxr-bqnt-wde»: corto para dictarlo, imposible de adivinar (24^10).
pub fn room_id() -> String {
    const LETTERS: &[u8] = b"abcdefghjkmnpqrstuvwxyz";
    [3, 4, 3].map(|n| random(LETTERS, n)).join("-")
}

pub fn secret() -> String {
    random(b"ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789", 32)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::mpsc::Receiver;

    struct Client<'a> {
        calls: &'a Calls,
        conn: ConnId,
        rx: Receiver<String>,
    }

    const FIXED: &str = "llamadas.midominio.com";

    fn own(room: &str) -> Option<Own> {
        Some(Own { host: FIXED.into(), room: room.into(), on: true, name: "Nico".into() })
    }

    impl<'a> Client<'a> {
        fn new(calls: &'a Calls) -> Self {
            let (tx, rx) = mpsc::channel(64);
            Client { calls, conn: calls.connect(tx, FIXED).unwrap(), rx }
        }
        fn say(&self, msg: Value) {
            self.calls.handle(self.conn, serde_json::from_value(msg).unwrap());
        }
        fn join(calls: &'a Calls, room: &str, name: &str, extra: Value) -> (Self, Value) {
            let mut c = Client::new(calls);
            let mut msg = serde_json::json!({ "t": "join", "room": room, "name": name, "session": "s1",
                "media": { "mic": true, "cam": true, "screen": false } });
            msg.as_object_mut().unwrap().extend(extra.as_object().cloned().unwrap_or_default());
            c.say(msg);
            let first = c.next();
            (c, first)
        }
        fn next(&mut self) -> Value {
            serde_json::from_str(&self.rx.try_recv().expect("esperaba un mensaje")).unwrap()
        }
        fn quiet(&mut self) -> bool {
            self.rx.try_recv().is_err()
        }
    }

    fn none() -> Value {
        serde_json::json!({})
    }

    #[test]
    fn con_un_pase_se_entra_sin_preguntar_una_vez() {
        let calls = Calls::default();
        assert!(calls.pass().is_none(), "sin llamada no hay pase");
        let o = calls.open("Nico", true);
        let _nico = Client::join(&calls, &o.room, "Nico", serde_json::json!({ "hostKey": o.host_key }));
        let (room, pass) = calls.pass().unwrap();
        assert_eq!(room, o.room);
        assert_eq!(Client::join(&calls, &room, "Ana", serde_json::json!({ "key": pass })).1["t"], "welcome");
        assert_eq!(Client::join(&calls, &room, "Eva", serde_json::json!({ "key": "otra" })).1["t"], "asking");
    }

    #[test]
    fn cuatro_caben_y_el_quinto_no() {
        let calls = Calls::default();
        let o = calls.open("Nico", false);
        let (mut nico, w) = Client::join(&calls, &o.room, "Nico", serde_json::json!({ "hostKey": o.host_key }));
        assert_eq!(w["t"], "welcome");
        assert_eq!(w["people"][0]["host"], true);
        let (_ana, w) = Client::join(&calls, &o.room, "Ana", none());
        assert_eq!(w["people"].as_array().unwrap().len(), 2);
        assert_eq!(w["people"][1]["host"], false);
        assert!(w["lasted"].as_u64().is_some_and(|ms| ms < 1000), "la llamada empieza al ser dos");
        assert_eq!(nico.next()["person"]["name"], "Ana");
        let (_otra, w) = Client::join(&calls, &o.room, "ana", none());
        assert_eq!(w["people"][2]["name"], "ana 2");
        let (_eva, w) = Client::join(&calls, &o.room, "Eva", none());
        assert_eq!(w["people"].as_array().unwrap().len(), SEATS);
        let (mut quinto, w) = Client::join(&calls, &o.room, "Sam", none());
        assert_eq!((w["t"].as_str(), w["why"].as_str()), (Some("denied"), Some("full")));
        assert_eq!(quinto.next()["state"], "full");
        nico.say(serde_json::json!({ "t": "leave" }));
        assert_eq!(quinto.next()["state"], "open", "se entera de que ya hay sitio");
    }

    #[test]
    fn la_pagina_cuenta_los_mismos_sitios() {
        assert!(include_str!("../../src/lib/protocol.ts").contains(&format!("export const SEATS = {SEATS}\n")));
    }

    #[test]
    fn con_permiso_se_espera_en_la_puerta_a_que_contesten() {
        let calls = Calls::default();
        let o = calls.open("Nico", true);
        let (mut nico, w) = Client::join(&calls, &o.room, "Nico", serde_json::json!({ "hostKey": o.host_key }));
        assert_eq!(w["t"], "welcome", "a quien invita no se le pregunta");
        let (mut ana, w) = Client::join(&calls, &o.room, "Ana", none());
        assert_eq!(w["t"], "asking");
        assert!(calls.knows(ana.conn), "esperar no es estorbar");
        let knock = nico.next();
        assert_eq!((knock["t"].as_str(), knock["name"].as_str()), (Some("knock"), Some("Ana")));
        ana.say(serde_json::json!({ "t": "chat", "text": "¿hola?" }));
        ana.say(serde_json::json!({ "t": "admit", "id": knock["id"], "ok": true }));
        assert!(nico.quiet() && ana.quiet(), "nadie se deja entrar a sí mismo ni habla desde fuera");
        nico.say(serde_json::json!({ "t": "admit", "id": knock["id"], "ok": true }));
        let dentro = ana.next();
        assert_eq!((dentro["t"].as_str(), dentro["people"].as_array().unwrap().len()), (Some("welcome"), 2));
        assert_eq!(nico.next()["person"]["name"], "Ana");

        let (mut eva, _) = Client::join(&calls, &o.room, "Eva", none());
        let id = nico.next()["id"].clone();
        nico.say(serde_json::json!({ "t": "admit", "id": id, "ok": false }));
        assert_eq!(eva.next()["why"], "no");
        let (sam, _) = Client::join(&calls, &o.room, "Sam", none());
        let id = nico.next()["id"].clone();
        sam.say(serde_json::json!({ "t": "leave" }));
        let ido = nico.next();
        assert_eq!((ido["t"].as_str(), &ido["id"]), (Some("unknock"), &id), "quien se cansa de esperar deja de pedirlo");
    }

    #[test]
    fn quien_ya_estuvo_no_vuelve_a_pedir_permiso_salvo_que_le_echaran() {
        let calls = Calls::default();
        let o = calls.open("Nico", true);
        let (mut nico, _) = Client::join(&calls, &o.room, "Nico", serde_json::json!({ "hostKey": o.host_key }));
        let (mut ana, _) = Client::join(&calls, &o.room, "Ana", none());
        let id = nico.next()["id"].clone();
        nico.say(serde_json::json!({ "t": "admit", "id": id, "ok": true }));
        let w = ana.next();
        nico.next();
        ana.say(serde_json::json!({ "t": "leave" }));
        nico.next();
        let (ana, w) = Client::join(&calls, &o.room, "Ana", serde_json::json!({ "key": w["key"] }));
        assert_eq!(w["t"], "welcome", "salió por su cuenta: vuelve sin preguntar");
        nico.next();

        ana.say(serde_json::json!({ "t": "expel", "id": w["people"][0]["id"] }));
        assert!(nico.quiet(), "solo saca quien invita");
        let mut ana = ana;
        nico.say(serde_json::json!({ "t": "expel", "id": w["id"] }));
        assert_eq!(nico.next()["t"], "left");
        assert_eq!(ana.next()["why"], "out");
        let (_ana, w) = Client::join(&calls, &o.room, "Ana", serde_json::json!({ "key": w["key"] }));
        assert_eq!(w["t"], "asking", "su llave ya no vale");
    }

    #[test]
    fn al_echar_a_alguien_se_empieza_a_preguntar() {
        let calls = Calls::default();
        let o = calls.open("Nico", false);
        let (nico, l) = Client::join(&calls, &o.room, "Nico", serde_json::json!({ "hostKey": o.host_key }));
        let (_eva, w) = Client::join(&calls, &o.room, "Eva", none());
        assert_eq!(w["t"], "welcome", "sin preguntar, se entra directo");
        nico.say(serde_json::json!({ "t": "expel", "id": l["id"] }));
        assert!(calls.host_of(&o.room).is_some() && calls.lock().seat_mut(l["id"].as_str().unwrap()).is_some(), "uno no se saca a sí mismo");
        nico.say(serde_json::json!({ "t": "expel", "id": w["id"] }));
        let (_eva, w) = Client::join(&calls, &o.room, "Eva", none());
        assert_eq!(w["t"], "asking");
    }

    #[test]
    fn lo_que_se_pide_no_se_pierde_si_quien_invita_se_corta() {
        let calls = Calls::default();
        let o = calls.open("Nico", true);
        let host = || serde_json::json!({ "hostKey": o.host_key });
        let (nico, _) = Client::join(&calls, &o.room, "Nico", host());
        calls.disconnect(nico.conn);
        let (mut ana, _) = Client::join(&calls, &o.room, "Ana", none());
        let (mut nico, w) = Client::join(&calls, &o.room, "Nico", host());
        assert_eq!(w["t"], "welcome");
        assert_eq!(nico.next()["name"], "Ana");
        nico.say(serde_json::json!({ "t": "end" }));
        assert_eq!(nico.next()["t"], "ended");
        assert_eq!(ana.next()["people"][0], "Nico", "mientras espera sigue viendo quién hay");
        assert_eq!(ana.next()["why"], "gone", "si termina, deja de esperar");
    }

    #[test]
    fn no_se_puede_llamar_a_la_puerta_sin_fin() {
        let calls = Calls::default();
        let o = calls.open("Nico", true);
        let (mut nico, _) = Client::join(&calls, &o.room, "Nico", serde_json::json!({ "hostKey": o.host_key }));
        let all: Vec<_> = (0..ASKING + 3).map(|i| Client::join(&calls, &o.room, &format!("Bot {i}"), none())).collect();
        assert_eq!(all.iter().filter(|(_, w)| w["t"] == "asking").count(), ASKING);
        assert_eq!(std::iter::from_fn(|| nico.rx.try_recv().ok()).count(), ASKING);
    }

    #[test]
    fn un_archivo_se_ofrece_en_el_chat() {
        let calls = Calls::default();
        let o = calls.open("Nico", false);
        let (mut nico, _) = Client::join(&calls, &o.room, "Nico", serde_json::json!({ "hostKey": o.host_key }));
        nico.say(serde_json::json!({ "t": "chat", "text": "", "file": { "id": "a1-b2/..", "name": "../../foto.png", "size": 12, "type": "image/png", "w": 4, "h": 3 } }));
        let file = nico.next()["line"]["file"].clone();
        assert_eq!(file, serde_json::json!({ "id": "a1b2", "name": "foto.png", "size": 12, "type": "image/png", "w": 4, "h": 3 }));
        nico.say(serde_json::json!({ "t": "chat", "text": "", "file": { "id": "", "name": "x", "size": 1, "type": "" } }));
        assert!(nico.quiet(), "sin identificador no se podría pedir");
        nico.say(serde_json::json!({ "t": "chat", "text": "hola" }));
        assert!(nico.next()["line"].get("file").is_none());
    }

    #[test]
    fn nombres_de_archivo_que_no_enganan() {
        assert_eq!(file_name("/etc/passwd"), "etc passwd");
        assert_eq!(file_name("..\\..\\hola .txt. "), "hola .txt");
        assert_eq!(file_name("foto\u{202E}gpj.exe"), "foto gpj.exe");
        assert_eq!(file_name(" .. "), "archivo");
        assert_eq!(file_name("Vídeo del cumple 🎂.mov"), "Vídeo del cumple 🎂.mov");
        let long = file_name(&format!("{}.pdf", "ñ".repeat(400)));
        assert_eq!((long.chars().count(), long.ends_with("ñ.pdf")), (FILE_NAME_MAX, true));
    }

    #[test]
    fn sin_el_codigo_no_se_ocupa_una_conexion() {
        let calls = Calls::default();
        calls.stand(own("abc-defg-hij"));
        let c = Client::new(&calls);
        assert!(!calls.knows(c.conn));
        c.say(serde_json::json!({ "t": "look", "room": "otro" }));
        assert!(!calls.knows(c.conn));
        c.say(serde_json::json!({ "t": "look", "room": "abc-defg-hij" }));
        assert!(calls.knows(c.conn));
        let o = calls.open("Nico", false);
        let (dentro, _) = Client::join(&calls, &o.room, "Ana", none());
        assert!(calls.knows(dentro.conn));
    }

    #[test]
    fn sin_la_llamada_no_se_entra_ni_se_es_anfitrion() {
        let calls = Calls::default();
        let (_c, w) = Client::join(&calls, "abc-defg-hij", "Ana", none());
        assert_eq!(w["why"], "gone");
        let o = calls.open("Nico", false);
        let (mut falso, w) = Client::join(&calls, &o.room, "Eva", serde_json::json!({ "hostKey": "inventada" }));
        assert_eq!(w["people"][0]["host"], false);
        falso.say(serde_json::json!({ "t": "end" }));
        assert!(falso.quiet());
        assert!(calls.host_of(&o.room).is_some());
    }

    #[test]
    fn quien_se_corta_vuelve_a_su_sitio() {
        let calls = Calls::default();
        let o = calls.open("Nico", false);
        let (mut nico, _) = Client::join(&calls, &o.room, "Nico", serde_json::json!({ "hostKey": o.host_key }));
        let (ana, w) = Client::join(&calls, &o.room, "Ana", none());
        nico.next();
        let (id, key) = (w["id"].clone(), w["key"].clone());
        calls.disconnect(ana.conn);
        assert_eq!(nico.next()["t"], "away");
        calls.sweep();
        assert!(nico.quiet(), "aún está dentro del margen");
        let (_ana, w) = Client::join(&calls, &o.room, "Ana", serde_json::json!({ "key": key, "session": "s2" }));
        assert_eq!(w["id"], id);
        let back = nico.next();
        assert_eq!((back["t"].as_str(), back["person"]["session"].as_str()), (Some("back"), Some("s2")));
        assert_eq!(back["person"]["away"], false);
    }

    #[test]
    fn quien_se_sigue_viendo_no_pierde_su_sitio() {
        let calls = Calls::default();
        let o = calls.open("Nico", false);
        let (mut nico, _) = Client::join(&calls, &o.room, "Nico", serde_json::json!({ "hostKey": o.host_key }));
        let (ana, w) = Client::join(&calls, &o.room, "Ana", none());
        nico.next();
        calls.disconnect(ana.conn);
        nico.next();
        let time_passes = || {
            let mut inner = calls.lock();
            let seat = inner.seat_mut(w["id"].as_str().unwrap()).unwrap();
            seat.gone = seat.gone.map(|at| at - GRACE);
        };
        time_passes();
        nico.say(serde_json::json!({ "t": "sees", "id": w["id"] }));
        calls.sweep();
        assert!(nico.quiet());
        time_passes();
        Client::new(&calls).say(serde_json::json!({ "t": "sees", "id": w["id"] }));
        calls.sweep();
        assert_eq!(nico.next()["t"], "left", "la palabra de quien no está dentro no cuenta");
    }

    #[test]
    fn el_mensaje_llega_a_todos_y_al_que_entra_despues() {
        let calls = Calls::default();
        let o = calls.open("Nico", false);
        let (mut nico, _) = Client::join(&calls, &o.room, "Nico", serde_json::json!({ "hostKey": o.host_key }));
        nico.say(serde_json::json!({ "t": "chat", "text": "  hola  " }));
        nico.say(serde_json::json!({ "t": "chat", "text": "   " }));
        assert_eq!(nico.next()["line"]["text"], "hola");
        assert!(nico.quiet(), "un mensaje vacío no se manda");
        let (_ana, w) = Client::join(&calls, &o.room, "Ana", none());
        assert_eq!(w["chat"][0]["text"], "hola");
    }

    #[test]
    fn las_senales_solo_van_a_su_destino() {
        let calls = Calls::default();
        let o = calls.open("Nico", false);
        let (mut nico, w) = Client::join(&calls, &o.room, "Nico", serde_json::json!({ "hostKey": o.host_key }));
        let (mut ana, _) = Client::join(&calls, &o.room, "Ana", none());
        let (eva, _) = Client::join(&calls, &o.room, "Eva", none());
        (nico.next(), nico.next(), ana.next());
        eva.say(serde_json::json!({ "t": "signal", "to": w["id"], "data": { "sdp": "x" } }));
        assert_eq!(nico.next()["data"]["sdp"], "x");
        assert!(ana.quiet());
        let fuera = Client::new(&calls);
        fuera.say(serde_json::json!({ "t": "signal", "to": w["id"], "data": 1 }));
        assert!(nico.quiet(), "quien no ha entrado no puede mandar nada");
    }

    #[test]
    fn al_terminar_se_enteran_dentro_y_en_la_puerta() {
        let calls = Calls::default();
        let o = calls.open("Nico", false);
        let mut puerta = Client::new(&calls);
        puerta.say(serde_json::json!({ "t": "look", "room": o.room }));
        assert_eq!(puerta.next()["host"], "Nico");
        let (nico, _) = Client::join(&calls, &o.room, "Nico", serde_json::json!({ "hostKey": o.host_key }));
        assert_eq!(puerta.next()["people"][0], "Nico");
        let (mut ana, _) = Client::join(&calls, &o.room, "Ana", none());
        puerta.next();
        nico.say(serde_json::json!({ "t": "end" }));
        let fin = ana.next();
        assert_eq!((fin["t"].as_str(), fin["again"].as_bool()), (Some("ended"), Some(false)));
        assert_eq!(puerta.next()["why"], "gone");
        assert!(calls.host_of(&o.room).is_none());
    }

    #[test]
    fn con_link_fijo_se_espera_en_la_puerta_y_vale_para_la_siguiente() {
        let calls = Calls::default();
        calls.stand(own("abc-defg-hij"));
        assert_eq!(calls.host_of("abc-defg-hij").as_deref(), Some("Nico"));
        let mut puerta = Client::new(&calls);
        puerta.say(serde_json::json!({ "t": "look", "room": "abc-defg-hij", "here": true }));
        let door = puerta.next();
        assert_eq!((door["state"].as_str(), door["host"].as_str()), (Some("waiting"), Some("Nico")));
        assert_eq!(calls.waiting(), 1);
        puerta.say(serde_json::json!({ "t": "look", "room": "abc-defg-hij", "here": false }));
        puerta.next();
        assert_eq!(calls.waiting(), 0, "una pestaña olvidada no cuenta");

        let una = calls.open("Nico", false);
        assert_eq!(una.room, "abc-defg-hij");
        assert_eq!(puerta.next()["state"], "open", "se entera de que ya puede entrar");
        let (mut ana, dentro) = Client::join(&calls, &una.room, "Ana", none());
        puerta.next();
        calls.close();
        assert_eq!(ana.next()["again"], true);
        assert_eq!(puerta.next()["state"], "waiting");

        let otra = calls.open("Nico", false);
        assert_eq!(otra.room, una.room, "el mismo link");
        assert_ne!(otra.host_key, una.host_key);
        let (_ana, w) = Client::join(&calls, &otra.room, "Ana", serde_json::json!({ "call": dentro["call"] }));
        assert_eq!((w["t"].as_str(), w["state"].as_str()), (Some("room"), Some("open")), "no se cuela sola en la siguiente");
        let (_ana, w) = Client::join(&calls, &otra.room, "Ana", none());
        assert_eq!(w["t"], "welcome");
    }

    #[test]
    fn por_un_link_de_repuesto_no_se_vuelve() {
        let calls = Calls::default();
        calls.stand(own("abc-defg-hij"));
        calls.open("Nico", false);
        let (tx, rx) = mpsc::channel(64);
        let mut puerta = Client { calls: &calls, conn: calls.connect(tx, "tres-palabras.trycloudflare.com").unwrap(), rx };
        puerta.say(serde_json::json!({ "t": "look", "room": "abc-defg-hij", "here": true }));
        assert_eq!(puerta.next()["state"], "open");
        calls.close();
        assert_eq!(puerta.next()["why"], "gone");
    }

    #[test]
    fn al_cambiar_el_link_fijo_el_viejo_deja_de_valer() {
        let calls = Calls::default();
        calls.stand(own("abc-defg-hij"));
        let mut puerta = Client::new(&calls);
        puerta.say(serde_json::json!({ "t": "look", "room": "abc-defg-hij", "here": true }));
        puerta.next();
        calls.stand(own("xyz-xyzx-xyz"));
        assert_eq!(puerta.next()["why"], "gone");
        assert_eq!(calls.waiting(), 0);
        calls.stand(None);
        assert_ne!(calls.open("Nico", false).room, "xyz-xyzx-xyz", "sin link fijo, un código al azar");
    }

    #[test]
    fn nombres_limpios() {
        assert_eq!(clean_name("  Ana \n María\u{0} ").as_deref(), Some("Ana María"));
        assert_eq!(clean_name(" \t "), None);
        assert_eq!(clean_name(&"ñ".repeat(99)).unwrap().chars().count(), NAME_MAX);
    }

    #[test]
    fn sin_nombre_no_se_entra() {
        let calls = Calls::default();
        let o = calls.open("Nico", false);
        let (sin, w) = Client::join(&calls, &o.room, " \t ", none());
        assert_eq!((w["t"].as_str(), w["state"].as_str()), (Some("room"), Some("open")), "se queda en la puerta");
        assert_eq!(w["people"].as_array().unwrap().len(), 0);
        sin.say(serde_json::json!({ "t": "chat", "text": "hola" }));
        let (ana, w) = Client::join(&calls, &o.room, "Ana", none());
        assert_eq!((w["people"].as_array().unwrap().len(), w["chat"].as_array().unwrap().len()), (1, 0));
        // Quien ya tenía sitio vuelve a él sin repetir su nombre.
        calls.disconnect(ana.conn);
        let (_ana, w) = Client::join(&calls, &o.room, "", serde_json::json!({ "key": w["key"] }));
        assert_eq!(w["people"][0]["name"], "Ana");
    }
}

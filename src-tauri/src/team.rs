//! Los compañeros: quién es, si anda por el ordenador y cómo llamarle.
//!
//! No hay ningún servicio en medio. De cada dos compañeros, uno tiene link fijo y el otro se conecta a él: por ahí se
//! cuentan cómo están y se llaman. Quien invita da un código de un solo uso, y quien lo gasta deja su propia llave.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::net::TcpStream;
use tokio::sync::{Notify, mpsc};
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::{self, client::IntoClientRequest, http::HeaderValue, protocol::WebSocketConfig};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

use crate::call::{clean_name, secret};
use crate::notes::{Line, Note, Notes, write_private};

/// Donde se conectan, dentro del link fijo.
pub const DOOR: &str = "/companeros";
/// Sin tocar nada este rato, ausente. Y con este otro, como si no estuviera.
const IDLE: Duration = Duration::from_secs(5 * 60);
const AWAY: Duration = Duration::from_secs(60 * 60);
pub const MESSAGE_MAX: usize = 96 * 1024;
const PHOTO_MAX: usize = 64 * 1024;
const FRIENDS_MAX: usize = 12;
const INVITES_MAX: usize = 12;
const INVITE_LASTS: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const BEAT: Duration = Duration::from_secs(15);
/// Sin oír nada este rato, se ha ido sin avisar.
const SILENCE: Duration = Duration::from_secs(40);

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Mood {
    /// Sin la app abierta o sin conexión.
    #[default]
    Off,
    Active,
    Idle,
    Away,
    /// No molestar.
    Busy,
}

/// Lo que se cuenta a los demás, según lo que lleve sin tocar el ordenador.
fn mood(quiet: Duration, calling: bool, busy: bool) -> Mood {
    match quiet {
        _ if busy => Mood::Busy,
        // Hablando no se toca nada, y se está.
        _ if calling => Mood::Active,
        q if q < IDLE => Mood::Active,
        q if q < AWAY => Mood::Idle,
        _ => Mood::Away,
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Card {
    pub name: String,
    /// La imagen entera, pequeña, como `data:`. Vacía: se pintan las iniciales.
    pub photo: String,
}

impl Card {
    /// Viene de otro equipo: solo pasa lo que puede ser un nombre y una foto.
    fn clean(self) -> Self {
        let kinds = ["data:image/jpeg;base64,", "data:image/png;base64,", "data:image/webp;base64,"];
        let data = kinds.iter().find_map(|k| self.photo.strip_prefix(k));
        let fine = data.is_some_and(|d| d.len() <= PHOTO_MAX && d.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=')));
        Card { name: clean_name(&self.name).unwrap_or_else(|| "Sin nombre".into()), photo: if fine { self.photo } else { String::new() } }
    }
}

/// Cómo entrar en una llamada: el link y un pase para que no pregunte.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Way {
    pub link: String,
    pub pass: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum No {
    /// Ha dicho que no.
    Declined,
    /// No quiere que le molesten.
    Busy,
    /// Está en otra llamada.
    Talking,
}

/// Lo que se dicen dos apps.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "kebab-case")]
enum Say {
    Hello { key: String, invite: Option<String>, card: Card },
    Card { card: Card },
    Here { mood: Mood, quiet: u64 },
    /// Esa llave no es de nadie: ya no son compañeros.
    Strange,
    /// Te llamo. Con `way`, la llamada ya está en mi ordenador; sin él, ábrela tú.
    Ring { way: Option<Way> },
    /// Ya no te llamo.
    Cancel,
    Answer { no: Option<No>, way: Option<Way> },
    /// Algo escrito, quizá hace días. Se repite hasta que diga que lo tiene.
    Note { note: Note },
    Got { id: String },
    /// Mándame ese archivo, desde ahí.
    Fetch { id: String, from: u64 },
    /// Ya tengo ese archivo entero.
    Taken { id: String },
    /// Para que las dos ventanas abran una conexión directa. Aquí no se mira.
    Road { data: serde_json::Value },
    /// Mi sala: quién está dentro. Nada, si no la tengo abierta.
    Room { inside: Option<Vec<String>> },
    /// Quiero entrar en tu sala.
    Enter,
    /// Por aquí se entra. Nada: ya no se puede.
    Come { way: Option<Way> },
}

#[derive(Clone, Serialize, Deserialize)]
struct Friend {
    id: String,
    key: String,
    card: Card,
    /// Su link fijo, si soy yo quien se conecta.
    host: Option<String>,
    /// El código que me dio, hasta que lo gaste.
    invite: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Invite {
    code: String,
    until: u64,
}

/// Lo que se recuerda de una vez a otra.
#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
struct Saved {
    card: Card,
    busy: bool,
    auto: bool,
    bubbles: bool,
    friends: Vec<Friend>,
    invites: Vec<Invite>,
}

impl Default for Saved {
    fn default() -> Self {
        Saved { card: Card::default(), busy: false, auto: false, bubbles: true, friends: Vec::new(), invites: Vec::new() }
    }
}

/// Una conexión abierta con alguien.
struct Live {
    conn: u64,
    tx: mpsc::Sender<Say>,
    mood: Mood,
    /// Desde cuándo no toca nada.
    since: Instant,
    /// Lo escrito que ya ha salido por aquí y aún no ha dicho que lo tiene.
    posted: Vec<String>,
    /// Quién está en su sala, si la tiene abierta.
    room: Option<Vec<String>>,
}

#[derive(Default)]
struct Inner {
    saved: Saved,
    notes: Notes,
    live: HashMap<String, Live>,
    dialing: HashMap<String, JoinHandle<()>>,
    calling: bool,
    /// La llamada en la que estoy es de otra persona.
    guest: bool,
    /// Quién está en mi sala, si la tengo abierta.
    room: Option<Vec<String>>,
    mood: Mood,
    quiet: Duration,
    next: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Seen {
    pub id: String,
    pub name: String,
    pub photo: String,
    pub mood: Mood,
    /// Segundos sin tocar nada.
    pub quiet: u64,
    /// La llamada se abre en su ordenador, no en el mío.
    pub theirs: bool,
    /// Aún no se ha llegado a hablar con su app.
    pub pending: bool,
    /// Lo que ha escrito y no se ha visto.
    pub unread: u32,
    /// Quién está en su sala, si la tiene abierta.
    pub room: Option<Vec<String>>,
}

/// Todo lo que pinta la página.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct View {
    pub card: Card,
    pub mood: Mood,
    pub busy: bool,
    pub auto: bool,
    pub bubbles: bool,
    pub friends: Vec<Seen>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "t", rename_all = "kebab-case")]
pub enum News {
    /// Ha cambiado alguien, o yo.
    View { view: View },
    Ring { id: String, way: Option<Way> },
    /// Ha colgado antes de que contestara.
    Cancel { id: String },
    Answer { id: String, no: Option<No>, way: Option<Way> },
    /// Ha llamado y no se le ha hecho sonar.
    Missed { id: String },
    /// Esa persona me ha quitado.
    Dropped { name: String },
    /// Un mensaje nuevo, o algo que ha cambiado en uno. `fresh`: acaba de llegar.
    Note { id: String, line: Line, fresh: bool },
    Fetch { id: String, note: String, from: u64 },
    Road { id: String, data: serde_json::Value },
    /// Quiere entrar en mi sala.
    Enter { id: String },
    /// Ya puedo entrar en la suya. Sin `way`, ya no.
    Come { id: String, way: Option<Way> },
}

type Tell = Box<dyn Fn(News) + Send + Sync>;

pub struct Team {
    file: PathBuf,
    tell: Tell,
    inner: Mutex<Inner>,
    /// Se vuelve de dormir o hay red otra vez: todas las conexiones, de nuevo.
    again: Notify,
    /// Ha llegado alguien.
    pub came: Notify,
}

impl Team {
    pub fn load(file: PathBuf, tell: Tell) -> Arc<Self> {
        let saved = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let notes = Notes::new(file.parent().map(PathBuf::from).unwrap_or_default());
        let inner = Inner { saved, notes, mood: Mood::Active, ..Default::default() };
        Arc::new(Team { file, tell, inner: Mutex::new(inner), again: Notify::new(), came: Notify::new() })
    }

    /// Llama a la puerta de quienes tienen link fijo.
    pub fn start(self: &Arc<Self>) {
        let ids: Vec<String> = self.lock().saved.friends.iter().filter(|f| f.host.is_some()).map(|f| f.id.clone()).collect();
        for id in ids {
            self.dial(id);
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn save(&self, inner: &Inner) -> Result<(), String> {
        let write = || write_private(&self.file, &serde_json::to_vec_pretty(&inner.saved)?);
        write().map_err(|e| format!("No se ha podido guardar: {e}"))
    }

    pub fn view(&self) -> View {
        self.lock().view()
    }

    pub fn count(&self) -> usize {
        self.lock().saved.friends.len()
    }

    /// Cuántas burbujas tienen que verse.
    pub fn bubbles(&self) -> usize {
        let inner = self.lock();
        if inner.saved.bubbles { inner.saved.friends.len() } else { 0 }
    }

    fn show(&self) {
        let view = self.view();
        (self.tell)(News::View { view });
    }

    /* Yo */

    pub fn set_card(&self, card: Card) -> Result<(), String> {
        let card = card.clean();
        {
            let mut inner = self.lock();
            if inner.saved.card == card {
                return Ok(());
            }
            inner.saved.card = card.clone();
            inner.broadcast(&Say::Card { card });
            self.save(&inner)?;
        }
        self.show();
        Ok(())
    }

    pub fn set(&self, busy: Option<bool>, auto: Option<bool>, bubbles: Option<bool>) -> Result<(), String> {
        {
            let mut inner = self.lock();
            let s = &mut inner.saved;
            (s.busy, s.auto, s.bubbles) = (busy.unwrap_or(s.busy), auto.unwrap_or(s.auto), bubbles.unwrap_or(s.bubbles));
            self.save(&inner)?;
            inner.settle();
        }
        self.show();
        Ok(())
    }

    /// En una llamada, propia o de otra persona.
    pub fn set_calling(&self, calling: bool, guest: bool) {
        let changed = {
            let mut inner = self.lock();
            if inner.calling != calling {
                // Acaba de estar hablando: lo que lleve sin tocar nada se vuelve a mirar enseguida.
                inner.quiet = Duration::ZERO;
            }
            (inner.calling, inner.guest) = (calling, guest);
            inner.settle()
        };
        if changed {
            self.show();
        }
    }

    /// Se llama cada poco con lo que lleva la persona sin tocar nada.
    pub fn set_quiet(&self, quiet: Duration) {
        let changed = {
            let mut inner = self.lock();
            inner.quiet = quiet;
            inner.settle()
        };
        if changed {
            self.show();
        }
    }

    /// El ordenador ha estado dormido: las conexiones de antes ya no valen, aunque lo parezca.
    pub fn wake(&self) {
        self.lock().live.clear();
        self.again.notify_waiters();
        self.show();
    }

    /* Ser compañeros */

    /// Un código para una persona, que caduca.
    pub fn invite(&self) -> Result<String, String> {
        let mut inner = self.lock();
        if inner.saved.friends.len() >= FRIENDS_MAX {
            return Err(format!("Caben {FRIENDS_MAX} compañeros"));
        }
        let code = secret();
        let invites = &mut inner.saved.invites;
        invites.retain(|i| i.until > now());
        if invites.len() >= INVITES_MAX {
            invites.remove(0);
        }
        invites.push(Invite { code: code.clone(), until: now() + INVITE_LASTS.as_millis() as u64 });
        self.save(&inner)?;
        Ok(code)
    }

    /// Gasta el código que me han pasado. `mine`: mi propio link fijo.
    pub fn join(self: &Arc<Self>, text: &str, mine: Option<&str>) -> Result<(), String> {
        let (host, code) = parse(text).ok_or("Eso no parece una invitación de compañero")?;
        if mine == Some(host.as_str()) {
            return Err("Esa invitación es tuya: pásasela a tu compañero".into());
        }
        let id = secret()[..10].to_owned();
        {
            let mut inner = self.lock();
            if inner.saved.friends.iter().any(|f| f.host.as_ref() == Some(&host)) {
                return Err("Ya sois compañeros".into());
            }
            if inner.saved.friends.len() >= FRIENDS_MAX {
                return Err(format!("Caben {FRIENDS_MAX} compañeros"));
            }
            let name = host.split('.').next().unwrap_or_default().to_owned();
            inner.saved.friends.push(Friend { id: id.clone(), key: secret(), card: Card { name, photo: String::new() }, host: Some(host), invite: Some(code) });
            self.save(&inner)?;
        }
        self.dial(id);
        self.show();
        Ok(())
    }

    pub fn forget(&self, id: &str) -> Result<(), String> {
        self.remove(id)?;
        self.show();
        Ok(())
    }

    fn remove(&self, id: &str) -> Result<Option<Friend>, String> {
        let mut inner = self.lock();
        let Some(i) = inner.saved.friends.iter().position(|f| f.id == id) else { return Ok(None) };
        let friend = inner.saved.friends.remove(i);
        inner.say(id, Say::Strange);
        inner.live.remove(id);
        // Su tarea acaba sola al no encontrar a nadie: así le da tiempo a despedirse.
        inner.dialing.remove(id);
        inner.notes.forget(id);
        self.save(&inner)?;
        self.again.notify_waiters();
        Ok(Some(friend))
    }

    /* Llamarse */

    /// `way`: cómo entrar en la llamada que ya he abierto. Si la abre la otra persona, no hay.
    pub fn ring(&self, id: &str, way: Option<Way>) -> Result<(), String> {
        let sent = self.lock().say(id, Say::Ring { way });
        if sent { Ok(()) } else { Err("No está conectado".into()) }
    }

    pub fn cancel(&self, id: &str) {
        self.lock().say(id, Say::Cancel);
    }

    pub fn answer(&self, id: &str, no: Option<No>, way: Option<Way>) {
        self.lock().say(id, Say::Answer { no, way });
    }

    /// Mi sala, abierta o cerrada. Solo se cuenta a quien puede entrar: los que se conectan a mí.
    pub fn set_room(&self, inside: Option<Vec<String>>) {
        let mut inner = self.lock();
        inner.room = inside;
        for f in inner.saved.friends.iter().filter(|f| f.host.is_none()) {
            inner.say(&f.id, Say::Room { inside: inner.room.clone() });
        }
    }

    pub fn enter(&self, id: &str) -> Result<(), String> {
        if self.lock().say(id, Say::Enter) { Ok(()) } else { Err("No está conectado".into()) }
    }

    pub fn come(&self, id: &str, way: Option<Way>) {
        self.lock().say(id, Say::Come { way });
    }

    /// La llamada con esa persona se abre en mi ordenador: es ella la que se conecta a mí.
    pub fn hosted_here(&self, id: &str) -> bool {
        self.lock().saved.friends.iter().any(|f| f.id == id && f.host.is_none())
    }

    /* Escribirse */

    pub fn lines(&self, id: &str) -> Vec<Line> {
        self.lock().notes.lines(id)
    }

    pub fn seen(&self, id: &str) {
        if self.lock().notes.seen(id) {
            self.show();
        }
    }

    /// Lo guarda y lo manda. Si no está, espera.
    pub fn write(&self, id: &str, note: Note) -> Result<Line, String> {
        let note = note.clean(now()).ok_or("Ese mensaje no se puede mandar")?;
        let mut inner = self.lock();
        if !inner.saved.friends.iter().any(|f| f.id == id) {
            return Err("Ya no es tu compañero".into());
        }
        let line = inner.notes.mine(id, note).map_err(|e| format!("No se ha podido guardar: {e}"))?;
        inner.post(id);
        Ok(line)
    }

    /// Pide un archivo que le han dejado.
    pub fn fetch(&self, id: &str, note: String, from: u64) -> bool {
        self.lock().say(id, Say::Fetch { id: note, from })
    }

    pub fn taken(&self, id: &str, note: &str, path: Option<PathBuf>) {
        let mut inner = self.lock();
        let line = inner.notes.received(id, note, path);
        inner.say(id, Say::Taken { id: note.into() });
        drop(inner);
        if let Some(line) = line {
            (self.tell)(News::Note { id: id.into(), line, fresh: false });
        }
    }

    pub fn road(&self, id: &str, data: serde_json::Value) -> bool {
        self.lock().say(id, Say::Road { data })
    }

    /// Dónde espera un archivo mío. Nada, si el número no puede ser de uno.
    pub fn parcel(&self, note: &str) -> Option<PathBuf> {
        let fine = !note.is_empty() && note.bytes().all(|b| b.is_ascii_alphanumeric());
        fine.then(|| self.lock().notes.parcel(note))
    }

    /// Los links fijos de los compañeros que están conectados.
    pub fn hosts(&self) -> Vec<String> {
        let inner = self.lock();
        inner.saved.friends.iter().filter(|f| inner.live.contains_key(&f.id)).filter_map(|f| f.host.clone()).collect()
    }

    /// Donde están las versiones que se reparten.
    pub fn versions(&self) -> PathBuf {
        self.file.with_file_name("versiones")
    }

    /* Conexiones */

    /// Alguien ha llegado por mi link fijo. Lo primero que diga tiene que ser quién es.
    pub async fn receive(self: &Arc<Self>, pipe: &mut impl Pipe) {
        let first = timeout(Duration::from_secs(10), pipe.hear()).await;
        let Ok(Some(Some(text))) = first else { return };
        let Ok(Say::Hello { key, invite, card }) = serde_json::from_str(&text) else { return };
        let Some(id) = self.recognize(key, invite, card) else {
            pipe.say(json(&Say::Strange)).await;
            return;
        };
        self.talk(&id, pipe).await;
    }

    /// De quién es esa llave. Si es nueva y trae un código que vale, ya es compañero.
    fn recognize(&self, key: String, invite: Option<String>, card: Card) -> Option<String> {
        let mut inner = self.lock();
        if let Some(friend) = inner.saved.friends.iter_mut().find(|f| f.host.is_none() && f.key == key) {
            friend.card = card.clean();
            return Some(friend.id.clone());
        }
        let code = invite?;
        let i = inner.saved.invites.iter().position(|i| i.code == code && i.until > now())?;
        if key.len() < 32 || key.len() > 64 || inner.saved.friends.len() >= FRIENDS_MAX {
            return None;
        }
        inner.saved.invites.remove(i);
        let id = secret()[..10].to_owned();
        inner.saved.friends.push(Friend { id: id.clone(), key, card: card.clean(), host: None, invite: None });
        self.save(&inner).ok()?;
        Some(id)
    }

    /// Se conecta con quien tiene link fijo, y vuelve si se corta. Acaba cuando deja de ser compañero.
    fn dial(self: &Arc<Self>, id: String) {
        let team = self.clone();
        let own = id.clone();
        let task = tauri::async_runtime::spawn(async move {
            let mut pause = Duration::from_secs(1);
            loop {
                let friend = team.lock().saved.friends.iter().find(|f| f.id == own).cloned();
                let Some(Friend { key, host: Some(host), invite, .. }) = friend else { return };
                let card = team.lock().saved.card.clone();
                match reach(&host).await {
                    Ok(mut pipe) => {
                        if pipe.say(json(&Say::Hello { key, invite, card })).await {
                            pause = Duration::from_secs(1);
                            team.talk(&own, &mut pipe).await;
                        }
                    }
                    Err(why) => log::info!("no se llega a un compañero: {why}"),
                }
                tokio::select! {
                    _ = tokio::time::sleep(pause) => pause = (pause * 2).min(Duration::from_secs(20)),
                    _ = team.again.notified() => pause = Duration::from_secs(1),
                }
            }
        });
        let tauri::async_runtime::JoinHandle::Tokio(task) = task;
        self.lock().dialing.insert(id, task);
    }

    /// Mientras dure la conexión: lo que hay que decirle y lo que dice.
    async fn talk(self: &Arc<Self>, id: &str, pipe: &mut impl Pipe) {
        let (tx, mut rx) = mpsc::channel(256);
        let conn = {
            let mut inner = self.lock();
            inner.next += 1;
            let conn = inner.next;
            let _ = tx.try_send(Say::Card { card: inner.saved.card.clone() });
            let _ = tx.try_send(inner.here());
            let comes = inner.saved.friends.iter().any(|f| f.id == id && f.host.is_none());
            if let Some(inside) = inner.room.clone().filter(|_| comes) {
                let _ = tx.try_send(Say::Room { inside: Some(inside) });
            }
            // Hasta que diga cómo está, como si no estuviera.
            inner.live.insert(id.into(), Live { conn, tx, mood: Mood::Off, since: Instant::now(), posted: Vec::new(), room: None });
            inner.post(id);
            conn
        };
        self.came.notify_waiters();
        let mut beat = tokio::time::interval(BEAT);
        let mut heard = Instant::now();
        // Ni abriendo una conexión directa se habla tanto de seguido.
        let (mut said, mut since) = (0, Instant::now());
        loop {
            tokio::select! {
                out = rx.recv() => {
                    let Some(out) = out else { break };
                    if !pipe.say(json(&out)).await || matches!(out, Say::Strange) { break }
                }
                got = pipe.hear() => {
                    let Some(got) = got else { break };
                    heard = Instant::now();
                    let Some(text) = got else { continue };
                    if since.elapsed() > Duration::from_secs(10) { (said, since) = (0, Instant::now()) }
                    said += 1;
                    if said > 400 { break }
                    if let Ok(say) = serde_json::from_str(&text) && !self.hear(id, conn, say) { break }
                }
                _ = beat.tick() => if heard.elapsed() > SILENCE || !pipe.ping().await { break },
            }
        }
        let gone = {
            let mut inner = self.lock();
            let mine = inner.live.get(id).is_some_and(|l| l.conn == conn);
            if mine {
                inner.live.remove(id);
            }
            mine
        };
        if gone {
            (self.tell)(News::Cancel { id: id.into() });
            self.show();
        }
    }

    /// Dice si hay que seguir hablando.
    fn hear(&self, id: &str, conn: u64, say: Say) -> bool {
        let mut inner = self.lock();
        if inner.live.get(id).is_none_or(|l| l.conn != conn) {
            return false;
        }
        let id = id.to_owned();
        let news = match say {
            Say::Hello { .. } => return true,
            Say::Card { card } => {
                let Some(friend) = inner.saved.friends.iter_mut().find(|f| f.id == id) else { return false };
                // Si contesta, el código ya está gastado.
                (friend.card, friend.invite) = (card.clean(), None);
                let _ = self.save(&inner);
                News::View { view: inner.view() }
            }
            Say::Here { mood, quiet } => {
                let Some(live) = inner.live.get_mut(&id) else { return false };
                live.mood = mood;
                live.since = Instant::now().checked_sub(Duration::from_secs(quiet.min(60 * 60 * 24 * 7))).unwrap_or_else(Instant::now);
                News::View { view: inner.view() }
            }
            Say::Strange => {
                drop(inner);
                if let Ok(Some(friend)) = self.remove(&id) {
                    (self.tell)(News::Dropped { name: friend.card.name });
                    self.show();
                }
                return false;
            }
            Say::Ring { way } => {
                let Some(way) = inner.trusted(&id, way) else { return true };
                let no = if inner.saved.busy {
                    Some(No::Busy)
                } else if inner.guest {
                    Some(No::Talking)
                } else {
                    None
                };
                if no.is_some() {
                    inner.say(&id, Say::Answer { no, way: None });
                    News::Missed { id }
                } else {
                    News::Ring { id, way }
                }
            }
            Say::Cancel => News::Cancel { id },
            Say::Answer { no, way } => {
                let Some(way) = inner.trusted(&id, way) else { return true };
                News::Answer { id, no, way }
            }
            Say::Note { note } => {
                let number = note.id.clone();
                let Some(note) = note.clean(now()) else { return true };
                let Ok(line) = inner.notes.theirs(&id, note) else { return true };
                inner.say(&id, Say::Got { id: number });
                let Some(line) = line else { return true };
                News::Note { id, line, fresh: true }
            }
            Say::Got { id: number } => {
                let line = inner.notes.there(&id, &number);
                if let Some(live) = inner.live.get_mut(&id) {
                    live.posted.retain(|n| *n != number);
                }
                inner.post(&id);
                let Some(line) = line else { return true };
                News::Note { id, line, fresh: false }
            }
            Say::Fetch { id: note, from } => {
                if !inner.notes.owes(&id, &note) {
                    return true;
                }
                News::Fetch { id, note, from }
            }
            Say::Taken { id: number } => {
                let Some(line) = inner.notes.delivered(&id, &number) else { return true };
                News::Note { id, line, fresh: false }
            }
            Say::Road { data } => News::Road { id, data },
            Say::Room { inside } => {
                // Solo se entra por un link fijo: el suyo.
                if !inner.saved.friends.iter().any(|f| f.id == id && f.host.is_some()) {
                    return true;
                }
                let Some(live) = inner.live.get_mut(&id) else { return false };
                live.room = inside.map(|names| names.iter().take(crate::call::SEATS).filter_map(|n| clean_name(n)).collect());
                News::View { view: inner.view() }
            }
            Say::Enter => {
                if inner.room.is_none() {
                    inner.say(&id, Say::Come { way: None });
                    return true;
                }
                News::Enter { id }
            }
            Say::Come { way } => {
                let Some(way) = inner.trusted(&id, way) else { return true };
                News::Come { id, way }
            }
        };
        let written = matches!(news, News::Note { fresh: true, .. });
        drop(inner);
        (self.tell)(news);
        if written {
            // Cambia lo que hay sin ver.
            self.show();
        }
        true
    }
}

impl Inner {
    /// Manda lo que espera, de poco en poco: lo siguiente, cuando diga que tiene lo anterior.
    fn post(&mut self, id: &str) {
        let waiting = self.notes.waiting(id);
        let Some(live) = self.live.get_mut(id) else { return };
        for note in waiting {
            if live.posted.len() >= 10 {
                return;
            }
            if !live.posted.contains(&note.id) {
                live.posted.push(note.id.clone());
                let _ = live.tx.try_send(Say::Note { note });
            }
        }
    }

    fn view(&mut self) -> View {
        let unread: Vec<u32> = self.saved.friends.iter().map(|f| self.notes.unread(&f.id)).collect();
        let seen = |(f, unread): (&Friend, u32)| {
            let live = self.live.get(&f.id);
            Seen {
                id: f.id.clone(),
                name: f.card.name.clone(),
                photo: f.card.photo.clone(),
                mood: live.map(|l| l.mood).unwrap_or_default(),
                quiet: live.map(|l| l.since.elapsed().as_secs()).unwrap_or_default(),
                theirs: f.host.is_some(),
                pending: f.invite.is_some(),
                unread,
                room: live.and_then(|l| l.room.clone()),
            }
        };
        let s = &self.saved;
        View { card: s.card.clone(), mood: self.mood, busy: s.busy, auto: s.auto, bubbles: s.bubbles, friends: s.friends.iter().zip(unread).map(seen).collect() }
    }

    fn here(&self) -> Say {
        Say::Here { mood: self.mood, quiet: self.quiet.as_secs() }
    }

    /// Si ha cambiado cómo estoy, lo cuenta. Dice si ha cambiado.
    fn settle(&mut self) -> bool {
        let now = mood(self.quiet, self.calling, self.saved.busy);
        let changed = std::mem::replace(&mut self.mood, now) != now;
        if changed {
            self.broadcast(&self.here());
        }
        changed
    }

    fn broadcast(&self, say: &Say) {
        for live in self.live.values() {
            let _ = live.tx.try_send(say.clone());
        }
    }

    fn say(&self, id: &str, say: Say) -> bool {
        self.live.get(id).is_some_and(|l| l.tx.try_send(say).is_ok())
    }

    /// Un compañero solo puede llevarme a su propio link fijo. Si manda otro, no se le hace caso.
    #[allow(clippy::option_option)]
    fn trusted(&self, id: &str, way: Option<Way>) -> Option<Option<Way>> {
        let Some(way) = way else { return Some(None) };
        let host = self.saved.friends.iter().find(|f| f.id == id)?.host.as_ref()?;
        way.link.starts_with(&format!("{}/r/", site(host))).then_some(Some(way))
    }
}

/// La dirección de un link fijo. En las pruebas, la de este mismo equipo, sin cifrar.
pub fn site(host: &str) -> String {
    let here = cfg!(debug_assertions) && host.starts_with("127.0.0.1:");
    format!("{}://{host}", if here { "http" } else { "https" })
}

/// La invitación puede venir dentro de un mensaje entero.
fn parse(text: &str) -> Option<(String, String)> {
    text.split_whitespace().find_map(|word| {
        let (scheme, rest) = word.split_once("://")?;
        let (host, code) = rest.split_once("/c/")?;
        let host = host.to_lowercase();
        let code: String = code.chars().take_while(char::is_ascii_alphanumeric).collect();
        let name = host.contains('.') && host.len() < 254 && host.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':'));
        let known = scheme.ends_with(site(&host).split_once("://")?.0) && (!host.contains(':') || site(&host).starts_with("http:"));
        (name && known && code.len() == 32).then_some((host, code))
    })
}

fn json(say: &Say) -> String {
    serde_json::to_string(say).unwrap_or_default()
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or_default()
}

/* Las dos puntas usan bibliotecas distintas y dicen lo mismo */

pub trait Pipe: Send {
    fn say(&mut self, text: String) -> impl Future<Output = bool> + Send;
    fn ping(&mut self) -> impl Future<Output = bool> + Send;
    /// Lo siguiente que llega, sea texto o no. Nada: se ha cortado.
    fn hear(&mut self) -> impl Future<Output = Option<Option<String>>> + Send;
}

/// Lo que se espera a que salga un mensaje.
pub const SEND: Duration = Duration::from_secs(10);

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

async fn reach(host: &str) -> Result<Socket, String> {
    let url = format!("{}{DOOR}", site(host).replacen("http", "ws", 1));
    let mut ask = url.into_client_request().map_err(|e| e.to_string())?;
    // En un dominio propio, Cloudflare para de serie a quien no dice qué programa es. Lo mismo que dice `tunnel.rs`.
    let name = concat!("Mozilla/5.0 (compatible; Asoma/", env!("CARGO_PKG_VERSION"), ")");
    ask.headers_mut().insert("user-agent", HeaderValue::from_static(name));
    let config = WebSocketConfig::default().max_message_size(Some(MESSAGE_MAX)).max_frame_size(Some(MESSAGE_MAX));
    #[cfg(test)]
    if host.ends_with(".trycloudflare.com") {
        // Un link al azar recién nacido aún no existe para el router. Se pregunta a quien manda; el resto, igual.
        let line = TcpStream::connect((crate::tunnel::published(host).await, 443)).await.map_err(|e| e.to_string())?;
        return tokio_tungstenite::client_async_tls_with_config(ask, line, Some(config), None).await.map(|(s, _)| s).map_err(|e| e.to_string());
    }
    let dial = tokio_tungstenite::connect_async_with_config(ask, Some(config), true);
    let (socket, _) = timeout(Duration::from_secs(15), dial).await.map_err(|_| "no contesta")?.map_err(|e| e.to_string())?;
    Ok(socket)
}

impl Pipe for Socket {
    async fn say(&mut self, text: String) -> bool {
        matches!(timeout(SEND, self.send(tungstenite::Message::text(text))).await, Ok(Ok(())))
    }
    async fn ping(&mut self) -> bool {
        matches!(timeout(SEND, self.send(tungstenite::Message::Ping(Vec::new().into()))).await, Ok(Ok(())))
    }
    async fn hear(&mut self) -> Option<Option<String>> {
        match self.next().await?.ok()? {
            tungstenite::Message::Text(text) => Some(Some(text.to_string())),
            tungstenite::Message::Close(_) => None,
            _ => Some(None),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::call::Calls;
    use crate::web::Web;

    struct App {
        team: Arc<Team>,
        news: mpsc::UnboundedReceiver<News>,
        dir: PathBuf,
    }

    impl App {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("videollamadas-{}", secret()));
            let (tx, news) = mpsc::unbounded_channel();
            let team = Team::load(dir.join("companeros.json"), Box::new(move |n| drop(tx.send(n))));
            team.set_card(Card { name: name.into(), photo: String::new() }).unwrap();
            App { team, news, dir }
        }
        async fn until<T>(&mut self, mut find: impl FnMut(News) -> Option<T>) -> T {
            let look = async {
                loop {
                    let news = self.news.recv().await.unwrap();
                    if let Some(found) = find(news) {
                        return found;
                    }
                }
            };
            timeout(Duration::from_secs(8), look).await.expect("no llega")
        }
        /// Espera a ver así a su único compañero.
        async fn sees(&mut self, name: &str, mood: Mood) -> String {
            let fits = |view: &View| view.friends.iter().find(|f| f.name == name && f.mood == mood).map(|f| f.id.clone());
            if let Some(id) = fits(&self.team.view()) {
                return id;
            }
            self.until(|n| if let News::View { view } = n { fits(&view) } else { None }).await
        }
    }

    impl Drop for App {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    /// Dos apps que ya son compañeras. Nico tiene el link fijo.
    async fn two() -> (App, App, String) {
        let (nico, ana) = (App::new("Nico"), App::new("Ana"));
        let web = Web::bind().unwrap();
        let host = format!("127.0.0.1:{}", web.port);
        tokio::spawn(web.serve(Arc::new(Calls::default()), Some(nico.team.clone())));
        let link = format!("{}/c/{}", site(&host), nico.team.invite().unwrap());
        ana.team.join(&format!("Instala la app y pega esto: {link}"), None).unwrap();
        (nico, ana, host)
    }

    /// La sala la ve quien puede entrar en ella, también si llega después, y sin ella abierta no se entra.
    #[tokio::test]
    async fn la_sala_abierta() {
        let (mut nico, mut ana, host) = two().await;
        let his = ana.sees("Nico", Mood::Active).await;
        let hers = nico.sees("Ana", Mood::Active).await;
        ana.team.enter(&his).unwrap();
        assert!(ana.until(|n| if let News::Come { way, .. } = n { Some(way) } else { None }).await.is_none());
        nico.team.set_room(Some(vec!["Nico".into()]));
        let room = |n| if let News::View { view } = n { view.friends[0].room.clone() } else { None };
        assert_eq!(ana.until(room).await, ["Nico"]);
        // Se corta y vuelve: sigue abierta.
        ana.team.wake();
        assert_eq!(ana.until(room).await, ["Nico"]);
        nico.sees("Ana", Mood::Active).await;
        ana.team.enter(&his).unwrap();
        assert_eq!(nico.until(|n| if let News::Enter { id } = n { Some(id) } else { None }).await, hers);
        let way = Way { link: format!("{}/r/abc-defg-hij", site(&host)), pass: "p".into() };
        nico.team.come(&hers, Some(way.clone()));
        assert_eq!(ana.until(|n| if let News::Come { way, .. } = n { Some(way) } else { None }).await, Some(way));
        // Ana no tiene link fijo: su sala no le sirve a Nico, y no se la cuenta.
        ana.team.set_room(Some(vec!["Ana".into()]));
        nico.team.set_room(None);
        ana.until(|n| if let News::View { view } = n { view.friends[0].room.is_none().then_some(()) } else { None }).await;
        assert!(nico.team.view().friends[0].room.is_none());
    }

    #[test]
    fn verde_naranja_gris_y_rojo() {
        let min = |n: u64| Duration::from_secs(n * 60);
        assert_eq!(mood(min(0), false, false), Mood::Active);
        assert_eq!(mood(min(4), false, false), Mood::Active);
        assert_eq!(mood(min(6), false, false), Mood::Idle);
        assert_eq!(mood(min(61), false, false), Mood::Away);
        assert_eq!(mood(min(61), true, false), Mood::Active, "en una llamada se está");
        assert_eq!(mood(min(0), true, true), Mood::Busy, "no molestar manda");
    }

    #[test]
    fn solo_pasa_una_foto_de_verdad() {
        let photo = |p: &str| Card { name: " Ana ".into(), photo: p.into() }.clean().photo;
        assert_eq!(photo("data:image/jpeg;base64,AAAA"), "data:image/jpeg;base64,AAAA");
        for bad in ["https://otra.com/x.png", "data:image/svg+xml;base64,AAAA", "data:image/png;base64,\" onerror=", &format!("data:image/png;base64,{}", "A".repeat(PHOTO_MAX + 1))] {
            assert_eq!(photo(bad), "");
        }
    }

    #[test]
    fn invitaciones_que_valen() {
        let code = "A".repeat(32);
        assert_eq!(parse(&format!("Pega esto: https://Llamadas.midominio.com/c/{code}")), Some(("llamadas.midominio.com".into(), code.clone())));
        for bad in [format!("http://midominio.com/c/{code}"), format!("https://a@b.com/c/{code}"), format!("https://b.com:99/c/{code}"), "https://b.com/c/corto".into(), "hola".into()] {
            assert_eq!(parse(&bad), None, "{bad}");
        }
    }

    #[tokio::test]
    async fn dos_apps_se_ven_se_llaman_y_se_despiden() {
        let (mut nico, mut ana, host) = two().await;
        let her = nico.sees("Ana", Mood::Active).await;
        let him = ana.sees("Nico", Mood::Active).await;
        assert!(!ana.team.view().friends[0].pending, "el código ya está gastado");

        // Ana se va a comer.
        ana.team.set_quiet(Duration::from_secs(7 * 60));
        nico.sees("Ana", Mood::Idle).await;
        assert!(nico.team.view().friends[0].quiet >= 7 * 60);
        ana.team.set_quiet(Duration::from_secs(2 * 60 * 60));
        nico.sees("Ana", Mood::Away).await;
        ana.team.set_quiet(Duration::ZERO);
        nico.sees("Ana", Mood::Active).await;

        // Nico la llama a su ordenador.
        let way = Way { link: format!("{}/r/abc-defg-hij", site(&host)), pass: "pase".into() };
        nico.team.ring(&her, Some(way.clone())).unwrap();
        let got = ana.until(|n| if let News::Ring { way, .. } = n { Some(way) } else { None }).await;
        assert_eq!(got, Some(way.clone()));
        ana.team.answer(&him, Some(No::Declined), None);
        assert_eq!(nico.until(|n| if let News::Answer { no, .. } = n { no } else { None }).await, No::Declined);

        // Un link que no es de Nico no se sigue. Y Ana, que no tiene link fijo, no puede mandar ninguno.
        nico.team.ring(&her, Some(Way { link: "https://otra.com/r/abc".into(), pass: String::new() })).unwrap();
        ana.team.ring(&him, Some(way)).unwrap();
        // No molestar: ni suena, y se entera quien llama.
        ana.team.set(Some(true), None, None).unwrap();
        nico.sees("Ana", Mood::Busy).await;
        nico.team.ring(&her, None).unwrap();
        assert_eq!(nico.until(|n| match n { News::Answer { no, .. } => no, News::Ring { .. } => panic!("un link ajeno"), _ => None }).await, No::Busy);
        ana.until(|n| match n { News::Missed { .. } => Some(()), News::Ring { .. } => panic!("un link ajeno"), _ => None }).await;

        // Si Nico la quita, Ana se entera y no insiste.
        nico.team.forget(&her).unwrap();
        ana.until(|n| matches!(n, News::Dropped { .. }).then_some(())).await;
        assert_eq!(ana.team.count(), 0);
    }

    #[tokio::test]
    async fn la_invitacion_vale_una_vez_y_se_recuerda() {
        let (mut nico, mut ana, host) = two().await;
        nico.sees("Ana", Mood::Active).await;
        ana.sees("Nico", Mood::Active).await;
        assert!(nico.team.lock().saved.invites.is_empty());

        let mut eva = App::new("Eva");
        eva.team.join(&format!("{}/c/{}", site(&host), "A".repeat(32)), None).unwrap();
        eva.until(|n| matches!(n, News::Dropped { .. }).then_some(())).await;
        assert_eq!(nico.team.count(), 1, "sin código no se entra");

        // Ana cierra la app y otro día la abre.
        let saved = std::fs::read(ana.dir.join("companeros.json")).unwrap();
        for (_, task) in ana.team.lock().dialing.drain() {
            task.abort();
        }
        nico.sees("Ana", Mood::Off).await;
        let mut later = App::new("Ana");
        std::fs::write(later.dir.join("companeros.json"), saved).unwrap();
        let (tx, news) = mpsc::unbounded_channel();
        later.team = Team::load(later.dir.join("companeros.json"), Box::new(move |n| drop(tx.send(n))));
        later.news = news;
        later.team.start();
        nico.sees("Ana", Mood::Active).await;
        later.sees("Nico", Mood::Active).await;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(nico.dir.join("companeros.json")).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600, "lleva llaves");
        }
    }

    /// El camino de verdad: de casa de Ana a Cloudflare y de ahí a la de Nico, cifrado. Gasta un link al azar.
    #[tokio::test]
    #[ignore = "habla con Cloudflare"]
    async fn por_internet_se_ven_y_no_se_cortan() {
        use crate::tunnel::{Link, Tunnel, Way as Path};
        let (mut nico, mut ana) = (App::new("Nico"), App::new("Ana"));
        let web = Web::bind().unwrap();
        let (port, proof) = (web.port, web.proof.clone());
        tokio::spawn(web.serve(Arc::new(Calls::default()), Some(nico.team.clone())));
        let (tx, mut links) = mpsc::unbounded_channel();
        let tunnel = Tunnel::open(Path::Random, port, proof, Arc::new(move |link| drop(tx.send(link))));
        let look = async {
            loop {
                if let Link::Ready { url } = links.recv().await.unwrap() {
                    return url;
                }
            }
        };
        let url = timeout(Duration::from_secs(60), look).await.expect("sin túnel");
        ana.team.join(&format!("{}/c/{}", url.trim_end_matches('/'), nico.team.invite().unwrap()), None).unwrap();
        nico.sees("Ana", Mood::Active).await;
        let him = ana.sees("Nico", Mood::Active).await;
        // Más de lo que se aguanta sin oír nada: si los latidos no cruzaran, ya se habría cortado.
        tokio::time::sleep(SILENCE + Duration::from_secs(12)).await;
        assert_eq!(ana.team.lock().live[&him].conn, 1, "sigue siendo la primera conexión");
        ana.team.ring(&him, None).unwrap();
        nico.until(|n| matches!(n, News::Ring { .. }).then_some(())).await;
        tunnel.close().await;
    }
}

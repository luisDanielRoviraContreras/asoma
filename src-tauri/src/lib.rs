//! La app de escritorio: una ventana con la interfaz y, dentro del mismo programa, el servidor
//! al que entran los invitados.

pub mod bubbles;
pub mod call;
mod cloudflared;
mod dns;
#[cfg(target_os = "macos")]
mod frame;
#[cfg(target_os = "macos")]
mod ink;
#[cfg(target_os = "macos")]
mod menu;
mod idle;
mod mini;
mod notes;
pub mod own;
#[cfg(target_os = "macos")]
mod phone;
#[cfg(target_os = "macos")]
mod recap;
pub mod relay;
pub mod remote;
mod save;
#[cfg(target_os = "macos")]
mod sound;
pub mod team;
pub mod tunnel;
mod update;
pub mod web;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewWindowBuilder, WindowEvent};
use tokio::sync::{Notify, watch};
use tokio::task::JoinHandle;
use tokio::time::timeout;

use bubbles::Bubbles;
use tauri::utils::config::BackgroundThrottlingPolicy;
use call::{Calls, Ice};
use own::{Memory, Named, Own, Permit};
use relay::Relay;
use save::Shelf;
use team::{Card, News, No, Team, View};
use tunnel::{Link, Report, Tunnel, Way};
use web::Web;

/// Lo que se espera al link fijo antes de abrir uno al azar para la llamada.
const PATIENCE: Duration = Duration::from_secs(8);

struct Desk {
    app: AppHandle,
    calls: Arc<Calls>,
    port: u16,
    proof: String,
    memory: Memory,
    own: Mutex<Option<Own>>,
    /// Cómo va el link fijo y cómo va el de esta llamada.
    fixed: watch::Sender<Link>,
    random: watch::Sender<Link>,
    /// El túnel del link fijo. Sigue abierto entre llamadas, para que quien llegue antes pueda esperar en la puerta.
    door: tokio::sync::Mutex<Option<Tunnel>>,
    live: tokio::sync::Mutex<Live>,
    permit: tokio::sync::Mutex<Option<Permit>>,
    give_up: Notify,
}

/// Lo que solo existe mientras hay llamada. Al terminar, y sin link fijo, este equipo deja de ser accesible.
#[derive(Default)]
struct Live {
    round: u64,
    opening: Option<JoinHandle<()>>,
    tunnel: Option<Tunnel>,
    relay: Option<Relay>,
}

impl Live {
    async fn stop(&mut self) {
        self.round += 1;
        if let Some(opening) = self.opening.take() {
            opening.abort();
        }
        if let Some(tunnel) = self.tunnel.take() {
            tunnel.close().await;
        }
        if let Some(relay) = self.relay.take() {
            relay.close().await;
        }
    }
}

impl Desk {
    /// El link que se reparte ahora mismo.
    fn link(&self) -> Link {
        best(&self.fixed.borrow(), &self.random.borrow())
    }

    fn tell(&self, which: &watch::Sender<Link>, link: Link) {
        which.send_replace(link);
        let _ = self.app.emit("link", self.link());
    }

    fn open(self: &Arc<Self>, way: Way, which: fn(&Desk) -> &watch::Sender<Link>) -> Tunnel {
        let desk = self.clone();
        let report: Report = Arc::new(move |link| desk.tell(which(&desk), link));
        Tunnel::open(way, self.port, self.proof.clone(), report)
    }

    fn own(&self) -> Option<Own> {
        self.own.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn set_own(&self, own: Option<Own>) {
        self.calls.stand(own.clone().filter(|o| o.on));
        *self.own.lock().unwrap_or_else(|e| e.into_inner()) = own;
    }

    fn change_own(&self, edit: impl FnOnce(&mut Own)) -> Result<Option<Own>, String> {
        let mut own = self.own();
        if let Some(own) = &mut own {
            edit(own);
            self.memory.save(own).map_err(|e| format!("No se ha podido guardar: {e}"))?;
        }
        self.set_own(own.clone());
        Ok(own)
    }

    /// Abre o cierra el link fijo, según esté.
    async fn settle(self: Arc<Self>) {
        let mut door = self.door.lock().await;
        if let Some(tunnel) = door.take() {
            tunnel.close().await;
        }
        let Some(own) = self.own().filter(|o| o.on) else { return self.tell(&self.fixed, Link::Off) };
        self.tell(&self.fixed, Link::Opening);
        match self.memory.key(&own.host).await {
            Ok(key) => *door = Some(self.open(Way::Own { host: own.host, key }, |d| &d.fixed)),
            Err(why) => self.tell(&self.fixed, Link::Failed { why }),
        }
    }

    /// Abre el link al azar de esta llamada. Si hay uno fijo, solo cuando no responde.
    async fn open_random(self: Arc<Self>, round: u64) {
        let mut fixed = self.fixed.subscribe();
        if *fixed.borrow() != Link::Off {
            silence(&mut fixed).await;
        }
        let mut live = self.live.lock().await;
        if live.round == round {
            live.tunnel = Some(self.open(Way::Random, |d| &d.random));
        }
    }

    async fn connect(self: &Arc<Self>, held: &mut Option<Permit>, label: &str, name: String, replace: bool) -> Result<Connected, String> {
        if held.is_none() {
            let page = |url: &str| drop(self.app.emit("own-page", url));
            *held = Some(Permit::ask(page).await?);
            // La persona estaba en el navegador: que vea que ya está.
            show(&self.app);
        }
        let _ = self.app.emit("own-page", "");
        let Some(permit) = held.as_mut() else { return Err("Falta el permiso de Cloudflare".into()) };
        let before = self.own();
        let mut named = permit.name(label, replace).await?;
        // El nombre que ya era de este link se puede volver a usar sin preguntar.
        if matches!(&named, Named::Taken(host) if before.as_ref().is_some_and(|o| o.host == *host)) {
            named = permit.name(label, true).await?;
        }
        let host = match named {
            Named::Done(host) => host,
            Named::Taken(host) => return Ok(Connected::Taken { host }),
        };
        let Some(key) = permit.key() else { return Err("Falta la llave del túnel".into()) };
        self.memory.keep(&host, key).await?;
        let room = before.as_ref().map_or_else(call::room_id, |o| o.room.clone());
        let own = Own { host, room, on: true, name };
        self.memory.save(&own).map_err(|e| format!("No se ha podido guardar: {e}"))?;
        if let Some(old) = before.filter(|o| o.host != own.host) {
            self.memory.drop_key(&old.host).await;
        }
        *held = None;
        self.set_own(Some(own.clone()));
        tokio::spawn(self.clone().settle());
        Ok(Connected::Done { own })
    }
}

/// El fijo, si responde. Si no, el de esta llamada.
fn best(fixed: &Link, random: &Link) -> Link {
    if fixed.ready() || *random == Link::Off { fixed.clone() } else { random.clone() }
}

/// Termina cuando el link fijo lleva un rato sin responder, o ya se sabe que no responde.
async fn silence(fixed: &mut watch::Receiver<Link>) {
    if matches!(*fixed.borrow(), Link::Failed { .. }) {
        return;
    }
    loop {
        let _ = fixed.wait_for(|l| !l.ready()).await;
        if timeout(PATIENCE, fixed.wait_for(Link::ready)).await.is_err() {
            return;
        }
    }
}

/// Trae delante la ventana de la llamada, esté tapada, minimizada o escondida con ⌘H.
fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(target_os = "macos")]
        mini::unhide();
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = app.emit("shown", ());
    }
}

/// La enseña sin quitarle el teclado a lo que se está haciendo: alguien llama. Dice si estaba escondida.
fn appear(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window("main") else { return false };
    let hidden = !window.is_visible().unwrap_or(true);
    #[cfg(target_os = "macos")]
    {
        mini::unhide();
        let _ = window.unminimize();
        if let Some(own) = mini::native::own(&window) {
            own.orderFrontRegardless();
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window.unminimize();
        let _ = window.show();
    }
    let _ = window.request_user_attention(Some(tauri::UserAttentionType::Critical));
    hidden
}

type Shared<'a> = State<'a, Arc<Desk>>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Started {
    room: String,
    host_key: String,
    server: String,
}

/// Crea la llamada y vuelve enseguida: el link tarda unos segundos y llega por el evento «link». Con `ask` nadie entra sin
/// permiso; con `help` se abre un puerto en el router.
#[tauri::command]
async fn start_call(desk: Shared<'_>, name: String, help: bool, ask: bool) -> Result<Started, String> {
    let desk = desk.inner().clone();
    let name = call::clean_name(&name).ok_or("falta tu nombre")?;
    if desk.own().is_some_and(|o| o.name != name) {
        // Si no se puede guardar, la llamada empieza igual.
        let _ = desk.change_own(|o| o.name = name.clone());
    }
    let opened = desk.calls.open(&name, ask);
    let mut live = desk.live.lock().await;
    live.stop().await;
    let ready = desk.fixed.borrow().ready();
    desk.tell(&desk.random, if ready { Link::Off } else { Link::Opening });
    live.opening = Some(tokio::spawn(desk.clone().open_random(live.round)));

    if help {
        let (desk, room, round) = (desk.clone(), opened.room.clone(), live.round);
        tokio::spawn(async move {
            match Relay::open().await {
                Ok(relay) => {
                    let mut live = desk.live.lock().await;
                    if live.round != round {
                        return relay.close().await;
                    }
                    desk.calls.set_ice(&room, vec![Ice::stun(), relay.host.clone()], vec![Ice::stun(), relay.guest.clone()]);
                    live.relay = Some(relay);
                }
                Err(why) => log::info!("sin puente propio: {why}"),
            }
        });
    }
    Ok(Started { room: opened.room, host_key: opened.host_key, server: format!("ws://127.0.0.1:{}/ws", desk.port) })
}

#[tauri::command]
async fn end_call(desk: Shared<'_>) -> Result<(), String> {
    desk.calls.close();
    desk.live.lock().await.stop().await;
    desk.tell(&desk.random, Link::Off);
    Ok(())
}

#[tauri::command]
fn link_state(desk: Shared<'_>) -> Link {
    desk.link()
}

/// Marca en la pantalla la ventana que se comparte. Dice si la ha encontrado.
#[cfg(target_os = "macos")]
#[tauri::command]
fn frame(app: AppHandle, what: frame::Shared) -> bool {
    let swap = app.clone();
    frame::show(
        &what,
        move || drop(app.emit("unshare", ())),
        // El sistema enseña sus ventanas desde la app: tiene que estar delante.
        move || {
            show(&swap);
            let _ = swap.emit("reshare", ());
        },
    )
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn unframe() {
    frame::hide();
}

/// Alguien señala o dibuja en lo que comparto.
#[cfg(target_os = "macos")]
#[tauri::command]
fn ink(ink: ink::Move) {
    frame::draw(ink);
}

/* El mando a distancia: alguien de la llamada mueve el ratón y teclea en lo que comparto, con mi permiso */

#[tauri::command]
fn control_start(source: remote::Source) -> Result<(), &'static str> {
    remote::start(source)
}

#[tauri::command]
fn control_act(acts: Vec<remote::Act>) -> Result<(), &'static str> {
    remote::act(acts)
}

#[tauri::command]
fn control_stop() {
    remote::stop();
}

/* El sonido del ordenador. En Windows lo da el navegador de la app con la pantalla */

#[cfg(target_os = "macos")]
#[tauri::command]
async fn spare_ips() -> Vec<std::net::IpAddr> {
    relay::spare_ips().await
}

/// Si este macOS deja escucharlo.
#[cfg(target_os = "macos")]
#[tauri::command]
fn sound_able() -> bool {
    sound::able()
}

/// La primera vez el Mac pide permiso, y esto espera la respuesta.
#[cfg(target_os = "macos")]
#[tauri::command]
async fn sound_start(ear: State<'_, sound::Ear>) -> Result<u32, String> {
    ear.start().await
}

/// Lo que ha sonado desde la última vez. Falla cuando ya no se escucha.
#[cfg(target_os = "macos")]
#[tauri::command]
async fn sound_read(ear: State<'_, sound::Ear>) -> Result<tauri::ipc::Response, ()> {
    ear.read().await.map(tauri::ipc::Response::new).ok_or(())
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn sound_stop(ear: State<'_, sound::Ear>) {
    ear.stop();
}

/* El móvil, por el mismo wifi */

#[cfg(target_os = "macos")]
#[tauri::command]
fn phone_start(app: AppHandle, phone: State<'_, phone::Phone>, kind: phone::Kind) {
    let server = app.path().resource_dir().unwrap_or_default().join("scrcpy-server");
    #[cfg(debug_assertions)]
    let server = if server.is_file() { server } else { Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/scrcpy-server") };
    phone.start(kind, server);
}

/// Lo que ha llegado desde la última vez. Falla cuando ya no se espera a ningún móvil.
#[cfg(target_os = "macos")]
#[tauri::command]
async fn phone_read(phone: State<'_, phone::Phone>) -> Result<tauri::ipc::Response, ()> {
    phone.read().await.map(tauri::ipc::Response::new).ok_or(())
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn phone_stop(phone: State<'_, phone::Phone>) {
    phone.stop();
}

/// Enseña o esconde la ventanita con las caras.
#[tauri::command]
fn show_mini(app: AppHandle, on: bool) {
    if on { mini::show(&app) } else { mini::hide(&app) }
}

#[tauri::command]
fn drag_mini(app: AppHandle) {
    mini::drag(&app);
}

#[tauri::command]
fn come_back(app: AppHandle) {
    show(&app);
}

/// Silenciarse desde cualquier app, sin traer esta delante: ⇧⌘M en el Mac y Ctrl+Mayús+M en Windows. La página lo pone al
/// entrar en la llamada y lo quita al salir. Dice si ha podido: en Windows lo puede tener cogido otra app.
#[tauri::command]
fn mute_key(app: AppHandle, desk: Shared<'_>, on: bool) -> bool {
    let main = if cfg!(target_os = "macos") { Modifiers::SUPER } else { Modifiers::CONTROL };
    // Las de prueba no le quitan teclas a la persona: una combinación que no puede pulsar.
    let key = if desk.memory.keychain { Shortcut::new(Some(main | Modifiers::SHIFT), Code::KeyM) } else { Shortcut::new(Some(Modifiers::all()), Code::F20) };
    let keys = app.global_shortcut();
    // Al recargar la página puede seguir puesto.
    let _ = keys.unregister(key);
    let pressed = |app: &AppHandle, _: &Shortcut, event: tauri_plugin_global_shortcut::ShortcutEvent| {
        if event.state == ShortcutState::Pressed {
            let _ = app.emit("mute", ());
        }
    };
    on && keys.on_shortcut(key, pressed).inspect_err(|e| log::info!("sin atajo para silenciar: {e}")).is_ok()
}

/* Guardar en Descargas */

#[tauri::command(async)]
fn save_begin(shelf: State<'_, Shelf>, name: String, keep: bool) -> Result<u32, String> {
    shelf.begin(&name, keep).map_err(|e| save::why(&e))
}

/// Otro trozo. Va tal cual, sin pasar por texto; de qué archivo es lo dice la cabecera.
#[tauri::command(async)]
fn save_write(shelf: State<'_, Shelf>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let id = request.headers().get("file").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok());
    let (Some(id), tauri::ipc::InvokeBody::Raw(bytes)) = (id, request.body()) else { return Err("trozo sin archivo".into()) };
    shelf.write(id, bytes).map_err(|e| save::why(&e))
}

#[tauri::command(async)]
fn save_end(shelf: State<'_, Shelf>, id: u32) -> Result<PathBuf, String> {
    shelf.end(id).map_err(|e| save::why(&e))
}

#[tauri::command(async)]
fn save_drop(shelf: State<'_, Shelf>, id: u32) {
    shelf.discard(id);
}

/// Enseña en su carpeta algo que se ha guardado antes desde aquí. Nunca lo abre.
#[tauri::command(async)]
fn reveal(shelf: State<'_, Shelf>, path: &Path) -> Result<(), String> {
    if !shelf.has(path) {
        return Err("eso no se ha guardado desde aquí".into());
    }
    tauri_plugin_opener::reveal_item_in_dir(path).map_err(|e| e.to_string())
}

/// Deja que la página reproduzca un vídeo guardado desde aquí. Solo ese archivo.
#[tauri::command(async)]
fn play_saved(app: AppHandle, shelf: State<'_, Shelf>, path: &Path) -> Result<(), String> {
    if !shelf.has(path) {
        return Err("eso no se ha guardado desde aquí".into());
    }
    app.asset_protocol_scope().allow_file(path).map_err(|e| e.to_string())
}

/* Las notas de una llamada */

#[cfg(target_os = "macos")]
#[tauri::command]
async fn recap_able() -> bool {
    recap::able().await
}

#[cfg(target_os = "macos")]
#[tauri::command(async)]
fn recap_begin(recap: State<'_, recap::Recap>) -> Result<(), String> {
    recap.begin()
}

/// Otro trozo de una voz: cuál y desde dónde, en las cabeceras.
#[cfg(target_os = "macos")]
#[tauri::command(async)]
fn recap_write(recap: State<'_, recap::Recap>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let number = |name| request.headers().get(name).and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok());
    let voice = number("voice").and_then(|n| u8::try_from(n).ok());
    let (Some(voice), Some(at), tauri::ipc::InvokeBody::Raw(bytes)) = (voice, number("at"), request.body()) else { return Err("trozo sin voz".into()) };
    recap.write(voice, at, bytes)
}

#[cfg(target_os = "macos")]
#[tauri::command(async)]
fn recap_end(recap: State<'_, recap::Recap>, call: &str, voices: Vec<recap::Voice>) -> Result<(), String> {
    recap.end(call, voices)
}

#[cfg(target_os = "macos")]
#[tauri::command]
async fn recap_next(recap: State<'_, recap::Recap>) -> Result<Option<recap::Made>, String> {
    recap.next().await
}

/* El link fijo */

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
enum Connected {
    Done {
        own: Own,
    },
    /// Ese nombre ya lleva a otro sitio. El permiso sigue en pie para probar con otro.
    Taken {
        host: String,
    },
}

#[tauri::command]
fn own_link(desk: Shared<'_>) -> Option<Own> {
    desk.own()
}

/// Conecta el dominio de la persona. Dura lo que ella tarde en dar permiso en su navegador.
#[tauri::command]
async fn connect_own(desk: Shared<'_>, label: String, name: String, replace: bool) -> Result<Connected, String> {
    let desk = desk.inner().clone();
    let label = own::tidy(&label).ok_or("Usa solo letras sin acentos, números y guiones")?;
    let mut permit = desk.permit.lock().await;
    tokio::select! {
        done = desk.connect(&mut permit, &label, name, replace) => done,
        _ = desk.give_up.notified() => Err("Cancelado".into()),
    }
}

#[tauri::command]
async fn cancel_own(desk: Shared<'_>) -> Result<(), String> {
    desk.give_up.notify_waiters();
    if let Some(permit) = desk.permit.lock().await.take() {
        permit.discard().await;
    }
    Ok(())
}

#[tauri::command]
async fn switch_own(desk: Shared<'_>, on: bool) -> Result<Option<Own>, String> {
    let own = desk.change_own(|o| o.on = on)?;
    tokio::spawn(desk.inner().clone().settle());
    Ok(own)
}

/// Otro código para el link. Con el de antes ya no se entra.
#[tauri::command]
async fn renew_own(desk: Shared<'_>) -> Result<Option<Own>, String> {
    desk.change_own(|o| o.room = call::room_id())
}

#[tauri::command]
async fn forget_own(desk: Shared<'_>) -> Result<(), String> {
    let Some(own) = desk.own() else { return Ok(()) };
    desk.set_own(None);
    desk.inner().clone().settle().await;
    desk.memory.forget(&own.host).await;
    Ok(())
}

/* Los compañeros */

type Mates<'a> = State<'a, Arc<Team>>;

#[tauri::command]
fn team(team: Mates<'_>) -> View {
    team.view()
}

#[tauri::command]
fn team_card(team: Mates<'_>, name: String, photo: String) -> Result<(), String> {
    team.set_card(Card { name, photo })
}

#[tauri::command]
fn team_set(team: Mates<'_>, busy: Option<bool>, auto: Option<bool>, bubbles: Option<bool>) -> Result<(), String> {
    team.set(busy, auto, bubbles)
}

/// El link para un compañero nuevo. Lleva a mi link fijo, así que hace falta tenerlo.
#[tauri::command]
fn team_invite(desk: Shared<'_>, team: Mates<'_>) -> Result<String, String> {
    let own = desk.own().filter(|o| o.on).ok_or("Para invitar hace falta tu link fijo encendido")?;
    Ok(format!("{}/c/{}", team::site(&own.host), team.invite()?))
}

#[tauri::command]
async fn team_join(desk: Shared<'_>, team: Mates<'_>, link: String) -> Result<(), String> {
    team.join(&link, desk.own().map(|o| o.host).as_deref())
}

#[tauri::command]
fn team_forget(team: Mates<'_>, id: String) -> Result<(), String> {
    team.forget(&id)
}

/// Cómo entra esa persona en la llamada que tengo abierta. Nada, si es en su ordenador donde se abre.
fn way_in(desk: &Desk, team: &Team, id: &str) -> Result<Option<team::Way>, String> {
    if !team.hosted_here(id) {
        return Ok(None);
    }
    let own = desk.own().ok_or("Falta tu link fijo")?;
    let (room, pass) = desk.calls.pass().ok_or("No hay llamada")?;
    Ok(Some(team::Way { link: format!("{}/r/{room}", team::site(&own.host)), pass }))
}

#[tauri::command]
fn team_ring(desk: Shared<'_>, team: Mates<'_>, id: String) -> Result<(), String> {
    team.ring(&id, way_in(&desk, &team, &id)?)
}

#[tauri::command]
fn team_cancel(team: Mates<'_>, id: String) {
    team.cancel(&id);
}

#[tauri::command]
fn team_answer(desk: Shared<'_>, team: Mates<'_>, id: String, no: Option<No>) -> Result<(), String> {
    let way = if no.is_none() { way_in(&desk, &team, &id)? } else { None };
    team.answer(&id, no, way);
    Ok(())
}

#[tauri::command]
fn team_calling(team: Mates<'_>, calling: bool, guest: bool) {
    team.set_calling(calling, guest);
}

/// Mi sala: quién está dentro. Nada, al cerrarla.
#[tauri::command]
fn team_room(team: Mates<'_>, inside: Option<Vec<String>>) {
    team.set_room(inside);
}

#[tauri::command]
fn team_enter(team: Mates<'_>, id: String) -> Result<(), String> {
    team.enter(&id)
}

#[tauri::command]
fn team_let_in(desk: Shared<'_>, team: Mates<'_>, id: String, ok: bool) {
    let way = if ok { way_in(&desk, &team, &id).ok().flatten() } else { None };
    team.come(&id, way);
}

/* Escribirse */

/// Abre la ventana en el chat con esa persona. Lo dicen las burbujas.
#[tauri::command]
fn team_talk(app: AppHandle, id: String) {
    let here = app.clone();
    let _ = app.run_on_main_thread(move || {
        show(&here);
        let _ = here.emit("talk-friend", id);
    });
}

#[tauri::command]
fn notes(team: Mates<'_>, id: String) -> Vec<notes::Line> {
    team.lines(&id)
}

#[tauri::command]
fn notes_seen(team: Mates<'_>, id: String) {
    team.seen(&id);
}

#[tauri::command]
fn note_write(team: Mates<'_>, id: String, note: notes::Note) -> Result<notes::Line, String> {
    team.write(&id, note)
}

#[tauri::command]
fn note_fetch(team: Mates<'_>, id: String, note: String, from: u64) -> bool {
    team.fetch(&id, note, from)
}

#[tauri::command]
fn note_taken(team: Mates<'_>, id: String, note: String, path: Option<PathBuf>) {
    team.taken(&id, &note, path);
}

#[tauri::command]
fn team_road(team: Mates<'_>, id: String, data: serde_json::Value) -> bool {
    team.road(&id, data)
}

/// Copia, trozo a trozo, un archivo que se deja a alguien. Así sale aunque se cierre la app o se mueva el original.
#[tauri::command]
async fn parcel_write(team: Mates<'_>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let text = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or_default().to_owned();
    let path = team.parcel(&text("note")).ok_or("Ese archivo no se puede dejar")?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("Faltan los datos".into()) };
    let first = text("first") == "1";
    let put = || -> std::io::Result<()> {
        use std::io::Write;
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let mut options = std::fs::OpenOptions::new();
        options.create(first).write(true).truncate(first).append(!first);
        options.open(&path)?.write_all(bytes)
    };
    put().map_err(|e| save::why(&e))
}

#[tauri::command]
async fn parcel_read(team: Mates<'_>, note: String, at: u64, long: usize) -> Result<tauri::ipc::Response, String> {
    let path = team.parcel(&note).ok_or("Ese archivo no está")?;
    notes::read_part(&path, at, long.min(4 << 20)).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
}

#[tauri::command]
fn parcel_drop(team: Mates<'_>, note: String) {
    if let Some(path) = team.parcel(&note) {
        let _ = std::fs::remove_file(path);
    }
}

/// Pone la versión nueva, ya bajada, y se vuelve a abrir.
#[tauri::command]
fn update_install(app: AppHandle, tucked: bool) -> Result<(), String> {
    update::install(&app, tucked)
}

/// Pide a la ventana principal que llame. Lo dicen las burbujas.
#[tauri::command]
fn team_call(app: AppHandle, id: String) {
    show(&app);
    let _ = app.emit("call-friend", id);
}

/// Abrirse al encender el ordenador, sin ventana. Sin `on`, dice si está puesto.
#[tauri::command]
fn at_login(app: AppHandle, on: Option<bool>) -> Result<bool, String> {
    use tauri_plugin_autostart::ManagerExt;
    // En las pruebas no está: no se apunta nada en el ordenador de la persona.
    if app.try_state::<tauri_plugin_autostart::AutoLaunchManager>().is_none() {
        return Ok(false);
    }
    let auto = app.autolaunch();
    match on {
        Some(true) => auto.enable(),
        Some(false) => auto.disable(),
        None => Ok(()),
    }
    .and_then(|()| auto.is_enabled())
    .map_err(|e| e.to_string())
}

/// Con compañeros, cerrar la ventana no cierra la app: ellos siguen viendo cómo estoy, y yo a ellos.
#[tauri::command]
fn tuck_away(app: AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
}

#[tauri::command]
fn is_tucked(app: AppHandle) -> bool {
    app.get_webview_window("main").is_some_and(|w| !w.is_visible().unwrap_or(true))
}

#[tauri::command]
fn bubbles_grab(app: AppHandle, x: f64, y: f64) {
    bubbles::grab(&app, x, y);
}

#[tauri::command]
fn bubbles_drag(app: AppHandle) {
    bubbles::drag(&app);
}

#[tauri::command]
fn bubbles_drop(app: AppHandle) -> bool {
    bubbles::drop_them(&app)
}

#[tauri::command]
fn bubbles_left(app: AppHandle) -> bool {
    bubbles::on_left(&app)
}

#[tauri::command]
fn bubbles_tag(app: AppHandle, size: Option<(f64, f64)>, middle: f64) {
    bubbles::show_tag(&app, size, middle);
}

#[tauri::command]
fn bubbles_menu(app: AppHandle, id: String) -> Result<(), String> {
    bubbles::menu(&app, &id).map_err(|e| e.to_string())
}

/// Lo que pasa entre compañeros, contado a las ventanas.
fn spread(app: &AppHandle, news: &News) {
    match news {
        News::View { .. } => bubbles::set(app, app.state::<Arc<Team>>().bubbles()),
        News::Ring { .. } => {
            let _ = app.emit("team", news);
            // Las ventanas del Mac solo se tocan desde el hilo principal, y esto viene de la conexión.
            let here = app.clone();
            let _ = app.run_on_main_thread(move || drop(here.emit("ring-shown", appear(&here))));
            return;
        }
        _ => {}
    }
    let _ = app.emit("team", news);
}

/// Cada poco: cuánto hace que la persona no toca nada, y si el ordenador ha estado dormido.
async fn watch_over(app: AppHandle, pretend: Option<PathBuf>) {
    let team = app.state::<Arc<Team>>().inner().clone();
    let every = Duration::from_secs(if cfg!(target_os = "linux") { 10 } else { 2 });
    loop {
        let before = std::time::SystemTime::now();
        tokio::time::sleep(every).await;
        if before.elapsed().is_ok_and(|gap| gap > every + Duration::from_secs(20)) {
            team.wake();
        }
        // En las pruebas se le dice, en segundos: nadie va a esperar una hora.
        let told = pretend.as_ref().map(|file| std::fs::read_to_string(file).ok().and_then(|text| text.trim().parse().ok()).unwrap_or(0));
        let quiet = match told {
            Some(seconds) => Some(Duration::from_secs(seconds)),
            None => idle::quiet().await,
        };
        team.set_quiet(quiet.unwrap_or_default());
        let here = app.clone();
        let _ = app.run_on_main_thread(move || bubbles::settle(&here, false));
    }
}

/// Con las ventanas escondidas, macOS frena a los programas. Este tiene que contestar a sus compañeros a tiempo.
#[cfg(target_os = "macos")]
fn stay_quick() {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObjectProtocol, ProtocolObject};
    use objc2::{class, msg_send};
    // Lo ha pedido la persona, y no impide que el ordenador se duerma.
    const USER_ASKED: u64 = 0x00EF_FFFF;
    let why = objc2_foundation::NSString::from_str("Compañeros conectados");
    // SAFETY: firma pública de NSProcessInfo. Dura lo que dure la app, así que no se suelta.
    let token: Retained<ProtocolObject<dyn NSObjectProtocol>> = unsafe {
        let info: *mut AnyObject = msg_send![class!(NSProcessInfo), processInfo];
        msg_send![info, beginActivityWithOptions: USER_ASKED, reason: &*why]
    };
    std::mem::forget(token);
}

/// Con esto se abre sola al encender el ordenador: sin ventana.
const TUCKED: &str = "--escondida";

pub fn run() {
    // En Wayland no se pueden colocar ventanas, y las burbujas van pegadas a un lado.
    #[cfg(target_os = "linux")]
    if std::env::var_os("GDK_BACKEND").is_none() && std::env::var_os("DISPLAY").is_some() {
        // SAFETY: es lo primero que hace el programa, con un solo hilo.
        unsafe { std::env::set_var("GDK_BACKEND", "x11") };
    }
    run_with(None, |_| {});
}

/// `ready` recibe la app con su ventana recién creada. Con `data`, todo se guarda en esa carpeta: es para las pruebas.
pub fn run_with(data: Option<PathBuf>, ready: impl FnOnce(&AppHandle) + 'static) {
    #[cfg(debug_assertions)]
    if data.is_some() {
        *remote::PRETEND.lock().unwrap() = Some(Vec::new());
    }
    let mut builder = tauri::Builder::default();
    // Las de prueba no se mezclan con la que la persona tenga abierta.
    if data.is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)));
        builder = builder.plugin(tauri_plugin_autostart::Builder::new().arg(TUCKED).build());
    }
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu::build);
    let app = builder
        .on_menu_event(|app, event| match event.id().as_ref() {
            // Pasa por la ventana, que en plena llamada pregunta antes.
            "salir" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                }
                let _ = app.emit("quit", ());
            }
            "abrir" => show(app),
            other => {
                if let Some(id) = other.strip_prefix(bubbles::WRITE) {
                    team_talk(app.clone(), id.into());
                } else if let Some(id) = bubbles::chosen(app, other) {
                    team_call(app.clone(), id);
                }
            }
        })
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .invoke_handler(tauri::generate_handler![
            start_call,
            end_call,
            link_state,
            #[cfg(target_os = "macos")]
            frame,
            #[cfg(target_os = "macos")]
            unframe,
            #[cfg(target_os = "macos")]
            ink,
            #[cfg(target_os = "macos")]
            spare_ips,
            #[cfg(target_os = "macos")]
            sound_able,
            #[cfg(target_os = "macos")]
            sound_start,
            #[cfg(target_os = "macos")]
            sound_read,
            #[cfg(target_os = "macos")]
            sound_stop,
            #[cfg(target_os = "macos")]
            phone_start,
            #[cfg(target_os = "macos")]
            phone_read,
            #[cfg(target_os = "macos")]
            phone_stop,
            control_start,
            control_act,
            control_stop,
            show_mini,
            drag_mini,
            come_back,
            mute_key,
            save_begin,
            save_write,
            save_end,
            save_drop,
            reveal,
            play_saved,
            #[cfg(target_os = "macos")]
            recap_able,
            #[cfg(target_os = "macos")]
            recap_begin,
            #[cfg(target_os = "macos")]
            recap_write,
            #[cfg(target_os = "macos")]
            recap_end,
            #[cfg(target_os = "macos")]
            recap_next,
            own_link,
            connect_own,
            cancel_own,
            switch_own,
            renew_own,
            forget_own,
            team,
            team_card,
            team_set,
            team_invite,
            team_join,
            team_forget,
            team_ring,
            team_cancel,
            team_answer,
            team_calling,
            team_room,
            team_enter,
            team_let_in,
            notes,
            notes_seen,
            team_talk,
            note_write,
            note_fetch,
            note_taken,
            team_road,
            parcel_write,
            parcel_read,
            parcel_drop,
            update_install,
            team_call,
            at_login,
            tuck_away,
            is_tucked,
            bubbles_grab,
            bubbles_drag,
            bubbles_drop,
            bubbles_left,
            bubbles_tag,
            bubbles_menu
        ])
        .setup(|app| {
            let web = Web::bind()?;
            let calls = Arc::new(Calls::default());
            #[cfg(target_os = "macos")]
            app.manage(sound::Ear::new(data.is_some()));
            // En las pruebas, tampoco la carpeta de descargas de la persona.
            app.manage(Shelf::new(match &data {
                Some(dir) => dir.join("descargas"),
                None => app.path().download_dir()?,
            }));
            let memory = match data {
                Some(dir) => Memory { dir, keychain: false },
                None => Memory { dir: app.path().app_config_dir()?, keychain: true },
            };
            #[cfg(target_os = "macos")]
            app.manage(recap::Recap::new(memory.dir.join("notas")));
            #[cfg(target_os = "macos")]
            app.manage(phone::Phone::new(memory.dir.join("android")));
            let handle = app.handle().clone();
            let team = Team::load(memory.dir.join("companeros.json"), Box::new(move |news| spread(&handle, &news)));
            app.manage(team.clone());
            app.manage(update::Ready::default());
            let test = cfg!(debug_assertions) && !memory.keychain;
            tauri::async_runtime::spawn(update::watch(app.handle().clone(), team.clone(), test));
            app.manage(Bubbles::load(memory.dir.join("burbujas.json")));
            let pretend = (cfg!(debug_assertions) && !memory.keychain).then(|| memory.dir.join("quieto"));
            let port = web.port;
            let desk = Arc::new(Desk {
                app: app.handle().clone(),
                calls: calls.clone(),
                port: web.port,
                proof: web.proof.clone(),
                own: Mutex::default(),
                fixed: Default::default(),
                random: Default::default(),
                door: Default::default(),
                live: Default::default(),
                permit: Default::default(),
                give_up: Notify::new(),
                memory,
            });
            app.manage(desk.clone());
            own::sweep();
            desk.set_own(desk.memory.load().map(|mut own| {
                // En las pruebas, el link fijo es este mismo equipo.
                if cfg!(debug_assertions) && own.host == "127.0.0.1" {
                    own.host = format!("127.0.0.1:{port}");
                }
                own
            }));
            #[cfg(target_os = "macos")]
            stay_quick();
            let mates = team.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = web.serve(calls, Some(mates)).await {
                    log::error!("el servidor se ha parado: {e}");
                }
            });
            tauri::async_runtime::spawn(desk.clone().settle());
            tauri::async_runtime::spawn(count_waiting(desk));

            let (main, app) = (&app.config().app.windows[0], app.handle());
            let own = app.clone();
            let tucked = update::was_tucked(app) || (team.count() > 0 && std::env::args().any(|arg| arg == TUCKED));
            WebviewWindowBuilder::from_config(app, main)?
                .visible(!tucked)
                // Escondida también tiene que enterarse de que llaman: WebKit la dormiría.
                .background_throttling(BackgroundThrottlingPolicy::Disabled)
                .on_new_window(move |url, features| mini::create(&own, url, features))
                .build()?;
            tauri::async_runtime::spawn(watch_over(app.clone(), pretend));
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                team.start();
                bubbles::set(&app, team.bubbles());
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("no se pudo arrancar la app");

    let mut ready = Some(ready);
    app.run(move |app, event| match event {
        RunEvent::Ready => {
            if let Some(ready) = ready.take() {
                ready(app);
            }
        }
        // Escondida, la ventanita dejaría la app abierta sin que se viera nada.
        RunEvent::WindowEvent { label, event: WindowEvent::Destroyed, .. } if label == "main" => {
            mini::close(app);
            bubbles::close(app);
        }
        // Se ha pulsado su icono en el Dock.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { has_visible_windows: _, .. } => show(app),
        RunEvent::Exit => {
            app.state::<Shelf>().close();
            #[cfg(target_os = "macos")]
            app.state::<recap::Recap>().discard();
            let desk = app.state::<Arc<Desk>>().inner().clone();
            tauri::async_runtime::block_on(async move {
                desk.calls.close();
                desk.give_up.notify_waiters();
                let _ = timeout(Duration::from_secs(4), async {
                    desk.live.lock().await.stop().await;
                    if let Some(tunnel) = desk.door.lock().await.take() {
                        tunnel.close().await;
                    }
                    if let Some(permit) = desk.permit.lock().await.take() {
                        permit.discard().await;
                    }
                })
                .await;
            });
        }
        _ => {}
    });
}

/// Avisa a la ventana de cuánta gente espera en la puerta del link fijo.
async fn count_waiting(desk: Arc<Desk>) {
    let mut before = 0;
    let mut every = tokio::time::interval(Duration::from_secs(1));
    loop {
        every.tick().await;
        let now = desk.calls.waiting();
        // Mientras haya alguien se repite: si la ventana aún se estaba abriendo, el primer aviso se pierde.
        if now != before || now > 0 {
            before = now;
            let _ = desk.app.emit("waiting", now);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(url: &str) -> Link {
        Link::Ready { url: url.into() }
    }
    fn down() -> Link {
        Link::Failed { why: "x".into() }
    }

    #[test]
    fn se_reparte_el_fijo_si_responde_y_si_no_el_de_la_llamada() {
        assert_eq!(best(&at("fijo"), &at("azar")), at("fijo"));
        assert_eq!(best(&down(), &at("azar")), at("azar"));
        assert_eq!(best(&down(), &Link::Opening), Link::Opening);
        assert_eq!(best(&Link::Opening, &Link::Off), Link::Opening);
        assert_eq!(best(&Link::Off, &at("azar")), at("azar"));
        assert_eq!(best(&Link::Off, &Link::Off), Link::Off);
    }

    #[tokio::test(start_paused = true)]
    async fn el_de_al_azar_espera_a_que_el_fijo_no_responda() {
        let (tell, mut link) = watch::channel(Link::Opening);
        let began = tokio::time::Instant::now();
        let waiting = tokio::spawn(async move { silence(&mut link).await });
        tokio::time::sleep(Duration::from_secs(3)).await;
        tell.send_replace(at("fijo"));
        tokio::time::sleep(Duration::from_secs(600)).await;
        assert!(!waiting.is_finished(), "mientras responde no hace falta otro");
        tell.send_replace(down());
        tokio::time::sleep(Duration::from_secs(2)).await;
        tell.send_replace(at("fijo"));
        tokio::time::sleep(Duration::from_secs(60)).await;
        assert!(!waiting.is_finished(), "un corte breve tampoco cuenta");
        tell.send_replace(down());
        waiting.await.unwrap();
        assert_eq!(began.elapsed().as_secs(), 3 + 600 + 2 + 60 + PATIENCE.as_secs());

        let (_tell, mut link) = watch::channel(down());
        let began = tokio::time::Instant::now();
        silence(&mut link).await;
        assert_eq!(began.elapsed().as_secs(), 0, "si al llamar ya se sabe que no responde, no se espera");
    }
}

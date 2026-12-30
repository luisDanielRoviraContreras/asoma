//! Las burbujas de los compañeros: una columna de caras pegada a un lado de la pantalla, encima de todo. Se arrastra
//! desde cualquiera y, al soltarla, vuelve al lado más cercano como tirada por un muelle.
//!
//! Es una ventana transparente que se mueve entera. Las caras las pinta la página (`Bubbles.vue`), y el movimiento va
//! aquí, igual en los tres sistemas. En Wayland los programas no pueden colocar sus ventanas: allí se va por X11.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::utils::config::{BackgroundThrottlingPolicy, Color};
use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{AppHandle, LogicalSize, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};

use crate::team::Team;

pub const LABEL: &str = "burbujas";
/// La etiqueta con el nombre, que sale al lado de la que se señala.
pub const TAG: &str = "ficha";
/// Lo que ocupan. La página usa los mismos números.
const WIDTH: f64 = 76.0;
const EACH: f64 = 64.0;
const AROUND: f64 = 12.0;
/// El muelle: cuánto tira y cuánto frena. Se pasa un poco y vuelve.
const PULL: f64 = 210.0;
const DRAG: f64 = 18.5;
/// Al soltarlas con impulso, dónde estarían al cabo de este rato decide el lado.
const THROW: f64 = 0.16;

#[derive(Clone, Copy, Debug, PartialEq)]
struct Area {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl Area {
    #[cfg(target_os = "macos")]
    fn holds(&self, x: f64, y: f64) -> bool {
        (self.x..self.x + self.w).contains(&x) && (self.y..self.y + self.h).contains(&y)
    }
}

/// En qué lado están y a qué altura: 0 arriba del todo, 1 abajo.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
struct Place {
    left: bool,
    high: f64,
}

impl Default for Place {
    fn default() -> Self {
        Place { left: false, high: 0.3 }
    }
}

impl Place {
    fn at(&self, free: Area, w: f64, h: f64) -> (f64, f64) {
        let x = if self.left { free.x } else { free.x + free.w - w };
        (x, free.y + self.high.clamp(0.0, 1.0) * (free.h - h).max(0.0))
    }

    /// Donde caen al soltarlas ahí, yendo a esa velocidad.
    fn nearest(free: Area, now: (f64, f64), speed: (f64, f64), w: f64, h: f64) -> Self {
        let (x, y) = (now.0 + speed.0 * THROW, now.1 + speed.1 * THROW);
        let room = (free.h - h).max(1.0);
        Place { left: x + w / 2.0 < free.x + free.w / 2.0, high: ((y - free.y) / room).clamp(0.0, 1.0) }
    }
}

/// Un instante del muelle: nueva posición y nueva velocidad.
fn spring(at: f64, speed: f64, to: f64, dt: f64) -> (f64, f64) {
    let speed = speed + (PULL * (to - at) - DRAG * speed) * dt;
    (at + speed * dt, speed)
}

type Point = (f64, f64);
/// Por dónde han pasado en la mano.
type Trail = VecDeque<(Instant, f64, f64)>;

#[derive(Default)]
struct State {
    file: PathBuf,
    place: Place,
    count: usize,
    /// Cogidas: a qué distancia del ratón está su esquina, y por dónde han pasado.
    held: Option<(Point, Trail)>,
    /// Volviendo a su lado: posición, velocidad y cuándo se movieron.
    flying: Option<(Point, Point, Instant)>,
}

pub struct Bubbles(Mutex<State>);

impl Bubbles {
    pub fn load(file: PathBuf) -> Self {
        let place = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Bubbles(Mutex::new(State { file, place, ..Default::default() }))
    }
    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn state(app: &AppHandle) -> tauri::State<'_, Bubbles> {
    app.state::<Bubbles>()
}

/// Deja a la vista las de `count` compañeros. Con ninguno, no hay ventana. Desde cualquier hilo.
pub fn set(app: &AppHandle, count: usize) {
    let before = std::mem::replace(&mut state(app).lock().count, count);
    if before == count {
        return;
    }
    let app = app.clone();
    // En Windows, crear una ventana desde el hilo principal a mitad de un aviso lo dejaría esperándose a sí mismo.
    tauri::async_runtime::spawn(async move {
        if count == 0 {
            return close(&app);
        }
        let Some(window) = app.get_webview_window(LABEL).or_else(|| create(&app)) else { return };
        let _ = window.set_size(LogicalSize::new(WIDTH, height(&window, count)));
        let here = app.clone();
        let _ = app.run_on_main_thread(move || {
            if before == 0 {
                settle(&here, true);
                #[cfg(target_os = "macos")]
                native::show(&window);
                #[cfg(not(target_os = "macos"))]
                let _ = window.show();
            } else {
                settle(&here, false);
            }
        });
    });
}

/// Con muchos compañeros en una pantalla baja, la columna se desplaza por dentro.
fn height(window: &WebviewWindow, count: usize) -> f64 {
    let most = window.primary_monitor().ok().flatten().map_or(f64::MAX, |m| m.work_area().size.height as f64 / m.scale_factor());
    (EACH * count as f64 + AROUND).min(most)
}

pub fn close(app: &AppHandle) {
    for label in [TAG, LABEL] {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.destroy();
        }
    }
}

fn create(app: &AppHandle) -> Option<WebviewWindow> {
    let own = app.clone();
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html#burbujas".into()))
        .inner_size(WIDTH, EACH + AROUND)
        .on_new_window(move |url, features| tag(&own, url, features));
    // WebView2 no abre dos ventanas de la misma app con opciones distintas: las mismas que la principal.
    #[cfg(windows)]
    let builder = match &app.config().app.windows[0].additional_browser_args {
        Some(args) => builder.additional_browser_args(args),
        None => builder,
    };
    let window = float(builder).build().inspect_err(|e| log::warn!("sin burbujas: {e}")).ok()?;
    #[cfg(target_os = "macos")]
    {
        let here = window.clone();
        let _ = app.run_on_main_thread(move || native::dress(&here));
    }
    Some(window)
}

/// Flota encima de todo sin borde ni fondo, y sin quitarle el sitio a lo que se está haciendo.
fn float(builder: WebviewWindowBuilder<'_, Wry, AppHandle>) -> WebviewWindowBuilder<'_, Wry, AppHandle> {
    builder
        .title("Compañeros")
        // Debajo de otra ventana, WebKit las dormiría.
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .visible(false)
        .focused(false)
        .focusable(false)
        .accept_first_mouse(true)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .decorations(false)
        .shadow(false)
        .transparent(true)
        .background_color(Color(0, 0, 0, 0))
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .disable_drag_drop_handler()
}

/// La única ventana que pueden abrir las burbujas es su etiqueta.
fn tag(app: &AppHandle, url: Url, features: NewWindowFeatures) -> NewWindowResponse<Wry> {
    if url.as_str() != "about:blank" || app.get_webview_window(TAG).is_some() {
        return NewWindowResponse::Deny;
    }
    let builder = WebviewWindowBuilder::new(app, TAG, WebviewUrl::External(url)).window_features(features);
    match float(builder).build() {
        Ok(window) => {
            // Solo se lee: el ratón pasa a través.
            let _ = window.set_ignore_cursor_events(true);
            #[cfg(target_os = "macos")]
            crate::mini::native::dress(&window);
            NewWindowResponse::Create { window }
        }
        Err(e) => {
            log::warn!("sin etiqueta: {e}");
            NewWindowResponse::Deny
        }
    }
}

/// Enseña la etiqueta, de ese tamaño, junto a la burbuja que está a esa altura de la ventana. Sin tamaño, la quita.
pub fn show_tag(app: &AppHandle, size: Option<(f64, f64)>, middle: f64) {
    let (Some(tag), Some(window)) = (app.get_webview_window(TAG), app.get_webview_window(LABEL)) else { return };
    let Some((w, h)) = size else { return drop(tag.hide()) };
    let left = state(app).lock().place.left;
    let _ = tag.set_size(LogicalSize::new(w, h));
    let Some(own) = place::frame(&window) else { return };
    let unit = place::unit(&window);
    let x = if left { own.x + own.w } else { own.x - w * unit };
    let y = own.y + (middle - h / 2.0) * unit;
    place::put(&tag, x, y, h * unit);
    #[cfg(target_os = "macos")]
    native::show(&tag);
    #[cfg(not(target_os = "macos"))]
    let _ = tag.show();
}

/* Moverlas */

pub fn on_left(app: &AppHandle) -> bool {
    state(app).lock().place.left
}

/// La persona las ha cogido por ese punto de la ventana, en puntos.
pub fn grab(app: &AppHandle, x: f64, y: f64) {
    let Some(window) = app.get_webview_window(LABEL) else { return };
    let unit = place::unit(&window);
    show_tag(app, None, 0.0);
    let state = state(app);
    let mut s = state.lock();
    s.flying = None;
    s.held = Some(((x * unit, y * unit), VecDeque::new()));
}

/// El ratón se ha movido con ellas cogidas.
pub fn drag(app: &AppHandle) {
    let Some(window) = app.get_webview_window(LABEL) else { return };
    let (Some(own), Some((x, y))) = (place::frame(&window), place::cursor(app)) else { return };
    let to = {
        let state = state(app);
        let mut s = state.lock();
        let Some(((dx, dy), trail)) = &mut s.held else { return };
        let to = (x - *dx, y - *dy);
        trail.push_back((Instant::now(), to.0, to.1));
        while trail.front().is_some_and(|(at, ..)| at.elapsed() > Duration::from_millis(90)) {
            trail.pop_front();
        }
        to
    };
    place::put(&window, to.0, to.1, own.h);
}

/// Las suelta: vuelan al lado más cercano. Dice si es el izquierdo.
pub fn drop_them(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window(LABEL) else { return false };
    let Some(own) = place::frame(&window) else { return false };
    let free = place::free(&window, own);
    let left = {
        let state = state(app);
        let mut s = state.lock();
        let Some((_, trail)) = s.held.take() else { return s.place.left };
        let speed = speed(&trail);
        s.place = Place::nearest(free, (own.x, own.y), speed, own.w, own.h);
        s.flying = Some(((own.x, own.y), speed, Instant::now()));
        let _ = serde_json::to_vec(&s.place).map(|text| std::fs::write(&s.file, text));
        s.place.left
    };
    fly(app);
    left
}

fn speed(trail: &Trail) -> (f64, f64) {
    let (Some(a), Some(b)) = (trail.front(), trail.back()) else { return (0.0, 0.0) };
    let time = (b.0 - a.0).as_secs_f64();
    // Paradas en la mano antes de soltarlas.
    if time < 0.01 || b.0.elapsed() > Duration::from_millis(90) {
        return (0.0, 0.0);
    }
    ((b.1 - a.1) / time, (b.2 - a.2) / time)
}

/// Las devuelve a su sitio si no están: ha cambiado la pantalla, o cuántas son. `now`: sin volar.
pub fn settle(app: &AppHandle, now: bool) {
    let Some(window) = app.get_webview_window(LABEL) else { return };
    let Some(own) = place::frame(&window) else { return };
    {
        let state = state(app);
        let mut s = state.lock();
        if s.held.is_some() || s.flying.is_some() {
            return;
        }
        let to = s.place.at(place::free(&window, own), own.w, own.h);
        if (to.0 - own.x).abs() < 1.5 && (to.1 - own.y).abs() < 1.5 {
            return;
        }
        if now {
            drop(s);
            return place::put(&window, to.0, to.1, own.h);
        }
        s.flying = Some(((own.x, own.y), (0.0, 0.0), Instant::now()));
    }
    fly(app);
}

fn fly(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut every = tokio::time::interval(Duration::from_millis(8));
        every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        while state(&app).lock().flying.is_some() {
            every.tick().await;
            let (here, done) = (app.clone(), Arc::new(tokio::sync::Notify::new()));
            let told = done.clone();
            if app.run_on_main_thread(move || {
                step(&here);
                told.notify_one();
            }).is_err() {
                return;
            }
            done.notified().await;
        }
    });
}

fn step(app: &AppHandle) {
    let state = state(app);
    let window = app.get_webview_window(LABEL);
    let Some((window, own)) = window.and_then(|w| place::frame(&w).map(|f| (w, f))) else { return state.lock().flying = None };
    let to = {
        let mut s = state.lock();
        let Some((at, speed, last)) = s.flying else { return };
        let to = s.place.at(place::free(&window, own), own.w, own.h);
        let mut left = last.elapsed().as_secs_f64().min(0.05);
        let ((mut x, mut vx), (mut y, mut vy)) = ((at.0, speed.0), (at.1, speed.1));
        // A pasos cortos: si la pantalla se ha parado un momento, el muelle no se descontrola.
        while left > 0.0 {
            let dt = left.min(0.004);
            ((x, vx), (y, vy)) = (spring(x, vx, to.0, dt), spring(y, vy, to.1, dt));
            left -= dt;
        }
        let still = (x - to.0).abs() < 0.5 && (y - to.1).abs() < 0.5 && vx.abs() < 12.0 && vy.abs() < 12.0;
        s.flying = (!still).then_some(((x, y), (vx, vy), Instant::now()));
        if still { to } else { (x, y) }
    };
    place::put(&window, to.0, to.1, own.h);
}

/* El menú del botón derecho */

const CALL: &str = "llamar:";
pub const WRITE: &str = "escribir-";

pub fn menu(app: &AppHandle, id: &str) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window(LABEL) else { return Ok(()) };
    let view = app.state::<Arc<Team>>().view();
    let Some(friend) = view.friends.iter().find(|f| f.id == id) else { return Ok(()) };
    let line = || PredefinedMenuItem::separator(app);
    let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let menu = Menu::with_items(
        app,
        &[
            &item(&format!("{CALL}{id}"), &if friend.room.is_some() { format!("Entrar en la sala de {}", friend.name) } else { format!("Llamar a {}", friend.name) })?,
            &item(&format!("{WRITE}{id}"), &format!("Escribir a {}", friend.name))?,
            &line()?,
            &CheckMenuItem::with_id(app, "no-molestar", "No molestar", true, view.busy, None::<&str>)?,
            &item("abrir", "Abrir Asoma")?,
            &item("esconder", "Esconder las burbujas")?,
            &line()?,
            &item("salir", "Salir de Asoma")?,
        ],
    )?;
    window.popup_menu(&menu)
}

/// Lo elegido en ese menú. A quién hay que llamar, si es eso.
pub fn chosen(app: &AppHandle, id: &str) -> Option<String> {
    let team = app.state::<Arc<Team>>();
    match id {
        "no-molestar" => drop(team.set(Some(!team.view().busy), None, None)),
        "esconder" => drop(team.set(None, None, Some(false))),
        _ => return id.strip_prefix(CALL).map(Into::into),
    }
    None
}

/// En las pruebas, dónde está el ratón: el de verdad lo está usando la persona.
#[cfg(debug_assertions)]
pub static PRETEND: Mutex<Option<(f64, f64)>> = Mutex::new(None);

/// Dónde están las cosas en la pantalla, con la «y» hacia abajo. En el Mac, en puntos: en píxeles, con dos pantallas
/// distintas, no cuadra. En los demás, en píxeles.
#[cfg(target_os = "macos")]
mod place {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSEvent, NSScreen};
    use objc2_foundation::{NSPoint, NSRect};
    use tauri::{AppHandle, WebviewWindow};

    use super::Area;
    use crate::mini::native::own;

    fn area(r: NSRect) -> Area {
        Area { x: r.origin.x, y: -(r.origin.y + r.size.height), w: r.size.width, h: r.size.height }
    }
    pub fn unit(_: &WebviewWindow) -> f64 {
        1.0
    }
    pub fn cursor(_: &AppHandle) -> Option<(f64, f64)> {
        #[cfg(debug_assertions)]
        if let Some(at) = *super::PRETEND.lock().unwrap_or_else(|e| e.into_inner()) {
            return Some(at);
        }
        let p = NSEvent::mouseLocation();
        Some((p.x, -p.y))
    }
    pub fn frame(window: &WebviewWindow) -> Option<Area> {
        own(window).map(|w| area(w.frame()))
    }
    /// El sitio libre de la pantalla donde está: sin la barra de menús ni el Dock.
    pub fn free(_: &WebviewWindow, at: Area) -> Area {
        let Some(mtm) = MainThreadMarker::new() else { return at };
        let screens = NSScreen::screens(mtm);
        let mut all = screens.iter();
        let (x, y) = (at.x + at.w / 2.0, at.y + at.h / 2.0);
        let screen = all.find(|s| area(s.frame()).holds(x, y)).or_else(|| screens.iter().next());
        screen.map_or(at, |s| area(s.visibleFrame()))
    }
    pub fn put(window: &WebviewWindow, x: f64, y: f64, h: f64) {
        if let Some(own) = own(window) {
            own.setFrameOrigin(NSPoint::new(x, -y - h));
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod place {
    use tauri::{AppHandle, PhysicalPosition, WebviewWindow};

    use super::Area;

    pub fn unit(window: &WebviewWindow) -> f64 {
        window.scale_factor().unwrap_or(1.0)
    }
    pub fn cursor(app: &AppHandle) -> Option<(f64, f64)> {
        app.cursor_position().ok().map(|p| (p.x, p.y))
    }
    pub fn frame(window: &WebviewWindow) -> Option<Area> {
        let (at, size) = (window.outer_position().ok()?, window.outer_size().ok()?);
        Some(Area { x: at.x.into(), y: at.y.into(), w: size.width.into(), h: size.height.into() })
    }
    pub fn free(window: &WebviewWindow, at: Area) -> Area {
        let here = window.monitor_from_point(at.x + at.w / 2.0, at.y + at.h / 2.0).ok().flatten();
        let Some(screen) = here.or_else(|| window.primary_monitor().ok().flatten()) else { return at };
        let free = screen.work_area();
        Area { x: free.position.x.into(), y: free.position.y.into(), w: free.size.width.into(), h: free.size.height.into() }
    }
    pub fn put(window: &WebviewWindow, x: f64, y: f64, _: f64) {
        let _ = window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
    }
}

#[cfg(target_os = "macos")]
mod native {
    use objc2::{AllocAnyThread, msg_send};
    use objc2_app_kit::{NSTrackingArea, NSTrackingAreaOptions};
    use objc2_foundation::NSRect;
    use tauri::WebviewWindow;

    use crate::mini::native::own;

    pub fn dress(window: &WebviewWindow) {
        crate::mini::native::dress(window);
        // WebKit solo sigue al ratón en la ventana activa, y esta nunca lo es: se le pide al sistema que se lo cuente.
        let _ = window.with_webview(|view| {
            let options = NSTrackingAreaOptions::MouseMoved | NSTrackingAreaOptions::MouseEnteredAndExited | NSTrackingAreaOptions::ActiveAlways | NSTrackingAreaOptions::InVisibleRect;
            // SAFETY: es la vista de esta ventana, en el hilo principal. La vista guarda la zona, y la zona no la retiene.
            unsafe {
                let view = &*view.inner().cast::<objc2_app_kit::NSView>();
                let area = NSTrackingArea::initWithRect_options_owner_userInfo(NSTrackingArea::alloc(), NSRect::ZERO, options, Some(view), None);
                let _: () = msg_send![view, addTrackingArea: &*area];
            }
        });
    }

    pub fn show(window: &WebviewWindow) {
        if let Some(own) = own(window) {
            own.orderFrontRegardless();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Area = Area { x: 0.0, y: 25.0, w: 1500.0, h: 900.0 };

    #[test]
    fn empiezan_a_la_derecha() {
        assert_eq!(Place::default().at(SCREEN, 76.0, 100.0), (1424.0, 265.0));
    }

    #[test]
    fn van_al_lado_mas_cercano_salvo_que_se_lancen_al_otro() {
        let drop = |x, vx| Place::nearest(SCREEN, (x, 300.0), (vx, 0.0), 76.0, 100.0).left;
        assert!(drop(600.0, 0.0));
        assert!(!drop(800.0, 0.0));
        assert!(!drop(600.0, 2000.0), "lanzadas a la derecha");
        assert!(drop(900.0, -3000.0), "lanzadas a la izquierda");
        let low = Place::nearest(SCREEN, (0.0, 5000.0), (0.0, 0.0), 76.0, 100.0);
        assert_eq!(low.at(SCREEN, 76.0, 100.0).1, 825.0, "no se salen por abajo");
    }

    #[test]
    fn el_muelle_se_pasa_un_poco_y_se_para() {
        let (mut at, mut speed, mut most, mut time) = (0.0, 0.0f64, 0.0f64, 0.0);
        while (at - 1000.0f64).abs() > 0.5 || speed.abs() > 12.0 {
            (at, speed) = spring(at, speed, 1000.0, 0.004);
            most = most.max(at);
            time += 0.004;
            assert!(time < 1.5, "tarda demasiado");
        }
        assert!((1020.0..1130.0).contains(&most), "rebota {most}");
        assert!(time > 0.3);
    }
}

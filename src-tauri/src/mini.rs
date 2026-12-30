//! La ventanita con las caras, para cuando la ventana de la llamada no se ve: tapada, minimizada o en otro escritorio.
//!
//! La crea la página con `window.open`: solo así las dos son la misma página por dentro, y puede pintar en ella los vídeos
//! de la llamada. Se crea escondida al empezar, con la principal a la vista: minimizada, wry se cae al buscar su pantalla.

use std::sync::Mutex;

use tauri::utils::config::Color;
use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder, Wry};

pub const LABEL: &str = "mini";
/// Hueco hasta los bordes de la pantalla.
const GAP: f64 = 16.0;

/// Dónde se puso sola la última vez. Si ya no está ahí, es que la persona la ha movido.
static PUT: Mutex<Option<(f64, f64)>> = Mutex::new(None);

fn moved(x: f64, y: f64) -> bool {
    PUT.lock().unwrap_or_else(|e| e.into_inner()).is_some_and(|(a, b)| (x - a).abs() > 1.0 || (y - b).abs() > 1.0)
}
fn put(x: f64, y: f64) {
    *PUT.lock().unwrap_or_else(|e| e.into_inner()) = Some((x, y));
}

/// Lo que pasa cuando la página abre una ventana. Solo puede abrir esta: los links van al navegador.
pub fn create(app: &AppHandle, url: Url, features: NewWindowFeatures) -> NewWindowResponse<Wry> {
    if url.as_str() != "about:blank" || app.get_webview_window(LABEL).is_some() {
        return NewWindowResponse::Deny;
    }
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(url))
        .window_features(features)
        .title("Asoma")
        .visible(false)
        .focused(false)
        // Ni quita el sitio a lo que se está haciendo ni sale en la barra de tareas.
        .focusable(false)
        .accept_first_mouse(true)
        .skip_taskbar(true)
        .always_on_top(true)
        // Al compartir la pantalla entera, los demás no tienen por qué verse a sí mismos.
        .content_protected(true)
        .min_inner_size(220.0, 176.0)
        .maximizable(false)
        .minimizable(false)
        .disable_drag_drop_handler()
        .background_color(Color(11, 11, 12, 255));
    #[cfg(target_os = "macos")]
    let builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    #[cfg(windows)]
    let builder = builder.decorations(false).shadow(true);
    match builder.build() {
        Ok(window) => {
            #[cfg(target_os = "macos")]
            native::dress(&window);
            NewWindowResponse::Create { window }
        }
        Err(e) => {
            log::warn!("sin ventanita: {e}");
            NewWindowResponse::Deny
        }
    }
}

/// Aparece en la pantalla donde se está trabajando, abajo a la derecha, sin quitarle el foco a nadie. Si la persona la
/// ha movido, donde la dejó.
pub fn show(app: &AppHandle) {
    let Some(window) = app.get_webview_window(LABEL) else { return };
    #[cfg(target_os = "macos")]
    native::show(&window);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = place(app, &window);
        let _ = window.show();
    }
}

pub fn hide(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.hide();
    }
}

/// Se arrastra desde cualquier parte. Lo pide la página mientras el botón del ratón está pulsado.
pub fn drag(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.start_dragging();
    }
}

pub fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.destroy();
    }
}

#[cfg(not(target_os = "macos"))]
fn place(app: &AppHandle, window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let at = window.outer_position()?;
    if moved(at.x.into(), at.y.into()) {
        return Ok(());
    }
    let mouse = app.cursor_position()?;
    let Some(screen) = app.monitor_from_point(mouse.x, mouse.y)?.or(app.primary_monitor()?) else { return Ok(()) };
    let (free, size, gap) = (screen.work_area(), window.outer_size()?, (GAP * screen.scale_factor()) as i32);
    let corner = |from: i32, room: u32, own: u32| from + room as i32 - own as i32 - gap;
    let (x, y) = (corner(free.position.x, free.size.width, size.width), corner(free.position.y, free.size.height, size.height));
    put(x.into(), y.into());
    window.set_position(tauri::PhysicalPosition::new(x, y))
}

#[cfg(target_os = "macos")]
pub use native::unhide;

#[cfg(target_os = "macos")]
pub mod native {
    use objc2::runtime::{AnyObject, NSObjectProtocol};
    use objc2::{MainThreadMarker, msg_send, sel};
    use objc2_app_kit::{NSApplication, NSEvent, NSScreen, NSWindow, NSWindowAnimationBehavior, NSWindowButton, NSWindowCollectionBehavior};
    use objc2_foundation::{NSPoint, NSRect};
    use tauri::WebviewWindow;

    use super::{GAP, moved, put};

    pub fn own(window: &WebviewWindow) -> Option<&NSWindow> {
        MainThreadMarker::new()?;
        // SAFETY: es la ventana de AppKit de esta misma `WebviewWindow`, viva mientras dure la referencia, y en el hilo principal.
        window.ns_window().ok().map(|w| unsafe { &*w.cast::<NSWindow>() })
    }

    /// Una ventana de las normales, para que el sistema le ponga sus esquinas y su sombra, pero sin sus botones.
    pub fn dress(window: &WebviewWindow) {
        let Some(own) = own(window) else { return };
        for kind in [NSWindowButton::CloseButton, NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton] {
            // SAFETY: `standardWindowButton:` devuelve un botón, o nada si la ventana no tiene barra, como las burbujas.
            unsafe {
                let button: *mut AnyObject = msg_send![own, standardWindowButton: kind];
                if !button.is_null() {
                    let _: () = msg_send![button, setHidden: true];
                }
            }
        }
        own.setExcludedFromWindowsMenu(true);
        // Con ⌘H se esconde la app, y es otra manera de irse: esta se queda.
        own.setCanHide(false);
        own.setAnimationBehavior(NSWindowAnimationBehavior::UtilityWindow);
        // En todos los escritorios, también encima de otra app a pantalla completa.
        own.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces | NSWindowCollectionBehavior::FullScreenAuxiliary | NSWindowCollectionBehavior::IgnoresCycle,
        );
        // Silenciarse desde aquí no trae la app al frente. No es público: si algún día falta, la traerá.
        if own.respondsToSelector(sel!(_setPreventsActivation:)) {
            // SAFETY: existe, y recibe un BOOL.
            let _: () = unsafe { msg_send![own, _setPreventsActivation: true] };
        }
    }

    /// Lo contrario de ⌘H. Sin él, a la ventana no se le puede dar el foco.
    pub fn unhide() {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let app = NSApplication::sharedApplication(mtm);
        if app.isHidden() {
            app.unhideWithoutActivation();
        }
    }

    pub fn show(window: &WebviewWindow) {
        let (Some(own), Some(mtm)) = (own(window), MainThreadMarker::new()) else { return };
        let mouse = NSEvent::mouseLocation();
        let holds = |area: NSRect, p: NSPoint| (area.min().x..=area.max().x).contains(&p.x) && (area.min().y..=area.max().y).contains(&p.y);
        let screen = NSScreen::screens(mtm).iter().find(|s| holds(s.frame(), mouse)).or_else(|| NSScreen::mainScreen(mtm));
        if let Some(screen) = screen {
            let (free, area) = (screen.visibleFrame(), own.frame());
            if !(moved(area.origin.x, area.origin.y) && holds(screen.frame(), area.mid())) {
                let to = NSPoint::new(free.max().x - area.size.width - GAP, free.min().y + GAP);
                put(to.x, to.y);
                own.setFrameOrigin(to);
            }
        }
        own.orderFrontRegardless();
    }
}

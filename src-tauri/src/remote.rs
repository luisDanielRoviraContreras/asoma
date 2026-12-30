//! El mando a distancia: mover el ratón y teclear en lo que se comparte, cuando la persona se lo deja a alguien de la
//! llamada. La página comprueba quién lo manda; aquí se comprueba dónde cae: si se comparte una sola ventana, lo que haga
//! se queda en esa ventana. Y quien comparte manda más: mientras mueva su ratón, el otro espera.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// Lo que hace la otra persona. Las medidas van de 0 a 1 sobre lo compartido, desde arriba a la izquierda.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum Act {
    Move { x: f64, y: f64 },
    /// `button`: 0 izquierdo, 1 rueda, 2 derecho. `count`: el segundo clic de un doble clic es 2.
    Down { x: f64, y: f64, button: u8, count: u8, #[serde(default)] with: Held },
    Up { x: f64, y: f64, button: u8, count: u8, #[serde(default)] with: Held },
    /// En píxeles: hacia abajo y hacia la derecha, positivo.
    Wheel { dx: f64, dy: f64 },
    /// Una tecla que no escribe, o un atajo. `code`, como la llama el navegador.
    Key { code: String, #[serde(default)] with: Held },
    Text { text: String },
}

/// `main` es ⌘ en el Mac y Ctrl en los demás: así copiar es copiar desde cualquiera de los dos.
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct Held {
    main: bool,
    ctrl: bool,
    alt: bool,
    shift: bool,
}

/// Lo que la página sabe de lo que comparte. En Windows, `source` es el nombre que le da el navegador: ahí dice cuál es.
#[derive(Clone, Deserialize)]
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub struct Source {
    source: String,
}

/// Dónde está ahora, con la «y» hacia abajo. `key` es siempre el mismo para la misma ventana o pantalla.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    pub key: u64,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    /// De qué programa es, si se comparte una ventana. Nada: la pantalla entera.
    pub owner: Option<u32>,
}

impl Place {
    fn at(&self, x: f64, y: f64) -> (f64, f64) {
        // Medio punto hacia dentro: en la orilla justa ya se estaría fuera.
        let along = |from: f64, long: f64, part: f64| from + (part.clamp(0.0, 1.0) * long).clamp(0.5, (long - 1.0).max(0.5));
        (along(self.x, self.w, x), along(self.y, self.h, y))
    }
}

/// Mover sin ningún botón pulsado. En el Mac, con uno pulsado es otro suceso.
const NONE: u8 = u8::MAX;

struct Hold {
    source: Source,
    key: u64,
    /// Dónde se dejó el ratón, para notar que lo ha movido su dueño.
    last: Option<(f64, f64)>,
    rest: Instant,
    pressed: Option<u8>,
}

static HOLD: Mutex<Option<Hold>> = Mutex::new(None);

/// En las pruebas no se toca nada de verdad: se apunta lo que se habría hecho. El ratón lo está usando la persona.
#[cfg(debug_assertions)]
pub static PRETEND: Mutex<Option<Vec<String>>> = Mutex::new(None);

#[cfg(debug_assertions)]
fn pretend(what: impl FnOnce() -> String) -> bool {
    PRETEND.lock().unwrap().as_mut().map(|all| all.push(what())).is_some()
}
#[cfg(not(debug_assertions))]
fn pretend(_: impl FnOnce() -> String) -> bool {
    false
}

/// Empieza. Si no se puede, por qué: `permission`, `lost` (no se sabe qué ventana es) o `never`.
pub fn start(source: Source) -> Result<(), &'static str> {
    let Some(place) = system::place(&source) else { return Err(if system::ABLE { "lost" } else { "never" }) };
    if !pretend(|| "empieza".into()) && !system::allowed() {
        return Err("permission");
    }
    stop();
    *HOLD.lock().unwrap() = Some(Hold { source, key: place.key, last: None, rest: Instant::now(), pressed: None });
    Ok(())
}

/// Termina. Un botón que se hubiera quedado pulsado se suelta.
pub fn stop() {
    let Some(hold) = HOLD.lock().unwrap().take() else { return };
    if let (Some(button), Some(at)) = (hold.pressed, hold.last)
        && !pretend(|| format!("suelta {button}"))
    {
        system::mouse(at, button, Some(false), 1, Held::default());
    }
}

/// Lo hace todo seguido. `lost`: ya no se comparte lo mismo que cuando se dio permiso.
pub fn act(acts: Vec<Act>) -> Result<(), &'static str> {
    let mut hold = HOLD.lock().unwrap();
    let Some(hold) = hold.as_mut() else { return Err("lost") };
    // Minimizada o en otro escritorio: no hay dónde pulsar, pero sigue siendo la misma.
    let Some(place) = system::place(&hold.source) else { return Ok(()) };
    if place.key != hold.key {
        return Err("lost");
    }
    for one in acts {
        hold.go(&place, one);
    }
    Ok(())
}

impl Hold {
    fn go(&mut self, place: &Place, one: Act) {
        if self.last.is_some_and(system::taken) {
            self.rest = Instant::now() + Duration::from_millis(700);
            self.last = None;
        }
        // Lo que se había pulsado hay que soltarlo siempre.
        if Instant::now() < self.rest && !matches!(one, Act::Up { .. }) {
            return;
        }
        let spot = match one {
            Act::Move { x, y } | Act::Down { x, y, .. } | Act::Up { x, y, .. } => Some(place.at(x, y)),
            _ => None,
        };
        match one {
            Act::Move { .. } => self.mouse(spot.unwrap(), self.pressed.unwrap_or(NONE), None, 1, Held::default()),
            Act::Down { button, count, with, .. } => {
                let at = spot.unwrap();
                if button > 2 || !free(place, |owner| system::owns(owner, at)) {
                    return;
                }
                self.pressed = Some(button);
                self.mouse(at, button, Some(true), count, with);
            }
            Act::Up { button, count, with, .. } => {
                if self.pressed == Some(button) {
                    self.pressed = None;
                    self.mouse(spot.unwrap(), button, Some(false), count, with);
                }
            }
            Act::Wheel { dx, dy } => {
                let (dx, dy) = (dx.clamp(-2000.0, 2000.0), dy.clamp(-2000.0, 2000.0));
                let there = self.last.is_some_and(|at| free(place, |owner| system::owns(owner, at)));
                if there && !pretend(|| format!("rueda {dx} {dy}")) {
                    system::wheel(dx, dy);
                }
            }
            Act::Key { code, with } => {
                // Con una sola ventana, nada de ir a otros programas.
                let leaves = matches!(code.as_str(), "Tab" | "Space") && (with.main || with.alt);
                if (leaves && place.owner.is_some()) || !free(place, system::front) {
                    return;
                }
                if !pretend(|| format!("tecla {code} {}", held(with))) {
                    system::key(&code, with);
                }
            }
            Act::Text { text } => {
                let text: String = text.chars().filter(|c| !c.is_control()).take(2000).collect();
                if !text.is_empty() && free(place, system::front) && !pretend(|| format!("texto {text}")) {
                    system::text(&text);
                }
            }
        }
    }

    fn mouse(&mut self, at: (f64, f64), button: u8, down: Option<bool>, count: u8, with: Held) {
        self.last = Some(at);
        let what = down.map_or("mueve", |down| if down { "pulsa" } else { "suelta" });
        if !pretend(|| format!("{what} {button} {:.0} {:.0} {count} {}", at.0, at.1, held(with))) {
            system::mouse(at, button, down, count.clamp(1, 3), with);
        }
    }
}

#[cfg_attr(not(debug_assertions), allow(dead_code))]
fn held(with: Held) -> String {
    let all = [(with.main, "main"), (with.ctrl, "ctrl"), (with.alt, "alt"), (with.shift, "shift")];
    all.iter().filter(|(on, _)| *on).map(|(_, name)| *name).collect::<Vec<_>>().join("+")
}

/// Con la pantalla entera, todo vale. Con una ventana, solo lo suyo; si está tapada o detrás, se trae delante y ya será
/// a la próxima.
fn free(place: &Place, mine: impl Fn(u32) -> bool) -> bool {
    let Some(owner) = place.owner else { return true };
    if mine(owner) {
        return true;
    }
    if !pretend(|| "delante".into()) {
        system::raise(owner);
    }
    false
}

#[cfg(target_os = "macos")]
mod system {
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    use objc2_core_foundation::CGPoint;
    use objc2_core_graphics::{
        CGEvent, CGEventField, CGEventFlags, CGEventTapLocation, CGEventType, CGMouseButton, CGPreflightPostEventAccess, CGRequestPostEventAccess,
        CGScrollEventUnit,
    };

    use super::{Held, NONE, Place, Source};

    pub const ABLE: bool = true;
    const DOOR: CGEventTapLocation = CGEventTapLocation::SessionEventTap;

    pub fn place(_: &Source) -> Option<Place> {
        crate::frame::place()
    }

    /// La primera vez, el Mac enseña su aviso y lleva a Ajustes.
    pub fn allowed() -> bool {
        CGPreflightPostEventAccess() || CGRequestPostEventAccess()
    }

    /// El ratón no está donde se dejó y se ha movido el de verdad.
    pub fn taken(last: (f64, f64)) -> bool {
        #[link(name = "CoreGraphics", kind = "framework")]
        unsafe extern "C" {
            fn CGEventSourceSecondsSinceLastEventType(source: i32, kind: u32) -> f64;
        }
        const HARDWARE: i32 = 1;
        // SAFETY: no recibe punteros.
        let quiet = |kind: CGEventType| unsafe { CGEventSourceSecondsSinceLastEventType(HARDWARE, kind.0) };
        let now = CGEvent::location(CGEvent::new(None).as_deref());
        (now.x - last.0).hypot(now.y - last.1) > 4.0 && quiet(CGEventType::MouseMoved).min(quiet(CGEventType::LeftMouseDragged)) < 0.4
    }

    pub fn owns(owner: u32, at: (f64, f64)) -> bool {
        crate::frame::owner_at(at) == Some(owner)
    }

    pub fn front(owner: u32) -> bool {
        // SAFETY: firmas públicas de NSWorkspace y NSRunningApplication; las órdenes llegan en el hilo principal.
        unsafe {
            let space: *mut AnyObject = msg_send![class!(NSWorkspace), sharedWorkspace];
            let app: *mut AnyObject = msg_send![space, frontmostApplication];
            let pid: i32 = if app.is_null() { -1 } else { msg_send![app, processIdentifier] };
            pid == owner as i32
        }
    }

    pub fn raise(owner: u32) {
        // SAFETY: como arriba.
        unsafe {
            let app: *mut AnyObject = msg_send![class!(NSRunningApplication), runningApplicationWithProcessIdentifier: owner as i32];
            if !app.is_null() {
                let _: Bool = msg_send![app, activateWithOptions: 0usize];
            }
        }
    }

    fn flags(with: Held) -> CGEventFlags {
        let all = [
            (with.main, CGEventFlags::MaskCommand),
            (with.ctrl, CGEventFlags::MaskControl),
            (with.alt, CGEventFlags::MaskAlternate),
            (with.shift, CGEventFlags::MaskShift),
        ];
        all.into_iter().filter(|(on, _)| *on).fold(CGEventFlags::empty(), |sum, (_, flag)| sum | flag)
    }

    pub fn mouse(at: (f64, f64), button: u8, down: Option<bool>, count: u8, with: Held) {
        use CGEventType as Kind;
        let (kind, button) = match (button, down) {
            (0, Some(true)) => (Kind::LeftMouseDown, CGMouseButton::Left),
            (0, Some(false)) => (Kind::LeftMouseUp, CGMouseButton::Left),
            (2, Some(true)) => (Kind::RightMouseDown, CGMouseButton::Right),
            (2, Some(false)) => (Kind::RightMouseUp, CGMouseButton::Right),
            (_, Some(true)) => (Kind::OtherMouseDown, CGMouseButton::Center),
            (_, Some(false)) => (Kind::OtherMouseUp, CGMouseButton::Center),
            (NONE, None) => (Kind::MouseMoved, CGMouseButton::Left),
            (0, None) => (Kind::LeftMouseDragged, CGMouseButton::Left),
            (2, None) => (Kind::RightMouseDragged, CGMouseButton::Right),
            (_, None) => (Kind::OtherMouseDragged, CGMouseButton::Center),
        };
        let Some(event) = CGEvent::new_mouse_event(None, kind, CGPoint::new(at.0, at.1), button) else { return };
        CGEvent::set_integer_value_field(Some(&event), CGEventField::MouseEventClickState, count.into());
        CGEvent::set_flags(Some(&event), flags(with));
        CGEvent::post(DOOR, Some(&event));
    }

    pub fn wheel(dx: f64, dy: f64) {
        let event = CGEvent::new_scroll_wheel_event2(None, CGScrollEventUnit::Pixel, 2, -dy.round() as i32, -dx.round() as i32, 0);
        CGEvent::post(DOOR, event.as_deref());
    }

    pub fn key(code: &str, with: Held) {
        let Some(key) = number(code) else { return };
        for down in [true, false] {
            let Some(event) = CGEvent::new_keyboard_event(None, key, down) else { return };
            CGEvent::set_flags(Some(&event), flags(with));
            CGEvent::post(DOOR, Some(&event));
        }
    }

    pub fn text(text: &str) {
        let units: Vec<u16> = text.encode_utf16().collect();
        let mut rest = &units[..];
        while !rest.is_empty() {
            // Cada suceso admite unas veinte letras. Un emoji ocupa dos, y no se parte.
            let mut long = rest.len().min(18);
            if long < rest.len() && (0xD800..0xDC00).contains(&rest[long - 1]) {
                long -= 1;
            }
            let (now, later) = rest.split_at(long);
            rest = later;
            for down in [true, false] {
                let Some(event) = CGEvent::new_keyboard_event(None, 0, down) else { return };
                CGEvent::set_flags(Some(&event), CGEventFlags::empty());
                // SAFETY: el texto vive durante la llamada, que lo copia.
                unsafe { CGEvent::keyboard_set_unicode_string(Some(&event), now.len() as _, now.as_ptr()) };
                CGEvent::post(DOOR, Some(&event));
            }
        }
    }

    /// Los números de las teclas en el Mac, por su sitio en el teclado.
    fn number(code: &str) -> Option<u16> {
        const LETTERS: [u16; 26] = [0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7, 16, 6];
        const DIGITS: [u16; 10] = [29, 18, 19, 20, 21, 23, 22, 26, 28, 25];
        const F: [u16; 12] = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111];
        if let Some(letter) = code.strip_prefix("Key").and_then(|l| l.bytes().next()).filter(u8::is_ascii_uppercase) {
            return Some(LETTERS[usize::from(letter - b'A')]);
        }
        if let Some(digit) = code.strip_prefix("Digit").and_then(|d| d.parse::<usize>().ok()) {
            return DIGITS.get(digit).copied();
        }
        if let Some(n) = code.strip_prefix('F').and_then(|n| n.parse::<usize>().ok()) {
            return F.get(n.checked_sub(1)?).copied();
        }
        Some(match code {
            "Enter" => 36,
            "NumpadEnter" => 76,
            "Tab" => 48,
            "Space" => 49,
            "Backspace" => 51,
            "Escape" => 53,
            "Delete" => 117,
            "Home" => 115,
            "End" => 119,
            "PageUp" => 116,
            "PageDown" => 121,
            "ArrowLeft" => 123,
            "ArrowRight" => 124,
            "ArrowDown" => 125,
            "ArrowUp" => 126,
            "Minus" => 27,
            "Equal" => 24,
            "BracketLeft" => 33,
            "BracketRight" => 30,
            "Backslash" => 42,
            "Semicolon" => 41,
            "Quote" => 39,
            "Comma" => 43,
            "Period" => 47,
            "Slash" => 44,
            "Backquote" => 50,
            _ => return None,
        })
    }
}

#[cfg(windows)]
mod system {
    use windows_sys::Win32::Foundation::{HWND, POINT, RECT};
    use windows_sys::Win32::Graphics::Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute};
    use windows_sys::Win32::Graphics::Gdi::{DEVMODEW, DISPLAY_DEVICEW, ENUM_CURRENT_SETTINGS, EnumDisplayDevicesW, EnumDisplaySettingsExW};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::*;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GA_ROOT, GetAncestor, GetCursorPos, GetForegroundWindow, GetSystemMetrics, GetTopWindow, GetWindowThreadProcessId, IsIconic, IsWindow,
        SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SetForegroundWindow, WindowFromPoint,
    };

    use super::{Held, Place, Source};

    pub const ABLE: bool = true;

    /// El navegador llama a lo compartido `window:<número>:…` o `screen:<número>:…`.
    pub fn place(what: &Source) -> Option<Place> {
        let mut parts = what.source.split(':');
        let (kind, number) = (parts.next()?, parts.next()?.parse::<i64>().ok()?);
        match kind {
            "window" => window(number as isize as HWND),
            "screen" => screen(u32::try_from(number).ok()?),
            _ => None,
        }
    }

    fn window(it: HWND) -> Option<Place> {
        let mut r = RECT::default();
        // SAFETY: si el número no es de una ventana, lo dicen; `r` mide lo que se les dice.
        unsafe {
            if IsWindow(it) == 0 || IsIconic(it) != 0 {
                return None;
            }
            if DwmGetWindowAttribute(it, DWMWA_EXTENDED_FRAME_BOUNDS as u32, (&raw mut r).cast(), size_of::<RECT>() as u32) != 0 {
                return None;
            }
        }
        let size = (f64::from(r.right - r.left), f64::from(r.bottom - r.top));
        Some(Place { key: it as usize as u64, x: r.left.into(), y: r.top.into(), w: size.0, h: size.1, owner: Some(owner_of(it)) })
    }

    fn screen(number: u32) -> Option<Place> {
        let mut device = DISPLAY_DEVICEW { cb: size_of::<DISPLAY_DEVICEW>() as u32, ..Default::default() };
        let mut mode = DEVMODEW { dmSize: size_of::<DEVMODEW>() as u16, ..Default::default() };
        // SAFETY: las dos estructuras dicen su tamaño, y el nombre lo ha puesto el sistema.
        let spot = unsafe {
            if EnumDisplayDevicesW(std::ptr::null(), number, &mut device, 0) == 0
                || EnumDisplaySettingsExW(device.DeviceName.as_ptr(), ENUM_CURRENT_SETTINGS, &mut mode, 0) == 0
            {
                return None;
            }
            mode.Anonymous1.Anonymous2.dmPosition
        };
        let size = (f64::from(mode.dmPelsWidth), f64::from(mode.dmPelsHeight));
        Some(Place { key: number.into(), x: spot.x.into(), y: spot.y.into(), w: size.0, h: size.1, owner: None })
    }

    fn owner_of(it: HWND) -> u32 {
        let mut pid = 0;
        // SAFETY: con una ventana que ya no existe, deja el cero.
        unsafe { GetWindowThreadProcessId(it, &mut pid) };
        pid
    }

    /// Windows no pide permiso. A lo que esté abierto como administrador no le llega.
    pub fn allowed() -> bool {
        true
    }

    pub fn taken(last: (f64, f64)) -> bool {
        let mut now = POINT::default();
        // SAFETY: `now` es suyo.
        unsafe { GetCursorPos(&mut now) != 0 && (f64::from(now.x) - last.0).hypot(f64::from(now.y) - last.1) > 4.0 }
    }

    pub fn owns(owner: u32, at: (f64, f64)) -> bool {
        // SAFETY: pregunta qué ventana hay en un punto.
        let there = unsafe { GetAncestor(WindowFromPoint(POINT { x: at.0 as i32, y: at.1 as i32 }), GA_ROOT) };
        !there.is_null() && owner_of(there) == owner
    }

    pub fn front(owner: u32) -> bool {
        // SAFETY: sin argumentos.
        owner_of(unsafe { GetForegroundWindow() }) == owner
    }

    pub fn raise(owner: u32) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{GW_HWNDNEXT, GetWindow, IsWindowVisible};
        // SAFETY: recorre las ventanas de arriba abajo; una que se cierre a mitad acaba el recorrido.
        unsafe {
            let mut it = GetTopWindow(std::ptr::null_mut());
            while !it.is_null() {
                if IsWindowVisible(it) != 0 && owner_of(it) == owner {
                    SetForegroundWindow(it);
                    return;
                }
                it = GetWindow(it, GW_HWNDNEXT);
            }
        }
    }

    fn send(all: &[INPUT]) {
        // SAFETY: la lista y su tamaño son los que se dicen.
        unsafe { SendInput(all.len() as u32, all.as_ptr(), size_of::<INPUT>() as i32) };
    }
    fn rat(dx: i32, dy: i32, data: i32, flags: u32) -> INPUT {
        INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
    }
    fn press(key: u16, scan: u16, flags: u32) -> INPUT {
        INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: key, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
    }
    fn around(with: Held, inside: Vec<INPUT>) -> Vec<INPUT> {
        let keys = [(with.main || with.ctrl, VK_CONTROL), (with.alt, VK_MENU), (with.shift, VK_SHIFT)];
        let held: Vec<u16> = keys.into_iter().filter(|(on, _)| *on).map(|(_, key)| key).collect();
        let down = held.iter().map(|k| press(*k, 0, 0));
        down.chain(inside).chain(held.iter().rev().map(|k| press(*k, 0, KEYEVENTF_KEYUP))).collect()
    }

    pub fn mouse(at: (f64, f64), button: u8, down: Option<bool>, _: u8, with: Held) {
        // SAFETY: solo pregunta medidas.
        let [x, y, w, h] = [SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN].map(|n| f64::from(unsafe { GetSystemMetrics(n) }));
        // Todas las pantallas juntas miden 65536 por cada lado. Al centro del píxel.
        let unit = |v: f64, from: f64, long: f64| (((v.floor() - from + 0.5) * 65536.0) / long.max(1.0)) as i32;
        let place = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        let go = rat(unit(at.0, x, w), unit(at.1, y, h), 0, place);
        let Some(down) = down else { return send(&[go]) };
        let what = match (button, down) {
            (0, true) => MOUSEEVENTF_LEFTDOWN,
            (0, false) => MOUSEEVENTF_LEFTUP,
            (2, true) => MOUSEEVENTF_RIGHTDOWN,
            (2, false) => MOUSEEVENTF_RIGHTUP,
            (_, true) => MOUSEEVENTF_MIDDLEDOWN,
            (_, false) => MOUSEEVENTF_MIDDLEUP,
        };
        // Con mayúsculas al pulsar, para elegir varios. Al soltar ya da igual.
        let with = if down { with } else { Held::default() };
        send(&around(with, vec![go, rat(0, 0, 0, what)]));
    }

    pub fn wheel(dx: f64, dy: f64) {
        // Un paso de rueda son 120, y el navegador lo cuenta como 100 píxeles.
        let steps = |v: f64| (v * 1.2).round() as i32;
        let all = [(steps(-dy), MOUSEEVENTF_WHEEL), (steps(dx), MOUSEEVENTF_HWHEEL)];
        send(&all.into_iter().filter(|(n, _)| *n != 0).map(|(n, what)| rat(0, 0, n, what)).collect::<Vec<_>>());
    }

    pub fn key(code: &str, with: Held) {
        let Some((key, far)) = number(code) else { return };
        let far = if far { KEYEVENTF_EXTENDEDKEY } else { 0 };
        send(&around(with, vec![press(key, 0, far), press(key, 0, far | KEYEVENTF_KEYUP)]));
    }

    pub fn text(text: &str) {
        let all: Vec<INPUT> = text.encode_utf16().flat_map(|u| [press(0, u, KEYEVENTF_UNICODE), press(0, u, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)]).collect();
        send(&all);
    }

    /// La tecla, y si es de las que en el teclado numérico están repetidas.
    fn number(code: &str) -> Option<(u16, bool)> {
        if let Some(letter) = code.strip_prefix("Key").or_else(|| code.strip_prefix("Digit")).filter(|l| l.len() == 1) {
            return letter.bytes().next().filter(u8::is_ascii_alphanumeric).map(|l| (l.to_ascii_uppercase().into(), false));
        }
        if let Some(n) = code.strip_prefix('F').and_then(|n| n.parse::<u16>().ok()).filter(|n| (1..=12).contains(n)) {
            return Some((VK_F1 + n - 1, false));
        }
        Some(match code {
            "Enter" => (VK_RETURN, false),
            "NumpadEnter" => (VK_RETURN, true),
            "Tab" => (VK_TAB, false),
            "Space" => (VK_SPACE, false),
            "Backspace" => (VK_BACK, false),
            "Escape" => (VK_ESCAPE, false),
            "Delete" => (VK_DELETE, true),
            "Home" => (VK_HOME, true),
            "End" => (VK_END, true),
            "PageUp" => (VK_PRIOR, true),
            "PageDown" => (VK_NEXT, true),
            "ArrowLeft" => (VK_LEFT, true),
            "ArrowRight" => (VK_RIGHT, true),
            "ArrowDown" => (VK_DOWN, true),
            "ArrowUp" => (VK_UP, true),
            "Minus" => (VK_OEM_MINUS, false),
            "Equal" => (VK_OEM_PLUS, false),
            "Comma" => (VK_OEM_COMMA, false),
            "Period" => (VK_OEM_PERIOD, false),
            "Slash" => (VK_OEM_2, false),
            _ => return None,
        })
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod system {
    use super::{Held, Place, Source};

    pub const ABLE: bool = false;
    pub fn place(what: &Source) -> Option<Place> {
        let _ = &what.source;
        None
    }
    pub fn allowed() -> bool {
        false
    }
    pub fn taken(_: (f64, f64)) -> bool {
        false
    }
    pub fn owns(_: u32, _: (f64, f64)) -> bool {
        false
    }
    pub fn front(_: u32) -> bool {
        false
    }
    pub fn raise(_: u32) {}
    pub fn mouse(_: (f64, f64), _: u8, _: Option<bool>, _: u8, _: Held) {}
    pub fn wheel(_: f64, _: f64) {}
    pub fn key(_: &str, _: Held) {}
    pub fn text(_: &str) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nunca_se_sale_de_lo_compartido() {
        let place = Place { key: 1, x: 100.0, y: 50.0, w: 800.0, h: 600.0, owner: None };
        assert_eq!(place.at(0.5, 0.5), (500.0, 350.0));
        assert_eq!(place.at(-3.0, 9.0), (100.5, 649.0));
        assert_eq!(place.at(1.0, 0.0), (899.0, 50.5));
        assert_eq!(place.at(f64::INFINITY, 0.0).0, 899.0);
    }

    #[test]
    fn entiende_lo_que_manda_la_pagina() {
        let all = r#"[{"t":"move","x":0.1,"y":0.2},{"t":"down","x":0,"y":0,"button":0,"count":2,"with":{"shift":true}},{"t":"key","code":"KeyC","with":{"main":true}},{"t":"text","text":"ñ"}]"#;
        let acts: Vec<Act> = serde_json::from_str(all).unwrap();
        assert!(matches!(&acts[1], Act::Down { count: 2, with, .. } if held(*with) == "shift"));
        assert!(matches!(&acts[2], Act::Key { with, .. } if held(*with) == "main"));
        assert!(serde_json::from_str::<Act>(r#"{"t":"abrir","path":"/"}"#).is_err());
    }
}

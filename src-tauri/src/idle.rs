//! Cuánto lleva la persona sin tocar el teclado ni el ratón, en cualquier app. Solo cuánto: ni qué teclas ni dónde.

use std::time::Duration;

#[cfg(target_os = "macos")]
pub async fn quiet() -> Option<Duration> {
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(source: i32, kind: u32) -> f64;
    }
    /// Lo que viene de los aparatos, no lo que inventen otros programas.
    const HARDWARE: i32 = 1;
    const ANYTHING: u32 = u32::MAX;
    // SAFETY: no recibe punteros, y no necesita permisos.
    let seconds = unsafe { CGEventSourceSecondsSinceLastEventType(HARDWARE, ANYTHING) };
    Duration::try_from_secs_f64(seconds).ok()
}

#[cfg(windows)]
pub async fn quiet() -> Option<Duration> {
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

    let mut last = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    // SAFETY: la estructura es la que pide y dice su tamaño.
    let known = unsafe { GetLastInputInfo(&mut last) } != 0;
    // El contador da la vuelta cada 49 días.
    known.then(|| Duration::from_millis(unsafe { GetTickCount() }.wrapping_sub(last.dwTime).into()))
}

/// En Linux no hay una manera única: se pregunta al escritorio, GNOME o KDE, y si no contesta, a X11.
#[cfg(target_os = "linux")]
pub use desk as quiet;

#[cfg(any(target_os = "linux", test))]
pub async fn desk() -> Option<Duration> {
    use tokio::process::Command;

    let ask = async |program: &str, args: &[&str]| {
        let out = Command::new(program).args(args).kill_on_drop(true).output().await.ok().filter(|o| o.status.success())?;
        number(&String::from_utf8_lossy(&out.stdout))
    };
    let desk = |name: &'static str, path: &'static str, method: &'static str| ["call", "--session", "--dest", name, "--object-path", path, "--method", method];
    let gnome = desk("org.gnome.Mutter.IdleMonitor", "/org/gnome/Mutter/IdleMonitor/Core", "org.gnome.Mutter.IdleMonitor.GetIdletime");
    let kde = desk("org.kde.screensaver", "/ScreenSaver", "org.freedesktop.ScreenSaver.GetSessionIdleTime");
    let ms = match ask("gdbus", &gnome).await {
        Some(ms) => ms,
        None => match ask("gdbus", &kde).await {
            Some(ms) => ms,
            None => ask("xprintidle", &[]).await?,
        },
    };
    Some(Duration::from_millis(ms))
}

/// El número de una respuesta como «(uint64 12034,)».
#[cfg(any(target_os = "linux", test))]
fn number(said: &str) -> Option<u64> {
    said.split(|c: char| !c.is_ascii_alphanumeric()).find_map(|word| word.parse().ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn se_entiende_lo_que_dice_el_escritorio() {
        assert_eq!(number("(uint64 12034,)\n"), Some(12034));
        assert_eq!(number("(uint32 7,)"), Some(7));
        assert_eq!(number("553\n"), Some(553));
        assert_eq!(number("Error"), None);
    }

    #[cfg(not(target_os = "linux"))]
    #[tokio::test]
    async fn sin_escritorio_de_linux_no_se_sabe() {
        assert_eq!(desk().await, None);
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn el_mac_lo_dice_sin_permisos() {
        assert!(quiet().await.is_some_and(|q| q < Duration::from_secs(60 * 60 * 24 * 30)));
    }
}

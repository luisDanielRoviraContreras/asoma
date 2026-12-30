//! El menú de Mac, en español. «Salir» pasa por la ventana, que en plena llamada pregunta antes.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem as Item, Submenu, WINDOW_SUBMENU_ID};
use tauri::{AppHandle, Wry};

const QUIT: &str = "salir";

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let line = || Item::separator(app);
    let own = Submenu::with_items(
        app,
        "Asoma",
        true,
        &[
            &Item::about(app, Some("Acerca de Asoma"), None)?,
            &line()?,
            &Item::hide(app, Some("Ocultar Asoma"))?,
            &Item::hide_others(app, Some("Ocultar otras"))?,
            &Item::show_all(app, Some("Mostrar todo"))?,
            &line()?,
            &MenuItem::with_id(app, QUIT, "Salir de Asoma", true, Some("Cmd+Q"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edición",
        true,
        &[
            &Item::undo(app, Some("Deshacer"))?,
            &Item::redo(app, Some("Rehacer"))?,
            &line()?,
            &Item::cut(app, Some("Cortar"))?,
            &Item::copy(app, Some("Copiar"))?,
            &Item::paste(app, Some("Pegar"))?,
            &Item::select_all(app, Some("Seleccionar todo"))?,
        ],
    )?;
    let window = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "Ventana",
        true,
        &[
            &Item::minimize(app, Some("Minimizar"))?,
            &Item::fullscreen(app, Some("Pantalla completa"))?,
            &line()?,
            &Item::close_window(app, Some("Cerrar"))?,
        ],
    )?;
    Menu::with_items(app, &[&own, &edit, &window])
}

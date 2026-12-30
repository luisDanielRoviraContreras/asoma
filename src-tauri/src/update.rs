//! Actualizarse sola, sin ninguna tienda ni servidor de nadie: la versión nueva la reparte la app de quien tiene link
//! fijo a sus compañeros. Va firmada: aunque viniera de otro sitio, sin esa firma no se instala.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::team::{self, Team};

/// Donde se piden, dentro del link fijo.
pub const DOOR: &str = "/versiones";
/// La llave con la que se comprueban las firmas. Vacía: esta copia no se actualiza sola.
const KEY: &str = env!("ASOMA_PUB");
const EVERY: Duration = Duration::from_secs(20 * 60);

/// `version.json`, en la carpeta de versiones. Lo deja ahí `scripts/instalador.mjs repartir`.
#[derive(Deserialize)]
struct Release {
    version: String,
    #[serde(default)]
    notes: String,
    files: HashMap<String, Build>,
}
#[derive(Deserialize)]
struct Build {
    file: String,
    signature: String,
}

fn read(dir: &Path) -> Option<Release> {
    serde_json::from_slice(&std::fs::read(dir.join("version.json")).ok()?).ok()
}

/// Lo que se contesta a quien pregunta si hay algo nuevo para su equipo.
pub fn answer(dir: &Path, target: &str, site: &str) -> Option<serde_json::Value> {
    let release = read(dir)?;
    let build = release.files.get(target)?;
    let url = format!("{site}{DOOR}/{target}/archivo");
    Some(serde_json::json!({ "version": release.version, "notes": release.notes, "url": url, "signature": build.signature }))
}

pub fn file(dir: &Path, target: &str) -> Option<PathBuf> {
    let release = read(dir)?;
    // Solo el nombre: nunca nada de fuera de la carpeta.
    let name = Path::new(&release.files.get(target)?.file).file_name()?.to_owned();
    Some(dir.join(name))
}

/// Bajada y comprobada, a falta de ponerla.
#[derive(Default)]
pub struct Ready(Mutex<Option<(Update, Vec<u8>)>>);

fn key(test: bool) -> String {
    let own = if test { std::env::var("LLAVE").unwrap_or_default() } else { String::new() };
    if own.is_empty() { KEY.trim().into() } else { own }
}

/// Pregunta de vez en cuando a los compañeros con link fijo. `test`: con la llave de la prueba, y sin esperar.
pub async fn watch(app: AppHandle, team: Arc<Team>, test: bool) {
    let key = key(test);
    if key.is_empty() {
        return;
    }
    tokio::time::sleep(Duration::from_secs(if test { 1 } else { 15 })).await;
    loop {
        for host in team.hosts() {
            match look(&app, &host, &key).await {
                Ok(Some((update, bytes))) => {
                    let version = update.version.clone();
                    *app.state::<Ready>().0.lock().unwrap_or_else(|e| e.into_inner()) = Some((update, bytes));
                    let _ = app.emit("update", version);
                    return;
                }
                Ok(None) => {}
                Err(e) => log::info!("sin versión nueva: {e}"),
            }
        }
        // Al conectarse alguien se mira otra vez, sin esperar al reloj.
        let _ = tokio::time::timeout(if test { Duration::from_secs(1) } else { EVERY }, team.came.notified()).await;
    }
}

async fn look(app: &AppHandle, host: &str, key: &str) -> Result<Option<(Update, Vec<u8>)>, Box<dyn std::error::Error + Send + Sync>> {
    let url = format!("{}{DOOR}/{{{{target}}}}-{{{{arch}}}}", team::site(host)).parse()?;
    let updater = app.updater_builder().endpoints(vec![url])?.pubkey(key).timeout(Duration::from_secs(20 * 60)).build()?;
    let Some(update) = updater.check().await? else { return Ok(None) };
    let bytes = update.download(|_, _| {}, || {}).await?;
    Ok(Some((update, bytes)))
}

/// Al volver a abrirse tras cambiarla, se queda como estaba: escondida, si lo estaba.
fn mark(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join("tras-actualizar"))
}
pub fn was_tucked(app: &AppHandle) -> bool {
    mark(app).is_some_and(|file| std::fs::remove_file(file).is_ok())
}

/// La pone y se vuelve a abrir. En Windows lo hace el instalador, que cierra esta.
pub fn install(app: &AppHandle, tucked: bool) -> Result<(), String> {
    let ready = app.state::<Ready>().0.lock().unwrap_or_else(|e| e.into_inner()).take();
    let (update, bytes) = ready.ok_or("No hay ninguna versión nueva")?;
    if tucked && let Some(file) = mark(app) {
        let _ = std::fs::write(file, "");
    }
    if let Err(e) = update.install(&bytes) {
        was_tucked(app);
        let why = format!("No se ha podido actualizar: {e}");
        *app.state::<Ready>().0.lock().unwrap_or_else(|e| e.into_inner()) = Some((update, bytes));
        return Err(why);
    }
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn se_ofrece_lo_de_cada_equipo_y_nada_de_fuera_de_la_carpeta() {
        let dir = std::env::temp_dir().join(format!("asoma-versiones-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(answer(&dir, "windows-x86_64", "https://a.b").is_none());
        let release = r#"{"version":"1.2.0","files":{"windows-x86_64":{"file":"../../Asoma.exe","signature":"f"}}}"#;
        std::fs::write(dir.join("version.json"), release).unwrap();
        let said = answer(&dir, "windows-x86_64", "https://a.b").unwrap();
        assert_eq!(said["url"], "https://a.b/versiones/windows-x86_64/archivo");
        assert!(answer(&dir, "darwin-aarch64", "https://a.b").is_none());
        assert_eq!(file(&dir, "windows-x86_64").unwrap(), dir.join("Asoma.exe"));
        let _ = std::fs::remove_dir_all(dir);
    }
}

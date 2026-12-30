//! Las notas de una llamada. La voz de cada persona se guarda aparte mientras se habla y, al acabar, el programa `resumen`,
//! que va dentro de la app, la pasa a texto y la resume en este Mac. Las voces se borran en cuanto hay resumen.
//!
//! Cada llamada es una carpeta. Con `voces.json` ya está entera: si la app se cierra antes de resumirla, sigue al abrirse.

use std::collections::HashMap;
use std::fs::{self, File};
use std::os::unix::fs::{DirBuilderExt, FileExt};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::process::Command;
use tokio::time::timeout;

/// Muestras por segundo de lo que se guarda.
const RATE: u64 = 16_000;
/// Nadie habla más de esto seguido, y sin tope un fallo llenaría el disco.
const LONGEST: u64 = RATE * 60 * 60 * 12;
const VOICES: u8 = 32;
const READY: &str = "voces.json";

pub struct Recap {
    dir: PathBuf,
    /// La que se está tomando.
    now: Mutex<Option<Taking>>,
    /// De una en una.
    busy: tokio::sync::Mutex<()>,
}

struct Taking {
    dir: PathBuf,
    voices: HashMap<u8, File>,
}

#[derive(Deserialize)]
pub struct Voice {
    n: u8,
    name: String,
}

#[derive(Serialize, Deserialize)]
struct Entry {
    file: String,
    name: String,
}

#[derive(Serialize)]
pub struct Made {
    /// Con quién y cuándo, como lo puso la página.
    call: String,
    /// Lo que ha dicho el programa, tal cual.
    out: serde_json::Value,
}

impl Recap {
    pub fn new(dir: PathBuf) -> Self {
        // Una a medias se quedó sin acabar de golpe: no se sabe de quién es cada voz.
        for one in fs::read_dir(&dir).into_iter().flatten().flatten() {
            if !one.path().join(READY).exists() {
                let _ = fs::remove_dir_all(one.path());
            }
        }
        Self { dir, now: Mutex::default(), busy: Default::default() }
    }

    fn now(&self) -> std::sync::MutexGuard<'_, Option<Taking>> {
        self.now.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn begin(&self) -> Result<(), String> {
        self.discard();
        let when = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or_default();
        let dir = self.dir.join(when.to_string());
        fs::DirBuilder::new().recursive(true).mode(0o700).create(&dir).map_err(|e| e.to_string())?;
        *self.now() = Some(Taking { dir, voices: HashMap::new() });
        Ok(())
    }

    /// Un trozo de la voz `n`, desde la muestra `at`. Donde no se escribe nada queda silencio, y no ocupa.
    pub fn write(&self, n: u8, at: u64, bytes: &[u8]) -> Result<(), String> {
        if n >= VOICES || at > LONGEST || bytes.len() % 2 != 0 {
            return Err("trozo de voz que no vale".into());
        }
        let mut now = self.now();
        let Some(it) = now.as_mut() else { return Ok(()) };
        if !it.voices.contains_key(&n) {
            let file = File::create(it.dir.join(format!("{n}.pcm"))).map_err(|e| e.to_string())?;
            it.voices.insert(n, file);
        }
        it.voices[&n].write_all_at(bytes, at * 2).map_err(|e| e.to_string())
    }

    /// Ya no se toman más. Queda lista para resumirla.
    pub fn end(&self, call: &str, voices: Vec<Voice>) -> Result<(), String> {
        let Some(it) = self.now().take() else { return Ok(()) };
        let list: Vec<_> = voices.into_iter().filter(|v| it.voices.contains_key(&v.n)).map(|v| Entry { file: format!("{}.pcm", v.n), name: v.name }).collect();
        fs::write(it.dir.join("llamada.txt"), call).map_err(|e| e.to_string())?;
        fs::write(it.dir.join(READY), serde_json::to_vec(&list).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
    }

    pub fn discard(&self) {
        if let Some(it) = self.now().take() {
            let _ = fs::remove_dir_all(it.dir);
        }
    }

    /// Resume la más antigua que espere. `None`: no hay ninguna.
    pub async fn next(&self) -> Result<Option<Made>, String> {
        let _one = self.busy.lock().await;
        let mut ready: Vec<_> = fs::read_dir(&self.dir).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.join(READY).exists()).collect();
        ready.sort();
        let Some(dir) = ready.first() else { return Ok(None) };
        let made = make(dir).await;
        // También si ha ido mal: volvería a fallar cada vez que se abra la app.
        let _ = fs::remove_dir_all(dir);
        made.map(Some)
    }
}

async fn make(dir: &Path) -> Result<Made, String> {
    let call = fs::read_to_string(dir.join("llamada.txt")).unwrap_or_default();
    let folder = dir.to_str().ok_or("carpeta con un nombre raro")?;
    let out = run(&["hacer", folder], Duration::from_secs(60 * 60)).await?;
    Ok(Made { call, out: serde_json::from_slice(&out).map_err(|e| e.to_string())? })
}

/// Este Mac puede: hace falta macOS 26 y tener la voz del idioma, que ya viene con el sistema.
pub async fn able() -> bool {
    #[derive(Deserialize)]
    struct Can {
        voice: bool,
    }
    let out = run(&["puede"], Duration::from_secs(20)).await;
    out.ok().and_then(|out| serde_json::from_slice::<Can>(&out).ok()).is_some_and(|can| can.voice)
}

async fn run(args: &[&str], most: Duration) -> Result<Vec<u8>, String> {
    let mut cmd = Command::new(binary().ok_or("falta el programa que resume")?);
    // Con calma: si hay otra llamada en marcha, esa va antes.
    cmd.args(args).stdin(Stdio::null()).kill_on_drop(true);
    let out = timeout(most, cmd.output()).await.map_err(|_| "ha tardado demasiado")?.map_err(|e| e.to_string())?;
    let said = String::from_utf8_lossy(&out.stderr);
    if !said.trim().is_empty() {
        log::warn!("resumen: {}", said.trim());
    }
    if out.status.success() { Ok(out.stdout) } else { Err(said.lines().last().unwrap_or("no se sabe por qué").to_owned()) }
}

/// Va junto al ejecutable. Las pruebas están una carpeta más adentro.
fn binary() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let beside = exe.parent()?;
    let mut places = vec![beside.join("resumen")];
    if cfg!(debug_assertions) {
        places.extend(beside.parent().map(|up| up.join("resumen")));
    }
    places.into_iter().find(|p| p.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("asoma-notas-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }
    fn inside(dir: &Path) -> Vec<PathBuf> {
        fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).collect()
    }

    #[test]
    fn each_voice_keeps_its_place() {
        let dir = folder("sitio");
        let recap = Recap::new(dir.clone());
        recap.begin().unwrap();
        recap.write(0, 3, &[1, 2]).unwrap();
        recap.write(0, 0, &[9, 9]).unwrap();
        assert!(recap.write(VOICES, 0, &[0, 0]).is_err() && recap.write(0, LONGEST + 1, &[0, 0]).is_err() && recap.write(0, 0, &[0]).is_err());
        let voices = vec![Voice { n: 0, name: "Ana".into() }, Voice { n: 1, name: "Eva".into() }];
        recap.end("con Ana", voices).unwrap();
        let one = &inside(&dir)[0];
        assert_eq!(fs::read(one.join("0.pcm")).unwrap(), [9, 9, 0, 0, 0, 0, 1, 2]);
        // Quien no ha dicho nada no sale.
        assert_eq!(fs::read_to_string(one.join(READY)).unwrap(), r#"[{"file":"0.pcm","name":"Ana"}]"#);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn only_finished_ones_survive_a_crash() {
        let dir = folder("corte");
        let recap = Recap::new(dir.clone());
        recap.begin().unwrap();
        recap.end("una", vec![]).unwrap();
        std::thread::sleep(Duration::from_millis(3));
        recap.begin().unwrap();
        recap.write(0, 0, &[1, 1]).unwrap();
        assert_eq!(inside(&dir).len(), 2);
        drop(recap);
        let again = Recap::new(dir.clone());
        assert_eq!(inside(&dir).len(), 1);
        // Sin haber empezado, no molesta.
        again.write(0, 0, &[1, 1]).unwrap();
        again.end("nada", vec![]).unwrap();
        fs::remove_dir_all(dir).unwrap();
    }
}

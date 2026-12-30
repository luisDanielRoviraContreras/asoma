//! Guardar en Descargas lo que llega por el chat, y las grabaciones. Va trozo a trozo, directo al disco: así no importa lo
//! grande que sea. Hasta que está entero tiene otro nombre, y al terminar queda marcado como venido de fuera, igual que lo
//! que baja un navegador: si es un programa, el sistema avisa antes de abrirlo.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::call::file_name;

pub struct Shelf {
    dir: PathBuf,
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    last: u32,
    half: HashMap<u32, Half>,
    /// Lo que se ha guardado desde que se abrió la app. Solo eso se puede enseñar en su carpeta.
    done: HashSet<PathBuf>,
}

/// Uno a medias.
struct Half {
    file: File,
    path: PathBuf,
    name: String,
    /// Aunque se quede sin terminar, sirve: una grabación hasta donde llegue.
    keep: bool,
}

impl Shelf {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir, inner: Mutex::default() }
    }

    fn inner(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn begin(&self, name: &str, keep: bool) -> io::Result<u32> {
        fs::create_dir_all(&self.dir)?;
        let name = file_name(name);
        let mut inner = self.inner();
        inner.last += 1;
        let id = inner.last;
        let path = self.dir.join(format!(".videollamadas-{}-{id}.parte", std::process::id()));
        let file = File::create(&path)?;
        inner.half.insert(id, Half { file, path, name, keep });
        Ok(id)
    }

    pub fn write(&self, id: u32, bytes: &[u8]) -> io::Result<()> {
        // Con una copia del archivo, un disco lento no para a los demás.
        let mut file = self.inner().half.get(&id).ok_or(ErrorKind::NotFound)?.file.try_clone()?;
        file.write_all(bytes)
    }

    /// Ya está entero. Devuelve dónde ha quedado.
    pub fn end(&self, id: u32) -> io::Result<PathBuf> {
        let half = self.inner().half.remove(&id).ok_or(ErrorKind::NotFound)?;
        drop(half.file);
        let path = free_path(&self.dir, &half.name)?;
        fs::rename(&half.path, &path)?;
        mark(&path);
        self.inner().done.insert(path.clone());
        Ok(path)
    }

    pub fn discard(&self, id: u32) {
        if let Some(half) = self.inner().half.remove(&id) {
            let _ = fs::remove_file(half.path);
        }
    }

    /// Se cierra la app: lo que sirva a medias se guarda, y lo demás se borra.
    pub fn close(&self) {
        let left: Vec<_> = self.inner().half.iter().map(|(id, half)| (*id, half.keep)).collect();
        for (id, keep) in left {
            if keep {
                let _ = self.end(id);
            } else {
                self.discard(id);
            }
        }
    }

    pub fn has(&self, path: &Path) -> bool {
        self.inner().done.contains(path)
    }
}

/// Un nombre que no pise nada: «foto.jpg», «foto (2).jpg»… Lo deja cogido, vacío.
fn free_path(dir: &Path, name: &str) -> io::Result<PathBuf> {
    let (stem, end) = match name.rfind('.') {
        Some(dot) if dot > 0 => name.split_at(dot),
        _ => (name, ""),
    };
    for n in 1..10_000 {
        let path = dir.join(if n == 1 { name.to_owned() } else { format!("{stem} ({n}){end}") });
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(_) => return Ok(path),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    Err(ErrorKind::AlreadyExists.into())
}

#[cfg(target_os = "macos")]
fn mark(path: &Path) {
    use std::os::unix::ffi::OsStrExt;
    use std::time::{SystemTime, UNIX_EPOCH};

    let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else { return };
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or_default();
    let value = format!("0081;{now:08x};Asoma;");
    // SAFETY: cadenas válidas y terminadas en cero, y el tamaño es el de `value`.
    unsafe { libc::setxattr(path.as_ptr(), c"com.apple.quarantine".as_ptr(), value.as_ptr().cast(), value.len(), 0, 0) };
}

#[cfg(windows)]
fn mark(path: &Path) {
    let mut zone = path.as_os_str().to_owned();
    zone.push(":Zone.Identifier");
    let _ = fs::write(zone, "[ZoneTransfer]\r\nZoneId=3\r\n");
}

#[cfg(not(any(target_os = "macos", windows)))]
fn mark(_: &Path) {}

/// Por qué no se ha podido, para decírselo a la persona.
pub fn why(e: &io::Error) -> String {
    match e.kind() {
        ErrorKind::PermissionDenied => "No hay permiso para guardar en Descargas".into(),
        ErrorKind::StorageFull => "No queda sitio en el disco".into(),
        _ => format!("No se ha podido guardar: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shelf(name: &str) -> Shelf {
        let dir = std::env::temp_dir().join(format!("videollamadas-guardar-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        Shelf::new(dir)
    }

    fn save(shelf: &Shelf, name: &str, parts: &[&[u8]]) -> PathBuf {
        let id = shelf.begin(name, false).unwrap();
        for part in parts {
            shelf.write(id, part).unwrap();
        }
        shelf.end(id).unwrap()
    }

    #[test]
    fn junta_los_trozos_y_no_pisa_nada() {
        let shelf = shelf("trozos");
        let first = save(&shelf, "plan.pdf", &[b"uno ", b"dos"]);
        let second = save(&shelf, "plan.pdf", &[b"otro"]);
        assert_eq!(fs::read(&first).unwrap(), b"uno dos");
        assert_eq!(second.file_name().unwrap(), "plan (2).pdf");
        assert_eq!(save(&shelf, "LEEME", &[]).file_name().unwrap(), "LEEME");
        assert_eq!(save(&shelf, "LEEME", &[]).file_name().unwrap(), "LEEME (2)");
        assert!(shelf.has(&second) && !shelf.has(Path::new("/etc/hosts")));
        assert_eq!(fs::read_dir(&shelf.dir).unwrap().count(), 4, "no queda nada a medias");
        fs::remove_dir_all(&shelf.dir).unwrap();
    }

    #[test]
    fn nunca_sale_de_su_carpeta() {
        let shelf = shelf("carpeta");
        for name in ["../../fuera.txt", "/etc/passwd", "..", ".oculto", "a:b", "C:\\Windows\\x.dll"] {
            assert_eq!(save(&shelf, name, &[b"x"]).parent().unwrap(), shelf.dir, "{name}");
        }
        fs::remove_dir_all(&shelf.dir).unwrap();
    }

    #[test]
    fn lo_cancelado_no_deja_rastro_y_lo_grabado_se_queda() {
        let shelf = shelf("cancelado");
        let (a, _, video) = (shelf.begin("a", false).unwrap(), shelf.begin("b", false).unwrap(), shelf.begin("grabación.mp4", true).unwrap());
        shelf.write(video, b"hasta aqui").unwrap();
        shelf.discard(a);
        assert!(shelf.write(a, b"x").is_err());
        shelf.close();
        let left: Vec<_> = fs::read_dir(&shelf.dir).unwrap().map(|f| f.unwrap().path()).collect();
        assert_eq!(left, [shelf.dir.join("grabación.mp4")]);
        assert_eq!(fs::read(&left[0]).unwrap(), b"hasta aqui");
        fs::remove_dir_all(&shelf.dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn queda_marcado_como_venido_de_fuera() {
        let shelf = shelf("marca");
        let path = save(&shelf, "programa.command", &[b"echo hola"]);
        let seen = std::process::Command::new("/usr/bin/xattr").arg("-l").arg(&path).output().unwrap();
        assert!(String::from_utf8_lossy(&seen.stdout).contains("com.apple.quarantine: 0081;"));
        fs::remove_dir_all(&shelf.dir).unwrap();
    }
}

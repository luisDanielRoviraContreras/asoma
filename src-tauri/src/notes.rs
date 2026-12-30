//! El chat con cada compañero. Se guarda en los dos ordenadores y en ningún otro sitio. Lo que se escribe con la otra
//! persona desconectada espera aquí, y sale en cuanto se conecta.

use std::collections::HashMap;
use std::fs;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::call::file_name;

/// Los últimos que se recuerdan con cada uno.
const KEPT: usize = 2000;
const TEXT_MAX: usize = 4000;

/// Un archivo que se manda sin estar los dos a la vez.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Parcel {
    pub name: String,
    pub size: u64,
}

/// Lo que viaja.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Note {
    pub id: String,
    pub at: u64,
    pub text: String,
    #[serde(default)]
    pub file: Option<Parcel>,
}

impl Note {
    /// Viene de otro equipo: el número hace de nombre de archivo, y lo demás se enseña tal cual.
    pub fn clean(mut self, now: u64) -> Option<Self> {
        let fine = (8..=40).contains(&self.id.len()) && self.id.bytes().all(|b| b.is_ascii_alphanumeric());
        self.text = self.text.chars().filter(|c| !c.is_control() || *c == '\n').take(TEXT_MAX).collect();
        if let Some(file) = &mut self.file {
            file.name = file_name(&file.name);
        }
        // Un reloj adelantado no puede dejar lo suyo siempre al final.
        self.at = self.at.min(now);
        (fine && (self.file.is_some() || !self.text.trim().is_empty())).then_some(self)
    }
}

/// Lo que se guarda y se enseña.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Line {
    #[serde(flatten)]
    pub note: Note,
    pub mine: bool,
    /// Mío: ya lo tiene en su ordenador. Suyo: siempre.
    pub there: bool,
    /// El archivo ha llegado entero.
    #[serde(default)]
    pub taken: bool,
    /// Dónde se ha guardado, si es suyo.
    #[serde(default)]
    pub path: Option<PathBuf>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Talk {
    lines: Vec<Line>,
    unread: u32,
}

/// Todas las conversaciones.
#[derive(Default)]
pub struct Notes {
    dir: PathBuf,
    talks: HashMap<String, Talk>,
}

impl Notes {
    pub fn new(dir: PathBuf) -> Self {
        Notes { dir, talks: HashMap::new() }
    }

    fn file(&self, id: &str) -> PathBuf {
        self.dir.join("charlas").join(format!("{id}.json"))
    }

    /// Donde esperan los archivos que aún no se han podido entregar.
    pub fn parcel(&self, note: &str) -> PathBuf {
        self.dir.join("pendientes").join(note)
    }

    fn talk(&mut self, id: &str) -> &mut Talk {
        if !self.talks.contains_key(id) {
            let read = fs::read(self.file(id)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
            self.talks.insert(id.into(), read);
        }
        self.talks.get_mut(id).expect("recién puesta")
    }

    fn save(&mut self, id: &str) -> io::Result<()> {
        let file = self.file(id);
        let talk = self.talk(id);
        let extra = talk.lines.len().saturating_sub(KEPT);
        let old: Vec<Line> = talk.lines.drain(..extra).collect();
        write_private(&file, &serde_json::to_vec(talk)?)?;
        for line in old.iter().filter(|l| l.mine && l.note.file.is_some()) {
            let _ = fs::remove_file(self.parcel(&line.note.id));
        }
        Ok(())
    }

    pub fn lines(&mut self, id: &str) -> Vec<Line> {
        self.talk(id).lines.clone()
    }

    pub fn unread(&mut self, id: &str) -> u32 {
        self.talk(id).unread
    }

    /// Ya se han visto. Dice si había algo sin ver.
    pub fn seen(&mut self, id: &str) -> bool {
        let was = std::mem::take(&mut self.talk(id).unread) > 0;
        if was {
            let _ = self.save(id);
        }
        was
    }

    /// Lo que he escrito yo.
    pub fn mine(&mut self, id: &str, note: Note) -> io::Result<Line> {
        let line = Line { note, mine: true, there: false, taken: false, path: None };
        self.talk(id).lines.push(line.clone());
        self.save(id)?;
        Ok(line)
    }

    /// Lo que ha escrito la otra persona. Nada, si ya lo tenía.
    pub fn theirs(&mut self, id: &str, note: Note) -> io::Result<Option<Line>> {
        let talk = self.talk(id);
        if talk.lines.iter().any(|l| l.note.id == note.id) {
            return Ok(None);
        }
        let line = Line { note, mine: false, there: true, taken: false, path: None };
        talk.lines.push(line.clone());
        talk.unread += 1;
        if let Err(e) = self.save(id) {
            // Sin guardar no se da por recibido: lo volverá a mandar.
            self.talks.remove(id);
            return Err(e);
        }
        Ok(Some(line))
    }

    fn change(&mut self, id: &str, note: &str, mine: bool, how: impl FnOnce(&mut Line)) -> Option<Line> {
        let line = self.talk(id).lines.iter_mut().rev().find(|l| l.note.id == note && l.mine == mine)?;
        how(line);
        let line = line.clone();
        let _ = self.save(id);
        Some(line)
    }

    /// Mi mensaje ya está en su ordenador.
    pub fn there(&mut self, id: &str, note: &str) -> Option<Line> {
        self.change(id, note, true, |l| l.there = true)
    }

    /// Mi archivo ya lo tiene: la copia que esperaba sobra.
    pub fn delivered(&mut self, id: &str, note: &str) -> Option<Line> {
        let line = self.change(id, note, true, |l| (l.there, l.taken) = (true, true))?;
        let _ = fs::remove_file(self.parcel(note));
        Some(line)
    }

    /// Su archivo ya lo tengo.
    pub fn received(&mut self, id: &str, note: &str, path: Option<PathBuf>) -> Option<Line> {
        self.change(id, note, false, |l| (l.taken, l.path) = (true, path))
    }

    /// Lo mío que aún no le ha llegado, en orden.
    pub fn waiting(&mut self, id: &str) -> Vec<Note> {
        self.talk(id).lines.iter().filter(|l| l.mine && !l.there).map(|l| l.note.clone()).collect()
    }

    /// ¿Es un archivo mío para esa persona?
    pub fn owes(&mut self, id: &str, note: &str) -> bool {
        self.talk(id).lines.iter().any(|l| l.mine && l.note.id == note && l.note.file.is_some() && !l.taken)
    }

    /// Ya no es compañero: con él se va lo hablado.
    pub fn forget(&mut self, id: &str) {
        let parcels: Vec<String> = self.lines(id).into_iter().filter(|l| l.mine && l.note.file.is_some()).map(|l| l.note.id).collect();
        for note in parcels {
            let _ = fs::remove_file(self.parcel(&note));
        }
        self.talks.remove(id);
        let _ = fs::remove_file(self.file(id));
    }
}

/// Un trozo de un archivo que espera.
pub fn read_part(path: &Path, at: u64, long: usize) -> io::Result<Vec<u8>> {
    let mut file = fs::File::open(path)?;
    file.seek(SeekFrom::Start(at))?;
    let mut bytes = Vec::with_capacity(long);
    file.take(long as u64).read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// Solo lo puede leer su dueño. A un lado y luego en su sitio, por si se va la luz a mitad.
pub fn write_private(file: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let aside = file.with_extension("nuevo");
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(&aside)?.write_all(bytes)?;
    fs::rename(aside, file)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(id: &str, text: &str) -> Note {
        Note { id: format!("aaaaaaaa{id}"), at: 1, text: text.into(), file: None }
    }
    fn place(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("asoma-notas-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn lo_escrito_espera_y_sigue_ahi_al_volver_a_abrir() {
        let dir = place("espera");
        let mut notes = Notes::new(dir.clone());
        notes.mine("nico", note("1", "hola")).unwrap();
        notes.mine("nico", note("2", "¿estás?")).unwrap();
        let mut notes = Notes::new(dir.clone());
        assert_eq!(notes.waiting("nico").len(), 2);
        notes.there("nico", "aaaaaaaa1");
        assert_eq!(notes.waiting("nico"), [note("2", "¿estás?")]);
        assert_eq!(Notes::new(dir.clone()).lines("nico").len(), 2);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn lo_repetido_no_sale_dos_veces_y_se_cuenta_lo_no_visto() {
        let dir = place("repetido");
        let mut notes = Notes::new(dir.clone());
        assert!(notes.theirs("ana", note("1", "hola")).unwrap().is_some());
        assert!(notes.theirs("ana", note("1", "hola")).unwrap().is_none());
        assert_eq!(notes.unread("ana"), 1);
        assert!(notes.seen("ana"));
        assert_eq!(Notes::new(dir.clone()).unread("ana"), 0);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn el_archivo_que_esperaba_se_borra_al_entregarlo() {
        let dir = place("archivo");
        let mut notes = Notes::new(dir.clone());
        let sent = Note { file: Some(Parcel { name: "a.mov".into(), size: 5 }), ..note("1", "") };
        write_private(&notes.parcel(&sent.id), b"video").unwrap();
        notes.mine("ana", sent.clone()).unwrap();
        assert!(notes.owes("ana", &sent.id));
        assert!(!notes.owes("eva", &sent.id), "solo para quien es");
        assert_eq!(read_part(&notes.parcel(&sent.id), 1, 3).unwrap(), b"ide");
        notes.delivered("ana", &sent.id);
        assert!(!notes.parcel(&sent.id).exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn de_fuera_solo_pasa_lo_que_puede_ser_un_mensaje() {
        assert!(Note { id: "../../otro".into(), ..note("1", "x") }.clean(9).is_none());
        assert!(note("1", "  ").clean(9).is_none());
        let far = Note { at: 99, file: Some(Parcel { name: "../x/y.mov".into(), size: 1 }), ..note("1", "a\u{7}b") }.clean(9).unwrap();
        assert_eq!((far.at, far.text.as_str()), (9, "ab"));
        assert!(!far.file.unwrap().name.contains('/'));
    }
}

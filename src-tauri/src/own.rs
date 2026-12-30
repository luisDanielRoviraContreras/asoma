//! El link fijo: un nombre en el dominio de quien llama que siempre lleva a este equipo.
//! Se conecta una vez, con permiso de la persona en la web de Cloudflare. Ese permiso vale para todo su dominio, así
//! que se borra al terminar: solo queda la llave de este túnel, en el llavero del sistema.

use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, BufReader};

use crate::call::secret;
use crate::cloudflared;

/// Con este nombre está guardado ya en el llavero. La app se llama ahora Asoma, pero cambiarlo perdería el link fijo.
const VAULT: &str = "Videollamadas";
const LOGIN: &str = "https://dash.cloudflare.com/";

/// Lo que se recuerda de una vez a otra. La llave va aparte.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Own {
    pub host: String,
    /// El código del link. Quien no lo tenga no pasa de la portada.
    pub room: String,
    pub on: bool,
    /// Quién invita, para que lo lea quien espere en la puerta.
    pub name: String,
}

/// Lo que abre el túnel, tal como lo escribe `cloudflared`. Con ella no se puede tocar nada más de la cuenta.
#[derive(Clone)]
pub struct Key {
    pub id: String,
    pub text: String,
}

impl Key {
    fn read(text: String) -> Option<Self> {
        let all: serde_json::Value = serde_json::from_str(&text).ok()?;
        Some(Key { id: all["TunnelID"].as_str()?.to_owned(), text })
    }
}

/// Dónde se guarda. En las pruebas, todo en una carpeta: ni el llavero ni los datos de la persona se tocan.
pub struct Memory {
    pub dir: PathBuf,
    pub keychain: bool,
}

impl Memory {
    pub fn load(&self) -> Option<Own> {
        serde_json::from_slice(&std::fs::read(self.file()).ok()?).ok()
    }

    pub fn save(&self, own: &Own) -> io::Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        // A un lado y luego en su sitio: un apagón a mitad no deja el archivo roto.
        let aside = self.file().with_extension("nuevo");
        std::fs::write(&aside, serde_json::to_vec_pretty(own)?)?;
        std::fs::rename(aside, self.file())
    }

    /// Puede tardar: si la app ha cambiado desde que se guardó, el Mac pregunta a la persona antes de darla.
    pub async fn key(&self, host: &str) -> Result<Key, String> {
        let text = match self.keychain {
            true => in_keychain(host, |entry| entry.get_password()).await,
            false => std::fs::read_to_string(self.dir.join(host)).map_err(|e| e.to_string()),
        };
        text.ok().and_then(Key::read).ok_or_else(|| "No se encuentra su llave en este ordenador".into())
    }

    pub async fn keep(&self, host: &str, key: &Key) -> Result<(), String> {
        let text = key.text.clone();
        match self.keychain {
            true => in_keychain(host, move |entry| entry.set_password(&text)).await,
            false => std::fs::create_dir_all(&self.dir).and_then(|()| std::fs::write(self.dir.join(host), text)).map_err(|e| e.to_string()),
        }
        .map_err(|e| format!("No se ha podido guardar la llave: {e}"))
    }

    pub async fn drop_key(&self, host: &str) {
        match self.keychain {
            true => drop(in_keychain(host, |entry| entry.delete_credential()).await),
            false => drop(std::fs::remove_file(self.dir.join(host))),
        }
    }

    pub async fn forget(&self, host: &str) {
        let _ = std::fs::remove_file(self.file());
        self.drop_key(host).await;
    }

    fn file(&self) -> PathBuf {
        self.dir.join("link-fijo.json")
    }
}

async fn in_keychain<T: Send + 'static>(
    host: &str,
    act: impl FnOnce(&keyring::v1::Entry) -> keyring::v1::Result<T> + Send + 'static,
) -> Result<T, String> {
    let host = host.to_owned();
    let done = tokio::task::spawn_blocking(move || act(&keyring::v1::Entry::new(VAULT, &host)?)).await;
    done.map_err(|e| e.to_string())?.map_err(|e| e.to_string())
}

/// El permiso que da la persona para crear cosas en su dominio. Al soltarlo desaparece del disco.
pub struct Permit {
    dir: PathBuf,
    /// El túnel ya creado, si luego hubo que elegir otro nombre.
    key: Option<Key>,
    /// La dirección entera que ya llevaba a otro sitio.
    taken: Option<String>,
}

/// Cómo ha quedado el nombre que se pidió, con el dominio detrás.
#[derive(Debug, PartialEq)]
pub enum Named {
    Done(String),
    /// Ya lleva a otro sitio. Si Cloudflare no dice en qué dominio, va solo lo que se pidió, y no se puede cambiar.
    Taken(String),
}

impl Permit {
    /// Lo pide en la web de Cloudflare y espera. `show` recibe la página que hay que abrir.
    pub async fn ask(show: impl Fn(&str)) -> Result<Self, String> {
        sweep();
        let permit = Permit { dir: place(), key: None, taken: None };
        private_dir(&permit.dir).map_err(|e| e.to_string())?;
        let mut cmd = cloudflared::lasting()?;
        // Con otra carpeta personal no pisa el permiso que la persona pueda tener ya. Y sin PATH no encuentra el
        // navegador: escribe la dirección y la abre la app, que así puede abrirla otra vez.
        cmd.args(["tunnel", "login"]).env("HOME", &permit.dir).env("PATH", "");
        let mut child = cloudflared::start(cmd)?;
        let Some(output) = child.stderr.take() else { return Err("cloudflared no responde".into()) };
        let mut lines = BufReader::new(output).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if line.trim().starts_with(LOGIN) {
                show(line.trim());
            }
        }
        if permit.cert().is_file() { Ok(permit) } else { Err("No ha llegado el permiso de Cloudflare".into()) }
    }

    /// Crea el túnel, si aún no está, y le pone nombre. Si ya lleva a otro sitio, lo dice; entonces se puede cambiar
    /// llamando otra vez con `replace`.
    pub async fn name(&mut self, label: &str, replace: bool) -> Result<Named, String> {
        let cert = self.cert().to_string_lossy().into_owned();
        if self.key.is_none() {
            let file = self.dir.join("llave.json");
            let name = format!("videollamadas-{}", secret()[..6].to_lowercase());
            let create = ["tunnel", "--origincert", &cert, "create", "--credentials-file", &file.to_string_lossy(), &name];
            cloudflared::once(&create).await?;
            self.key = std::fs::read_to_string(&file).ok().and_then(Key::read);
        }
        let Some(key) = &self.key else { return Err("Cloudflare no ha dado la llave del túnel".into()) };
        // Para un nombre nuevo basta con el principio: Cloudflare le añade el dominio elegido. Para quitárselo a otro
        // sitio lo exige entero, y es el que acaba de decir.
        let whole = self.taken.take().filter(|host| replace && host.split('.').next() == Some(label));
        let mut route = vec!["tunnel", "--origincert", &cert, "route", "dns"];
        if whole.is_some() {
            route.push("--overwrite-dns");
        }
        route.extend([key.id.as_str(), whole.as_deref().unwrap_or(label)]);
        match cloudflared::once(&route).await {
            Ok(said) => full_name(&said, label).map(Named::Done).ok_or("Cloudflare no ha dicho en qué dominio".into()),
            Err(why) if why.contains("code: 1003") || why.contains("already exists") => {
                self.taken = full_name(&why, label);
                Ok(Named::Taken(self.taken.clone().unwrap_or_else(|| label.into())))
            }
            Err(why) => Err(why),
        }
    }

    pub fn key(&self) -> Option<&Key> {
        self.key.as_ref()
    }

    /// Si se deja a medias, tampoco queda el túnel en su cuenta.
    pub async fn discard(self) {
        if let Some(key) = &self.key {
            let _ = cloudflared::once(&["tunnel", "--origincert", &self.cert().to_string_lossy(), "delete", "-f", &key.id]).await;
        }
    }

    fn cert(&self) -> PathBuf {
        self.dir.join(".cloudflared").join("cert.pem")
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        sweep();
    }
}

/// Borra el permiso. También al abrir la app, por si la anterior se cerró de golpe a mitad.
pub fn sweep() {
    let _ = std::fs::remove_dir_all(place());
}

fn place() -> PathBuf {
    std::env::temp_dir().join("videollamadas-permiso")
}

#[cfg(unix)]
fn private_dir(dir: &Path) -> io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new().mode(0o700).create(dir)
}

/// En Windows, la carpeta de temporales ya es de cada persona.
#[cfg(windows)]
fn private_dir(dir: &Path) -> io::Result<()> {
    std::fs::create_dir(dir)
}

/// Deja un nombre que valga como dirección: «Mis llamadas» es «mis-llamadas».
pub fn tidy(label: &str) -> Option<String> {
    let label = label.trim().to_lowercase().replace([' ', '_'], "-");
    let label = label.split('.').next().unwrap_or_default().trim_matches('-');
    let fine = !label.is_empty() && label.len() <= 63 && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    fine.then(|| label.to_owned())
}

/// Se pide «llamadas» y Cloudflare le añade el dominio elegido: «llamadas.midominio.com».
fn full_name(said: &str, label: &str) -> Option<String> {
    said.split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '-')))
        .map(|word| word.trim_matches('.').to_lowercase())
        .find(|word| word.strip_prefix(label).is_some_and(|domain| domain.starts_with('.') && domain.len() > 3))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn el_nombre_entero_lo_dice_cloudflare() {
        let added = "2026-12-26T22:42:40Z INF Added CNAME llamadas.midominio.com which will route to this tunnel tunnelID=508cc3a1";
        assert_eq!(full_name(added, "llamadas").as_deref(), Some("llamadas.midominio.com"));
        let taken = "Failed to add route: code: 1003, reason: Failed to create record www.midominio.es with err An A, AAAA, or CNAME record with that host already exists. For more details, refer to <https://developers.cloudflare.com/dns/manage-dns-records/>.";
        assert_eq!(full_name(taken, "www").as_deref(), Some("www.midominio.es"));
        let brief = "Failed to add route: code: 1003, reason: An A, AAAA, or CNAME record with that host already exists.";
        assert_eq!(full_name(brief, "www"), None);
        assert_eq!(full_name("Added CNAME llamadas which will route to this tunnel", "llamadas"), None);
    }

    #[test]
    fn nombres_que_valen_como_direccion() {
        assert_eq!(tidy(" Mis llamadas ").as_deref(), Some("mis-llamadas"));
        assert_eq!(tidy("llamadas.midominio.com").as_deref(), Some("llamadas"));
        assert_eq!(tidy("-nico-").as_deref(), Some("nico"));
        for bad in ["", " . ", "año", "a/b", "--overwrite dns;", &"a".repeat(64)] {
            assert_eq!(tidy(bad), None, "{bad}");
        }
    }

    #[tokio::test]
    async fn se_recuerda_de_una_vez_a_otra() {
        let memory = Memory { dir: std::env::temp_dir().join(format!("videollamadas-{}", secret())), keychain: false };
        assert_eq!(memory.load(), None);
        let own = Own { host: "llamadas.midominio.com".into(), room: "abc-defg-hij".into(), on: true, name: "Nico".into() };
        memory.save(&own).unwrap();
        memory.keep(&own.host, &Key { id: "uno".into(), text: r#"{"TunnelID":"uno","TunnelSecret":"x"}"#.into() }).await.unwrap();
        assert_eq!(memory.load(), Some(own.clone()));
        assert_eq!(memory.key(&own.host).await.ok().map(|k| k.id).as_deref(), Some("uno"));
        memory.forget(&own.host).await;
        assert_eq!(memory.load(), None);
        assert!(memory.key(&own.host).await.is_err());
        std::fs::remove_dir(memory.dir).unwrap();
    }

    /// Usa el llavero de verdad: guarda una llave de mentira, la lee y la borra.
    #[tokio::test]
    #[ignore = "toca el llavero del sistema"]
    async fn la_llave_va_y_vuelve_del_llavero() {
        let memory = Memory { dir: std::env::temp_dir().join("videollamadas-nada"), keychain: true };
        let host = "prueba.videollamadas.invalid";
        memory.keep(host, &Key { id: "uno".into(), text: r#"{"TunnelID":"uno"}"#.into() }).await.unwrap();
        assert_eq!(memory.key(host).await.ok().map(|k| k.id).as_deref(), Some("uno"));
        memory.forget(host).await;
        assert!(memory.key(host).await.is_err());
    }

    /// Le pide a Cloudflare la página del permiso, sin abrirla, y se arrepiente.
    #[tokio::test]
    #[ignore = "habla con Cloudflare"]
    async fn el_permiso_se_pide_en_la_web_de_cloudflare() {
        let (tell, told) = tokio::sync::oneshot::channel();
        let tell = std::sync::Mutex::new(Some(tell));
        let asking = Permit::ask(|url| drop(tell.lock().unwrap().take().map(|t| t.send(url.to_owned()))));
        tokio::select! {
            _ = asking => panic!("nadie ha dado permiso"),
            url = told => assert!(url.unwrap().starts_with("https://dash.cloudflare.com/argotunnel?")),
        }
        assert!(!place().exists(), "no queda nada en el disco");
    }
}

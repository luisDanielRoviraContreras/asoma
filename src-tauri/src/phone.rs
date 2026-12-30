//! El móvil, por el mismo wifi: lo que se ve y se oye en él llega aquí y la página hace con ello una pantalla compartida
//! (`phone.ts`). Solo en el Mac. No sale a internet: del móvil a este ordenador, y de aquí a la llamada.
//!
//! El iPhone usa «Duplicar pantalla» y lo recibe `receptor`, un programa aparte (`movil/`). En Android lo mandan `adb` y el
//! servidor de scrcpy, que se copia al móvil al empezar; la primera vez se enlaza con un QR.
//!
//! Los dos acaban en los mismos paquetes. De cabecera, 16 bytes: qué es, si es una imagen entera, dos de relleno, cuántos
//! bytes vienen (32 bits) y cuándo, en microsegundos (64). Qué puede ser:
//! R se le espera · Q el QR: su lado y sus cuadros · N nombre del móvil · V imagen, H.264 con marcas de inicio ·
//! A sonido: velocidad (32 bits) y muestras de 16 bits, izquierda y derecha · E ha acabado · X no se puede, y por qué.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use qrcodegen::{QrCode, QrCodeEcc};
use rand::Rng;
use serde::Deserialize;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::net::TcpStream;
use tokio::process::Command;
use tokio::sync::Notify;
use tokio::task::JoinHandle;
use tokio::time::{sleep, timeout};

use crate::cloudflared::tied_to_us;

/// La del `scrcpy-server` que va en la app: si no es esta misma, no arranca.
const SCRCPY: &str = "5.2";
/// Nada mide tanto. Si lo dice, es que se ha leído mal.
const HUGE: usize = 16 << 20;
/// Si la página no recoge nada en este rato, es que ya no está.
const FORGOTTEN: Duration = Duration::from_secs(8);

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Iphone,
    Android,
}

pub struct Phone {
    now: Mutex<Option<Live>>,
    /// Donde `adb` guarda su llave, aparte de la de quien programe para Android en este ordenador.
    home: PathBuf,
}

struct Live {
    pot: Arc<Pot>,
    task: JoinHandle<()>,
}

impl Drop for Live {
    fn drop(&mut self) {
        // Con la tarea se van sus programas.
        self.task.abort();
        self.pot.more.notify_one();
    }
}

impl Phone {
    pub fn new(home: PathBuf) -> Self {
        Self { now: Mutex::default(), home }
    }

    pub fn start(&self, kind: Kind, server: PathBuf) {
        let pot = Arc::new(Pot::default());
        let (to, home) = (pot.clone(), self.home.clone());
        // El de antes, fuera primero: usan los mismos puertos.
        lock(&self.now).take();
        let task = tauri::async_runtime::handle().inner().spawn(async move {
            let done = match kind {
                Kind::Iphone => iphone(&to).await,
                Kind::Android => android(&to, &home, &server).await,
            };
            match done {
                Ok(()) => to.put(b'E', false, 0, &[]),
                Err(why) => {
                    log::warn!("el móvil: {why}");
                    to.put(b'X', false, 0, why.as_bytes());
                }
            }
        });
        *lock(&self.now) = Some(Live { pot, task });
    }

    /// Lo que ha llegado desde la última vez, un paquete tras otro. Nada, si ya no se espera a ningún móvil.
    pub async fn read(&self) -> Option<Vec<u8>> {
        loop {
            let pot = lock(&self.now).as_ref()?.pot.clone();
            if let Some(bytes) = pot.take() {
                return Some(bytes);
            }
            let _ = timeout(Duration::from_secs(1), pot.more.notified()).await;
        }
    }

    pub fn stop(&self) {
        lock(&self.now).take();
    }
}

fn lock<T>(it: &Mutex<T>) -> MutexGuard<'_, T> {
    it.lock().unwrap_or_else(PoisonError::into_inner)
}

/* Donde caen los paquetes hasta que la página los recoge */

struct Pot {
    all: Mutex<VecDeque<Vec<u8>>>,
    more: Notify,
    taken: Mutex<Instant>,
}

impl Default for Pot {
    fn default() -> Self {
        Self { all: Mutex::default(), more: Notify::new(), taken: Mutex::new(Instant::now()) }
    }
}

impl Pot {
    fn put(&self, what: u8, key: bool, at: u64, data: &[u8]) {
        let mut one = Vec::with_capacity(16 + data.len());
        one.extend([what, key.into(), 0, 0]);
        one.extend((data.len() as u32).to_le_bytes());
        one.extend(at.to_le_bytes());
        one.extend(data);
        lock(&self.all).push_back(one);
        self.more.notify_one();
    }

    fn take(&self) -> Option<Vec<u8>> {
        *lock(&self.taken) = Instant::now();
        let mut all = lock(&self.all);
        (!all.is_empty()).then(|| all.drain(..).collect::<Vec<_>>().concat())
    }

    fn forgotten(&self) -> bool {
        lock(&self.taken).elapsed() > FORGOTTEN
    }
}

/* iPhone */

async fn iphone(pot: &Pot) -> Result<(), String> {
    let mut cmd = Command::new(beside("receptor")?);
    // Al cerrarse su entrada, porque la app acaba como sea, él también acaba.
    cmd.arg("Asoma").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|e| format!("No arranca lo que recibe al iPhone: {e}"))?;
    let mut out = child.stdout.take().ok_or("sin salida")?;
    let mut top = [0; 16];
    while out.read_exact(&mut top).await.is_ok() {
        let len = u32::from_le_bytes([top[4], top[5], top[6], top[7]]) as usize;
        let at = u64::from_le_bytes([top[8], top[9], top[10], top[11], top[12], top[13], top[14], top[15]]);
        let data = piece(&mut out, len).await?;
        if top[0] == b'E' {
            return Ok(());
        }
        pot.put(top[0], top[1] != 0, at, &data);
        if pot.forgotten() {
            return Ok(());
        }
    }
    Err("El Mac no deja que el iPhone lo encuentre. Mira si está conectado al wifi.".into())
}

async fn piece(from: &mut (impl AsyncRead + Unpin), len: usize) -> Result<Vec<u8>, String> {
    if len > HUGE {
        return Err("Lo que manda el móvil no se entiende.".into());
    }
    let mut data = vec![0; len];
    from.read_exact(&mut data).await.map_err(|e| e.to_string())?;
    Ok(data)
}

/* Android */

/// `adb`, con su propio servidor, puerto y llave: el de Android Studio, si lo hay, ni se entera.
struct Adb<'a> {
    bin: PathBuf,
    home: &'a Path,
    port: u16,
}

impl Adb<'_> {
    fn set(&self, mut cmd: Command) -> Command {
        cmd.env("HOME", self.home).env("ANDROID_ADB_SERVER_PORT", self.port.to_string()).env_remove("ANDROID_SERIAL").env_remove("ADB_VENDOR_KEYS").kill_on_drop(true);
        cmd
    }

    async fn run(&self, args: &[&str]) -> Result<String, String> {
        let mut cmd = self.set(Command::new(&self.bin));
        let out = timeout(Duration::from_secs(20), cmd.args(args).stdin(Stdio::null()).output()).await.map_err(|_| "El Android no contesta.")?;
        let out = out.map_err(|e| e.to_string())?;
        let said = String::from_utf8_lossy(&[out.stdout, out.stderr].concat()).trim().to_owned();
        if out.status.success() { Ok(said) } else { Err(said) }
    }
}

async fn android(pot: &Pot, home: &Path, server: &Path) -> Result<(), String> {
    std::fs::create_dir_all(home).map_err(|e| e.to_string())?;
    let port = std::net::TcpListener::bind(("127.0.0.1", 0)).and_then(|l| l.local_addr()).map_err(|e| e.to_string())?.port();
    let adb = Adb { bin: beside("adb")?, home, port };
    let mut serve = adb.set(tied_to_us(&adb.bin));
    let mut serving = serve.args(["nodaemon", "server"]).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|e| e.to_string())?;

    let (name, word) = (format!("asoma-{}", letters(6)), letters(10));
    let mut shown = false;
    let device = loop {
        if pot.forgotten() || serving.try_wait().is_ok_and(|s| s.is_some()) {
            return Err("No se puede buscar el Android. Prueba otra vez.".into());
        }
        // Al arrancar tarda un momento en contestar.
        if let Ok(list) = adb.run(&["devices"]).await {
            if let Some(serial) = usable(&list) {
                break serial.to_owned();
            }
            // Uno ya enlazado se conecta solo en un par de segundos, pero el QR se enseña ya, por si es la primera vez.
            if !shown {
                shown = true;
                pot.put(b'Q', false, 0, &qr(&format!("WIFI:T:ADB;S:{name};P:{word};;"))?);
            }
            if let Some(place) = adb.run(&["mdns", "services"]).await.ok().as_deref().and_then(|all| pairing(all, &name)) {
                pot.put(b'N', false, 0, &[]);
                adb.run(&["pair", place, &word]).await.map_err(|e| format!("No se ha podido enlazar: {e}"))?;
            }
        }
        sleep(Duration::from_millis(700)).await;
    };
    let model = adb.run(&["-s", &device, "shell", "getprop", "ro.product.model"]).await.unwrap_or_default();
    pot.put(b'N', false, 0, if model.is_empty() { "Android" } else { &model }.as_bytes());

    let path = "/data/local/tmp/asoma-server.jar";
    adb.run(&["-s", &device, "push", server.to_str().ok_or("ruta rara")?, path]).await?;
    let id = format!("{:08x}", rand::rng().random_range(0..0x7fff_ffffu32));
    let local = adb.run(&["-s", &device, "forward", "tcp:0", &format!("localabstract:scrcpy_{id}")]).await?;
    let local: u16 = local.lines().last().and_then(|l| l.trim().parse().ok()).ok_or("sin puerto")?;
    let old = adb.run(&["-s", &device, "shell", "getprop", "ro.build.version.sdk"]).await.ok().and_then(|v| v.parse::<u32>().ok()).is_some_and(|v| v < 30);
    let mut cmd = adb.set(Command::new(&adb.bin));
    cmd.args(["-s", &device, "shell", &format!("CLASSPATH={path}"), "app_process", "/", "com.genymobile.scrcpy.Server", SCRCPY]);
    cmd.args([&format!("scid={id}"), "tunnel_forward=true", "control=false", "audio_codec=raw", "max_size=2560", "max_fps=60", "video_bit_rate=16000000"]);
    // Hasta Android 11 el sonido no se deja coger.
    cmd.arg(format!("audio={}", !old)).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let _showing = cmd.spawn().map_err(|e| e.to_string())?;

    let mut video = first(local).await?;
    let audio = if old { None } else { TcpStream::connect(("127.0.0.1", local)).await.ok() };
    // Su nombre, que ya se sabe, y el tipo de imagen.
    piece(&mut video, 64 + 4).await?;
    tokio::select! {
        done = watch_video(pot, video) => done,
        done = hear(pot, audio) => done,
    }
}

/// El móvil tarda un poco en estar listo, y hasta entonces `adb` acepta la conexión y la corta. Cuando lo está, manda un cero.
async fn first(port: u16) -> Result<TcpStream, String> {
    for _ in 0..100 {
        if let Ok(mut socket) = TcpStream::connect(("127.0.0.1", port)).await
            && socket.read_u8().await.is_ok()
        {
            return Ok(socket);
        }
        sleep(Duration::from_millis(100)).await;
    }
    Err("El Android se ha conectado, pero no enseña su pantalla.".into())
}

/// Lo primero de cada cabecera: tamaño nuevo, los datos del codificador o una imagen entera. El resto, cuándo.
const SIZE: u64 = 1 << 63;
const SETUP: u64 = 1 << 62;
const KEY: u64 = 1 << 61;

async fn watch_video(pot: &Pot, mut from: TcpStream) -> Result<(), String> {
    let mut setup = Vec::new();
    // Si se corta, es que ha dejado de compartir o se ha ido del wifi.
    while let Ok(top) = from.read_u64().await {
        let Ok(len) = from.read_u32().await else { break };
        // Con el tamaño no viene nada más: ya lo dicen los datos del codificador.
        if top & SIZE != 0 {
            continue;
        }
        let Ok(data) = piece(&mut from, len as usize).await else { break };
        if top & SETUP != 0 {
            setup = data;
        } else if top & KEY != 0 {
            pot.put(b'V', true, top & (KEY - 1), &[&setup[..], &data].concat());
        } else {
            pot.put(b'V', false, top & (KEY - 1), &data);
        }
        if pot.forgotten() {
            break;
        }
    }
    Ok(())
}

/// Sin sonido se sigue igual: solo acaba con la imagen.
async fn hear(pot: &Pot, from: Option<TcpStream>) -> Result<(), String> {
    if let Some(mut from) = from
        && from.read_u32().await.is_ok_and(|codec| codec == 0x0072_6177)
    {
        while let Ok(top) = from.read_u64().await {
            let Ok(len) = from.read_u32().await else { break };
            let Ok(data) = piece(&mut from, len as usize).await else { break };
            if top & (SIZE | SETUP) == 0 {
                pot.put(b'A', false, top, &[&48_000u32.to_le_bytes()[..], &data].concat());
            }
        }
    }
    std::future::pending().await
}

/// El primer móvil listo. Los emuladores de quien programe para Android no cuentan, salvo en las pruebas.
fn usable(list: &str) -> Option<&str> {
    let all = list.lines().filter_map(|l| l.split_once('\t'));
    let fake = cfg!(debug_assertions) && std::env::var_os("EMULADOR").is_some();
    all.filter(|(serial, state)| state.trim() == "device" && (fake || !serial.starts_with("emulator-"))).map(|(serial, _)| serial).next()
}

/// Dónde espera el móvil que ha leído nuestro QR.
fn pairing<'a>(services: &'a str, name: &str) -> Option<&'a str> {
    services.lines().find_map(|l| {
        let mut parts = l.split_whitespace();
        (parts.next()? == name && parts.next()?.starts_with("_adb-tls-pairing.")).then(|| parts.next())?
    })
}

fn letters(n: usize) -> String {
    let mut rng = rand::rng();
    (0..n).map(|_| char::from(b"abcdefghijkmnpqrstuvwxyz23456789"[rng.random_range(0..32)])).collect()
}

/// Cuántos cuadros tiene de lado y, uno a uno, si es negro.
fn qr(text: &str) -> Result<Vec<u8>, String> {
    let code = QrCode::encode_text(text, QrCodeEcc::Medium).map_err(|e| e.to_string())?;
    let side = code.size();
    let dots = (0..side).flat_map(|y| (0..side).map(move |x| (x, y)));
    Ok(std::iter::once(side as u8).chain(dots.map(|(x, y)| code.get_module(x, y).into())).collect())
}

/// Va junto al ejecutable. En desarrollo, donde lo deja `instalador.mjs preparar`.
fn beside(name: &str) -> Result<PathBuf, String> {
    let near = std::env::current_exe().ok().and_then(|exe| Some(exe.parent()?.join(name)));
    #[cfg(debug_assertions)]
    let near = std::env::var_os(name.to_uppercase()).map(PathBuf::from).or(near.filter(|p| p.is_file()))
        .or(Some(Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("binaries/{name}-{}-apple-darwin", std::env::consts::ARCH))));
    near.filter(|p| p.is_file()).ok_or(format!("Falta «{name}» en la app."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn elige_un_movil_de_verdad_y_ya_autorizado() {
        let list = "List of devices attached\nemulator-5554\tdevice\nR58M\tunauthorized\nadb-R3CT-x1._adb-tls-connect._tcp\tdevice\n";
        assert_eq!(usable(list), Some("adb-R3CT-x1._adb-tls-connect._tcp"));
        assert_eq!(usable("List of devices attached\n\n"), None);
    }

    #[test]
    fn solo_se_enlaza_con_quien_ha_leido_nuestro_qr() {
        let all = "List of discovered mdns services\nasoma-otro\t_adb-tls-pairing._tcp\t192.168.1.5:3000\nasoma-mio\t_adb-tls-connect._tcp\t192.168.1.6:1\nasoma-mio\t_adb-tls-pairing._tcp\t192.168.1.6:4000\n";
        assert_eq!(pairing(all, "asoma-mio"), Some("192.168.1.6:4000"));
        assert_eq!(pairing(all, "asoma-x"), None);
    }

    #[test]
    fn el_qr_lleva_su_lado_y_sus_cuadros() {
        let code = qr("WIFI:T:ADB;S:asoma-abc234;P:abcdefgh23;;").unwrap();
        let side = usize::from(code[0]);
        assert_eq!(code.len(), 1 + side * side);
        assert_eq!(&code[1..8], &[1; 7], "la esquina de arriba");
    }

    #[tokio::test]
    async fn entiende_lo_que_manda_el_android() {
        use tokio::io::AsyncWriteExt;
        let door = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let here = door.local_addr().unwrap();
        let mut to = TcpStream::connect(here).await.unwrap();
        let (from, _) = door.accept().await.unwrap();
        let pack = |top: u64, data: &[u8]| [&top.to_be_bytes()[..], &(data.len() as u32).to_be_bytes(), data].concat();
        // El tamaño: dos números de 32 bits, sin nada detrás.
        to.write_all(&[&0x8000_0000u32.to_be_bytes()[..], &1080u32.to_be_bytes(), &2400u32.to_be_bytes()].concat()).await.unwrap();
        for one in [pack(SETUP, b"sps"), pack(KEY | 7, b"entera"), pack(9, b"resto")] {
            to.write_all(&one).await.unwrap();
        }
        drop(to);
        let pot = Pot::default();
        watch_video(&pot, from).await.unwrap();
        let all = lock(&pot.all);
        assert_eq!(all.len(), 2);
        assert_eq!((all[0][0], all[0][1], &all[0][16..], all[0][8]), (b'V', 1, &b"spsentera"[..], 7));
        assert_eq!((all[1][1], &all[1][16..]), (0, &b"resto"[..]));
    }
}

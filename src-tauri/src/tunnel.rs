//! El link público: un túnel de Cloudflare que lleva una dirección de internet hasta el servidor de este equipo.
//! Puede ser una al azar en `trycloudflare.com`, gratis y sin cuenta, o la fija de quien llama (`own.rs`).
//! Por ella van la página y los mensajes, no el vídeo.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use reqwest::{Client, StatusCode};
use serde::Serialize;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Child;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tokio::time::{Instant, sleep, sleep_until, timeout};

use crate::own::Key;
use crate::{cloudflared, dns};

/// El túnel del link fijo se ha borrado en la cuenta de Cloudflare. Aquí no tiene arreglo.
const REJECTED: &str = "Cloudflare ya no lo reconoce";
/// Lo mismo con uno al azar, que Cloudflare da sin garantías. Se pide otro.
const FORGOTTEN: &str = "Cloudflare ha retirado ese link";
/// Quien pide muchos links al azar se queda un rato sin ellos. Medido: cerca de una hora.
const TOO_MANY: &str = "Cloudflare no da más links seguidos. Puede tardar hasta una hora";
const OFFLINE: &str = "No hay conexión con Cloudflare";

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum Link {
    #[default]
    Off,
    Opening,
    Ready {
        url: String,
    },
    Failed {
        why: String,
    },
}

impl Link {
    pub fn ready(&self) -> bool {
        matches!(self, Link::Ready { .. })
    }
}

/// Qué dirección se abre.
pub enum Way {
    /// Una cualquiera. Si el túnel se cae, la siguiente será otra.
    Random,
    /// La de siempre.
    Own { host: String, key: Key },
}

pub type Report = Arc<dyn Fn(Link) + Send + Sync>;

pub struct Tunnel {
    stop: oneshot::Sender<()>,
    task: JoinHandle<()>,
}

impl Tunnel {
    /// Abre el túnel y lo mantiene: si se cae, vuelve a abrirlo.
    pub fn open(way: Way, port: u16, proof: String, report: Report) -> Self {
        let (stop, mut stopped) = oneshot::channel();
        let task = tokio::spawn(async move {
            let mut pause = Duration::from_secs(1);
            report(Link::Opening);
            loop {
                let since = Instant::now();
                let why = tokio::select! {
                    _ = &mut stopped => return,
                    why = run(&way, port, &proof, &report) => why,
                };
                log::warn!("túnel caído: {why}");
                match why.as_str() {
                    REJECTED => pause = Duration::from_secs(300),
                    TOO_MANY => pause = Duration::from_secs(120),
                    _ if since.elapsed() > Duration::from_secs(120) => pause = Duration::from_secs(1),
                    _ => {}
                }
                report(Link::Failed { why });
                tokio::select! {
                    _ = &mut stopped => return,
                    _ = sleep(pause) => pause = (pause * 2).min(Duration::from_secs(30)),
                }
                // La fija sigue caída hasta que se compruebe que llega. De la otra se espera una dirección nueva.
                if let Way::Random = way {
                    report(Link::Opening);
                }
            }
        });
        Tunnel { stop, task }
    }

    pub async fn close(self) {
        // Un respiro para que lo último que se ha dicho, como «ha terminado», llegue a los invitados.
        sleep(Duration::from_millis(150)).await;
        let _ = self.stop.send(());
        let _ = timeout(Duration::from_secs(3), self.task).await;
    }
}

/// Una vida del túnel. Devuelve por qué se acabó.
async fn run(way: &Way, port: u16, proof: &str, report: &Report) -> String {
    let mut child = match launch(way, port) {
        Ok(child) => child,
        Err(why) => return why,
    };
    let Some(output) = child.stderr.take() else { return "cloudflared no responde".into() };
    let mut lines = BufReader::new(output).lines();
    let (mut last, mut known, mut refused) = (String::new(), None, 0);
    let mut url: Option<String> = None;
    let mut watching: Option<Watch> = None;
    // Si Cloudflare rechaza el fijo, `cloudflared` prueba antes por otros medios y tarda en decirlo.
    let deadline = Instant::now() + Duration::from_secs(if matches!(way, Way::Random) { 45 } else { 80 });
    loop {
        let line = tokio::select! {
            line = lines.next_line() => line,
            _ = sleep_until(deadline), if watching.is_none() => return known.unwrap_or("Cloudflare no contesta").into(),
        };
        let Ok(Some(line)) = line else { break };
        log::debug!("cloudflared: {line}");
        if url.is_none() {
            url = public_url(&line);
        }
        let open = line.contains("Registered tunnel connection");
        let says = verdict(way, &line);
        known = if open { None } else { says.or(known) };
        refused = if open { 0 } else { refused + u8::from(says == Some(FORGOTTEN)) };
        last = line;
        // `cloudflared` insiste sin fin, pero uno retirado no vuelve. Una negativa suelta sí puede ser pasajera.
        if watching.is_some() && refused == 3 {
            break;
        }
        if watching.is_some() || !open {
            continue;
        }
        let (proof, report) = (proof.to_string(), report.clone());
        watching = match way {
            Way::Own { host, .. } => Some(Watch(tokio::spawn(watch_own(host.clone(), proof, report)))),
            Way::Random => url.clone().map(|url| Watch(tokio::spawn(announce(url, proof, report)))),
        };
    }
    log::warn!("cloudflared ha acabado: {last}");
    known.unwrap_or(OFFLINE).into()
}

struct Watch(JoinHandle<()>);

impl Drop for Watch {
    fn drop(&mut self) {
        self.0.abort();
    }
}

fn launch(way: &Way, port: u16) -> Result<Child, String> {
    let here = format!("http://127.0.0.1:{port}");
    let mut cmd = cloudflared::lasting()?;
    cmd.args(["tunnel", "--no-autoupdate", "--grace-period", "1s", "--metrics", "127.0.0.1:0"]);
    match way {
        Way::Random => cmd.args(["--url", &here]),
        // La llave va por el entorno: los argumentos los puede leer cualquier programa del equipo.
        Way::Own { key, .. } => cmd.args(["run", "--url", &here, &key.id]).env("TUNNEL_CRED_CONTENTS", &key.text),
    };
    cloudflared::start(cmd)
}

fn public_url(line: &str) -> Option<String> {
    let start = line.find("https://")?;
    let url: &str = line[start..].split(|c: char| c.is_whitespace() || c == '|').next()?;
    // «api.trycloudflare.com» sale en los errores y no es una dirección nuestra.
    (url.ends_with(".trycloudflare.com") && !url.starts_with("https://api.")).then(|| url.to_string())
}

/// Lo que cuenta `cloudflared`, si es algo que no se arregla insistiendo.
fn verdict(way: &Way, line: &str) -> Option<&'static str> {
    let says = |any: &[&str]| any.iter().any(|text| line.contains(text));
    if says(&["Unauthorized", "Failed to get tunnel", "Tunnel not found", "Invalid tunnel secret"]) {
        Some(if matches!(way, Way::Random) { FORGOTTEN } else { REJECTED })
    } else if says(&["error code: 1015", "429 Too Many Requests", "failed with status 429"]) {
        Some(TOO_MANY)
    } else {
        None
    }
}

/// Da la dirección al azar en cuanto llega hasta aquí. Si no se logra comprobar, la da igual: suele ser cosa de esta red.
async fn announce(url: String, proof: String, report: Report) {
    if let Err(why) = Path::find(&url, &proof).await {
        log::warn!("{url} se entrega sin comprobar: {why}");
    }
    report(Link::Ready { url });
}

/// Vigila la dirección fija mientras el túnel siga abierto, que pueden ser días. Solo se da por buena si llega de verdad:
/// si no, hay que saberlo para abrir una al azar.
async fn watch_own(host: String, proof: String, report: Report) {
    let url = format!("https://{host}");
    loop {
        match Path::find(&url, &proof).await {
            Ok(path) if path.takes_messages().await => {
                report(Link::Ready { url: url.clone() });
                path.holds().await;
                report(Link::Failed { why: "Ha dejado de responder".into() });
            }
            Ok(_) => report(Link::Failed { why: "Tu dominio tiene los WebSockets apagados en Cloudflare".into() }),
            Err(why) => report(Link::Failed { why: why.into() }),
        }
        sleep(Duration::from_secs(5)).await;
    }
}

/// El camino que hace un invitado: de internet a este equipo.
struct Path {
    url: String,
    proof: String,
    client: Client,
}

impl Path {
    /// Espera a que la dirección exista y llegue hasta aquí. El orden importa: si se abre antes de que exista,
    /// Cloudflare y los DNS recuerdan el «no existe» medio minuto o más, y a los invitados les saldría un error.
    async fn find(url: &str, proof: &str) -> Result<Self, &'static str> {
        let host = url.trim_start_matches("https://");
        let limit = Instant::now() + Duration::from_secs(25);
        let ip = tokio::select! {
            ip = published(host) => ip,
            _ = sleep_until(limit) => return Err("Esa dirección no existe en Cloudflare"),
        };
        // Directo a donde se acaba de publicar; o como cualquiera, por si esta red solo deja así.
        let clients = [visitor(Client::builder().resolve(host, SocketAddr::new(ip, 443))), visitor(Client::builder())];
        let mut why = "No llega hasta este ordenador";
        while Instant::now() < limit {
            for client in &clients {
                match reach(client, url, proof).await {
                    Reach::Here => return Ok(Path { url: url.into(), proof: proof.into(), client: client.clone() }),
                    Reach::Elsewhere => why = "Esa dirección la usa ahora otro ordenador",
                    Reach::Nowhere => {}
                }
            }
            sleep(Duration::from_millis(1500)).await;
        }
        Err(why)
    }

    /// La página puede llegar y los mensajes no: en Cloudflare se apagan aparte.
    async fn takes_messages(&self) -> bool {
        let ask = self.client.get(format!("{}/ws", self.url)).header("connection", "Upgrade").header("upgrade", "websocket");
        let ask = ask.header("sec-websocket-version", "13").header("sec-websocket-key", "dmlkZW9sbGFtYWRhcy4uLg==");
        ask.send().await.is_ok_and(|res| res.status() == StatusCode::SWITCHING_PROTOCOLS || challenged(&res))
    }

    /// Termina cuando deja de llegar. Un fallo suelto no cuenta.
    async fn holds(&self) {
        let mut misses = 0;
        while misses < 2 {
            sleep(Duration::from_secs(if misses == 0 { 15 } else { 3 })).await;
            misses = if reach(&self.client, &self.url, &self.proof).await == Reach::Here { 0 } else { misses + 1 };
        }
    }
}

/// Quien visita la dirección para comprobarla. Dice quién es: en un dominio propio, Cloudflare para de serie a quien no.
fn visitor(client: reqwest::ClientBuilder) -> Client {
    let name = concat!("Mozilla/5.0 (compatible; Asoma/", env!("CARGO_PKG_VERSION"), ")");
    client.user_agent(name).timeout(Duration::from_secs(5)).build().unwrap_or_default()
}

/// A dónde lleva la dirección.
#[derive(Debug, PartialEq)]
enum Reach {
    Here,
    Elsewhere,
    Nowhere,
}

async fn reach(client: &Client, url: &str, proof: &str) -> Reach {
    let Ok(res) = client.get(format!("{url}/salud")).send().await else { return Reach::Nowhere };
    if challenged(&res) {
        return Reach::Here;
    }
    match res.text().await {
        Ok(text) if text == proof => Reach::Here,
        Ok(text) if text.len() == proof.len() => Reach::Elsewhere,
        _ => Reach::Nowhere,
    }
}

/// Las protecciones del dominio quieren ver antes si es un navegador. Este programa no lo es, pero los invitados sí:
/// ellos pasan, así que el link sirve.
fn challenged(res: &reqwest::Response) -> bool {
    res.headers().get("cf-mitigated").is_some_and(|v| v == "challenge")
}

/// La dirección de `host` en cuanto se publique.
pub async fn published(host: &str) -> IpAddr {
    let client = Client::builder().timeout(Duration::from_secs(4)).build().unwrap_or_default();
    if let Some(server) = authority(&client, host).await {
        // Hay redes que no dejan preguntar a cualquier DNS: si no contesta, por el otro camino.
        while let Ok(found) = dns::ask(server, host).await {
            if let Some(ip) = found {
                return ip.into();
            }
            sleep(Duration::from_millis(300)).await;
        }
    }
    loop {
        sleep(Duration::from_secs(3)).await;
        if let Some(ip) = lookup(&client, host, "A").await.and_then(|ip| ip.parse().ok()) {
            return ip;
        }
    }
}

/// El servidor de DNS que manda sobre el dominio de `host`.
async fn authority(client: &Client, host: &str) -> Option<SocketAddr> {
    let (_, domain) = host.split_once('.')?;
    let name = lookup(client, domain, "NS").await?;
    tokio::net::lookup_host((name.trim_end_matches('.'), 53)).await.ok()?.find(SocketAddr::is_ipv4)
}

async fn lookup(client: &Client, name: &str, kind: &str) -> Option<String> {
    let ask = format!("https://cloudflare-dns.com/dns-query?name={name}&type={kind}");
    let res = client.get(ask).header("accept", "application/dns-json").send().await.ok()?;
    let body: serde_json::Value = res.json().await.ok()?;
    Some(body["Answer"].as_array()?.last()?["data"].as_str()?.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encuentra_la_direccion_y_no_la_de_la_api() {
        let ok = "2026-12-26T10:00:00Z INF |  https://dos-tres-cuatro.trycloudflare.com                    |";
        assert_eq!(public_url(ok).as_deref(), Some("https://dos-tres-cuatro.trycloudflare.com"));
        assert_eq!(public_url("ERR Post \"https://api.trycloudflare.com/tunnel\": EOF"), None);
        assert_eq!(public_url("INF https://developers.cloudflare.com/x"), None);
    }

    /// Como un dominio de Cloudflare recién puesto: no deja pasar a quien no dice qué es.
    #[tokio::test]
    async fn sabe_a_donde_lleva_la_direccion() {
        use axum::http::HeaderMap;
        use axum::{Router, routing::get};
        let known = |h: &HeaderMap| h.get("user-agent").is_some_and(|v| v.as_bytes().starts_with(b"Mozilla/5.0"));
        let app = Router::new()
            .route("/mia/salud", get(move |h: HeaderMap| async move { if known(&h) { "abcd" } else { "error code: 1010" } }))
            .route("/otra/salud", get(|| async { "wxyz" }))
            .route("/protegida/salud", get(|| async { (axum::http::StatusCode::FORBIDDEN, [("cf-mitigated", "challenge")], "Just a moment…") }))
            .fallback(|| async { "<h1>Una web cualquiera</h1>" });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let site = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await });
        let client = visitor(Client::builder());
        for (path, is) in [("/mia", Reach::Here), ("/otra", Reach::Elsewhere), ("/protegida", Reach::Here), ("/nada", Reach::Nowhere)] {
            assert_eq!(reach(&client, &format!("{site}{path}"), "abcd").await, is, "{path}");
        }
    }

    #[test]
    fn distingue_un_corte_de_lo_que_no_se_arregla_insistiendo() {
        let own = Way::Own { host: "llamadas.midominio.com".into(), key: Key { id: "uno".into(), text: String::new() } };
        assert_eq!(verdict(&own, "Initiating shutdown error=\"Failed to get tunnel\""), Some(REJECTED));
        let refused = "Register tunnel error from server side error=\"Unauthorized: Tunnel not found\"";
        assert_eq!(verdict(&own, refused), Some(REJECTED));
        assert_eq!(verdict(&Way::Random, refused), Some(FORGOTTEN), "de este se pide otro al momento");
        assert_eq!(verdict(&own, "Unable to establish connection with Cloudflare edge error=\"dial tcp: no such host\""), None);
        // Como lo dice la versión 2026.2 y como lo dice la 2026.12.
        assert_eq!(verdict(&Way::Random, "ERR Error unmarshaling QuickTunnel response: error code: 1015"), Some(TOO_MANY));
        assert_eq!(verdict(&Way::Random, "quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed"), Some(TOO_MANY));
    }
}

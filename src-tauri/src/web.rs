//! El servidor que corre en el ordenador de quien llama: entrega la página a los invitados
//! y lleva los mensajes de la llamada. El vídeo y el audio no pasan por aquí.
//! Escucha solo en este equipo; hacia fuera sale por el túnel (`tunnel.rs`).

use std::net::TcpListener;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::Router;
use axum::extract::ws::{Message, WebSocket};
use axum::extract::{Path, Request, State, WebSocketUpgrade};
use axum::http::{HeaderMap, HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::get;
use rust_embed::RustEmbed;
use tokio::sync::{Semaphore, mpsc};
use tower_http::compression::CompressionLayer;

use crate::call::{Calls, FromClient, secret};
use crate::team::{self, Pipe, Team};
use crate::update;

/// Puerto de siempre. Si está ocupado, otro.
const PORT: u16 = 47600;
const MESSAGE_MAX: usize = 128 * 1024;
const BEAT: Duration = Duration::from_secs(20);

#[derive(RustEmbed)]
#[folder = "../dist"]
struct Site;

pub struct Web {
    pub port: u16,
    /// Texto que solo sabe este servidor: confirma que el link público llega hasta aquí.
    pub proof: String,
    listener: TcpListener,
}

#[derive(Clone)]
struct App {
    calls: Arc<Calls>,
    /// Sin app, como en las pruebas de la web, no hay compañeros.
    team: Option<Arc<Team>>,
    /// Cuántas apps de compañeros caben a la vez.
    friends: Arc<Semaphore>,
    proof: Arc<str>,
}

impl Web {
    pub fn bind() -> std::io::Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", PORT)).or_else(|_| TcpListener::bind(("127.0.0.1", 0)))?;
        listener.set_nonblocking(true)?;
        Ok(Web { port: listener.local_addr()?.port(), proof: secret(), listener })
    }

    pub async fn serve(self, calls: Arc<Calls>, team: Option<Arc<Team>>) -> std::io::Result<()> {
        let sweeping = calls.clone();
        tokio::spawn(async move {
            let mut every = tokio::time::interval(Duration::from_secs(2));
            loop {
                every.tick().await;
                sweeping.sweep();
            }
        });
        let app = Router::new()
            .route("/ws", get(socket))
            .route(team::DOOR, get(friend))
            .route(&format!("{}/{{target}}", update::DOOR), get(version))
            .route(&format!("{}/{{target}}/archivo", update::DOOR), get(version_file))
            .route("/salud", get(|State(app): State<App>| async move { ([(header::CACHE_CONTROL, "no-store")], app.proof.to_string()) }))
            .fallback(get(site))
            .layer(CompressionLayer::new())
            .with_state(App { calls, team, friends: Arc::new(Semaphore::new(24)), proof: self.proof.into() });
        axum::serve(tokio::net::TcpListener::from_std(self.listener)?, app).await
    }
}

async fn socket(State(app): State<App>, headers: HeaderMap, up: WebSocketUpgrade) -> Response {
    if !welcome_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or_default().to_owned();
    up.max_message_size(MESSAGE_MAX).on_upgrade(move |ws| talk(ws, app.calls, host))
}

/// Si hay una versión nueva para ese equipo. Con la misma o más nueva, quien pregunta la descarta.
async fn version(State(app): State<App>, Path(target): Path<String>, headers: HeaderMap) -> Response {
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or_default();
    match app.team.and_then(|team| update::answer(&team.versions(), &target, &team::site(host))) {
        Some(said) => ([(header::CACHE_CONTROL, "no-store")], axum::Json(said)).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}

async fn version_file(State(app): State<App>, Path(target): Path<String>, ask: Request) -> Response {
    let Some(file) = app.team.and_then(|team| update::file(&team.versions(), &target)) else { return StatusCode::NOT_FOUND.into_response() };
    let Ok(mut said) = tower_http::services::ServeFile::new(file).try_call(ask).await else { return StatusCode::NOT_FOUND.into_response() };
    // Comprimirlo otra vez no lo haría más pequeño, y Cloudflare no debe quedarse con la de antes.
    said.headers_mut().insert(header::CONTENT_ENCODING, HeaderValue::from_static("identity"));
    said.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    said.into_response()
}

/// La app de un compañero. Los navegadores dicen siempre de qué página vienen, y aquí no pinta nada ninguna.
async fn friend(State(app): State<App>, headers: HeaderMap, up: WebSocketUpgrade) -> Response {
    let (Some(team), false) = (app.team, headers.contains_key(header::ORIGIN)) else { return StatusCode::FORBIDDEN.into_response() };
    let Ok(place) = app.friends.try_acquire_owned() else { return StatusCode::SERVICE_UNAVAILABLE.into_response() };
    up.max_message_size(team::MESSAGE_MAX).on_upgrade(async move |mut ws| {
        let _place = place;
        team.receive(&mut ws).await;
    })
}

impl Pipe for WebSocket {
    async fn say(&mut self, text: String) -> bool {
        matches!(tokio::time::timeout(team::SEND, self.send(Message::Text(text.into()))).await, Ok(Ok(())))
    }
    async fn ping(&mut self) -> bool {
        matches!(tokio::time::timeout(team::SEND, self.send(Message::Ping(Vec::new().into()))).await, Ok(Ok(())))
    }
    async fn hear(&mut self) -> Option<Option<String>> {
        match self.recv().await?.ok()? {
            Message::Text(text) => Some(Some(text.to_string())),
            Message::Close(_) => None,
            _ => Some(None),
        }
    }
}

/// Solo esta misma página o la app de escritorio, no otra web abierta en el mismo navegador.
fn welcome_origin(headers: &HeaderMap) -> bool {
    let text = |name| headers.get(name).and_then(|v: &HeaderValue| v.to_str().ok());
    let Some(origin) = text(header::ORIGIN) else { return true };
    if matches!(origin, "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost") {
        return true;
    }
    let Some((_, site)) = origin.split_once("://") else { return false };
    text(header::HOST) == Some(site) || (cfg!(debug_assertions) && site.starts_with("localhost:"))
}

async fn talk(mut ws: WebSocket, calls: Arc<Calls>, host: String) {
    let (tx, mut rx) = mpsc::channel::<String>(256);
    let Some(id) = calls.connect(tx, &host) else { return };
    let mut beat = tokio::time::interval(BEAT);
    let came = Instant::now();
    let mut heard = came;
    let mut allowance = Allowance::new();
    loop {
        tokio::select! {
            out = rx.recv() => {
                let Some(text) = out else { break };
                let sent = tokio::time::timeout(Duration::from_secs(10), ws.send(Message::Text(text.into()))).await;
                if !matches!(sent, Ok(Ok(()))) { break }
            }
            got = ws.recv() => {
                let Some(Ok(msg)) = got else { break };
                heard = Instant::now();
                match msg {
                    Message::Text(text) => {
                        if !allowance.take() { break }
                        if let Ok(msg) = serde_json::from_str::<FromClient>(&text) {
                            calls.handle(id, msg);
                        }
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
            // Cloudflare corta los WebSocket callados; además así se nota quién se ha ido sin avisar.
            _ = beat.tick() => {
                let stranger = came.elapsed() >= BEAT / 2 && !calls.knows(id);
                if stranger || heard.elapsed() > Duration::from_secs(50) || ws.send(Message::Ping(Vec::new().into())).await.is_err() { break }
            }
        }
    }
    calls.disconnect(id);
}

/// Mensajes que puede mandar una conexión: 200 de golpe y luego 40 por segundo.
struct Allowance {
    left: f64,
    at: Instant,
}

impl Allowance {
    fn new() -> Self {
        Allowance { left: 200.0, at: Instant::now() }
    }

    fn take(&mut self) -> bool {
        self.left = (self.left + self.at.elapsed().as_secs_f64() * 40.0).min(200.0);
        self.at = Instant::now();
        self.left -= 1.0;
        self.left >= 0.0
    }
}

async fn site(State(app): State<App>, headers: HeaderMap, uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok()).filter(|h| plain_host(h)).unwrap_or("localhost");
    if unencrypted(&headers) {
        return Redirect::permanent(&format!("https://{host}{uri}")).into_response();
    }
    let mut res = match Site::get(path).filter(|_| path != "index.html") {
        Some(file) => {
            let cache = if path.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "public, max-age=3600" };
            ([(header::CONTENT_TYPE, mime(path)), (header::CACHE_CONTROL, cache)], file.data.into_owned()).into_response()
        }
        None if path.starts_with("assets/") => StatusCode::NOT_FOUND.into_response(),
        None => {
            let Some(index) = Site::get("index.html") else {
                return (StatusCode::SERVICE_UNAVAILABLE, "Falta compilar la interfaz: pnpm build:ui").into_response();
            };
            let inviter = path.strip_prefix("r/").and_then(|room| app.calls.host_of(room));
            let html = invitation(&String::from_utf8_lossy(&index.data), host, inviter.as_deref());
            ([(header::CONTENT_TYPE, "text/html; charset=utf-8"), (header::CACHE_CONTROL, "no-store")], html).into_response()
        }
    };
    let policy = format!(
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' wss://{host} ws://{host} https://speed.cloudflare.com; img-src 'self' data: blob:; \
         media-src 'self' blob: mediastream:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'; \
         frame-ancestors 'self'"
    );
    let h = res.headers_mut();
    for (name, value) in [
        ("content-security-policy", policy.as_str()),
        ("permissions-policy", "camera=(self), microphone=(self), display-capture=(self), speaker-selection=(self), autoplay=(self), fullscreen=(self), screen-wake-lock=(self)"),
        ("referrer-policy", "no-referrer"),
        ("x-content-type-options", "nosniff"),
        ("x-robots-tag", "noindex, nofollow"),
    ] {
        if let Ok(value) = HeaderValue::from_str(value) {
            h.insert(name, value);
        }
    }
    res
}

/// Con dominio propio, Cloudflare puede dejar pasar visitas por `http://`. Ahí el navegador no da la cámara.
fn unencrypted(headers: &HeaderMap) -> bool {
    headers.get("x-forwarded-proto").is_some_and(|v| v == "http")
}

/// Título e imagen que enseñan WhatsApp, Telegram o iMessage al pegar el link.
fn invitation(html: &str, host: &str, inviter: Option<&str>) -> String {
    let Some(name) = inviter.map(escape) else { return html.into() };
    let title = format!("{name} te invita a una videollamada");
    let text = "Entra desde el navegador, sin instalar nada.";
    let tags = format!(
        "<title>{title}</title>\
         <meta property=\"og:type\" content=\"website\"><meta property=\"og:title\" content=\"{title}\">\
         <meta property=\"og:description\" content=\"{text}\"><meta property=\"og:image\" content=\"https://{host}/invitacion.png\">\
         <meta name=\"twitter:card\" content=\"summary_large_image\">"
    );
    match (html.find("<title>"), html.find("</title>")) {
        (Some(a), Some(b)) if a < b => format!("{}{tags}{}", &html[..a], &html[b + "</title>".len()..]),
        _ => html.into(),
    }
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

fn plain_host(host: &str) -> bool {
    !host.is_empty() && host.len() < 254 && host.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':'))
}

fn mime(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or_default() {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "txt" => "text/plain; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "wasm" => "application/wasm",
        "webmanifest" | "json" => "application/json",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn la_invitacion_lleva_el_nombre_sin_dejar_colar_html() {
        let html = "<head><title>Asoma</title></head>";
        let out = invitation(html, "x.trycloudflare.com", Some("Ana <b>\"M\""));
        assert!(out.contains("<title>Ana &lt;b&gt;&quot;M&quot; te invita"));
        assert!(out.contains("https://x.trycloudflare.com/invitacion.png"));
        assert_eq!(invitation(html, "x", None), html);
    }

    #[test]
    fn otras_webs_no_pueden_conectarse() {
        let ask = |origin: Option<&'static str>| {
            let mut h = HeaderMap::new();
            h.insert(header::HOST, HeaderValue::from_static("a.trycloudflare.com"));
            if let Some(o) = origin {
                h.insert(header::ORIGIN, HeaderValue::from_static(o));
            }
            welcome_origin(&h)
        };
        assert!(ask(Some("https://a.trycloudflare.com")));
        assert!(ask(Some("tauri://localhost")));
        assert!(ask(None));
        assert!(!ask(Some("https://otra.com")));
        assert!(!ask(Some("null")));
    }

    #[tokio::test]
    async fn sin_cifrar_se_pasa_a_https() {
        let app = App { calls: Arc::default(), team: None, friends: Arc::new(Semaphore::new(1)), proof: "".into() };
        let mut headers = HeaderMap::from_iter([(header::HOST, HeaderValue::from_static("llamadas.midominio.com"))]);
        let ask = |h: &HeaderMap| site(State(app.clone()), h.clone(), Uri::from_static("/r/abc-defg-hij?x=1"));
        headers.insert("x-forwarded-proto", HeaderValue::from_static("http"));
        let res = ask(&headers).await;
        assert_eq!(res.status(), StatusCode::PERMANENT_REDIRECT);
        assert_eq!(res.headers()[header::LOCATION], "https://llamadas.midominio.com/r/abc-defg-hij?x=1");
        headers.insert("x-forwarded-proto", HeaderValue::from_static("https"));
        assert!(!ask(&headers).await.status().is_redirection());
    }

    #[test]
    fn hay_tope_de_mensajes() {
        let mut a = Allowance::new();
        assert!((0..200).all(|_| a.take()));
        assert!(!(0..20).all(|_| a.take()));
    }
}

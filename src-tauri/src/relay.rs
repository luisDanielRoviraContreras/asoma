//! Para las redes que no dejan conectar directo (muchas de móvil y de oficina): el router abre un
//! puerto mientras dura la llamada y este equipo hace de puente. Gratis y sin terceros.
//! Si el router no quiere, no pasa nada: queda la conexión directa, que basta casi siempre.

use std::any::Any;
use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use async_trait::async_trait;
use igd_next::aio::Gateway;
use igd_next::aio::tokio::{Tokio, search_gateway};
use igd_next::{AddPortError, PortMappingProtocol::UDP, SearchOptions};
use tokio::net::UdpSocket;
use tokio::task::JoinHandle;
use turn::auth::{AuthHandler, generate_auth_key};
use turn::relay::RelayAddressGenerator;
use turn::server::Server;
use turn::server::config::{ConnConfig, ServerConfig};
use webrtc_util::Conn;

use crate::call::{Ice, secret};

const LEASE: u32 = 3600;
const REALM: &str = "videollamadas";

pub struct Relay {
    /// Para la app de quien invita y para los invitados: el mismo puente, por dentro y por fuera.
    pub host: Ice,
    pub guest: Ice,
    server: Server,
    gateway: Gateway<Tokio>,
    port: u16,
    renew: JoinHandle<()>,
}

impl Relay {
    pub async fn open() -> Result<Self, String> {
        let lan = lan_ip().await.ok_or("sin red")?;
        let mut options = SearchOptions::default();
        options.bind_addr = SocketAddr::new(lan, 0);
        options.timeout = Some(Duration::from_secs(6));
        options.single_search_timeout = Some(Duration::from_secs(3));
        let gateway = search_gateway(options).await.map_err(|e| format!("el router no abre puertos: {e}"))?;
        let public = gateway.get_external_ip().await.map_err(|e| e.to_string())?;
        if !is_public(public) {
            return Err("el operador comparte la IP entre varios clientes".into());
        }
        let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).await.map_err(|e| e.to_string())?;
        let port = socket.local_addr().map_err(|e| e.to_string())?.port();
        let inside = SocketAddr::new(lan, port);
        map(&gateway, inside).await?;

        let (user, pass) = (secret(), secret());
        let server = match serve(socket, public, &user, &pass).await {
            Ok(server) => server,
            Err(e) => {
                let _ = gateway.remove_port(UDP, port).await;
                return Err(e);
            }
        };
        let renewing = gateway.clone();
        let renew = tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(u64::from(LEASE) / 2)).await;
                if let Err(e) = map(&renewing, inside).await {
                    log::warn!("no se ha renovado el puerto: {e}");
                }
            }
        });
        let ice = |ip: IpAddr| Ice {
            urls: vec![format!("turn:{ip}:{port}?transport=udp")],
            username: Some(user.clone()),
            credential: Some(pass.clone()),
        };
        Ok(Relay { host: ice(lan), guest: ice(public), server, gateway, port, renew })
    }

    /// Cierra el puente y el puerto del router.
    pub async fn close(self) {
        self.renew.abort();
        let _ = self.server.close().await;
        let _ = tokio::time::timeout(Duration::from_secs(3), self.gateway.remove_port(UDP, self.port)).await;
    }
}

async fn map(gateway: &Gateway<Tokio>, inside: SocketAddr) -> Result<(), String> {
    let add = |lease| gateway.add_port(UDP, inside.port(), inside, lease, "Asoma");
    match add(LEASE).await {
        // Algunos routers no saben de plazos. Se cierra igual al terminar.
        Err(AddPortError::OnlyPermanentLeasesSupported) => add(0).await,
        other => other,
    }
    .map_err(|e| e.to_string())
}

async fn serve(socket: UdpSocket, public: IpAddr, user: &str, pass: &str) -> Result<Server, String> {
    Server::new(ServerConfig {
        conn_configs: vec![ConnConfig {
            conn: Arc::new(socket),
            relay_addr_generator: Box::new(Bridges { public, open: Default::default() }),
        }],
        realm: REALM.into(),
        auth_handler: Arc::new(OneUser { user: user.into(), key: generate_auth_key(user, REALM, pass) }),
        channel_bind_timeout: Duration::ZERO,
        alloc_close_notify: None,
    })
    .await
    .map_err(|e| e.to_string())
}

/// Un usuario al azar por llamada. Solo lo reciben quienes ya han entrado.
struct OneUser {
    user: String,
    key: Vec<u8>,
}

impl AuthHandler for OneUser {
    fn auth_handle(&self, username: &str, _realm: &str, _src: SocketAddr) -> Result<Vec<u8>, turn::Error> {
        if username == self.user { Ok(self.key.clone()) } else { Err(turn::Error::Other("usuario desconocido".into())) }
    }
}

type Ports = Arc<RwLock<HashSet<u16>>>;

struct Bridges {
    public: IpAddr,
    open: Ports,
}

#[async_trait]
impl RelayAddressGenerator for Bridges {
    fn validate(&self) -> Result<(), turn::Error> {
        Ok(())
    }

    fn supports_family(&self, use_ipv4: bool) -> bool {
        self.public.is_ipv4() == use_ipv4
    }

    async fn allocate_conn(&self, _use_ipv4: bool, port: u16) -> Result<(Arc<dyn Conn + Send + Sync>, SocketAddr), turn::Error> {
        let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, port)).await.map_err(|e| turn::Error::Other(e.to_string()))?;
        let port = socket.local_addr().map_err(|e| turn::Error::Other(e.to_string()))?.port();
        self.open.write().unwrap_or_else(|e| e.into_inner()).insert(port);
        let bridge = Bridge { socket, port, public: self.public, open: self.open.clone() };
        Ok((Arc::new(bridge), SocketAddr::new(self.public, port)))
    }
}

/// El lado del puente que habla con la otra persona. Dos puentes de este equipo se hablan por dentro,
/// porque muchos routers no dejan salir y volver a entrar por su propia dirección pública.
struct Bridge {
    socket: UdpSocket,
    port: u16,
    public: IpAddr,
    open: Ports,
}

impl Bridge {
    fn is_ours(&self, port: u16) -> bool {
        self.open.read().unwrap_or_else(|e| e.into_inner()).contains(&port)
    }

    /// A dónde va de verdad. A la red de casa, nunca: con el link nadie puede tocar tus otros aparatos.
    fn route(&self, to: SocketAddr) -> Option<SocketAddr> {
        if to.ip() == self.public {
            self.is_ours(to.port()).then(|| SocketAddr::new(Ipv4Addr::LOCALHOST.into(), to.port()))
        } else {
            is_public(to.ip()).then_some(to)
        }
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.open.write().unwrap_or_else(|e| e.into_inner()).remove(&self.port);
    }
}

type UtilResult<T> = Result<T, webrtc_util::Error>;

#[async_trait]
impl Conn for Bridge {
    async fn connect(&self, addr: SocketAddr) -> UtilResult<()> {
        Ok(self.socket.connect(addr).await?)
    }
    async fn recv(&self, buf: &mut [u8]) -> UtilResult<usize> {
        Ok(self.recv_from(buf).await?.0)
    }
    async fn recv_from(&self, buf: &mut [u8]) -> UtilResult<(usize, SocketAddr)> {
        loop {
            // Windows avisa así de que el otro lado ya no escucha; no es motivo para cerrar.
            let (n, from) = match self.socket.recv_from(buf).await {
                Err(e) if e.kind() == std::io::ErrorKind::ConnectionReset => continue,
                other => other?,
            };
            if !from.ip().is_loopback() {
                return Ok((n, from));
            }
            if self.is_ours(from.port()) {
                return Ok((n, SocketAddr::new(self.public, from.port())));
            }
        }
    }
    async fn send(&self, buf: &[u8]) -> UtilResult<usize> {
        Ok(self.socket.send(buf).await?)
    }
    async fn send_to(&self, buf: &[u8], to: SocketAddr) -> UtilResult<usize> {
        match self.route(to) {
            Some(real) => Ok(self.socket.send_to(buf, real).await?),
            None => Ok(buf.len()),
        }
    }
    fn local_addr(&self) -> UtilResult<SocketAddr> {
        Ok(self.socket.local_addr()?)
    }
    fn remote_addr(&self) -> Option<SocketAddr> {
        None
    }
    async fn close(&self) -> UtilResult<()> {
        Ok(())
    }
    fn as_any(&self) -> &(dyn Any + Send + Sync) {
        self
    }
}

/// La dirección de este equipo en la red de casa.
async fn lan_ip() -> Option<IpAddr> {
    way_out(IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1))).await
}

/// Desde qué dirección se llega a otra. No manda nada: solo mira por dónde saldría.
async fn way_out(to: IpAddr) -> Option<IpAddr> {
    let any: IpAddr = if to.is_ipv4() { Ipv4Addr::UNSPECIFIED.into() } else { Ipv6Addr::UNSPECIFIED.into() };
    let socket = UdpSocket::bind((any, 0)).await.ok()?;
    socket.connect((to, 80)).await.ok()?;
    socket.local_addr().ok().map(|a| a.ip()).filter(|ip| !ip.is_unspecified() && !ip.is_loopback())
}

/// Las direcciones de este Mac que no son por las que sale a internet: las de una VPN, las de máquinas virtuales…
#[cfg(target_os = "macos")]
pub async fn spare_ips() -> Vec<IpAddr> {
    let main = [lan_ip().await, way_out(IpAddr::V6(Ipv6Addr::new(0x2606, 0x4700, 0x4700, 0, 0, 0, 0, 0x1111))).await];
    if main == [None, None] {
        // Sin internet no hay principal: que se pruebe con todas.
        return Vec::new();
    }
    own_ips().into_iter().filter(|ip| !ip.is_loopback() && !main.contains(&Some(*ip))).collect()
}

#[cfg(target_os = "macos")]
fn own_ips() -> Vec<IpAddr> {
    let mut ips = Vec::new();
    let mut first = std::ptr::null_mut();
    // SAFETY: la lista la crea el sistema y se suelta al acabar, sin quedarse con nada de dentro. El tipo de cada dirección lo
    // dice su familia, y se copia sin suponer que esté alineada.
    unsafe {
        if libc::getifaddrs(&mut first) != 0 {
            return ips;
        }
        let mut next = first;
        while let Some(one) = next.as_ref() {
            next = one.ifa_next;
            let Some(addr) = one.ifa_addr.as_ref() else { continue };
            match i32::from(addr.sa_family) {
                libc::AF_INET => {
                    let v4 = one.ifa_addr.cast::<libc::sockaddr_in>().read_unaligned();
                    ips.push(Ipv4Addr::from(u32::from_be(v4.sin_addr.s_addr)).into());
                }
                libc::AF_INET6 => {
                    let v6 = one.ifa_addr.cast::<libc::sockaddr_in6>().read_unaligned();
                    ips.push(Ipv6Addr::from(v6.sin6_addr.s6_addr).into());
                }
                _ => {}
            }
        }
        libc::freeifaddrs(first);
    }
    ips
}

fn is_public(ip: IpAddr) -> bool {
    let IpAddr::V4(ip) = ip else { return false };
    let [a, b, c, _] = ip.octets();
    !(ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_multicast()
        || ip.is_documentation()
        || a == 0
        || a >= 240
        || (a == 100 && (64..128).contains(&b)) // CGNAT
        || (a == 198 && (b == 18 || b == 19))
        || (a == 192 && b == 0 && c == 0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use turn::client::{Client, ClientConfig};

    #[test]
    fn solo_direcciones_de_internet() {
        for ip in ["8.8.8.8", "95.120.4.1", "100.63.0.1", "172.32.0.1"] {
            assert!(is_public(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["192.168.1.1", "10.0.0.1", "100.64.0.1", "172.16.0.1", "127.0.0.1", "169.254.1.1", "0.0.0.0", "255.255.255.255", "224.0.0.251", "::1"] {
            assert!(!is_public(ip.parse().unwrap()), "{ip}");
        }
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn las_direcciones_de_mas_no_son_la_principal() {
        assert!(own_ips().contains(&Ipv4Addr::LOCALHOST.into()));
        let spare = spare_ips().await;
        assert!(spare.iter().all(|ip| !ip.is_loopback()));
        if let Some(main) = lan_ip().await {
            assert!(own_ips().contains(&main) && !spare.contains(&main), "{main} en {spare:?}");
        }
    }

    async fn client(server: SocketAddr, pass: &str) -> Client {
        let conn = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let client = Client::new(ClientConfig {
            stun_serv_addr: server.to_string(),
            turn_serv_addr: server.to_string(),
            username: "u".into(),
            password: pass.into(),
            realm: REALM.into(),
            software: String::new(),
            rto_in_ms: 0,
            conn: Arc::new(conn),
            vnet: None,
        })
        .await
        .unwrap();
        client.listen().await.unwrap();
        client
    }

    /// Dos personas que solo llegan al puente se oyen, y ninguna alcanza la red de casa.
    #[tokio::test]
    async fn dos_personas_por_el_puente() {
        let public: IpAddr = "95.120.4.1".parse().unwrap();
        let socket = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let addr = socket.local_addr().unwrap();
        let server = serve(socket, public, "u", "p").await.unwrap();

        let (a, b) = (client(addr, "p").await, client(addr, "p").await);
        let (ra, rb) = (a.allocate().await.unwrap(), b.allocate().await.unwrap());
        let (at_a, at_b) = (ra.local_addr().unwrap(), rb.local_addr().unwrap());
        assert_eq!((at_a.ip(), at_b.ip()), (public, public));

        // Cada lado tiene que escribir antes al otro para darle permiso, como hace un navegador.
        rb.send_to(b"abre", at_a).await.unwrap();
        ra.send_to(b"hola", at_b).await.unwrap();
        let mut buf = [0u8; 64];
        let (n, from) = tokio::time::timeout(Duration::from_secs(3), rb.recv_from(&mut buf)).await.unwrap().unwrap();
        assert_eq!((&buf[..n], from), (&b"hola"[..], at_a));

        let casa = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        ra.send_to(b"fuera", casa.local_addr().unwrap()).await.unwrap();
        assert!(tokio::time::timeout(Duration::from_millis(300), casa.recv_from(&mut buf)).await.is_err());

        assert!(client(addr, "mala").await.allocate().await.is_err());
        server.close().await.unwrap();
    }
}

//! Una pregunta de DNS hecha directamente al servidor que manda sobre un dominio. Los intermediarios
//! (el del sistema, el del router, los públicos) recuerdan un «no existe» durante un buen rato; él no.

use std::io;
use std::net::{Ipv4Addr, SocketAddr};
use std::time::Duration;

use tokio::net::UdpSocket;
use tokio::time::timeout;

/// La dirección de `host`, `None` si todavía no existe, o error si el servidor no contesta.
pub async fn ask(server: SocketAddr, host: &str) -> io::Result<Option<Ipv4Addr>> {
    let socket = UdpSocket::bind(("0.0.0.0", 0)).await?;
    socket.connect(server).await?;
    let id = rand::random::<u16>();
    socket.send(&question(id, host)).await?;
    let mut answer = [0; 1500];
    let size = timeout(Duration::from_secs(2), socket.recv(&mut answer)).await??;
    read(&answer[..size], id).ok_or_else(|| io::ErrorKind::InvalidData.into())
}

const A: u16 = 1;
const INTERNET: u16 = 1;

fn question(id: u16, host: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(host.len() + 18);
    for n in [id, 0, 1, 0, 0, 0] {
        out.extend(n.to_be_bytes());
    }
    for label in host.split('.') {
        out.push(label.len() as u8);
        out.extend(label.bytes());
    }
    out.push(0);
    out.extend(A.to_be_bytes());
    out.extend(INTERNET.to_be_bytes());
    out
}

/// `None` si no es una respuesta válida a la pregunta `id`.
fn read(packet: &[u8], id: u16) -> Option<Option<Ipv4Addr>> {
    let number = |at: usize| Some(u16::from_be_bytes([*packet.get(at)?, *packet.get(at + 1)?]));
    let is_answer = number(2)? & 0x8000 != 0;
    if number(0)? != id || !is_answer {
        return None;
    }
    let mut at = 12;
    for _ in 0..number(4)? {
        at = after_name(packet, at)? + 4;
    }
    for _ in 0..number(6)? {
        at = after_name(packet, at)?;
        let (kind, size) = (number(at)?, number(at + 8)? as usize);
        let data = packet.get(at + 10..at + 10 + size)?;
        if let (A, &[a, b, c, d]) = (kind, data) {
            return Some(Some(Ipv4Addr::new(a, b, c, d)));
        }
        at += 10 + size;
    }
    Some(None)
}

fn after_name(packet: &[u8], mut at: usize) -> Option<usize> {
    loop {
        match *packet.get(at)? {
            0 => return Some(at + 1),
            // Un puntero a un nombre ya escrito antes.
            n if n >= 0xc0 => return Some(at + 2),
            n => at += n as usize + 1,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(id: u16, records: &[(u16, &[u8])]) -> Vec<u8> {
        let mut packet = question(id, "uno.dos.com");
        packet[2] = 0x84;
        packet[7] = records.len() as u8;
        for (kind, data) in records {
            packet.extend([0xc0, 12]);
            packet.extend(kind.to_be_bytes());
            packet.extend([0, 1, 0, 0, 1, 44]);
            packet.extend((data.len() as u16).to_be_bytes());
            packet.extend(*data);
        }
        packet
    }

    #[test]
    fn lee_la_primera_direccion() {
        let packet = answer(7, &[(5, &[0xc0, 16]), (A, &[104, 16, 1, 2]), (A, &[104, 16, 1, 3])]);
        assert_eq!(read(&packet, 7), Some(Some(Ipv4Addr::new(104, 16, 1, 2))));
    }

    #[test]
    fn distingue_que_aun_no_existe_de_una_respuesta_rota() {
        assert_eq!(read(&answer(7, &[]), 7), Some(None));
        assert_eq!(read(&answer(7, &[]), 8), None);
        assert_eq!(read(&question(7, "uno.dos.com"), 7), None);
        let whole = answer(7, &[(A, &[1, 2, 3, 4])]);
        for cut in 0..whole.len() {
            assert_eq!(read(&whole[..cut], 7), None);
        }
    }
}

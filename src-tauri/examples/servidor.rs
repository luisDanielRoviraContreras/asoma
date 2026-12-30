//! El mismo servidor sin ventana, para desarrollar la web y para las pruebas.
//!   cargo run --example servidor            crea una llamada y dice cómo entrar
//!   cargo run --example servidor -- --link  además abre el link público
//!   cargo run --example servidor -- --fijo  sale sin llamada, y todas las que se creen usan el mismo código
//!   cargo run --example servidor -- --pregunta  nadie entra sin permiso de quien la crea
//! Por la entrada estándar: «nueva» crea otra llamada, «terminar» la acaba.

use std::sync::Arc;

use tokio::io::{AsyncBufReadExt, BufReader};
use videollamadas_lib::{
    call::Calls,
    own::Own,
    tunnel::{Tunnel, Way},
    web::Web,
};

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let calls = Arc::new(Calls::default());
    let web = Web::bind()?;
    let (port, proof) = (web.port, web.proof.clone());
    let serving = tokio::spawn(web.serve(calls.clone(), None));
    let asked = |flag: &str| std::env::args().any(|a| a == flag);
    let ask = asked("--pregunta");
    let announce = |calls: &Calls| {
        let o = calls.open("Nico", ask);
        println!("{}", serde_json::json!({ "port": port, "room": o.room, "hostKey": o.host_key }));
    };
    if asked("--fijo") {
        let own = Own { host: format!("127.0.0.1:{port}"), room: "abc-defg-hij".into(), on: true, name: "Nico".into() };
        println!("{}", serde_json::json!({ "port": port, "room": own.room }));
        calls.stand(Some(own));
    } else {
        announce(&calls);
    }
    let tunnel = asked("--link").then(|| {
        Tunnel::open(Way::Random, port, proof, Arc::new(|link| println!("{}", serde_json::to_string(&link).unwrap_or_default())))
    });
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Some(line) = lines.next_line().await? {
        match line.trim() {
            "nueva" => announce(&calls),
            "terminar" => calls.close(),
            _ => {}
        }
    }
    if let Some(tunnel) = tunnel {
        tunnel.close().await;
    }
    serving.abort();
    Ok(())
}

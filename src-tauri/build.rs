fn main() {
    // La llave pública con la que esta copia comprueba las versiones nuevas. Sin el archivo, no se actualiza sola.
    println!("cargo:rerun-if-changed=actualizar.pub");
    let key = std::fs::read_to_string("actualizar.pub").unwrap_or_default();
    println!("cargo:rustc-env=ASOMA_PUB={}", key.trim());
    tauri_build::build()
}

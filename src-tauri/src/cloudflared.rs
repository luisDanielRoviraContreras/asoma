//! `cloudflared`, el programa de Cloudflare que viaja dentro de la app: dónde está y cómo se le dan órdenes.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::process::{Child, Command};
use tokio::time::timeout;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Una orden que dura hasta que se suelta. Muere con la app, pase lo que pase.
pub fn lasting() -> Result<Command, String> {
    let mut cmd = tied_to_us(&binary()?);
    cmd.arg("--config").arg(no_config()?).stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true);
    Ok(cmd)
}

pub fn start(mut cmd: Command) -> Result<Child, String> {
    let child = cmd.spawn().map_err(|e| format!("cloudflared no arranca: {e}"))?;
    #[cfg(windows)]
    job::adopt(&child);
    Ok(child)
}

/// Una orden que hace algo y acaba. Devuelve lo que ha dicho o, si ha ido mal, su última queja.
pub async fn once(args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new(binary()?);
    cmd.arg("--config").arg(no_config()?).args(args).stdin(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = timeout(Duration::from_secs(30), cmd.output()).await.map_err(|_| "Cloudflare no contesta")?;
    let out = out.map_err(|e| format!("cloudflared no arranca: {e}"))?;
    let said = [out.stdout, out.stderr].map(|text| String::from_utf8_lossy(&text).into_owned()).concat();
    if out.status.success() {
        return Ok(said);
    }
    Err(format!("Cloudflare dice: {}", said.lines().rfind(|l| !l.trim().is_empty()).unwrap_or("nada").trim()))
}

/// Va junto al ejecutable. En desarrollo vale el que haya instalado.
fn binary() -> Result<PathBuf, String> {
    let name = if cfg!(windows) { "cloudflared.exe" } else { "cloudflared" };
    let beside = std::env::current_exe().ok().and_then(|exe| Some(exe.parent()?.join(name)));
    let installed = std::env::var_os("PATH").map(|path| std::env::split_paths(&path).map(|dir| dir.join(name)).collect::<Vec<_>>());
    beside.into_iter().chain(installed.into_iter().flatten()).find(|p| p.is_file()).ok_or("falta cloudflared".into())
}

/// Configuración propia, sin nada: con la de la persona, si la tiene, los túneles al azar no arrancan.
fn no_config() -> Result<PathBuf, String> {
    let file = std::env::temp_dir().join("videollamadas-tunel.yml");
    std::fs::write(&file, "{}\n").map_err(|e| e.to_string())?;
    Ok(file)
}

/// Si la app muere de golpe, la entrada estándar se cierra y eso mata al programa.
/// Sin esto quedaría abierto un link público hacia este equipo.
#[cfg(unix)]
pub fn tied_to_us(bin: &Path) -> Command {
    // El vigilante no puede quedarse con la salida de errores: si no, no se sabría que el programa ha acabado.
    const SCRIPT: &str = r#"
        exec 3<&0
        "$0" "$@" 3<&- </dev/null & it=$!
        (/bin/cat <&3; kill $it) >/dev/null 2>&1 & watch=$!
        exec 3<&-
        wait $it
        kill $watch"#;
    let mut cmd = Command::new("/bin/sh");
    cmd.arg("-c").arg(SCRIPT).arg(bin).stdin(Stdio::piped());
    cmd
}

#[cfg(windows)]
fn tied_to_us(bin: &Path) -> Command {
    let mut cmd = Command::new(bin);
    cmd.stdin(Stdio::null()).creation_flags(CREATE_NO_WINDOW);
    cmd
}

/// En Windows, un «job» que mata a sus procesos cuando se cierra la app, pase lo que pase.
#[cfg(windows)]
mod job {
    use std::sync::OnceLock;

    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JobObjectExtendedLimitInformation, SetInformationJobObject,
    };

    static JOB: OnceLock<usize> = OnceLock::new();

    pub fn adopt(child: &tokio::process::Child) {
        let job = *JOB.get_or_init(|| unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let size = std::mem::size_of_val(&info) as u32;
            SetInformationJobObject(job, JobObjectExtendedLimitInformation, (&raw const info).cast(), size);
            job as usize
        });
        if let Some(process) = child.raw_handle() {
            unsafe { AssignProcessToJobObject(job as HANDLE, process as HANDLE) };
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use tokio::io::AsyncReadExt;

    use super::*;

    fn run(script: &str) -> Child {
        let mut cmd = tied_to_us(Path::new("/bin/sh"));
        cmd.args(["-c", script]).stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true);
        start(cmd).unwrap()
    }

    #[tokio::test]
    async fn se_sabe_cuando_el_programa_acaba_solo() {
        let mut child = run("echo adiós >&2");
        let mut said = String::new();
        let mut output = child.stderr.take().unwrap();
        timeout(Duration::from_secs(5), output.read_to_string(&mut said)).await.expect("su salida sigue abierta").unwrap();
        assert_eq!(said, "adiós\n");
    }

    #[tokio::test]
    async fn si_se_suelta_el_programa_muere() {
        let mark = std::env::temp_dir().join(format!("videollamadas-vivo-{}", std::process::id()));
        // Si nadie lo mata, al medio segundo deja una marca.
        drop(run(&format!("/bin/sleep 0.5; echo > '{}'", mark.display())));
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert!(std::fs::remove_file(&mark).is_err(), "seguía vivo");
    }
}

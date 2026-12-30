//! El sonido del ordenador, para que vaya con la pantalla que se comparte: lo que suena en las demás apps, sin las voces de
//! la llamada. Solo en el Mac y desde macOS 14.2; en Windows ya lo da el navegador que va dentro de la app.
//!
//! Core Audio deja pinchar lo que sale de los otros programas. La página lo recoge a trozos y hace con ellos una pista
//! (`system.ts`).

use std::ffi::{CStr, c_void};
use std::mem::{self, MaybeUninit};
use std::ptr::{NonNull, null};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::Relaxed};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use libc::pid_t;
use objc2::AnyThread;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2_core_audio::{
    AudioDeviceCreateIOProcID, AudioDeviceDestroyIOProcID, AudioDeviceIOProcID, AudioDeviceStart, AudioDeviceStop, AudioHardwareCreateAggregateDevice,
    AudioHardwareDestroyAggregateDevice, AudioObjectGetPropertyData, AudioObjectGetPropertyDataSize, AudioObjectID, AudioObjectPropertyAddress,
    AudioObjectSetPropertyData, CATapDescription, kAudioAggregateDeviceIsPrivateKey, kAudioAggregateDeviceNameKey, kAudioAggregateDeviceTapAutoStartKey,
    kAudioAggregateDeviceTapListKey, kAudioAggregateDeviceUIDKey, kAudioDevicePropertyDeviceIsAlive, kAudioDevicePropertyNominalSampleRate,
    kAudioHardwarePropertyProcessObjectList, kAudioObjectPropertyElementMain, kAudioObjectPropertyScopeGlobal, kAudioObjectSystemObject,
    kAudioProcessPropertyPID, kAudioSubTapDriftCompensationKey, kAudioSubTapUIDKey, kAudioTapPropertyDescription, kAudioTapPropertyFormat,
};
use objc2_core_audio_types::{AudioBuffer, AudioBufferList, AudioStreamBasicDescription, AudioTimeStamp};
use objc2_core_foundation::CFDictionary;
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString, NSUUID, ns_string};
use tokio::sync::{Notify, oneshot};

/// Cada cuánto se mira si WebKit ha abierto otro proceso de sonido o si ha cambiado la velocidad.
const LOOK: Duration = Duration::from_millis(500);
/// Si la página no recoge nada en este rato, es que ya no está: se deja de escuchar.
const FORGOTTEN: Duration = Duration::from_secs(8);
/// El Mac deja de esperar la respuesta al permiso al minuto.
const TIRED: Duration = Duration::from_secs(55);

/// Lo que se oye en el ordenador, mientras se comparte.
pub struct Ear {
    now: Mutex<Option<Hearing>>,
    /// En las pruebas no se pide permiso ni se escucha lo que suene de verdad: un tono en cada oído.
    fake: bool,
}

struct Hearing {
    pot: Arc<Pot>,
    /// Al soltarlo, el hilo que escucha termina.
    _on: mpsc::Sender<()>,
}

impl Ear {
    pub fn new(fake: bool) -> Self {
        Self { now: Mutex::default(), fake: cfg!(debug_assertions) && fake }
    }

    /// Empieza a escuchar y dice a cuántas muestras por segundo. La primera vez el Mac pide permiso, y esto no vuelve hasta que
    /// la persona contesta. Si falla: «denied» sin permiso, «late» si no ha contestado, u otra cosa que ha pasado.
    pub async fn start(&self) -> Result<u32, String> {
        let pot = Arc::new(Pot::default());
        let (on, off) = mpsc::channel();
        let (ready, started) = oneshot::channel();
        let (own, listen) = (pot.clone(), if self.fake { hum } else { listen });
        let run = move || {
            listen(&own, &off, ready);
            own.end();
        };
        thread::Builder::new().name("sonido".into()).spawn(run).map_err(|e| e.to_string())?;
        *lock(&self.now) = Some(Hearing { pot: pot.clone(), _on: on });
        started.await.map_err(|e| e.to_string())??;
        Ok(pot.rate.load(Relaxed))
    }

    /// Lo que ha sonado desde la última vez, en trozos de 20 ms o más: la velocidad (32 bits) y las muestras (16 bits, izquierda
    /// y derecha). Nada, si ya no se escucha.
    pub async fn read(&self) -> Option<Vec<u8>> {
        let pot = lock(&self.now).as_ref()?.pot.clone();
        loop {
            if let Some(bytes) = pot.take() {
                return Some(bytes);
            }
            if pot.over.load(Relaxed) {
                return None;
            }
            pot.more.notified().await;
        }
    }

    pub fn stop(&self) {
        lock(&self.now).take();
    }
}

fn lock<T>(it: &Mutex<T>) -> MutexGuard<'_, T> {
    it.lock().unwrap_or_else(PoisonError::into_inner)
}

/* Donde cae el sonido hasta que la página lo recoge */

struct Pot {
    heard: Mutex<Vec<i16>>,
    rate: AtomicU32,
    more: Notify,
    over: AtomicBool,
    taken: Mutex<Instant>,
}

impl Default for Pot {
    fn default() -> Self {
        Self { heard: Mutex::default(), rate: AtomicU32::new(48_000), more: Notify::new(), over: AtomicBool::new(false), taken: Mutex::new(Instant::now()) }
    }
}

impl Pot {
    /// Las muestras que hay en 20 ms, contando los dos lados.
    fn piece(&self) -> usize {
        self.rate.load(Relaxed) as usize / 25
    }

    /// Desde el hilo del sonido: aquí no se puede esperar a nadie.
    fn add(&self, sound: impl Iterator<Item = [f32; 2]>) {
        let piece = self.piece();
        let mut heard = lock(&self.heard);
        // Medio segundo sin que lo recojan: lo viejo ya no sirve.
        if heard.len() > 25 * piece {
            heard.clear();
        }
        heard.extend(sound.flatten().map(|s| (s.clamp(-1.0, 1.0) * 32767.0) as i16));
        let enough = heard.len() >= piece;
        drop(heard);
        if enough {
            self.more.notify_one();
        }
    }

    fn take(&self) -> Option<Vec<u8>> {
        *lock(&self.taken) = Instant::now();
        let piece = self.piece();
        // Con sitio de sobra ya reservado: al hilo del sonido no le toca pedir memoria.
        let empty = Vec::with_capacity(30 * piece);
        let mut heard = lock(&self.heard);
        if heard.len() < piece {
            return None;
        }
        let got = mem::replace(&mut *heard, empty);
        drop(heard);
        let rate = self.rate.load(Relaxed).to_le_bytes();
        Some(rate.into_iter().chain(got.into_iter().flat_map(i16::to_le_bytes)).collect())
    }

    fn end(&self) {
        self.over.store(true, Relaxed);
        self.more.notify_one();
    }

    fn forgotten(&self) -> bool {
        lock(&self.taken).elapsed() > FORGOTTEN
    }
}

/// Izquierda y derecha, vengan como vengan: juntas en un trozo de `width` canales, cada una en el suyo, o una sola.
fn pairs<'a>(first: &'a [f32], width: usize, second: Option<&'a [f32]>) -> impl Iterator<Item = [f32; 2]> + 'a {
    first.chunks_exact(width.max(1)).enumerate().map(move |(i, frame)| {
        let left = frame[0];
        [left, frame.get(1).or_else(|| second?.get(i)).copied().unwrap_or(left)]
    })
}

/* Escuchar */

type Ready = oneshot::Sender<Result<(), String>>;

fn listen(pot: &Arc<Pot>, off: &mpsc::Receiver<()>, ready: Ready) {
    let mut tap = match Tap::open(pot) {
        Ok(tap) => tap,
        Err(why) => return drop(ready.send(Err(why))),
    };
    let _ = ready.send(Ok(()));
    while off.recv_timeout(LOOK) == Err(RecvTimeoutError::Timeout) && !pot.forgotten() && tap.tend(pot) {}
}

fn hum(pot: &Arc<Pot>, off: &mpsc::Receiver<()>, ready: Ready) {
    const RATE: u32 = 44_100;
    pot.rate.store(RATE, Relaxed);
    let _ = ready.send(Ok(()));
    let (began, mut made) = (Instant::now(), 0u32);
    while off.recv_timeout(Duration::from_millis(10)) == Err(RecvTimeoutError::Timeout) && !pot.forgotten() {
        let due = (began.elapsed().as_secs_f64() * f64::from(RATE)) as u32;
        let tone = |n: u32, hz: f64| (f64::from(n) / f64::from(RATE) * hz * std::f64::consts::TAU).sin() as f32 * 0.3;
        pot.add((made..due).map(|n| [tone(n, 440.0), tone(n, 660.0)]));
        made = due;
    }
}

/// Al soltarlo se recoge en este orden: primero se deja de leer.
struct Tap {
    _reader: Reader,
    device: Device,
    pin: Pin,
    what: Retained<CATapDescription>,
    skipped: Vec<AudioObjectID>,
}

impl Tap {
    fn open(pot: &Arc<Pot>) -> Result<Self, String> {
        let skipped = ours();
        let what = describe(&skipped);
        let pin = Pin::new(&what)?;
        let device = Device::around(&what)?;
        // Antes de macOS 15, si cada uno va a su velocidad suena mal.
        // SAFETY: son los tipos que guardan esas propiedades.
        unsafe {
            if let Ok(format) = get::<AudioStreamBasicDescription>(pin.0, kAudioTapPropertyFormat) {
                let _ = set(device.0, kAudioDevicePropertyNominalSampleRate, &format.mSampleRate);
            }
        }
        device.pace(pot);
        let asked = Instant::now();
        // Aquí sale el aviso del permiso.
        let reader = Reader::new(device.0, pot);
        if asked.elapsed() > TIRED {
            return Err("late".into());
        }
        let reader = reader?;
        // Sin permiso llega silencio y ya está. Se nota en que no deja cambiar lo pinchado.
        pin.change(&what).map_err(|_| "denied")?;
        reader.start()?;
        Ok(Self { _reader: reader, device, pin, what, skipped })
    }

    /// Las voces de la llamada las toca WebKit en un proceso suyo, que puede cambiar a mitad: ese tampoco se debe oír, o quien
    /// habla se escucharía a sí mismo. Dice si se sigue oyendo.
    fn tend(&mut self, pot: &Pot) -> bool {
        let skip = ours();
        if skip != self.skipped {
            // SAFETY: se le da lo que pide, una lista de números.
            unsafe { self.what.setProcesses(&numbers(&skip)) };
            if self.pin.change(&self.what).is_ok() {
                self.skipped = skip;
            }
        }
        self.device.pace(pot)
    }
}

/// Todo lo que suena, menos estos procesos.
fn describe(skip: &[AudioObjectID]) -> Retained<CATapDescription> {
    // SAFETY: se le da lo que pide, una lista de números, y quien llama ha mirado que este macOS la tiene.
    unsafe {
        let it = CATapDescription::initStereoGlobalTapButExcludeProcesses(CATapDescription::alloc(), &numbers(skip));
        it.setName(ns_string!("Asoma"));
        it.setPrivate(true);
        it
    }
}

fn numbers(all: &[AudioObjectID]) -> Retained<NSArray<NSNumber>> {
    NSArray::from_retained_slice(&all.iter().map(|n| NSNumber::new_u32(*n)).collect::<Vec<_>>())
}

type CreateTap = unsafe extern "C-unwind" fn(*const CATapDescription, *mut AudioObjectID) -> i32;
type DestroyTap = unsafe extern "C-unwind" fn(AudioObjectID) -> i32;

/// Antes de macOS 14.2 no están, y pidiéndolas de la forma normal la app ni se abriría.
static TAPS: LazyLock<Option<(CreateTap, DestroyTap)>> = LazyLock::new(|| {
    // SAFETY: son las firmas que da AudioHardwareTapping.h.
    let both = unsafe { (find(c"AudioHardwareCreateProcessTap")?, find(c"AudioHardwareDestroyProcessTap")?) };
    AnyClass::get(c"CATapDescription").map(|_| both)
});

/// Si este macOS deja pinchar el sonido.
pub fn able() -> bool {
    TAPS.is_some()
}

struct Pin(AudioObjectID);

impl Pin {
    fn new(what: &CATapDescription) -> Result<Self, String> {
        let (create, _) = (*TAPS).ok_or("Hace falta macOS 14.2")?;
        let mut id = 0;
        // SAFETY: los dos punteros son válidos mientras dura la llamada.
        check(unsafe { create(what, &raw mut id) })?;
        if id == 0 { Err("no hay nada que escuchar".into()) } else { Ok(Self(id)) }
    }

    fn change(&self, what: &CATapDescription) -> Result<(), String> {
        let what: *const CATapDescription = what;
        // SAFETY: lo que guarda es un puntero a la descripción.
        unsafe { set(self.0, kAudioTapPropertyDescription, &what) }
    }
}

impl Drop for Pin {
    fn drop(&mut self) {
        if let Some((_, destroy)) = *TAPS {
            // SAFETY: es el que se creó, y nadie más lo usa.
            unsafe { destroy(self.0) };
        }
    }
}

/// Un dispositivo de sonido que solo ve esta app, y que solo tiene dentro lo pinchado.
struct Device(AudioObjectID);

impl Device {
    fn around(what: &CATapDescription) -> Result<Self, String> {
        let key = |k: &CStr| NSString::from_str(&k.to_string_lossy());
        let (on, off) = (NSNumber::new_bool(true), NSNumber::new_bool(false));
        // SAFETY: solo se lee.
        let tap = unsafe { what.UUID() }.UUIDString();
        let inside = NSDictionary::from_slices(&[&*key(kAudioSubTapUIDKey), &*key(kAudioSubTapDriftCompensationKey)], &[&*tap as &AnyObject, &*on]);
        let list = NSArray::from_slice(&[&*inside]);
        let all = [
            (kAudioAggregateDeviceNameKey, ns_string!("Asoma") as &AnyObject),
            (kAudioAggregateDeviceUIDKey, &*NSUUID::new().UUIDString()),
            (kAudioAggregateDeviceIsPrivateKey, &*on),
            (kAudioAggregateDeviceTapAutoStartKey, &*off),
            (kAudioAggregateDeviceTapListKey, &*list),
        ];
        let (keys, values): (Vec<_>, Vec<_>) = all.into_iter().map(|(k, v)| (key(k), v)).unzip();
        let all = NSDictionary::from_slices(&keys.iter().map(|k| &**k).collect::<Vec<_>>(), &values);
        let all: *const NSDictionary<NSString, AnyObject> = &*all;
        let mut id = 0;
        // SAFETY: un NSDictionary vale como CFDictionary, y los punteros son válidos mientras dura la llamada.
        check(unsafe { AudioHardwareCreateAggregateDevice(&*all.cast::<CFDictionary>(), NonNull::from(&mut id)) })?;
        Ok(Self(id))
    }

    /// Apunta a qué velocidad va: cambia si se enchufan unos auriculares. Dice si sigue vivo.
    fn pace(&self, pot: &Pot) -> bool {
        // SAFETY: son los tipos que guardan esas propiedades.
        let (rate, alive) = unsafe { (get::<f64>(self.0, kAudioDevicePropertyNominalSampleRate), get::<u32>(self.0, kAudioDevicePropertyDeviceIsAlive)) };
        if let Ok(rate) = rate {
            pot.rate.store(rate as u32, Relaxed);
        }
        alive.is_ok_and(|a| a != 0)
    }
}

impl Drop for Device {
    fn drop(&mut self) {
        // SAFETY: es el que se creó, y nadie más lo usa.
        unsafe { AudioHardwareDestroyAggregateDevice(self.0) };
    }
}

struct Reader {
    device: AudioObjectID,
    id: AudioDeviceIOProcID,
    pot: *const Pot,
}

impl Reader {
    fn new(device: AudioObjectID, pot: &Arc<Pot>) -> Result<Self, String> {
        let pot = Arc::into_raw(pot.clone());
        let mut id = None;
        // SAFETY: `pot` vive hasta que se quite `heard`, y `heard` solo lo usa como lo que es.
        let done = check(unsafe { AudioDeviceCreateIOProcID(device, Some(heard), pot.cast_mut().cast(), NonNull::from(&mut id)) });
        if let Err(why) = done {
            // SAFETY: no se ha llegado a usar.
            drop(unsafe { Arc::from_raw(pot) });
            return Err(why);
        }
        Ok(Self { device, id, pot })
    }

    fn start(&self) -> Result<(), String> {
        // SAFETY: es el que se creó en ese dispositivo.
        check(unsafe { AudioDeviceStart(self.device, self.id) })
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        // SAFETY: es el que se creó en ese dispositivo. Si Core Audio no lo suelta podría volver a usar `pot`: entonces no se libera.
        unsafe {
            AudioDeviceStop(self.device, self.id);
            if AudioDeviceDestroyIOProcID(self.device, self.id) == 0 {
                drop(Arc::from_raw(self.pot));
            }
        }
    }
}

/// Lo llama Core Audio desde su hilo, cada pocos milisegundos.
unsafe extern "C-unwind" fn heard(
    _: AudioObjectID,
    _: NonNull<AudioTimeStamp>,
    input: NonNull<AudioBufferList>,
    _: NonNull<AudioTimeStamp>,
    _: NonNull<AudioBufferList>,
    _: NonNull<AudioTimeStamp>,
    pot: *mut c_void,
) -> i32 {
    // SAFETY: Core Audio da una lista de trozos válida mientras dura la llamada, con muestras de coma flotante, y `pot` es el de `Reader::new`.
    unsafe {
        let first = (&raw const (*input.as_ptr()).mBuffers).cast::<AudioBuffer>();
        let part = |i: usize| {
            let AudioBuffer { mNumberChannels: width, mDataByteSize: size, mData: at } = *first.add(i);
            let samples: &[f32] = if at.is_null() { &[] } else { std::slice::from_raw_parts(at.cast(), size as usize / 4) };
            (samples, width as usize)
        };
        let count = (*input.as_ptr()).mNumberBuffers as usize;
        if count > 0 {
            let (samples, width) = part(0);
            (*pot.cast::<Pot>()).add(pairs(samples, width, (count > 1).then(|| part(1).0)));
        }
    }
    0
}

/* Los procesos de esta app */

/// Los que hacen sonido y son de esta app, aunque los haya lanzado WebKit aparte.
fn ours() -> Vec<AudioObjectID> {
    let me = responsible(std::process::id() as pid_t);
    // SAFETY: es el tipo que guarda esa propiedad.
    let own = |p: &AudioObjectID| unsafe { get::<pid_t>(*p, kAudioProcessPropertyPID) }.is_ok_and(|pid| responsible(pid) == me);
    let mut all: Vec<_> = processes().into_iter().filter(own).collect();
    all.sort_unstable();
    all
}

fn processes() -> Vec<AudioObjectID> {
    let (mut at, mut size) = (address(kAudioHardwarePropertyProcessObjectList), 0u32);
    let each = size_of::<AudioObjectID>();
    // SAFETY: los punteros son válidos, y en la lista cabe lo que se dice que cabe.
    unsafe {
        if AudioObjectGetPropertyDataSize(SYSTEM, NonNull::from(&mut at), 0, null(), NonNull::from(&mut size)) != 0 {
            return Vec::new();
        }
        // Entre una pregunta y la otra puede aparecer alguno más.
        let mut all = vec![0; size as usize / each + 16];
        size = (all.len() * each) as u32;
        let Some(out) = NonNull::new(all.as_mut_ptr()) else { return Vec::new() };
        if AudioObjectGetPropertyData(SYSTEM, NonNull::from(&mut at), 0, null(), NonNull::from(&mut size), out.cast()) != 0 {
            return Vec::new();
        }
        all.truncate(size as usize / each);
        all
    }
}

/// La app que responde por un proceso: es lo que dice que uno lanzado por WebKit es de aquí. Lo usa el Monitor de Actividad.
fn responsible(pid: pid_t) -> pid_t {
    type Ask = unsafe extern "C" fn(pid_t) -> pid_t;
    // SAFETY: es su firma, y vale cualquier número.
    static ASK: LazyLock<Option<Ask>> = LazyLock::new(|| unsafe { find(c"responsibility_get_pid_responsible_for_pid") });
    ASK.map_or(pid, |ask| unsafe { ask(pid) })
}

/* Core Audio */

const SYSTEM: AudioObjectID = kAudioObjectSystemObject as AudioObjectID;

fn address(what: u32) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress { mSelector: what, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain }
}

/// # Safety
/// `T` tiene que ser lo que guarda esa propiedad.
unsafe fn get<T: Copy>(of: AudioObjectID, what: u32) -> Result<T, String> {
    let (mut at, mut size, mut out) = (address(what), size_of::<T>() as u32, MaybeUninit::<T>::uninit());
    // SAFETY: los punteros son válidos y en `out` cabe un `T`.
    unsafe {
        check(AudioObjectGetPropertyData(of, NonNull::from(&mut at), 0, null(), NonNull::from(&mut size), NonNull::from(&mut out).cast()))?;
        Ok(out.assume_init())
    }
}

/// # Safety
/// `T` tiene que ser lo que guarda esa propiedad.
unsafe fn set<T: Copy>(of: AudioObjectID, what: u32, to: &T) -> Result<(), String> {
    let mut at = address(what);
    // SAFETY: los punteros son válidos, y lo que se da solo se lee.
    check(unsafe { AudioObjectSetPropertyData(of, NonNull::from(&mut at), 0, null(), size_of::<T>() as u32, NonNull::from(to).cast()) })
}

/// Los fallos de Core Audio son cuatro letras o un número.
fn check(code: i32) -> Result<(), String> {
    let letters = code.to_be_bytes();
    match code {
        0 => Ok(()),
        _ if letters.iter().all(u8::is_ascii_graphic) => Err(format!("Core Audio: {}", String::from_utf8_lossy(&letters))),
        _ => Err(format!("Core Audio: {code}")),
    }
}

/// Una función del sistema que quizá no esté en este macOS.
///
/// # Safety
/// `F` tiene que ser su firma.
unsafe fn find<F: Copy>(name: &CStr) -> Option<F> {
    const { assert!(size_of::<F>() == size_of::<*mut c_void>()) };
    // SAFETY: solo la busca; que sea una `F` lo promete quien llama.
    unsafe {
        let at = libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr());
        (!at.is_null()).then(|| mem::transmute_copy(&at))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn samples(bytes: &[u8]) -> Vec<i16> {
        bytes[4..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect()
    }

    #[test]
    fn el_sonido_sale_en_estereo_venga_como_venga() {
        let all = |first: &[f32], width, second: Option<&[f32]>| pairs(first, width, second).collect::<Vec<_>>();
        assert_eq!(all(&[0.1, 0.2, 0.3, 0.4], 2, None), [[0.1, 0.2], [0.3, 0.4]]);
        assert_eq!(all(&[0.1, 0.3], 1, Some(&[0.2, 0.4])), [[0.1, 0.2], [0.3, 0.4]], "cada lado en su trozo");
        assert_eq!(all(&[0.1, 0.3], 1, None), [[0.1, 0.1], [0.3, 0.3]], "un solo canal");
        assert_eq!(all(&[0.1, 0.2, 0.9, 0.9, 0.3, 0.4, 0.9, 0.9], 4, None), [[0.1, 0.2], [0.3, 0.4]], "con más altavoces, los dos primeros");
        assert_eq!(all(&[], 0, None), [] as [[f32; 2]; 0]);
    }

    #[tokio::test]
    async fn se_recoge_a_trozos_y_en_orden() {
        let ear = Ear::new(true);
        assert!(ear.read().await.is_none(), "sin empezar no hay nada");
        let rate = ear.start().await.unwrap();
        let mut heard = Vec::new();
        while heard.len() < rate as usize / 2 {
            let bytes = ear.read().await.unwrap();
            assert_eq!(u32::from_le_bytes(bytes[..4].try_into().unwrap()), rate);
            let new = samples(&bytes);
            assert!(new.len() >= rate as usize / 25 && new.len() % 2 == 0, "20 ms o más, y los dos lados");
            heard.extend(new);
        }
        let step = |i: usize| i32::from(heard[i + 2]) - i32::from(heard[i]);
        assert!((0..heard.len() - 2).all(|i| step(i).abs() < 1000), "sin saltos entre un trozo y el siguiente");
        ear.stop();
        while ear.read().await.is_some() {}
    }

    #[test]
    fn lo_que_nadie_recoge_no_se_acumula() {
        let pot = Pot::default();
        for _ in 0..200 {
            pot.add((0..480).map(|_| [2.0, -2.0]));
        }
        let bytes = pot.take().unwrap();
        assert!(bytes.len() < 48_000 * 2 * 2 * 6 / 10, "medio segundo como mucho: {}", bytes.len());
        assert_eq!(samples(&bytes)[..2], [32767, -32767], "lo que se pasa de fuerte se queda en el tope");
        assert!(pot.take().is_none());
    }

    #[test]
    fn el_fallo_se_puede_leer() {
        assert_eq!(check(0), Ok(()));
        assert_eq!(check(i32::from_be_bytes(*b"!obj")), Err("Core Audio: !obj".into()));
        assert_eq!(check(-50), Err("Core Audio: -50".into()));
    }

    /// Pincha el sonido del Mac de verdad, pero no llega a escucharlo: por eso no sale el aviso del permiso.
    /// `cargo test --lib pinchar -- --ignored --nocapture`
    #[test]
    #[ignore = "toca el sonido del sistema"]
    fn pinchar_sin_escuchar() {
        assert!(able());
        let me = responsible(std::process::id() as pid_t);
        println!("responde por mí: {me}");
        for p in processes() {
            // SAFETY: es el tipo que guarda esa propiedad.
            let pid = unsafe { get::<pid_t>(p, kAudioProcessPropertyPID) }.unwrap_or(-1);
            println!("proceso {p}, pid {pid}, responde {}", responsible(pid));
        }
        let what = describe(&ours());
        let pin = Pin::new(&what).unwrap();
        // SAFETY: es el tipo que guarda esa propiedad.
        let format = unsafe { get::<AudioStreamBasicDescription>(pin.0, kAudioTapPropertyFormat) }.unwrap();
        println!("pinchado: {format:?}");
        assert_eq!((format.mChannelsPerFrame, format.mBitsPerChannel), (2, 32));
        let device = Device::around(&what).unwrap();
        let pot = Pot::default();
        pot.rate.store(0, Relaxed);
        assert!(device.pace(&pot));
        println!("dispositivo: {} por segundo", pot.rate.load(Relaxed));
        assert_eq!(f64::from(pot.rate.load(Relaxed)), format.mSampleRate);
    }

    /// Escucha de verdad. El Mac pide permiso para quien la lance, y suena un pitido flojo unos segundos.
    /// `cargo test --lib escuchar_de_verdad -- --ignored --nocapture`
    #[test]
    #[ignore = "pide permiso y hace ruido"]
    fn escuchar_de_verdad() {
        const HZ: f64 = 1000.0;
        let file = std::env::temp_dir().join("videollamadas-pitido.wav");
        let sound: Vec<u8> = (0..48_000 * 12).map(|n| ((f64::from(n) / 48_000.0 * HZ * std::f64::consts::TAU).sin() * 2000.0) as i16).flat_map(i16::to_le_bytes).collect();
        let mut wav = Vec::from(*b"RIFF");
        wav.extend((36 + sound.len() as u32).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend([16, 0, 0, 0, 1, 0, 1, 0]);
        wav.extend(48_000u32.to_le_bytes());
        wav.extend(96_000u32.to_le_bytes());
        wav.extend([2, 0, 16, 0]);
        wav.extend(b"data");
        wav.extend((sound.len() as u32).to_le_bytes());
        wav.extend(sound);
        std::fs::write(&file, wav).unwrap();

        let pot = Arc::new(Pot::default());
        let tap = Tap::open(&pot).expect("no se puede escuchar");
        // Cuánto hay del pitido en un segundo de lo que llega, y cuántas muestras.
        let hear = || {
            pot.take();
            let mut all = Vec::new();
            let began = Instant::now();
            while began.elapsed() < Duration::from_secs(1) {
                thread::sleep(Duration::from_millis(20));
                all.extend(pot.take().map(|b| samples(&b)).unwrap_or_default());
            }
            let rate = f64::from(pot.rate.load(Relaxed));
            let (mut sin, mut cos) = (0.0, 0.0);
            let left: Vec<_> = all.iter().step_by(2).collect();
            for (i, s) in left.iter().enumerate() {
                let turn = i as f64 / rate * HZ * std::f64::consts::TAU;
                sin += f64::from(**s) * turn.sin();
                cos += f64::from(**s) * turn.cos();
            }
            (2.0 * sin.hypot(cos) / left.len().max(1) as f64, left.len(), rate)
        };
        let quiet = hear();
        let mut player = std::process::Command::new("/usr/bin/afplay").arg(&file).spawn().unwrap();
        thread::sleep(Duration::from_secs(2));
        // Lo ha lanzado este programa: al arrancar no estaba, y se oye hasta que se revisa la lista.
        let changed = describe(&[]);
        // SAFETY: solo se copia el nombre de lo pinchado, para que sea lo mismo con otra lista.
        unsafe { changed.setUUID(&tap.what.UUID()) };
        tap.pin.change(&changed).unwrap();
        thread::sleep(Duration::from_millis(500));
        let loud = hear();
        let mut tap = tap;
        tap.skipped.clear();
        assert!(tap.tend(&pot));
        thread::sleep(Duration::from_millis(500));
        let skipped = hear();
        let _ = player.kill().and_then(|()| player.wait());
        let _ = std::fs::remove_file(file);
        println!("(fuerza del pitido, muestras, por segundo) callado {quiet:?}, sonando {loud:?}, siendo de esta app {skipped:?}");
        assert!(loud.0 > 50.0, "no se oye lo que suena");
        assert!(skipped.0 < loud.0 / 20.0, "se oye lo de la propia app");
    }
}

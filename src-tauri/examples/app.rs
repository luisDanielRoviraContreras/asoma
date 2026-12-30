//! La app de verdad, manejada desde fuera para probarla: con cámara, micro y pantalla de mentira, así que
//! no pide permisos ni enciende nada. Guarda lo suyo en la carpeta DATOS, o en una temporal: ni el link fijo ni el
//! llavero de la persona se tocan. Y se queda detrás de lo demás: si alguien está usando el ordenador, ni le tapa nada
//! ni recibe lo que teclea. La usa `node scripts/prueba.mjs`, en sus partes `mac`, `fijo` y `corte`.
//!
//! Cada línea que entra es una orden en JSON y sale `<id> <resultado>`:
//! `{id, js}` ejecuta JavaScript, `{id, photo}` guarda la ventana en un PNG (con `all`, junto con el marco de lo que se
//! comparte; con `mini`, la ventanita de las caras), `{id, tag}` pulsa la etiqueta de ese marco a esa distancia de su lado izquierdo, `{id, hidden}` esconde la ventana o la vuelve a enseñar,
//! `{id, js, in}` lo ejecuta en la ventana con esa etiqueta, `{id, twice, in}` hace doble clic en ese punto de ella, `{id, frame}`
//! dice dónde está y qué sitio libre tiene, `{id, cursor}` hace creer a las burbujas que el ratón está ahí,
//! `{id, size}` cambia el tamaño de la ventana, `{id, remote}` dice qué habría hecho quien tiene el mando a distancia, que aquí no toca nada,
//! `{id, away}` esconde la app entera, como ⌘H, `{id, close}` hace lo mismo que su botón de cerrar y `{id, quit}`, lo mismo
//! que «Salir» en el menú.

#[cfg(target_os = "macos")]
fn main() {
    use std::io::BufRead;

    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    use tauri::Manager;

    stay_back();
    let data = std::env::var_os("DATOS").map_or_else(|| std::env::temp_dir().join("videollamadas-prueba"), Into::into);
    videollamadas_lib::run_with(Some(data), |app| {
        let window = app.get_webview_window("main").expect("sin ventana");
        window
            .with_webview(|view| unsafe {
                let view = view.inner() as *mut AnyObject;
                let configuration: *mut AnyObject = msg_send![view, configuration];
                let preferences: *mut AnyObject = msg_send![configuration, preferences];
                let _: () = msg_send![preferences, _setMockCaptureDevicesEnabled: Bool::YES];
                // Detrás de otras ventanas la página se daría por escondida, y dependería de lo que haya en la pantalla.
                let _: () = msg_send![view, _setWindowOcclusionDetectionEnabled: Bool::NO];
                // Nada sale por los altavoces: quien usa este Mac puede estar en una llamada. Lo que se manda a los demás suena igual.
                let _: () = msg_send![view, _setPageMuted: 1usize];
            })
            .expect("sin página");
        put_behind(&window);
        keep_back();
        let app = app.clone();
        std::thread::spawn(move || {
            for line in std::io::stdin().lock().lines().map_while(Result::ok) {
                let Ok(order) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
                let id = order["id"].to_string();
                let label = order["in"].as_str().or(order["frame"].as_str());
                let window = &label.map_or_else(|| Some(window.clone()), |label| app.get_webview_window(label)).unwrap_or_else(|| window.clone());
                if label.is_some_and(|label| window.label() != label) {
                    println!("{id} null");
                } else if order["frame"].is_string() {
                    let here = window.clone();
                    let _ = window.run_on_main_thread(move || println!("{id} {}", hands::frame(&here)));
                } else if let Some([x, y]) = order["twice"].as_array().map(Vec::as_slice) {
                    let (here, x, y) = (window.clone(), x.as_f64().unwrap_or_default(), y.as_f64().unwrap_or_default());
                    let _ = window.run_on_main_thread(move || println!("{id} {}", hands::twice(&here, x, y)));
                } else if let Some([x, y]) = order["cursor"].as_array().map(Vec::as_slice) {
                    #[cfg(debug_assertions)]
                    {
                        *videollamadas_lib::bubbles::PRETEND.lock().unwrap() = x.as_f64().zip(y.as_f64());
                    }
                    let _ = (x, y);
                    println!("{id} true");
                } else if let Some([w, h]) = order["size"].as_array().map(Vec::as_slice) {
                    let size = tauri::LogicalSize::new(w.as_f64().unwrap_or(1120.0), h.as_f64().unwrap_or(720.0));
                    println!("{id} {}", window.set_size(size).is_ok());
                } else if order["remote"].is_boolean() {
                    // Lo que habría hecho quien tiene el mando, desde la última vez.
                    #[cfg(debug_assertions)]
                    {
                        let done = videollamadas_lib::remote::PRETEND.lock().unwrap().replace(Vec::new()).unwrap_or_default();
                        println!("{id} {}", serde_json::json!(done));
                    }
                } else if let Some(js) = order["js"].as_str() {
                    let _ = window.eval_with_callback(js, move |out| println!("{id} {out}"));
                } else if let Some(path) = order["photo"].as_str() {
                    let (path, all) = (path.to_owned(), order["all"].is_boolean());
                    let mini = order["mini"].is_boolean().then(|| window.get_webview_window("mini")).flatten();
                    let here = mini.clone().unwrap_or_else(|| window.clone());
                    if all || mini.is_some() {
                        // El marco se esconde de las capturas, también de las propias.
                        let _ = window.run_on_main_thread(photo::unveil);
                        std::thread::sleep(std::time::Duration::from_millis(300));
                    }
                    let _ = window.run_on_main_thread(move || println!("{id} {}", photo::save(&here, &path, all)));
                } else if let Some(x) = order["tag"].as_f64() {
                    let _ = window.run_on_main_thread(move || println!("{id} {}", tag::press(x)));
                } else if let Some(hidden) = order["hidden"].as_bool() {
                    let here = window.clone();
                    let _ = window.run_on_main_thread(move || {
                        if hidden {
                            let _ = here.hide();
                        } else {
                            put_behind(&here);
                        }
                        println!("{id} true");
                    });
                } else if order["away"].is_boolean() {
                    let _ = window.run_on_main_thread(move || unsafe {
                        let nobody: *mut AnyObject = std::ptr::null_mut();
                        let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
                        let _: () = msg_send![app, hide: nobody];
                        println!("{id} true");
                    });
                } else if order["quit"].is_boolean() {
                    let _ = window.run_on_main_thread(|| unsafe {
                        let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
                        let bar: *mut AnyObject = msg_send![app, mainMenu];
                        let own: *mut AnyObject = msg_send![bar, itemAtIndex: 0isize];
                        let own: *mut AnyObject = msg_send![own, submenu];
                        let items: isize = msg_send![own, numberOfItems];
                        let _: () = msg_send![own, performActionForItemAtIndex: items - 1];
                    });
                } else {
                    let _ = window.close();
                }
            }
        });
    });
}

/// A la vista, pero detrás de las ventanas de las demás apps. Antes la quita: al volver a salir, la página mira otra
/// vez si se ve. Si no, se queda con lo que creyó al arrancar.
#[cfg(target_os = "macos")]
fn put_behind(window: &tauri::WebviewWindow) {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;

    let Ok(own) = window.ns_window() else { return };
    let nobody: *mut AnyObject = std::ptr::null_mut();
    let own = own.cast::<AnyObject>();
    // SAFETY: es la ventana de la app, y se llama desde el hilo principal.
    unsafe {
        let _: () = msg_send![own, orderOut: nobody];
        let _: () = msg_send![own, orderBack: nobody];
    }
}

/// La app se pone delante al abrirse y al volver de Cloudflare. En las pruebas, no.
#[cfg(target_os = "macos")]
fn stay_back() {
    use objc2::ffi::class_replaceMethod;
    use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
    use objc2::{class, sel};

    unsafe extern "C-unwind" fn nothing(_: *mut AnyObject, _: Sel) {}
    unsafe extern "C-unwind" fn nothing_either(_: *mut AnyObject, _: Sel, _: Bool) {}
    let app: *mut AnyClass = std::ptr::from_ref::<AnyClass>(class!(NSApplication)).cast_mut();
    // SAFETY: mismas firmas que los métodos a los que sustituyen, y antes de que exista la app.
    unsafe {
        let new: Imp = std::mem::transmute(nothing as unsafe extern "C-unwind" fn(*mut AnyObject, Sel));
        let old: Imp = std::mem::transmute(nothing_either as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, Bool));
        class_replaceMethod(app, sel!(activate), new, c"v@:".as_ptr());
        class_replaceMethod(app, sel!(activateIgnoringOtherApps:), old, c"v@:B".as_ptr());
    }
}

/// La ventanita sale encima de todo, y la de la llamada, al volver a ella, también; en las pruebas, debajo de todo. Los
/// paneles del marco no cambian: su orden es parte de lo que se prueba.
#[cfg(target_os = "macos")]
fn keep_back() {
    use objc2::ffi::class_replaceMethod;
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{msg_send, sel};

    unsafe extern "C-unwind" fn below(window: *mut AnyObject, _: Sel) {
        let nobody: *mut AnyObject = std::ptr::null_mut();
        // SAFETY: es una ventana de la app, y se llama desde el hilo principal.
        unsafe {
            let _: () = msg_send![window, setLevel: 0isize];
            let _: () = msg_send![window, orderBack: nobody];
        }
    }
    unsafe extern "C-unwind" fn below_too(window: *mut AnyObject, order: Sel, _: *mut AnyObject) {
        // SAFETY: lo mismo que la otra, que no mira quién la llama.
        unsafe { below(window, order) }
    }
    let window = AnyClass::get(c"TaoWindow").expect("sin ventanas de tao");
    let window = std::ptr::from_ref::<AnyClass>(window).cast_mut();
    // SAFETY: mismas firmas que los métodos a los que sustituyen.
    unsafe {
        let mini: Imp = std::mem::transmute(below as unsafe extern "C-unwind" fn(*mut AnyObject, Sel));
        let main: Imp = std::mem::transmute(below_too as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject));
        class_replaceMethod(window, sel!(orderFrontRegardless), mini, c"v@:".as_ptr());
        class_replaceMethod(window, sel!(makeKeyAndOrderFront:), main, c"v@:@".as_ptr());
    }
}

/// Lo que se le puede hacer a una ventana concreta.
#[cfg(target_os = "macos")]
mod hands {
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    use objc2_foundation::{NSPoint, NSRect};

    /// Dónde está y el sitio libre de su pantalla, con la «y» hacia abajo como la app.
    pub fn frame(window: &tauri::WebviewWindow) -> String {
        let Ok(own) = window.ns_window() else { return "null".into() };
        unsafe {
            let own = own.cast::<AnyObject>();
            let (at, seen): (NSRect, Bool) = (msg_send![own, frame], msg_send![own, isVisible]);
            let screen: *mut AnyObject = msg_send![own, screen];
            let free: NSRect = if screen.is_null() { at } else { msg_send![screen, visibleFrame] };
            let area = |r: NSRect| serde_json::json!([r.origin.x, -(r.origin.y + r.size.height), r.size.width, r.size.height]);
            serde_json::json!({ "at": area(at), "free": area(free), "seen": seen.as_bool() }).to_string()
        }
    }

    /// Doble clic, con sucesos como los del ratón. `y`, desde arriba.
    pub fn twice(window: &tauri::WebviewWindow, x: f64, y: f64) -> bool {
        const DOWN: usize = 1;
        const UP: usize = 2;
        let Ok(own) = window.ns_window() else { return false };
        unsafe {
            let own = own.cast::<AnyObject>();
            let (at, number): (NSRect, isize) = (msg_send![own, frame], msg_send![own, windowNumber]);
            let info: *mut AnyObject = msg_send![class!(NSProcessInfo), processInfo];
            let nothing: *mut AnyObject = std::ptr::null_mut();
            for count in [1isize, 2] {
                for what in [DOWN, UP] {
                    let now: f64 = msg_send![info, systemUptime];
                    let event: *mut AnyObject = msg_send![class!(NSEvent), mouseEventWithType: what, location: NSPoint::new(x, at.size.height - y), modifierFlags: 0usize,
                        timestamp: now, windowNumber: number, context: nothing, eventNumber: 0isize, clickCount: count, pressure: 1f32];
                    let _: () = msg_send![own, sendEvent: event];
                }
            }
        }
        true
    }
}

/// Pulsa la etiqueta del marco, con un clic como los del ratón.
#[cfg(target_os = "macos")]
mod tag {
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{class, msg_send};
    use objc2_foundation::NSPoint;

    pub fn press(x: f64) -> bool {
        const DOWN: usize = 1;
        const UP: usize = 2;
        let Some(kind) = AnyClass::get(c"VideollamadasTag") else { return false };
        unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let windows: *mut AnyObject = msg_send![app, windows];
            let count: usize = msg_send![windows, count];
            for i in 0..count {
                let window: *mut AnyObject = msg_send![windows, objectAtIndex: i];
                let view: *mut AnyObject = msg_send![window, contentView];
                let (seen, tag): (Bool, Bool) = (msg_send![window, isVisible], msg_send![view, isKindOfClass: kind]);
                if !(seen.as_bool() && tag.as_bool()) {
                    continue;
                }
                let number: isize = msg_send![window, windowNumber];
                let nothing: *mut AnyObject = std::ptr::null_mut();
                for what in [DOWN, UP] {
                    let event: *mut AnyObject = msg_send![class!(NSEvent), mouseEventWithType: what, location: NSPoint::new(x, 12.0), modifierFlags: 0usize,
                        timestamp: 0f64, windowNumber: number, context: nothing, eventNumber: 0isize, clickCount: 1isize, pressure: 1f32];
                    let _: () = msg_send![window, sendEvent: event];
                }
                return true;
            }
        }
        false
    }
}

/// Un programa puede fotografiar su propia ventana sin permiso de grabación de pantalla.
#[cfg(target_os = "macos")]
mod photo {
    use std::ffi::{CString, c_void};

    use objc2::encode::{Encoding, RefEncode};
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};

    #[repr(C)]
    struct Rect(f64, f64, f64, f64);
    #[repr(C)]
    struct Image([u8; 0]);
    unsafe impl RefEncode for Image {
        const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("CGImage", &[]));
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGWindowListCreateImage(bounds: Rect, list: u32, window: u32, options: u32) -> *mut Image;
        fn CGWindowListCreateImageFromArray(bounds: Rect, windows: *const c_void, options: u32) -> *mut Image;
        fn CGImageRelease(image: *mut Image);
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFArrayCreate(allocator: *const c_void, values: *const *const c_void, count: isize, callbacks: *const c_void) -> *const c_void;
        fn CFRelease(it: *const c_void);
    }

    /// Las ventanas del programa que se ven.
    fn seen() -> Vec<*mut AnyObject> {
        unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let all: *mut AnyObject = msg_send![app, windows];
            let count: usize = msg_send![all, count];
            let all = (0..count).map(|i| -> *mut AnyObject { msg_send![all, objectAtIndex: i] });
            all.filter(|w| { let seen: Bool = msg_send![*w, isVisible]; seen.as_bool() }).collect()
        }
    }

    pub fn unveil() {
        const READ_ONLY: usize = 1;
        for window in seen() {
            let _: () = unsafe { msg_send![window, setSharingType: READ_ONLY] };
        }
    }

    /// Todas a la vez, tal como se tapan unas a otras.
    fn together(options: u32) -> *mut Image {
        unsafe {
            // De la de delante a la de detrás.
            let numbers: *mut AnyObject = msg_send![class!(NSWindow), windowNumbersWithOptions: 0usize];
            let count: usize = msg_send![numbers, count];
            let number = |i: usize| -> isize {
                let n: *mut AnyObject = msg_send![numbers, objectAtIndex: i];
                msg_send![n, integerValue]
            };
            let ids: Vec<_> = (0..count).map(|i| number(i) as *const c_void).collect();
            let list = CFArrayCreate(std::ptr::null(), ids.as_ptr(), ids.len() as isize, std::ptr::null());
            let image = CGWindowListCreateImageFromArray(Rect(f64::INFINITY, f64::INFINITY, 0.0, 0.0), list, options);
            CFRelease(list);
            image
        }
    }

    pub fn save(window: &tauri::WebviewWindow, path: &str, all: bool) -> bool {
        const ONLY_THIS: u32 = 1 << 3;
        const NO_SHADOW: u32 = 1;
        const PNG: usize = 4;
        let (Ok(window), Ok(path)) = (window.ns_window(), CString::new(path)) else { return false };
        unsafe {
            let number: isize = msg_send![window as *mut AnyObject, windowNumber];
            let image = if all {
                together(NO_SHADOW)
            } else {
                CGWindowListCreateImage(Rect(f64::INFINITY, f64::INFINITY, 0.0, 0.0), ONLY_THIS, number as u32, NO_SHADOW)
            };
            if image.is_null() {
                return false;
            }
            let bitmap: *mut AnyObject = msg_send![class!(NSBitmapImageRep), alloc];
            let bitmap: *mut AnyObject = msg_send![bitmap, initWithCGImage: image];
            CGImageRelease(image);
            let nothing: *mut AnyObject = msg_send![class!(NSDictionary), dictionary];
            let data: *mut AnyObject = msg_send![bitmap, representationUsingType: PNG, properties: nothing];
            let path: *mut AnyObject = msg_send![class!(NSString), stringWithUTF8String: path.as_ptr()];
            let saved: Bool = msg_send![data, writeToFile: path, atomically: Bool::YES];
            let _: () = msg_send![bitmap, release];
            saved.as_bool()
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn main() {}

//! El marco de lo que se comparte, sobre la ventana o la pantalla de verdad: un borde verde y una etiqueta para
//! cambiar de ventana o dejar de compartir, aunque la app quede detrás. Solo en el Mac.
//!
//! El sistema no dice qué ventana se ha elegido, solo su tamaño. Como se elige pulsando encima de ella, es la que
//! mide eso y está bajo el ratón. Si no hay ninguna así, no se pinta nada: la llamada no depende de esto.

use std::cell::{Cell, RefCell};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{
    NSAccessibility, NSAccessibilityButtonRole, NSBackingStoreType, NSBezierPath, NSColor, NSEvent, NSFont, NSFontAttributeName, NSFontWeightSemibold,
    NSForegroundColorAttributeName, NSLineCapStyle, NSPanel, NSScreen, NSStatusWindowLevel, NSStringDrawing, NSTrackingArea, NSTrackingAreaOptions, NSView,
    NSWindowAnimationBehavior, NSWindowCollectionBehavior, NSWindowOrderingMode, NSWindowSharingType, NSWindowStyleMask,
};
use objc2_core_foundation::{CFArray, CFBoolean, CFDictionary, CFNumber, CFRetained, CFString, CFType};
use objc2_core_graphics::{
    CGRectMakeWithDictionaryRepresentation, CGWindowListCopyWindowInfo, CGWindowListOption, kCGWindowBounds, kCGWindowIsOnscreen, kCGWindowLayer,
    kCGWindowNumber, kCGWindowOwnerPID,
};
use objc2_foundation::{NSDate, NSDictionary, NSPoint, NSRect, NSRunLoop, NSRunLoopCommonModes, NSSize, NSString, NSTimer, ns_string};
use objc2_quartz_core::{CALayer, kCACornerCurveContinuous};
use serde::Deserialize;

use crate::ink::{Move, Sheet};
use crate::remote::Place;

/// Lo que la página sabe de lo que se comparte. En pantallas de doble densidad, WebKit da el tamaño unas veces en píxeles y
/// otras en puntos, la mitad; y el de una pantalla entera puede venir reducido.
#[derive(Deserialize)]
pub struct Shared {
    screen: bool,
    width: f64,
    height: f64,
}

/// Grosor del borde, y esquinas parecidas a las de las ventanas de macOS.
const RIM: f64 = 3.0;
const ROUND: f64 = 16.0;
const TAG: f64 = 30.0;

thread_local!(static SHOWN: RefCell<Option<Frame>> = const { RefCell::new(None) });

/// Pone el marco. Si ya hay uno, comprueba que sigue en su sitio: la persona puede haber cambiado de ventana.
/// Dice si ha encontrado lo que se comparte. `stop` y `swap` son los dos botones de la etiqueta: parar y cambiar de ventana.
pub fn show(what: &Shared, stop: impl Fn() + 'static, swap: impl Fn() + 'static) -> bool {
    let Some(mtm) = MainThreadMarker::new() else { return false };
    let screens = Screen::all(mtm);
    SHOWN.with_borrow_mut(|shown| {
        if shown.as_ref().is_some_and(|f| f.target.is(what, &screens)) {
            return true;
        }
        if let Some(target) = find(what, &visible(&screens), &screens, NSEvent::mouseLocation()) {
            *shown = Some(Frame::new(mtm, target, Box::new(stop), Box::new(swap)));
        }
        // Mientras se estira la ventana, su tamaño y el que se conoce no coinciden: se queda el que había.
        shown.is_some()
    })
}

pub fn hide() {
    SHOWN.take();
}

/// Alguien señala o dibuja en lo que se comparte.
pub fn draw(m: Move) {
    SHOWN.with_borrow(|shown| {
        if let Some(frame) = shown {
            frame.sheet.borrow_mut().apply(m);
        }
    });
}

/// Dónde está lo que se comparte, como lo cuenta CoreGraphics: hacia abajo. Nada, si no se ve.
pub fn place() -> Option<Place> {
    let screens = Screen::all(MainThreadMarker::new()?);
    let target = SHOWN.with_borrow(|shown| shown.as_ref().map(|f| f.target))?;
    let top = screens.first()?.area.max().y;
    let (key, area, owner) = match target {
        Target::Window(id) => window(id, &screens).filter(|w| w.visible).map(|w| (id.into(), w.area, Some(w.owner)))?,
        // Cada pantalla, por su esquina.
        Target::Screen(area) => (area.origin.x.to_bits() ^ area.origin.y.to_bits().rotate_left(7), area, None),
    };
    Some(Place { key, x: area.origin.x, y: top - area.max().y, w: area.size.width, h: area.size.height, owner })
}

/// De qué programa es lo que hay en ese punto, contando hacia abajo. Sin contar el marco ni lo que cubre la pantalla entera
/// por encima de todo, que es transparente.
pub fn owner_at((x, y): (f64, f64)) -> Option<u32> {
    let screens = Screen::all(MainThreadMarker::new()?);
    let point = NSPoint::new(x, screens.first()?.area.max().y - y);
    let border = SHOWN.with_borrow(|shown| shown.as_ref().map(|f| f.border.windowNumber()));
    let veil = |w: &Window| w.layer >= 20 && screens.iter().any(|s| s.area == w.area);
    visible(&screens).into_iter().find(|w| holds(w.area, point) && border != Some(w.id as isize) && !veil(w)).map(|w| w.owner)
}

/* Qué se comparte. Las medidas, en puntos y desde abajo a la izquierda, como las quiere AppKit */

#[derive(Clone, Copy)]
struct Screen {
    area: NSRect,
    /// Sin la barra de menús ni el Dock.
    free: NSRect,
    scale: f64,
    notch: bool,
}

impl Screen {
    fn all(mtm: MainThreadMarker) -> Vec<Self> {
        let one = |s: Retained<NSScreen>| Self { area: s.frame(), free: s.visibleFrame(), scale: s.backingScaleFactor(), notch: s.safeAreaInsets().top > 0.0 };
        NSScreen::screens(mtm).iter().map(one).collect()
    }

    /// La que contiene la mayor parte de una ventana.
    fn of(area: NSRect, all: &[Self]) -> Option<&Self> {
        let shared = |s: &Self| cut(area, s.area).map_or(0.0, |r| r.size.width * r.size.height);
        all.iter().max_by(|a, b| shared(a).total_cmp(&shared(b)))
    }
}

struct Window {
    id: u32,
    area: NSRect,
    visible: bool,
    layer: i64,
    /// El programa que la ha abierto.
    owner: u32,
}

#[derive(Clone, Copy)]
enum Target {
    Window(u32),
    Screen(NSRect),
}

impl Target {
    /// Sigue siendo lo que se comparte, aunque ahora esté minimizado o en otro escritorio.
    fn is(self, what: &Shared, screens: &[Screen]) -> bool {
        match self {
            Self::Window(id) => !what.screen && window(id, screens).is_some_and(|w| same(what, w.area, screens)),
            Self::Screen(area) => what.screen && likely(what, screens).iter().any(|s| s.area == area),
        }
    }
}

fn same(what: &Shared, area: NSRect, screens: &[Screen]) -> bool {
    let Some(screen) = Screen::of(area, screens) else { return false };
    let near = |scale: f64| (area.size.width * scale - what.width).abs() <= 4.0 && (area.size.height * scale - what.height).abs() <= 4.0;
    near(screen.scale) || near(1.0)
}

/// Las pantallas que pueden ser la que se comparte: las que miden eso y, si no hay ninguna, las que tienen la misma forma.
fn likely<'a>(what: &Shared, screens: &'a [Screen]) -> Vec<&'a Screen> {
    let exact: Vec<_> = screens.iter().filter(|s| same(what, s.area, std::slice::from_ref(s))).collect();
    if !exact.is_empty() {
        return exact;
    }
    let shape = what.width / what.height;
    screens.iter().filter(|s| (s.area.size.width / s.area.size.height / shape - 1.0).abs() < 0.01).collect()
}

/// Las ventanas llegan de delante a atrás: a igualdad de lo demás, la de más arriba.
fn find(what: &Shared, windows: &[Window], screens: &[Screen], mouse: NSPoint) -> Option<Target> {
    if what.screen {
        let one = likely(what, screens).into_iter().min_by_key(|s| !holds(s.area, mouse))?;
        return Some(Target::Screen(one.area));
    }
    // Por encima de estas capas están el Dock, los menús y los avisos.
    let normal = windows.iter().filter(|w| (0..20).contains(&w.layer));
    normal.filter(|w| same(what, w.area, screens)).min_by_key(|w| !holds(w.area, mouse)).map(|w| Target::Window(w.id))
}

fn holds(area: NSRect, p: NSPoint) -> bool {
    let (min, max) = (area.min(), area.max());
    (min.x..=max.x).contains(&p.x) && (min.y..=max.y).contains(&p.y)
}

/// La parte de `a` que está dentro de `b`.
fn cut(a: NSRect, b: NSRect) -> Option<NSRect> {
    let (x, y) = (a.min().x.max(b.min().x), a.min().y.max(b.min().y));
    let (w, h) = (a.max().x.min(b.max().x) - x, a.max().y.min(b.max().y) - y);
    (w > 0.0 && h > 0.0).then(|| NSRect::new(NSPoint::new(x, y), NSSize::new(w, h)))
}

fn visible(screens: &[Screen]) -> Vec<Window> {
    windows(CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements, 0, screens)
}

fn window(id: u32, screens: &[Screen]) -> Option<Window> {
    windows(CGWindowListOption::OptionIncludingWindow, id, screens).pop()
}

/// Ver dónde están las ventanas no pide permiso; ver sus títulos o lo que hay dentro, sí.
fn windows(which: CGWindowListOption, relative: u32, screens: &[Screen]) -> Vec<Window> {
    // CoreGraphics cuenta hacia abajo desde lo alto de la pantalla principal, que es la primera.
    let top = screens.first().map_or(0.0, |s| s.area.max().y);
    let Some(list) = CGWindowListCopyWindowInfo(which, relative) else { return Vec::new() };
    // SAFETY: así lo documenta CGWindow.h: una lista de diccionarios con textos por clave.
    let list: CFRetained<CFArray<CFDictionary<CFString, CFType>>> = unsafe { CFRetained::cast_unchecked(list) };
    let read = |w: CFRetained<CFDictionary<CFString, CFType>>| {
        // SAFETY: son constantes del sistema.
        let (id, layer, bounds, onscreen, owner) =
            unsafe { (kCGWindowNumber, kCGWindowLayer, kCGWindowBounds, kCGWindowIsOnscreen, kCGWindowOwnerPID) };
        let number = |key| w.get(key)?.downcast_ref::<CFNumber>()?.as_i64();
        let bounds = w.get(bounds)?.downcast::<CFDictionary>().ok()?;
        let mut r = NSRect::ZERO;
        // SAFETY: `r` es válido, y si el diccionario no describe un rectángulo lo dice.
        if !unsafe { CGRectMakeWithDictionaryRepresentation(Some(&bounds), &mut r) } {
            return None;
        }
        r.origin.y = top - r.origin.y - r.size.height;
        let visible = w.get(onscreen).is_some_and(|v| v.downcast_ref::<CFBoolean>().is_some_and(CFBoolean::as_bool));
        Some(Window { id: number(id)? as u32, area: r, visible, layer: number(layer)?, owner: number(owner)? as u32 })
    };
    list.iter().filter_map(read).collect()
}

/* Dónde va el marco */

/// Por fuera de la ventana. Lo que se saldría de la pantalla se queda en su orilla, para que se vea entero.
fn rim(area: NSRect, screen: &Screen) -> NSRect {
    let out = NSRect::new(NSPoint::new(area.origin.x - RIM, area.origin.y - RIM), NSSize::new(area.size.width + 2.0 * RIM, area.size.height + 2.0 * RIM));
    let mut limit = screen.area;
    // Pegada a la barra de menús, el borde quedaría debajo de ella.
    if area.max().y <= screen.free.max().y + 0.5 {
        limit.size.height = screen.free.max().y - limit.origin.y;
    }
    cut(out, limit).unwrap_or(out)
}

/// La etiqueta es una pestaña del borde, por fuera de la ventana: arriba si cabe, y si no, abajo. Si la ventana lo ocupa todo, dentro.
fn beside(area: NSRect, screen: &Screen, size: NSSize) -> (NSRect, Side) {
    let free = screen.free;
    let x = (area.mid().x - size.width / 2.0).min(free.max().x - size.width - 8.0).max(free.min().x + 8.0);
    let (above, below) = (area.max().y, area.min().y - size.height);
    let (y, side) = if above + size.height <= free.max().y {
        (above, Side::Above)
    } else if below >= free.min().y {
        (below, Side::Below)
    } else {
        (area.min().y.max(free.min().y) + 12.0, Side::Loose)
    };
    (NSRect::new(NSPoint::new(x, y), size), side)
}

/// De qué lado del borde sale la etiqueta, o suelta.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Side {
    Above,
    Below,
    Loose,
}

/// Al compartir la pantalla entera, en mitad de la barra de menús, que suele estar vacía. Si ahí está la cámara o no hay barra, justo debajo.
fn atop(screen: &Screen, size: NSSize) -> NSRect {
    let (top, bar) = (screen.area.max().y, screen.area.max().y - screen.free.max().y);
    let inside = !screen.notch && bar >= 22.0;
    let height = if inside { size.height.min(bar - 2.0) } else { size.height };
    let y = if inside { top - (bar + height) / 2.0 } else { screen.free.max().y - height - 8.0 };
    NSRect::new(NSPoint::new(screen.area.mid().x - size.width / 2.0, y), NSSize::new(size.width, height))
}

/* El marco */

struct Frame {
    target: Target,
    border: Retained<NSPanel>,
    tag: Retained<NSPanel>,
    button: Retained<Button>,
    sheet: RefCell<Sheet>,
    timer: Retained<NSTimer>,
    last: Cell<NSRect>,
    /// Hasta cuándo se mira a menudo: mientras la ventana se mueve y al aparecer.
    lively: Cell<u32>,
}

impl Frame {
    fn new(mtm: MainThreadMarker, target: Target, stop: Box<dyn Fn()>, swap: Box<dyn Fn()>) -> Self {
        let (border, tag, button) = (panel(mtm), panel(mtm), Button::new(mtm, stop, swap));
        border.setIgnoresMouseEvents(true);
        let (view, layer) = (NSView::new(mtm), CALayer::layer());
        layer.setBorderWidth(RIM);
        layer.setBorderColor(Some(&green(false).CGColor()));
        // SAFETY: es una constante del sistema.
        layer.setCornerCurve(unsafe { kCACornerCurveContinuous });
        view.setLayer(Some(&layer));
        view.setWantsLayer(true);
        border.setContentView(Some(&view));
        tag.setContentView(Some(&button));
        tag.setHasShadow(true);
        use NSWindowCollectionBehavior as Spaces;
        let common = Spaces::FullScreenAuxiliary | Spaces::IgnoresCycle;
        for p in [&border, &tag] {
            p.setAlphaValue(0.0);
            match target {
                Target::Window(_) => p.setCollectionBehavior(common | Spaces::Transient),
                Target::Screen(_) => {
                    p.setCollectionBehavior(common | Spaces::CanJoinAllSpaces | Spaces::Stationary);
                    p.setLevel(NSStatusWindowLevel);
                }
            }
        }
        let every = RcBlock::new(|_| {
            SHOWN.with_borrow(|shown| {
                if let Some(frame) = shown {
                    frame.follow();
                }
            })
        });
        // SAFETY: el bloque y el temporizador no salen del hilo principal.
        let timer = unsafe { NSTimer::timerWithTimeInterval_repeats_block(0.1, true, &every) };
        // También mientras se arrastra algo o hay un menú abierto.
        unsafe { NSRunLoop::mainRunLoop().addTimer_forMode(&timer, NSRunLoopCommonModes) };
        let frame = Self { target, border, tag, button, sheet: RefCell::new(Sheet::new(&layer)), timer, last: Cell::new(NSRect::ZERO), lively: Cell::new(30) };
        frame.follow();
        frame
    }

    /// Va detrás de la ventana: su sitio, su tamaño y quién la tapa.
    fn follow(&self) {
        let screens = Screen::all(self.border.mtm());
        let area = match self.target {
            Target::Window(id) => window(id, &screens).filter(|w| w.visible).map(|w| w.area),
            Target::Screen(area) => screens.iter().any(|s| s.area == area).then_some(area),
        };
        let Some((area, screen)) = area.and_then(|a| Some((a, Screen::of(a, &screens)?))) else { return self.away() };
        if area != self.last.replace(area) {
            self.lively.set(30);
        }
        self.place(area, screen);
        match self.target {
            Target::Window(id) => self.stack(id as isize),
            Target::Screen(_) if !self.border.isVisible() => {
                self.border.orderFrontRegardless();
                self.tag.orderFrontRegardless();
            }
            Target::Screen(_) => {}
        }
        if self.sheet.borrow_mut().tick() {
            self.lively.set(self.lively.get().max(2));
        }
        let alpha = (self.border.alphaValue() + 0.12).min(1.0);
        self.border.setAlphaValue(alpha);
        self.tag.setAlphaValue(alpha);
        let lively = self.lively.get();
        self.lively.set(lively.saturating_sub(1));
        self.timer.setFireDate(&NSDate::dateWithTimeIntervalSinceNow(if lively > 0 { 1.0 / 60.0 } else { 0.1 }));
    }

    fn place(&self, area: NSRect, screen: &Screen) {
        let (rim, (mut spot, side)) = match self.target {
            Target::Window(_) => (rim(area, screen), beside(area, screen, self.button.size())),
            Target::Screen(_) => (area, (atop(screen, self.button.size()), Side::Loose)),
        };
        if self.border.frame() != rim {
            self.border.setFrame_display(rim, true);
            if let Some(layer) = self.border.contentView().and_then(|v| v.layer()) {
                layer.setCornerRadius(if rim == screen.area { 0.0 } else { ROUND + RIM });
            }
        }
        self.sheet.borrow_mut().place(rim, area, screen.scale);
        let shift = self.button.ivars().shift.get();
        spot.origin.x += shift.x;
        spot.origin.y += shift.y;
        self.button.stick(if shift == NSPoint::ZERO { side } else { Side::Loose });
        if self.tag.frame() != spot {
            self.tag.setFrame_display(spot, true);
        }
    }

    /// Justo encima de su ventana: lo que la tape a ella tapa también al marco.
    fn stack(&self, id: isize) {
        let (border, tag) = (self.border.windowNumber(), self.tag.windowNumber());
        let above = CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::OptionOnScreenAboveWindow;
        let above = windows(above, id as u32, &[]);
        let right = matches!(&above[..], [.., a, b] if a.id as isize == tag && b.id as isize == border);
        if !right {
            self.border.orderWindow_relativeTo(NSWindowOrderingMode::Above, id);
            self.tag.orderWindow_relativeTo(NSWindowOrderingMode::Above, border);
        }
    }

    /// Minimizada, cerrada o en otro escritorio.
    fn away(&self) {
        for p in [&self.border, &self.tag] {
            p.setAlphaValue(0.0);
            p.orderOut(None);
        }
        self.lively.set(30);
    }
}

impl Drop for Frame {
    fn drop(&mut self) {
        self.timer.invalidate();
        self.border.orderOut(None);
        self.tag.orderOut(None);
    }
}

/// Una ventana sin marco ni fondo, que no quita el foco a lo que se esté usando.
fn panel(mtm: MainThreadMarker) -> Retained<NSPanel> {
    let style = NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel;
    // SAFETY: es una inicialización corriente. Sin `releasedWhenClosed`, la memoria la lleva Rust.
    let panel = unsafe {
        let panel = NSPanel::initWithContentRect_styleMask_backing_defer(NSPanel::alloc(mtm), NSRect::ZERO, style, NSBackingStoreType::Buffered, false);
        panel.setReleasedWhenClosed(false);
        panel
    };
    panel.setHidesOnDeactivate(false);
    panel.setOpaque(false);
    panel.setBackgroundColor(Some(&NSColor::clearColor()));
    panel.setHasShadow(false);
    panel.setAnimationBehavior(NSWindowAnimationBehavior::None);
    // Al compartir la pantalla entera, que quien mira no lo vea. macOS no siempre hace caso.
    panel.setSharingType(NSWindowSharingType::None);
    panel
}

fn green(bright: bool) -> Retained<NSColor> {
    let (r, g, b) = if bright { (107.0, 240.0, 170.0) } else { (63.0, 224.0, 138.0) };
    NSColor::colorWithSRGBRed_green_blue_alpha(r / 255.0, g / 255.0, b / 255.0, 1.0)
}
fn ink() -> Retained<NSColor> {
    NSColor::colorWithSRGBRed_green_blue_alpha(4.0 / 255.0, 32.0 / 255.0, 15.0 / 255.0, 1.0)
}

/* La etiqueta */

fn words() -> &'static NSString {
    ns_string!("Dejar de compartir")
}
fn other() -> &'static NSString {
    ns_string!("Cambiar")
}

/// Aire a los lados, hueco antes de la X y lo que mide la X.
const SIDE: f64 = 14.0;
const SPACE: f64 = 9.0;
const CROSS: f64 = 8.0;

struct State {
    stop: Box<dyn Fn()>,
    swap: Box<dyn Fn()>,
    style: Retained<NSDictionary<NSString, AnyObject>>,
    text: NSSize,
    /// Lo que ocupa «Cambiar», con su aire: lo que hay a su derecha es «Dejar de compartir».
    split: f64,
    over: Cell<bool>,
    side: Cell<Side>,
    /// Desde dónde se arrastra: el ratón y lo que ya se había movido.
    grab: Cell<Option<(NSPoint, NSPoint)>>,
    dragged: Cell<bool>,
    /// Cuánto se ha apartado de su sitio.
    shift: Cell<NSPoint>,
}

define_class!(
    // SAFETY: NSView deja heredar sin condiciones, y `Button` no implementa Drop.
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "VideollamadasTag"]
    #[ivars = State]
    struct Button;

    impl Button {
        #[unsafe(method(drawRect:))]
        fn draw(&self, _: NSRect) {
            let NSSize { width, height } = self.bounds().size;
            let state = self.ivars();
            green(state.over.get()).setFill();
            // Pegada al borde, por ese lado va recta: lo redondo queda fuera de la vista.
            let (mut shape, mut round) = (self.bounds(), 11.0);
            match state.side.get() {
                Side::Above => shape.origin.y -= round,
                Side::Below => {}
                Side::Loose => round = height / 2.0,
            }
            if state.side.get() != Side::Loose {
                shape.size.height += round;
            }
            NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(shape, round, round).fill();
            // SAFETY: el diccionario lleva un tipo de letra y un color, que es lo que pide.
            unsafe {
                let y = (height - state.text.height) / 2.0;
                other().drawAtPoint_withAttributes(NSPoint::new(SIDE, y), Some(&state.style));
                words().drawAtPoint_withAttributes(NSPoint::new(state.split + SIDE, y), Some(&state.style));
            }
            ink().colorWithAlphaComponent(0.25).setFill();
            NSBezierPath::fillRect(NSRect::new(NSPoint::new(state.split, 7.0), NSSize::new(1.0, height - 14.0)));
            let (x, y) = (width - SIDE - CROSS, (height - CROSS) / 2.0);
            let cross = NSBezierPath::bezierPath();
            cross.setLineWidth(2.0);
            cross.setLineCapStyle(NSLineCapStyle::Round);
            cross.moveToPoint(NSPoint::new(x, y));
            cross.lineToPoint(NSPoint::new(x + CROSS, y + CROSS));
            cross.moveToPoint(NSPoint::new(x, y + CROSS));
            cross.lineToPoint(NSPoint::new(x + CROSS, y));
            ink().setStroke();
            cross.stroke();
        }

        /// El primer clic ya cuenta, aunque se esté en otro programa.
        #[unsafe(method(acceptsFirstMouse:))]
        fn first(&self, _: Option<&NSEvent>) -> bool {
            true
        }

        #[unsafe(method(mouseEntered:))]
        fn entered(&self, _: &NSEvent) {
            self.ivars().over.set(true);
            self.setNeedsDisplay(true);
        }

        #[unsafe(method(mouseExited:))]
        fn exited(&self, _: &NSEvent) {
            self.ivars().over.set(false);
            self.setNeedsDisplay(true);
        }

        /* Se puede apartar arrastrándola. Sin arrastrar, es un botón. */

        #[unsafe(method(mouseDown:))]
        fn down(&self, _: &NSEvent) {
            let state = self.ivars();
            state.grab.set(Some((NSEvent::mouseLocation(), state.shift.get())));
            state.dragged.set(false);
        }

        #[unsafe(method(mouseDragged:))]
        fn drag(&self, _: &NSEvent) {
            let (state, now) = (self.ivars(), NSEvent::mouseLocation());
            let Some((from, before)) = state.grab.get() else { return };
            let (dx, dy) = (now.x - from.x, now.y - from.y);
            if !state.dragged.get() && dx.hypot(dy) < 4.0 {
                return;
            }
            state.dragged.set(true);
            let (next, was) = (NSPoint::new(before.x + dx, before.y + dy), state.shift.get());
            state.shift.set(next);
            if let Some(window) = self.window() {
                let at = window.frame().origin;
                window.setFrameOrigin(NSPoint::new(at.x + next.x - was.x, at.y + next.y - was.y));
            }
        }

        #[unsafe(method(mouseUp:))]
        fn up(&self, e: &NSEvent) {
            let state = self.ivars();
            let at = self.convertPoint_fromView(e.locationInWindow(), None);
            if state.grab.take().is_some() && !state.dragged.get() && holds(self.bounds(), at) {
                if at.x < state.split { (state.swap)() } else { (state.stop)() }
            }
        }

        #[unsafe(method(accessibilityPerformPress))]
        fn press(&self) -> bool {
            (self.ivars().stop)();
            true
        }
    }
);

impl Button {
    fn new(mtm: MainThreadMarker, stop: Box<dyn Fn()>, swap: Box<dyn Fn()>) -> Retained<Self> {
        // SAFETY: son constantes del sistema.
        let (weight, font_key, color_key) = unsafe { (NSFontWeightSemibold, NSFontAttributeName, NSForegroundColorAttributeName) };
        let (font, ink) = (NSFont::systemFontOfSize_weight(13.0, weight), ink());
        let style = NSDictionary::from_slices(&[font_key, color_key], &[&*font as &AnyObject, &*ink]);
        // SAFETY: lo mismo que al dibujar.
        let (text, short) = unsafe { (words().sizeWithAttributes(Some(&style)), other().sizeWithAttributes(Some(&style))) };
        let split = (SIDE + short.width + SIDE).ceil();
        let state = State { stop, swap, style, text, split, over: Cell::default(), side: Cell::new(Side::Loose), grab: Cell::default(), dragged: Cell::default(), shift: Cell::new(NSPoint::ZERO) };
        let this = Self::alloc(mtm).set_ivars(state);
        // SAFETY: es el inicializador normal de NSView.
        let this: Retained<Self> = unsafe { msg_send![super(this), initWithFrame: NSRect::ZERO] };
        let options = NSTrackingAreaOptions::MouseEnteredAndExited | NSTrackingAreaOptions::ActiveAlways | NSTrackingAreaOptions::InVisibleRect;
        // SAFETY: el dueño del área es la propia vista, que la retira al irse.
        let area = unsafe { NSTrackingArea::initWithRect_options_owner_userInfo(NSTrackingArea::alloc(), NSRect::ZERO, options, Some(&this), None) };
        this.addTrackingArea(&area);
        this.setAccessibilityElement(true);
        this.setAccessibilityRole(Some(unsafe { NSAccessibilityButtonRole }));
        this.setAccessibilityLabel(Some(words()));
        this
    }

    fn stick(&self, side: Side) {
        if self.ivars().side.replace(side) != side {
            self.setNeedsDisplay(true);
            if let Some(window) = self.window() {
                window.invalidateShadow();
            }
        }
    }

    fn size(&self) -> NSSize {
        NSSize::new((self.ivars().split + SIDE + self.ivars().text.width + SPACE + CROSS + SIDE).ceil(), TAG)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: f64, y: f64, w: f64, h: f64) -> NSRect {
        NSRect::new(NSPoint::new(x, y), NSSize::new(w, h))
    }
    /// La integrada, con la cámara arriba, y una externa sin doble densidad a su derecha.
    fn screens() -> [Screen; 2] {
        [
            Screen { area: rect(0.0, 0.0, 1728.0, 1117.0), free: rect(0.0, 80.0, 1728.0, 999.0), scale: 2.0, notch: true },
            Screen { area: rect(1728.0, 0.0, 3840.0, 1080.0), free: rect(1728.0, 0.0, 3840.0, 1050.0), scale: 1.0, notch: false },
        ]
    }
    fn at(id: u32, area: NSRect) -> Window {
        Window { id, area, visible: true, layer: 0, owner: 1 }
    }
    fn found(what: &Shared, windows: &[Window], x: f64, y: f64) -> Option<u32> {
        match find(what, windows, &screens(), NSPoint::new(x, y))? {
            Target::Window(id) => Some(id),
            Target::Screen(area) => Some(area.origin.x as u32),
        }
    }

    #[test]
    fn encuentra_la_ventana_elegida() {
        let of = |width, height| Shared { screen: false, width, height };
        let all = [
            at(1, rect(100.0, 100.0, 740.0, 470.0)),
            at(2, rect(2000.0, 50.0, 1480.0, 940.0)),
            at(3, rect(900.0, 300.0, 740.0, 470.0)),
            Window { layer: 25, ..at(4, rect(0.0, 0.0, 500.0, 40.0)) },
        ];
        assert_eq!(found(&of(1480.0, 940.0), &all, 2100.0, 500.0), Some(2), "en la externa, un punto es un píxel");
        assert_eq!(found(&of(1480.0, 940.0), &all, 950.0, 400.0), Some(3), "a igual tamaño, la que tiene el ratón encima");
        assert_eq!(found(&of(1480.0, 940.0), &all, 5.0, 5.0), Some(1), "sin ratón, la de más arriba");
        assert_eq!(found(&of(1482.0, 938.0), &all, 2100.0, 500.0), Some(2), "el tamaño puede venir redondeado");
        assert_eq!(found(&of(800.0, 600.0), &all, 100.0, 100.0), None);
        assert_eq!(found(&of(1000.0, 80.0), &all, 10.0, 10.0), None, "un menú no es una ventana");
    }

    #[test]
    fn encuentra_la_pantalla() {
        let of = |width, height| Shared { screen: true, width, height };
        assert_eq!(found(&of(3456.0, 2234.0), &[], 5000.0, 5.0), Some(0));
        assert_eq!(found(&of(3840.0, 1080.0), &[], 5.0, 5.0), Some(1728));
        assert_eq!(found(&of(1920.0, 1080.0), &[], 5.0, 5.0), None);
    }

    /// Medidas de verdad, de un Mac con tres pantallas: WebKit las dio en puntos y Asoma no las reconocía.
    #[test]
    fn reconoce_lo_compartido_aunque_venga_en_puntos_o_reducido() {
        let of = |width, height| Shared { screen: true, width, height };
        let one = |x, y, w, h, scale| Screen { area: rect(x, y, w, h), free: rect(x, y, w, h), scale, notch: false };
        let three = [one(0.0, 0.0, 1728.0, 1117.0, 2.0), one(-2902.0, 1080.0, 1920.0, 1200.0, 2.0), one(-3840.0, 0.0, 3840.0, 1080.0, 1.0)];
        let which = |what: &Shared| match find(what, &[], &three, NSPoint::new(5.0, 5.0)) {
            Some(Target::Screen(area)) => Some(area.origin.x),
            _ => None,
        };
        for (w, h) in [(1920.0, 1200.0), (3840.0, 2400.0), (3456.0, 2160.0), (640.0, 400.0)] {
            assert_eq!(which(&of(w, h)), Some(-2902.0), "{w}x{h}");
            assert!(Target::Screen(three[1].area).is(&of(w, h), &three) && !Target::Screen(three[0].area).is(&of(w, h), &three));
        }
        assert_eq!(which(&of(1728.0, 1117.0)), Some(0.0));
        assert_eq!(which(&of(1920.0, 540.0)), Some(-3840.0));
        assert_eq!(which(&of(1000.0, 1000.0)), None);
        // La ventana del simulador: el tamaño saltaba de puntos a píxeles.
        let all = [at(7, rect(200.0, 100.0, 795.0, 1000.0))];
        for (width, height) in [(795.0, 1000.0), (1590.0, 2000.0)] {
            assert_eq!(found(&Shared { screen: false, width, height }, &all, 5.0, 5.0), Some(7));
        }
    }

    #[test]
    fn el_borde_siempre_se_ve_entero() {
        let [built_in, external] = screens();
        assert_eq!(rim(rect(100.0, 200.0, 400.0, 300.0), &built_in), rect(97.0, 197.0, 406.0, 306.0));
        assert_eq!(rim(external.free, &external), external.free, "maximizada, por dentro de la pantalla y sin meterse bajo la barra de menús");
        assert_eq!(rim(external.area, &external), external.area, "a pantalla completa");
        assert_eq!(rim(rect(-200.0, 200.0, 400.0, 300.0), &built_in), rect(0.0, 197.0, 203.0, 306.0), "medio fuera");
    }

    #[test]
    fn la_etiqueta_no_tapa_la_ventana_si_cabe_fuera() {
        let [built_in, external] = screens();
        let size = NSSize::new(170.0, 30.0);
        assert_eq!(beside(rect(100.0, 200.0, 400.0, 300.0), &built_in, size), (rect(215.0, 500.0, 170.0, 30.0), Side::Above));
        assert_eq!(beside(rect(100.0, 200.0, 400.0, 870.0), &built_in, size), (rect(215.0, 170.0, 170.0, 30.0), Side::Below));
        assert_eq!(beside(built_in.free, &built_in, size), (rect(779.0, 92.0, 170.0, 30.0), Side::Loose), "si no cabe, dentro");
        assert_eq!(beside(rect(-300.0, 200.0, 400.0, 300.0), &built_in, size).0.origin.x, 8.0, "nunca fuera de la pantalla");
        assert_eq!(atop(&external, size), rect(3563.0, 1051.0, 170.0, 28.0), "en la barra de menús");
        assert_eq!(atop(&built_in, size), rect(779.0, 1041.0, 170.0, 30.0), "debajo de la cámara");
    }
}

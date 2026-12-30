//! Lo que los demás señalan y dibujan en lo que comparto, sobre la ventana o la pantalla de verdad: un cursor con su nombre
//! y sus trazos, que se borran solos. Va dentro del marco (`frame.rs`) y, como él, deja pasar el ratón. En la página, lo
//! mismo lo pintan `ink.ts` e `Ink.vue`: los tiempos y las medidas son los suyos.

use std::collections::HashMap;
use std::ptr::null;
use std::time::{Duration, Instant};

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_app_kit::{NSColor, NSFont, NSFontAttributeName, NSFontWeightBold, NSStringDrawing};
use objc2_core_foundation::{CFRetained, CFType};
use objc2_core_graphics::{CGMutablePath, CGPath};
use objc2_foundation::{NSDictionary, NSPoint, NSRect, NSSize, NSString};
use objc2_quartz_core::{CALayer, CAShapeLayer, CATextLayer, CATransaction, kCALineCapRound, kCALineJoinRound, kCATruncationEnd};
use serde::Deserialize;

/// Lo que ha hecho alguien con su lápiz. Las medidas van de 0 a 1, desde arriba a la izquierda.
#[derive(Deserialize)]
pub struct Move {
    who: String,
    name: String,
    color: String,
    /// Por dónde va la punta. Nada: ha dejado de señalar.
    at: Option<(f64, f64)>,
    /// Si dibuja: en qué trazo, y sus puntos nuevos (x, y, x, y…).
    line: Option<u32>,
    add: Vec<f64>,
}

/// Lo dibujado aguanta esto desde el último trazo, y el final de ese rato lo pasa borrándose.
const STAYS: Duration = Duration::from_millis(4500);
const FADES: f64 = 0.6;
/// De un aviso al siguiente, el cursor se desliza.
const GLIDE: f64 = 0.07;
const LETTER: f64 = 12.5;

/// La hoja sobre la que se dibuja: ocupa el marco entero, pero solo se pinta donde cae lo compartido.
pub struct Sheet {
    base: Retained<CALayer>,
    hands: HashMap<String, Hand>,
    /// Lo compartido, dentro del marco y contando desde arriba.
    area: NSRect,
    scale: f64,
}

struct Hand {
    cursor: Cursor,
    at: Option<(f64, f64)>,
    lines: Vec<Line>,
    line: Option<u32>,
    until: Instant,
}

struct Line {
    points: Vec<(f64, f64)>,
    /// Un borde oscuro por debajo, para que se vea sobre cualquier fondo.
    shade: Retained<CAShapeLayer>,
    ink: Retained<CAShapeLayer>,
}

struct Cursor {
    all: Retained<CALayer>,
    chip: Retained<CALayer>,
    size: NSSize,
}

impl Sheet {
    pub fn new(host: &CALayer) -> Self {
        let base = CALayer::layer();
        // Como en la página: hacia abajo.
        base.setGeometryFlipped(true);
        host.addSublayer(&base);
        Self { base, hands: HashMap::new(), area: NSRect::ZERO, scale: 1.0 }
    }

    /// El marco mide `frame`, y lo compartido está en `area`. Las dos, desde abajo a la izquierda de las pantallas.
    pub fn place(&mut self, frame: NSRect, area: NSRect, scale: f64) {
        let origin = NSPoint::new(area.origin.x - frame.origin.x, frame.max().y - area.max().y);
        let area = NSRect::new(origin, area.size);
        if area == self.area && scale == self.scale {
            return;
        }
        (self.area, self.scale) = (area, scale);
        quietly(|| {
            self.base.setFrame(NSRect::new(NSPoint::ZERO, frame.size));
            for hand in self.hands.values() {
                hand.point(area);
                hand.lines.iter().for_each(|l| l.draw(area));
            }
        });
    }

    pub fn apply(&mut self, m: Move) {
        let now = Instant::now();
        let (base, area, scale) = (&self.base, self.area, self.scale);
        let color = color(&m.color);
        let hand = self.hands.entry(m.who).or_insert_with(|| {
            let cursor = quietly(|| Cursor::new(base, &m.name, &color, scale));
            Hand { cursor, at: None, lines: Vec::new(), line: None, until: now }
        });
        if let (Some(line), false) = (m.line, m.add.is_empty()) {
            quietly(|| {
                if hand.until < now {
                    hand.lines.clear();
                }
                if hand.line != Some(line) || hand.lines.is_empty() {
                    hand.lines.push(Line::new(base, &color, scale));
                }
                if let Some(last) = hand.lines.last_mut() {
                    last.points.extend(m.add.chunks_exact(2).map(|p| (p[0], p[1])));
                    last.draw(area);
                }
                hand.fade(1.0);
            });
            hand.until = now + STAYS;
        }
        hand.line = m.line;
        let (was, at) = (hand.at, m.at);
        hand.at = at;
        // Al aparecer, ya en su sitio; después, deslizándose.
        if was.is_some() && at.is_some() {
            CATransaction::begin();
            CATransaction::setAnimationDuration(GLIDE);
            hand.point(area);
            CATransaction::commit();
        } else {
            quietly(|| hand.point(area));
        }
    }

    /// Borra lo que ya ha cumplido. Dice si algo se está yendo ahora mismo: entonces hay que volver enseguida.
    pub fn tick(&mut self) -> bool {
        let now = Instant::now();
        let mut fading = false;
        quietly(|| {
            for hand in self.hands.values_mut().filter(|h| !h.lines.is_empty()) {
                let left = hand.until.saturating_duration_since(now).as_secs_f64();
                if left == 0.0 {
                    hand.lines.clear();
                } else if left < FADES {
                    hand.fade(left / FADES);
                    fading = true;
                }
            }
        });
        self.hands.retain(|_, h| h.at.is_some() || !h.lines.is_empty());
        fading
    }
}

impl Hand {
    fn point(&self, area: NSRect) {
        self.cursor.all.setHidden(self.at.is_none());
        let Some((x, y)) = self.at else { return };
        self.cursor.all.setPosition(spot(area, (x, y)));
        // Junto a la orilla, el nombre va hacia dentro.
        let size = self.cursor.size;
        let origin = NSPoint::new(if x > 0.8 { -size.width - 3.0 } else { 13.0 }, if y > 0.9 { -size.height - 5.0 } else { 15.0 });
        self.cursor.chip.setFrame(NSRect::new(origin, size));
    }

    fn fade(&self, alpha: f64) {
        for line in &self.lines {
            line.shade.setOpacity(alpha as f32);
            line.ink.setOpacity(alpha as f32);
        }
    }
}

impl Line {
    fn new(base: &CALayer, color: &NSColor, scale: f64) -> Self {
        let make = |color: &NSColor| {
            let layer = CAShapeLayer::new();
            layer.setFillColor(None);
            layer.setStrokeColor(Some(&color.CGColor()));
            // SAFETY: son constantes del sistema.
            unsafe {
                layer.setLineCap(kCALineCapRound);
                layer.setLineJoin(kCALineJoinRound);
            }
            layer.setContentsScale(scale);
            base.addSublayer(&layer);
            layer
        };
        Self { points: Vec::new(), shade: make(&NSColor::colorWithSRGBRed_green_blue_alpha(0.0, 0.0, 0.0, 0.3)), ink: make(color) }
    }

    fn draw(&self, area: NSRect) {
        let path = curve(&self.points.iter().map(|p| spot(area, *p)).collect::<Vec<_>>());
        let thick = (area.size.width * 0.0036).max(2.5);
        for (layer, width) in [(&self.shade, thick + 2.4), (&self.ink, thick)] {
            layer.setPath(Some(&path));
            layer.setLineWidth(width);
        }
    }
}

impl Drop for Line {
    fn drop(&mut self) {
        self.shade.removeFromSuperlayer();
        self.ink.removeFromSuperlayer();
    }
}

impl Cursor {
    fn new(base: &CALayer, name: &str, color: &NSColor, scale: f64) -> Self {
        let all = CALayer::layer();
        // Por encima de lo dibujado.
        all.setZPosition(1.0);
        let arrow = CAShapeLayer::new();
        arrow.setPath(Some(&arrow_path()));
        arrow.setFillColor(Some(&color.CGColor()));
        arrow.setStrokeColor(Some(&NSColor::whiteColor().CGColor()));
        arrow.setLineWidth(1.5);
        arrow.setContentsScale(scale);
        // SAFETY: es una constante del sistema.
        arrow.setLineJoin(unsafe { kCALineJoinRound });
        let chip = CALayer::layer();
        chip.setBackgroundColor(Some(&color.CGColor()));

        let name = NSString::from_str(name);
        // SAFETY: son constantes del sistema, y el diccionario lleva un tipo de letra, que es lo que pide.
        let (font, wide) = unsafe {
            let font = NSFont::systemFontOfSize_weight(LETTER, NSFontWeightBold);
            let style = NSDictionary::from_slices(&[NSFontAttributeName], &[&*font as &AnyObject]);
            let wide = name.sizeWithAttributes(Some(&style)).width;
            (font, wide)
        };
        let size = NSSize::new(wide.ceil().min(112.0) + 18.0, 23.0);
        chip.setCornerRadius(size.height / 2.0);
        let text = CATextLayer::new();
        // SAFETY: un texto y un tipo de letra, que valen como lo que pide cada uno.
        unsafe {
            text.setString(Some(&name));
            let font: *const NSFont = &*font;
            text.setFont(Some(&*font.cast::<CFType>()));
            text.setTruncationMode(kCATruncationEnd);
        }
        text.setFontSize(LETTER);
        text.setForegroundColor(Some(&NSColor::colorWithSRGBRed_green_blue_alpha(0.07, 0.07, 0.07, 1.0).CGColor()));
        text.setContentsScale(scale);
        text.setFrame(NSRect::new(NSPoint::new(9.0, 3.5), NSSize::new(size.width - 18.0, 17.0)));
        chip.addSublayer(&text);
        all.addSublayer(&arrow);
        all.addSublayer(&chip);
        base.addSublayer(&all);
        Self { all, chip, size }
    }
}

impl Drop for Cursor {
    fn drop(&mut self) {
        self.all.removeFromSuperlayer();
    }
}

/// Sin las animaciones que Core Animation pone por su cuenta.
fn quietly<T>(change: impl FnOnce() -> T) -> T {
    CATransaction::begin();
    CATransaction::setDisableActions(true);
    let out = change();
    CATransaction::commit();
    out
}

fn spot(area: NSRect, (x, y): (f64, f64)) -> NSPoint {
    NSPoint::new(area.origin.x + x.clamp(0.0, 1.0) * area.size.width, area.origin.y + y.clamp(0.0, 1.0) * area.size.height)
}

/// «#ffd60a». Si no se entiende, blanco.
fn color(hex: &str) -> Retained<NSColor> {
    let n = hex.strip_prefix('#').and_then(|h| u32::from_str_radix(h, 16).ok()).unwrap_or(0xff_ff_ff);
    let part = |shift: u32| f64::from((n >> shift) & 0xff) / 255.0;
    NSColor::colorWithSRGBRed_green_blue_alpha(part(16), part(8), part(0), 1.0)
}

/// Por la mitad entre cada dos puntos: la curva sale redonda aunque lleguen pocos.
fn curve(points: &[NSPoint]) -> CFRetained<CGMutablePath> {
    let path = CGMutablePath::new();
    let (Some(first), Some(last)) = (points.first(), points.last()) else { return path };
    // SAFETY: el camino es válido y no hay transformación.
    unsafe {
        CGMutablePath::move_to_point(Some(&path), null(), first.x, first.y);
        for pair in points.get(1..).unwrap_or_default().windows(2) {
            let (a, b) = (pair[0], pair[1]);
            CGMutablePath::add_quad_curve_to_point(Some(&path), null(), a.x, a.y, (a.x + b.x) / 2.0, (a.y + b.y) / 2.0);
        }
        CGMutablePath::add_line_to_point(Some(&path), null(), last.x, last.y);
    }
    path
}

fn arrow_path() -> CFRetained<CGPath> {
    let path = CGMutablePath::new();
    // SAFETY: lo mismo que en `curve`.
    unsafe {
        CGMutablePath::move_to_point(Some(&path), null(), 0.0, 0.0);
        for (x, y) in [(15.5, 6.4), (9.2, 9.1), (6.4, 15.4)] {
            CGMutablePath::add_line_to_point(Some(&path), null(), x, y);
        }
        CGMutablePath::close_subpath(Some(&path));
    }
    CFRetained::from(&**path)
}

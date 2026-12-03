//! Stateful WASI Paint. The OS renders scalable text and UI commands; artwork is
//! a retained pixel document, independent of viewport size and toolbar layout.
use wasmgfx::{rgb, Color, DisplayList, FontMetrics, FontRole, Framebuffer, BLACK, WHITE};
use wasmos_sys::{
    win_read_input, win_render, win_surface, FrameInfo, EV_FONT_METRICS, EV_POINTER_DOWN,
    EV_POINTER_MOVE, EV_POINTER_UP, EV_VIEWPORT,
};
const W: u32 = 400;
const H: u32 = 320;
const LEGACY_TOOLBAR: u32 = 24;
const SAVE_PATH: &str = "/home/paint.img";
const MAGIC: &[u8; 4] = b"WPN1";
const PALETTE: [Color; 8] = [
    BLACK,
    rgb(220, 50, 50),
    rgb(60, 200, 70),
    rgb(60, 110, 230),
    rgb(235, 200, 60),
    rgb(70, 200, 220),
    rgb(210, 80, 200),
    WHITE,
];
struct Layout {
    width: u32,
    height: u32,
    margin: i32,
    cell: i32,
    columns: usize,
    palette_h: i32,
    toolbar: i32,
    dpr: f32,
}
impl Layout {
    fn new(width: u32, height: u32, font: FontMetrics, dpr: f32) -> Self {
        let margin = (font.font_px / 2).max(2) as i32;
        let cell = (44.0 * dpr).round() as i32;
        let fit = ((width as i32 - margin * 2).max(1) / cell.max(1)) as usize;
        let columns = if fit >= 8 {
            8
        } else if fit >= 4 {
            4
        } else if fit >= 2 {
            2
        } else {
            1
        };
        let palette_h = 8usize.div_ceil(columns) as i32 * cell;
        Self {
            width,
            height,
            margin,
            cell,
            columns,
            palette_h,
            toolbar: palette_h + cell + margin * 3,
            dpr,
        }
    }
    fn swatch(&self, index: usize) -> (i32, i32, i32, i32) {
        let w = ((self.width as i32 - self.margin * 2) / self.columns as i32).max(1);
        (
            self.margin + (index % self.columns) as i32 * w,
            self.margin + (index / self.columns) as i32 * self.cell,
            w,
            self.cell,
        )
    }
    fn action(&self, save: bool) -> (i32, i32, i32, i32) {
        let w = ((self.width as i32 - self.margin * 3) / 2).max(1);
        (
            self.margin + if save { w + self.margin } else { 0 },
            self.palette_h + self.margin * 2,
            w,
            self.cell,
        )
    }
    fn document_point(&self, x: i32, y: i32) -> Option<(i32, i32)> {
        (x >= 0 && x < self.width as i32 && y >= self.toolbar && y < self.height as i32).then(
            || {
                (
                    (x as f32 / self.dpr).floor() as i32,
                    ((y - self.toolbar) as f32 / self.dpr).floor() as i32 + LEGACY_TOOLBAR as i32,
                )
            },
        )
    }
}
fn contains(rect: (i32, i32, i32, i32), x: i32, y: i32) -> bool {
    (rect.0..rect.0 + rect.2).contains(&x) && (rect.1..rect.1 + rect.3).contains(&y)
}
struct App {
    document: Framebuffer,
    color: Color,
    drawing: bool,
}
impl App {
    fn new() -> Self {
        let mut document = Framebuffer::new(W, H);
        document.clear(WHITE);
        Self {
            document,
            color: PALETTE[1],
            drawing: false,
        }
    }
    fn clear_canvas(&mut self) {
        self.document.clear(WHITE);
    }
    fn grow(&mut self, width: u32, height: u32) {
        let width = width.max(self.document.w).min(2048);
        let height = height.max(self.document.h).min(1024);
        if width == self.document.w && height == self.document.h {
            return;
        }
        let mut grown = Framebuffer::new(width, height);
        grown.clear(WHITE);
        grown.blit(&self.document.buf, self.document.w, self.document.h, 0, 0);
        self.document = grown;
    }
    fn resize(&mut self, layout: &Layout) {
        self.drawing = false;
        self.grow(
            (layout.width as f32 / layout.dpr).ceil() as u32,
            ((layout.height as i32 - layout.toolbar).max(1) as f32 / layout.dpr).ceil() as u32
                + LEGACY_TOOLBAR,
        );
    }
    fn paint_at(&mut self, x: i32, y: i32) {
        if y >= LEGACY_TOOLBAR as i32 {
            self.document.fill_rect(x - 2, y - 2, 5, 5, self.color);
        }
    }
    fn toolbar_click(&mut self, x: i32, y: i32, layout: &Layout) {
        for (index, color) in PALETTE.iter().enumerate() {
            if contains(layout.swatch(index), x, y) {
                self.color = *color;
                return;
            }
        }
        if contains(layout.action(false), x, y) {
            self.clear_canvas();
        } else if contains(layout.action(true), x, y) {
            self.save();
        }
    }
    fn draw(&self, layout: &Layout, font: FontMetrics) -> DisplayList {
        let mut list = DisplayList::new();
        list.clear(WHITE);
        // Keep the original WPN1 document coordinates (including its reserved24px
        // toolbar band), but never scale a bitmap containing UI text.
        let art = &self.document.buf[(self.document.w * LEGACY_TOOLBAR * 4) as usize..];
        let art_h = self.document.h - LEGACY_TOOLBAR;
        list.image(
            0,
            layout.toolbar,
            (self.document.w, art_h),
            (
                (self.document.w as f32 * layout.dpr).round() as u32,
                (art_h as f32 * layout.dpr).round() as u32,
            ),
            art,
        );
        list.fill_rect(0, 0, layout.width as i32, layout.toolbar, rgb(40, 44, 54));
        for (index, color) in PALETTE.iter().enumerate() {
            let (x, y, w, h) = layout.swatch(index);
            let pad = layout.margin / 2;
            list.fill_rect(x + pad, y + pad, w - pad * 2, h - pad * 2, *color);
            if *color == self.color {
                list.stroke_rect(
                    x + pad,
                    y + pad,
                    w - pad * 2,
                    h - pad * 2,
                    (layout.dpr * 2.0) as u16,
                    WHITE,
                );
            }
        }
        for (save, label, color) in [
            (false, "Clear", rgb(70, 74, 84)),
            (true, "Save", rgb(50, 110, 70)),
        ] {
            let (x, y, w, h) = layout.action(save);
            list.fill_rect(x, y, w, h, color);
            list.text(
                x + layout.margin,
                y + ((h - font.line_height as i32) / 2).max(0),
                label,
                FontRole::Body,
                WHITE,
            );
        }
        list
    }
    fn save(&self) {
        let mut out = Vec::with_capacity(12 + self.document.buf.len());
        out.extend_from_slice(MAGIC);
        out.extend_from_slice(&self.document.w.to_le_bytes());
        out.extend_from_slice(&self.document.h.to_le_bytes());
        out.extend_from_slice(&self.document.buf);
        let _ = std::fs::write(SAVE_PATH, out);
    }
    fn load(&mut self) {
        if let Ok(data) = std::fs::read(SAVE_PATH) {
            self.load_bytes(&data);
        }
    }
    fn load_bytes(&mut self, data: &[u8]) {
        if data.len() < 12 || &data[..4] != MAGIC {
            return;
        }
        let w = u32::from_le_bytes(data[4..8].try_into().unwrap());
        let h = u32::from_le_bytes(data[8..12].try_into().unwrap());
        if w == 0
            || w > 2048
            || h <= LEGACY_TOOLBAR
            || h > 1024
            || data.len() != 12 + (w * h * 4) as usize
        {
            return;
        }
        self.document = Framebuffer::new(w, h);
        self.document.buf.copy_from_slice(&data[12..]);
    }
}
fn main() {
    let surface = match win_surface(W, H) {
        Ok(id) => id,
        Err(_) => std::process::exit(1),
    };
    let mut app = App::new();
    app.load();
    let (mut width, mut height, mut font_px, mut dpr) = (W, H, 14, 1.0);
    let (mut body, mut heading) = (None, None);
    loop {
        let events = match win_read_input() {
            Ok(ev) => ev,
            Err(_) => return,
        };
        let mut resized = false;
        for ev in &events {
            if ev.kind == EV_FONT_METRICS {
                let metrics = FontMetrics::from_wire(ev.mods, ev.x, ev.y, ev.key);
                if ev.button == 0 {
                    body = Some(metrics)
                } else if ev.button == 1 {
                    heading = Some(metrics)
                }
                continue;
            }
            if ev.kind == EV_VIEWPORT && ev.y > 0 && ev.key > 0 {
                width = (ev.x as u32).clamp(1, 4096);
                height = (ev.y as u32).clamp(1, 4096);
                font_px = ev.key;
                dpr = (ev.button as f32 / 100.0).max(1.0);
                resized = true;
                continue;
            }
            let Some(font) = body else { continue };
            let layout = Layout::new(width, height, font, dpr);
            if resized {
                app.resize(&layout);
                resized = false;
            }
            let (x, y) = (ev.x as i32, ev.y as i32);
            match ev.kind {
                EV_POINTER_DOWN => {
                    if y < layout.toolbar {
                        app.toolbar_click(x, y, &layout);
                    } else if let Some((dx, dy)) = layout.document_point(x, y) {
                        app.drawing = true;
                        app.paint_at(dx, dy);
                    }
                }
                EV_POINTER_MOVE if app.drawing => {
                    if let Some((dx, dy)) = layout.document_point(x, y) {
                        app.paint_at(dx, dy);
                    }
                }
                EV_POINTER_UP => app.drawing = false,
                _ => {}
            }
        }
        if let (Some(body), Some(_heading)) = (body, heading) {
            if body.font_px != font_px {
                continue;
            }
            let layout = Layout::new(width, height, body, dpr);
            if resized {
                app.resize(&layout);
            }
            let list = app.draw(&layout, body);
            win_render(
                surface,
                list.bytes(),
                &FrameInfo {
                    width,
                    height,
                    current: 1,
                    total: 1,
                    font_px,
                },
            );
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn font() -> FontMetrics {
        FontMetrics {
            font_px: 26,
            advance: 15.6,
            line_height: 37,
            ascent: 26.0,
        }
    }
    fn pixel(app: &App, x: u32, y: u32) -> &[u8] {
        let at = ((y * app.document.w + x) * 4) as usize;
        &app.document.buf[at..at + 4]
    }
    #[test]
    fn strokes_survive_shrink_grow_and_wpn1_roundtrip() {
        let mut app = App::new();
        app.paint_at(350, 180);
        let original = app.color;
        for width in [180, 900, 360] {
            let layout = Layout::new(width, 600, font(), 2.0);
            app.resize(&layout);
            assert_eq!(pixel(&app, 350, 180), original);
        }
        let mut bytes = b"WPN1".to_vec();
        bytes.extend_from_slice(&app.document.w.to_le_bytes());
        bytes.extend_from_slice(&app.document.h.to_le_bytes());
        bytes.extend_from_slice(&app.document.buf);
        let mut loaded = App::new();
        loaded.load_bytes(&bytes);
        assert_eq!(pixel(&loaded, 350, 180), original);
        assert_eq!(loaded.document.w, app.document.w);
    }
    #[test]
    fn measured_tools_and_document_pointer_share_current_layout() {
        let mut app = App::new();
        for width in [720, 780, 1800] {
            let l = Layout::new(width, 800, font(), 2.0);
            for (i, color) in PALETTE.iter().enumerate() {
                let (x, y, w, h) = l.swatch(i);
                assert!(w > 0 && h >= 88);
                assert!(x + w <= width as i32);
                app.toolbar_click(x + w / 2, y + h / 2, &l);
                assert_eq!(app.color, *color);
            }
            assert!(l.document_point(20, l.toolbar - 1).is_none());
            assert_eq!(l.document_point(20, l.toolbar + 20), Some((10, 34)));
            assert_eq!(&app.draw(&l, font()).bytes()[..4], b"WDR1");
        }
    }
}

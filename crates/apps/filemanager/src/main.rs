//! File manager (L3 / desktop compositor, FR-24) — a real `wasm32-wasip1` process.
//!
//! Draws a canvas surface, lists the current VFS directory (`std::fs::read_dir`),
//! and navigates on brokered pointer/keyboard input: click or Enter on a folder
//! descends, on `..` ascends, on a file LAUNCHES it as a process (delegating
//! Gpu+Input so graphical apps can draw). Launching is the FR-24 "open files with
//! associated apps" path; `.txt` files open in the editor when it is present.

use std::time::{Duration, Instant};
use wasmgfx::{rgb, Color, DisplayList, FontMetrics, FontRole, Typography};
use wasmobj::wasi::load_object;
use wasmos_sys::{
    spawn, win_read_input, win_render, win_surface, FrameInfo, Stdio, EV_FONT_METRICS, EV_KEY_DOWN,
    EV_POINTER_DOWN, EV_POINTER_MOVE, EV_VIEWPORT, KEY_BACKSPACE, KEY_DOWN, KEY_ENTER, KEY_UP,
};

const W: u32 = 460;
const H: u32 = 340;
const DUPLICATE_ACTIVATION_GUARD: Duration = Duration::from_millis(350);

const BG: Color = rgb(24, 27, 34);
const HEADER_BG: Color = rgb(40, 48, 65);
const FG: Color = rgb(214, 217, 223);
const SEL_BG: Color = rgb(43, 108, 176);
const DIR_ICON: Color = rgb(232, 196, 80);
const FILE_ICON: Color = rgb(120, 200, 210);

// Header navigation affordances (FR-24 usability): an explicit "↑ Up" button and a
// clickable breadcrumb path, so ascending out of a folder is obvious — not just the
// "../" row or the (undiscoverable) Backspace key.
const SEP_FG: Color = rgb(120, 126, 138);
const CRUMB_FG: Color = rgb(150, 200, 235); // ancestor crumbs look link-like (clickable)

struct Entry {
    name: String,
    is_dir: bool,
}

struct State {
    cwd: String,
    entries: Vec<Entry>,
    selected: usize,
    scroll: usize,
    last_launch: Option<(String, Instant)>,
}

fn parent_of(path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    match trimmed.rfind('/') {
        Some(0) | None => "/".to_string(),
        Some(i) => trimmed[..i].to_string(),
    }
}

fn join(cwd: &str, name: &str) -> String {
    if cwd == "/" {
        format!("/{name}")
    } else {
        format!("{cwd}/{name}")
    }
}

/// One clickable breadcrumb segment: its pixel x-range in the header and the cwd it
/// navigates to when clicked.
struct Crumb {
    x0: i32,
    x1: i32,
    label: String,
    path: String,
    y: i32,
}

/// Lay out the breadcrumb for `cwd` into clickable segments. The layout is fully
/// determined by `cwd` and the fixed glyph width, so `draw` (rendering) and the click
/// handler (hit-testing) agree on every segment's pixel range. For example,
/// `/home/docs` renders as `/ > home > docs`, where `/`, `home`, and `docs` are
/// clickable and navigate to `/`, `/home`, and `/home/docs` respectively.
struct Layout {
    width: i32,
    height: i32,
    margin: i32,
    line: i32,
    row: i32,
    header: i32,
    up_width: i32,
    advance: f32,
}
impl Layout {
    fn new(width: u32, height: u32, font: FontMetrics, dpr: f32, cwd: &str) -> Self {
        let margin = (font.font_px / 2).max(2) as i32;
        let line = font.line_height.max(1) as i32;
        let row = (line + margin * 2).max((44.0 * dpr).round() as i32);
        let up_width = (font.advance * 4.0).ceil() as i32 + margin * 2;
        let mut layout = Self {
            width: width as i32,
            height: height as i32,
            margin,
            line,
            row,
            header: row,
            up_width,
            advance: font.advance.max(1.0),
        };
        if let Some(crumb) = crumbs_for(cwd, &layout).last() {
            layout.header = row.max(crumb.y + line + margin);
        }
        layout
    }
    fn visible(&self) -> usize {
        ((self.height - self.header).max(self.row) / self.row).max(1) as usize
    }
    fn row_at(&self, y: i32, scroll: usize) -> Option<usize> {
        (y >= self.header && y < self.height)
            .then(|| scroll + ((y - self.header) / self.row) as usize)
    }
}
fn crumbs_for(cwd: &str, layout: &Layout) -> Vec<Crumb> {
    let mut pieces = vec![("/".to_string(), "/".to_string())];
    let mut path = String::new();
    for piece in cwd.split('/').filter(|p| !p.is_empty()) {
        path.push('/');
        path.push_str(piece);
        pieces.push((piece.to_string(), path.clone()));
    }
    let mut x = layout.up_width + layout.margin * 2;
    let mut y = layout.margin;
    let mut output = Vec::new();
    for (label, path) in pieces {
        let natural = (label.chars().count() as f32 * layout.advance).ceil() as i32;
        if x + natural > layout.width - layout.margin && !output.is_empty() {
            x = layout.margin;
            y += layout.line + layout.margin;
        }
        let columns = (((layout.width - layout.margin - x).max(1) as f32) / layout.advance)
            .floor()
            .max(1.0) as usize;
        let shown = if label.chars().count() > columns {
            format!(
                "{}…",
                label
                    .chars()
                    .take(columns.saturating_sub(1))
                    .collect::<String>()
            )
        } else {
            label
        };
        let width = (shown.chars().count() as f32 * layout.advance).ceil() as i32;
        output.push(Crumb {
            x0: x,
            x1: x + width,
            y,
            label: shown,
            path,
        });
        x += width + (layout.advance * 2.0).ceil() as i32;
    }
    output
}

impl State {
    fn rows(&self) -> usize {
        // The synthetic ".." row exists everywhere except the root.
        self.entries.len() + if self.cwd == "/" { 0 } else { 1 }
    }

    fn relist(&mut self) {
        self.entries.clear();
        if let Ok(rd) = std::fs::read_dir(&self.cwd) {
            for e in rd.flatten() {
                let name = e.file_name().to_string_lossy().into_owned();
                let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
                self.entries.push(Entry { name, is_dir });
            }
        }
        // Directories first, then files; each alphabetical (case-insensitive, so
        // e.g. /Volumes sorts with the lowercase dirs rather than ahead of them).
        self.entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        self.selected = 0;
        self.scroll = 0;
    }

    /// Activate the row at `idx`: ascend, descend, or launch.
    fn activate(&mut self, idx: usize) {
        let has_dotdot = self.cwd != "/";
        if has_dotdot && idx == 0 {
            self.cwd = parent_of(&self.cwd);
            self.relist();
            return;
        }
        let ei = idx - if has_dotdot { 1 } else { 0 };
        let Some(entry) = self.entries.get(ei) else {
            return;
        };
        if entry.is_dir {
            self.cwd = join(&self.cwd, &entry.name);
            self.relist();
        } else {
            self.launch_file(&join(&self.cwd, &entry.name));
        }
    }

    fn launch_file(&mut self, path: &str) {
        let now = Instant::now();
        if let Some((last_path, last_at)) = &self.last_launch {
            if last_path == path && last_at.elapsed() < DUPLICATE_ACTIVATION_GUARD {
                return;
            }
        }
        self.last_launch = Some((path.to_string(), now));
        launch(path);
    }

    /// Handle a click in the header bar at pixel `x`: the "↑ Up" button ascends one
    /// level; a breadcrumb segment jumps straight to that ancestor.
    fn activate_header(&mut self, x: i32, y: i32, layout: &Layout) {
        if self.cwd != "/"
            && (layout.margin..layout.up_width + layout.margin).contains(&x)
            && y < layout.row
        {
            self.cwd = parent_of(&self.cwd);
            self.relist();
            return;
        }
        for c in crumbs_for(&self.cwd, layout) {
            if (c.x0..c.x1).contains(&x) && (c.y..c.y + layout.line).contains(&y) {
                if c.path != self.cwd {
                    self.cwd = c.path;
                    self.relist();
                }
                return;
            }
        }
    }
}

/// What "opening" a file should do.
#[derive(Debug, PartialEq, Eq)]
enum OpenAs {
    /// Execute it as a process (a real `wasm32-wasi` executable module).
    Run,
    /// Execute a command guest through the terminal without creating a desktop surface.
    RunTerminal,
    /// Open it in the editor (documents and data — never executed).
    Edit,
}

/// Decide how to open a file from its bytes. Only a genuine executable wasm module
/// is run; everything else — wasmobj documents, text, and arbitrary data — opens in
/// the editor. This is the guard against the old behaviour of `spawn`-ing any
/// non-`.txt` file, which tried to execute non-wasm bytes as a process.
fn open_action(path: &str, bytes: &[u8]) -> OpenAs {
    let is_wasm_module = bytes.starts_with(b"\0asm");
    // A wasmobj document is also a valid wasm module, but it is a *document* — open
    // it for editing, not execution. (It can still be run from the terminal.)
    let app_name = path.rsplit('/').next().unwrap_or(path);
    let is_graphical_app = matches!(
        app_name,
        "editor" | "filemanager" | "gfxspike" | "lisp" | "paint" | "sysmon" | "welcome"
    );
    if is_wasm_module && wasmobj::verify(bytes).is_err() {
        if is_graphical_app {
            OpenAs::Run
        } else {
            OpenAs::RunTerminal
        }
    } else {
        OpenAs::Edit
    }
}

/// Launch a file: run a real executable module, or open everything else in the
/// editor. Graphical apps need Gpu+Input, which the file manager holds and delegates.
fn launch(path: &str) {
    let stdio = [Stdio::Terminal, Stdio::Terminal, Stdio::Terminal];
    // Read the file to classify it; an unreadable file falls back to the editor
    // (an empty buffer) rather than being executed.
    let bytes = load_object(path).unwrap_or_default();
    match open_action(path, &bytes) {
        OpenAs::Run => {
            let _ = spawn(path, &[path], &stdio, "/", true, true, false, false);
        }
        OpenAs::RunTerminal => {
            let _ = spawn(path, &[path], &stdio, "/", false, false, false, false);
        }
        OpenAs::Edit => {
            let _ = spawn(
                "/bin/editor",
                &["editor", path],
                &stdio,
                "/",
                true,
                true,
                false,
                false,
            );
        }
    }
}

fn draw(st: &State, layout: &Layout, font: FontMetrics) -> DisplayList {
    let mut list = DisplayList::new();
    list.clear(BG);
    list.fill_rect(0, 0, layout.width, layout.header, HEADER_BG);
    let up_fg = if st.cwd == "/" { rgb(96, 102, 116) } else { FG };
    list.fill_rect(
        layout.margin,
        0,
        layout.up_width,
        layout.row,
        rgb(60, 72, 96),
    );
    list.text(
        layout.margin * 2,
        layout.margin,
        "↑ Up",
        FontRole::Body,
        up_fg,
    );
    let crumbs = crumbs_for(&st.cwd, layout);
    for (i, c) in crumbs.iter().enumerate() {
        list.text(
            c.x0,
            c.y,
            &c.label,
            FontRole::Body,
            if i + 1 == crumbs.len() { FG } else { CRUMB_FG },
        );
        if i + 1 < crumbs.len() && crumbs[i + 1].y == c.y {
            list.text(c.x1, c.y, " ›", FontRole::Body, SEP_FG);
        }
    }
    for screen in 0..layout.visible() {
        let idx = st.scroll + screen;
        if idx >= st.rows() {
            break;
        }
        let y = layout.header + screen as i32 * layout.row;
        if idx == st.selected {
            list.fill_rect(0, y, layout.width, layout.row, SEL_BG);
        }
        let (icon, text) = if st.cwd != "/" && idx == 0 {
            (DIR_ICON, ".. (up one level)".to_string())
        } else {
            let entry = &st.entries[idx - usize::from(st.cwd != "/")];
            (
                if entry.is_dir { DIR_ICON } else { FILE_ICON },
                format!("{}{}", entry.name, if entry.is_dir { "/" } else { "" }),
            )
        };
        let x = layout.margin + font.font_px as i32 + layout.margin;
        let columns = (((layout.width - x - layout.margin).max(1) as f32) / layout.advance)
            .floor()
            .max(1.0) as usize;
        let shown = if text.chars().count() > columns {
            format!(
                "{}…",
                text.chars()
                    .take(columns.saturating_sub(1))
                    .collect::<String>()
            )
        } else {
            text
        };
        list.fill_rect(
            layout.margin,
            y + layout.margin,
            font.font_px as i32,
            font.font_px as i32,
            icon,
        );
        list.text(x, y + layout.margin, &shown, FontRole::Body, FG);
    }
    list
}
fn main() {
    let surface = match win_surface(W, H) {
        Ok(id) => id,
        Err(_) => std::process::exit(1),
    };
    let mut st = State {
        cwd: "/".into(),
        entries: Vec::new(),
        selected: 0,
        scroll: 0,
        last_launch: None,
    };
    st.relist();
    let (mut width, mut height, mut font_px, mut dpr) = (W, H, 14, 1.0);
    let (mut body, mut heading) = (None, None);
    loop {
        let events = match win_read_input() {
            Ok(events) => events,
            Err(_) => return,
        };
        for ev in &events {
            if ev.kind == EV_FONT_METRICS {
                let metrics = FontMetrics::from_wire(ev.mods, ev.x, ev.y, ev.key);
                if ev.button == 0 {
                    body = Some(metrics);
                } else if ev.button == 1 {
                    heading = Some(metrics);
                }
                continue;
            }
            if ev.kind == EV_VIEWPORT && ev.y > 0 && ev.key > 0 {
                width = (ev.x as u32).clamp(1, 4096);
                height = (ev.y as u32).clamp(1, 4096);
                font_px = ev.key;
                dpr = (ev.button as f32 / 100.0).max(1.0);
                continue;
            }
            let Some(font) = body else {
                continue;
            };
            let layout = Layout::new(width, height, font, dpr, &st.cwd);
            match ev.kind {
                EV_POINTER_MOVE | EV_POINTER_DOWN => {
                    if (ev.y as i32) < layout.header {
                        if ev.kind == EV_POINTER_DOWN {
                            st.activate_header(ev.x as i32, ev.y as i32, &layout);
                        }
                    } else if let Some(row) = layout.row_at(ev.y as i32, st.scroll) {
                        if row < st.rows() {
                            st.selected = row;
                            if ev.kind == EV_POINTER_DOWN {
                                st.activate(row);
                            }
                        }
                    }
                }
                EV_KEY_DOWN => match ev.key {
                    KEY_DOWN if st.selected + 1 < st.rows() => st.selected += 1,
                    KEY_UP => st.selected = st.selected.saturating_sub(1),
                    KEY_ENTER => st.activate(st.selected),
                    KEY_BACKSPACE if st.cwd != "/" => {
                        st.cwd = parent_of(&st.cwd);
                        st.relist();
                    }
                    _ => {}
                },
                _ => {}
            }
        }
        if let (Some(body), Some(heading)) = (body, heading) {
            if body.font_px != font_px {
                continue;
            }
            let typography = Typography { body, heading };
            let layout = Layout::new(width, height, typography.body, dpr, &st.cwd);
            if st.selected < st.scroll {
                st.scroll = st.selected;
            } else if st.selected >= st.scroll + layout.visible() {
                st.scroll = st.selected + 1 - layout.visible();
            }
            let list = draw(&st, &layout, body);
            win_render(
                surface,
                list.bytes(),
                &FrameInfo {
                    width,
                    height,
                    current: st.selected as u32 + 1,
                    total: st.rows() as u32,
                    font_px,
                },
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn measured_crumbs_and_rows_share_hit_geometry_after_resize() {
        let font = FontMetrics {
            font_px: 26,
            advance: 15.6,
            line_height: 37,
            ascent: 26.0,
        };
        for width in [360, 780, 1800] {
            let layout = Layout::new(width, 600, font, 2.0, "/home/documents/long-directory");
            assert!(layout.row >= 88);
            assert!(layout.visible() >= 1);
            for crumb in crumbs_for("/home/documents/long-directory", &layout) {
                assert!(crumb.x1 <= layout.width);
                assert!(crumb.y + layout.line <= layout.header);
            }
            assert_eq!(layout.row_at(layout.header + layout.row / 2, 2), Some(2));
        }
    }
    #[test]
    fn text_and_data_open_in_editor_not_executed() {
        assert_eq!(
            open_action("/home/readme", b"# readme\nhello world"),
            OpenAs::Edit
        );
        assert_eq!(open_action("/home/data", b"{\"json\":true}"), OpenAs::Edit);
        assert_eq!(
            open_action("/home/photo.jpg", &[0xff, 0xd8, 0xff, 0xe0]),
            OpenAs::Edit
        ); // JPEG header
        assert_eq!(open_action("/home/empty", b""), OpenAs::Edit); // empty / unreadable
    }

    #[test]
    fn wasmobj_document_opens_in_editor() {
        let mut obj = wasmobj::mint(wasmobj::Tier::K4, 0);
        wasmobj::save(&mut obj, b"a saved document").unwrap();
        assert_eq!(open_action("/home/document.wasm", &obj), OpenAs::Edit);
    }

    #[test]
    fn executable_wasm_module_runs() {
        // A wasm module that is NOT a wasmobj document (no wob0 header) -> executable.
        let exe = b"\0asm\x01\x00\x00\x00";
        assert_eq!(open_action("/usr/bin/paint", exe), OpenAs::Run);
        assert_eq!(open_action("/usr/bin/ls", exe), OpenAs::RunTerminal);
    }
}

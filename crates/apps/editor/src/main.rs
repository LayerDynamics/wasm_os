//! Text editor (L3 / desktop compositor) — a real `wasm32-wasip1` canvas app.
//!
//! Opens the file named in `argv[1]` (or `/home/untitled.txt` when launched
//! directly), renders it with the wasmgfx font, edits via brokered keyboard
//! input (printable chars, Enter, Backspace, arrows), and saves with Ctrl+S. This
//! is the file manager's `.txt` association target.

use wasmgfx::{rgb, Color, DisplayList, FontMetrics, FontRole, Typography};
use wasmobj::wasi::{load_editable, save_editable, EditableDocument};
use wasmos_sys::{
    win_read_input, win_render, win_surface, FrameInfo, EV_FONT_METRICS, EV_KEY_DOWN, EV_VIEWPORT,
    KEY_BACKSPACE, KEY_DELETE, KEY_DOWN, KEY_END, KEY_ENTER, KEY_HOME, KEY_LEFT, KEY_RIGHT,
    KEY_TAB, KEY_UP,
};

const W: u32 = 540;
const H: u32 = 360;
const MOD_CTRL: u8 = 2;

const BG: Color = rgb(22, 25, 31);
const HEADER_BG: Color = rgb(40, 48, 65);
const FG: Color = rgb(222, 224, 228);
const CARET: Color = rgb(120, 200, 255);

struct Editor {
    path: String,
    lines: Vec<String>,
    row: usize,
    col: usize,
    scroll: usize,
    modified: bool,
    obj: Option<Vec<u8>>, // Some(bytes) when the file is a wasm object (FR-12)
}

impl Editor {
    fn load(path: String) -> Editor {
        // Decide if this is a wasmobj document. Guard against clobbering an
        // existing non-document .wasm (e.g. an executable guest): only a .wasm path
        // that DOES NOT EXIST yet becomes a new mintable document. An existing .wasm
        // that does not verify is treated as a plain file (obj=None → no mint on save).
        let document = load_editable(&path).unwrap_or(EditableDocument {
            content: Vec::new(),
            object: None,
            is_new: true,
        });
        let text = String::from_utf8_lossy(&document.content).into_owned();
        let obj = document.object;
        let mut lines: Vec<String> = text
            .split('\n')
            .map(|s| s.chars().filter(|c| (' '..='~').contains(c)).collect())
            .collect();
        if lines.is_empty() {
            lines.push(String::new());
        }
        Editor {
            path,
            lines,
            row: 0,
            col: 0,
            scroll: 0,
            modified: false,
            obj,
        }
    }

    fn save(&mut self) {
        let text = self.lines.join("\n");
        let ok = save_editable(&self.path, &mut self.obj, text.as_bytes()).is_ok();
        if ok {
            self.modified = false;
        }
    }

    fn insert(&mut self, c: char) {
        // ASCII printable only (the font + byte/char indexing assume it).
        if !(' '..='~').contains(&c) {
            return;
        }
        let line = &mut self.lines[self.row];
        let at = self.col.min(line.len());
        line.insert(at, c);
        self.col = at + 1;
        self.modified = true;
    }

    fn newline(&mut self) {
        let line = &mut self.lines[self.row];
        let rest = line.split_off(self.col.min(line.len()));
        self.lines.insert(self.row + 1, rest);
        self.row += 1;
        self.col = 0;
        self.modified = true;
    }

    fn backspace(&mut self) {
        if self.col > 0 {
            self.lines[self.row].remove(self.col - 1);
            self.col -= 1;
        } else if self.row > 0 {
            let cur = self.lines.remove(self.row);
            self.row -= 1;
            self.col = self.lines[self.row].len();
            self.lines[self.row].push_str(&cur);
        }
        self.modified = true;
    }

    fn delete_forward(&mut self) {
        let len = self.lines[self.row].len();
        if self.col < len {
            self.lines[self.row].remove(self.col); // erase the char under the cursor
        } else if self.row + 1 < self.lines.len() {
            let next = self.lines.remove(self.row + 1); // at line end: pull up the next line
            self.lines[self.row].push_str(&next);
        } else {
            return; // end of buffer: nothing to delete
        }
        self.modified = true;
    }

    fn move_cursor(&mut self, key: u32) {
        match key {
            KEY_LEFT => {
                if self.col > 0 {
                    self.col -= 1;
                } else if self.row > 0 {
                    self.row -= 1;
                    self.col = self.lines[self.row].len();
                }
            }
            KEY_RIGHT => {
                if self.col < self.lines[self.row].len() {
                    self.col += 1;
                } else if self.row + 1 < self.lines.len() {
                    self.row += 1;
                    self.col = 0;
                }
            }
            KEY_UP if self.row > 0 => {
                self.row -= 1;
                self.col = self.col.min(self.lines[self.row].len());
            }
            KEY_DOWN if self.row + 1 < self.lines.len() => {
                self.row += 1;
                self.col = self.col.min(self.lines[self.row].len());
            }
            _ => {}
        }
    }

    fn visual_rows(&self, columns: usize) -> Vec<(usize, usize, usize)> {
        let columns = columns.max(1);
        let mut rows = Vec::new();
        for (line, text) in self.lines.iter().enumerate() {
            for part in 0..=text.len() / columns {
                let start = part * columns;
                rows.push((line, start, (start + columns).min(text.len())));
            }
        }
        rows
    }

    fn cursor_visual(&self, columns: usize) -> usize {
        self.lines[..self.row]
            .iter()
            .map(|line| line.len() / columns.max(1) + 1)
            .sum::<usize>()
            + self.col / columns.max(1)
    }

    fn keep_cursor_visible(&mut self, layout: &Layout) {
        let cursor = self.cursor_visual(layout.columns);
        if cursor < self.scroll {
            self.scroll = cursor;
        } else if cursor >= self.scroll + layout.visible {
            self.scroll = cursor + 1 - layout.visible;
        }
    }

    fn draw(&self, width: u32, height: u32, typography: &Typography) -> DisplayList {
        let layout = Layout::new(width, height, typography.body);
        let mut list = DisplayList::new();
        list.clear(BG);
        list.fill_rect(0, 0, width as i32, layout.header, HEADER_BG);
        let title = format!("{}{}", if self.modified { "* " } else { "" }, self.path);
        let title: String = title.chars().take(layout.columns).collect();
        list.text(layout.margin, layout.margin, &title, FontRole::Body, FG);
        let visual = self.visual_rows(layout.columns);
        for (screen, &(row, start, end)) in visual
            .iter()
            .skip(self.scroll)
            .take(layout.visible)
            .enumerate()
        {
            let y = layout.header + screen as i32 * layout.line;
            list.text(
                layout.margin,
                y,
                &self.lines[row][start..end],
                FontRole::Body,
                FG,
            );
            if row == self.row && self.col / layout.columns == start / layout.columns {
                let x = layout.margin
                    + ((self.col - start) as f32 * typography.body.advance).round() as i32;
                list.fill_rect(
                    x,
                    y,
                    (typography.body.font_px / 12).max(1) as i32,
                    layout.line,
                    CARET,
                );
            }
        }
        list
    }
}

struct Layout {
    margin: i32,
    header: i32,
    line: i32,
    columns: usize,
    visible: usize,
}
impl Layout {
    fn new(width: u32, height: u32, font: FontMetrics) -> Self {
        let margin = (font.font_px / 2).max(2) as i32;
        let line = font.line_height.max(1) as i32;
        let header = line + margin * 2;
        let columns = ((width as i32 - margin * 2).max(1) as f32 / font.advance.max(1.0))
            .floor()
            .max(1.0) as usize;
        let visible = ((height as i32 - header).max(line) / line).max(1) as usize;
        Self {
            margin,
            header,
            line,
            columns,
            visible,
        }
    }
}

fn main() {
    let path = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "/home/untitled.txt".to_string());
    let surface = match win_surface(W, H) {
        Ok(id) => id,
        Err(_) => std::process::exit(1),
    };
    let mut ed = Editor::load(path);
    let (mut width, mut height, mut font_px) = (W, H, 14);
    let (mut body, mut heading) = (None, None);
    loop {
        let events = match win_read_input() {
            Ok(ev) => ev,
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
                continue;
            }
            if ev.kind != EV_KEY_DOWN {
                continue;
            }
            if ev.key == 's' as u32 && ev.mods & MOD_CTRL != 0 {
                ed.save();
                continue;
            }
            match ev.key {
                KEY_ENTER => ed.newline(),
                KEY_BACKSPACE => ed.backspace(),
                KEY_DELETE => ed.delete_forward(),
                KEY_LEFT | KEY_RIGHT | KEY_UP | KEY_DOWN => ed.move_cursor(ev.key),
                KEY_HOME => ed.col = 0,
                KEY_END => ed.col = ed.lines[ed.row].len(),
                KEY_TAB => {
                    for _ in 0..4 {
                        ed.insert(' ');
                    }
                }
                k if k < 0x100 => {
                    if let Some(c) = char::from_u32(k) {
                        ed.insert(c);
                    }
                }
                _ => {}
            }
        }
        if let (Some(body), Some(heading)) = (body, heading) {
            if body.font_px != font_px {
                continue;
            }
            let typography = Typography { body, heading };
            let layout = Layout::new(width, height, body);
            ed.keep_cursor_visible(&layout);
            let list = ed.draw(width, height, &typography);
            win_render(
                surface,
                list.bytes(),
                &FrameInfo {
                    width,
                    height,
                    current: ed.cursor_visual(layout.columns) as u32 + 1,
                    total: ed.visual_rows(layout.columns).len() as u32,
                    font_px,
                },
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn editor() -> Editor {
        Editor {
            path: "/home/test.txt".into(),
            lines: vec!["abcdefghijklmnop".into(), "second line".into()],
            row: 0,
            col: 16,
            scroll: 0,
            modified: true,
            obj: None,
        }
    }
    fn font() -> FontMetrics {
        FontMetrics {
            font_px: 14,
            advance: 8.4,
            line_height: 20,
            ascent: 14.0,
        }
    }
    #[test]
    fn soft_wrap_preserves_document_and_caret_across_resize() {
        let mut ed = editor();
        let original = ed.lines.clone();
        let narrow = Layout::new(80, 100, font());
        let wide = Layout::new(600, 300, font());
        assert!(ed.visual_rows(narrow.columns).len() > ed.visual_rows(wide.columns).len());
        ed.keep_cursor_visible(&narrow);
        ed.keep_cursor_visible(&wide);
        assert_eq!(ed.lines, original);
        assert_eq!((ed.row, ed.col), (0, 16));
        assert!(ed.modified);
        for columns in [1, 4, 8, 16, 80] {
            let rows = ed.visual_rows(columns);
            let (row, start, end) = rows[ed.cursor_visual(columns)];
            assert_eq!(row, ed.row);
            assert!(start <= ed.col && ed.col <= end);
        }
    }
    #[test]
    fn central_display_list_uses_metrics_and_safe_minimum_viewport() {
        let typography = Typography {
            body: font(),
            heading: font(),
        };
        let layout = Layout::new(1, 1, font());
        assert_eq!(layout.columns, 1);
        assert_eq!(layout.visible, 1);
        assert_eq!(&editor().draw(360, 300, &typography).bytes()[..4], b"WDR1");
    }
}

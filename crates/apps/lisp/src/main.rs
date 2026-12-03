//! Lisp — a code-runtime app: an interactive REPL for a complete
//! Scheme-like interpreter (`interp.rs`), running as a real `wasm32-wasip1` canvas
//! process. You type expressions at the `λ` prompt; the interpreter evaluates them
//! in a persistent environment (so `define`s accumulate across a session) and the
//! result + any `display` output print to a scrolling console. Keyboard is brokered
//! by the compositor (Input capability); pixels go through a canvas surface (Gpu).
//! This is "a runtime accessible in the browser" — write code, run it, see results.

mod interp;

use interp::{global_env, run, Env};
use wasmgfx::{rgb, Color, DisplayList, FontMetrics, FontRole, Typography};
use wasmos_sys::{
    win_read_input, win_render, win_surface, FrameInfo, EV_FONT_METRICS, EV_KEY_DOWN, EV_VIEWPORT,
    KEY_BACKSPACE, KEY_DELETE, KEY_DOWN, KEY_END, KEY_ENTER, KEY_HOME, KEY_LEFT, KEY_RIGHT, KEY_UP,
};

const W: u32 = 640;
const H: u32 = 440;

const BG: Color = rgb(16, 18, 24);
const TITLE_BG: Color = rgb(46, 34, 66);
const FG: Color = rgb(214, 217, 223);
const PROMPT: Color = rgb(126, 214, 142);
const ECHO: Color = rgb(150, 156, 168);
const ERR: Color = rgb(232, 120, 120);
const CURSOR: Color = rgb(126, 214, 142);

/// A console line + the colour it renders in.
struct Line {
    text: String,
    color: Color,
}

struct Repl {
    env: Env,
    lines: Vec<Line>,
    input: String,
    cursor: usize,
    history: Vec<String>,
    /// Position while browsing history with Up/Down (None = editing fresh input).
    hist_pos: Option<usize>,
}

impl Repl {
    fn new() -> Self {
        let mut r = Repl {
            env: global_env(),
            lines: Vec::new(),
            input: String::new(),
            cursor: 0,
            history: Vec::new(),
            hist_pos: None,
        };
        r.push(FG, "Lisp — a Scheme runtime in your browser.");
        r.push(
            ECHO,
            "Try: (define (fib n) (if (< n 2) n (+ (fib (- n 1)) (fib (- n 2)))))",
        );
        r.push(ECHO, "then: (fib 20)");
        r.push(FG, "");
        r
    }

    /// Retain logical output; the current OS metrics determine wrapping at draw.
    fn push(&mut self, color: Color, text: &str) {
        self.lines.push(Line {
            text: text.to_string(),
            color,
        });
    }

    /// Evaluate the current input line, appending the echo + result/output.
    fn submit(&mut self) {
        let src = std::mem::take(&mut self.input);
        self.cursor = 0;
        self.hist_pos = None;
        self.push(ECHO, &format!("\u{3bb} {src}"));
        if src.trim().is_empty() {
            return;
        }
        self.history.push(src.clone());
        match run(&src, &self.env) {
            Ok((value, output)) => {
                if !output.is_empty() {
                    for l in output.split('\n') {
                        self.push(FG, l);
                    }
                }
                let rendered = format!("{value}");
                if !rendered.is_empty() {
                    self.push(FG, &format!("=> {rendered}"));
                }
            }
            Err(e) => self.push(ERR, &format!("error: {e}")),
        }
        self.persist();
    }

    /// Save the session transcript to the VFS so a session is durable + inspectable
    /// (FR-30). Best-effort: silently skipped if the app lacks an FS grant.
    fn persist(&self) {
        let transcript: String = self
            .lines
            .iter()
            .map(|l| l.text.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        let _ = std::fs::write("/home/.lisp-session.txt", transcript);
    }

    fn recall_history(&mut self, back: bool) {
        if self.history.is_empty() {
            return;
        }
        let pos = match (self.hist_pos, back) {
            (None, true) => self.history.len() - 1,
            (None, false) => return,
            (Some(p), true) => p.saturating_sub(1),
            (Some(p), false) => {
                if p + 1 >= self.history.len() {
                    self.hist_pos = None;
                    self.input.clear();
                    self.cursor = 0;
                    return;
                }
                p + 1
            }
        };
        self.hist_pos = Some(pos);
        self.input = self.history[pos].clone();
        self.cursor = self.input.chars().count();
    }

    fn key(&mut self, code: u32) {
        match code {
            KEY_ENTER => self.submit(),
            KEY_BACKSPACE if self.cursor > 0 => {
                let idx = self.byte_at(self.cursor - 1);
                self.input.remove(idx);
                self.cursor -= 1;
            }
            KEY_DELETE => {
                let len = self.input.chars().count();
                if self.cursor < len {
                    let idx = self.byte_at(self.cursor);
                    self.input.remove(idx);
                }
            }
            KEY_LEFT => self.cursor = self.cursor.saturating_sub(1),
            KEY_RIGHT => self.cursor = (self.cursor + 1).min(self.input.chars().count()),
            KEY_HOME => self.cursor = 0,
            KEY_END => self.cursor = self.input.chars().count(),
            KEY_UP => self.recall_history(true),
            KEY_DOWN => self.recall_history(false),
            c if (0x20..0x100).contains(&c) => {
                if let Some(ch) = char::from_u32(c) {
                    let idx = self.byte_at(self.cursor);
                    self.input.insert(idx, ch);
                    self.cursor += 1;
                    self.hist_pos = None;
                }
            }
            _ => {}
        }
    }

    /// Byte offset of the `n`th character in the input (for insert/remove).
    fn byte_at(&self, n: usize) -> usize {
        self.input
            .char_indices()
            .nth(n)
            .map(|(i, _)| i)
            .unwrap_or(self.input.len())
    }

    fn draw(&self, width: u32, height: u32, typography: &Typography) -> DisplayList {
        let font = typography.body;
        let margin = (font.font_px / 2).max(2) as i32;
        let line_height = font.line_height.max(1) as i32;
        let title = line_height + margin * 2;
        let columns = typography.columns(width.saturating_sub((margin * 2) as u32), FontRole::Body);
        let available =
            ((height as i32 - title - margin).max(line_height) / line_height).max(1) as usize;
        let input = format!("λ {}", self.input);
        let input_rows = chunks(&input, columns);
        let cursor = (self.cursor + 2) / columns;
        let input_visible = input_rows.len().min((available / 2).max(1));
        let input_start = cursor
            .saturating_sub(input_visible - 1)
            .min(input_rows.len().saturating_sub(input_visible));
        let input_y = height as i32 - margin - input_visible as i32 * line_height;
        let output_visible = ((input_y - title).max(0) / line_height) as usize;
        let output: Vec<(String, Color)> = self
            .lines
            .iter()
            .flat_map(|line| {
                chunks(&line.text, columns)
                    .into_iter()
                    .map(|text| (text, line.color))
            })
            .collect();
        let mut list = DisplayList::new();
        list.clear(BG);
        list.fill_rect(0, 0, width as i32, title, TITLE_BG);
        list.text(margin, margin, "Lisp REPL", FontRole::Body, FG);
        for (row, (text, color)) in output
            .iter()
            .skip(output.len().saturating_sub(output_visible))
            .enumerate()
        {
            list.text(
                margin,
                title + row as i32 * line_height,
                text,
                FontRole::Body,
                *color,
            );
        }
        for (row, text) in input_rows
            .iter()
            .skip(input_start)
            .take(input_visible)
            .enumerate()
        {
            list.text(
                margin,
                input_y + row as i32 * line_height,
                text,
                FontRole::Body,
                PROMPT,
            );
        }
        let cx = margin + (((self.cursor + 2) % columns) as f32 * font.advance).round() as i32;
        let cy = input_y + cursor.saturating_sub(input_start) as i32 * line_height;
        list.fill_rect(cx, cy, font.advance.ceil() as i32, line_height, CURSOR);
        if let Some(ch) = input.chars().nth(self.cursor + 2) {
            list.text(cx, cy, &ch.to_string(), FontRole::Body, BG);
        }
        list
    }
}
/// Split without dropping indentation, spaces or Unicode scalar values.
fn chunks(text: &str, columns: usize) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let columns = columns.max(1);
    let mut output: Vec<String> = chars
        .chunks(columns)
        .map(|part| part.iter().collect())
        .collect();
    if chars.is_empty() || chars.len().is_multiple_of(columns) {
        output.push(String::new());
    }
    output
}

fn main() {
    let surface = match win_surface(W, H) {
        Ok(id) => id,
        Err(_) => std::process::exit(1),
    };
    let mut repl = Repl::new();
    let (mut width, mut height, mut font_px) = (W, H, 14);
    let (mut body, mut heading) = (None, None);
    loop {
        let events = match win_read_input() {
            Ok(ev) => ev,
            Err(_) => return,
        };
        let mut changed = false;
        for ev in &events {
            if ev.kind == EV_FONT_METRICS {
                let metrics = FontMetrics::from_wire(ev.mods, ev.x, ev.y, ev.key);
                if ev.button == 0 {
                    body = Some(metrics);
                } else if ev.button == 1 {
                    heading = Some(metrics);
                }
                changed = true;
            } else if ev.kind == EV_VIEWPORT && ev.y > 0 && ev.key > 0 {
                width = (ev.x as u32).clamp(1, 4096);
                height = (ev.y as u32).clamp(1, 4096);
                font_px = ev.key;
                changed = true;
            } else if ev.kind == EV_KEY_DOWN {
                repl.key(ev.key);
                changed = true;
            }
        }
        if let (Some(body), Some(heading)) = (body, heading) {
            if changed && body.font_px == font_px {
                let typography = Typography { body, heading };
                let list = repl.draw(width, height, &typography);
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
}
#[cfg(test)]
mod responsive_tests {
    use super::*;
    #[test]
    fn reflow_preserves_exact_logical_output_and_interpreter_state() {
        let mut repl = Repl::new();
        let source = "  long output with spaces and λ symbols";
        repl.push(FG, source);
        let original: Vec<_> = repl.lines.iter().map(|line| line.text.clone()).collect();
        assert_eq!(chunks(source, 8).concat(), source);
        assert!(chunks(source, 8).len() > chunks(source, 80).len());
        run("(define kept 37)", &repl.env).unwrap();
        let font = FontMetrics {
            font_px: 13,
            advance: 7.8,
            line_height: 19,
            ascent: 13.0,
        };
        let typography = Typography {
            body: font,
            heading: font,
        };
        repl.input = "(+ kept 5)".into();
        repl.cursor = 3;
        for width in [180, 390, 900] {
            assert_eq!(&repl.draw(width, 300, &typography).bytes()[..4], b"WDR1");
        }
        assert_eq!(run("kept", &repl.env).unwrap().0.to_string(), "37");
        assert_eq!((repl.input.as_str(), repl.cursor), ("(+ kept 5)", 3));
        assert_eq!(
            repl.lines
                .iter()
                .map(|line| line.text.clone())
                .collect::<Vec<_>>(),
            original
        );
    }
}

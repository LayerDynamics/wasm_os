//! Welcome — a guided intro to WASM_OS. A real `wasm32-wasip1` canvas process
//! that walks a new user through a few slides: what WASM_OS is, how it works, and how
//! to actually do things. Keyboard is brokered by the compositor (Input capability);
//! pixels go through a canvas surface (Gpu) — i.e. this help screen is itself a normal
//! OS app, the same kind it describes.
//!
//! Navigation: ← / → (or Space / Enter) step slides; Home / End jump to first / last;
//! clicking the left or right half of the window goes back / forward.

use wasmgfx::{rgb, Color, DisplayList, FontMetrics, FontRole, Typography};
use wasmos_sys::{
    win_read_input, win_render, win_surface, FrameInfo, EV_FONT_METRICS, EV_KEY_DOWN,
    EV_POINTER_DOWN, EV_VIEWPORT, KEY_END, KEY_ENTER, KEY_HOME, KEY_LEFT, KEY_RIGHT,
};

const W: u32 = 600;
const H: u32 = 440;

const BG: Color = rgb(18, 20, 28);
const TITLE_BG: Color = rgb(46, 34, 66);
const TITLE_FG: Color = rgb(224, 214, 246);
const HEADING: Color = rgb(150, 200, 255);
const BODY: Color = rgb(214, 217, 223);

/// One slide: a heading and its body lines (already sized to fit the window width).
struct Slide {
    heading: &'static str,
    body: &'static [&'static str],
}

const SLIDES: &[Slide] = &[
    Slide {
        heading: "Welcome to WASM_OS",
        body: &[
            "WASM_OS is an operating-system experiment that runs inside",
            "a browser tab.",
            "",
            "A Rust microkernel schedules wasm32-wasi programs, routes",
            "their blocking syscalls over a SharedArrayBuffer ring, and",
            "exposes a Unix-like userland. A TypeScript host connects the",
            "kernel to browser workers, storage, a terminal, and a",
            "windowed desktop.",
            "",
            "The desktop includes a shell, core utilities, a file manager,",
            "Paint, an editor, a Lisp REPL, a system monitor, a Welcome",
            "window.",
            "",
            "At startup, Welcome is the only open window. Terminal — sh",
            "is running behind its taskbar button.",
            "",
            "Use the \u{2190} and \u{2192} arrow keys (or Space) to read on.",
        ],
    },
    Slide {
        heading: "How it works",
        body: &[
            "The kernel runs in a Web Worker and speaks WASI, the same",
            "system interface Unix-like programs expect.",
            "",
            "Every app is its own WebAssembly program \u{2014} a real process",
            "with a PID, isolated in its own worker, talking to the kernel",
            "over a shared-memory ring buffer (no copying, no network).",
            "",
            "A compositor draws the windows; an in-memory filesystem keeps",
            "your files and persists them to your browser's storage.",
        ],
    },
    Slide {
        heading: "The desktop",
        body: &[
            "Click  \u{2630} Apps  at the bottom-left to launch a program.",
            "",
            "At startup, this guide is the only open window. Click the",
            "Terminal — sh button in the taskbar when you want the shell.",
            "",
            "Each app opens in its own window:",
            "  \u{2022} drag the title bar to move it",
            "  \u{2022} drag an edge or corner to resize it",
            "  \u{2022} the corner buttons minimize, maximize, and close it",
            "",
            "The taskbar lists every open window \u{2014} click one to bring it",
            "to the front. New windows tile into free space automatically.",
        ],
    },
    Slide {
        heading: "The terminal",
        body: &[
            "The Terminal runs a real shell (sh) as a normal process.",
            "",
            "Try typing:",
            "  ls        pwd        echo hello        env        ps",
            "  cat file        grep word file        wc        top",
            "",
            "Pipes and redirection work too:",
            "  echo hi | wc        echo hi > note.txt        cat note.txt",
            "",
            "If the shell ever exits, the terminal restarts it for you.",
        ],
    },
    Slide {
        heading: "The apps",
        body: &[
            "  Shell    \u{2014} run commands and combine core utilities",
            "  Editor   \u{2014} write and save text files (Ctrl+S)",
            "  Paint    \u{2014} draw with the mouse and save your canvas",
            "  Files    \u{2014} browse and open the filesystem",
            "  Monitor  \u{2014} watch running processes and kill them",
            "  Lisp     \u{2014} a live Scheme REPL: define, run, see results",
            "  Welcome  \u{2014} return to this guided tour",
            "  Linux    \u{2014} boots a real RISC-V Linux in a virtual machine",
            "",
            "Everything you create is saved in your browser and survives a",
            "reload. That's it \u{2014} open  \u{2630} Apps  and start exploring.",
        ],
    },
    Slide {
        heading: "The filesystem",
        body: &[
            "WASM_OS has a real Unix filesystem hierarchy you can explore:",
            "  /bin  /usr/bin   programs        /etc   system config",
            "  /home            your files      /tmp   scratch (cleared on reload)",
            "  /var/log         logs            /mnt  /media   mount points",
            "",
            "/proc and /dev are live \u{2014} generated by the kernel, not stored:",
            "  cat /proc/mounts   ·   cat /proc/<pid>/status   ·   mount",
            "  /dev/null  /dev/zero  /dev/urandom   are real device nodes",
            "",
            "Most of it persists in your browser across reloads.",
        ],
    },
];

/// Guest owns application state/layout; the OS owns fonts, metrics and drawing.
struct Deck {
    slide: usize,
    page: usize,
    width: u32,
    height: u32,
    font_px: u32,
}
struct Layout {
    margin: u32,
    header: u32,
    body_top: u32,
    line: u32,
    lines_per_page: usize,
}
impl Deck {
    fn layout(&self, typography: &Typography) -> Layout {
        let body = typography.metrics(FontRole::Body);
        let heading = typography.metrics(FontRole::Heading);
        let margin = (body.font_px * 9 / 10).max(8);
        let heading_lines = typography.wrap(
            &[SLIDES[self.slide].heading],
            self.width.saturating_sub(margin * 2),
            FontRole::Heading,
        );
        let mut header = body.line_height + margin;
        let mut body_top =
            header + margin + heading_lines.len() as u32 * heading.line_height + margin;
        if self.height < body_top + body.line_height * 2 + margin {
            // The OS titlebar still names the app. Reserve a short keyboard
            // viewport for readable content instead of a duplicate guest header.
            header = 0;
            body_top = margin / 2;
        }
        let lines_per_page = (self.height.saturating_sub(body_top + margin / 2)
            / body.line_height.max(1))
        .max(1) as usize;
        Layout {
            margin,
            header,
            body_top,
            line: body.line_height,
            lines_per_page,
        }
    }
    fn lines(&self, typography: &Typography) -> Vec<String> {
        // Source prose was manually split for the old fixed framebuffer. Rejoin
        // each paragraph before wrapping with the canonical OS font advance.
        let mut paragraphs = Vec::new();
        let mut paragraph = String::new();
        for line in SLIDES[self.slide].body {
            if line.is_empty() || line.starts_with("  ") {
                if !paragraph.is_empty() {
                    paragraphs.push(std::mem::take(&mut paragraph));
                }
                paragraphs.push((*line).to_string());
            } else {
                if !paragraph.is_empty() {
                    paragraph.push(' ');
                }
                paragraph.push_str(line);
            }
        }
        if !paragraph.is_empty() {
            paragraphs.push(paragraph);
        }
        let refs: Vec<&str> = paragraphs.iter().map(String::as_str).collect();
        typography.wrap(
            &refs,
            self.width
                .saturating_sub(self.layout(typography).margin * 2),
            FontRole::Body,
        )
    }
    fn pages(&self, typography: &Typography) -> usize {
        self.lines(typography)
            .len()
            .div_ceil(self.layout(typography).lines_per_page)
            .max(1)
    }
    fn key(&mut self, code: u32, typography: &Typography) -> bool {
        let before = (self.slide, self.page);
        match code {
            KEY_LEFT => {
                if self.page > 0 {
                    self.page -= 1;
                } else if self.slide > 0 {
                    self.slide -= 1;
                    self.page = self.pages(typography) - 1;
                }
            }
            KEY_RIGHT | KEY_ENTER | 0x20 => {
                if self.page + 1 < self.pages(typography) {
                    self.page += 1;
                } else if self.slide + 1 < SLIDES.len() {
                    self.slide += 1;
                    self.page = 0;
                }
            }
            KEY_HOME => {
                self.slide = 0;
                self.page = 0;
            }
            KEY_END => {
                self.slide = SLIDES.len() - 1;
                self.page = self.pages(typography) - 1;
            }
            _ => {}
        }
        before != (self.slide, self.page)
    }
    fn draw(&self, typography: &Typography) -> DisplayList {
        let layout = self.layout(typography);
        let margin = layout.margin as i32;
        let mut list = DisplayList::new();
        list.clear(BG);
        if layout.header > 0 {
            list.fill_rect(0, 0, self.width as i32, layout.header as i32, TITLE_BG);
            list.text(margin, margin / 2, "WASM_OS", FontRole::Body, TITLE_FG);
            let heading = typography.wrap(
                &[SLIDES[self.slide].heading],
                self.width.saturating_sub(layout.margin * 2),
                FontRole::Heading,
            );
            for (i, line) in heading.iter().enumerate() {
                list.text(
                    margin,
                    (layout.header + layout.margin + i as u32 * typography.heading.line_height)
                        as i32,
                    line,
                    FontRole::Heading,
                    HEADING,
                );
            }
        }
        for (i, line) in self
            .lines(typography)
            .iter()
            .skip(self.page * layout.lines_per_page)
            .take(layout.lines_per_page)
            .enumerate()
        {
            list.text(
                margin,
                (layout.body_top + i as u32 * layout.line) as i32,
                line,
                FontRole::Body,
                BODY,
            );
        }
        list
    }
    fn present(&self, surface: u32, typography: &Typography) {
        let list = self.draw(typography);
        win_render(
            surface,
            list.bytes(),
            &FrameInfo {
                width: self.width,
                height: self.height,
                current: (self.page + 1) as u32,
                total: self.pages(typography) as u32,
                font_px: self.font_px,
            },
        );
    }
}
fn main() {
    let surface = match win_surface(W, H) {
        Ok(id) => id,
        Err(_) => std::process::exit(1),
    };
    let mut deck = Deck {
        slide: 0,
        page: 0,
        width: W,
        height: H,
        font_px: 14,
    };
    let (mut body, mut heading) = (None, None);
    loop {
        let events = match win_read_input() {
            Ok(events) => events,
            Err(_) => return,
        };
        let mut changed = false;
        for ev in events {
            if ev.kind == EV_FONT_METRICS {
                let metrics = FontMetrics::from_wire(ev.mods, ev.x, ev.y, ev.key);
                if ev.button == 0 {
                    body = Some(metrics);
                } else if ev.button == 1 {
                    heading = Some(metrics);
                }
                changed = true;
            } else if ev.kind == EV_VIEWPORT && ev.y > 0 && ev.key > 0 {
                deck.width = (ev.x as u32).clamp(1, 4096);
                deck.height = (ev.y as u32).clamp(1, 4096);
                deck.font_px = ev.key;
                changed = true;
            } else if let (Some(body), Some(heading)) = (body, heading) {
                let typography = Typography { body, heading };
                if ev.kind == EV_KEY_DOWN {
                    deck.key(ev.key, &typography);
                    changed = true; // acknowledge every delivered named key with a present
                } else if ev.kind == EV_POINTER_DOWN {
                    changed |= deck.key(
                        if (ev.x as u32) < deck.width / 2 {
                            KEY_LEFT
                        } else {
                            KEY_RIGHT
                        },
                        &typography,
                    );
                }
            }
        }
        if let (Some(body), Some(heading)) = (body, heading) {
            if changed && body.font_px == deck.font_px {
                let typography = Typography { body, heading };
                deck.page = deck.page.min(deck.pages(&typography) - 1);
                deck.present(surface, &typography);
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn typography(font_px: u32) -> Typography {
        let body = FontMetrics {
            font_px,
            advance: font_px as f32 * 0.6,
            line_height: (font_px as f32 * 1.4).ceil() as u32,
            ascent: font_px as f32,
        };
        Typography {
            body,
            heading: FontMetrics {
                font_px: font_px * 5 / 4,
                advance: body.advance * 1.25,
                line_height: body.line_height * 5 / 4,
                ascent: body.ascent * 1.25,
            },
        }
    }
    #[test]
    fn os_metrics_reflow_prose_and_control_real_pagination() {
        let narrow = typography(13);
        let wide = typography(16);
        let mut deck = Deck {
            slide: 0,
            page: 0,
            width: 360,
            height: 400,
            font_px: 13,
        };
        let lines = deck.lines(&narrow).len();
        deck.width = 900;
        deck.height = 600;
        deck.font_px = 16;
        assert!(deck.lines(&wide).len() < lines);
        for _ in 0..200 {
            if !deck.key(KEY_RIGHT, &wide) {
                break;
            }
        }
        assert_eq!(deck.slide, SLIDES.len() - 1);
        assert_eq!(deck.page, deck.pages(&wide) - 1);
        deck.key(KEY_HOME, &wide);
        assert_eq!((deck.slide, deck.page), (0, 0));
        assert_eq!(&deck.draw(&wide).bytes()[..4], b"WDR1");
    }
}

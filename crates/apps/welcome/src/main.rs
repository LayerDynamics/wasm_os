//! Welcome — a guided intro to WASM_OS. A real `wasm32-wasip1` canvas process
//! that walks a new user through a few slides: what WASM_OS is, how it works, and how
//! to actually do things. Keyboard is brokered by the compositor (Input capability);
//! pixels go through a canvas surface (Gpu) — i.e. this help screen is itself a normal
//! OS app, the same kind it describes.
//!
//! Navigation: ← / → (or Space / Enter) step slides; Home / End jump to first / last;
//! clicking the left or right half of the window goes back / forward.

use wasmgfx::{rgb, Color, Framebuffer, GLYPH_H, GLYPH_W};
use wasmos_sys::{
    win_present, win_read_input, win_surface, EV_KEY_DOWN, EV_POINTER_DOWN, EV_VIEWPORT, KEY_END,
    KEY_ENTER, KEY_HOME, KEY_LEFT, KEY_RIGHT,
};

const W: u32 = 600;
const H: u32 = 440;
const MARGIN: i32 = 18;

const BG: Color = rgb(18, 20, 28);
const TITLE_BG: Color = rgb(46, 34, 66);
const TITLE_FG: Color = rgb(224, 214, 246);
const HEADING: Color = rgb(150, 200, 255);
const BODY: Color = rgb(214, 217, 223);
const DIM: Color = rgb(140, 146, 158);
const FOOTER_BG: Color = rgb(24, 27, 36);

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

// The backing surface stays fixed; the guest reflows into its visible CSS width.
const BODY_TOP: i32 = 118;
const BODY_LINE_H: i32 = 22;
const LINES_PER_PAGE: usize = 13;

fn wrap_lines(lines: &[&str], columns: usize) -> Vec<String> {
    let mut output = Vec::new();
    for line in lines {
        if line.is_empty() {
            output.push(String::new());
            continue;
        }
        let mut current = String::new();
        for word in line.split_whitespace() {
            if !current.is_empty() && current.chars().count() + 1 + word.chars().count() > columns {
                output.push(std::mem::take(&mut current));
            }
            if !current.is_empty() {
                current.push(' ');
            }
            for ch in word.chars() {
                if current.chars().count() == columns {
                    output.push(std::mem::take(&mut current));
                }
                current.push(ch);
            }
        }
        if !current.is_empty() {
            output.push(current);
        }
    }
    output
}

fn large_text(fb: &mut Framebuffer, x: i32, y: i32, text: &str, color: Color) {
    let mut glyph = Framebuffer::new(GLYPH_W, GLYPH_H);
    for (i, ch) in text.chars().enumerate() {
        glyph.clear([0, 0, 0, 0]);
        glyph.glyph(0, 0, ch, color);
        for gy in 0..GLYPH_H {
            for gx in 0..GLYPH_W {
                let index = ((gy * GLYPH_W + gx) * 4) as usize;
                if glyph.buf[index + 3] != 0 {
                    fb.fill_rect(
                        x + i as i32 * 16 + gx as i32 * 2,
                        y + gy as i32 * 2,
                        2,
                        2,
                        color,
                    );
                }
            }
        }
    }
}

struct Deck {
    slide: usize,
    page: usize,
    width: u32,
}
impl Deck {
    fn lines(&self) -> Vec<String> {
        wrap_lines(
            SLIDES[self.slide].body,
            ((self.width as i32 - MARGIN * 2) / 16).max(1) as usize,
        )
    }
    fn pages(&self) -> usize {
        self.lines().len().div_ceil(LINES_PER_PAGE).max(1)
    }
    fn next(&mut self) {
        if self.page + 1 < self.pages() {
            self.page += 1;
        } else if self.slide + 1 < SLIDES.len() {
            self.slide += 1;
            self.page = 0;
        }
    }
    fn prev(&mut self) {
        if self.page > 0 {
            self.page -= 1;
        } else if self.slide > 0 {
            self.slide -= 1;
            self.page = self.pages() - 1;
        }
    }
    fn key(&mut self, code: u32) -> bool {
        let before = (self.slide, self.page);
        match code {
            KEY_LEFT => self.prev(),
            KEY_RIGHT | KEY_ENTER | 0x20 => self.next(),
            KEY_HOME => {
                self.slide = 0;
                self.page = 0;
            }
            KEY_END => {
                self.slide = SLIDES.len() - 1;
                self.page = self.pages() - 1;
            }
            _ => {}
        }
        (self.slide, self.page) != before
    }
    fn click(&mut self, x: i32) -> bool {
        self.key(if x < self.width as i32 / 2 {
            KEY_LEFT
        } else {
            KEY_RIGHT
        })
    }
    fn draw(&self, fb: &mut Framebuffer) {
        fb.clear(BG);
        let width = self.width as i32;
        fb.fill_rect(0, 0, width, 36, TITLE_BG);
        large_text(fb, MARGIN, 10, "WASM_OS", TITLE_FG);
        let counter = format!("{} / {}", self.slide + 1, SLIDES.len());
        fb.text(
            width - MARGIN - counter.len() as i32 * 8,
            14,
            &counter,
            TITLE_FG,
        );
        let heading = wrap_lines(
            &[SLIDES[self.slide].heading],
            ((width - MARGIN * 2) / 16).max(1) as usize,
        );
        for (i, line) in heading.iter().take(3).enumerate() {
            large_text(fb, MARGIN, 48 + i as i32 * BODY_LINE_H, line, HEADING);
        }
        let lines = self.lines();
        for (i, line) in lines
            .iter()
            .skip(self.page * LINES_PER_PAGE)
            .take(LINES_PER_PAGE)
            .enumerate()
        {
            large_text(fb, MARGIN, BODY_TOP + i as i32 * BODY_LINE_H, line, BODY);
        }
        let footer_y = H as i32 - 26;
        fb.fill_rect(0, footer_y, width, 26, FOOTER_BG);
        let hint = format!(
            "Page {:>2} / {:<2} ·  Previous / Next",
            self.page + 1,
            self.pages()
        );
        fb.text(MARGIN, footer_y + 9, &hint, DIM);
    }
}

fn main() {
    let surface = match win_surface(W, H) {
        Ok(id) => id,
        Err(_) => std::process::exit(1),
    };
    let mut fb = Framebuffer::new(W, H);
    let mut deck = Deck {
        slide: 0,
        page: 0,
        width: W,
    };
    deck.draw(&mut fb);
    win_present(surface, fb.bytes());
    loop {
        let events = match win_read_input() {
            Ok(ev) => ev,
            Err(_) => return,
        };
        let mut changed = false;
        let mut received_key = false;
        for ev in &events {
            if ev.kind == EV_KEY_DOWN {
                received_key = true;
                changed |= deck.key(ev.key);
            } else if ev.kind == EV_POINTER_DOWN {
                changed |= deck.click(ev.x as i32);
            } else if ev.kind == EV_VIEWPORT {
                let width = u32::from(ev.x).clamp(160, W);
                if width != deck.width {
                    deck.width = width;
                    deck.page = 0;
                    changed = true;
                }
            }
        }
        if changed || received_key {
            deck.draw(&mut fb);
            win_present(surface, fb.bytes());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn narrow_text_stays_inside_the_viewport_and_all_pages_are_reachable() {
        let mut deck = Deck {
            slide: 0,
            page: 0,
            width: 334,
        };
        for width in [160, 334, 358, 600] {
            let columns = ((width - MARGIN * 2) / 16) as usize;
            for slide in 0..SLIDES.len() {
                let sample = Deck {
                    slide,
                    page: 0,
                    width: width as u32,
                };
                assert!(sample
                    .lines()
                    .iter()
                    .all(|line| line.chars().count() <= columns));
            }
        }
        let mut steps = 0;
        while (deck.slide, deck.page) != (SLIDES.len() - 1, deck.pages() - 1) {
            deck.next();
            steps += 1;
            assert!(steps < 100);
        }
        assert!(steps > SLIDES.len());
        deck.key(KEY_HOME);
        assert_eq!((deck.slide, deck.page), (0, 0));
    }
}

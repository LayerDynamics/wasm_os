//! System Monitor (L3 / system monitor, FR-33 + FR-8) — a real `wasm32-wasip1` process.
//!
//! Draws the live process table to a canvas surface (read from the `proc_list`
//! syscall) and acts on the process selected with the mouse or keyboard. The
//! visible controls spell out the same shortcuts:
//!   Kill [K] → SIGKILL   Terminate [T] → SIGTERM   Raise priority [R] → +1 priority
//! Process control uses the Signal capability, which the launcher delegates (the
//! graphical sibling of the `kill`/`renice` coreutils). It refreshes the table on
//! every input event, so interacting shows current state. Action results are shown
//! in the header, and init (pid 1) is protected — the monitor refuses to signal it.

use wasmgfx::{rgb, Color, DisplayList, FontMetrics, FontRole};
use wasmos_sys::{
    kill, proc_list, set_priority, win_read_input, win_render, win_surface, FrameInfo, ProcInfo,
    ProcState, EV_FONT_METRICS, EV_KEY_DOWN, EV_POINTER_DOWN, EV_POINTER_MOVE, EV_VIEWPORT,
    KEY_DOWN, KEY_UP, SIGKILL, SIGTERM,
};

const W: u32 = 520;
const H: u32 = 360;
const BG: Color = rgb(18, 20, 26);
const HEADER_BG: Color = rgb(34, 40, 56);
const COLHDR_BG: Color = rgb(28, 32, 44);
const FG: Color = rgb(214, 217, 223);
const DIM: Color = rgb(140, 146, 158);
const SEL_BG: Color = rgb(43, 108, 176);
const RUN_FG: Color = rgb(120, 210, 140); // running/ready
const ZOMBIE_FG: Color = rgb(210, 120, 120);

const KEY_K: u32 = 'k' as u32;
const KEY_T: u32 = 't' as u32;
const KEY_R: u32 = 'r' as u32;

struct State {
    procs: Vec<ProcInfo>,
    selected: usize,
    scroll: usize,
    status: String,
}

impl State {
    fn refresh(&mut self) {
        let prev_pid = self.procs.get(self.selected).map(|p| p.pid);
        self.procs = proc_list();
        self.procs.sort_by_key(|p| p.pid);
        // Keep the selection pinned to the same pid across refreshes when possible.
        if let Some(pid) = prev_pid {
            if let Some(i) = self.procs.iter().position(|p| p.pid == pid) {
                self.selected = i;
            }
        }
        if self.selected >= self.procs.len() {
            self.selected = self.procs.len().saturating_sub(1);
        }
    }

    fn selected_pid(&self) -> Option<u32> {
        self.procs.get(self.selected).map(|p| p.pid)
    }

    /// Index of the first process that can actually be signalled (i.e. not init,
    /// pid 1, which is protected). Used to seed the selection so k/t/r act on a real
    /// target out of the box instead of silently no-op'ing on init.
    fn first_killable(&self) -> usize {
        self.procs.iter().position(|p| p.pid != 1).unwrap_or(0)
    }
}

fn state_color(s: ProcState) -> Color {
    match s {
        ProcState::Running | ProcState::Ready => RUN_FG,
        ProcState::Zombie => ZOMBIE_FG,
        _ => DIM,
    }
}

struct Layout {
    width: i32,
    height: i32,
    margin: i32,
    line: i32,
    action_y: i32,
    action_h: i32,
    action_w: i32,
    status_y: i32,
    top: i32,
    row: i32,
    compact: bool,
    advance: f32,
}
impl Layout {
    fn new(width: u32, height: u32, font: FontMetrics, dpr: f32) -> Self {
        let margin = (font.font_px / 2).max(2) as i32;
        let line = font.line_height.max(1) as i32;
        let action_y = line + margin * 2;
        let action_h = (line + margin * 2).max((44.0 * dpr).round() as i32);
        let action_w = ((width as i32 - margin * 4) / 3).max(1);
        let status_y = action_y + action_h + margin;
        let compact = width as f32 / font.advance.max(1.0) < 64.0;
        let top = status_y + line * 2 + margin;
        let row = line * if compact { 2 } else { 1 } + margin * 2;
        Self {
            width: width as i32,
            height: height as i32,
            margin,
            line,
            action_y,
            action_h,
            action_w,
            status_y,
            top,
            row,
            compact,
            advance: font.advance.max(1.0),
        }
    }
    fn visible(&self) -> usize {
        ((self.height - self.top).max(self.row) / self.row).max(1) as usize
    }
    fn action_at(&self, x: i32, y: i32) -> Option<Action> {
        if !(self.action_y..self.action_y + self.action_h).contains(&y) {
            return None;
        }
        for index in 0..3 {
            let left = self.margin + index * (self.action_w + self.margin);
            if (left..left + self.action_w).contains(&x) {
                return Some(match index {
                    0 => Action::Kill,
                    1 => Action::Term,
                    _ => Action::Renice,
                });
            }
        }
        None
    }
    fn row_at(&self, y: i32, scroll: usize) -> Option<usize> {
        (y >= self.top && y < self.height).then(|| scroll + ((y - self.top) / self.row) as usize)
    }
    fn fit(&self, text: &str) -> String {
        text.chars()
            .take(
                ((self.width - self.margin * 2).max(1) as f32 / self.advance)
                    .floor()
                    .max(1.0) as usize,
            )
            .collect()
    }
}
fn draw(st: &State, layout: &Layout) -> DisplayList {
    let mut list = DisplayList::new();
    list.clear(BG);
    list.fill_rect(0, 0, layout.width, layout.top, HEADER_BG);
    list.text(
        layout.margin,
        layout.margin,
        &layout.fit(&format!("Monitor · {} processes", st.procs.len())),
        FontRole::Body,
        FG,
    );
    for (i, label, color) in [
        (0, "Kill [K]", rgb(120, 55, 62)),
        (1, "Term [T]", rgb(105, 82, 48)),
        (2, "Priority [R]", rgb(48, 86, 112)),
    ] {
        let x = layout.margin + i * (layout.action_w + layout.margin);
        list.fill_rect(x, layout.action_y, layout.action_w, layout.action_h, color);
        let columns = ((layout.action_w - layout.margin * 2).max(1) as f32 / layout.advance)
            .floor()
            .max(1.0) as usize;
        list.text(
            x + layout.margin,
            layout.action_y + layout.margin,
            &label.chars().take(columns).collect::<String>(),
            FontRole::Body,
            FG,
        );
    }
    list.text(
        layout.margin,
        layout.status_y,
        &layout.fit(&st.status),
        FontRole::Body,
        DIM,
    );
    list.text(
        layout.margin,
        layout.status_y + layout.line,
        if layout.compact {
            "PID / process · CPU / memory"
        } else {
            "PID   PRI STATE   CPU   MEM(KB)  NAME"
        },
        FontRole::Body,
        DIM,
    );
    for (screen, p) in st
        .procs
        .iter()
        .skip(st.scroll)
        .take(layout.visible())
        .enumerate()
    {
        let y = layout.top + screen as i32 * layout.row;
        list.fill_rect(
            0,
            y,
            layout.width,
            layout.row,
            if st.scroll + screen == st.selected {
                SEL_BG
            } else {
                COLHDR_BG
            },
        );
        list.fill_rect(
            layout.margin,
            y + layout.margin,
            (layout.margin / 2).max(2),
            layout.line,
            state_color(p.state),
        );
        let x = layout.margin * 2;
        if layout.compact {
            list.text(
                x,
                y + layout.margin,
                &layout.fit(&format!("{}  {}  {}", p.pid, p.name, p.state.label())),
                FontRole::Body,
                FG,
            );
            list.text(
                x,
                y + layout.margin + layout.line,
                &layout.fit(&format!(
                    "pri {} · cpu {} · {} KiB",
                    p.priority,
                    p.cpu_ticks,
                    p.mem_bytes / 1024
                )),
                FontRole::Body,
                FG,
            );
        } else {
            list.text(
                x,
                y + layout.margin,
                &layout.fit(&format!(
                    "{:>4} {:>3} {:<6} {:>5} {:>7}  {}",
                    p.pid,
                    p.priority,
                    p.state.label(),
                    p.cpu_ticks,
                    p.mem_bytes / 1024,
                    p.name
                )),
                FontRole::Body,
                FG,
            );
        }
    }
    list
}

/// Act on the selected process. init (pid 1) is protected.
fn act(st: &mut State, sig_or_renice: Action) {
    let Some(pid) = st.selected_pid() else {
        st.status = "No process selected".to_string();
        return;
    };
    if pid == 1 {
        st.status = "PID 1 is protected".to_string();
        return; // never signal init
    }
    match sig_or_renice {
        Action::Kill => {
            st.status = action_status("Killed", pid, kill(pid, SIGKILL));
        }
        Action::Term => {
            st.status = action_status("Terminate sent to", pid, kill(pid, SIGTERM));
        }
        Action::Renice => {
            let cur = st.procs.get(st.selected).map(|p| p.priority).unwrap_or(5);
            st.status = action_status(
                "Raised priority for",
                pid,
                set_priority(pid, cur.saturating_add(1)),
            );
        }
    }
}

fn action_status(action: &str, pid: u32, errno: u16) -> String {
    if errno == 0 {
        format!("{action} {pid}")
    } else {
        format!("{action} {pid} failed (errno {errno})")
    }
}

enum Action {
    Kill,
    Term,
    Renice,
}

fn main() {
    let surface = match win_surface(W, H) {
        Ok(id) => id,
        Err(_) => std::process::exit(1),
    };
    let mut st = State {
        procs: Vec::new(),
        selected: 0,
        scroll: 0,
        status: "Select a process".into(),
    };
    st.refresh();
    st.selected = st.first_killable();
    let (mut width, mut height, mut font_px, mut dpr) = (W, H, 14, 1.0);
    let (mut body, mut heading) = (None, None);
    loop {
        let events = match win_read_input() {
            Ok(ev) => ev,
            Err(_) => return,
        };
        st.refresh();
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
                continue;
            }
            let Some(font) = body else { continue };
            let layout = Layout::new(width, height, font, dpr);
            match ev.kind {
                EV_POINTER_MOVE | EV_POINTER_DOWN => {
                    if ev.kind == EV_POINTER_DOWN {
                        if let Some(action) = layout.action_at(ev.x as i32, ev.y as i32) {
                            act(&mut st, action);
                            continue;
                        }
                    }
                    if let Some(row) = layout.row_at(ev.y as i32, st.scroll) {
                        if let Some(p) = st.procs.get(row) {
                            st.selected = row;
                            st.status = format!("Selected PID {} ({})", p.pid, p.name);
                        }
                    }
                }
                EV_KEY_DOWN => match ev.key {
                    KEY_DOWN if st.selected + 1 < st.procs.len() => st.selected += 1,
                    KEY_UP => st.selected = st.selected.saturating_sub(1),
                    KEY_K => act(&mut st, Action::Kill),
                    KEY_T => act(&mut st, Action::Term),
                    KEY_R => act(&mut st, Action::Renice),
                    _ => {}
                },
                _ => {}
            }
        }
        st.refresh();
        if let (Some(body), Some(_heading)) = (body, heading) {
            if body.font_px != font_px {
                continue;
            }
            let layout = Layout::new(width, height, body, dpr);
            if st.selected < st.scroll {
                st.scroll = st.selected
            } else if st.selected >= st.scroll + layout.visible() {
                st.scroll = st.selected + 1 - layout.visible()
            }
            let list = draw(&st, &layout);
            win_render(
                surface,
                list.bytes(),
                &FrameInfo {
                    width,
                    height,
                    current: st.selected as u32 + 1,
                    total: st.procs.len() as u32,
                    font_px,
                },
            );
        }
    }
}
#[cfg(test)]
mod responsive_tests {
    use super::*;
    #[test]
    fn measured_controls_and_selected_rows_fit_resize() {
        let font = FontMetrics {
            font_px: 26,
            advance: 15.6,
            line_height: 37,
            ascent: 26.0,
        };
        for width in [360, 780, 1800] {
            let l = Layout::new(width, 700, font, 2.0);
            assert!(l.action_h >= 88);
            assert!(l.visible() >= 1);
            assert!(matches!(
                l.action_at(l.margin + l.action_w / 2, l.action_y + 10),
                Some(Action::Kill)
            ));
            assert!(matches!(
                l.action_at(
                    l.margin + 2 * (l.action_w + l.margin) + l.action_w / 2,
                    l.action_y + 10
                ),
                Some(Action::Renice)
            ));
            assert_eq!(l.row_at(l.top + l.row / 2, 3), Some(3));
            assert!(
                l.fit("a long status containing an actual selected PID")
                    .chars()
                    .count() as f32
                    * l.advance
                    <= width as f32
            );
        }
    }
}

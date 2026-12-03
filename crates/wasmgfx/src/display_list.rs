//! WDR1 display-list serializer; all text goes to the OS-owned renderer/font.
use crate::{Color, FontRole};
pub struct DisplayList {
    bytes: Vec<u8>,
}
impl Default for DisplayList {
    fn default() -> Self {
        Self::new()
    }
}
impl DisplayList {
    pub fn new() -> Self {
        Self {
            bytes: b"WDR1".to_vec(),
        }
    }
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }
    fn i32(&mut self, v: i32) {
        self.bytes.extend_from_slice(&v.to_le_bytes());
    }
    fn u32(&mut self, v: u32) {
        self.bytes.extend_from_slice(&v.to_le_bytes());
    }
    pub fn clear(&mut self, color: Color) {
        self.bytes.push(0);
        self.bytes.extend_from_slice(&color);
    }
    pub fn fill_rect(&mut self, x: i32, y: i32, w: i32, h: i32, color: Color) {
        self.bytes.push(1);
        for n in [x, y, w, h] {
            self.i32(n);
        }
        self.bytes.extend_from_slice(&color);
    }
    pub fn stroke_rect(&mut self, x: i32, y: i32, w: i32, h: i32, line_width: u16, color: Color) {
        self.bytes.push(2);
        for n in [x, y, w, h] {
            self.i32(n);
        }
        self.bytes.extend_from_slice(&line_width.to_le_bytes());
        self.bytes.extend_from_slice(&color);
    }
    pub fn text(&mut self, x: i32, y: i32, text: &str, role: FontRole, color: Color) {
        self.bytes.extend_from_slice(&[3, role as u8]);
        self.i32(x);
        self.i32(y);
        self.bytes.extend_from_slice(&color);
        self.u32(text.len() as u32);
        self.bytes.extend_from_slice(text.as_bytes());
    }
    pub fn line(&mut self, x1: i32, y1: i32, x2: i32, y2: i32, line_width: u16, color: Color) {
        self.bytes.push(4);
        for n in [x1, y1, x2, y2] {
            self.i32(n);
        }
        self.bytes.extend_from_slice(&line_width.to_le_bytes());
        self.bytes.extend_from_slice(&color);
    }
    pub fn image(
        &mut self,
        x: i32,
        y: i32,
        source: (u32, u32),
        destination: (u32, u32),
        rgba: &[u8],
    ) {
        self.bytes.push(5);
        self.i32(x);
        self.i32(y);
        for n in [
            source.0,
            source.1,
            destination.0,
            destination.1,
            rgba.len() as u32,
        ] {
            self.u32(n);
        }
        self.bytes.extend_from_slice(rgba);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn text_is_an_os_font_role_and_inline_utf8_command() {
        let mut list = DisplayList::new();
        list.text(2, 3, "λ", FontRole::Body, [1, 2, 3, 255]);
        assert_eq!(&list.bytes()[..6], b"WDR1\x03\x00");
        assert_eq!(&list.bytes()[18..22], &2u32.to_le_bytes());
        assert_eq!(&list.bytes()[22..], "λ".as_bytes());
    }
}

//! Canonical OS-supplied font metrics and layout. Guests never load font files or
//! rasterize glyphs: they emit display lists for the single compositor renderer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum FontRole {
    Body = 0,
    Heading = 1,
}
#[derive(Clone, Copy, Debug)]
pub struct FontMetrics {
    pub font_px: u32,
    pub advance: f32,
    pub line_height: u32,
    pub ascent: f32,
}
impl FontMetrics {
    pub fn from_wire(font_px: u8, advance: u16, line_height: u16, ascent: u32) -> Self {
        Self {
            font_px: font_px as u32,
            advance: advance as f32 / 64.0,
            line_height: (line_height as f32 / 64.0).ceil() as u32,
            ascent: ascent as f32 / 64.0,
        }
    }
}
pub struct Typography {
    pub body: FontMetrics,
    pub heading: FontMetrics,
}
impl Typography {
    pub fn metrics(&self, role: FontRole) -> FontMetrics {
        match role {
            FontRole::Body => self.body,
            FontRole::Heading => self.heading,
        }
    }
    pub fn columns(&self, width: u32, role: FontRole) -> usize {
        (width as f32 / self.metrics(role).advance.max(1.0))
            .floor()
            .max(1.0) as usize
    }
    pub fn wrap(&self, lines: &[&str], width: u32, role: FontRole) -> Vec<String> {
        let columns = self.columns(width, role);
        let mut output = Vec::new();
        for line in lines {
            if line.is_empty() {
                output.push(String::new());
                continue;
            }
            let mut current = String::new();
            for word in line.split_whitespace() {
                if !current.is_empty()
                    && current.chars().count() + 1 + word.chars().count() > columns
                {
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
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wire_metrics_drive_columns_and_wrapping_without_a_font_parser() {
        let body = FontMetrics::from_wire(13, 499, 1165, 800);
        assert_eq!(body.line_height, 19);
        let typography = Typography {
            body,
            heading: body,
        };
        let source = ["A real kernel schedules independent processes in your browser."];
        assert!(
            typography.wrap(&source, 250, FontRole::Body).len()
                > typography.wrap(&source, 700, FontRole::Body).len()
        );
    }
}

# Bundled scalable font

JetBrains Mono Regular, version2.304, from the official JetBrains repository.

- Font: https://raw.githubusercontent.com/JetBrains/JetBrainsMono/v2.304/fonts/ttf/JetBrainsMono-Regular.ttf
- License: https://raw.githubusercontent.com/JetBrains/JetBrainsMono/v2.304/OFL.txt
- License: SIL Open Font License1.1; full text is `OFL.txt`.
- Font SHA256: a0bf60ef0f83c5ed4d7a75d45838548b1f6873372dfac88f71804491898d138f
- License SHA256: 30f0c136e3c88e422d0791acd97238870f9054a9729bc34cf2ff0d4ed8cac4ad

The font is loaded once by the OS-owned compositor font registry. Rust guests
receive canonical metrics and emit display lists; they do not embed or rasterize
the font. Existing8×8bitmap APIs remain for unmigrated legacy guests.

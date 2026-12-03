import { describe, expect, it } from "vitest";
import { isBackspaceKey } from "../src/compositor/keyboard.js";

describe("shared backward-delete keyboard contract", () => {
  it.each([
    { key: "Backspace", code: "", keyCode: 0 },
    { key: "", code: "Backspace", keyCode: 0 },
    { key: "Unidentified", code: "", keyCode: 8 },
    { key: "", code: "", keyCode: 8 },
    { key: "UIKeyInputDelete", code: "", keyCode: 0 },
    { key: "\b", code: "", keyCode: 0 },
    { key: "\x7f", code: "", keyCode: 0 },
  ])("normalizes backward deletion from %j", event => expect(isBackspaceKey(event)).toBe(true));
  it("preserves intentional forward Delete even on the physical Backspace key", () => {
    expect(isBackspaceKey({ key: "Delete", code: "Backspace", keyCode: 46 })).toBe(false);
    expect(isBackspaceKey({ key: "x", code: "KeyX", keyCode: 88 })).toBe(false);
  });
});

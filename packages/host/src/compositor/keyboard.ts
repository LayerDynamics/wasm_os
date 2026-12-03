/** Backward deletion has several browser representations; forward Delete stays distinct. */
export function isBackspaceKey(event: Pick<KeyboardEvent, "key" | "code" | "keyCode">): boolean {
  if (event.key === "Delete") return false;
  return event.key === "Backspace" || event.key === "UIKeyInputDelete" ||
    event.key === "\b" || event.key === "\x7f" ||
    event.code === "Backspace" || event.keyCode === 8;
}

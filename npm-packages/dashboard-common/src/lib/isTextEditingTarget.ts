// Whether `el` is somewhere the user is typing text, so single-character global
// shortcuts ("/", "?") must not steal the keystroke.
export function isTextEditingTarget(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) {
    return false;
  }
  return (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.isContentEditable === true
  );
}

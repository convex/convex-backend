/**
 * Copies text to the clipboard, including over plain HTTP. Rejects when the
 * browser refuses to copy.
 */
export async function copyText(text: string) {
  if ("clipboard" in navigator) {
    await navigator.clipboard.writeText(text);
  } else {
    copyWithoutClipboardApi(text);
  }
}

// Browsers only expose `navigator.clipboard` on HTTPS and localhost, and
// self-hosted dashboards are often served over plain HTTP.
function copyWithoutClipboardApi(text: string) {
  const selection = document.getSelection();
  const previousRanges = selection
    ? Array.from({ length: selection.rangeCount }, (_, i) =>
        selection.getRangeAt(i),
      )
    : [];

  // Safari only copies when something is selected. Selecting an element, unlike
  // focusing an input, leaves the focus where it is, including in modals.
  const element = document.createElement("span");
  element.textContent = text;
  element.style.position = "fixed";
  element.style.opacity = "0";
  element.style.userSelect = "text";
  document.body.append(element);
  selection?.selectAllChildren(element);

  // Copy the exact text, without the styles and whitespace changes that come
  // from copying a selection.
  const onCopy = (event: ClipboardEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    event.clipboardData?.setData("text/plain", text);
  };
  document.addEventListener("copy", onCopy, { capture: true });

  try {
    if (!document.execCommand("copy")) {
      throw new Error("The browser refused to copy the text.");
    }
  } finally {
    document.removeEventListener("copy", onCopy, { capture: true });
    element.remove();
    selection?.removeAllRanges();
    previousRanges.forEach((range) => selection?.addRange(range));
  }
}

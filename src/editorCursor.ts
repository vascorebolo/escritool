type CursorPosition = { offset: number; scrollTop: number };

function cursorKey(path: string) {
  return `escritool.cursor.source:${path}`;
}

export function readCursor(path: string): CursorPosition | null {
  const raw = localStorage.getItem(cursorKey(path));
  if (!raw) return null;
  const [offset, scrollTop = 0] = raw.split(":").map(Number);
  return Number.isSafeInteger(offset) && offset >= 0 && Number.isFinite(scrollTop)
    ? { offset, scrollTop: Math.max(0, scrollTop) }
    : null;
}

function saveCursor(path: string, { offset, scrollTop }: CursorPosition) {
  const key = cursorKey(path);
  const value = `${offset}:${scrollTop}`;
  if (localStorage.getItem(key) !== value) localStorage.setItem(key, value);
}

export function moveSavedCursor(path: string, destination?: string) {
  if (path === destination) return;
  const position = readCursor(path);
  if (destination && position) saveCursor(destination, position);
  localStorage.removeItem(cursorKey(path));
}

export function rememberSourceCursor(editor: HTMLTextAreaElement) {
  const path = editor.dataset.notePath;
  if (!path) return;
  const offset = editor.selectionDirection === "backward" ? editor.selectionStart : editor.selectionEnd;
  saveCursor(path, { offset, scrollTop: editor.scrollTop });
}

export function scrollTextareaToOffset(editor: HTMLTextAreaElement, offset: number) {
  const style = getComputedStyle(editor);
  const mirror = document.createElement("div");
  Object.assign(mirror.style, {
    position: "fixed",
    visibility: "hidden",
    pointerEvents: "none",
    boxSizing: "border-box",
    width: `${editor.clientWidth}px`,
    padding: style.padding,
    font: style.font,
    lineHeight: style.lineHeight,
    letterSpacing: style.letterSpacing,
    tabSize: style.tabSize,
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
  });
  const marker = document.createElement("span");
  marker.textContent = editor.value.slice(offset) || "\u200b";
  mirror.append(editor.value.slice(0, offset), marker);
  document.body.append(mirror);
  const offsetTop = marker.offsetTop;
  mirror.remove();
  editor.scrollTop = Math.max(0, offsetTop - editor.clientHeight * 0.4);
}

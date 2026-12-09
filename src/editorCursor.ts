type CursorMode = "source" | "live";
type CursorPosition = { offset: number; scrollTop: number };

function cursorKey(path: string, mode: CursorMode) {
  return `escritool.cursor.${mode}:${path}`;
}

export function readCursor(path: string, mode: CursorMode): CursorPosition | null {
  const raw = localStorage.getItem(cursorKey(path, mode));
  if (!raw) return null;
  const [offset, scrollTop = 0] = raw.split(":").map(Number);
  return Number.isSafeInteger(offset) && offset >= 0 && Number.isFinite(scrollTop)
    ? { offset, scrollTop: Math.max(0, scrollTop) }
    : null;
}

export function saveCursor(path: string, mode: CursorMode, { offset, scrollTop }: CursorPosition) {
  const key = cursorKey(path, mode);
  const value = `${offset}:${scrollTop}`;
  if (localStorage.getItem(key) !== value) localStorage.setItem(key, value);
}

export function moveSavedCursors(path: string, destination?: string) {
  if (path === destination) return;
  for (const mode of ["source", "live"] as const) {
    const position = readCursor(path, mode);
    if (destination && position) saveCursor(destination, mode, position);
    localStorage.removeItem(cursorKey(path, mode));
  }
}

export function rememberSourceCursor(editor: HTMLTextAreaElement) {
  const path = editor.dataset.notePath;
  if (!path) return;
  const offset = editor.selectionDirection === "backward" ? editor.selectionStart : editor.selectionEnd;
  saveCursor(path, "source", { offset, scrollTop: editor.scrollTop });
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

export function rememberLiveCursor(editor: HTMLElement) {
  const path = editor.dataset.notePath;
  if (!path) return;
  const offset = readLiveCursor(editor);
  if (offset !== null) saveCursor(path, "live", { offset, scrollTop: editor.scrollTop });
}

function readLiveCursor(editor: HTMLElement) {
  const selection = window.getSelection();
  if (!selection?.focusNode || !editor.contains(selection.focusNode)) return null;
  const prefix = document.createRange();
  prefix.selectNodeContents(editor);
  prefix.setEnd(selection.focusNode, selection.focusOffset);
  return prefix.toString().length;
}

export function restoreLiveCursor(editor: HTMLElement, offset: number) {
  const range = document.createRange();
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  range.selectNodeContents(editor);
  range.collapse(false);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (offset <= length) {
      range.setStart(node, offset);
      range.collapse(true);
      break;
    }
    offset -= length;
  }
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

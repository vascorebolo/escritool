import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import { moveSavedCursor, readCursor, rememberSourceCursor, scrollTextareaToOffset } from "./editorCursor";
import {
  ArrowUpRight,
  AlignJustify,
  AlignLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  CornerDownLeft,
  Ellipsis,
  FolderOpen,
  Info,
  Maximize2,
  Moon,
  PenLine,
  Plus,
  Redo2,
  Search,
  Sparkles,
  Sun,
  Undo2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import PageHeader from "./components/PageHeader/PageHeader";
import MarkdownPreview from "./components/MarkdownPreview/MarkdownPreview";
import LocalSearchView from "./components/LocalSearchView/LocalSearchView";
import "./App.css";
import SettingRow from "./components/SettingRow/SettingRow";
import WorkspaceSidebar, { type WorkspaceFile } from "./components/WorkspaceSidebar/WorkspaceSidebar";
import WorkspaceSearch, { type WorkspaceSearchMatch } from "./components/WorkspaceSearch/WorkspaceSearch";

type View = "editor" | "stats" | "settings";
type Theme = "light" | "dark" | "system";
type EditorFont = "literata" | "georgia" | "system-serif";
type EditorMode = "source" | "preview";
type SynonymMode = "literary" | "plain";
type WritingLanguage = "en" | "pt-PT";
type TypingSoundKind = "key" | "space" | "enter" | "backspace";
type TypingSoundStyle = "typewriter" | "chime" | "droplet";
type TextAlignment = "left" | "justify";

const initialText = "";
const singleWordPattern = /^\p{L}[\p{L}\p{M}]*(?:[-'’]\p{L}[\p{L}\p{M}]*)*$/u;

function storedChoice<T extends string>(key: string, fallback: T, choices: readonly T[]): T {
  const value = localStorage.getItem(`escritool.${key}`);
  return choices.find((choice) => choice === value) ?? fallback;
}

function storedNumber(key: string, fallback: number, min: number, max: number) {
  const raw = localStorage.getItem(`escritool.${key}`);
  const value = raw === null ? NaN : Number(raw);
  return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

function parentFolders(relativePath: string) {
  const parts = relativePath.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}


type DailyStats = {
  localDate: string;
  wordsAdded: number;
  wordsRemoved: number;
  netWords: number;
};
type SynonymSuggestion = {
  replacement: string;
  explanation: string;
  register?: string;
};
type AiPreferences = {
  provider: "openai" | "ollama";
  model: string;
  suggestionCount: number;
  tone: string;
};
type HistoryEntry = {
  start: number;
  deleted: string;
  inserted: string;
  beforeSelectionStart: number;
  beforeSelectionEnd: number;
  afterSelectionStart: number;
  afterSelectionEnd: number;
};

const MAX_HISTORY_ENTRIES = 300;
const AUTOSAVE_IDLE_MS = 1200;
const AUTOSAVE_MAX_MS = 120000;

function App() {
  const [view, setView] = useState<View>("editor");
  const [theme, setTheme] = useState<Theme>(() => storedChoice("theme", "light", ["light", "dark", "system"]));
  const [systemDark, setSystemDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  const effectiveTheme = theme === "system" ? (systemDark ? "dark" : "light") : theme;
  const [focus, setFocus] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [text, setText] = useState(initialText);
  const [saved, setSaved] = useState(true);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [editorFont, setEditorFont] = useState<EditorFont>(() =>
    storedChoice("editorFont", "literata", ["literata", "georgia", "system-serif"]),
  );
  const [fontSize, setFontSize] = useState(() => storedNumber("fontSize", 18, 15, 24));
  const [editorMode, setEditorMode] = useState<EditorMode>(() =>
    storedChoice("editorMode", "source", ["source", "preview"]),
  );
  const [textAlignment, setTextAlignment] = useState<TextAlignment>(() => localStorage.getItem("escritool.textAlignment") === "left" ? "left" : "justify");
  const [typingSounds, setTypingSounds] = useState(() => localStorage.getItem("escritool.typingSounds") === "true");
  const [typingVolume, setTypingVolume] = useState(() => storedNumber("typingVolume", 0.18, 0.05, 0.4));
  const [typingSoundStyle, setTypingSoundStyle] = useState<TypingSoundStyle>(() =>
    storedChoice("typingSoundStyle", "typewriter", ["typewriter", "chime", "droplet"]),
  );
  const [workspacePath, setWorkspacePath] = useState("");
  const workspacePathRef = useRef("");
  const [creatingFile, setCreatingFile] = useState(false);
  const [selectedFolder, setSelectedFolder] = useState<WorkspaceFile | null>(null);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());
  const fileOperationPath = useRef<string | null>(null);
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [activeFile, setActiveFile] = useState<WorkspaceFile | null>(null);
  const activeFilePath = activeFile?.path;
  const [fileError, setFileError] = useState("");
  const [todayWordsAdded, setTodayWordsAdded] = useState(0);
  const [todayWordsRemoved, setTodayWordsRemoved] = useState(0);
  const [todayNetWords, setTodayNetWords] = useState(0);
  const [language, setLanguage] = useState<WritingLanguage>(() => storedChoice("language", "pt-PT", ["en", "pt-PT"]));
  const [selectedWord, setSelectedWord] = useState("");
  const [editorSelection, setEditorSelection] = useState("");
  const [documentOptionsOpen, setDocumentOptionsOpen] = useState(false);
  const documentOptionsRef = useRef<HTMLDivElement>(null);
  const documentOptionsButtonRef = useRef<HTMLButtonElement>(null);
  const [dictionaryPath, setDictionaryPath] = useState(() => localStorage.getItem("escritool.dictionaryPath") ?? "");
  const [dictionaryResult, setDictionaryResult] = useState("");
  const [dictionaryBusy, setDictionaryBusy] = useState(false);
  const [synonymSuggestions, setSynonymSuggestions] = useState<
    SynonymSuggestion[]
  >([]);
  const [synonymBusy, setSynonymBusy] = useState(false);
  const [synonymError, setSynonymError] = useState("");
  const [synonymMode, setSynonymMode] = useState<SynonymMode>("literary");
  const synonymTarget = useRef<{
    start: number;
    end: number;
    selection: string;
    text: string;
    path: string | undefined;
    canReplace: boolean;
  } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const displayEditorMode = searchOpen ? "source" : editorMode;
  const [workspaceSearchOpen, setWorkspaceSearchOpen] = useState(false);
  const [workspaceSearchJump, setWorkspaceSearchJump] = useState<{
    path: string;
    line: number;
    query: string;
  } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const localSearchViewRef = useRef<HTMLDivElement>(null);
  const searchCaret = useRef<{ path: string | undefined; offset: number } | null>(null);
  const searchExit = useRef<{
    path: string | undefined;
    offset: number;
    scrollTop: number;
    scrollFraction: number;
  } | null>(null);
  const editorWrapRef = useRef<HTMLElement>(null);
  const pendingModeScroll = useRef<{ path: string | undefined; progress: number } | null>(null);
  const restoredModeScroll = useRef<{
    surface: HTMLElement;
    progress: number;
  } | null>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const openFileRequest = useRef(0);
  const audioContextRef = useRef<AudioContext | null>(null);
  const textRef = useRef(initialText);
  const activeFileRef = useRef<WorkspaceFile | null>(null);
  const historyRef = useRef<HistoryEntry[]>([]);
  const historyIndexRef = useRef(0);
  const autosaveTimerRef = useRef<number | null>(null);
  const autosaveMaxTimerRef = useRef<number | null>(null);
  const pendingSaveRef = useRef<{
    file: WorkspaceFile;
    content: string;
  } | null>(null);
  const saveLoopRef = useRef<Promise<void> | null>(null);
  const [aiConfigured, setAiConfigured] = useState(false);
  const [aiPreferences, setAiPreferences] = useState<AiPreferences>({
    provider: "openai",
    model: "gpt-4o-mini",
    suggestionCount: 6,
    tone: "literary",
  });
  const words = useMemo(
    () => (text.trim() ? text.trim().split(/\s+/u).length : 0),
    [text],
  );
  const searchSource = useMemo(() => searchOpen ? text.replace(/\r\n?/g, "\n") : "", [searchOpen, text]);
  const searchMatches = useMemo(() => {
    if (!searchQuery || !searchSource) return [];
    const literal = searchQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return Array.from(searchSource.matchAll(new RegExp(literal, "giu")), (match) => ({
      start: match.index,
      end: match.index + match[0].length,
    }));
  }, [searchSource, searchQuery]);
  const activeSearchIndex = searchMatches.length ? searchIndex % searchMatches.length : -1;
  const documentTitle =
    activeFile?.name.replace(/\.md$/i, "") ||
    (workspacePath ? workspacePath.split("/").pop() : "Writing");
  const titlebarLabel =
    view === "editor"
      ? documentTitle
      : view === "stats"
        ? "Writing"
        : "Preferences";

  function playTypingSound(kind: TypingSoundKind) {
    if (!typingSounds || typingVolume <= 0 || !window.AudioContext) return;
    const context = audioContextRef.current ?? new window.AudioContext();
    audioContextRef.current = context;
    if (context.state === "suspended") void context.resume();
    const now = context.currentTime;
    const frequencies = typingSoundStyle === "chime" ? {
      key: [660, 740, 830, 988],
      space: [523, 587],
      enter: [392, 440],
      backspace: [587, 659],
    }[kind] : typingSoundStyle === "droplet" ? {
      key: [210, 235, 260, 285],
      space: [165, 185],
      enter: [125, 145],
      backspace: [185, 210],
    }[kind] : {
      key: [145, 165, 185],
      space: [105, 118],
      enter: [78, 88],
      backspace: [125, 138],
    }[kind];
    const frequency = frequencies[Math.floor(Math.random() * frequencies.length)];
    const duration = typingSoundStyle === "chime" ? (kind === "enter" ? 0.16 : 0.095) : typingSoundStyle === "droplet" ? (kind === "enter" ? 0.12 : 0.075) : (kind === "enter" ? 0.065 : kind === "space" ? 0.035 : 0.025);
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = typingSoundStyle === "chime" || typingSoundStyle === "droplet" ? "sine" : kind === "enter" ? "sine" : "triangle";
    oscillator.frequency.setValueAtTime(frequency, now);
    if (typingSoundStyle === "chime") oscillator.frequency.exponentialRampToValueAtTime(frequency * 1.04, now + duration);
    if (typingSoundStyle === "droplet") oscillator.frequency.exponentialRampToValueAtTime(frequency * 0.72, now + duration);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(
      typingVolume * (typingSoundStyle === "chime" ? 0.08 : typingSoundStyle === "droplet" ? 0.1 : kind === "key" ? 0.12 : 0.16),
      now + 0.003,
    );
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(now);
    oscillator.stop(now + duration);
  }

  function processSaveQueue(): Promise<void> {
    if (saveLoopRef.current) return saveLoopRef.current;
    const loop = (async () => {
      while (pendingSaveRef.current) {
        const request = pendingSaveRef.current;
        pendingSaveRef.current = null;
        try {
          await invoke("write_text_file", {
            path: request.file.path,
            content: request.content,
          });
          if (activeFileRef.current?.path === request.file.path) {
            const modifiedAt = Math.floor(Date.now() / 1000);
            const updatedFile = { ...activeFileRef.current, modifiedAt };
            activeFileRef.current = updatedFile;
            setActiveFile((current) => current?.path === request.file.path ? updatedFile : current);
          }
          if (
            activeFileRef.current?.path === request.file.path &&
            textRef.current === request.content
          )
            setSaved(true);
        } catch (error) {
          setFileError(String(error));
        }
      }
    })().finally(() => {
      saveLoopRef.current = null;
      if (pendingSaveRef.current) void processSaveQueue();
    });
    saveLoopRef.current = loop;
    return loop;
  }

  function requestSave(file: WorkspaceFile | null, content: string) {
    if (!file) return Promise.resolve();
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    if (autosaveMaxTimerRef.current !== null) {
      window.clearTimeout(autosaveMaxTimerRef.current);
      autosaveMaxTimerRef.current = null;
    }
    pendingSaveRef.current = { file, content };
    setSaved(false);
    return processSaveQueue();
  }

  function scheduleAutosave(content: string, file: WorkspaceFile | null) {
    if (!file || file.path === fileOperationPath.current) return;
    if (autosaveTimerRef.current !== null)
      window.clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      void requestSave(file, content);
    }, AUTOSAVE_IDLE_MS);
    if (autosaveMaxTimerRef.current === null) {
      autosaveMaxTimerRef.current = window.setTimeout(() => {
        autosaveMaxTimerRef.current = null;
        void requestSave(file, textRef.current);
      }, AUTOSAVE_MAX_MS);
    }
  }

  function pushHistory(
    previous: string,
    value: string,
    beforeSelectionStart: number,
    beforeSelectionEnd: number,
    afterSelectionStart: number,
    afterSelectionEnd: number,
  ) {
    let start = 0;
    while (
      start < previous.length &&
      start < value.length &&
      previous[start] === value[start]
    )
      start += 1;
    let previousEnd = previous.length;
    let valueEnd = value.length;
    while (
      previousEnd > start &&
      valueEnd > start &&
      previous[previousEnd - 1] === value[valueEnd - 1]
    ) {
      previousEnd -= 1;
      valueEnd -= 1;
    }
    const nextEntry = {
      start,
      deleted: previous.slice(start, previousEnd),
      inserted: value.slice(start, valueEnd),
      beforeSelectionStart,
      beforeSelectionEnd,
      afterSelectionStart,
      afterSelectionEnd,
    };
    const entries = historyRef.current.slice(0, historyIndexRef.current);
    entries.push(nextEntry);
    const trimmed =
      entries.length > MAX_HISTORY_ENTRIES
        ? entries.slice(-MAX_HISTORY_ENTRIES)
        : entries;
    const nextIndex = trimmed.length;
    historyRef.current = trimmed;
    historyIndexRef.current = nextIndex;
    setHistoryIndex(nextIndex);
  }

  function commitTextChange(
    value: string,
    selectionStart = value.length,
    selectionEnd = selectionStart,
    addHistory = true,
    beforeSelectionStart = selectionStart,
    beforeSelectionEnd = selectionEnd,
  ) {
    const previous = textRef.current;
    if (value === previous) return;
    const change = wordChange(previous, value);
    textRef.current = value;
    setText(value);
    setSaved(false);
    if (addHistory)
      pushHistory(
        previous,
        value,
        beforeSelectionStart,
        beforeSelectionEnd,
        selectionStart,
        selectionEnd,
      );
    if (
      activeFileRef.current &&
      (change.wordsAdded > 0 || change.wordsRemoved > 0)
    ) {
      void invoke("record_edit", {
        documentPath: activeFileRef.current.path,
        wordsAdded: change.wordsAdded,
        wordsRemoved: change.wordsRemoved,
        operationType:
          change.wordsAdded && change.wordsRemoved
            ? "replace"
            : change.wordsAdded
              ? "insert"
              : "delete",
      }).then(refreshTodayStats);
    }
    scheduleAutosave(value, activeFileRef.current);
  }

  function undo() {
    if (historyIndexRef.current <= 0) return;
    const nextIndex = historyIndexRef.current - 1;
    const entry = historyRef.current[nextIndex];
    const current = textRef.current;
    const value = `${current.slice(0, entry.start)}${entry.deleted}${current.slice(entry.start + entry.inserted.length)}`;
    historyIndexRef.current = nextIndex;
    setHistoryIndex(nextIndex);
    commitTextChange(
      value,
      entry.beforeSelectionStart,
      entry.beforeSelectionEnd,
      false,
    );
    window.requestAnimationFrame(() => {
      editorRef.current?.focus();
      editorRef.current?.setSelectionRange(
        entry.beforeSelectionStart,
        entry.beforeSelectionEnd,
      );
    });
  }

  function redo() {
    if (historyIndexRef.current >= historyRef.current.length) return;
    const nextIndex = historyIndexRef.current + 1;
    const entry = historyRef.current[nextIndex];
    const current = textRef.current;
    const value = `${current.slice(0, entry.start)}${entry.inserted}${current.slice(entry.start + entry.deleted.length)}`;
    historyIndexRef.current = nextIndex;
    setHistoryIndex(nextIndex);
    commitTextChange(
      value,
      entry.afterSelectionStart,
      entry.afterSelectionEnd,
      false,
    );
    window.requestAnimationFrame(() => {
      editorRef.current?.focus();
      editorRef.current?.setSelectionRange(
        entry.afterSelectionStart,
        entry.afterSelectionEnd,
      );
    });
  }

  useEffect(() => {
    const preference = window.matchMedia("(prefers-color-scheme: dark)");
    function updateSystemTheme() {
      setSystemDark(preference.matches);
    }
    updateSystemTheme();
    preference.addEventListener("change", updateSystemTheme);
    return () => preference.removeEventListener("change", updateSystemTheme);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = effectiveTheme;
  }, [effectiveTheme]);
  useEffect(() => {
    activeFileRef.current = activeFile;
  }, [activeFile]);
  useLayoutEffect(() => {
    const editor = editorRef.current;
    const exit = searchExit.current;
    if (!searchOpen && exit) {
      searchExit.current = null;
      if (exit.path === activeFilePath) {
        if (editor) {
          const offset = Math.min(exit.offset, editor.value.length);
          editor.focus({ preventScroll: true });
          editor.setSelectionRange(offset, offset);
          editor.scrollTop = exit.scrollTop;
          rememberSourceCursor(editor);
          requestAnimationFrame(() => {
            if (editorRef.current !== editor || editor.selectionStart !== offset ||
                editor.selectionEnd !== offset) return;
            editor.scrollTop = exit.scrollTop;
            rememberSourceCursor(editor);
          });
          return;
        }
        const rendered = editorWrapRef.current?.querySelector<HTMLElement>(".markdown-preview");
        if (rendered) {
          rendered.scrollTop = exit.scrollFraction * (rendered.scrollHeight - rendered.clientHeight);
          return;
        }
      }
    }
    if (!activeFilePath || !editor) return;
    const position = readCursor(activeFilePath);
    const offset = Math.min(position?.offset ?? 0, editor.value.length);
    editor.setSelectionRange(offset, offset);
    if (!pendingModeScroll.current) editor.scrollTop = position?.scrollTop ?? 0;
  }, [activeFilePath, editorMode, searchOpen, view]);
  useLayoutEffect(() => {
    const saved = pendingModeScroll.current;
    pendingModeScroll.current = null;
    const surface = editorWrapRef.current?.querySelector<HTMLElement>(".writing-editor, .markdown-preview");
    if (!saved || saved.path !== activeFilePath || !surface) return;
    const transfer = { surface, progress: saved.progress };
    restoredModeScroll.current = transfer;

    function restoreScroll() {
      if (!surface || restoredModeScroll.current !== transfer) return;
      const scrollableHeight = Math.max(0, surface.scrollHeight - surface.clientHeight);
      surface.scrollTop = transfer.progress * scrollableHeight;
      if (surface === editorRef.current) rememberSourceCursor(editorRef.current);
    }

    function useActualScroll(event: Event) {
      if (event instanceof KeyboardEvent && (event.metaKey || event.ctrlKey)) return;
      if (restoredModeScroll.current === transfer) restoredModeScroll.current = null;
    }

    const interactions = ["wheel", "pointerdown", "touchstart", "keydown", "input"];
    for (const type of interactions) surface.addEventListener(type, useActualScroll, { passive: true });

    // The WebView can reveal the old caret during the first paint after switching.
    restoreScroll();
    let frame = requestAnimationFrame(() => {
      restoreScroll();
      frame = requestAnimationFrame(restoreScroll);
    });
    return () => {
      cancelAnimationFrame(frame);
      for (const type of interactions) surface.removeEventListener(type, useActualScroll);
      if (restoredModeScroll.current === transfer) restoredModeScroll.current = null;
    };
  }, [activeFilePath, editorMode, searchOpen, view]);
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (workspaceSearchOpen || !editor || !workspaceSearchJump ||
        activeFilePath !== workspaceSearchJump.path) return;
    restoredModeScroll.current = null;
    const lines = editor.value.split("\n");
    const line = Math.min(workspaceSearchJump.line - 1, lines.length - 1);
    const lineStart = lines.slice(0, line).reduce((offset, value) => offset + value.length + 1, 0);
    const query = workspaceSearchJump.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(query, "iu").exec(lines[line]);
    const start = lineStart + (match?.index ?? 0);
    editor.focus();
    editor.setSelectionRange(start, start + (match?.[0].length ?? 0));
    scrollTextareaToOffset(editor, start);
    rememberSourceCursor(editor);
    setWorkspaceSearchJump(null);
  }, [workspaceSearchOpen, workspaceSearchJump, activeFilePath, editorMode, view]);
  useEffect(() => {
    localStorage.setItem("escritool.typingSounds", String(typingSounds));
    localStorage.setItem("escritool.typingVolume", String(typingVolume));
    localStorage.setItem("escritool.typingSoundStyle", typingSoundStyle);
    localStorage.setItem("escritool.textAlignment", textAlignment);
    localStorage.setItem("escritool.theme", theme);
    localStorage.setItem("escritool.editorFont", editorFont);
    localStorage.setItem("escritool.fontSize", String(fontSize));
    localStorage.setItem("escritool.editorMode", editorMode);
    localStorage.setItem("escritool.language", language);
    localStorage.setItem("escritool.dictionaryPath", dictionaryPath);
  }, [typingSounds, typingVolume, typingSoundStyle, textAlignment, theme, editorFont, fontSize, editorMode, language, dictionaryPath]);
  useEffect(
    () => () => {
      if (autosaveTimerRef.current !== null)
        window.clearTimeout(autosaveTimerRef.current);
      if (autosaveMaxTimerRef.current !== null)
        window.clearTimeout(autosaveMaxTimerRef.current);
      void requestSave(activeFileRef.current, textRef.current);
    },
    [],
  );
  useEffect(() => {
    void refreshTodayStats();
  }, [view]);
  useEffect(() => {
    void invoke<boolean>("has_openai_api_key")
      .then(setAiConfigured)
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    void invoke<AiPreferences>("get_ai_preferences")
      .then(setAiPreferences)
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    const path = localStorage.getItem("escritool.workspacePath");
    if (!path) return;
    let cancelled = false;
    void invoke<WorkspaceFile[]>("list_workspace", { path })
      .then(async (entries) => {
        if (!cancelled && !workspacePathRef.current) await activateWorkspace(path, entries);
      })
      .catch(() => {
        if (!cancelled && !workspacePathRef.current) {
          setFileError("Could not reopen the last workspace. Open a workspace to continue.");
        }
      });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    document.title = `escritool · ${titlebarLabel}`;
    getCurrentWindow()
      .setTitle(`escritool · ${titlebarLabel}`)
      .catch(() => undefined);
  }, [titlebarLabel]);
  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if (
        event.metaKey &&
        !event.shiftKey &&
        !event.altKey &&
        !event.ctrlKey &&
        event.key.toLowerCase() === "o"
      ) {
        event.preventDefault();
        if (!event.repeat) void openWorkspace();
        return;
      }
      const synonymsOpen =
        synonymBusy || synonymError || synonymSuggestions.length > 0;
      if (documentOptionsOpen && event.key === "Escape") {
        event.preventDefault();
        setDocumentOptionsOpen(false);
        documentOptionsButtonRef.current?.focus({ preventScroll: true });
        return;
      }
      if (searchOpen && event.key === "Escape") {
        event.preventDefault();
        closeLocalSearch();
        return;
      }
      if (synonymsOpen && event.key === "Escape") {
        event.preventDefault();
        synonymTarget.current = null;
        setSynonymBusy(false);
        setSynonymSuggestions([]);
        setSynonymError("");
        return;
      }
      if (
        !event.metaKey &&
        !event.ctrlKey &&
        synonymTarget.current?.canReplace &&
        synonymSuggestions.length > 0 &&
        /^[1-9]$/u.test(event.key)
      ) {
        const suggestion = synonymSuggestions[Number(event.key) - 1];
        if (suggestion) {
          event.preventDefault();
          applySynonym(suggestion.replacement);
          return;
        }
      }
      if (event.key === "Escape" && dictionaryResult) {
        event.preventDefault();
        setDictionaryResult("");
        return;
      }
      if (event.key === "Escape" && focus) {
        event.preventDefault();
        setFocus(false);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
        return;
      }
      if (event.metaKey && !event.shiftKey && event.key.toLowerCase() === "e") {
        event.preventDefault();
        changeEditorMode(editorMode === "source" ? "preview" : "source");
        return;
      }
      if (event.metaKey && !event.shiftKey && event.key === ",") {
        event.preventDefault();
        setView("settings");
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "f"
      ) {
        event.preventDefault();
        if (editorRef.current) rememberSourceCursor(editorRef.current);
        if (!searchOpen) searchCaret.current = null;
        setSearchOpen(true);
        searchInputRef.current?.focus();
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        event.altKey &&
        event.code === "KeyF"
      ) {
        event.preventDefault();
        if (!event.repeat) setFocus(true);
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "f"
      ) {
        event.preventDefault();
        setSearchOpen(false);
        setWorkspaceSearchOpen(true);
        return;
      }
      if (event.metaKey && event.shiftKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        changeEditorMode(editorMode === "source" ? "preview" : "source");
        return;
      }
      if (
        event.metaKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "d" &&
        selectedWord
      ) {
        event.preventDefault();
        void lookupSelectedWord();
      }
      if (
        event.metaKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "l" &&
        readEditorSelection().text.trim()
      ) {
        event.preventDefault();
        void requestSynonyms();
        return;
      }
      if (
        event.metaKey &&
        event.shiftKey &&
        !event.altKey &&
        !event.ctrlKey &&
        event.key.toLowerCase() === "l" &&
        singleWordPattern.test(readEditorSelection().text.trim())
      ) {
        event.preventDefault();
        setDocumentOptionsOpen(false);
        if (!event.repeat) void requestSynonyms("plain");
      }
    }
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [
    selectedWord,
    text,
    activeFile,
    language,
    dictionaryPath,
    dictionaryResult,
    focus,
    searchOpen,
    editorMode,
    searchMatches,
    activeSearchIndex,
    documentOptionsOpen,
    synonymBusy,
    synonymError,
    synonymSuggestions,
  ]);
  useLayoutEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen, view]);
  useEffect(() => {
    function handleSelection() {
      const selection = window.getSelection()?.toString().trim() ?? "";
      if (selection) setSelectedWord(selection.split(/\s+/u)[0] ?? "");
      setEditorSelection(readEditorSelection().text.trim());
    }
    document.addEventListener("selectionchange", handleSelection);
    return () =>
      document.removeEventListener("selectionchange", handleSelection);
  }, []);
  useLayoutEffect(() => {
    setEditorSelection(readEditorSelection().text.trim());
  }, [activeFilePath, editorMode, searchOpen, view]);
  useEffect(() => {
    if (!documentOptionsOpen) return;
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !documentOptionsRef.current?.contains(event.target)) {
        setDocumentOptionsOpen(false);
      }
    }
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, [documentOptionsOpen]);
  async function openWorkspace() {
    if (fileOperationPath.current) return;
    setFileError("");
    try {
      const selected = await invoke<string | null>("pick_workspace");
      if (!selected) return;
      const workspaceFiles = await invoke<WorkspaceFile[]>("list_workspace", {
        path: selected,
      });
      await activateWorkspace(selected, workspaceFiles);
    } catch (error) {
      setFileError(String(error));
    }
  }

  async function activateWorkspace(path: string, entries: WorkspaceFile[]) {
    setWorkspacePath(path);
    workspacePathRef.current = path;
    localStorage.setItem("escritool.workspacePath", path);
    setSelectedFolder(null);
    setFiles(entries);
    const firstNote = entries.find((entry) => !entry.isDirectory);
    setExpandedFolders(new Set(firstNote ? parentFolders(firstNote.relativePath) : []));
    if (firstNote) await openFile(firstNote);
  }

  async function createWorkspaceFolder(name: string) {
    if (!workspacePath || !name.trim()) return false;
    setFileError("");
    try {
      const folder = await invoke<WorkspaceFile>("create_workspace_folder", {
        path: workspacePath,
        name,
      });
      if (workspacePathRef.current !== workspacePath) return false;
      setFiles((current) =>
        [...current, folder].sort((a, b) => a.relativePath.localeCompare(b.relativePath)),
      );
      return true;
    } catch (error) {
      if (workspacePathRef.current === workspacePath) setFileError(String(error));
      return false;
    }
  }

  async function createWorkspaceFile() {
    if (!workspacePath || creatingFile || fileOperationPath.current) return;
    setCreatingFile(true);
    setFileError("");
    try {
      const file = await invoke<WorkspaceFile>("create_workspace_file", {
        path: selectedFolder?.path ?? workspacePath,
      });
      if (workspacePathRef.current !== workspacePath) return;
      const note = selectedFolder
        ? { ...file, relativePath: `${selectedFolder.relativePath}/${file.name}` }
        : file;
      setFiles((current) =>
        [...current, note].sort((a, b) => a.relativePath.localeCompare(b.relativePath)),
      );
      setExpandedFolders((current) => new Set([...current, ...parentFolders(note.relativePath)]));
      await openFile(note);
      window.requestAnimationFrame(() => editorRef.current?.focus());
    } catch (error) {
      setFileError(String(error));
    } finally {
      setCreatingFile(false);
    }
  }

  function toggleWorkspaceFolder(folder: WorkspaceFile) {
    const expanded = expandedFolders.has(folder.relativePath);
    setExpandedFolders((current) => {
      const next = new Set(current);
      if (expanded) next.delete(folder.relativePath);
      else next.add(folder.relativePath);
      return next;
    });
    setSelectedFolder(expanded ? null : folder);
  }

  async function renameWorkspaceFile(file: WorkspaceFile, name: string) {
    if (fileOperationPath.current) return false;
    const isActive = activeFileRef.current?.path === file.path;
    const content = textRef.current;
    fileOperationPath.current = file.path;
    setFileError("");
    try {
      if (isActive) {
        await requestSave(activeFileRef.current, content);
      } else {
        await saveLoopRef.current;
      }
      const path = await invoke<string>("rename_workspace_file", { path: file.path, name });
      moveSavedCursor(file.path, path);
      const filename = path.split("/").pop() ?? file.name;
      const renamed = {
        ...(activeFileRef.current?.path === file.path ? activeFileRef.current : file),
        path,
        name: filename,
        relativePath: file.relativePath.slice(0, -file.name.length) + filename,
      };
      setFiles((current) =>
        current.map((entry) => entry.path === file.path ? renamed : entry)
          .sort((a, b) => a.relativePath.localeCompare(b.relativePath)),
      );
      if (activeFileRef.current?.path === file.path) {
        activeFileRef.current = renamed;
        setActiveFile(renamed);
      }
      return true;
    } catch (error) {
      setFileError(String(error));
      return false;
    } finally {
      fileOperationPath.current = null;
      if (isActive && textRef.current !== content) {
        void requestSave(activeFileRef.current, textRef.current);
      }
    }
  }

  async function deleteWorkspaceFile(file: WorkspaceFile) {
    if (fileOperationPath.current) return false;
    fileOperationPath.current = file.path;
    setFileError("");
    try {
      if (activeFileRef.current?.path === file.path) {
        await requestSave(activeFileRef.current, textRef.current);
      } else {
        await saveLoopRef.current;
      }
      await invoke(file.isDirectory ? "delete_workspace_folder" : "delete_workspace_file", {
        path: file.path,
      });
      if (!file.isDirectory) moveSavedCursor(file.path);
      setFiles((current) => current.filter((entry) => entry.path !== file.path));
      setSelectedFolder((current) => current?.path === file.path ? null : current);
      if (file.isDirectory) {
        setExpandedFolders((current) => {
          const next = new Set(current);
          next.delete(file.relativePath);
          return next;
        });
      }
      if (activeFileRef.current?.path === file.path) {
        activeFileRef.current = null;
        textRef.current = "";
        historyRef.current = [];
        historyIndexRef.current = 0;
        setActiveFile(null);
        setText("");
        setHistoryIndex(0);
        setSaved(true);
        setSelectedWord("");
        setDictionaryResult("");
        synonymTarget.current = null;
        setSynonymBusy(false);
        setSynonymSuggestions([]);
        setSynonymError("");
      }
      return true;
    } catch (error) {
      setFileError(String(error));
      return false;
    } finally {
      fileOperationPath.current = null;
    }
  }

  async function refreshTodayStats() {
    try {
      const current = await invoke<DailyStats[]>("get_writing_stats", {
        days: 1,
      });
      setTodayWordsAdded(current[0]?.wordsAdded ?? 0);
      setTodayWordsRemoved(current[0]?.wordsRemoved ?? 0);
      setTodayNetWords(current[0]?.netWords ?? 0);
    } catch {
      /* The browser preview has no Tauri database. */
    }
  }

  async function openFile(file: WorkspaceFile) {
    if (fileOperationPath.current) return false;
    const request = ++openFileRequest.current;
    if (activeFileRef.current?.path === file.path) {
      setView("editor");
      return true;
    }
    const workspace = workspacePathRef.current;
    try {
      await requestSave(activeFileRef.current, textRef.current);
      const content = await invoke<string>("read_text_file", {
        path: file.path,
      });
      if (openFileRequest.current !== request || workspacePathRef.current !== workspace || fileOperationPath.current) return false;
      if (editorRef.current) rememberSourceCursor(editorRef.current);
      setActiveFile(file);
      activeFileRef.current = file;
      textRef.current = content;
      setText(content);
      setSaved(true);
      historyRef.current = [];
      historyIndexRef.current = 0;
      setHistoryIndex(0);
      setView("editor");
      return true;
    } catch (error) {
      if (openFileRequest.current === request) setFileError(String(error));
      return false;
    }
  }

  async function openWorkspaceSearchResult(match: WorkspaceSearchMatch, query: string) {
    if (!(await openFile(match.file))) return false;
    setFiles((current) => current.some((file) => file.path === match.file.path)
      ? current
      : [...current, match.file].sort((a, b) => a.relativePath.localeCompare(b.relativePath)));
    setExpandedFolders((current) => new Set([...current, ...parentFolders(match.file.relativePath)]));
    if (match.line !== null) {
      setEditorMode("source");
      setWorkspaceSearchJump({ path: match.file.path, line: match.line, query });
    }
    setWorkspaceSearchOpen(false);
    return true;
  }

  async function lookupSelectedWord() {
    if (!selectedWord) return;
    setDictionaryBusy(true);
    try {
      const lookupWord = selectedWord.replace(
        /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu,
        "",
      );
      let result = await invoke<string | null>("lookup_bundled_dictionary", {
        language,
        word: lookupWord,
      });
      if (!result && dictionaryPath)
        result = await invoke<string | null>("lookup_dictionary", {
          path: dictionaryPath,
          word: selectedWord,
        });
      setDictionaryResult(result || "No definition found in this dictionary.");
    } catch (error) {
      setDictionaryResult(String(error));
    } finally {
      setDictionaryBusy(false);
    }
  }

  async function chooseCustomDictionary() {
    const selected = await invoke<string | null>("pick_dictionary");
    if (selected) setDictionaryPath(selected);
  }

  async function openInPriberam() {
    const word = selectedWord.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (!word) return;
    const url = `https://dicionario.priberam.org/${encodeURIComponent(word)}`;
    try {
      await openUrl(url);
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }

  function readEditorSelection(): { text: string; sourceStart: number | null } {
    const editor = editorRef.current;
    if (editor) {
      return {
        text: editor.value.slice(editor.selectionStart, editor.selectionEnd),
        sourceStart: editor.selectionStart,
      };
    }
    const preview = editorWrapRef.current?.querySelector(".markdown-preview");
    const selection = window.getSelection();
    return {
      text: preview && selection?.anchorNode && selection.focusNode &&
        preview.contains(selection.anchorNode) && preview.contains(selection.focusNode)
        ? selection.toString()
        : "",
      sourceStart: null,
    };
  }

  async function requestSynonyms(mode: SynonymMode = "literary") {
    const { text: selected, sourceStart } = readEditorSelection();
    const selection = selected.trim();
    if (!selection || (mode === "plain" && !singleWordPattern.test(selection))) return;
    setSynonymMode(mode);
    synonymTarget.current = null;
    setSynonymError("");
    setSynonymSuggestions([]);
    // Textareas normalize CRLF to LF, while file offsets refer to the original text.
    function sourceOffset(offset: number) {
      for (const match of text.matchAll(/\r\n/g)) {
        if (match.index >= offset) break;
        offset++;
      }
      return offset;
    }
    const trimmedStart = sourceStart === null ? null
      : sourceStart + selected.length - selected.trimStart().length;
    const start = trimmedStart === null ? text.indexOf(selection) : sourceOffset(trimmedStart);
    const end = trimmedStart === null ? start + selection.length : sourceOffset(trimmedStart + selection.length);
    // Rendered Markdown selections do not carry source offsets.
    const canReplace = start >= 0 && (sourceStart !== null || text.indexOf(selection, start + 1) < 0);
    if (mode === "literary" && !canReplace) {
      setSynonymBusy(false);
      setSynonymError("Select the expression in Source mode to find alternatives.");
      return;
    }
    const target = { start, end, selection, text, path: activeFile?.path, canReplace };
    synonymTarget.current = target;
    setSynonymBusy(true);
    try {
      const result = await invoke<SynonymSuggestion[]>("suggest_synonyms", {
        request: {
          selection,
          language,
          mode,
          ...(mode === "literary" ? {
            before: text.slice(Math.max(0, start - 180), start),
            after: text.slice(end, end + 180),
          } : {}),
        },
      });
      if (synonymTarget.current !== target) return;
      const normalize = (value: string) =>
        value.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase(language);
      const seen = new Set([normalize(selection)]);
      const singleWord = !/\s/u.test(selection);
      const suggestions = result.flatMap((suggestion) => {
        const replacement = suggestion.replacement.trim();
        const key = normalize(replacement);
        if (!key || seen.has(key) || (singleWord && /\s/u.test(key))) return [];
        if (mode === "plain" && !singleWordPattern.test(replacement)) return [];
        seen.add(key);
        return [{ ...suggestion, replacement }];
      });
      setSynonymSuggestions(suggestions);
      if (!suggestions.length) setSynonymError("No distinct alternatives found for this selection.");
    } catch (error) {
      if (synonymTarget.current === target) setSynonymError(String(error));
    } finally {
      if (synonymTarget.current === target) setSynonymBusy(false);
    }
  }

  function navigateSearch(step: 1 | -1) {
    if (!searchMatches.length) return;
    searchCaret.current = null;
    setSearchIndex((index) => (index + step + searchMatches.length) % searchMatches.length);
    searchInputRef.current?.focus({ preventScroll: true });
  }

  function changeEditorMode(mode: EditorMode) {
    if (mode === editorMode && !searchOpen) return;
    const surface = editorWrapRef.current?.querySelector<HTMLElement>(".writing-editor, .markdown-preview");
    if (surface) {
      if (editorRef.current) rememberSourceCursor(editorRef.current);
      const restored = restoredModeScroll.current;
      const scrollableHeight = Math.max(0, surface.scrollHeight - surface.clientHeight);
      const progress = restored?.surface === surface
        ? restored.progress
        : scrollableHeight > 0 ? Math.min(1, Math.max(0, surface.scrollTop / scrollableHeight)) : 0;
      pendingModeScroll.current = { path: activeFilePath, progress };
    }
    setSearchOpen(false);
    setEditorMode(mode);
  }

  function closeLocalSearch() {
    const view = localSearchViewRef.current;
    const clicked = searchCaret.current;
    const match = searchMatches[activeSearchIndex];
    const offset = clicked && clicked.path === activeFilePath ? clicked.offset : match?.start;
    if (view && offset !== undefined) {
      searchExit.current = {
        path: activeFilePath,
        offset,
        scrollTop: view.scrollTop,
        scrollFraction: view.scrollTop / Math.max(1, view.scrollHeight - view.clientHeight),
      };
    }
    searchCaret.current = null;
    setSearchOpen(false);
  }

  function applySynonym(replacement: string) {
    const target = synonymTarget.current;
    synonymTarget.current = null;
    if (target?.canReplace && target.text === text && target.path === activeFile?.path) {
      const { start, end } = target;
      commitTextChange(
        `${text.slice(0, start)}${replacement}${text.slice(end)}`,
        start + replacement.length,
        start + replacement.length,
        true,
        start,
        end,
      );
      window.requestAnimationFrame(() => {
        editorRef.current?.focus();
        editorRef.current?.setSelectionRange(
          start + replacement.length,
          start + replacement.length,
        );
      });
    } else {
      setSynonymError("The document changed. Select the expression again to find alternatives.");
    }
    setSynonymSuggestions([]);
  }

  async function saveAiKey(apiKey: string) {
    await invoke("save_openai_api_key", { apiKey });
    setAiConfigured(true);
  }

  function updateText(value: string, soundKind?: TypingSoundKind | null) {
    if (soundKind) playTypingSound(soundKind);
    commitTextChange(
      value,
      editorRef.current?.selectionStart ?? value.length,
      editorRef.current?.selectionEnd ?? value.length,
    );
  }
  const showChrome = !focus;

  return (
    <div className={`app-shell ${focus ? "is-focus" : ""}`}>
      {(synonymBusy || synonymError || synonymSuggestions.length > 0) && (
        <div className="synonym-popover">
          <div className="synonym-heading">
            <strong>{synonymMode === "plain" ? "Plain synonyms" : "Literary alternatives"}</strong>
            {synonymTarget.current?.canReplace && (
              <button
                className="synonym-help"
                data-tooltip={`Shortcuts: 1–${synonymSuggestions.length || 5} to choose · Esc to close`}
                aria-label={`Keyboard shortcuts: numbers 1 to ${synonymSuggestions.length || 5} choose a synonym, Escape closes the panel`}
              >
                <Info size={14} />
              </button>
            )}
            <button
              onClick={() => {
                synonymTarget.current = null;
                setSynonymBusy(false);
                setSynonymSuggestions([]);
                setSynonymError("");
              }}
              aria-label="Close synonyms"
            >
              <X size={15} />
            </button>
          </div>
          {synonymBusy && (
            <p className="synonym-status">
              Finding {synonymMode === "plain" ? "synonyms" : "alternatives"} for “{synonymTarget.current?.selection}”…
            </p>
          )}
          {synonymError && <p className="synonym-error">{synonymError}</p>}
          {synonymSuggestions.map((suggestion, index) => synonymTarget.current?.canReplace ? (
            <button
              className="synonym-option"
              key={suggestion.replacement}
              onClick={() => applySynonym(suggestion.replacement)}
            >
              <strong>
                <span className="synonym-index">{index + 1}</span>
                {suggestion.replacement}
              </strong>
              {synonymMode === "literary" && <span>{suggestion.explanation}</span>}
              {synonymMode === "literary" && suggestion.register && <small>{suggestion.register}</small>}
            </button>
          ) : (
            <div className="synonym-option" key={suggestion.replacement}>
              <strong>{suggestion.replacement}</strong>
            </div>
          ))}
        </div>
      )}
      {showChrome && (
        <header className="titlebar">
          <div className="traffic-lights">
            <i />
            <i />
            <i />
          </div>
          <div className="app-title">
            escritool <span>·</span> {titlebarLabel}
          </div>
          <div className="titlebar-actions">
            <button
              className="icon-button has-tooltip"
              data-tooltip={typingSounds ? "Disable typing sounds · ⌘," : "Enable typing sounds · ⌘,"}
              title={typingSounds ? "Disable typing sounds · ⌘," : "Enable typing sounds · ⌘,"}
              aria-label={typingSounds ? "Disable typing sounds" : "Enable typing sounds"}
              aria-pressed={typingSounds}
              onClick={() => setTypingSounds(!typingSounds)}
            >
              {typingSounds ? <Volume2 size={16} /> : <VolumeX size={16} />}
            </button>
            <button
              className="icon-button has-tooltip"
              data-tooltip={
                effectiveTheme === "light"
                  ? "Switch to dark mode"
                  : "Switch to light mode"
              }
              title={
                effectiveTheme === "light"
                  ? "Switch to dark mode"
                  : "Switch to light mode"
              }
              aria-label="Toggle theme"
              onClick={() => setTheme(effectiveTheme === "light" ? "dark" : "light")}
            >
              {effectiveTheme === "light" ? <Sun size={16} /> : <Moon size={16} />}
            </button>
          </div>
        </header>
      )}
      <div className="workspace">
        {showChrome && sidebarOpen && (
          <WorkspaceSidebar
            key={workspacePath}
            workspacePath={workspacePath}
            files={files}
            activeFile={activeFile}
            selectedFolder={selectedFolder}
            expandedFolders={expandedFolders}
            creatingFile={creatingFile}
            fileError={fileError}
            view={view}
            onOpenWorkspace={openWorkspace}
            onOpenFile={openFile}
            onCreateFile={createWorkspaceFile}
            onCreateFolder={createWorkspaceFolder}
            onRenameFile={renameWorkspaceFile}
            onDeleteFile={deleteWorkspaceFile}
            onToggleFolder={toggleWorkspaceFolder}
            onClearError={() => setFileError("")}
            onNavigate={setView}
          />
        )}
        {workspaceSearchOpen && (
          <WorkspaceSearch
            workspacePath={workspacePath}
            draftPath={activeFilePath}
            draftText={text}
            onClose={() => setWorkspaceSearchOpen(false)}
            onSelect={openWorkspaceSearchResult}
          />
        )}
        <main className="main-area">
          {view === "editor" && (
            <>
              <div className="editor-toolbar">
                <button
                  className="icon-button subtle"
                  onClick={() => setSidebarOpen(!sidebarOpen)}
                  aria-label="Toggle sidebar"
                >
                  {sidebarOpen ? (
                    <ChevronLeft size={16} />
                  ) : (
                    <ChevronRight size={16} />
                  )}
                </button>
                <div className="breadcrumb">
                  <span>
                    {activeFile?.relativePath
                      .split("/")
                      .slice(0, -1)
                      .join(" / ") || workspacePath.split("/").filter(Boolean).pop() || "Workspace"}
                  </span>
                  <b>/</b>
                  <strong>
                    {activeFile?.name.replace(/\.md$/i, "") ||
                      "No document selected"}
                  </strong>
                </div>
                <div className="toolbar-spacer" />
                <button
                  type="button"
                  className="icon-button subtle has-tooltip"
                  data-tooltip="Search workspace · ⌘⇧F"
                  aria-label="Search workspace"
                  aria-keyshortcuts="Meta+Shift+F"
                  onClick={() => {
                    setSearchOpen(false);
                    setWorkspaceSearchOpen(true);
                  }}
                >
                  <Search size={16} />
                </button>
                <div className="history-actions">
                  <button
                    className="toolbar-button"
                    onClick={undo}
                    disabled={historyIndex === 0}
                    title="Undo (⌘Z)"
                    aria-label="Undo"
                  >
                    <Undo2
                      className="history-icon"
                      size={18}
                      strokeWidth={2.5}
                    />
                  </button>
                  <button
                    className="toolbar-button"
                    onClick={redo}
                    disabled={historyIndex >= historyRef.current.length}
                    title="Redo (⌘⇧Z)"
                    aria-label="Redo"
                  >
                    <Redo2
                      className="history-icon"
                      size={18}
                      strokeWidth={2.5}
                    />
                  </button>
                </div>
                <button
                  className="dictionary-button has-tooltip"
                  data-tooltip={
                    dictionaryBusy ? "Looking up…" : "Define selected word · ⌘D"
                  }
                  title={
                    dictionaryBusy ? "Looking up…" : "Define selected word · ⌘D"
                  }
                  aria-label="Define selected word"
                  disabled={!selectedWord || dictionaryBusy}
                  onClick={lookupSelectedWord}
                >
                  <BookOpen size={14} />
                </button>
                <button
                  className="toolbar-button has-tooltip alignment-button"
                  data-tooltip={textAlignment === "left" ? "Justify text" : "Align text left"}
                  title={textAlignment === "left" ? "Justify text" : "Align text left"}
                  aria-label={textAlignment === "left" ? "Justify text" : "Align text left"}
                  aria-pressed={textAlignment === "justify"}
                  onClick={() => setTextAlignment(textAlignment === "left" ? "justify" : "left")}
                >
                  {textAlignment === "left" ? <AlignJustify size={15} /> : <AlignLeft size={15} />}
                </button>
                <div className="mode-switch">
                  <button
                    className={displayEditorMode === "source" ? "selected" : ""}
                    onClick={() => changeEditorMode("source")}
                  >
                    Source
                  </button>
                  <button
                    className={displayEditorMode === "preview" ? "selected" : ""}
                    onClick={() => changeEditorMode("preview")}
                  >
                    Preview
                  </button>
                </div>
                <span className="save-state">
                  <span className={`save-dot ${saved ? "saved" : "saving"}`} />
                  {saved ? "Saved" : "Saving…"}
                </span>
                <button
                  className="toolbar-button has-tooltip"
                  data-tooltip={focus ? "Exit focus mode · Esc" : "Enter focus mode · ⌘⌥⇧F"}
                  title={focus ? "Exit focus mode · Esc" : "Enter focus mode · ⌘⌥⇧F"}
                  aria-label={focus ? "Exit focus mode" : "Enter focus mode"}
                  onClick={() => setFocus(!focus)}
                >
                  <Maximize2 size={14} />
                </button>
                <div className="document-options" ref={documentOptionsRef}>
                  <button
                    type="button"
                    ref={documentOptionsButtonRef}
                    className="icon-button subtle"
                    title="More document options"
                    aria-label="More document options"
                    aria-expanded={documentOptionsOpen}
                    aria-controls={documentOptionsOpen ? "document-options-actions" : undefined}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setEditorSelection(readEditorSelection().text.trim());
                      setDocumentOptionsOpen(!documentOptionsOpen);
                    }}
                  >
                    <Ellipsis size={16} />
                  </button>
                  {documentOptionsOpen && (
                    <div className="document-options-actions" id="document-options-actions">
                      <button
                        type="button"
                        disabled={!editorSelection}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => {
                          setDocumentOptionsOpen(false);
                          void requestSynonyms();
                        }}
                      >
                        <Sparkles size={14} aria-hidden="true" />
                        Literary alternatives
                        <kbd>⌘L</kbd>
                      </button>
                      <button
                        type="button"
                        disabled={!singleWordPattern.test(editorSelection)}
                        aria-keyshortcuts="Meta+Shift+L"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => {
                          setDocumentOptionsOpen(false);
                          void requestSynonyms("plain");
                        }}
                      >
                        <BookOpen size={14} aria-hidden="true" />
                        Plain synonyms
                        <kbd>⌘⇧L</kbd>
                      </button>
                    </div>
                  )}
                </div>
              </div>
              <section ref={editorWrapRef} className="editor-wrap" data-editor-font={editorFont}>
                {activeFile && (
                  <div className="editor-meta">
                    <span />
                    <span>{formatLastEdited(activeFile.modifiedAt, language)}</span>
                  </div>
                )}
                {searchOpen && (
                  <div className="search-bar">
                    <Search className="search-icon" size={14} />
                    <input
                      ref={searchInputRef}
                      value={searchQuery}
                      onChange={(event) => {
                        searchCaret.current = null;
                        setSearchQuery(event.target.value);
                        setSearchIndex(0);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          event.stopPropagation();
                          navigateSearch(event.shiftKey ? -1 : 1);
                        }
                      }}
                      placeholder="Search in file…"
                      aria-label="Search in opened file"
                    />
                    <span className="search-count">
                      {searchQuery
                        ? `${activeSearchIndex + 1} / ${searchMatches.length}`
                        : ""}
                    </span>
                    <button
                      onClick={() => navigateSearch(1)}
                      disabled={!searchMatches.length}
                      aria-label="Find next"
                      title="Next match: Enter · Previous match: Shift+Enter"
                    >
                      <CornerDownLeft size={14} />
                    </button>
                    <button
                      onClick={closeLocalSearch}
                      aria-label="Close search"
                    >
                      <X size={15} />
                    </button>
                  </div>
                )}
                {dictionaryResult && (
                  <div className="dictionary-popover">
                    <strong>{selectedWord}</strong>
                    <div
                      className="dictionary-definition"
                      dangerouslySetInnerHTML={{
                        __html: sanitizeDictionaryHtml(dictionaryResult),
                      }}
                    />
                    {dictionaryResult.startsWith("No definition") && (
                      <button
                        className="dictionary-custom"
                        onClick={chooseCustomDictionary}
                      >
                        Choose another dictionary
                      </button>
                    )}
                    <button className="priberam-link" onClick={openInPriberam}>
                      Open in Priberam <ArrowUpRight size={12} />
                    </button>
                    <button
                      onClick={() => setDictionaryResult("")}
                      aria-label="Close definition"
                    >
                      <X size={15} />
                    </button>
                  </div>
                )}
                {!activeFile && !text ? (
                  <div className="editor-welcome">
                    <h1>Welcome</h1>
                    <p>Every story begins with a sentence only you can write.</p>
                    <div className="editor-welcome-icon" aria-hidden="true">
                      <PenLine size={58} strokeWidth={1.35} />
                    </div>
                    <button
                      type="button"
                      title={workspacePath ? "Create note" : "Open workspace (⌘O)"}
                      aria-keyshortcuts={workspacePath ? undefined : "Meta+O"}
                      disabled={creatingFile}
                      onClick={workspacePath ? createWorkspaceFile : openWorkspace}
                    >
                      {workspacePath ? (
                        <Plus size={16} aria-hidden="true" />
                      ) : (
                        <FolderOpen size={16} aria-hidden="true" />
                      )}
                      {workspacePath ? "Create a note" : "Open a workspace"}
                    </button>
                  </div>
                ) : searchOpen ? (
                  <LocalSearchView
                    key={activeFilePath}
                    text={searchSource}
                    matches={searchMatches}
                    activeIndex={activeSearchIndex}
                    viewRef={localSearchViewRef}
                    onCaretClick={(offset) => {
                      searchCaret.current = { path: activeFilePath, offset };
                    }}
                    fontSize={fontSize}
                    textAlignment={textAlignment}
                  />
                ) : editorMode === "source" ? (
                  <textarea
                    key={activeFilePath}
                    ref={editorRef}
                    data-note-path={activeFilePath}
                    aria-label="Writing editor"
                    className="writing-editor"
                    spellCheck
                    value={text}
                    onSelect={(event) => {
                      rememberSourceCursor(event.currentTarget);
                      const selection = readEditorSelection().text.trim();
                      setEditorSelection(selection);
                      setSelectedWord(selection.split(/\s+/u)[0] || "");
                    }}
                    onBlur={(event) => rememberSourceCursor(event.currentTarget)}
                    onChange={(event) => {
                      setEditorSelection(readEditorSelection().text.trim());
                      rememberSourceCursor(event.currentTarget);
                      const inputType = (event.nativeEvent as InputEvent).inputType;
                      const soundKind =
                        inputType === "insertLineBreak"
                          ? "enter"
                          : inputType.startsWith("delete")
                            ? "backspace"
                            : inputType === "insertText"
                              ? event.target.value.endsWith(" ") && !text.endsWith(" ")
                                ? "space"
                                : "key"
                              : null;
                      updateText(event.target.value, soundKind);
                    }}
                    style={{ fontSize, textAlign: textAlignment }}
                  />
                ) : (
                  <MarkdownPreview text={text} fontSize={fontSize} textAlignment={textAlignment} />
                )}
              </section>
              <footer className="statusbar">
                <span>{words} words</span>
                <span>{text.length} characters</span>
                <span className="status-spacer" />
                <button
                  className="daily-count"
                  onClick={() => setView("stats")}
                >
                  <Sparkles className="spark" size={12} />
                  <span className="daily-metrics">
                    <span className="daily-added">+{todayWordsAdded} added</span>
                    <span className="daily-removed">−{todayWordsRemoved} removed</span>
                    <span className="daily-net">{todayNetWords} net</span>
                  </span>
                </button>
                <label className="language-select">
                  <select
                    value={language}
                    onChange={(event) =>
                      setLanguage(event.target.value as WritingLanguage)
                    }
                    aria-label="Writing language"
                  >
                    <option value="en">English</option>
                    <option value="pt-PT">Português (Portugal)</option>
                  </select>
                </label>
              </footer>
            </>
          )}
          {view === "stats" && <StatsLive onBack={() => setView("editor")} />}
          {view === "settings" && (
            <Settings
              theme={theme}
              setTheme={setTheme}
              editorFont={editorFont}
              setEditorFont={setEditorFont}
              fontSize={fontSize}
              setFontSize={setFontSize}
              typingSounds={typingSounds}
              setTypingSounds={setTypingSounds}
              typingVolume={typingVolume}
              setTypingVolume={setTypingVolume}
              typingSoundStyle={typingSoundStyle}
              setTypingSoundStyle={setTypingSoundStyle}
              language={language}
              setLanguage={setLanguage}
              aiConfigured={aiConfigured}
              aiPreferences={aiPreferences}
              saveAiKey={saveAiKey}
              saveAiPreferences={async (value) => {
                await invoke("save_ai_preferences", { preferences: value });
                setAiPreferences(value);
              }}
              onBack={() => setView("editor")}
            />
          )}
        </main>
      </div>
      {focus && (
        <button className="exit-focus" onClick={() => setFocus(false)}>
          Exit focus <kbd>Esc</kbd>
        </button>
      )}
    </div>
  );
}

function formatLastEdited(timestamp: number, language: WritingLanguage) {
  if (!timestamp) return "Last edited date unavailable";
  const editedAt = new Date(timestamp * 1000);
  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - editedAt.getTime()) / 1000));
  if (elapsedSeconds < 60) return "Edited just now";
  if (elapsedSeconds < 3600) return `Edited ${Math.floor(elapsedSeconds / 60)}m ago`;
  if (elapsedSeconds < 86400) return `Edited ${Math.floor(elapsedSeconds / 3600)}h ago`;
  return `Edited ${editedAt.toLocaleDateString(language === "pt-PT" ? "pt-PT" : "en", { day: "numeric", month: "short", year: editedAt.getFullYear() === new Date().getFullYear() ? undefined : "numeric" })}`;
}

function wordChange(previous: string, next: string) {
  const wordPattern = /[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu;
  const previousWordCount = (previous.match(wordPattern) ?? []).length;
  const nextWordCount = (next.match(wordPattern) ?? []).length;
  return {
    wordsAdded: Math.max(0, nextWordCount - previousWordCount),
    wordsRemoved: Math.max(0, previousWordCount - nextWordCount),
  };
}

function sanitizeDictionaryHtml(value: string) {
  const document = new DOMParser().parseFromString(value, "text/html");
  const allowed = new Set([
    "BR",
    "B",
    "STRONG",
    "I",
    "EM",
    "P",
    "UL",
    "OL",
    "LI",
    "SUB",
    "SUP",
  ]);
  const escape = (text: string) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const clean = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return escape(node.textContent ?? "");
    if (!(node instanceof HTMLElement))
      return Array.from(node.childNodes).map(clean).join("");
    const children = Array.from(node.childNodes).map(clean).join("");
    if (!allowed.has(node.tagName)) return children;
    if (node.tagName === "BR") return "<br>";
    return `<${node.tagName.toLowerCase()}>${children}</${node.tagName.toLowerCase()}>`;
  };
  return Array.from(document.body.childNodes).map(clean).join("");
}

function StatsLive({ onBack }: { onBack: () => void }) {
  const [stats, setStats] = useState<DailyStats[]>([]);
  useEffect(() => {
    void invoke<DailyStats[]>("get_writing_stats", { days: 7 })
      .then(setStats)
      .catch(() => setStats([]));
  }, []);
  const today = stats[0] ?? {
    wordsAdded: 0,
    wordsRemoved: 0,
    netWords: 0,
    localDate: "",
  };
  const weekAdded = stats.reduce((total, item) => total + item.wordsAdded, 0);
  const maxAdded = Math.max(1, ...stats.map((item) => item.wordsAdded));
  async function clearStatistics() {
    if (
      !window.confirm(
        "Clear all writing statistics? Your Markdown files will not be changed.",
      )
    )
      return;
    await invoke("clear_statistics");
    setStats([]);
  }
  return (
    <section className="page-view stats-view">
      <PageHeader
        eyebrow="WRITING"
        title="A little every day"
        description="Your writing practice, gathered quietly over time."
        onBack={onBack}
      />
      <div className="stats-grid">
        <div className="stat-card primary">
          <span className="stat-label">WORDS ADDED TODAY</span>
          <strong>{today.wordsAdded}</strong>
          <span>new words</span>
          <div className="progress">
            <i style={{ width: `${Math.min(100, today.wordsAdded / 5)}%` }} />
          </div>
          <small>
            {today.wordsRemoved} words removed · {today.netWords} net
          </small>
        </div>
        <div className="stat-card">
          <span className="stat-label">THIS WEEK</span>
          <strong>{weekAdded}</strong>
          <span>words added</span>
          <small className="positive">{stats.length} active days</small>
        </div>
        <div className="stat-card">
          <span className="stat-label">TODAY NET</span>
          <strong>{today.netWords}</strong>
          <span>net word change</span>
          <small>{today.wordsRemoved} words removed</small>
        </div>
      </div>
      <div className="chart-panel">
        <div className="panel-heading">
          <div>
            <span className="stat-label">DAILY ACTIVITY</span>
            <h2>Words added</h2>
          </div>
          <div className="range-tabs">
            <button className="selected">7 days</button>
            <button>30 days</button>
            <button>90 days</button>
          </div>
        </div>
        <div className="chart">
          <div className="y-axis">
            <span>{maxAdded}</span>
            <span>{Math.round(maxAdded / 2)}</span>
            <span>0</span>
          </div>
          <div className="bars">
            {stats
              .slice()
              .reverse()
              .map((item) => (
                <div className="bar-column" key={item.localDate}>
                  <div
                    className="bar"
                    style={{
                      height: `${Math.max(3, (item.wordsAdded / maxAdded) * 100)}%`,
                    }}
                  />
                  <span>{item.localDate.slice(5)}</span>
                </div>
              ))}
          </div>
        </div>
        <button className="clear-stats" onClick={clearStatistics}>
          Clear statistics
        </button>
      </div>
    </section>
  );
}

function Settings({
  theme,
  setTheme,
  editorFont,
  setEditorFont,
  fontSize,
  setFontSize,
  typingSounds,
  setTypingSounds,
  typingVolume,
  setTypingVolume,
  typingSoundStyle,
  setTypingSoundStyle,
  language,
  setLanguage,
  aiConfigured,
  aiPreferences,
  saveAiKey,
  saveAiPreferences,
  onBack,
}: {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  editorFont: EditorFont;
  setEditorFont: (font: EditorFont) => void;
  fontSize: number;
  setFontSize: (size: number) => void;
  typingSounds: boolean;
  setTypingSounds: (enabled: boolean) => void;
  typingVolume: number;
  setTypingVolume: (volume: number) => void;
  typingSoundStyle: TypingSoundStyle;
  setTypingSoundStyle: (style: TypingSoundStyle) => void;
  language: WritingLanguage;
  setLanguage: (language: WritingLanguage) => void;
  aiConfigured: boolean;
  aiPreferences: AiPreferences;
  saveAiKey: (apiKey: string) => Promise<void>;
  saveAiPreferences: (preferences: AiPreferences) => Promise<void>;
  onBack: () => void;
}) {
  return (
    <section className="page-view settings-view">
      <SettingsBase
        theme={theme}
        setTheme={setTheme}
        editorFont={editorFont}
        setEditorFont={setEditorFont}
        fontSize={fontSize}
        setFontSize={setFontSize}
        typingSounds={typingSounds}
        setTypingSounds={setTypingSounds}
        typingVolume={typingVolume}
        setTypingVolume={setTypingVolume}
        typingSoundStyle={typingSoundStyle}
        setTypingSoundStyle={setTypingSoundStyle}
        language={language}
        setLanguage={setLanguage}
        onBack={onBack}
      />
      <AiSettings
        configured={aiConfigured}
        preferences={aiPreferences}
        save={saveAiKey}
        savePreferences={saveAiPreferences}
      />
    </section>
  );
}

function SettingsBase({
  theme,
  setTheme,
  editorFont,
  setEditorFont,
  fontSize,
  setFontSize,
  typingSounds,
  setTypingSounds,
  typingVolume,
  setTypingVolume,
  typingSoundStyle,
  setTypingSoundStyle,
  language,
  setLanguage,
  onBack,
}: {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  editorFont: EditorFont;
  setEditorFont: (font: EditorFont) => void;
  fontSize: number;
  setFontSize: (size: number) => void;
  typingSounds: boolean;
  setTypingSounds: (enabled: boolean) => void;
  typingVolume: number;
  setTypingVolume: (volume: number) => void;
  typingSoundStyle: TypingSoundStyle;
  setTypingSoundStyle: (style: TypingSoundStyle) => void;
  language: WritingLanguage;
  setLanguage: (language: WritingLanguage) => void;
  onBack: () => void;
}) {
  return (
    <section className="page-view settings-view">
      <PageHeader
        eyebrow="PREFERENCES"
        title="Make it yours"
        description="A quiet space, tuned to the way you think."
        onBack={onBack}
      />
      <div className="settings-section">
        <h2>Appearance</h2>
        <SettingRow label="Theme" hint="Choose how escritool looks">
          <div className="segmented">
            <button
              className={theme === "light" ? "selected" : ""}
              onClick={() => setTheme("light")}
            >
              Light
            </button>
            <button
              className={theme === "dark" ? "selected" : ""}
              onClick={() => setTheme("dark")}
            >
              Dark
            </button>
            <button
              className={theme === "system" ? "selected" : ""}
              onClick={() => setTheme("system")}
            >
              System
            </button>
          </div>
        </SettingRow>
        <SettingRow label="Editor font" hint="The typeface you write in">
          <select
            aria-label="Editor font"
            value={editorFont}
            onChange={(event) => setEditorFont(event.target.value as EditorFont)}
          >
            <option value="literata">Literata</option>
            <option value="georgia">Georgia</option>
            <option value="system-serif">System serif</option>
          </select>
        </SettingRow>
        <SettingRow label="Font size" hint={`${fontSize}px`}>
          <div className="range-control">
            <input
              type="range"
              min="15"
              max="24"
              value={fontSize}
              onChange={(event) => setFontSize(Number(event.target.value))}
            />
            <span>{fontSize}px</span>
          </div>
        </SettingRow>
        <SettingRow
          label="Writing width"
          hint="Comfortable measure for long-form writing"
        >
          <select defaultValue="680 px">
            <option>600 px</option>
            <option>680 px</option>
            <option>760 px</option>
          </select>
        </SettingRow>
      </div>
      <div className="settings-section">
        <h2>Writing</h2>
        <SettingRow
          label="Writing language"
          hint="Used for word counts and dictionary lookup"
        >
          <select
            value={language}
            onChange={(event) =>
              setLanguage(event.target.value as WritingLanguage)
            }
          >
            <option value="en">English</option>
            <option value="pt-PT">Português (Portugal)</option>
          </select>
        </SettingRow>
        <SettingRow
          label="Daily word goal"
          hint="A gentle nudge, not a deadline"
        >
          <div className="number-input">
            <input defaultValue="500" type="number" />
            <span>words</span>
          </div>
        </SettingRow>
        <SettingRow
          label="Typing sounds"
          hint="Subtle typewriter sounds while writing"
        >
          <button
            className={`toggle ${typingSounds ? "enabled" : ""}`}
            aria-label={typingSounds ? "Disable typing sounds" : "Enable typing sounds"}
            aria-pressed={typingSounds}
            onClick={() => setTypingSounds(!typingSounds)}
          >
            <i />
          </button>
        </SettingRow>
        <SettingRow
          label="Sound character"
          hint="Choose the feel of the typing feedback"
        >
          <select
            value={typingSoundStyle}
            onChange={(event) => setTypingSoundStyle(event.target.value as TypingSoundStyle)}
          >
            <option value="typewriter">Typewriter</option>
            <option value="chime">Chime</option>
            <option value="droplet">Droplet</option>
          </select>
        </SettingRow>
        {typingSounds && (
          <SettingRow
            label="Typing sound volume"
            hint={`${Math.round(typingVolume * 100)}% volume`}
          >
            <div className="range-control">
              <input
                type="range"
                min="0.05"
                max="0.4"
                step="0.01"
                value={typingVolume}
                onChange={(event) => setTypingVolume(Number(event.target.value))}
              />
              <span>{Math.round(typingVolume * 100)}%</span>
            </div>
          </SettingRow>
        )}
      </div>
      <div className="settings-section">
        <h2>Dictionary</h2>
        <p className="settings-note">
          Select a dictionary file from the Define button when a word is
          selected. JSON, TSV, CSV, and simple text definitions are supported.
        </p>
      </div>
    </section>
  );
}

function AiSettings({
  configured,
  preferences,
  save,
  savePreferences,
}: {
  configured: boolean;
  preferences: AiPreferences;
  save: (apiKey: string) => Promise<void>;
  savePreferences: (preferences: AiPreferences) => Promise<void>;
}) {
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [provider, setProvider] = useState<AiPreferences["provider"]>(
    preferences.provider,
  );
  const [model, setModel] = useState(preferences.model);
  const [suggestionCount, setSuggestionCount] = useState(
    preferences.suggestionCount,
  );
  const [tone, setTone] = useState(preferences.tone);
  async function handleSave() {
    if (!apiKey.trim()) return;
    setSaving(true);
    setStatus("");
    try {
      await save(apiKey.trim());
      setApiKey("");
      setStatus("Saved securely in macOS Keychain.");
    } catch (error) {
      setStatus(`Could not save key: ${String(error)}`);
    } finally {
      setSaving(false);
    }
  }
  async function handlePreferences() {
    await savePreferences({ provider, model, suggestionCount, tone });
    setStatus("Synonym preferences saved.");
  }
  return (
    <section className="page-view ai-settings">
      <div className="settings-section">
        <h2>AI provider</h2>
        <div className="ai-preference-row">
          <label>
            Provider
            <select
              value={provider}
              onChange={(event) => {
                const next = event.target.value as AiPreferences["provider"];
                setProvider(next);
                if (next === "ollama" && model === "gpt-4o-mini")
                  setModel("llama3.2");
              }}
            >
              <option value="openai">OpenAI</option>
              <option value="ollama">Ollama (local)</option>
            </select>
          </label>
        </div>
        <p className="settings-note">
          {provider === "ollama"
            ? "Uses Ollama on this Mac at 127.0.0.1:11434. Start it with `ollama serve` and make sure the selected model is installed."
            : configured
              ? "OpenAI API key is stored securely in macOS Keychain."
              : "Add an OpenAI API key to enable literary synonyms. It is never stored in the workspace."}
        </p>
        {provider === "openai" && (
          <div className="ai-key-row">
            <input
              type="password"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder="sk-…"
              aria-label="OpenAI API key"
            />
            <button onClick={handleSave} disabled={!apiKey.trim() || saving}>
              {saving ? "Saving…" : "Save key"}
            </button>
          </div>
        )}
        {status && (
          <p
            className={`ai-key-status ${status.startsWith("Could") ? "error" : "success"}`}
          >
            {status}
          </p>
        )}
      </div>
      <div className="settings-section">
        <h2>Synonym preferences</h2>
        <div className="ai-preference-row">
          <label>
            Model
            <input
              value={model}
              onChange={(event) => setModel(event.target.value)}
            />
          </label>
          <label>
            Suggestions
            <select
              value={suggestionCount}
              onChange={(event) =>
                setSuggestionCount(Number(event.target.value))
              }
            >
              <option value={5}>5</option>
              <option value={6}>6</option>
              <option value={7}>7</option>
              <option value={8}>8</option>
            </select>
          </label>
          <label>
            Voice
            <select
              value={tone}
              onChange={(event) => setTone(event.target.value)}
            >
              <option value="literary">Literary</option>
              <option value="poetic">Poetic</option>
              <option value="precise">Precise</option>
              <option value="subtle">Subtle</option>
            </select>
          </label>
        </div>
        <button className="save-preferences" onClick={handlePreferences}>
          Save synonym preferences
        </button>
      </div>
    </section>
  );
}

export default App;

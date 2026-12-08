import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ArrowUpRight,
  AlignJustify,
  AlignLeft,
  BarChart3,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  CornerDownLeft,
  Ellipsis,
  FileText,
  FolderOpen,
  FolderPlus,
  Folder,
  Info,
  Maximize2,
  Moon,
  PenLine,
  Pencil,
  Plus,
  Redo2,
  Search,
  Settings as SettingsIcon,
  Sparkles,
  Sun,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import "./App.css";

type View = "editor" | "stats" | "settings";
type Theme = "light" | "dark";
type EditorMode = "source" | "live" | "preview";
type WritingLanguage = "en" | "pt-PT";
type TypingSoundKind = "key" | "space" | "enter" | "backspace";
type TypingSoundStyle = "typewriter" | "chime" | "droplet";
type TextAlignment = "left" | "justify";

const initialText = "";

type WorkspaceFile = {
  name: string;
  path: string;
  relativePath: string;
  isDirectory: boolean;
  modifiedAt: number;
};

function parentFolders(relativePath: string) {
  const parts = relativePath.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

function visibleWorkspaceEntries(files: WorkspaceFile[], expandedFolders: Set<string>) {
  const byParent = new Map<string, WorkspaceFile[]>();
  for (const file of files) {
    const parent = file.relativePath.slice(0, Math.max(0, file.relativePath.lastIndexOf("/")));
    const siblings = byParent.get(parent) ?? [];
    siblings.push(file);
    byParent.set(parent, siblings);
  }

  const visible: { file: WorkspaceFile; depth: number }[] = [];
  function appendChildren(parent: string, depth: number) {
    for (const file of byParent.get(parent) ?? []) {
      visible.push({ file, depth });
      if (file.isDirectory && expandedFolders.has(file.relativePath)) {
        appendChildren(file.relativePath, depth + 1);
      }
    }
  }
  appendChildren("", 0);
  return visible;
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
  const [theme, setTheme] = useState<Theme>("light");
  const [focus, setFocus] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [text, setText] = useState(initialText);
  const [saved, setSaved] = useState(true);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [fontSize, setFontSize] = useState(18);
  const [editorMode, setEditorMode] = useState<EditorMode>("source");
  const [textAlignment, setTextAlignment] = useState<TextAlignment>(() => localStorage.getItem("escritool.textAlignment") === "left" ? "left" : "justify");
  const [typingSounds, setTypingSounds] = useState(() => localStorage.getItem("escritool.typingSounds") === "true");
  const [typingVolume, setTypingVolume] = useState(() => Number(localStorage.getItem("escritool.typingVolume")) || 0.18);
  const [typingSoundStyle, setTypingSoundStyle] = useState<TypingSoundStyle>(() => localStorage.getItem("escritool.typingSoundStyle") === "chime" ? "chime" : "typewriter");
  const [workspacePath, setWorkspacePath] = useState("");
  const workspacePathRef = useRef("");
  const [creatingFile, setCreatingFile] = useState(false);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [selectedFolder, setSelectedFolder] = useState<WorkspaceFile | null>(null);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [renameDraft, setRenameDraft] = useState<{ file: WorkspaceFile; name: string } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceFile | null>(null);
  const [deleting, setDeleting] = useState(false);
  const fileOperationPath = useRef<string | null>(null);
  const showDeleteDialog = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const focusRenameInput = useCallback((input: HTMLInputElement | null) => {
    input?.focus();
    input?.select();
  }, []);
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [activeFile, setActiveFile] = useState<WorkspaceFile | null>(null);
  const [fileError, setFileError] = useState("");
  const [todayWordsAdded, setTodayWordsAdded] = useState(0);
  const [todayWordsRemoved, setTodayWordsRemoved] = useState(0);
  const [todayNetWords, setTodayNetWords] = useState(0);
  const [language, setLanguage] = useState<WritingLanguage>("pt-PT");
  const [selectedWord, setSelectedWord] = useState("");
  const [dictionaryPath, setDictionaryPath] = useState("");
  const [dictionaryResult, setDictionaryResult] = useState("");
  const [dictionaryBusy, setDictionaryBusy] = useState(false);
  const [synonymSuggestions, setSynonymSuggestions] = useState<
    SynonymSuggestion[]
  >([]);
  const [synonymBusy, setSynonymBusy] = useState(false);
  const [synonymError, setSynonymError] = useState("");
  const synonymTarget = useRef<{
    start: number;
    end: number;
    selection: string;
    text: string;
    path: string | undefined;
  } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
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
  const searchMatches = useMemo(() => {
    if (!searchQuery) return [];
    const matches: number[] = [];
    const haystack = text.toLocaleLowerCase();
    const needle = searchQuery.toLocaleLowerCase();
    let position = 0;
    while ((position = haystack.indexOf(needle, position)) !== -1) {
      matches.push(position);
      position += needle.length;
    }
    return matches;
  }, [text, searchQuery]);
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
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    activeFileRef.current = activeFile;
  }, [activeFile]);
  useEffect(() => {
    localStorage.setItem("escritool.typingSounds", String(typingSounds));
    localStorage.setItem("escritool.typingVolume", String(typingVolume));
    localStorage.setItem("escritool.typingSoundStyle", typingSoundStyle);
    localStorage.setItem("escritool.textAlignment", textAlignment);
  }, [typingSounds, typingVolume, typingSoundStyle, textAlignment]);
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
      if (synonymsOpen && event.key === "Escape") {
        event.preventDefault();
        synonymTarget.current = null;
        setSynonymBusy(false);
        setSynonymSuggestions([]);
        setSynonymError("");
        return;
      }
      if (searchOpen && event.key === "Escape") {
        event.preventDefault();
        setSearchOpen(false);
        return;
      }
      if (
        !event.metaKey &&
        !event.ctrlKey &&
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
        setEditorMode((mode) =>
          mode === "source" ? "live" : mode === "live" ? "preview" : "source",
        );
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
        event.key.toLowerCase() === "f"
      ) {
        event.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === "f"
      ) {
        event.preventDefault();
        setFocus(true);
        return;
      }
      if (event.metaKey && event.shiftKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        setEditorMode((mode) => (mode === "source" ? "live" : "source"));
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
        selectedWord
      ) {
        event.preventDefault();
        void requestSynonyms();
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
    synonymBusy,
    synonymError,
    synonymSuggestions,
  ]);
  useEffect(() => {
    if (searchOpen) window.setTimeout(() => searchInputRef.current?.focus(), 0);
  }, [searchOpen]);
  useEffect(() => {
    function handleSelection() {
      const selection = window.getSelection()?.toString().trim() ?? "";
      if (selection) setSelectedWord(selection.split(/\s+/u)[0] ?? "");
    }
    document.addEventListener("selectionchange", handleSelection);
    return () =>
      document.removeEventListener("selectionchange", handleSelection);
  }, []);
  async function openWorkspace() {
    if (fileOperationPath.current) return;
    setFileError("");
    try {
      const selected = await invoke<string | null>("pick_workspace");
      if (!selected) return;
      const workspaceFiles = await invoke<WorkspaceFile[]>("list_workspace", {
        path: selected,
      });
      setWorkspacePath(selected);
      workspacePathRef.current = selected;
      setRenameDraft(null);
      setFolderName(null);
      setSelectedFolder(null);
      setFiles(workspaceFiles);
      const firstNote = workspaceFiles.find((entry) => !entry.isDirectory);
      setExpandedFolders(new Set(firstNote ? parentFolders(firstNote.relativePath) : []));
      if (firstNote) await openFile(firstNote);
    } catch (error) {
      setFileError(String(error));
    }
  }

  async function createWorkspaceFolder() {
    if (!workspacePath || !folderName?.trim() || creatingFolder) return;
    setCreatingFolder(true);
    setFileError("");
    try {
      const folder = await invoke<WorkspaceFile>("create_workspace_folder", {
        path: workspacePath,
        name: folderName,
      });
      if (workspacePathRef.current !== workspacePath) return;
      setFiles((current) =>
        [...current, folder].sort((a, b) => a.relativePath.localeCompare(b.relativePath)),
      );
      setFolderName(null);
    } catch (error) {
      if (workspacePathRef.current === workspacePath) setFileError(String(error));
    } finally {
      setCreatingFolder(false);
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

  function startRename(file: WorkspaceFile) {
    if (fileOperationPath.current) return;
    setFileError("");
    setRenameDraft({ file, name: file.name.replace(/\.md$/i, "") });
  }

  async function renameWorkspaceFile() {
    if (!renameDraft || fileOperationPath.current) return;
    const { file, name } = renameDraft;
    const isActive = activeFileRef.current?.path === file.path;
    const content = textRef.current;
    fileOperationPath.current = file.path;
    setRenaming(true);
    setFileError("");
    try {
      if (isActive) {
        await requestSave(activeFileRef.current, content);
      } else {
        await saveLoopRef.current;
      }
      const path = await invoke<string>("rename_workspace_file", { path: file.path, name });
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
      setRenameDraft(null);
    } catch (error) {
      setFileError(String(error));
    } finally {
      fileOperationPath.current = null;
      setRenaming(false);
      if (isActive && textRef.current !== content) {
        void requestSave(activeFileRef.current, textRef.current);
      }
    }
  }

  async function deleteWorkspaceFile(file: WorkspaceFile) {
    if (fileOperationPath.current) return;
    fileOperationPath.current = file.path;
    setDeleting(true);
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
      setFiles((current) => current.filter((entry) => entry.path !== file.path));
      setSelectedFolder((current) => current?.path === file.path ? null : current);
      if (file.isDirectory) {
        setExpandedFolders((current) => {
          const next = new Set(current);
          next.delete(file.relativePath);
          return next;
        });
      }
      setRenameDraft((current) => current?.file.path === file.path ? null : current);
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
    } catch (error) {
      setFileError(String(error));
    } finally {
      fileOperationPath.current = null;
      setDeleting(false);
      setDeleteTarget(null);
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
    if (fileOperationPath.current) return;
    try {
      await requestSave(activeFileRef.current, textRef.current);
      const content = await invoke<string>("read_text_file", {
        path: file.path,
      });
      setActiveFile(file);
      activeFileRef.current = file;
      textRef.current = content;
      setText(content);
      setSaved(true);
      historyRef.current = [];
      historyIndexRef.current = 0;
      setHistoryIndex(0);
      setView("editor");
    } catch (error) {
      setFileError(String(error));
    }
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

  async function requestSynonyms() {
    synonymTarget.current = null;
    setSynonymError("");
    setSynonymSuggestions([]);
    const editor = editorRef.current;
    const selected = editor
      ? text.slice(editor.selectionStart, editor.selectionEnd)
      : window.getSelection()?.toString() ?? "";
    const selection = selected.trim();
    const start = editor
      ? editor.selectionStart + selected.length - selected.trimStart().length
      : text.indexOf(selection);
    const end = start + selection.length;
    // Rendered Markdown selections do not carry source offsets.
    if (!selection || start < 0 || (!editor && text.indexOf(selection, start + 1) >= 0)) {
      setSynonymBusy(false);
      setSynonymError("Select the expression in Source mode to find alternatives.");
      return;
    }
    const target = { start, end, selection, text, path: activeFile?.path };
    synonymTarget.current = target;
    setSynonymBusy(true);
    try {
      const result = await invoke<SynonymSuggestion[]>("suggest_synonyms", {
        request: {
          selection,
          before: text.slice(Math.max(0, start - 180), start),
          after: text.slice(end, end + 180),
          language,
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

  function findNext() {
    if (!searchMatches.length) return;
    const matchIndex = searchIndex % searchMatches.length;
    const start = searchMatches[matchIndex];
    const editor = editorRef.current;
    const revealMatch = () => {
      if (!editor) return;
      const maxScroll = Math.max(0, editor.scrollHeight - editor.clientHeight);
      const documentPosition = text.length ? start / text.length : 0;
      editor.scrollTop = Math.max(
        0,
        Math.min(
          maxScroll,
          documentPosition * editor.scrollHeight - editor.clientHeight * 0.45,
        ),
      );
    };
    editor?.focus();
    editor?.setSelectionRange(start, start + searchQuery.length);
    revealMatch();
    window.requestAnimationFrame(() => {
      revealMatch();
      window.requestAnimationFrame(revealMatch);
    });
    setSearchIndex((matchIndex + 1) % searchMatches.length);
  }

  function applySynonym(replacement: string) {
    const target = synonymTarget.current;
    synonymTarget.current = null;
    if (target?.text === text && target.path === activeFile?.path) {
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
            <strong>Literary alternatives</strong>
            <button
              className="synonym-help"
              data-tooltip={`Shortcuts: 1–${synonymSuggestions.length || 5} to choose · Esc to close`}
              aria-label={`Keyboard shortcuts: numbers 1 to ${synonymSuggestions.length || 5} choose a synonym, Escape closes the panel`}
            >
              <Info size={14} />
            </button>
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
              Finding alternatives for “{synonymTarget.current?.selection}”…
            </p>
          )}
          {synonymError && <p className="synonym-error">{synonymError}</p>}
          {synonymSuggestions.map((suggestion, index) => (
            <button
              className="synonym-option"
              key={suggestion.replacement}
              onClick={() => applySynonym(suggestion.replacement)}
            >
              <strong>
                <span className="synonym-index">{index + 1}</span>
                {suggestion.replacement}
              </strong>
              <span>{suggestion.explanation}</span>
              {suggestion.register && <small>{suggestion.register}</small>}
            </button>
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
                theme === "light"
                  ? "Switch to dark mode"
                  : "Switch to light mode"
              }
              title={
                theme === "light"
                  ? "Switch to dark mode"
                  : "Switch to light mode"
              }
              aria-label="Toggle theme"
              onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            >
              {theme === "light" ? <Sun size={16} /> : <Moon size={16} />}
            </button>
          </div>
        </header>
      )}
      <div className="workspace">
        {showChrome && sidebarOpen && (
          <aside
            className="sidebar"
            tabIndex={0}
            aria-label="Workspace sidebar"
            onClick={(event) => {
              if (event.target === event.currentTarget) event.currentTarget.focus();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && event.target === event.currentTarget && activeFile) {
                event.preventDefault();
                startRename(activeFile);
              }
            }}
          >
            <div className="sidebar-top">
              <button
                className="workspace-label workspace-button"
                title="Open workspace (⌘O)"
                aria-keyshortcuts="Meta+O"
                onClick={openWorkspace}
              >
                <FolderOpen className="sidebar-icon" size={15} />{" "}
                {workspacePath
                  ? workspacePath.split("/").pop()
                  : "Open workspace"}
              </button>
              <button
                className="icon-button subtle"
                aria-label="More workspace options"
              >
                <Ellipsis size={16} />
              </button>
            </div>
            <div className="sidebar-section-heading">
              <span>NOTES</span>
              <div className="sidebar-create-actions">
                <button
                  className="icon-button subtle"
                  aria-label="Create note"
                  title={selectedFolder
                    ? `Create note in ${selectedFolder.relativePath}`
                    : workspacePath ? "Create note in workspace root" : "Open a workspace to create a note"}
                  disabled={!workspacePath || creatingFile}
                  onClick={createWorkspaceFile}
                >
                  <Plus size={16} />
                </button>
                <button
                  type="button"
                  className="icon-button subtle"
                  aria-label="Create folder"
                  title={workspacePath ? "Create folder" : "Open a workspace to create a folder"}
                  disabled={!workspacePath || creatingFolder || folderName !== null}
                  onClick={() => {
                    setFileError("");
                    setFolderName("");
                  }}
                >
                  <FolderPlus size={16} />
                </button>
              </div>
            </div>
            <nav className="file-tree" aria-label="Workspace files">
              {folderName !== null && (
                <form className="file-item file-rename-form" onSubmit={(event) => {
                  event.preventDefault();
                  void createWorkspaceFolder();
                }}>
                  <Folder size={14} aria-hidden="true" />
                  <input
                    ref={focusRenameInput}
                    aria-label="Folder name"
                    placeholder="Folder name"
                    value={folderName}
                    readOnly={creatingFolder}
                    onChange={(event) => setFolderName(event.target.value)}
                    onKeyDown={(event) => {
                      event.stopPropagation();
                      if (event.key === "Escape" && !creatingFolder) {
                        event.preventDefault();
                        setFolderName(null);
                        setFileError("");
                      }
                    }}
                  />
                </form>
              )}
              {files.length === 0 && folderName === null ? (
                <button
                  className="empty-files"
                  disabled={creatingFile}
                  onClick={workspacePath ? createWorkspaceFile : openWorkspace}
                >
                  {workspacePath ? "Create your first note" : "Choose a folder to begin"}
                </button>
              ) : (
                visibleWorkspaceEntries(files, expandedFolders).map(({ file, depth }) => file.isDirectory ? (
                  <div className="file-row" key={file.path} style={{ paddingInlineStart: depth * 14 }}>
                    <button
                      type="button"
                      className={`file-item ${selectedFolder?.path === file.path ? "active" : ""}`}
                      aria-pressed={selectedFolder?.path === file.path}
                      aria-expanded={expandedFolders.has(file.relativePath)}
                      onClick={(event) => {
                        event.currentTarget.focus();
                        const expanded = expandedFolders.has(file.relativePath);
                        setExpandedFolders((current) => {
                          const next = new Set(current);
                          if (expanded) next.delete(file.relativePath);
                          else next.add(file.relativePath);
                          return next;
                        });
                        setSelectedFolder(expanded ? null : file);
                      }}
                    >
                      <ChevronRight className="folder-disclosure" size={12} aria-hidden="true" />
                      {expandedFolders.has(file.relativePath) ? (
                        <FolderOpen className="sidebar-icon" size={14} aria-hidden="true" />
                      ) : (
                        <Folder className="sidebar-icon" size={14} aria-hidden="true" />
                      )}
                      <span>{file.name}</span>
                    </button>
                    <div className="file-actions">
                      <button
                        type="button"
                        className="icon-button subtle"
                        title="Delete folder"
                        aria-label={`Delete folder ${file.relativePath}`}
                        onClick={(event) => {
                          event.currentTarget.focus();
                          setDeleteTarget(file);
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="file-row" key={file.path} style={{ paddingInlineStart: depth * 14 }}>
                    {renameDraft?.file.path === file.path ? (
                      <form className="file-item file-rename-form" onSubmit={(event) => {
                        event.preventDefault();
                        void renameWorkspaceFile();
                      }}>
                        <input
                          aria-label="Note name"
                          ref={focusRenameInput}
                          value={renameDraft.name}
                          readOnly={renaming}
                          onChange={(event) => setRenameDraft({ file, name: event.target.value })}
                          onKeyDown={(event) => {
                            event.stopPropagation();
                            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                              event.preventDefault();
                              void renameWorkspaceFile();
                            }
                            if (event.key === "Escape" && !renaming) {
                              event.preventDefault();
                              setRenameDraft(null);
                              setFileError("");
                            }
                          }}
                        />
                        <small>.md</small>
                      </form>
                    ) : (
                      <>
                        <button
                          className={`file-item ${activeFile?.path === file.path ? "active" : ""}`}
                          onClick={(event) => {
                            event.currentTarget.focus();
                            void openFile(file);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" && !event.repeat) {
                              event.preventDefault();
                              event.stopPropagation();
                              startRename(file);
                            }
                          }}
                        >
                          <FileText className="sidebar-icon" size={14} />
                          <span>{file.name.replace(/\.md$/i, "")}</span>
                          <small>.md</small>
                        </button>
                        <div className="file-actions">
                          <button
                            type="button"
                            className="icon-button subtle"
                            title="Rename note"
                            aria-label={`Rename ${file.name}`}
                            onClick={() => startRename(file)}
                          >
                            <Pencil size={13} />
                          </button>
                          <button
                            type="button"
                            className="icon-button subtle"
                            title="Delete note"
                            aria-label={`Delete ${file.name}`}
                            onClick={(event) => {
                              event.currentTarget.focus();
                              setDeleteTarget(file);
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ))
              )}
            </nav>
            {deleteTarget && (
              <dialog
                className="delete-note-dialog"
                aria-labelledby="delete-note-title"
                aria-describedby="delete-note-description"
                ref={showDeleteDialog}
                onKeyDown={(event) => event.stopPropagation()}
                onCancel={(event) => {
                  event.preventDefault();
                  if (!deleting) setDeleteTarget(null);
                }}
              >
                <h2 id="delete-note-title">{deleteTarget.isDirectory ? "Delete folder?" : "Delete note?"}</h2>
                <p id="delete-note-description">
                  “{deleteTarget.relativePath}” will be permanently deleted from the workspace.
                  {deleteTarget.isDirectory && " Only empty folders can be deleted."}
                </p>
                <div className="delete-note-actions">
                  <button type="button" disabled={deleting} onClick={() => setDeleteTarget(null)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="delete-note-confirm"
                    disabled={deleting}
                    onClick={() => void deleteWorkspaceFile(deleteTarget)}
                  >
                    {deleting ? "Deleting…" : deleteTarget.isDirectory ? "Delete folder" : "Delete note"}
                  </button>
                </div>
              </dialog>
            )}
            {fileError && <p className="file-error">{fileError}</p>}
            <div className="sidebar-bottom">
              <button
                className={`nav-item ${view === "stats" ? "active" : ""}`}
                onClick={() => setView("stats")}
              >
                <BarChart3 className="sidebar-icon" size={15} />
                <span>Writing</span>
              </button>
              <button
                className={`nav-item ${view === "settings" ? "active" : ""}`}
                onClick={() => setView("settings")}
              >
                <SettingsIcon className="sidebar-icon" size={15} />
                <span>Preferences</span>
              </button>
            </div>
          </aside>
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
                    className={editorMode === "source" ? "selected" : ""}
                    onClick={() => setEditorMode("source")}
                  >
                    Source
                  </button>
                  <button
                    className={editorMode === "live" ? "selected" : ""}
                    onClick={() => setEditorMode("live")}
                  >
                    Live
                  </button>
                  <button
                    className={editorMode === "preview" ? "selected" : ""}
                    onClick={() => setEditorMode("preview")}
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
                  data-tooltip={focus ? "Exit focus mode · Esc" : "Enter focus mode · ⌘⇧F"}
                  title={focus ? "Exit focus mode · Esc" : "Enter focus mode · ⌘⇧F"}
                  aria-label={focus ? "Exit focus mode" : "Enter focus mode"}
                  onClick={() => setFocus(!focus)}
                >
                  <Maximize2 size={14} />
                </button>
                <button
                  className="icon-button subtle has-tooltip"
                  data-tooltip="More document options · coming soon"
                  title="More document options · coming soon"
                  aria-label="More document options"
                >
                  <Ellipsis size={16} />
                </button>
              </div>
              <section className="editor-wrap">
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
                        setSearchQuery(event.target.value);
                        setSearchIndex(0);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          findNext();
                        }
                      }}
                      placeholder="Search in file…"
                      aria-label="Search in opened file"
                    />
                    <span className="search-count">
                      {searchQuery
                        ? `${searchMatches.length ? (searchIndex % searchMatches.length) + 1 : 0} / ${searchMatches.length}`
                        : ""}
                    </span>
                    <button
                      onClick={findNext}
                      disabled={!searchMatches.length}
                      aria-label="Find next"
                    >
                      <CornerDownLeft size={14} />
                    </button>
                    <button
                      onClick={() => setSearchOpen(false)}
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
                ) : editorMode === "source" ? (
                  <textarea
                    ref={editorRef}
                    aria-label="Writing editor"
                    className="writing-editor"
                    spellCheck
                    value={text}
                    onSelect={(event) =>
                      setSelectedWord(
                        event.currentTarget.value
                          .slice(
                            event.currentTarget.selectionStart,
                            event.currentTarget.selectionEnd,
                          )
                          .trim()
                          .split(/\s+/u)[0] || "",
                      )
                    }
                    onChange={(event) => {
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
                ) : editorMode === "live" ? (
                  <LiveMarkdownEditor
                    text={text}
                    onChange={(value, soundKind) => updateText(value, soundKind)}
                    fontSize={fontSize}
                    textAlignment={textAlignment}
                  />
                ) : (
                  <MarkdownPreview text={text} textAlignment={textAlignment} />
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

function renderInline(text: string): ReactNode[] {
  const tokens = text.split(
    /(\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*|_[^_]+_|`[^`]+`)/g,
  );
  return tokens.map((token, index) => {
    if (token.startsWith("**") || token.startsWith("__"))
      return <strong key={index}>{token.slice(2, -2)}</strong>;
    if (token.startsWith("*") || token.startsWith("_"))
      return <em key={index}>{token.slice(1, -1)}</em>;
    if (token.startsWith("`"))
      return <code key={index}>{token.slice(1, -1)}</code>;
    return <span key={index}>{token}</span>;
  });
}

function MarkdownPreview({ text, textAlignment }: { text: string; textAlignment: TextAlignment }) {
  const blocks = text.split(/\n{2,}/u);
  return (
    <article className="markdown-preview" style={{ textAlign: textAlignment }}>
      {blocks.map((block, index) => {
        const lines = block.split("\n");
        const first = lines[0];
        if (/^###\s/.test(first))
          return <h3 key={index}>{renderInline(first.slice(4))}</h3>;
        if (/^##\s/.test(first))
          return <h2 key={index}>{renderInline(first.slice(3))}</h2>;
        if (/^#\s/.test(first))
          return <h1 key={index}>{renderInline(first.slice(2))}</h1>;
        if (lines.every((line) => /^[-*]\s/.test(line)))
          return (
            <ul key={index}>
              {lines.map((line) => (
                <li key={line}>{renderInline(line.slice(2))}</li>
              ))}
            </ul>
          );
        if (lines.every((line) => /^>\s?/.test(line)))
          return (
            <blockquote key={index}>
              {lines.map((line) => (
                <div key={line}>{renderInline(line.replace(/^>\s?/, ""))}</div>
              ))}
            </blockquote>
          );
        return (
          <p key={index}>
            {lines.map((line, lineIndex) => (
              <span key={line}>
                {renderInline(line)}
                {lineIndex < lines.length - 1 && <br />}
              </span>
            ))}
          </p>
        );
      })}
    </article>
  );
}

function LiveMarkdownEditor({
  text,
  onChange,
  fontSize,
  textAlignment,
}: {
  text: string;
  onChange: (value: string, soundKind?: TypingSoundKind | null) => void;
  fontSize: number;
  textAlignment: TextAlignment;
}) {
  const editorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    // Keep the live DOM (and browser caret) during normal typing. Only replace
    // it when the source changed outside this editor, such as opening a file.
    if (serializeLiveEditor(editor) !== text)
      editor.innerHTML = markdownToHtml(text);
  }, [text]);
  return (
    <div
      ref={editorRef}
      className="markdown-preview live-editor"
      style={{ fontSize, textAlign: textAlignment }}
      contentEditable
      suppressContentEditableWarning
      onInput={(event) => {
        const inputType = (event.nativeEvent as InputEvent).inputType;
        const soundKind =
          inputType === "insertLineBreak"
            ? "enter"
            : inputType.startsWith("delete")
              ? "backspace"
              : inputType === "insertText"
                ? "key"
                : null;
        onChange(serializeLiveEditor(event.currentTarget), soundKind);
      }}
    />
  );
}

function markdownToHtml(markdown: string) {
  const escape = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (value: string) =>
    escape(value)
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/__([^_]+)__/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>")
      .replace(/_([^_]+)_/g, "<em>$1</em>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
  return markdown
    .split(/\n{2,}/u)
    .map((block) => {
      const lines = block.split("\n");
      const first = lines[0];
      if (/^###\s/.test(first)) return `<h3>${inline(first.slice(4))}</h3>`;
      if (/^##\s/.test(first)) return `<h2>${inline(first.slice(3))}</h2>`;
      if (/^#\s/.test(first)) return `<h1>${inline(first.slice(2))}</h1>`;
      if (lines.every((line) => /^[-*]\s/.test(line)))
        return `<ul>${lines.map((line) => `<li>${inline(line.slice(2))}</li>`).join("")}</ul>`;
      if (lines.every((line) => /^>\s?/.test(line)))
        return `<blockquote>${lines.map((line) => inline(line.replace(/^>\s?/, ""))).join("<br>")}</blockquote>`;
      return `<p>${lines.map(inline).join("<br>")}</p>`;
    })
    .join("");
}

function serializeLiveEditor(root: HTMLElement) {
  const inline = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (!(node instanceof HTMLElement))
      return Array.from(node.childNodes).map(inline).join("");
    const content = Array.from(node.childNodes).map(inline).join("");
    if (node.tagName === "STRONG") return `**${content}**`;
    if (node.tagName === "EM") return `*${content}*`;
    if (node.tagName === "CODE") return `\`${content}\``;
    if (node.tagName === "BR") return "\n";
    return content;
  };
  return Array.from(root.children)
    .map((element) => {
      const content = inline(element);
      const tag = element.tagName.toLowerCase();
      if (tag === "h1") return `# ${content}`;
      if (tag === "h2") return `## ${content}`;
      if (tag === "h3") return `### ${content}`;
      if (tag === "ul")
        return Array.from(element.children)
          .map((item) => `- ${inline(item)}`)
          .join("\n");
      if (tag === "blockquote")
        return content
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n");
      return content;
    })
    .join("\n\n");
}

function PageHeader({
  eyebrow,
  title,
  description,
  onBack,
}: {
  eyebrow: string;
  title: string;
  description: string;
  onBack: () => void;
}) {
  return (
    <div className="page-header">
      <button className="back-button" onClick={onBack}>
        <ChevronLeft size={14} /> <span>Back to writing</span>
      </button>
      <span className="eyebrow">{eyebrow}</span>
      <h1>{title}</h1>
      <p>{description}</p>
    </div>
  );
}

function Settings({
  theme,
  setTheme,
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
            <button>System</button>
          </div>
        </SettingRow>
        <SettingRow label="Editor font" hint="The typeface you write in">
          <select defaultValue="Literata">
            <option>Literata</option>
            <option>Georgia</option>
            <option>System serif</option>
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

function SettingRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint: string;
  children: ReactNode;
}) {
  return (
    <div className="setting-row">
      <div>
        <strong>{label}</strong>
        <span>{hint}</span>
      </div>
      {children}
    </div>
  );
}

export default App;

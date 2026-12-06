import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import "./App.css";

type View = "editor" | "stats" | "settings";
type Theme = "light" | "dark";
type EditorMode = "source" | "live" | "preview";
type WritingLanguage = "en" | "pt-PT";

const initialText = "";

type WorkspaceFile = { name: string; path: string; relativePath: string; isDirectory: boolean };
type DailyStats = { localDate: string; wordsAdded: number; wordsRemoved: number; netWords: number };

function Icon({ children, className = "" }: { children: string; className?: string }) {
  return <span className={`icon ${className}`} aria-hidden="true">{children}</span>;
}

function App() {
  const [view, setView] = useState<View>("editor");
  const [theme, setTheme] = useState<Theme>("light");
  const [focus, setFocus] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [text, setText] = useState(initialText);
  const [saved, setSaved] = useState(true);
  const [fontSize, setFontSize] = useState(18);
  const [editorMode, setEditorMode] = useState<EditorMode>("source");
  const [workspacePath, setWorkspacePath] = useState("");
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [activeFile, setActiveFile] = useState<WorkspaceFile | null>(null);
  const [fileError, setFileError] = useState("");
  const [todayWordsAdded, setTodayWordsAdded] = useState(0);
  const [language, setLanguage] = useState<WritingLanguage>("en");
  const [selectedWord, setSelectedWord] = useState("");
  const [dictionaryPath, setDictionaryPath] = useState("");
  const [dictionaryResult, setDictionaryResult] = useState("");
  const [dictionaryBusy, setDictionaryBusy] = useState(false);
  const words = useMemo(() => text.trim() ? text.trim().split(/\s+/u).length : 0, [text]);
  const documentTitle = activeFile?.name.replace(/\.md$/i, "") || (workspacePath ? workspacePath.split("/").pop() : "Writing");
  const titlebarLabel = view === "editor" ? documentTitle : view === "stats" ? "Writing" : "Preferences";

  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => { void refreshTodayStats(); }, [view]);
  useEffect(() => {
    document.title = `lakhavu · ${titlebarLabel}`;
    getCurrentWindow().setTitle(`lakhavu · ${titlebarLabel}`).catch(() => undefined);
  }, [titlebarLabel]);
  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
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
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setFocus(true);
        return;
      }
      if (event.metaKey && event.shiftKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        setEditorMode((mode) => mode === "source" ? "live" : "source");
      }
      if (event.metaKey && !event.shiftKey && event.key.toLowerCase() === "d" && selectedWord) {
        event.preventDefault();
        void lookupSelectedWord();
      }
    }
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [selectedWord, language, dictionaryPath, dictionaryResult, focus]);
  useEffect(() => {
    function handleSelection() {
      const selection = window.getSelection()?.toString().trim() ?? "";
      if (selection) setSelectedWord(selection.split(/\s+/u)[0] ?? "");
    }
    document.addEventListener("selectionchange", handleSelection);
    return () => document.removeEventListener("selectionchange", handleSelection);
  }, []);
  async function openWorkspace() {
    setFileError("");
    try {
      const selected = await invoke<string | null>("pick_workspace");
      if (!selected) return;
      const workspaceFiles = await invoke<WorkspaceFile[]>("list_workspace", { path: selected });
      setWorkspacePath(selected);
      setFiles(workspaceFiles);
      if (workspaceFiles[0]) await openFile(workspaceFiles[0]);
    } catch (error) { setFileError(String(error)); }
  }

  async function refreshTodayStats() {
    try {
      const current = await invoke<DailyStats[]>("get_writing_stats", { days: 1 });
      setTodayWordsAdded(current[0]?.wordsAdded ?? 0);
    } catch { /* The browser preview has no Tauri database. */ }
  }

  async function openFile(file: WorkspaceFile) {
    try {
      const content = await invoke<string>("read_text_file", { path: file.path });
      setActiveFile(file);
      setText(content);
      setSaved(true);
      setView("editor");
    } catch (error) { setFileError(String(error)); }
  }

  async function lookupSelectedWord() {
    if (!selectedWord) return;
    setDictionaryBusy(true);
    try {
      const lookupWord = selectedWord.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      let result = await invoke<string | null>("lookup_bundled_dictionary", { language, word: lookupWord });
      if (!result && dictionaryPath) result = await invoke<string | null>("lookup_dictionary", { path: dictionaryPath, word: selectedWord });
      setDictionaryResult(result || "No definition found in this dictionary.");
    } catch (error) { setDictionaryResult(String(error)); }
    finally { setDictionaryBusy(false); }
  }

  async function chooseCustomDictionary() {
    const selected = await invoke<string | null>("pick_dictionary");
    if (selected) setDictionaryPath(selected);
  }

  async function openInPriberam() {
    const word = selectedWord.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (!word) return;
    const url = `https://dicionario.priberam.org/${encodeURIComponent(word)}`;
    try { await openUrl(url); } catch { window.open(url, "_blank", "noopener,noreferrer"); }
  }

  function updateText(value: string) {
    const change = wordChange(text, value);
    setText(value); setSaved(false);
    if (activeFile && (change.wordsAdded > 0 || change.wordsRemoved > 0)) {
      void invoke("record_edit", { documentPath: activeFile.path, wordsAdded: change.wordsAdded, wordsRemoved: change.wordsRemoved, operationType: change.wordsAdded && change.wordsRemoved ? "replace" : change.wordsAdded ? "insert" : "delete" }).then(refreshTodayStats);
    }
    window.setTimeout(async () => {
      if (activeFile) {
        try { await invoke("write_text_file", { path: activeFile.path, content: value }); setSaved(true); }
        catch (error) { setFileError(String(error)); }
      }
    }, 700);
  }
  const showChrome = !focus;

  return <div className={`app-shell ${focus ? "is-focus" : ""}`}>
    {showChrome && <header className="titlebar"><div className="traffic-lights"><i /><i /><i /></div><div className="app-title">lakhavu <span>·</span> {titlebarLabel}</div><div className="titlebar-actions"><button className="icon-button" aria-label="Toggle theme" onClick={() => setTheme(theme === "light" ? "dark" : "light")}><Icon>{theme === "light" ? "☼" : "☾"}</Icon></button><button className="icon-button" aria-label="Focus mode" onClick={() => setFocus(true)}><Icon>⌗</Icon></button></div></header>}
    <div className="workspace">
      {showChrome && sidebarOpen && <aside className="sidebar"><div className="sidebar-top"><button className="workspace-label workspace-button" onClick={openWorkspace}><span className="workspace-dot" /> {workspacePath ? workspacePath.split("/").pop() : "Open workspace"}</button><button className="icon-button subtle" aria-label="More workspace options">•••</button></div><div className="sidebar-section-heading"><span>NOTES</span><button className="icon-button subtle" aria-label="Open workspace" onClick={openWorkspace}>＋</button></div><nav className="file-tree" aria-label="Workspace files">{files.length === 0 ? <button className="empty-files" onClick={openWorkspace}>Choose a folder to begin</button> : files.map((file) => <button key={file.path} className={`file-item ${activeFile?.path === file.path ? "active" : ""}`} onClick={() => openFile(file)}><Icon>—</Icon><span>{file.relativePath.replace(/\.md$/i, "")}</span><small>.md</small></button>)}</nav>{fileError && <p className="file-error">{fileError}</p>}<div className="sidebar-bottom"><button className={`nav-item ${view === "stats" ? "active" : ""}`} onClick={() => setView("stats")}><Icon>◔</Icon><span>Writing</span></button><button className={`nav-item ${view === "settings" ? "active" : ""}`} onClick={() => setView("settings")}><Icon>⚙</Icon><span>Preferences</span></button></div></aside>}
      <main className="main-area">
        {view === "editor" && <><div className="editor-toolbar"><button className="icon-button subtle" onClick={() => setSidebarOpen(!sidebarOpen)} aria-label="Toggle sidebar">{sidebarOpen ? "‹" : "›"}</button><div className="breadcrumb"><span>{activeFile?.relativePath.split("/").slice(0, -1).join(" / ") || "Drafts"}</span><b>/</b><strong>{activeFile?.name.replace(/\.md$/i, "") || "No document selected"}</strong></div><div className="toolbar-spacer" /><button className="dictionary-button" disabled={!selectedWord || dictionaryBusy} onClick={lookupSelectedWord}>⌕ {dictionaryBusy ? "Looking up…" : "Define"}</button><div className="mode-switch"><button className={editorMode === "source" ? "selected" : ""} onClick={() => setEditorMode("source")}>Source</button><button className={editorMode === "live" ? "selected" : ""} onClick={() => setEditorMode("live")}>Live</button><button className={editorMode === "preview" ? "selected" : ""} onClick={() => setEditorMode("preview")}>Preview</button></div><span className="save-state"><span className={`save-dot ${saved ? "saved" : "saving"}`} />{saved ? "Saved" : "Saving…"}</span><button className="toolbar-button" onClick={() => setFocus(true)}>Focus <kbd>⌘ ⇧ F</kbd></button><button className="icon-button subtle" aria-label="More document options">•••</button></div><section className="editor-wrap"><div className="editor-meta"><span>{activeFile ? "MARKDOWN" : "WELCOME"}</span>&nbsp;<span>{activeFile ? "Last edited just now" : "Open a workspace to begin"}</span></div>{dictionaryResult && <div className="dictionary-popover"><strong>{selectedWord}</strong><div className="dictionary-definition" dangerouslySetInnerHTML={{ __html: sanitizeDictionaryHtml(dictionaryResult) }} />{dictionaryResult.startsWith("No definition") && <button className="dictionary-custom" onClick={chooseCustomDictionary}>Choose another dictionary</button>}<button className="priberam-link" onClick={openInPriberam}>Open in Priberam ↗</button><button onClick={() => setDictionaryResult("")} aria-label="Close definition">×</button></div>}{editorMode === "source" ? <textarea aria-label="Writing editor" className="writing-editor" spellCheck value={text} onSelect={(event) => setSelectedWord(event.currentTarget.value.slice(event.currentTarget.selectionStart, event.currentTarget.selectionEnd).trim().split(/\s+/u)[0] || "")} onChange={(event) => updateText(event.target.value)} style={{ fontSize }} /> : editorMode === "live" ? <LiveMarkdownEditor text={text} onChange={updateText} fontSize={fontSize} /> : <MarkdownPreview text={text} />}</section><footer className="statusbar"><span>{words} words</span><span>{text.length} characters</span><span className="status-spacer" /><button className="daily-count" onClick={() => setView("stats")}><span className="spark">✦</span> {todayWordsAdded} words added today <span className="goal">/ 500</span></button><label className="language-select"><select value={language} onChange={(event) => setLanguage(event.target.value as WritingLanguage)} aria-label="Writing language"><option value="en">English</option><option value="pt-PT">Português (Portugal)</option></select></label></footer></>}
        {view === "stats" && <StatsLive onBack={() => setView("editor")} />}
        {view === "settings" && <Settings theme={theme} setTheme={setTheme} fontSize={fontSize} setFontSize={setFontSize} language={language} setLanguage={setLanguage} onBack={() => setView("editor")} />}
      </main>
    </div>
    {focus && <button className="exit-focus" onClick={() => setFocus(false)}>Exit focus <kbd>Esc</kbd></button>}
  </div>;
}

function wordChange(previous: string, next: string) {
  let start = 0;
  while (start < previous.length && start < next.length && previous[start] === next[start]) start += 1;
  let previousEnd = previous.length;
  let nextEnd = next.length;
  while (previousEnd > start && nextEnd > start && previous[previousEnd - 1] === next[nextEnd - 1]) { previousEnd -= 1; nextEnd -= 1; }
  const wordPattern = /[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu;
  return { wordsAdded: (next.slice(start, nextEnd).match(wordPattern) ?? []).length, wordsRemoved: (previous.slice(start, previousEnd).match(wordPattern) ?? []).length };
}

function sanitizeDictionaryHtml(value: string) {
  const document = new DOMParser().parseFromString(value, "text/html");
  const allowed = new Set(["BR", "B", "STRONG", "I", "EM", "P", "UL", "OL", "LI", "SUB", "SUP"]);
  const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const clean = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return escape(node.textContent ?? "");
    if (!(node instanceof HTMLElement)) return Array.from(node.childNodes).map(clean).join("");
    const children = Array.from(node.childNodes).map(clean).join("");
    if (!allowed.has(node.tagName)) return children;
    if (node.tagName === "BR") return "<br>";
    return `<${node.tagName.toLowerCase()}>${children}</${node.tagName.toLowerCase()}>`;
  };
  return Array.from(document.body.childNodes).map(clean).join("");
}

function StatsLive({ onBack }: { onBack: () => void }) {
  const [stats, setStats] = useState<DailyStats[]>([]);
  useEffect(() => { void invoke<DailyStats[]>("get_writing_stats", { days: 7 }).then(setStats).catch(() => setStats([])); }, []);
  const today = stats[0] ?? { wordsAdded: 0, wordsRemoved: 0, netWords: 0, localDate: "" };
  const weekAdded = stats.reduce((total, item) => total + item.wordsAdded, 0);
  const maxAdded = Math.max(1, ...stats.map((item) => item.wordsAdded));
  async function clearStatistics() {
    if (!window.confirm("Clear all writing statistics? Your Markdown files will not be changed.")) return;
    await invoke("clear_statistics");
    setStats([]);
  }
  return <section className="page-view stats-view"><PageHeader eyebrow="WRITING" title="A little every day" description="Your writing practice, gathered quietly over time." onBack={onBack} /><div className="stats-grid"><div className="stat-card primary"><span className="stat-label">WORDS ADDED TODAY</span><strong>{today.wordsAdded}</strong><span>new words</span><div className="progress"><i style={{ width: `${Math.min(100, today.wordsAdded / 5)}%` }} /></div><small>{today.wordsRemoved} words removed · {today.netWords} net</small></div><div className="stat-card"><span className="stat-label">THIS WEEK</span><strong>{weekAdded}</strong><span>words added</span><small className="positive">{stats.length} active days</small></div><div className="stat-card"><span className="stat-label">TODAY NET</span><strong>{today.netWords}</strong><span>net word change</span><small>{today.wordsRemoved} words removed</small></div></div><div className="chart-panel"><div className="panel-heading"><div><span className="stat-label">DAILY ACTIVITY</span><h2>Words added</h2></div><div className="range-tabs"><button className="selected">7 days</button><button>30 days</button><button>90 days</button></div></div><div className="chart"><div className="y-axis"><span>{maxAdded}</span><span>{Math.round(maxAdded / 2)}</span><span>0</span></div><div className="bars">{stats.slice().reverse().map((item) => <div className="bar-column" key={item.localDate}><div className="bar" style={{ height: `${Math.max(3, item.wordsAdded / maxAdded * 100)}%` }} /><span>{item.localDate.slice(5)}</span></div>)}</div></div><button className="clear-stats" onClick={clearStatistics}>Clear statistics</button></div></section>;
}

function renderInline(text: string): ReactNode[] {
  const tokens = text.split(/(\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*|_[^_]+_|`[^`]+`)/g);
  return tokens.map((token, index) => {
    if (token.startsWith("**") || token.startsWith("__")) return <strong key={index}>{token.slice(2, -2)}</strong>;
    if (token.startsWith("*") || token.startsWith("_")) return <em key={index}>{token.slice(1, -1)}</em>;
    if (token.startsWith("`")) return <code key={index}>{token.slice(1, -1)}</code>;
    return <span key={index}>{token}</span>;
  });
}

function MarkdownPreview({ text }: { text: string }) {
  const blocks = text.split(/\n{2,}/u);
  return <article className="markdown-preview">{blocks.map((block, index) => {
    const lines = block.split("\n");
    const first = lines[0];
    if (/^###\s/.test(first)) return <h3 key={index}>{renderInline(first.slice(4))}</h3>;
    if (/^##\s/.test(first)) return <h2 key={index}>{renderInline(first.slice(3))}</h2>;
    if (/^#\s/.test(first)) return <h1 key={index}>{renderInline(first.slice(2))}</h1>;
    if (lines.every((line) => /^[-*]\s/.test(line))) return <ul key={index}>{lines.map((line) => <li key={line}>{renderInline(line.slice(2))}</li>)}</ul>;
    if (lines.every((line) => /^>\s?/.test(line))) return <blockquote key={index}>{lines.map((line) => <div key={line}>{renderInline(line.replace(/^>\s?/, ""))}</div>)}</blockquote>;
    return <p key={index}>{lines.map((line, lineIndex) => <span key={line}>{renderInline(line)}{lineIndex < lines.length - 1 && <br />}</span>)}</p>;
  })}</article>;
}

function LiveMarkdownEditor({ text, onChange, fontSize }: { text: string; onChange: (value: string) => void; fontSize: number }) {
  const editorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    // Keep the live DOM (and browser caret) during normal typing. Only replace
    // it when the source changed outside this editor, such as opening a file.
    if (serializeLiveEditor(editor) !== text) editor.innerHTML = markdownToHtml(text);
  }, [text]);
  return <div ref={editorRef} className="markdown-preview live-editor" contentEditable suppressContentEditableWarning onInput={(event) => onChange(serializeLiveEditor(event.currentTarget))} style={{ fontSize }} />;
}

function markdownToHtml(markdown: string) {
  const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (value: string) => escape(value).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/__([^_]+)__/g, "<strong>$1</strong>").replace(/\*([^*]+)\*/g, "<em>$1</em>").replace(/_([^_]+)_/g, "<em>$1</em>").replace(/`([^`]+)`/g, "<code>$1</code>");
  return markdown.split(/\n{2,}/u).map((block) => { const lines = block.split("\n"); const first = lines[0]; if (/^###\s/.test(first)) return `<h3>${inline(first.slice(4))}</h3>`; if (/^##\s/.test(first)) return `<h2>${inline(first.slice(3))}</h2>`; if (/^#\s/.test(first)) return `<h1>${inline(first.slice(2))}</h1>`; if (lines.every((line) => /^[-*]\s/.test(line))) return `<ul>${lines.map((line) => `<li>${inline(line.slice(2))}</li>`).join("")}</ul>`; if (lines.every((line) => /^>\s?/.test(line))) return `<blockquote>${lines.map((line) => inline(line.replace(/^>\s?/, ""))).join("<br>")}</blockquote>`; return `<p>${lines.map(inline).join("<br>")}</p>`; }).join("");
}

function serializeLiveEditor(root: HTMLElement) {
  const inline = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (!(node instanceof HTMLElement)) return Array.from(node.childNodes).map(inline).join("");
    const content = Array.from(node.childNodes).map(inline).join("");
    if (node.tagName === "STRONG") return `**${content}**`;
    if (node.tagName === "EM") return `*${content}*`;
    if (node.tagName === "CODE") return `\`${content}\``;
    if (node.tagName === "BR") return "\n";
    return content;
  };
  return Array.from(root.children).map((element) => { const content = inline(element); const tag = element.tagName.toLowerCase(); if (tag === "h1") return `# ${content}`; if (tag === "h2") return `## ${content}`; if (tag === "h3") return `### ${content}`; if (tag === "ul") return Array.from(element.children).map((item) => `- ${inline(item)}`).join("\n"); if (tag === "blockquote") return content.split("\n").map((line) => `> ${line}`).join("\n"); return content; }).join("\n\n");
}

function PageHeader({ eyebrow, title, description, onBack }: { eyebrow: string; title: string; description: string; onBack: () => void }) { return <div className="page-header"><button className="back-button" onClick={onBack}>‹ <span>Back to writing</span></button><span className="eyebrow">{eyebrow}</span><h1>{title}</h1><p>{description}</p></div>; }

function Settings({ theme, setTheme, fontSize, setFontSize, language, setLanguage, onBack }: { theme: Theme; setTheme: (theme: Theme) => void; fontSize: number; setFontSize: (size: number) => void; language: WritingLanguage; setLanguage: (language: WritingLanguage) => void; onBack: () => void }) {
  return <section className="page-view settings-view"><PageHeader eyebrow="PREFERENCES" title="Make it yours" description="A quiet space, tuned to the way you think." onBack={onBack} /><div className="settings-section"><h2>Appearance</h2><SettingRow label="Theme" hint="Choose how lakhavu looks"><div className="segmented"><button className={theme === "light" ? "selected" : ""} onClick={() => setTheme("light")}>Light</button><button className={theme === "dark" ? "selected" : ""} onClick={() => setTheme("dark")}>Dark</button><button>System</button></div></SettingRow><SettingRow label="Editor font" hint="The typeface you write in"><select defaultValue="Literata"><option>Literata</option><option>Georgia</option><option>System serif</option></select></SettingRow><SettingRow label="Font size" hint={`${fontSize}px`}><div className="range-control"><input type="range" min="15" max="24" value={fontSize} onChange={(event) => setFontSize(Number(event.target.value))} /><span>{fontSize}px</span></div></SettingRow><SettingRow label="Writing width" hint="Comfortable measure for long-form writing"><select defaultValue="680 px"><option>600 px</option><option>680 px</option><option>760 px</option></select></SettingRow></div><div className="settings-section"><h2>Writing</h2><SettingRow label="Writing language" hint="Used for word counts and dictionary lookup"><select value={language} onChange={(event) => setLanguage(event.target.value as WritingLanguage)}><option value="en">English</option><option value="pt-PT">Português (Portugal)</option></select></SettingRow><SettingRow label="Daily word goal" hint="A gentle nudge, not a deadline"><div className="number-input"><input defaultValue="500" type="number" /><span>words</span></div></SettingRow></div><div className="settings-section"><h2>Dictionary</h2><p className="settings-note">Select a dictionary file from the Define button when a word is selected. JSON, TSV, CSV, and simple text definitions are supported.</p></div><div className="settings-section"><h2>AI assistance <span className="coming-soon">COMING SOON</span></h2><SettingRow label="Literary synonyms" hint="Contextual alternatives for your selected words"><button className="toggle" aria-label="AI assistance disabled"><i /></button></SettingRow></div></section>;
}

function SettingRow({ label, hint, children }: { label: string; hint: string; children: ReactNode }) { return <div className="setting-row"><div><strong>{label}</strong><span>{hint}</span></div>{children}</div>; }

export default App;

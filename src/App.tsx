import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./App.css";

type View = "editor" | "stats" | "settings";
type Theme = "light" | "dark";
type EditorMode = "source" | "live" | "preview";

const initialText = `The city was still asleep when Mara found the letter.

It had been slipped beneath the blue door sometime during the night, folded twice and sealed with a small circle of red wax. No name. No address. Only three words, written in the careful hand she remembered from childhood:

Come to the river.

Outside, Lisbon gathered itself slowly. The first tram rang in the distance; a gull called from the roofs. Mara held the letter to the morning light and felt, beneath the ordinary hush of the street, the faintest movement of something waiting.`;

type WorkspaceFile = { name: string; path: string; relativePath: string; isDirectory: boolean };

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
  const words = useMemo(() => text.trim() ? text.trim().split(/\s+/u).length : 0, [text]);
  const documentTitle = activeFile?.name.replace(/\.md$/i, "") || (workspacePath ? workspacePath.split("/").pop() : "Writing");
  const titlebarLabel = view === "editor" ? documentTitle : view === "stats" ? "Writing" : "Preferences";

  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => {
    document.title = `lakhavu · ${titlebarLabel}`;
    getCurrentWindow().setTitle(`lakhavu · ${titlebarLabel}`).catch(() => undefined);
  }, [titlebarLabel]);
  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if (event.metaKey && event.shiftKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        setEditorMode((mode) => mode === "source" ? "live" : "source");
      }
    }
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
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

  async function openFile(file: WorkspaceFile) {
    try {
      const content = await invoke<string>("read_text_file", { path: file.path });
      setActiveFile(file);
      setText(content);
      setSaved(true);
      setView("editor");
    } catch (error) { setFileError(String(error)); }
  }

  function updateText(value: string) {
    setText(value); setSaved(false);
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
        {view === "editor" && <><div className="editor-toolbar"><button className="icon-button subtle" onClick={() => setSidebarOpen(!sidebarOpen)} aria-label="Toggle sidebar">{sidebarOpen ? "‹" : "›"}</button><div className="breadcrumb"><span>{activeFile?.relativePath.split("/").slice(0, -1).join(" / ") || "Drafts"}</span><b>/</b><strong>{activeFile?.name.replace(/\.md$/i, "") || "No document selected"}</strong></div><div className="toolbar-spacer" /><div className="mode-switch"><button className={editorMode === "source" ? "selected" : ""} onClick={() => setEditorMode("source")}>Source</button><button className={editorMode === "live" ? "selected" : ""} onClick={() => setEditorMode("live")}>Live</button><button className={editorMode === "preview" ? "selected" : ""} onClick={() => setEditorMode("preview")}>Preview</button></div><span className="save-state"><span className={`save-dot ${saved ? "saved" : "saving"}`} />{saved ? "Saved" : "Saving…"}</span><button className="toolbar-button" onClick={() => setFocus(true)}>Focus <kbd>⌘ ⇧ F</kbd></button><button className="icon-button subtle" aria-label="More document options">•••</button></div><section className="editor-wrap"><div className="editor-meta"><span>{activeFile ? "MARKDOWN" : "WELCOME"}</span>&nbsp;<span>{activeFile ? "Last edited just now" : "Open a workspace to begin"}</span></div>{editorMode === "source" ? <textarea aria-label="Writing editor" className="writing-editor" spellCheck value={text} onChange={(event) => updateText(event.target.value)} style={{ fontSize }} /> : editorMode === "live" ? <LiveMarkdownEditor text={text} onChange={updateText} fontSize={fontSize} /> : <MarkdownPreview text={text} />}</section><footer className="statusbar"><span>{words} words</span><span>{text.length} characters</span><span className="status-spacer" /><button className="daily-count" onClick={() => setView("stats")}><span className="spark">✦</span> 247 words today <span className="goal">/ 500</span></button><span className="language">English <Icon>⌄</Icon></span></footer></>}
        {view === "stats" && <Stats words={words} onBack={() => setView("editor")} />}
        {view === "settings" && <Settings theme={theme} setTheme={setTheme} fontSize={fontSize} setFontSize={setFontSize} onBack={() => setView("editor")} />}
      </main>
    </div>
    {focus && <button className="exit-focus" onClick={() => setFocus(false)}>Exit focus <kbd>Esc</kbd></button>}
  </div>;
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

function Stats({ words, onBack }: { words: number; onBack: () => void }) {
  const bars = [42, 64, 32, 76, 52, 88, 48];
  return <section className="page-view stats-view"><PageHeader eyebrow="WRITING" title="A little every day" description="Your writing practice, gathered quietly over time." onBack={onBack} /><div className="stats-grid"><div className="stat-card primary"><span className="stat-label">TODAY</span><strong>247</strong><span>words written</span><div className="progress"><i style={{ width: "49%" }} /></div><small>49% of your 500 word goal</small></div><div className="stat-card"><span className="stat-label">THIS WEEK</span><strong>{words + 864}</strong><span>words written</span><small className="positive">↑ 18% from last week</small></div><div className="stat-card"><span className="stat-label">STREAK</span><strong>4 <em>days</em></strong><span>current streak</span><small>Best: 12 days</small></div></div><div className="chart-panel"><div className="panel-heading"><div><span className="stat-label">DAILY ACTIVITY</span><h2>Words written</h2></div><div className="range-tabs"><button className="selected">7 days</button><button>30 days</button><button>90 days</button></div></div><div className="chart"><div className="y-axis"><span>500</span><span>250</span><span>0</span></div><div className="bars">{bars.map((height, index) => <div className="bar-column" key={index}><div className="bar" style={{ height: `${height}%` }} /><span>{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][index]}</span></div>)}</div></div></div></section>;
}

function PageHeader({ eyebrow, title, description, onBack }: { eyebrow: string; title: string; description: string; onBack: () => void }) { return <div className="page-header"><button className="back-button" onClick={onBack}>‹ <span>Back to writing</span></button><span className="eyebrow">{eyebrow}</span><h1>{title}</h1><p>{description}</p></div>; }

function Settings({ theme, setTheme, fontSize, setFontSize, onBack }: { theme: Theme; setTheme: (theme: Theme) => void; fontSize: number; setFontSize: (size: number) => void; onBack: () => void }) {
  return <section className="page-view settings-view"><PageHeader eyebrow="PREFERENCES" title="Make it yours" description="A quiet space, tuned to the way you think." onBack={onBack} /><div className="settings-section"><h2>Appearance</h2><SettingRow label="Theme" hint="Choose how lakhavu looks"><div className="segmented"><button className={theme === "light" ? "selected" : ""} onClick={() => setTheme("light")}>Light</button><button className={theme === "dark" ? "selected" : ""} onClick={() => setTheme("dark")}>Dark</button><button>System</button></div></SettingRow><SettingRow label="Editor font" hint="The typeface you write in"><select defaultValue="Literata"><option>Literata</option><option>Georgia</option><option>System serif</option></select></SettingRow><SettingRow label="Font size" hint={`${fontSize}px`}><div className="range-control"><input type="range" min="15" max="24" value={fontSize} onChange={(event) => setFontSize(Number(event.target.value))} /><span>{fontSize}px</span></div></SettingRow><SettingRow label="Writing width" hint="Comfortable measure for long-form writing"><select defaultValue="680 px"><option>600 px</option><option>680 px</option><option>760 px</option></select></SettingRow></div><div className="settings-section"><h2>Writing</h2><SettingRow label="Writing language" hint="Used for word counts and suggestions"><select defaultValue="English"><option>English</option><option>Português (Portugal)</option></select></SettingRow><SettingRow label="Daily word goal" hint="A gentle nudge, not a deadline"><div className="number-input"><input defaultValue="500" type="number" /><span>words</span></div></SettingRow></div><div className="settings-section"><h2>AI assistance <span className="coming-soon">COMING SOON</span></h2><SettingRow label="Literary synonyms" hint="Contextual alternatives for your selected words"><button className="toggle" aria-label="AI assistance disabled"><i /></button></SettingRow></div></section>;
}

function SettingRow({ label, hint, children }: { label: string; hint: string; children: ReactNode }) { return <div className="setting-row"><div><strong>{label}</strong><span>{hint}</span></div>{children}</div>; }

export default App;

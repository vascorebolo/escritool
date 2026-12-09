import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Search, X } from "lucide-react";
import type { WorkspaceFile } from "../WorkspaceSidebar/WorkspaceSidebar";
import "./WorkspaceSearch.css";

export type WorkspaceSearchMatch = {
  file: WorkspaceFile;
  line: number | null;
  excerpt: string;
};

type Props = {
  workspacePath: string;
  draftPath?: string;
  draftText: string;
  onClose: () => void;
  onSelect: (match: WorkspaceSearchMatch, query: string) => Promise<boolean>;
};

function showDialog(dialog: HTMLDialogElement | null) {
  if (dialog && !dialog.open) dialog.showModal();
}

export default function WorkspaceSearch({ workspacePath, draftPath, draftText, onClose, onSelect }: Props) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<WorkspaceSearchMatch[]>([]);
  const [searching, setSearching] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(0);
  const selectedResult = useRef<HTMLButtonElement>(null);
  const term = query.trim();

  useEffect(() => {
    if (!workspacePath || !term) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      try {
        const matches = await invoke<WorkspaceSearchMatch[]>("search_workspace", {
          path: workspacePath,
          query: term,
          draft: draftPath ? { path: draftPath, text: draftText } : null,
        });
        if (current) setResults(matches);
      } catch (error) {
        if (current) setError(String(error));
      } finally {
        if (current) setSearching(false);
      }
    }, 250);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [workspacePath, term, draftPath, draftText]);

  useEffect(() => {
    selectedResult.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  async function openResult(match: WorkspaceSearchMatch) {
    if (opening) return;
    setOpening(true);
    if (!(await onSelect(match, term))) {
      setError("Could not open this note.");
      setOpening(false);
    }
  }

  return (
    <dialog
      className="workspace-search"
      aria-label="Search workspace"
      ref={showDialog}
      onCancel={(event) => {
        event.preventDefault();
        if (!opening) onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div className="workspace-search-input">
        <Search size={17} aria-hidden="true" />
        <input
          aria-label="Search filenames and note contents"
          placeholder="Search filenames and note contents…"
          value={query}
          disabled={!workspacePath || opening}
          autoFocus
          onChange={(event) => {
            const value = event.target.value;
            setQuery(value);
            if (value.trim() === term) return;
            setResults([]);
            setSelected(0);
            setError("");
            setSearching(Boolean(value.trim()));
          }}
          onKeyDown={(event) => {
            if (!results.length || event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setSelected((index) => (index + step + results.length) % results.length);
            }
            if (event.key === "Enter") {
              event.preventDefault();
              void openResult(results[selected]);
            }
          }}
        />
        <button type="button" className="icon-button" aria-label="Close search" disabled={opening} onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      <p className="workspace-search-status" role="status">
        {error || (!workspacePath ? "Open a workspace to search your notes."
          : !term ? "Enter a word or phrase to search the workspace."
          : searching ? "Searching…"
          : !results.length ? "No matches found."
          : results.length === 100 ? "Showing up to 100 matches. Refine your search to narrow the results."
          : `${results.length} ${results.length === 1 ? "match" : "matches"}`)}
      </p>
      <ul className="workspace-search-results">
        {results.map((match, index) => (
          <li key={`${match.file.path}:${match.line ?? "name"}`}>
            <button
              type="button"
              ref={selected === index ? selectedResult : undefined}
              className={selected === index ? "selected" : undefined}
              disabled={opening}
              onClick={() => void openResult(match)}
            >
              <strong>{match.file.relativePath}{match.line === null ? "" : `:${match.line}`}</strong>
              {match.excerpt && <span>{match.excerpt}</span>}
            </button>
          </li>
        ))}
      </ul>
    </dialog>
  );
}

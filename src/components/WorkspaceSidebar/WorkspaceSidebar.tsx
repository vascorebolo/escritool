import { useState } from "react";
import {
  BarChart3,
  ChevronRight,
  Ellipsis,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  Plus,
  Settings as SettingsIcon,
  Trash2,
} from "lucide-react";

export type WorkspaceFile = {
  name: string;
  path: string;
  relativePath: string;
  isDirectory: boolean;
  modifiedAt: number;
};

type SidebarView = "stats" | "settings";

type WorkspaceSidebarProps = {
  workspacePath: string;
  files: WorkspaceFile[];
  activeFile: WorkspaceFile | null;
  selectedFolder: WorkspaceFile | null;
  expandedFolders: Set<string>;
  creatingFile: boolean;
  fileError: string;
  view: "editor" | SidebarView;
  onOpenWorkspace: () => Promise<void>;
  onOpenFile: (file: WorkspaceFile) => Promise<boolean>;
  onCreateFile: () => Promise<void>;
  onCreateFolder: (name: string) => Promise<boolean>;
  onRenameFile: (file: WorkspaceFile, name: string) => Promise<boolean>;
  onDeleteFile: (file: WorkspaceFile) => Promise<boolean>;
  onToggleFolder: (folder: WorkspaceFile) => void;
  onClearError: () => void;
  onNavigate: (view: SidebarView) => void;
};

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

function showDeleteDialog(dialog: HTMLDialogElement | null) {
  if (dialog && !dialog.open) dialog.showModal();
}

function focusNameInput(input: HTMLInputElement | null) {
  input?.focus();
  input?.select();
}

export default function WorkspaceSidebar({
  workspacePath,
  files,
  activeFile,
  selectedFolder,
  expandedFolders,
  creatingFile,
  fileError,
  view,
  onOpenWorkspace,
  onOpenFile,
  onCreateFile,
  onCreateFolder,
  onRenameFile,
  onDeleteFile,
  onToggleFolder,
  onClearError,
  onNavigate,
}: WorkspaceSidebarProps) {
  const [folderName, setFolderName] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [renameDraft, setRenameDraft] = useState<{ file: WorkspaceFile; name: string } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceFile | null>(null);
  const [deleting, setDeleting] = useState(false);

  function startRename(file: WorkspaceFile) {
    if (renaming || deleting) return;
    onClearError();
    setRenameDraft({ file, name: file.name.replace(/\.md$/i, "") });
  }

  async function createWorkspaceFolder() {
    if (!folderName?.trim() || creatingFolder) return;
    setCreatingFolder(true);
    try {
      if (await onCreateFolder(folderName)) setFolderName(null);
    } finally {
      setCreatingFolder(false);
    }
  }

  async function renameWorkspaceFile() {
    if (!renameDraft || renaming) return;
    setRenaming(true);
    try {
      if (await onRenameFile(renameDraft.file, renameDraft.name)) setRenameDraft(null);
    } finally {
      setRenaming(false);
    }
  }

  async function deleteWorkspaceFile(file: WorkspaceFile) {
    if (deleting) return;
    setDeleting(true);
    try {
      if (await onDeleteFile(file)) {
        setRenameDraft((current) => current?.file.path === file.path ? null : current);
      }
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  }

  return (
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
          onClick={onOpenWorkspace}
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
            onClick={onCreateFile}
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
              onClearError();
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
              ref={focusNameInput}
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
                  onClearError();
                }
              }}
            />
          </form>
        )}
        {files.length === 0 && folderName === null ? (
          <button
            className="empty-files"
            disabled={creatingFile}
            onClick={workspacePath ? onCreateFile : onOpenWorkspace}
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
                  onToggleFolder(file);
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
                    ref={focusNameInput}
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
                        onClearError();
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
                      void onOpenFile(file);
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
          onClick={() => onNavigate("stats")}
        >
          <BarChart3 className="sidebar-icon" size={15} />
          <span>Writing</span>
        </button>
        <button
          className={`nav-item ${view === "settings" ? "active" : ""}`}
          onClick={() => onNavigate("settings")}
        >
          <SettingsIcon className="sidebar-icon" size={15} />
          <span>Preferences</span>
        </button>
      </div>
    </aside>
  );
}

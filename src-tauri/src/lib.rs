use chrono::Local;
use flate2::read::GzDecoder;
use rusqlite::{Connection, params};
use serde::Serialize;
use std::fs;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use tauri::Manager;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceFile {
    name: String,
    path: String,
    relative_path: String,
    is_directory: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DailyStats {
    local_date: String,
    words_added: i64,
    words_removed: i64,
    net_words: i64,
}

fn open_database(app: &tauri::AppHandle) -> Result<Connection, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|error| error.to_string())?;
    let connection =
        Connection::open(data_dir.join("lakhavu.sqlite")).map_err(|error| error.to_string())?;
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS edit_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            document_path TEXT NOT NULL,
            local_date TEXT NOT NULL,
            words_added INTEGER NOT NULL DEFAULT 0,
            words_removed INTEGER NOT NULL DEFAULT 0,
            operation_type TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_edit_events_local_date ON edit_events(local_date);",
        )
        .map_err(|error| error.to_string())?;
    Ok(connection)
}

#[tauri::command]
fn record_edit(
    app: tauri::AppHandle,
    document_path: String,
    words_added: i64,
    words_removed: i64,
    operation_type: String,
) -> Result<(), String> {
    if words_added == 0 && words_removed == 0 {
        return Ok(());
    }
    let connection = open_database(&app)?;
    connection.execute(
        "INSERT INTO edit_events (document_path, local_date, words_added, words_removed, operation_type) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![document_path, Local::now().date_naive().to_string(), words_added, words_removed, operation_type],
    ).map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
fn get_writing_stats(app: tauri::AppHandle, days: u32) -> Result<Vec<DailyStats>, String> {
    let connection = open_database(&app)?;
    let mut statement = connection.prepare(
        "SELECT local_date, SUM(words_added), SUM(words_removed), SUM(words_added - words_removed)
         FROM edit_events GROUP BY local_date ORDER BY local_date DESC LIMIT ?1",
    ).map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([days.max(1)], |row| {
            Ok(DailyStats {
                local_date: row.get(0)?,
                words_added: row.get(1)?,
                words_removed: row.get(2)?,
                net_words: row.get(3)?,
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn clear_statistics(app: tauri::AppHandle) -> Result<(), String> {
    let connection = open_database(&app)?;
    connection
        .execute("DELETE FROM edit_events", [])
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
fn pick_workspace() -> Option<String> {
    rfd::FileDialog::new()
        .set_title("Choose a writing workspace")
        .pick_folder()
        .map(|path| path.to_string_lossy().into_owned())
}

#[tauri::command]
fn pick_dictionary() -> Option<String> {
    rfd::FileDialog::new()
        .set_title("Choose a dictionary file")
        .add_filter("Dictionary", &["json", "txt", "csv", "tsv", "dic"])
        .pick_file()
        .map(|path| path.to_string_lossy().into_owned())
}

#[tauri::command]
fn lookup_dictionary(path: String, word: String) -> Result<Option<String>, String> {
    let target = word.trim().to_lowercase();
    if target.is_empty() {
        return Ok(None);
    }
    let contents = fs::read_to_string(&path).map_err(|error| error.to_string())?;
    if path.to_lowercase().ends_with(".json") {
        let value: serde_json::Value =
            serde_json::from_str(&contents).map_err(|error| error.to_string())?;
        if let Some(definition) = value.get(&target).and_then(|value| value.as_str()) {
            return Ok(Some(definition.to_string()));
        }
    }
    for line in contents.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let separator = line
            .find('\t')
            .or_else(|| line.find(" — "))
            .or_else(|| line.find(" - "))
            .or_else(|| line.find(':'));
        if let Some(index) = separator {
            let candidate = line[..index].trim().to_lowercase();
            if candidate == target {
                return Ok(Some(
                    line[index..]
                        .trim_start_matches(['\t', ':', '-', '—', ' '])
                        .trim()
                        .to_string(),
                ));
            }
        }
    }
    Ok(None)
}

#[tauri::command]
fn lookup_bundled_dictionary(
    app: tauri::AppHandle,
    language: String,
    word: String,
) -> Result<Option<String>, String> {
    let folder = if language == "pt-PT" {
        "dict-pt-pt"
    } else {
        "dict-en-en"
    };
    let stem = if language == "pt-PT" {
        "reader.dict-pt"
    } else {
        "reader.dict-en"
    };
    let resource_root = app.path().resource_dir().unwrap_or_default().join("dicts");
    let mut root = resource_root.join(folder);
    if !root.join(format!("{stem}.ifo")).exists() {
        root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../src/dicts")
            .join(folder);
    }
    let idx = fs::read(root.join(format!("{stem}.idx"))).map_err(|error| error.to_string())?;
    let target = word.trim().to_lowercase();
    let mut cursor = 0;
    let mut entry = None;
    while cursor < idx.len() {
        let Some(end) = idx[cursor..].iter().position(|byte| *byte == 0) else {
            break;
        };
        let raw_word = &idx[cursor..cursor + end];
        cursor += end + 1;
        if cursor + 8 > idx.len() {
            break;
        }
        let offset = u32::from_be_bytes(idx[cursor..cursor + 4].try_into().unwrap()) as usize;
        let size = u32::from_be_bytes(idx[cursor + 4..cursor + 8].try_into().unwrap()) as usize;
        cursor += 8;
        if String::from_utf8_lossy(raw_word).to_lowercase() == target {
            entry = Some((offset, size));
            break;
        }
    }
    let Some((offset, size)) = entry else {
        return Ok(None);
    };
    let compressed =
        fs::read(root.join(format!("{stem}.dict.dz"))).map_err(|error| error.to_string())?;
    let mut dictionary = Vec::new();
    GzDecoder::new(Cursor::new(compressed))
        .read_to_end(&mut dictionary)
        .map_err(|error| error.to_string())?;
    if offset + size > dictionary.len() {
        return Err("Dictionary entry is outside the data file.".into());
    }
    Ok(Some(
        String::from_utf8_lossy(&dictionary[offset..offset + size])
            .trim()
            .to_string(),
    ))
}

#[tauri::command]
fn list_workspace(path: String) -> Result<Vec<WorkspaceFile>, String> {
    let root = PathBuf::from(&path);
    if !root.is_dir() {
        return Err("The selected workspace is not a folder.".into());
    }
    let mut files = Vec::new();
    collect_markdown_files(&root, &root, &mut files)?;
    files.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    Ok(files)
}

fn collect_markdown_files(
    root: &Path,
    directory: &Path,
    files: &mut Vec<WorkspaceFile>,
) -> Result<(), String> {
    let entries = fs::read_dir(directory).map_err(|error| error.to_string())?;
    for entry in entries {
        let entry = entry.map_err(|error| error.to_string())?;
        let path = entry.path();
        let metadata = entry.metadata().map_err(|error| error.to_string())?;
        if metadata.is_dir() {
            collect_markdown_files(root, &path, files)?;
        } else if path
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
        {
            let relative = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .into_owned();
            files.push(WorkspaceFile {
                name: entry.file_name().to_string_lossy().into_owned(),
                path: path.to_string_lossy().into_owned(),
                relative_path: relative,
                is_directory: false,
            });
        }
    }
    Ok(())
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(path).map_err(|error| error.to_string())
}

#[tauri::command]
fn write_text_file(path: String, content: String) -> Result<(), String> {
    fs::write(path, content).map_err(|error| error.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            pick_workspace,
            pick_dictionary,
            lookup_dictionary,
            lookup_bundled_dictionary,
            list_workspace,
            read_text_file,
            write_text_file,
            record_edit,
            get_writing_stats,
            clear_statistics
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

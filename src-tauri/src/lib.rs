use async_trait::async_trait;
use chrono::Local;
use flate2::read::GzDecoder;
use keyring::Entry;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{BufRead, BufReader, Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;
use tauri::Manager;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceFile {
    name: String,
    path: String,
    relative_path: String,
    is_directory: bool,
    modified_at: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DailyStats {
    local_date: String,
    words_added: i64,
    words_removed: i64,
    net_words: i64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum SynonymMode {
    #[default]
    Literary,
    Plain,
}

#[derive(Debug, Deserialize)]
struct SynonymRequest {
    selection: String,
    #[serde(default)]
    mode: SynonymMode,
    #[serde(default)]
    before: String,
    #[serde(default)]
    after: String,
    language: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SynonymSuggestion {
    replacement: String,
    #[serde(default)]
    explanation: String,
    register: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiPreferences {
    provider: String,
    model: String,
    suggestion_count: u8,
    tone: String,
}

struct OpenAiKeyState(Mutex<Option<String>>);

#[async_trait]
trait AiProvider {
    async fn suggest_synonyms(
        &self,
        request: &SynonymRequest,
    ) -> Result<Vec<SynonymSuggestion>, String>;
}

struct OpenAiProvider {
    api_key: String,
    model: String,
    suggestion_count: u8,
    tone: String,
}

struct OllamaProvider {
    model: String,
    suggestion_count: u8,
    tone: String,
}

fn synonym_prompt(request: &SynonymRequest, count: u8, tone: &str) -> (String, String) {
    if matches!(request.mode, SynonymMode::Plain) {
        let system = format!(
            "Give up to {count} common, single-word synonyms in the requested language. Use the everyday sense of the word. If it has several common senses, you can give synonyms for any of them. Use natural equivalents even if their grammatical form differs. Do not repeat the input word. Return a JSON object with a suggestions array of strings. For example, for feliz in Portuguese: {{\"suggestions\":[\"contente\",\"alegre\",\"satisfeito\"]}}. For a familiar word, give at least one synonym when possible."
        );
        let user = serde_json::json!({
            "language": request.language,
            "word": request.selection,
        })
        .to_string();
        return (system, user);
    }

    let system = format!(
        "You are a literary editor. Suggest up to {count} distinct replacements for selection ONLY, in a {tone} tone. Use before and after only to infer the selection's meaning and grammar. Never rewrite or suggest a replacement for any text in before or after. Each replacement must fit directly in place of selection and differ from it. For a single word, return single words only. Preserve meaning, grammar, gender, number, and regional language. Return a JSON object with a suggestions array of objects containing replacement, explanation, and register. Return fewer suggestions or an empty array if necessary."
    );
    let user = serde_json::json!({
        "language": request.language,
        "selection": request.selection,
        "before": request.before,
        "after": request.after,
    })
    .to_string();
    (system, user)
}

#[cfg(test)]
#[test]
fn plain_synonyms_send_only_the_word_and_language() {
    let request = SynonymRequest {
        mode: SynonymMode::Plain,
        selection: "feliz".into(),
        language: "pt-PT".into(),
        before: "previous sentence".into(),
        after: "next sentence".into(),
    };
    let (_, payload) = synonym_prompt(&request, 5, "literary");
    let payload: serde_json::Value = serde_json::from_str(&payload).unwrap();
    assert_eq!(payload, serde_json::json!({ "word": "feliz", "language": "pt-PT" }));
}

fn parse_synonym_suggestions(
    content: &str,
    mode: &SynonymMode,
) -> Result<Vec<SynonymSuggestion>, String> {
    let response: serde_json::Value =
        serde_json::from_str(content).map_err(|error| error.to_string())?;
    if matches!(mode, SynonymMode::Plain) {
        let suggestions = response["suggestions"]
            .as_array()
            .or_else(|| response["synonyms"].as_array())
            .or_else(|| response.as_array())
            .ok_or("The AI provider returned an invalid synonyms list. Try again.")?;
        return Ok(suggestions
            .iter()
            .filter_map(|entry| {
                let replacement = entry.as_str().or_else(|| entry["replacement"].as_str())?;
                Some(SynonymSuggestion {
                    replacement: replacement.into(),
                    explanation: String::new(),
                    register: None,
                })
            })
            .collect());
    }

    let suggestions = response["suggestions"]
        .as_array()
        .ok_or("The AI provider returned an invalid suggestions list. Try again.")?;
    Ok(suggestions
        .iter()
        .filter_map(|entry| serde_json::from_value(entry.clone()).ok())
        .collect())
}

#[cfg(test)]
#[test]
fn plain_synonyms_accept_word_lists_and_replacement_objects() {
    let responses = [
        r#"{"suggestions":["contente",{"replacement":"alegre"}]}"#,
        r#"{"synonyms":["contente","alegre"]}"#,
        r#"["contente","alegre"]"#,
    ];
    for response in responses {
        let suggestions = parse_synonym_suggestions(response, &SynonymMode::Plain).unwrap();
        let words: Vec<_> = suggestions.iter().map(|item| item.replacement.as_str()).collect();
        assert_eq!(words, ["contente", "alegre"]);
    }
}

#[async_trait]
impl AiProvider for OllamaProvider {
    async fn suggest_synonyms(
        &self,
        request: &SynonymRequest,
    ) -> Result<Vec<SynonymSuggestion>, String> {
        let client = reqwest::Client::new();
        let (system, user) = synonym_prompt(request, self.suggestion_count, &self.tone);
        let response = client
            .post("http://127.0.0.1:11434/api/chat")
            .json(&serde_json::json!({
                "model": self.model,
                "stream": false,
                "format": "json",
                "think": false,
                "keep_alive": "5m",
                "options": { "temperature": 0.4, "num_predict": 450 },
                "messages": [
                    { "role": "system", "content": system },
                    { "role": "user", "content": user }
                ]
            }))
            .send()
            .await
            .map_err(|error| format!("Could not connect to Ollama at 127.0.0.1:11434: {error}"))?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            return Err(format!("Ollama returned {status}: {body}"));
        }
        let body: serde_json::Value = response.json().await.map_err(|error| error.to_string())?;
        let content = body["message"]["content"]
            .as_str()
            .ok_or("Ollama returned no message content")?;
        parse_synonym_suggestions(content, &request.mode)
    }
}

#[async_trait]
impl AiProvider for OpenAiProvider {
    async fn suggest_synonyms(
        &self,
        request: &SynonymRequest,
    ) -> Result<Vec<SynonymSuggestion>, String> {
        let client = reqwest::Client::new();
        let (system, user) = synonym_prompt(request, self.suggestion_count, &self.tone);
        let response = client.post("https://api.openai.com/v1/chat/completions")
            .bearer_auth(&self.api_key)
            .json(&serde_json::json!({
                "model": self.model,
                "temperature": 0.7,
                "max_completion_tokens": 700,
                "response_format": { "type": "json_object" },
                "messages": [{ "role": "system", "content": system }, { "role": "user", "content": user }]
            }))
            .send().await.map_err(|error| error.to_string())?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            let parsed: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
            let error = &parsed["error"];
            let code = error["code"].as_str().unwrap_or("unknown_code");
            let message = error["message"]
                .as_str()
                .unwrap_or("No additional message returned.");
            return Err(format!("OpenAI returned {status} ({code}): {message}"));
        }
        let body: serde_json::Value = response.json().await.map_err(|error| error.to_string())?;
        let content = body["choices"][0]["message"]["content"]
            .as_str()
            .ok_or("AI provider returned no content")?;
        parse_synonym_suggestions(content, &request.mode)
    }
}

fn keychain_entry() -> Result<Entry, String> {
    Entry::new("com.vascorebolo.escritool", "openai-api-key").map_err(|error| error.to_string())
}

#[tauri::command]
fn save_openai_api_key(
    api_key: String,
    state: tauri::State<'_, OpenAiKeyState>,
) -> Result<(), String> {
    let entry = keychain_entry()?;
    entry
        .set_password(&api_key)
        .map_err(|error| error.to_string())?;
    entry.get_password().map(|_| ()).map_err(|error| {
        format!("Keychain write succeeded but the key could not be read back: {error}")
    })?;
    *state
        .0
        .lock()
        .map_err(|_| "OpenAI key state is unavailable.".to_string())? = Some(api_key);
    Ok(())
}

#[tauri::command]
fn has_openai_api_key(state: tauri::State<'_, OpenAiKeyState>) -> Result<bool, String> {
    if state
        .0
        .lock()
        .map_err(|_| "OpenAI key state is unavailable.".to_string())?
        .is_some()
    {
        return Ok(true);
    }
    Ok(keychain_entry()?.get_password().is_ok())
}

#[tauri::command]
async fn suggest_synonyms(
    app: tauri::AppHandle,
    state: tauri::State<'_, OpenAiKeyState>,
    request: SynonymRequest,
) -> Result<Vec<SynonymSuggestion>, String> {
    if matches!(request.mode, SynonymMode::Plain)
        && (request.selection.is_empty() || request.selection.chars().any(char::is_whitespace))
    {
        return Err("Select one word to find plain synonyms.".into());
    }
    let preferences = get_ai_preferences(app)?;
    if preferences.provider == "ollama" {
        return OllamaProvider {
                model: preferences.model,
                suggestion_count: preferences.suggestion_count,
                tone: preferences.tone,
            }
            .suggest_synonyms(&request)
            .await;
    }
    let api_key = state
        .0
        .lock()
        .map_err(|_| "OpenAI key state is unavailable.".to_string())?
        .clone()
        .or_else(|| keychain_entry().ok().and_then(|entry| entry.get_password().ok()))
        .ok_or_else(|| {
            "Could not read the OpenAI API key from macOS Keychain: no matching entry found"
                .to_string()
        })?;
    OpenAiProvider {
        api_key,
        model: preferences.model,
        suggestion_count: preferences.suggestion_count,
        tone: preferences.tone,
    }
    .suggest_synonyms(&request)
    .await
}

fn open_database(app: &tauri::AppHandle) -> Result<Connection, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|error| error.to_string())?;
    let connection =
        Connection::open(data_dir.join("escritool.sqlite")).map_err(|error| error.to_string())?;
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
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT OR IGNORE INTO app_settings (key, value) VALUES ('ai_model', 'gpt-4o-mini');
         INSERT OR IGNORE INTO app_settings (key, value) VALUES ('ai_provider', 'openai');
         INSERT OR IGNORE INTO app_settings (key, value) VALUES ('ai_suggestion_count', '6');
         INSERT OR IGNORE INTO app_settings (key, value) VALUES ('ai_tone', 'literary');",
        )
        .map_err(|error| error.to_string())?;
    Ok(connection)
}

#[tauri::command]
fn get_ai_preferences(app: tauri::AppHandle) -> Result<AiPreferences, String> {
    let connection = open_database(&app)?;
    let read = |key: &str, fallback: &str| {
        connection
            .query_row(
                "SELECT value FROM app_settings WHERE key = ?1",
                [key],
                |row| row.get::<_, String>(0),
            )
            .unwrap_or_else(|_| fallback.to_string())
    };
    Ok(AiPreferences {
        provider: read("ai_provider", "openai"),
        model: read("ai_model", "gpt-4o-mini"),
        suggestion_count: read("ai_suggestion_count", "6").parse().unwrap_or(6),
        tone: read("ai_tone", "literary"),
    })
}

#[tauri::command]
fn save_ai_preferences(app: tauri::AppHandle, preferences: AiPreferences) -> Result<(), String> {
    let connection = open_database(&app)?;
    connection
        .execute(
            "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('ai_provider', ?1)",
            [&preferences.provider],
        )
        .map_err(|error| error.to_string())?;
    connection
        .execute(
            "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('ai_model', ?1)",
            [&preferences.model],
        )
        .map_err(|error| error.to_string())?;
    connection
        .execute(
            "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('ai_suggestion_count', ?1)",
            [preferences.suggestion_count.to_string()],
        )
        .map_err(|error| error.to_string())?;
    connection
        .execute(
            "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('ai_tone', ?1)",
            [&preferences.tone],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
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

#[derive(Deserialize)]
struct SearchDraft {
    path: String,
    text: String,
}

#[derive(Serialize)]
struct WorkspaceSearchMatch {
    file: WorkspaceFile,
    line: Option<usize>,
    excerpt: String,
}

#[tauri::command]
async fn search_workspace(
    path: String,
    query: String,
    draft: Option<SearchDraft>,
) -> Result<Vec<WorkspaceSearchMatch>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        const LIMIT: usize = 100;
        let query = query.trim().to_lowercase();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let files = list_workspace(path)?;
        let notes = files.iter().filter(|file| !file.is_directory);
        let mut matches: Vec<_> = notes
            .clone()
            .filter(|file| file.name.to_lowercase().contains(&query))
            .take(LIMIT)
            .map(|file| WorkspaceSearchMatch {
                file: file.clone(),
                line: None,
                excerpt: String::new(),
            })
            .collect();

        for file in notes {
            if matches.len() == LIMIT {
                break;
            }
            let reader: Box<dyn BufRead> = if let Some(draft) =
                draft.as_ref().filter(|draft| draft.path == file.path)
            {
                Box::new(Cursor::new(draft.text.as_bytes()))
            } else if let Ok(handle) = fs::File::open(&file.path) {
                Box::new(BufReader::new(handle))
            } else {
                continue;
            };
            for (index, line) in reader.lines().enumerate() {
                let Ok(line) = line else { break };
                let folded = line.to_lowercase();
                if let Some(offset) = folded.find(&query) {
                    let start = folded[..offset].chars().count().saturating_sub(45);
                    let excerpt: String = line.chars().skip(start).take(160).collect();
                    matches.push(WorkspaceSearchMatch {
                        file: file.clone(),
                        line: Some(index + 1),
                        excerpt: if start > 0 { format!("…{excerpt}") } else { excerpt },
                    });
                    if matches.len() == LIMIT {
                        break;
                    }
                }
            }
        }
        Ok(matches)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn create_workspace_file(path: String) -> Result<WorkspaceFile, String> {
    let root = PathBuf::from(path);
    for number in 1.. {
        let name = if number == 1 {
            "Untitled.md".to_string()
        } else {
            format!("Untitled {number}.md")
        };
        let path = root.join(&name);
        match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(_) => {
                return Ok(WorkspaceFile {
                    relative_path: name.clone(),
                    name,
                    path: path.to_string_lossy().into_owned(),
                    is_directory: false,
                    modified_at: std::time::SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_secs(),
                });
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("Could not create the note: {error}")),
        }
    }
    unreachable!()
}

#[tauri::command]
fn create_workspace_folder(path: String, name: String) -> Result<WorkspaceFile, String> {
    let name = name.trim();
    if name.is_empty()
        || matches!(name, "." | "..")
        || name.contains(['/', '\\'])
        || name.chars().any(char::is_control)
    {
        return Err("Enter a folder name without path separators.".into());
    }

    let path = PathBuf::from(path).join(name);
    fs::create_dir(&path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            "A file or folder with that name already exists.".into()
        } else {
            format!("Could not create the folder: {error}")
        }
    })?;
    Ok(WorkspaceFile {
        name: name.into(),
        path: path.to_string_lossy().into_owned(),
        relative_path: name.into(),
        is_directory: true,
        modified_at: Local::now().timestamp().max(0) as u64,
    })
}

#[tauri::command]
fn rename_workspace_file(path: String, name: String) -> Result<String, String> {
    let name = name.trim();
    let stem = name
        .get(..name.len().saturating_sub(3))
        .filter(|_| name.to_ascii_lowercase().ends_with(".md"))
        .unwrap_or(name);
    if stem.trim().is_empty()
        || matches!(stem, "." | "..")
        || stem.contains(['/', '\\'])
        || stem.chars().any(char::is_control)
    {
        return Err("Enter a note name without path separators.".into());
    }

    let source = PathBuf::from(path);
    let destination = source.with_file_name(format!("{stem}.md"));
    if source != destination {
        fs::hard_link(&source, &destination).map_err(|error| {
            if error.kind() == std::io::ErrorKind::AlreadyExists {
                "A note with that name already exists.".into()
            } else {
                format!("Could not rename the note: {error}")
            }
        })?;
        if let Err(error) = fs::remove_file(&source) {
            return match fs::remove_file(&destination) {
                Ok(()) => Err(format!("Could not rename the note: {error}")),
                Err(rollback) => Err(format!(
                    "Could not remove the old name ({error}) or undo the new name ({rollback}). Both names may still exist."
                )),
            };
        }
    }
    Ok(destination.to_string_lossy().into_owned())
}

#[tauri::command]
fn delete_workspace_file(path: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    if !path
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
    {
        return Err("Only Markdown notes can be deleted.".into());
    }
    fs::remove_file(path).map_err(|error| format!("Could not delete the note: {error}"))
}

#[tauri::command]
fn delete_workspace_folder(path: String) -> Result<(), String> {
    fs::remove_dir(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::DirectoryNotEmpty {
            "Only empty folders can be deleted.".into()
        } else {
            format!("Could not delete the folder: {error}")
        }
    })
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
        if metadata.is_dir() || path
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
                is_directory: metadata.is_dir(),
                modified_at: metadata
                    .modified()
                    .ok()
                    .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
                    .map(|duration| duration.as_secs())
                    .unwrap_or_default(),
            });
        }
        if metadata.is_dir() {
            collect_markdown_files(root, &path, files)?;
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
    fs::OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(path)
        .and_then(|mut file| file.write_all(content.as_bytes()))
        .map_err(|error| error.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(OpenAiKeyState(Mutex::new(None)))
        .setup(|app| {
            let stored = keychain_entry()
                .ok()
                .and_then(|entry| entry.get_password().ok());
            if let Ok(mut state) = app.state::<OpenAiKeyState>().0.lock() {
                *state = stored;
            }
            Ok(())
        })
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            pick_workspace,
            pick_dictionary,
            lookup_dictionary,
            lookup_bundled_dictionary,
            save_openai_api_key,
            has_openai_api_key,
            suggest_synonyms,
            get_ai_preferences,
            save_ai_preferences,
            list_workspace,
            search_workspace,
            create_workspace_file,
            create_workspace_folder,
            rename_workspace_file,
            delete_workspace_file,
            delete_workspace_folder,
            read_text_file,
            write_text_file,
            record_edit,
            get_writing_stats,
            clear_statistics
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

# Escritool

Escritool is a focused desktop writing app for plain Markdown files, built with Tauri, React, and TypeScript. Open a local folder as a workspace, organize your notes in the sidebar, and press **⌘E** to switch between editing Markdown in Source and reading it in Preview.

![Escritool welcome screen with the workspace sidebar and Markdown editor toolbar](docs/escritool-welcome.png)

## Writing in a workspace

Press **⌘O** to open a folder. The sidebar lets you create notes and folders, rename notes, and delete notes or empty folders after confirmation. Click a folder to expand it and choose where the next note will be created. Changes to open notes are saved automatically.

## Search

Press **⌘⇧F** to search Markdown filenames and contents across the workspace, including unsaved edits in the current note. Use the arrow keys to browse results and Enter to open one. Content results jump to the matching line in Source mode. **⌘F** searches the current note, and **⌘⌥⇧F** enters Focus mode.

## Definitions

Select a word and press **⌘D**, or click the book icon in the editor toolbar. Escritool searches its bundled English or European Portuguese dictionary according to the language selected in the status bar. Bundled lookups work offline and require no AI provider.

If a word is missing, choose a custom dictionary from the definition panel and run the lookup again. Custom dictionaries can be JSON mappings of words to definitions or plain-text entries such as `word: definition`. For Portuguese words, **Open in Priberam** opens an online lookup in your browser.

## Plain synonyms

For a quick thesaurus lookup, select one word and press **⌘⇧L**, or choose **Plain synonyms** from the editor's **⋯** menu. It uses the configured AI provider and sends only the selected word and writing language.

## Literary synonyms

In **Source** mode, select a word or expression and press **⌘L**. Escritool sends the selection and a short excerpt on either side to the configured AI provider so suggestions can fit the sentence's meaning and grammar. Each result includes a replacement and a brief explanation. Click a result or press its number to replace the original selection. Press **Esc** to dismiss the panel.

Under **Preferences**, choose a provider and set the model, tone, and number of suggestions. The list may be shorter than requested when the app filters duplicates, unchanged text, or malformed suggestions. The OpenAI option sends the excerpt to OpenAI and uses an API key saved in macOS Keychain.

### Run synonyms locally with Ollama

1. [Install Ollama for macOS](https://docs.ollama.com/macos) and launch it. If you use the CLI and the server is stopped, run `ollama serve` and leave it running.
2. In a terminal, download a local model. Escritool initially suggests [Llama 3.2](https://ollama.com/library/llama3.2) when you switch from its default OpenAI model.

   ```sh
   ollama pull llama3.2
   ```

3. In Escritool's **Preferences**, choose **Ollama (local)**, enter `llama3.2` or the exact tag of another installed local model, and click **Save synonym preferences**.
4. Select some text and press **⌘L** to try it.

Escritool connects to Ollama at `127.0.0.1:11434`. With a downloaded local model, synonym requests stay on your machine and require no OpenAI key. If Escritool cannot connect, check that Ollama is running. If the model is missing, use `ollama list` to check the installed tags. See the [Ollama CLI reference](https://docs.ollama.com/cli) for more commands.

## Development

With Node.js, npm, Rust, and the macOS command-line build tools installed, run:

```sh
npm install
npm run tauri dev
```

## Package for macOS

From the repository root, install the locked dependencies and run the Tauri release build:

```sh
npm ci
npm run tauri build
```

Tauri builds the production frontend and Rust backend, then puts the bundles in these directories by default:

- `src-tauri/target/release/bundle/macos/` contains the `.app`. Open it directly or copy it to Applications.
- `src-tauri/target/release/bundle/dmg/` contains the `.dmg` installer. Open it and drag the app into Applications.

To build just the app bundle, run `npm run tauri build -- --bundles app`. The installed app runs without the development server. Ollama remains a separate install for local synonym suggestions. See the [Tauri app bundle guide](https://v2.tauri.app/distribute/macos-application-bundle/) and [DMG guide](https://v2.tauri.app/distribute/dmg/).

The default build targets your Rust toolchain's architecture. To produce one build for both Apple Silicon and Intel Macs, install both Rust targets and request a universal build:

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run tauri build -- --target universal-apple-darwin
```

Universal bundles go under `src-tauri/target/universal-apple-darwin/release/bundle/`. Before distributing a build outside your own Mac, see [Tauri's macOS signing and notarization guide](https://v2.tauri.app/distribute/sign/macos/).

## Application identity

The application bundle identifier is `com.vascorebolo.escritool`. Application data is stored in the `escritool.sqlite` database, and the OpenAI credential uses the `com.vascorebolo.escritool` macOS Keychain service.

## Recommended IDE setup

- [VS Code](https://code.visualstudio.com/) + [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer)

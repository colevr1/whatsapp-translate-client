# WhatsApp Translate for Codex

<img src="build/icon.png" alt="WhatsApp Translate icon" width="128" align="right">

A WhatsApp client for your Mac that translates your chats automatically, powered by the **[OpenAI Codex CLI](https://github.com/openai/codex)**.

> **The Mac app includes Codex.** Sign in with your ChatGPT account to translate. You can still chat without translation.

## Install on a Mac

Download the Apple Silicon build from the [latest release](../../releases/latest).

1. Quit the old app with ⌘Q. Unzip the download.
2. Drag **WhatsApp Translate.app** into Applications. Replace the old copy if prompted. Your local history and linked account are stored separately.
3. Open WhatsApp Translate. If Codex needs a sign-in, run **Setup Codex.command** from the download and sign in with ChatGPT.
4. If you see a QR code, scan it using **WhatsApp → Settings → Linked devices → Link a device** on your phone.

The app is ad-hoc signed. If macOS blocks a trusted copy on first launch, use **System Settings → Privacy & Security → Open Anyway**.

## Features

- WhatsApp login by QR code. The session persists, and the client reconnects on its own.
- Chat list with search, unread counts, groups and contacts. Full history is synced from your phone.
- Messages: text, photos, videos, voice notes and documents, stickers, replies, reactions, edits and deletions, and delivery and read ticks.
- Sending text and files, including replies.
- Sending a translation as a voice message, spoken by an OpenAI voice.
- Translating the voice messages you receive, one click at a time.
- Everything is stored on your Mac: the chats in SQLite, the photos and files as files.

### Translation (per chat)

Translation starts automatically the first time you open a chat. Use the **Translate** switch to turn it off.

- **Read in** sets the language shown under incoming messages. It starts in Italian.
- **Send in** sets the language for replies. It starts in French.
- Both lists offer **Moroccan Darija (Arabic)** and **Moroccan Darija (Latin)**. Latin uses Moroccan chat spelling (Arabizi), including numbers such as 3, 7 and 9. Choose each script independently per chat. Existing Darija selections keep Arabic script.
- The sliders button opens **Translation settings**. Automatic follows the highest-priority visible model in your Codex catalog. You can pick a specific model per chat or refresh the list. On upgrade, the previous GPT-6-Luna default switches to Automatic. You can select it again manually.

With translation on, press Enter or click **Preview**. Edit the translated draft, then choose **Send translation** or **Send original**. The app keeps the original locally under the sent message. With translation off, Enter sends directly.

Saved chats open while WhatsApp reconnects and Codex checks the available models. The app translates incoming messages in batches of up to 15 and reuses saved translations.

### Received voice messages

Click **Translate** under a voice message you received. Codex writes down what it says and translates it, visible only to you. It uses your ChatGPT sign-in, so it needs no API key, and it only happens when you click. It needs a Codex model that accepts audio, such as GPT-6.3-Astra.

### Sending voice messages

Preview a translation, click **Create voice message**, listen, then click **Send voice message**. The contact gets a normal WhatsApp voice message. The spoken text and your original appear under it in the app, visible only to you.

Click the gear button to choose what creates the voices:

- **Codex** uses your ChatGPT sign-in and needs no API key. It relies on an experimental Codex feature, so a Codex update could break it. It speaks with your ChatGPT voice: picking another one here also changes it in ChatGPT. It records in real time, so long messages take longer.
- **OpenAI API** needs a key from [platform.openai.com/api-keys](https://platform.openai.com/api-keys), billed separately from ChatGPT and stored in your Mac's Keychain. It adds a choice of model, speed and reasoning effort. It uses `gpt-realtime-2.1-mini` through the Realtime API: OpenAI's text-to-speech models (`tts-1`, `gpt-4o-mini-tts`) shut down on January 6, 2027, and this is their documented replacement.

Both let you set a speaking style and play a test. If you saved a key before this choice existed, the app stays on the API until you switch.

- The model may not read a text word for word, so the app compares what it said with your text and warns you if they differ.
- OpenAI's usage policies require you to tell people that the voice is AI. The app doesn't do this for you.

## Privacy

- Your chats, photos and files are stored only on your Mac, in `~/Library/Application Support/WhatsApp Translate/` (or `data/` when run from source).
- Messages in chats with translation on are sent to OpenAI through Codex, together with the 3 messages before each one. Switch **Translate** off in a chat to keep it entirely local.
- Creating a voice message sends that translated text to OpenAI, through Codex or the API, as chosen in Settings. Translating a voice message you received sends that recording to OpenAI through Codex. Neither happens until you click the button.
- Linking a different WhatsApp account deletes the previous account's local chats, so two accounts never mix.
- The local server listens on `127.0.0.1` only.

## Run from source

Requirements: Node.js 22.5 or newer (it uses the built-in `node:sqlite`), and the [Codex CLI](https://github.com/openai/codex), signed in (`codex login`).

```bash
npm install
npm start
```

Open http://localhost:3210 and scan the QR code. Or run it as the desktop app:

```bash
npm run app
```

## Build the Mac app

```bash
npm run dist
```

This builds `dist/WhatsApp Translate/`. The build fetches the latest stable Codex release from GitHub, checks its SHA-256 digest and bundles it with its license and notice. The app uses a newer stable CLI on your PATH if present.

- `WhatsApp Translate.app`: the desktop app (Electron), Apple Silicon by default. Use `npm run dist -- --arch=x64` for Intel Macs or `--arch=universal` for both.
- `Setup Codex.command`: helps you sign in to Codex.
- `READ ME FIRST.txt`: setup steps for the people you share it with.

The app is ad-hoc signed, not notarized (that needs an Apple Developer ID), so macOS blocks the setup script until the user clicks **Open Anyway** in System Settings → Privacy & Security (right-click → Open no longer works on macOS 15+). The script then unblocks the app. The app writes a log to `~/Library/Logs/WhatsApp Translate/`. Run `npm run icon` to regenerate the icon from `build/icon.svg`.

## Notes

- Codex only speaks over a live WebRTC call, so the app's window makes that call and records it. The microphone is never used: the app sends noise too faint to hear, because the voice only runs while it receives sound.
- To listen to or create a voice message, Codex runs through its app-server, which would load your own Codex setup. The app switches off its tools, plugins and MCP servers for that run, and sends nothing if any is still connected.
- Codex runs with `--ignore-user-config` (so your MCP servers aren't loaded), at the lowest supported reasoning effort, in a read-only sandbox and an empty working directory. The prompt treats messages as untrusted text.
- This client uses [Baileys](https://github.com/WhiskeySockets/Baileys), an unofficial WhatsApp Web protocol library. WhatsApp doesn't officially support third-party clients, so use it at your own risk.
- Environment variables: `PORT` (default 3210), `WA_DATA_DIR` (default `./data`), `TRANSLATE_MODEL` (default automatic), `MY_LANGUAGE` (default Italian), `THEIR_LANGUAGE` (default French), `CODEX_BIN`, `OPENAI_API_KEY` (used instead of the key in Settings), `WA_LOG_LEVEL`.
- Not affiliated with, endorsed by, or sponsored by WhatsApp, Meta or OpenAI.

## License

[WTFPL](LICENSE): do what the f*ck you want to.

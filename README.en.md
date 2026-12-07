# Usopp

Usopp is a desktop TCP/UDP data relay tool built with Tauri v2. It transparently forwards messages between a platform server and field terminals, with live traffic inspection, protocol-aware parsing, multi-task isolation, tray background mode, auto-update, and a zh-CN / zh-TW / English interface. Current version: **v0.1.11**.

中文门面文档：[README.md](README.md)（中文为主，含英文摘要）。

![Usopp main window: task tree, view tabs, overview stats and activity charts](docs/screenshots/overview.png)

> Demo data is shown; see the [live RR/LR traffic view](docs/screenshots/data.png) for message details.

## Contents

- [Features](#features)
- [Download & install](#download--install)
- [Quick start](#quick-start)
- [Supported protocols](#supported-protocols)
- [Build from source](#build-from-source)
- [Documentation](#documentation)
- [License & community](#license--community)

## Features

- **Bidirectional TCP/UDP relay**: one independent relay instance per task. For TCP, platform connection and local listening are independent; forwarding starts when both sides are ready. For UDP, local ports are bound and platform replies are routed back by the terminal address learned from upstream reports.
- **Live traffic and message parsing**: RR (platform → terminal) and LR (terminal → platform) are color-coded with millisecond timestamps, hex/text toggle, and content or direction filters. History is unlimited and uses virtual scrolling; events can be exported as a log. The parse panel shows frame info and business fields.
- **System tray background mode**: on first close, choose minimize-to-tray or exit. Click the tray icon or "Show window" to restore; "Exit" quits the app.
- **Auto-update**: check for updates in Settings; the default manifest source is CNB, and the source can be switched between CNB and GitHub (CNB by default).
- **Three UI languages**: Settings → General → Language switches instantly among Simplified Chinese, Traditional Chinese and English. Press `Cmd + ,` (macOS) or `Ctrl + ,` (Windows / Linux) to open Settings.
- **Multiple tasks and parameters**: the task tree groups tasks into Running / Stopped and filters by name, address or protocol. Each tab holds one isolated instance. Task parameters can be exported as JSON; manual send and send history are supported.

## Download & install

Pick either platform for your OS — both host the same version from the same source.

| Platform | Repository                                                     | v0.1.11 Release                                                   | Assets                                                                                    |
| -------- | -------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| CNB      | [cnb.cool/jackytse/usopp](https://cnb.cool/jackytse/usopp)     | [v0.1.11](https://cnb.cool/jackytse/usopp/-/releases/tag/v0.1.11) | Windows / macOS / Linux installers, minisign signatures and `latest.json` update manifest |
| GitHub   | [github.com/jackytse/usopp](https://github.com/jackytse/usopp) | [v0.1.11](https://github.com/jackytse/usopp/releases/tag/v0.1.11) | Windows / macOS / Linux unsigned installers plus sha256 checksums                         |

GitHub packages are **unsigned** (same pattern as zoro); in-app updates still read the **CNB** manifest, so keep the default CNB update source. If your OS warns about unsigned apps, follow the OS guidance or use the signed CNB assets.

## Quick start

### TCP relay

1. Click `+` on the left or "New task" at the top, choose TCP; the task appears under Stopped.
2. In Relay config, fill in the **platform address** and **port** (URL optional), then click "Connect to server".
3. Fill in the **local listening port** and click "Start listening" to wait for a terminal. Platform connection and local listening are independent; traffic flows only when both are up.
4. Once both sides are ready, messages are forwarded transparently in both directions and appear as RR / LR entries in Live data.
5. When done, click "Disconnect / Stop listening" to release the port, or close the task tab.

### UDP relay

1. Create a UDP task and fill in the platform IP/port and local port in Relay config.
2. The **terminal address** is filled in automatically from terminal reports and is read-only; it is cleared after one minute without reports. UDP is connectionless, so the UI uses "configured / reported" wording rather than "connected".
3. Click "Start listening": terminal messages are forwarded to the platform and platform replies are routed back to the terminal address.
4. Click "Stop listening" to release the port immediately; the status returns to "not listening".

### Live data, parsing and manual send

- Hover a message row for the parse and copy icons; the parse icon opens the detail panel, the copy icon copies the raw message.
- Toggle "Hex display" for byte format, and use the search box to filter by content or RR / LR. "Clear" only clears the view; "Export" saves all events as a log.
- Manual send provides separate inputs for the platform and the terminal, plus draft filling and a reverse-chronological send history.

## Supported protocols

Choose a protocol under Relay config → Relay & parsing. Switching reparses current messages immediately; "No parsing" shows raw frames.

| Protocol                    | Task type | Parsed content                                                                           |
| --------------------------- | --------- | ---------------------------------------------------------------------------------------- |
| JT/T 808-2011 / 2013 / 2019 | TCP       | Message header, escape restoration, checksum, 0x0200 location data                       |
| JT/T 1078-2016              | TCP       | 0x9101 / 0x9102 audio-video signaling                                                    |
| EWin TA200 extension        | TCP       | Recording commands, extended 0x0200 fields, 0x0F02 fake-shutdown heartbeat battery level |
| BSJ 2929 (standby)          | UDP       | 2929 header, main command, pseudo IP and BCD-encoded location data                       |
| No parsing (raw)            | TCP / UDP | Raw hex / text only                                                                      |

Original protocol documents are archived under `docs/protocols/` as the authoritative reference for parsing; see [protocol archive](docs/protocols/README.md) for the list and SHA-256 checksums.

## Build from source

Requirements:

- Node.js **≥ 22.12.0**
- pnpm
- Rust **≥ 1.77.2** (see `rust-version` in `src-tauri/Cargo.toml`)
- Tauri v2 platform prerequisites (Xcode Command Line Tools on macOS, WebView2 / MSVC Build Tools on Windows, webkit2gtk on Linux, etc. — see the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/))

```bash
# 1. Install frontend dependencies
pnpm install

# 2. Run the desktop app in development mode
pnpm tauri dev

# Browser-only preview (without a Tauri window)
pnpm dev

# 3. Build the frontend into dist/
pnpm build
```

Development conventions and quality gates: [CONTRIBUTING.md](CONTRIBUTING.md). This is a pnpm workspace; `vite-plus` (`vp`) powers the check / test / build scripts.

## Documentation

- [docs/README.md](docs/README.md): categorized index of all design documents. **Documents 01–10 are internal R&D design docs, not user documentation**; end users only need this README.
- [docs/system_design.md](docs/system_design.md): current system design after the Vue cutover.
- [docs/protocols/README.md](docs/protocols/README.md): protocol archive list, parsing implementation mapping and SHA-256 verification.
- [CHANGELOG.md](CHANGELOG.md): release notes.

## License & community

- License: [MIT](LICENSE), Copyright (c) 2026 Jacky Tse.
- CNB: <https://cnb.cool/jackytse/usopp> ｜ Releases: <https://cnb.cool/jackytse/usopp/-/releases>
- GitHub: <https://github.com/jackytse/usopp> ｜ Releases: <https://github.com/jackytse/usopp/releases>
- The in-app Settings → About page also links to both source repositories.

Issues and suggestions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution workflow.

# ModelProbe

<p align="center">
  <strong>Verify AI API endpoints, model authenticity, capabilities, and keys in seconds.</strong><br/>
  Desktop workbench &amp; headless CLI for macOS, Windows, and Linux.
</p>

<p align="center">
  <a href="https://github.com/james-6-23/ModelProbe/releases/latest"><img alt="Latest Release" src="https://img.shields.io/github/v/release/james-6-23/ModelProbe?color=1A82FF&label=release" /></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-1f2937" />
  <img alt="Tauri" src="https://img.shields.io/badge/Tauri-2.x-24C8D8?logo=tauri&logoColor=white" />
  <img alt="Rust" src="https://img.shields.io/badge/Rust-stable-DEA584?logo=rust&logoColor=white" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-22c55e" />
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

---

## Overview

**ModelProbe** is a focused desktop tool and CLI for testing AI API endpoints — whether official provider APIs, OpenAI-compatible relays (New API, One API, OpenRouter, LiteLLM), or local servers (Ollama, LM Studio, vLLM).

Paste an endpoint snippet or URL + key, and ModelProbe tells you which protocol it speaks, lists its models grouped by prefix, verifies which models genuinely respond, flags spoofed or downgraded models, and checks key balances or rate-limit tiers.

Both the desktop app and the `modelprobe` CLI share the same Rust engine (`modelprobe-core`). Plaintext API keys stay strictly inside Rust and never cross IPC into the frontend WebView.

---

## Download & Install

Grab prebuilt binaries from **[GitHub Releases](https://github.com/james-6-23/ModelProbe/releases/latest)**:

| Platform | Packages | Notes |
| :--- | :--- | :--- |
| **macOS** (13.0+) | `.dmg` | Universal binary (Apple Silicon M1–M4 + Intel) |
| **Windows** (x64 / ARM64) | `-setup.exe` · `.msi` · `-portable.zip` | `-portable.zip` includes both GUI and `modelprobe.exe` CLI |
| **Linux** (x64 / ARM64) | `.deb` · `.AppImage` · `.rpm` | Native `x86_64` and `aarch64` builds |
| **Headless CLI** | `modelprobe-cli-*.tar.gz` | Standalone binary for macOS and Linux |

- **In-app updates**: Installed builds can check and apply signed updates directly under **Settings → About & Updates**.
- **macOS first launch**: Community builds use ad-hoc signing. If Gatekeeper blocks first launch after moving to `/Applications`, run:
  ```bash
  sudo xattr -rd com.apple.quarantine /Applications/ModelProbe.app
  ```

---

## Features

- **Zero-friction paste**: Paste chat messages, `.env` blocks, `curl` commands, or wrapped keys. ModelProbe extracts the base URL, multiple API keys, provider hints, and candidate models automatically (append `#` to a URL to use it verbatim without appending `/v1/...`).
- **4-protocol zero-token discovery**: Detects **OpenAI Chat**, **OpenAI Responses**, **Anthropic Messages**, and **Google Gemini Native**, fetches `/models`, infers capabilities from `models.dev`, and queries read-only quota/balance endpoints before sending any billable generation request.
- **Model authenticity & capability probes**:
  - Bounded concurrency (`1..=8`) with automatic `429` backoff (`Retry-After`) and instant cancellation.
  - Measures TTFT and streaming throughput (`tok/s`), detects model ID mismatches (spoofed/downgraded models) and repetition loops, and infers official OpenAI / Anthropic account tiers from rate-limit headers.
  - Optional active micro-probes for **Vision**, **Tool Calling**, **Reasoning**, and **Structured JSON Output**, plus a multi-turn streaming chat playground.
- **Batch Key Pool**: Paste multiple keys for the same endpoint to test liveness and balances concurrently, prune invalid keys, and copy valid keys in newline or comma-separated format.
- **Menu bar quick-probe & client export**: Optional menu bar / system tray popover for 1-click clipboard probing and full-key copying from saved presets, plus ready-to-paste client configs (Cherry Studio, Claude Code, Codex, Cursor, `.env`, `curl`).
- **Verification History & HTTP inspection**: Local SQLite history with model filter, host hover preview, run-to-run diff comparison, and full sanitized HTTP request/response payload inspection.
- **Outbound proxy**: Built-in `HTTP`, `HTTPS`, `SOCKS5`, and `SOCKS5h` proxy configuration with live connectivity testing in Settings and `--proxy` in the CLI.

---

## Headless CLI (`modelprobe test`)

Run endpoint verification directly in terminals, servers, or CI pipelines:

```bash
# Probe specific models and output a Markdown table
modelprobe test https://api.example.com/v1 sk-your-key \
  --models gpt-4o-mini,claude-sonnet-4-5 \
  --format markdown

# Fail CI exit code if any model is spoofed/mismatched, routing via SOCKS5 proxy
MODELPROBE_KEY=sk-your-key modelprobe test https://api.example.com/v1 \
  --profile identity \
  --proxy socks5h://127.0.0.1:7890 \
  --strict

# Probe a local keyless server (Ollama / LM Studio / vLLM)
modelprobe test http://127.0.0.1:11434/v1
```

### CLI Options

| Option | Default | Description |
| :--- | :--- | :--- |
| `<URL>` | *(required)* | Base URL (suffix `#` for raw URL mode without path auto-joining) |
| `[KEY]` | `MODELPROBE_KEY` | Optional API key (omit for keyless local servers) |
| `--models` | all chat models | Comma-separated model IDs to probe |
| `--protocol` | `auto` | `auto` · `openai-chat` · `openai-responses` · `anthropic` · `gemini` |
| `--profile` | `identity` | `identity` · `ping` · `deep` · `custom` (pair with `--custom-prompt`) |
| `--custom-prompt` | — | Custom user prompt when `--profile custom` is selected |
| `--concurrency` | `3` | Concurrent model probes (`1..=8`) |
| `--format` | `telegram` | `telegram` · `markdown` · `json` |
| `--proxy` | `MODELPROBE_PROXY` | Outbound proxy URL (`http://`, `https://`, `socks5://`, `socks5h://`) |
| `--language` | `en` | Probe prompt language (`en` or `zh-CN`) |
| `--full-key` | `false` | Include unmasked API key in report (masked by default) |
| `--strict` | `false` | Treat model mismatch (suspected fake model) as exit code `1` |

### Exit Codes

- `0`: Every probed model passed.
- `1`: At least one model failed (or returned a mismatched model under `--strict`).
- `2`: Probe could not run (invalid arguments, unreachable endpoint, or zero testable models).

---

## Security & Privacy

- **Zero plaintext keys over IPC**: The WebView references saved secrets via opaque handles (`ephemeral`, `preset`, `historyRun`). Stored keys are bound to their normalized host and are never sent to a different host.
- **Cross-host redirect protection**: Probe HTTP clients block cross-host `30x` redirects so `Authorization` headers cannot leak to third-party origins.
- **Local-only storage**: Presets, history, and settings live on your machine with owner-only permissions (`0700` directory, `0600` SQLite & settings files on Unix).

---

## Development

### Prerequisites

- **Rust** stable toolchain (see `rust-toolchain.toml`)
- **Node.js** 24+ and **pnpm** 12+
- Platform WebView dependencies (Xcode Command Line Tools on macOS; WebView2 on Windows; `libwebkit2gtk-4.1-dev` and `libayatana-appindicator3-dev` on Ubuntu/Debian)

### Commands

```bash
# Install frontend dependencies
pnpm install

# Launch desktop app in Tauri dev mode
pnpm app

# Launch browser-only UI preview (uses deterministic mock IPC)
pnpm dev

# Run checks and unit tests
cargo test --workspace
pnpm typecheck
pnpm test

# Build production desktop bundle for current OS
pnpm app:build
```

### Repository Layout

| Path | Purpose |
| :--- | :--- |
| `crates/modelprobe-core` | Pure-Rust discovery, probing, capability checks, and SQLite store |
| `crates/modelprobe-cli` | Headless `modelprobe` CLI binary |
| `src-tauri` | Tauri v2 desktop shell, system tray popover, native menus, and IPC |
| `src` | React 18 + TypeScript + Tailwind UI (Endpoint Lab, History, Settings, Tray Popover) |
| `CONTRACT.md` | Frontend–backend IPC contract specification |

---

## License

MIT

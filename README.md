<div align="center">

<img src="./src/assets/brand-logo.png" width="92" height="92" alt="ModelProbe Logo" />

# ModelProbe

**The native desktop workbench &amp; CLI for verifying AI API endpoints, model authenticity, capabilities, and keys.**

[![Latest Release](https://img.shields.io/github/v/release/james-6-23/ModelProbe?style=flat-square&color=1A82FF&label=Release)](https://github.com/james-6-23/ModelProbe/releases/latest)
[![macOS](https://img.shields.io/badge/macOS-Universal%20(Apple%20Silicon%20%2B%20Intel)-111827?style=flat-square&logo=apple&logoColor=white)](https://github.com/james-6-23/ModelProbe/releases/latest)
[![Windows](https://img.shields.io/badge/Windows-x64%20%26%20ARM64-0078D4?style=flat-square&logo=windows&logoColor=white)](https://github.com/james-6-23/ModelProbe/releases/latest)
[![Linux](https://img.shields.io/badge/Linux-x64%20%26%20ARM64-FCC624?style=flat-square&logo=linux&logoColor=black)](https://github.com/james-6-23/ModelProbe/releases/latest)
[![Built with Tauri v2 & Rust](https://img.shields.io/badge/Tauri%20v2-Rust-DEA584?style=flat-square&logo=rust&logoColor=white)](https://tauri.app)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981?style=flat-square)](#license)

<p>
  <a href="#download">Download</a> ·
  <a href="#highlights">Highlights</a> ·
  <a href="#product-tour">Product Tour</a> ·
  <a href="#headless-cli">Headless CLI</a> ·
  <a href="#security-architecture">Security</a> ·
  <a href="#development">Development</a>
</p>

<p>
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

<br/>

<img src="./docs/images/endpoint-lab.png" width="100%" alt="ModelProbe Endpoint Lab — Live Multi-Protocol Probing, Fake Model Detection & HTTP Inspector" />

</div>

<br/>

## Why ModelProbe?

Testing a new AI API endpoint — whether an official provider key, an OpenAI-compatible relay (*New API, One API, OpenRouter, LiteLLM*), or a local inference server (*Ollama, LM Studio, vLLM*) — usually means juggling `curl` scripts, guessing protocol paths, and hoping `"gpt-5"` isn't silently routed to a cheaper model.

**ModelProbe** turns that into a 5-second workflow: paste any raw chat snippet, URL, or key list, and get instant protocol verification, model authenticity checks, streaming latency metrics, quota balances, and ready-to-use client configs — powered by a pure-Rust engine where plaintext API keys never leave native memory.

<a id="highlights"></a>

<table>
  <tr>
    <td width="50%" valign="top">
      <h4>Zero-Friction Omni-Paste</h4>
      <p>Paste messy chat messages, <code>.env</code> blocks, <code>curl</code> snippets, or wrapped keys (including non-<code>sk-</code> tokens). ModelProbe extracts base URLs, multiple keys, and model hints automatically. Append <code>#</code> to any URL for verbatim raw-path mode.</p>
    </td>
    <td width="50%" valign="top">
      <h4>4-Protocol Zero-Token Discovery</h4>
      <p>Automatically probes <strong>OpenAI Chat</strong>, <strong>OpenAI Responses</strong>, <strong>Anthropic Messages</strong>, and <strong>Google Gemini Native</strong>, pulls <code>/models</code>, maps capabilities via <code>models.dev</code>, and checks read-only account balances at zero token cost.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>Fake-Model &amp; Tier Detection</h4>
      <p>Measures streaming <strong>TTFT</strong> and <strong>tok/s</strong>, flags returned-model mismatches (spoofed or downgraded relays) and repetition loops, and infers official OpenAI (Tier 1–5) &amp; Anthropic (Tier 1–4) rate-limit tiers from response headers.</p>
    </td>
    <td width="50%" valign="top">
      <h4>Active Capability Micro-Probes</h4>
      <p>Go beyond metadata claims: run live micro-probes to verify whether a model truly supports <strong>Vision</strong>, <strong>Tool Calling</strong>, <strong>Reasoning</strong>, and <strong>Structured JSON</strong>, or chat directly in the streaming Playground.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>Batch Key Pool &amp; 1-Click Export</h4>
      <p>Paste a list of keys to benchmark liveness and aggregate balances concurrently, prune dead/401 keys, and export ready-to-use configs for <strong>Cherry Studio</strong>, <strong>Claude Code</strong>, <strong>Codex</strong>, <strong>Cursor</strong>, <code>.env</code>, or <code>curl</code>.</p>
    </td>
    <td width="50%" valign="top">
      <h4>Menu Bar Popover &amp; Outbound Proxy</h4>
      <p>Pin a Liquid Glass mini-workbench to your system menu bar / tray for 1-click clipboard testing and preset key copying. Route probes through <code>HTTP</code>, <code>HTTPS</code>, <code>SOCKS5</code>, or <code>SOCKS5h</code> proxies with live connectivity checks.</p>
    </td>
  </tr>
</table>

---

<a id="product-tour"></a>

## Product Tour

### Verification History &amp; Full HTTP Inspector

Every probe run is archived locally in SQLite with tested-model filters, host hover previews, side-by-side run diffing, 1-click full-key copying, and complete sanitized HTTP request/response JSON inspection.

<p align="center">
  <img src="./docs/images/verification-history.png" width="100%" alt="Verification History & Sanitized HTTP Payload Inspector" />
</p>

<br/>

### Menu Bar Quick-Probe &amp; Appearance Studio

Probe clipboard endpoints or copy saved API keys directly from the persistent menu bar / tray popover without opening the main window, and customize 10 silk gradient themes across **Liquid Glass**, **Frosted Crystal**, and **Crisp Studio** surfaces.

<p align="center">
  <img src="./docs/images/menubar-and-themes.png" width="100%" alt="Menu Bar Quick-Probe Popover & Appearance Studio" />
</p>

---

<a id="download"></a>

## Download &amp; Install

Download the latest signed builds from **[GitHub Releases](https://github.com/james-6-23/ModelProbe/releases/latest)**:

| Platform | Packages | Architecture &amp; Notes |
| :--- | :--- | :--- |
| **macOS** 13.0+ | [`.dmg` Universal Installer](https://github.com/james-6-23/ModelProbe/releases/latest) | Single universal binary for **Apple Silicon (M1–M4)** &amp; **Intel** |
| **Windows** 10 / 11 | [`Setup.exe`](https://github.com/james-6-23/ModelProbe/releases/latest) · [`.msi`](https://github.com/james-6-23/ModelProbe/releases/latest) · [`Portable.zip`](https://github.com/james-6-23/ModelProbe/releases/latest) | Native **x64** &amp; **ARM64** (`Portable.zip` bundles both GUI &amp; `modelprobe-cli.exe` CLI) |
| **Linux** | [`.deb`](https://github.com/james-6-23/ModelProbe/releases/latest) · [`.AppImage`](https://github.com/james-6-23/ModelProbe/releases/latest) · [`.rpm`](https://github.com/james-6-23/ModelProbe/releases/latest) | Native **x86_64** &amp; **ARM64** packages |
| **Headless CLI** | [`modelprobe-cli-*.tar.gz`](https://github.com/james-6-23/ModelProbe/releases/latest) | Standalone zero-dependency binary for macOS &amp; Linux |

- **In-App Auto-Update**: Installed builds verify Minisign signatures and update in place via **Settings → About &amp; Updates**.
- **macOS First Launch**: Open-source builds use ad-hoc signing. If macOS Gatekeeper blocks first launch after dragging to `/Applications`, run:
  ```bash
  sudo xattr -rd com.apple.quarantine /Applications/ModelProbe.app
  ```

---

<a id="headless-cli"></a>

## Headless CLI (`modelprobe test`)

Embed the exact same Rust verification engine in terminal workflows, remote servers, or CI pipelines:

```bash
# Probe specific models and render a Markdown report
modelprobe test https://api.example.com/v1 sk-your-key \
  --models gpt-4o-mini,claude-sonnet-4-5 \
  --format markdown

# Enforce strict authenticity check in CI over a SOCKS5 proxy
MODELPROBE_KEY=sk-your-key modelprobe test https://api.example.com/v1 \
  --profile identity \
  --proxy socks5h://127.0.0.1:7890 \
  --strict

# Verify a local keyless inference server (Ollama / LM Studio / vLLM)
modelprobe test http://127.0.0.1:11434/v1
```

<details>
<summary><strong>View Full CLI Options &amp; Exit Codes</strong></summary>

<br/>

| Option | Default | Description |
| :--- | :--- | :--- |
| `<URL>` | *(required)* | Base URL (append `#` to disable automatic `/v1/...` path joining) |
| `[KEY]` | `MODELPROBE_KEY` | Optional API key (omit for keyless local endpoints) |
| `--models` | all chat models | Comma-separated model IDs to test |
| `--protocol` | `auto` | Auto uses the protocols advertised for each model and defaults to the endpoint preference when unspecified. Choose a starting protocol for the entire batch with `openai-chat` · `openai-responses` · `anthropic` · `gemini` |
| `--profile` | `identity` | `identity` · `ping` · `deep` · `custom` (pair with `--custom-prompt`) |
| `--custom-prompt` | — | Custom prompt text when `--profile custom` is selected |
| `--concurrency` | `3` | Bounded concurrent probes (`1..=8`) |
| `--format` | `telegram` | `telegram` · `markdown` · `json` |
| `--proxy` | `MODELPROBE_PROXY` | Outbound proxy (`http://`, `https://`, `socks5://`, `socks5h://`) |
| `--language` | `en` | Probe prompt language (`en` or `zh-CN`) |
| `--full-key` | `false` | Print unmasked API key in report (masked by default) |
| `--strict` | `false` | Fail with exit code `1` if any model answers with a mismatched model ID |

**Exit Codes**: `0` = all probed models passed · `1` = at least one model failed (or mismatched under `--strict`) · `2` = invalid arguments or unreachable endpoint.

</details>

---

<a id="security-architecture"></a>

## Security Architecture

ModelProbe is designed around a strict **zero-plaintext-over-IPC** boundary:

```mermaid
flowchart LR
  UI["React WebView<br/>(Opaque Auth Handles Only)"] <-->|"Tauri Typed IPC"| Core["modelprobe-core (Rust)<br/>Host-Pinned Secrets · SQLite 0600"]
  Core -->|"Cross-Host 30x Blocked"| Upstream["AI Provider / Relay / Local LLM"]
  Core -->|"Direct Native Write"| Clip["OS Clipboard<br/>(Full-Key Copy)"]
```

- **Host-pinned credentials**: Saved preset and history keys are locked to their normalized origin host in Rust and are never released to a different domain.
- **Redirect leak prevention**: Custom `reqwest` redirect policies reject cross-host `301/302/307/308` redirects so `Authorization` headers cannot be siphoned by rogue relays.
- **Owner-only local persistence**: No cloud sync or telemetry. All SQLite databases and settings files are created with `0700` / `0600` owner-only permissions on Unix.

---

<a id="development"></a>

## Development

### Prerequisites

- **Rust** stable toolchain (`rust-toolchain.toml`)
- **Node.js** 24+ and **pnpm** 12+
- Platform WebView SDK (Xcode Command Line Tools on macOS; WebView2 on Windows; `libwebkit2gtk-4.1-dev` &amp; `libayatana-appindicator3-dev` on Ubuntu/Debian)

### Quick Start

```bash
pnpm install              # Install frontend dependencies
pnpm app                  # Launch full Tauri desktop app in dev mode
pnpm dev                  # Launch browser UI preview (uses deterministic mock IPC)
cargo test --workspace    # Run all Rust unit & integration suites
pnpm typecheck && pnpm test
pnpm app:build            # Package production desktop bundle
```

### Workspace Structure

| Path | Description |
| :--- | :--- |
| `crates/modelprobe-core` | Pure-Rust discovery, 4-protocol probing, active capability checks &amp; SQLite store |
| `crates/modelprobe-cli` | Standalone `modelprobe` headless CLI binary |
| `src-tauri` | Tauri v2 desktop shell, menu bar popover window, native bilingual menus &amp; IPC |
| `src` | React 18 + TypeScript + Tailwind UI (Endpoint Lab, History, Settings, Quick Bar) |
| `CONTRACT.md` | Canonical frontend–backend IPC specification |

### Branching &amp; Release Flow (`dev` → `main`)

- **`dev` (default branch)**: All day-to-day commits and pull requests land on `dev` and run fast CI checks (`fmt`, `clippy`, `typecheck`, `vitest`, `vite build`).
- **`main` (release branch)**: Merging `dev` into `main` automatically mints the next `v*` tag (using `VERSION` if bumped via `pnpm version:set X.Y.Z`, or auto-incrementing the patch version) and publishes signed builds across macOS, Windows, and Linux.

---

## Links

- [Tauri](https://tauri.app/)
- [Rust](https://www.rust-lang.org/)
- [models.dev](https://models.dev/)
- [LINUX DO](https://linux.do/)

---

<a id="license"></a>

## License

Released under the **MIT License**.

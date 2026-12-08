# ModelProbe

<p align="center">
  <strong>面向 macOS 的 AI 接口与模型验真工作台</strong><br/>
  粘贴即测 · 四协议零 Token 发现 · 并发测活与能力探针 · 假模型检测 · 验真历史
</p>

<p align="center">
  <img alt="Platform" src="https://img.shields.io/badge/macOS-13.0%2B-000000?logo=apple&logoColor=white" />
  <img alt="Tauri" src="https://img.shields.io/badge/Tauri-2.x-24C8D8?logo=tauri&logoColor=white" />
  <img alt="Rust" src="https://img.shields.io/badge/Rust-stable-DEA584?logo=rust&logoColor=white" />
  <img alt="React" src="https://img.shields.io/badge/React-18%20%2B%20TypeScript-61DAFB?logo=react&logoColor=black" />
  <img alt="License" src="https://img.shields.io/badge/License-MIT-green" />
</p>

---

## 简介

**ModelProbe** 从 [Keypool](https://github.com/james-6-23/Keypool) 中拆分而来，只保留「接口验真」这一件事：
拿到一个 AI 接口（官方 API、New API 之类的中转站，或本机的 Ollama / LM Studio / vLLM），
粘贴进来，几秒内告诉你它是什么协议、有哪些模型、哪些模型真的能用、是不是挂羊头卖狗肉。

它由两部分组成：

- **macOS 桌面应用**：Endpoint Lab（接口验真工作台）+ 验真历史。
- **无头 CLI**：`modelprobe test`，适合脚本与 CI。

两者共用同一个 Rust 核心 `modelprobe-core`，**明文 Key 永远不离开 Rust 侧**。

---

## 核心特性

### Endpoint Lab（接口验真工作台）

- **零摩擦智能粘贴**：直接粘贴群聊消息、`.env`、`curl` 或断行的 URL / Key，自动解析 Base URL、多组 Key、供应商与候选模型。剪贴板只在 Rust 侧嗅探，前端只拿到脱敏摘要（host、Key 数量）。
- **四协议零 Token 发现**：覆盖 **OpenAI Chat**、**OpenAI Responses**、**Anthropic Messages** 与 **Google Gemini Native**。协议探测、`/models` 目录拉取、能力推断与只读余额查询都不触发计费的生成请求。
- **并发测活与能力探针**：
  - 有界并发 `1..=8`，遇到 `429` 自动降并发并遵守 `Retry-After`，可随时中止。
  - 测量 TTFT / TPS，检测假模型与复读。
  - 可选主动验证 Vision / Tools / Reasoning / Structured Output。
- **流式试聊**：基于 Tauri Channel 的多轮流式对话，支持推理强度调节。
- **预设与报告**：端点预设本地保存，一键复制 Telegram / Markdown 报告。需要带完整 Key 时，由 Rust 直接写入系统剪贴板。
- **models.dev 目录**：内置模型目录快照，后台按 ETag 增量刷新，用于模型推荐与能力标注。

### 验真历史

- **完整记录每次测活**：
  - 测试参数：模式、协议、并发、能力项、自定义提示词、当时余额。
  - 每个模型的结果：回复全文、实际返回模型、假模型 / 复读标记、能力探针结果、脱敏响应头。
- **检索与筛选**：按地址 / Key 掩码 / 模型 ID 搜索，按时间、结果、协议、星标筛选。
- **复测与导出**：一键按原参数回到工作台复测，或复制报告与完整 JSON。
- **保留策略**：星标记录永久保留，其余自动保留最近 1000 条。

### 安全原则

- 明文 Key 不跨越 IPC。前端通过 `ephemeral` / `preset` / `historyRun` 引用凭证，已保存的 Key 只会发往它自己的主机。
- 独立的 `tester_http` 客户端：跨主机重定向一律拦截，防止 Key 随 302 泄露。
- 数据目录 `0700`，数据库与设置文件 `0600`。

---

## 安装与运行

### 环境要求

- macOS 13.0+
- Rust stable（见 `rust-toolchain.toml`）
- Node.js 24+ 与 pnpm 12

### 开发

```bash
pnpm install
```

```bash
pnpm app
```

`pnpm app` 启动 Tauri 开发模式。只想调 UI 时可以用 `pnpm dev`：浏览器里没有 Tauri 后端，会自动切换到内置的 mock IPC（左下角显示「模拟数据」）。

### 打包

```bash
pnpm app:build
```

产物在 `target/release/bundle/`（`.app` 与 `.dmg`）。应用数据保存在 `~/Library/Application Support/com.kyx.modelprobe/`（`modelprobe.sqlite` 与 `settings.json`）。

关闭窗口只会隐藏，点击 Dock 图标恢复，⌘Q 退出。

### 命令行：`modelprobe test`

```bash
cargo run -p modelprobe-cli -- test https://api.example.com/v1 sk-your-key --models gpt-4o-mini --format markdown
```

Key 也可以通过环境变量 `MODELPROBE_KEY` 传入（见 `.env.example`）；本机无鉴权的服务可以省略 Key。常用参数：

| 参数 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `--protocol` | `auto` | `auto` / `openai-chat` / `openai-responses` / `anthropic` / `gemini` |
| `--profile` | `identity` | `identity` / `ping` / `deep` / `custom`（配合 `--custom-prompt`） |
| `--models` | 全部可测模型 | 逗号分隔的模型 ID |
| `--concurrency` | `3` | 并发数，范围 `1..=8` |
| `--format` | `telegram` | `telegram` / `markdown` / `json` |
| `--full-key` | 关 | 报告中包含完整 Key（默认脱敏） |
| `--language` | `en` | 探针提示词语言：`en` / `zh-CN` |
| `--strict` | 关 | 模型不一致（疑似假模型）也计为失败 |

URL 末尾加 `#` 表示原样使用该地址（不自动拼接路径）。日志级别由 `MODELPROBE_LOG` 控制，输出到 stderr。

退出码便于在脚本和 CI 里判断结果：

| 退出码 | 含义 |
| :--- | :--- |
| `0` | 所有被测模型均通过 |
| `1` | 至少一个模型失败；加 `--strict` 时，「实际返回模型与请求不一致」也算失败 |
| `2` | 测试本身无法完成（参数错误、接口不可达、没有可测模型） |

---

## 项目结构

| 路径 | 说明 |
| :--- | :--- |
| `crates/modelprobe-core` | 验真引擎与本地存储（`tester/`、`store/`），无 Tauri 依赖，可独立测试 |
| `crates/modelprobe-cli` | `modelprobe` 命令行入口 |
| `src-tauri` | 桌面壳：窗口、原生菜单、设置与 IPC 命令 |
| `src` | React 前端：Endpoint Lab、验真历史、设置、命令面板 |
| `CONTRACT.md` | 前后端 IPC 契约 |
| `scripts/render-icons.sh` | 用 `scripts/render-icon.swift` 重新生成全部应用图标与侧边栏 logo |

技术栈：Tauri 2 · Rust（tokio / reqwest + rustls / rusqlite）· React 18 · TypeScript · Vite · Tailwind CSS · Radix UI · TanStack Query · i18next（中 / 英）。

### 快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| ⌘K | 命令面板（也可直接粘贴 URL + Key 开测） |
| ⌘T | 跳转到 Endpoint Lab |
| ⌘⇧V | 验真剪贴板中的接口 |
| ⌘1 – ⌘3 | 切换 工作台 / 历史 / 设置 |
| ⌘, | 打开设置 |

---

## 测试

```bash
cargo test --workspace
```

```bash
pnpm test
```

```bash
pnpm typecheck
```

---

## License

MIT

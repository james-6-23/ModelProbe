# ModelProbe

<p align="center">
  <strong>几秒内完成 AI 接口协议识别、真假模型验真、能力实测与密钥批量测活。</strong><br/>
  支持 macOS、Windows 与 Linux 的桌面工作台及命令行 CLI。
</p>

<p align="center">
  <a href="https://github.com/james-6-23/ModelProbe/releases/latest"><img alt="Latest Release" src="https://img.shields.io/github/v/release/james-6-23/ModelProbe?color=1A82FF&label=release" /></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-1f2937" />
  <img alt="Tauri" src="https://img.shields.io/badge/Tauri-2.x-24C8D8?logo=tauri&logoColor=white" />
  <img alt="Rust" src="https://img.shields.io/badge/Rust-stable-DEA584?logo=rust&logoColor=white" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-22c55e" />
</p>

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

---

## 简介

**ModelProbe** 专注于「AI 接口与密钥验真」：拿到任意官方 API、OpenAI 兼容中转站（New API、One API、OpenRouter、LiteLLM）或本机服务（Ollama、LM Studio、vLLM），粘贴进来即可快速识别协议、按前缀整理模型列表、实测哪些模型真正可用、揪出套壳/降级假模型，并查询余额或官方账号限流等级（Tier）。

桌面端与无头命令行 `modelprobe` 共用同一个纯 Rust 核心 `modelprobe-core`，明文 API Key 始终留在 Rust 侧，不跨越 IPC 进入前端。

---

## 下载与安装

前往 **[GitHub Releases](https://github.com/james-6-23/ModelProbe/releases/latest)** 下载对应系统安装包：

| 系统平台 | 安装包格式 | 说明 |
| :--- | :--- | :--- |
| **macOS** (13.0+) | `.dmg` | Apple Silicon (M1–M4) 与 Intel 双架构通用包 |
| **Windows** (x64 / ARM64) | `-setup.exe` · `.msi` · `-portable.zip` | 免安装 `-portable.zip` 同时内置桌面端与 `modelprobe.exe` CLI |
| **Linux** (x64 / ARM64) | `.deb` · `.AppImage` · `.rpm` | 原生 `x86_64` 与 `aarch64` 构建 |
| **命令行 CLI** | `modelprobe-cli-*.tar.gz` | macOS 与 Linux 独立无头命令行程序 |

- **应用内热更新**：已安装版本可在 **「设置 → 关于与更新」** 中一键检查并安装签名更新。
- **macOS 首次打开**：社区构建包采用本地签名，拖入 `/Applications`（应用程序）后若提示无法打开，在终端执行一次即可放行：
  ```bash
  sudo xattr -rd com.apple.quarantine /Applications/ModelProbe.app
  ```

---

## 核心功能

- **零摩擦智能粘贴**：直接粘贴聊天片段、`.env`、`curl` 或折行 URL / Key，自动提取接口地址、多把 API Key（兼容非 `sk-` 前缀通用密钥）、供应商与候选模型；地址末尾加 `#` 可启用原始地址模式（不自动拼接路径）。
- **四协议零消耗探测**：覆盖 **OpenAI Chat**、**OpenAI Responses**、**Anthropic Messages** 与 **Google Gemini Native**，在发起计费对话前完成协议识别、`/models` 拉取、`models.dev` 能力标注与只读余额查询。
- **真假模型与能力实测**：
  - 支持 `1..=8` 有界并发、遇 `429` 自动按 `Retry-After` 退避降速，随时可中止。
  - 实测首字延迟（TTFT）与流式吞吐（`tok/s`），检测返回模型不一致（疑似假模型）与复读循环，并从响应头推断 OpenAI / Anthropic 官方账号 Tier 等级。
  - 可选主动实测 **视觉（Vision）**、**工具调用（Tools）**、**推理（Reasoning）** 与 **结构化 JSON**，并提供多轮流式试聊。
- **多密钥批量测活池**：粘贴多把 Key 即可并发检测存活状态与总额度，一键剔除失效 Key 并导出有效密钥池。
- **菜单栏极速小窗与配置导出**：支持顶部状态栏 / 托盘常驻迷你验真小窗（剪贴板一键即测、预设秒拷完整 Key），以及一键复制 Cherry Studio、Claude Code、Codex、Cursor、`.env`、`curl` 配置片段。
- **验真历史与报文检视**：本地 SQLite 完整记录测试参数、模型回复与脱敏请求/响应报文，支持按已测模型筛选、渠道悬浮预览与双记录横向对比。
- **出站网络代理**：内置 `HTTP` / `HTTPS` / `SOCKS5` / `SOCKS5h` 代理支持，设置页提供连通性测试，CLI 支持 `--proxy` 参数。

---

## 命令行使用（`modelprobe test`）

适合在终端、服务器或 CI 流水线中直接执行接口验真：

```bash
# 指定模型测活并输出 Markdown 表格
modelprobe test https://api.example.com/v1 sk-your-key \
  --models gpt-4o-mini,claude-sonnet-4-5 \
  --format markdown

# 通过 SOCKS5 代理测活，并在发现假模型时让退出码返回 1（适合 CI）
MODELPROBE_KEY=sk-your-key modelprobe test https://api.example.com/v1 \
  --profile identity \
  --proxy socks5h://127.0.0.1:7890 \
  --strict

# 测试本机免鉴权服务（Ollama / LM Studio / vLLM）
modelprobe test http://127.0.0.1:11434/v1
```

### 常用参数

| 参数 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `<URL>` | *必填* | 接口地址（末尾加 `#` 表示按原始地址请求，不自动补全路径） |
| `[KEY]` | `MODELPROBE_KEY` | 可选 API Key（本机免鉴权接口可省略） |
| `--models` | 全部常规对话模型 | 逗号分隔的模型 ID 列表 |
| `--protocol` | `auto` | `auto` · `openai-chat` · `openai-responses` · `anthropic` · `gemini` |
| `--profile` | `identity` | `identity` · `ping` · `deep` · `custom`（配合 `--custom-prompt`） |
| `--custom-prompt` | — | `--profile custom` 模式下的自定义提问内容 |
| `--concurrency` | `3` | 并发探测数（`1..=8`） |
| `--format` | `telegram` | `telegram` · `markdown` · `json` |
| `--proxy` | `MODELPROBE_PROXY` | 出站代理地址（支持 `http://`、`https://`、`socks5://`、`socks5h://`） |
| `--language` | `en` | 探针提示词语言（`en` 或 `zh-CN`） |
| `--full-key` | 关 | 报告中包含完整未脱敏 Key（默认自动脱敏） |
| `--strict` | 关 | 将返回模型不一致（疑似假模型）同样视为失败（退出码 `1`） |

### 退出码

- `0`：所有被测模型均通过。
- `1`：至少一个模型失败（开启 `--strict` 时包含模型不一致）。
- `2`：测试无法执行（参数有误、接口不可达或无可用模型）。

---

## 安全与隐私

- **明文密钥零跨界**：前端仅通过不透明句柄（`ephemeral` / `preset` / `historyRun`）引用密钥；已保存密钥严格绑定归属主机，拒绝发往其他域名。
- **跨主机重定向拦截**：探测客户端默认拦截跨域 `30x` 重定向，防止 `Authorization` 请求头随跳转泄露。
- **纯本地存储**：所有预设、验真历史与设置仅保存在本机（Unix 下数据目录权限 `0700`，数据库与配置文件 `0600`）。

---

## 本地开发与构建

### 环境要求

- **Rust** stable（见 `rust-toolchain.toml`）
- **Node.js** 24+ 与 **pnpm** 12+

### 常用命令

```bash
pnpm install              # 安装前端依赖
pnpm app                  # 启动 Tauri 桌面端开发模式
pnpm dev                  # 仅启动浏览器前端预览（自动启用内置 Mock 数据）
cargo test --workspace    # 运行全部 Rust 单元与集成测试
pnpm typecheck && pnpm test
pnpm app:build            # 构建当前系统桌面安装包
```

---

## 开源协议

MIT

<div align="center">

<img src="./src/assets/brand-logo.png" width="92" height="92" alt="ModelProbe Logo" />

# ModelProbe

**几秒内完成 AI 接口协议探测、真假模型验真、能力实测与密钥批量测活的原生桌面工作台与 CLI。**

[![Latest Release](https://img.shields.io/github/v/release/james-6-23/ModelProbe?style=flat-square&color=1A82FF&label=Release)](https://github.com/james-6-23/ModelProbe/releases/latest)
[![macOS](https://img.shields.io/badge/macOS-Universal%20(Apple%20Silicon%20%2B%20Intel)-111827?style=flat-square&logo=apple&logoColor=white)](https://github.com/james-6-23/ModelProbe/releases/latest)
[![Windows](https://img.shields.io/badge/Windows-x64%20%26%20ARM64-0078D4?style=flat-square&logo=windows&logoColor=white)](https://github.com/james-6-23/ModelProbe/releases/latest)
[![Linux](https://img.shields.io/badge/Linux-x64%20%26%20ARM64-FCC624?style=flat-square&logo=linux&logoColor=black)](https://github.com/james-6-23/ModelProbe/releases/latest)
[![Built with Tauri v2 & Rust](https://img.shields.io/badge/Tauri%20v2-Rust-DEA584?style=flat-square&logo=rust&logoColor=white)](https://tauri.app)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981?style=flat-square)](#license)

<p>
  <a href="#download">下载安装</a> ·
  <a href="#highlights">核心特性</a> ·
  <a href="#product-tour">界面预览</a> ·
  <a href="#headless-cli">命令行 CLI</a> ·
  <a href="#security-architecture">安全架构</a> ·
  <a href="#development">本地开发</a>
</p>

<p>
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

<br/>

<img src="./docs/images/endpoint-lab.png" width="100%" alt="ModelProbe 接口验真工作台 — 多协议自动识别、真假模型核验与原始 HTTP 报文检视" />

</div>

<br/>

## 为什么选择 ModelProbe？

拿到一个官方 API、OpenAI 兼容中转站（*New API、One API、OpenRouter、LiteLLM*）或本机推理服务（*Ollama、LM Studio、vLLM*）时，传统测试往往需要手写 `curl`、反复试探路径，还难以察觉上游是否把高价模型悄悄路由到了低配模型。

**ModelProbe** 将整套验真流程压缩到 5 秒内：直接粘贴聊天片段、接口地址或多把密钥，即可自动识别协议、按前缀聚合模型列表、揪出套壳/降级假模型、测量流式首字延迟与吞吐、查询余额与官方账号 Tier 等级，并一键导出常用客户端配置——所有明文密钥全程驻留在纯 Rust 核心内存中，绝不越界暴露。

<a id="highlights"></a>

<table>
  <tr>
    <td width="50%" valign="top">
      <h4>零摩擦智能粘贴</h4>
      <p>直接粘贴群聊消息、<code>.env</code>、<code>curl</code> 或折行密钥（全面兼容非 <code>sk-</code> 前缀通用密钥），自动提取 Base URL、多把 Key 与候选模型；地址末尾加 <code>#</code> 即可按原始完整路径请求。</p>
    </td>
    <td width="50%" valign="top">
      <h4>四协议零消耗发现</h4>
      <p>在不触发计费对话请求的前提下，自动探测 <strong>OpenAI Chat</strong>、<strong>OpenAI Responses</strong>、<strong>Anthropic Messages</strong> 与 <strong>Google Gemini Native</strong>，拉取模型列表、匹配 <code>models.dev</code> 规格并查询只读余额。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>假模型揪出与官方 Tier 识别</h4>
      <p>实时测量流式 <strong>TTFT</strong> 与 <strong>tok/s</strong>，高亮告警实际返回模型不一致（套壳/降级）与复读循环，并从响应头自动推断 OpenAI（Tier 1–5）与 Anthropic（Tier 1–4）官方账号限流等级。</p>
    </td>
    <td width="50%" valign="top">
      <h4>主动能力微探针与流式试聊</h4>
      <p>拒绝只看静态标签：可选发起微探针实测模型是否真正具备 <strong>视觉（Vision）</strong>、<strong>工具调用（Tools）</strong>、<strong>深度推理（Reasoning）</strong> 与 <strong>结构化 JSON</strong> 能力，或直接在右侧试聊面板多轮对话。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>多密钥批量测活与配置导出</h4>
      <p>一次粘贴多把密钥即可并发测活、汇总可用总额度并一键剔除失效 Key；测试完成后可一键复制 <strong>Cherry Studio</strong>、<strong>Claude Code</strong>、<strong>Codex</strong>、<strong>Cursor</strong>、<code>.env</code> 或 <code>curl</code> 配置。</p>
    </td>
    <td width="50%" valign="top">
      <h4>菜单栏极速小窗与网络代理</h4>
      <p>支持顶部状态栏 / 托盘常驻液态玻璃迷你验真小窗，随时一键秒测剪贴板或复制收藏预设完整 Key；内置 <code>HTTP</code> / <code>HTTPS</code> / <code>SOCKS5</code> / <code>SOCKS5h</code> 代理配置与连通性测试。</p>
    </td>
  </tr>
</table>

---

<a id="product-tour"></a>

## 界面预览

### 验真历史与完整 HTTP 报文检视

每次测活完整归档至本地 SQLite，支持按已测模型搜索筛选、站点悬浮预览、一键复制完整 API Key、双记录横向对比，以及请求/响应原始 JSON 与响应头检视。

<p align="center">
  <img src="./docs/images/verification-history.png" width="100%" alt="验真历史与脱敏 HTTP 报文检视" />
</p>

<br/>

### 顶部菜单栏极速小窗与外观工作室

无需唤醒主窗口即可在状态栏小窗内即贴即测或秒拷收藏密钥；内置 10 款丝绸渐变主题与 **液态玻璃**、**柔光磨砂水晶**、**极简纯色工程** 三种视觉材质。

<p align="center">
  <img src="./docs/images/menubar-and-themes.png" width="100%" alt="菜单栏极速小窗与外观工作室" />
</p>

---

<a id="download"></a>

## 下载与安装

前往 **[GitHub Releases](https://github.com/james-6-23/ModelProbe/releases/latest)** 获取最新签名安装包：

| 系统平台 | 安装包下载 | 架构与说明 |
| :--- | :--- | :--- |
| **macOS** 13.0+ | [`.dmg` 通用安装包](https://github.com/james-6-23/ModelProbe/releases/latest) | 单包原生支持 **Apple Silicon (M1–M4)** 与 **Intel** 双架构 |
| **Windows** 10 / 11 | [`Setup.exe`](https://github.com/james-6-23/ModelProbe/releases/latest) · [`.msi`](https://github.com/james-6-23/ModelProbe/releases/latest) · [`Portable.zip`](https://github.com/james-6-23/ModelProbe/releases/latest) | 原生 **x64** 与 **ARM64**（免安装 `Portable.zip` 同时内置桌面端与 `modelprobe-cli.exe` CLI） |
| **Linux** | [`.deb`](https://github.com/james-6-23/ModelProbe/releases/latest) · [`.AppImage`](https://github.com/james-6-23/ModelProbe/releases/latest) · [`.rpm`](https://github.com/james-6-23/ModelProbe/releases/latest) | 原生 **x86_64** 与 **ARM64** 软件包 |
| **Headless CLI** | [`modelprobe-cli-*.tar.gz`](https://github.com/james-6-23/ModelProbe/releases/latest) | macOS 与 Linux 独立零依赖命令行程序 |

- **应用内热更新**：已安装用户可在 **「设置 → 关于与更新」** 中直接检测并一键安装 Minisign 签名更新。
- **macOS 首次启动提示**：开源构建包采用 Ad-hoc 本地签名，拖入 `/Applications`（应用程序）后若提示无法打开，在终端执行一次即可放行：
  ```bash
  sudo xattr -rd com.apple.quarantine /Applications/ModelProbe.app
  ```

---

<a id="headless-cli"></a>

## 命令行 CLI（`modelprobe test`）

在终端、远程服务器或 CI 流水线中复用完全相同的 Rust 验真引擎：

```bash
# 指定模型测活并输出 Markdown 报告
modelprobe test https://api.example.com/v1 sk-your-key \
  --models gpt-4o-mini,claude-sonnet-4-5 \
  --format markdown

# 通过 SOCKS5 代理测活，并在发现假模型时返回非零退出码（适合 CI 巡检）
MODELPROBE_KEY=sk-your-key modelprobe test https://api.example.com/v1 \
  --profile identity \
  --proxy socks5h://127.0.0.1:7890 \
  --strict

# 测试本机免鉴权推理服务（Ollama / LM Studio / vLLM）
modelprobe test http://127.0.0.1:11434/v1
```

<details>
<summary><strong>查看完整 CLI 参数表与退出码</strong></summary>

<br/>

| 参数 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `<URL>` | *必填* | 接口地址（末尾加 `#` 启用原始地址模式，不自动补全 `/v1/...`） |
| `[KEY]` | `MODELPROBE_KEY` | 可选 API Key（本机免鉴权服务可省略） |
| `--models` | 全部对话模型 | 逗号分隔的模型 ID 列表 |
| `--protocol` | `auto` | 自动模式按模型目录声明的协议逐个选择，缺少声明时使用站点首选协议。也可指定整批的初始协议，可选 `openai-chat` · `openai-responses` · `anthropic` · `gemini` |
| `--profile` | `identity` | `identity` · `ping` · `deep` · `custom`（配合 `--custom-prompt`） |
| `--custom-prompt` | — | `--profile custom` 模式下的自定义测试提示词 |
| `--concurrency` | `3` | 并发探测数（`1..=8`） |
| `--format` | `telegram` | `telegram` · `markdown` · `json` |
| `--proxy` | `MODELPROBE_PROXY` | 出站代理地址（`http://`、`https://`、`socks5://`、`socks5h://`） |
| `--language` | `en` | 探针提示词语言（`en` 或 `zh-CN`） |
| `--full-key` | `false` | 在输出报告中保留完整 Key（默认自动脱敏） |
| `--strict` | `false` | 当实际返回模型与请求不一致（疑似假模型）时同样返回退出码 `1` |

**退出码**：`0` = 所有被测模型均通过 · `1` = 至少一个模型失败（开启 `--strict` 时含假模型） · `2` = 参数错误或接口不可达。

</details>

---

<a id="security-architecture"></a>

## 安全与隐私架构

ModelProbe 严格遵循 **明文密钥零跨界（Zero-Plaintext-over-IPC）** 设计：

```mermaid
flowchart LR
  UI["React 前端界面<br/>(仅持有脱敏摘要与句柄)"] <-->|"Tauri 强类型 IPC"| Core["modelprobe-core (Rust)<br/>主机绑定凭证 · SQLite 0600"]
  Core -->|"拦截跨域名 30x 重定向"| Upstream["AI 官方接口 / 中转站 / 本地模型"]
  Core -->|"原生直写系统剪贴板"| Clip["系统剪贴板<br/>(复制完整 Key)"]
```

- **密钥严格绑定主机**：已保存预设与历史记录中的密钥在 Rust 层与规范化域名强绑定，绝不会发往其他域名。
- **跨域重定向防泄露**：探测 HTTP 客户端默认阻断跨主机 `301/302/307/308` 跳转，防止恶意中转站通过重定向窃取 `Authorization` 头。
- **纯本机私有存储**：无任何云端同步与遥测上报；Unix 系统下数据目录权限强制设为 `0700`，SQLite 与配置文件设为 `0600`。

---

<a id="development"></a>

## 本地开发与构建

### 环境要求

- **Rust** stable 工具链（`rust-toolchain.toml`）
- **Node.js** 24+ 与 **pnpm** 12+

### 常用命令

```bash
pnpm install              # 安装前端依赖
pnpm app                  # 启动 Tauri 桌面应用开发模式
pnpm dev                  # 仅启动浏览器 UI 预览（自动切换至内置 Mock 数据）
cargo test --workspace    # 运行全部 Rust 单元与集成测试
pnpm typecheck && pnpm test
pnpm app:build            # 构建当前系统生产安装包
```

### 目录结构

| 路径 | 说明 |
| :--- | :--- |
| `crates/modelprobe-core` | 纯 Rust 核心引擎：多协议探测、真假模型与能力微探针、SQLite 存储 |
| `crates/modelprobe-cli` | 独立无头命令行程序 `modelprobe` |
| `src-tauri` | Tauri v2 桌面壳：菜单栏极速小窗、中英双语原生菜单与 IPC |
| `src` | React 18 + TypeScript + Tailwind 前端界面 |
| `CONTRACT.md` | 前后端 IPC 通信契约规范 |

### 分支与发版流程（`dev` → `main`）

- **`dev`（默认开发分支）**：日常开发提交与 Pull Request 均进入 `dev` 分支，仅触发轻量 `CI` 质量门禁，不触发全平台打包。
- **`main`（稳定发版分支）**：将 `dev` 合并入 `main` 即自动打 `v*` 版本标签（若手动执行过 `pnpm version:set X.Y.Z` 则按新版本发版，否则自动递增补丁号）并构建发布 macOS、Windows 与 Linux 全平台签名安装包。

---

## Links

- [Tauri](https://tauri.app/)
- [Rust](https://www.rust-lang.org/)
- [models.dev](https://models.dev/)
- [LINUX DO](https://linux.do/)

---

<a id="license"></a>

## 开源协议

基于 **MIT License** 开源发布。

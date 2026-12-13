# ModelProbe — 前后端契约

> 前端（`src/`）与 Tauri 壳（`src-tauri/`）之间的 IPC 约定。改动 IPC 形状时，
> 这份文件、`src/lib/ipc/types.ts`、`src/lib/ipc/mock.ts` 和 Rust 侧的 serde
> 类型必须在同一个提交里一起改。
>
> 本文件从 Keypool 的契约中拆分而来，只保留 ModelProbe 实际实现的部分；
> 章节编号沿用原编号（§3.1 / §3.2.0 / §3.4），以便代码注释中的引用继续有效。

---

## 3. Tauri IPC 契约

### 3.1 共享类型：Settings

```ts
type Language = 'zh-CN' | 'en';

interface Settings {
  language: Language;
}
```

- 持久化在应用数据目录的 `settings.json`（0600，原子写入）。
- `settings_update(patch)` 只接受已知字段；未知字段直接报错，不静默忽略。
- 成功后后端广播 `settings:updated`（payload 为完整 `Settings`），并按新语言重建原生菜单。
- 主题、侧边栏折叠、启动页面、Endpoint Lab 默认值等纯界面偏好**不进** `Settings`，
  保存在 localStorage（`src/lib/preferences.ts`）。
- 前端不得基于后端返回的自由文本做分支；需要分支的地方必须使用判别值字段。

### 3.2 Commands（应用级）

| Command | 参数 | 返回 |
|---|---|---|
| `settings_get` | — | `Settings` |
| `settings_update` | `patch: Partial<Settings>` | `Settings` |

失败时返回「可直接展示给用户的句子」，并按当前 `Settings.language` 渲染。

### 3.2.0 文案与语言

界面语言由 `Settings.language` 决定，**前后端都要遵守**。

**后端返回的错误文案也要按语言渲染。** §3.2 规定 command 失败返回的是
「可直接展示给用户的句子」——如果那些句子固定是英文，界面就会在**最需要看懂的地方**
中英混杂。翻译发生在 `src-tauri` 的 IPC 边界，不在 `modelprobe-core`：后者是库，
`modelprobe` CLI 的无头模式下英文才是对的。

**什么该翻、什么绝对不能翻：**

| 翻 | 不翻 |
|---|---|
| 界面标签、按钮、提示、错误句子 | `status` / `protocol` 等**判别值** |
| 状态的**显示名** | 模型名、endpoint 路径、key 掩码 |

判别值是**数据**不是文案。翻了它，UI 就得靠翻译后的字符串分支——
正是 §3.1 明令禁止的「基于自由文本分支」。

**日期与数字必须跟着语言走**（`toLocaleString(lang)`），
否则中文界面里会出现 `Jul 29, 2026`。

### 3.3 Events（后端 → 前端）

| Event | Payload | 说明 |
|---|---|---|
| `settings:updated` | `Settings` | 设置变更后广播 |
| `ui:navigate` | `{ screen?: 'lab' \| 'history' \| 'settings', action?: string }` | 原生菜单（如「设置…」⌘,）请求切换页面 |
| `tester:probe-progress` | `TesterProbeProgress` | 见 §3.4.3 |

### 3.4 Endpoint Lab（接口验真工作台）IPC 契约

Endpoint Lab 用于零摩擦粘贴并检测任意临时 AI 接口（OpenAI Chat / OpenAI Responses /
Anthropic Messages / Google Gemini Native 及 New API 等中转站）。全部外网请求与剪贴板读写
在 Rust 侧执行，明文 Key 不跨越 IPC，前端只按判别值分支。

#### 3.4.1 共享类型

Rust 侧在 `crates/modelprobe-core/src/tester/mod.rs`，所有类型均使用
`#[derive(Serialize, Deserialize)]` + `#[serde(rename_all = "camelCase")]`。
TS 侧在 `src/lib/ipc/types.ts` 手写镜像，字段名和字面量值必须与下方逐字一致。

> **Rust `serde` 命名陷阱提醒**：
> 1. `ProtocolKind` 的 JSON 线格式为 `'openaiChat'` / `'openaiResponses'`（不是 `'openAiChat'`）。
>    Rust 枚举变体请命名为 `OpenaiChat` / `OpenaiResponses` 或显式标注 `#[serde(rename = "openaiChat")]`。
> 2. 内部标记联合 `EndpointAuth` 和 `ChatStreamEvent` 使用 `#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]`，
>    确保变体内字段（`apiKey`、`presetId`、`ttftMs`、`totalMs`、`inputTokens`、`outputTokens`、`tokensPerSec`、`returnedModel`、`errorCategory`、`httpStatus`）
>    一律序列化为 `camelCase`。

```ts
export type ProtocolKind =
  | 'openaiChat'
  | 'openaiResponses'
  | 'anthropicMessages'
  | 'geminiNative';

/**
 * 显式 Tagged Union（§3.2.2）：避免 `apiKey?: string | null` 跨越 IPC 后的语义塌陷，
 * 同时原生支持无鉴权的本机服务（Ollama / LM Studio / vLLM）。
 */
export type EndpointAuth =
  | { kind: 'ephemeral'; apiKey: string }
  | { kind: 'preset'; presetId: string }
  | { kind: 'historyRun'; runId: string }
  | { kind: 'none' };

export type ProbeProfile = 'identity' | 'ping' | 'deep' | 'custom';

export type CapabilitySource = 'metadata' | 'inferred' | 'verified' | 'failed';

export type CapabilityKey =
  | 'vision'
  | 'tools'
  | 'reasoning'
  | 'structuredOutput'
  | 'files'
  | 'webSearch'
  | 'embedding'
  | 'rerank'
  | 'imageGen'
  | 'tts';

export interface CapabilityBadge {
  capability: CapabilityKey;
  source: CapabilitySource;
  detail?: string | null;
}

export type ProbeErrorCategory =
  | 'authInvalid'
  | 'wafBlocked'
  | 'clientRestricted'
  | 'permissionOrQuota'
  | 'modelNotFound'
  | 'wrongPathOrProtocol'
  | 'paramOrProtocolMismatch'
  | 'rateLimited'
  | 'upstreamError'
  | 'nonJsonHtml'
  | 'redirectBlocked'
  | 'networkOrTls'
  | 'cancelled';

export interface ParsedEndpointInput {
  baseUrl: string | null;
  rawUrlMode: boolean;
  apiKeys: string[];
  vendorHint: string | null;
  protocolHint: ProtocolKind | null;
  candidateModels: string[];
}

export type ProtocolDetectionStatus =
  | 'verified'
  | 'partial'
  | 'unsupported'
  | 'untested';

export interface ProtocolDetection {
  protocol: ProtocolKind;
  status: ProtocolDetectionStatus;
  endpointUrl: string;
  detail: string | null;
}

export interface DiscoveredModel {
  id: string;
  ownedBy: string | null;
  supportedProtocols: ProtocolKind[];
  capabilities: CapabilityBadge[];
  skipBatchByDefault: boolean;
}

export interface BalanceSnapshot {
  source: string;
  totalUsd: number | null;
  usedUsd: number | null;
  remainingUsd: number | null;
  currency: string;
  rawText: string | null;
}

export interface DetectedEndpoint {
  normalizedBaseUrl: string;
  rawUrlMode: boolean;
  vendorHint: string | null;
  preferredProtocol: ProtocolKind;
  protocols: ProtocolDetection[];
  models: DiscoveredModel[];
  balance: BalanceSnapshot | null;
  warnings: string[];
}

export interface ActiveProbeOutcome {
  capability: CapabilityKey;
  passed: boolean;
  latencyMs: number;
  detail: string | null;
}

export interface ProbeModelResult {
  modelId: string;
  protocol: ProtocolKind;
  status: 'passed' | 'failed';
  ttftMs: number | null;
  totalMs: number;
  outputTokens: number | null;
  inputTokens: number | null;
  cacheReadTokens?: number | null;
  cacheCreationTokens?: number | null;
  /** 主探测最终尝试之前的尝试次数、已报告的输入和输出合计。未重试时省略。 */
  retryUsage?: { count: number; inputTokens: number | null; outputTokens: number | null };
  tokensPerSec: number | null;
  replyPreview: string | null;
  fullReply: string | null;
  returnedModel: string | null;
  modelMismatch: boolean;
  repetitionWarning: boolean;
  httpStatus: number | null;
  errorCategory: ProbeErrorCategory | null;
  errorDetail: string | null;
  suggestedProtocol: ProtocolKind | null;
  activeProbes: ActiveProbeOutcome[];
  responseHeaders: Record<string, string>;
  /** 以下为脱敏后的真实 HTTP 请求与响应抓包（上限 64 KiB，严禁含明文 Key；旧历史记录为可选/空）。 */
  requestUrl?: string | null;
  requestHeaders?: Record<string, string>;
  requestBody?: string | null;
  responseBody?: string | null;
}

/** 严禁包含明文 apiKey，仅暴露脱敏值 keyMasked（§3.1）。 */
export interface EndpointPresetSummary {
  id: string;
  label: string;
  baseUrl: string;
  rawUrlMode: boolean;
  protocolHint: ProtocolKind | null;
  vendorHint: string | null;
  keyMasked: string | null;
  hasKey: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 历史测活记录，永不持久化或回传明文 apiKey（§3.1）。 */
export interface ProbeRunSummary {
  id: string;
  presetId: string | null;
  host: string;
  baseUrl: string;
  protocol: ProtocolKind;
  vendorHint: string | null;
  keyMasked: string | null;
  modelsTotal: number;
  modelsPassed: number;
  modelsFailed: number;
  summaryJson: string;
  /** 记录完成（入库）时间。 */
  createdAt: string;
  // —— Migration v11（详细验真历史）新增；v11 之前的旧记录为 null / false / [] 且 hasDetails = false ——
  profile: ProbeProfile | null;
  customPrompt: string | null; // 仅 profile === 'custom' 时记录
  language: string | null;
  concurrency: number | null; // 钳制后的实际并发
  activeCapabilities: CapabilityKey[];
  rawUrlMode: boolean;
  startedAt: string | null;
  durationMs: number | null;
  cancelled: boolean; // 任一模型结果为 errorCategory === 'cancelled'
  modelsMismatch: number; // modelMismatch === true 的模型数
  // —— Migration v2（客户端身份伪装）新增；v2 之前的旧记录为 null ——
  clientIdentity: string | null; // 该次运行呈现的 User-Agent；null = ModelProbe 默认
  pinned: boolean; // 星标记录不参与自动清理
  hasDetails: boolean; // 是否保存了完整的逐模型结果
}

/** 单次验真的完整记录：逐模型 ProbeModelResult 原样保存（回复全文、实际返回模型、能力微探针、脱敏响应头）。 */
export interface ProbeRunDetail {
  run: ProbeRunSummary;
  results: ProbeModelResult[]; // 旧记录回退为 summaryJson 中的精简字段
  balance: BalanceSnapshot | null; // 测试开始时 Lab 显示的余额
}

export type ProbeHistoryOutcome = 'all' | 'allPassed' | 'hasFailed' | 'hasMismatch';

export interface ProbeHistoryQuery {
  search?: string | null; // 匹配 host / baseUrl / vendorHint / keyMasked / 任一模型 ID（LIKE 通配符按字面量处理）
  model?: string | null;
  errorCategory?: ProbeErrorCategory | null;
  outcome?: ProbeHistoryOutcome;
  protocol?: ProtocolKind | null;
  since?: string | null; // RFC 3339，仅返回 createdAt >= since
  pinnedOnly?: boolean;
  limit?: number | null; // 默认 50，钳制 1..=500
  offset?: number | null;
}

export interface ProbeHistoryPage {
  items: ProbeRunSummary[]; // createdAt DESC
  total: number; // 符合筛选的总记录数
  stats: {
    runs: number;
    modelsTotal: number;
    modelsPassed: number;
    modelsFailed: number;
    modelsMismatch: number;
  }; // 针对整个筛选集合（而非当前页）
  availableModels?: string[];
  availableErrorCategories?: Array<{ category: ProbeErrorCategory; runs: number }>;
}

export interface ModelRecordPage {
  records: Array<{
    runId: string;
    position: number; // 批次内原始序号，与 runId 共同作为分页去重标识
    host: string;
    baseUrl: string;
    vendorHint: string | null;
    protocol: ProtocolKind;
    createdAt: string;
    result: ProbeModelResult; // 省略完整正文和请求、响应报文
  }>;
  total: number;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Tauri v2 `Channel<ChatStreamEvent>` 推送的流式试聊增量事件（按 `kind` 判别）。 */
export type ChatStreamEvent =
  | { kind: 'delta'; text: string; reasoning: string | null; ttftMs: number | null }
  | {
      kind: 'done';
      totalMs: number;
      inputTokens: number | null;
      outputTokens: number | null;
      tokensPerSec: number | null;
      returnedModel: string | null;
    }
  | {
      kind: 'error';
      errorCategory: ProbeErrorCategory;
      message: string;
      httpStatus: number | null;
    };

export interface TesterClipboardPeek {
  detected: boolean;
  host: string | null;
  keyCount: number;
  vendorHint: string | null;
  protocolHint: ProtocolKind | null;
}

export interface TesterProbeModelsResult {
  runId: string;
  results: ProbeModelResult[];
  historyId: string | null;
}

export interface TesterProbeProgress {
  runId: string;
  modelId: string;
  phase: 'running' | 'done';
  completed: number;
  total: number;
  result: ProbeModelResult | null;
}

export type TtsOutputFormat = 'mp3' | 'wav' | 'opus' | 'aac' | 'flac';

export interface TesterGenerateImageResult {
  dataUri: string;
  mimeType: string;
  format: string;
  width: number | null;
  height: number | null;
  byteLength: number;
  revisedPrompt: string | null;
  returnedModel: string | null;
  totalMs: number;
  httpStatus: number;
  endpointUrl: string;
}

export interface TesterGenerateSpeechResult {
  dataUri: string;
  mimeType: string;
  format: string;
  byteLength: number;
  voiceUsed: string;
  ttftMs: number | null;
  totalMs: number;
  httpStatus: number;
  endpointUrl: string;
}
```

#### 3.4.2 Commands

所有带参数的 `tester_*` 命令统一使用顶层 `input` 参数包装（Tauri `invoke('tester_*', { input })`；
`tester_chat_stream` 为 `invoke('tester_chat_stream', { input, onEvent })`，对应 Rust 侧
`input: ...` 与 `on_event: Channel<ChatStreamEvent>`）。无参命令不传 payload。

| Command | 入参（Tauri invoke 参数） | 返回 |
|---|---|---|
| `tester_parse_input` | `input: { text: string }` | `ParsedEndpointInput` |
| `tester_detect_endpoint` | `input: { baseUrl: string; rawUrlMode: boolean; auth: EndpointAuth; protocolHint: ProtocolKind \| null; vendorHint: string \| null; candidateModels: string[]; clientIdentity: string \| null }`, `onBalance?: Channel<BalanceSnapshot \| null>` | `DetectedEndpoint` |
| `tester_probe_models` | `input: { baseUrl: string; rawUrlMode: boolean; auth: EndpointAuth; protocol: ProtocolKind; modelProtocols?: Record<string, ProtocolKind>; models: string[]; profile: ProbeProfile; customPrompt: string \| null; concurrency: number; language: 'zh-CN' \| 'en'; activeCapabilities: CapabilityKey[]; clientIdentity: string \| null; presetId: string \| null; vendorHint: string \| null; saveHistory: boolean; balance?: BalanceSnapshot \| null; runId?: string }` | `{ runId: string; results: ProbeModelResult[]; historyId: string \| null }` |
| `tester_cancel_probe` | `input: { runId: string }` | `{ cancelled: boolean }` |
| `tester_chat_stream` | `input: { baseUrl: string; rawUrlMode: boolean; auth: EndpointAuth; protocol: ProtocolKind; model: string; messages: ChatMessage[]; temperature: number \| null; maxTokens: number \| null; enableReasoning: boolean; reasoningEffort?: 'off' \| 'none' \| 'minimal' \| 'low' \| 'medium' \| 'high' \| 'xhigh' \| null; clientIdentity: string \| null }`, `onEvent: Channel<ChatStreamEvent>` | `{ runId: string }` |
| `tester_generate_image` | `input: { baseUrl: string; rawUrlMode: boolean; auth: EndpointAuth; protocol: ProtocolKind; model: string; prompt: string; size?: string \| null; clientIdentity: string \| null; runId?: string }` | `TesterGenerateImageResult` |
| `tester_generate_speech` | `input: { baseUrl: string; rawUrlMode: boolean; auth: EndpointAuth; protocol: ProtocolKind; model: string; input: string; voice?: string \| null; responseFormat?: TtsOutputFormat \| null; speed?: number \| null; clientIdentity: string \| null; runId?: string }` | `TesterGenerateSpeechResult` |
| `tester_peek_clipboard` | —（Rust 本地 `arboard` 嗅探；**绝不**返回剪贴板原文或明文 Key） | `{ detected: boolean; host: string \| null; keyCount: number; vendorHint: string \| null; protocolHint: ProtocolKind \| null }` |
| `tester_consume_clipboard` | —（仅在用户主动点击横幅或快捷键后调用） | `ParsedEndpointInput \| null` |
| `tester_copy_report` | `input: { reportMasked: string; reportTemplateWithKeyPlaceholder: string \| null; includeFullKey: boolean; auth: EndpointAuth }` | `{ ok: true }` |
| `tester_presets_list` | — | `EndpointPresetSummary[]` |
| `tester_presets_save` | `input: { id: string \| null; label: string; baseUrl: string; rawUrlMode: boolean; protocolHint: ProtocolKind \| null; vendorHint: string \| null; auth: EndpointAuth }` | `EndpointPresetSummary` |
| `tester_presets_delete` | `input: { id: string }` | `{ ok: true }` |
| `tester_history_list` | `input: { limit: number \| null }` | `ProbeRunSummary[]` |
| `tester_history_delete` | `input: { id: string }` | `{ ok: true }` |
| `tester_history_query` | `input: ProbeHistoryQuery` | `ProbeHistoryPage` |
| `tester_history_model_records` | `input: ProbeHistoryQuery` | `ModelRecordPage` |
| `tester_history_get` | `input: { id: string }` | `ProbeRunDetail \| null` |
| `tester_history_set_pinned` | `input: { id: string; pinned: boolean }` | `{ ok: boolean }`（记录不存在时 `ok: false`） |
| `tester_history_clear` | `input: { includePinned: boolean }` | `{ deleted: number }` |

**关键命令语义约束**：

1. **`tester_peek_clipboard` 隐私边界**：通过 Rust `arboard` 在 `spawn_blocking` 中读取并解析剪贴板，
   仅返回脱敏摘要 `{ detected, host, keyCount, vendorHint, protocolHint }`，不发任何网络请求，
   不返回剪贴板原文或任何 Key 字符。当解析出有效 `baseUrl`（含步骤 4b 由高置信度专属前缀 Key 自动推断的官方端点）
   且（`apiKeys.length > 0` 或本机地址）时 `detected` 才为 `true`。通用模糊前缀 `sk-...` 且无 URL 时
   `baseUrl` 保持为 `null`，不盲猜目标服务器。
2. **`tester_copy_report` 凭证隔离**：当 `includeFullKey === false` 时直接将 `reportMasked` 写入系统剪贴板；
   当 `includeFullKey === true` 且 `reportTemplateWithKeyPlaceholder` 非空时，在 Rust 侧按 `auth` 解析密钥
   （若为 `{ kind: 'preset', presetId }` 则直接查 SQLite 取出密文，永不跨 IPC 回传前端），将模板中的
   `{{API_KEY}}` 替换后写入 `arboard`；若 `auth.kind === 'none'` 则回退写入 `reportMasked`。
3. **`tester_presets_save` 更新保留密钥**：当 `id !== null`（更新已有预设）且 `auth.kind === 'preset'` 时，
   保留数据库里已存储的原 API Key 不覆盖；传入 `{ kind: 'ephemeral', apiKey }` 替换为新 Key；
   传入 `{ kind: 'none' }` 清空已存 Key（`hasKey: false, keyMasked: null`）。
4. **`tester_probe_models` 并发与中止**：`concurrency` 由后端钳制到 `1..=8`（推荐默认 `3`）。
   自动模式按模型目录中的 `supported_endpoint_types` 选择协议。优先使用站点首选协议，不支持时使用该模型首个已知协议。
   缺少声明或手动添加的模型使用站点首选协议。仅混合批次传 `modelProtocols`，只列与批次 `protocol` 不同的模型 ID。
   手动指定协议时省略映射。结果和进度中的 `result.protocol` 为实际使用的协议，结果顺序与输入一致。
   主探测与后续能力探测在同一批次共享退避。HTTP `429` 的 `Retry-After` 支持秒数和 HTTP 日期，最多等 5 秒。
   累计两次限流后串行派发，等待时可取消。Gemini 在明确耗尽输出预算且无回复时仅提高一次上限（4096 → 8192）。
   `inputTokens` 和 `outputTokens` 保留最终尝试的用量，`retryUsage` 单独汇总此前主探测尝试的已知用量，缺失时为 null。
   能力探测用量不计入这两个统计。
   调用 `tester_cancel_probe` 后须立即触发 `watch` 通道中断在途请求并返回 `{ cancelled: true }`；
   已结束或不存在的 `runId` 返回 `{ cancelled: false }`。
   **客户端 `runId`（可选）**：前端可传入 `runId`（推荐 `crypto.randomUUID()`），后端在其非空、长度 `≤ 64`
   且仅含 `[A-Za-z0-9-]` 时直接采用，否则自行生成。这样 UI 从第一条 `tester:probe-progress` 起即可按
   `runId` 严格过滤事件，并可在命令返回前发起取消；返回值中的 `runId` 始终为实际使用的 id。
5. **`tester_detect_endpoint` 零 Token 消耗**：只执行协议发现、`/models` 拉取与可选只读余额探测，
   不得自动触发任何计费对话/补全请求。工作台与菜单栏可传独立的 `onBalance` 通道，先返回模型列表，
   再通过通道接收一次余额或 null。前端只更新同一次发现结果。未传通道时仍同步返回余额，供密钥池判断额度。
   整次只读余额查询最多等待 5 秒。历史快照保存开始探测时已显示的余额。
6. **验真历史（Migration v11 + v14）**：`saveHistory: true` 时，一次 `tester_probe_models` 在同一事务内写入一行
   `probe_runs`（运行参数、耗时、计数、余额快照 `balance_json` 及 v14 新增的本地 `api_key`）与每个模型一行
   `probe_run_models`（`result_json` 为完整 `ProbeModelResult`，`ON DELETE CASCADE`）。明文 Key 仅存于本地
   0600 SQLite，**绝不**跨 IPC 回传前端（摘要仅暴露 `keyMasked` 与 `hasKey`），由 Rust 侧按
   `EndpointAuth::HistoryRun` 并校验同 Host 后解析使用；`errorDetail` 与响应头沿用探针层已脱敏的内容。
   每次写入后保留最新 1000 条未星标记录，其余删除；星标记录只能由用户删除或
   `tester_history_clear({ includePinned: true })` 清除。
   从历史「在工作台复测」时，若记录已保存 Key（`hasKey === true`）则通过 `{ kind: 'historyRun', runId }` 直接复测；
   仅对无已存 Key 的旧版本记录回退提示用户重新粘贴 Key。

7. **历史分页与协议筛选**：运行列表与模型明细独立使用 `limit` 和 `offset`，每次默认 50 条，单页上限 500 条。
   两者按 `createdAt DESC, id DESC` 排序，批次内按探测顺序排列。运行列表按批次协议筛选，模型视图按该条模型的实际协议筛选。
   SQLite v3 通过虚拟列和覆盖索引查询摘要，兼容只有 `summary_json` 的历史数据。

#### 3.4.3 Events 与 Streaming Channel

| 通道类型 | 名称 | Payload | 触发时机 |
|---|---|---|---|
| Event (`emit`) | `tester:probe-progress` | `{ runId: string; modelId: string; phase: 'running' \| 'done'; completed: number; total: number; result: ProbeModelResult \| null }` | `tester_probe_models` 每个模型开始探测（`phase: 'running', result: null`）与完成/失败/取消（`phase: 'done', result: ProbeModelResult`）时发出 |
| Event (`emit`) | `ui:navigate` | `{ screen?: 'lab' \| 'history' \| 'settings'; action?: 'consumeClipboard' \| null }` | 定向发往 `main` 窗口；当 `screen === 'lab'` 且 `action === 'consumeClipboard'` 时，Lab 主动调用 `tester_consume_clipboard`（事件本身严禁携带明文 Key） |
| Tauri `Channel` | `tester_chat_stream` 的 `onEvent` | `ChatStreamEvent` | 流式试聊期间高频增量推送 `delta`、最终 `done` 或 `error`，避免全局广播高频事件 |

#### 3.4.4 安全、网络与 Smart Input Parser 共享规则

- **独立 `tester_http` 客户端**：与拉取 models.dev 目录的 `catalog_http` 分开，不共享重定向策略。
  `connect_timeout = 10s`，`read_timeout = 90s`（对话探针总上限 `30s`、TTS 探针总上限 `45s`、生图探针总上限 `90s`），显式声明透明 `User-Agent: ModelProbe/<version>`，
  强制 `Accept-Encoding: identity`
  与 `Cache-Control: no-store`。重定向策略仅允许**同主机且不发生 `https → http` 降级**的最多 2 次跳转，
  跨主机重定向必须拦截并归类为 `redirectBlocked`（防止 API Key 随 302 泄露）。
  响应体上限：模型目录 `8 MiB`、错误正文 `64 KiB`、单次对话响应（SSE 或 JSON）`1 MiB`，探测归档仅保留前 `64 KiB` 的报文预览，超出响应上限时报告失败、媒体（图像/音频）响应 `16 MiB`。
- **客户端身份伪装（`clientIdentity`）**：detect / probe / active probe / chat 的全部出站请求接受可选的
  `clientIdentity: string | null`（User-Agent 覆盖，空白视为 `null`），用于仅限主流 Coding 客户端的
  中转站白名单（否则命中 `clientRestricted` 判定）。覆盖仅替换 `User-Agent` 请求头，
  不改变上述其余头与重定向策略；每次运行随 `probe_runs.client_identity` 持久化（Migration v2），
  历史「在工作台复测」时还原。预设为前端 `src/lib/clientIdentities.ts` 的 8 个白名单客户端。
- **内网地址放行与协议限制**：允许 `http://` / `https://` 访问 `127.0.0.1`、`localhost`、`[::1]` 及
  RFC1918 局域网地址（支持本机 Ollama / LM Studio / vLLM / 本地代理）；拒绝其他任意非 `http(s)` scheme。
- **日志脱敏**：内存中密钥统一用 `SecretString` 封装（`Debug` 恒输出 `[REDACTED]`）。
  Gemini 优先使用 `x-goog-api-key` 请求头；仅当老旧中转 401/403 回退 `?key=` 时，任何 URL 在写入
  `tracing` 日志、`errorDetail` 或 `endpointUrl` / `responseHeaders` 前必须剥离查询参数。
- **Smart Input Parser 共享规则（黄金测试集：`fixtures/tester_parser_fixtures.json`）**：
  Rust (`crates/modelprobe-core/src/tester/parser.rs`) 与 TypeScript (`src/lib/tester/parser.ts`) 必须严格
  遵守以下顺序规则并通过 `fixtures/tester_parser_fixtures.json` 全部用例：
  1. **预处理**：移除不可见零宽字符（`\u200B`、`\u200C`、`\u200D`、`\uFEFF`、`\u2060`）；将 `\r\n`/`\r` 统一为 `\n`；
     丢弃以 ```` ``` ```` 开头的 Markdown 代码块围栏行；将全角冒号 `：` 转为 `:`。
  2. **换行断裂 Key 拼接**：若某行以 `sk-` / `sk-ant-` / `sk-proj-` / `sk-svcacct-` / `sk-or-v1-` / `AIza` / `AQ.` / `gsk_` / `xai-` / `nvapi-` / `hf_`（及其后若干合法 Key 字符）
     结尾（可带 `key:` / `api_key:` / `密钥:` 等标签前缀），且下一非空行是单个连续 `[A-Za-z0-9._-]{8,}` token
     （不含 `:` 且不以 `http://`/`https://` 开头），则直接无分隔拼接还原完整 Key。
  3. **多 Key 提取与去重**：从 `Authorization: Bearer <k>`、`x-api-key: <k>`、`x-goog-api-key: <k>`、
     `.env` 的 `*_API_KEY=<k>` 以及独立边界上的 `sk-[A-Za-z0-9._-]{12,}` / `AIza[A-Za-z0-9_-]{20,}` / `AQ\.[A-Za-z0-9_-]{20,}` /
     `gsk_[A-Za-z0-9]{16,}` / `xai-[A-Za-z0-9_-]{16,}` / `nvapi-[A-Za-z0-9_-]{16,}` / `hf_[A-Za-z0-9]{16,}` 提取，
     剥离外层引号与尾部标点，忽略空串与占位符，区分大小写按首次出现顺序去重。
  4. **URL 提取与标准化**：提取首个 `https?://` URL 并剔除尾部中英文标点。
     若以 `#` 结尾则设 `rawUrlMode = true` 并仅移除末尾 `#`（保留原路径与后缀）；
     否则 `rawUrlMode = false`，移除 `?query` / `#fragment`，按顺序剥离已知端点后缀并产出 `protocolHint`：
     - `/chat/completions` → 剥离该段（保留 `/v1`），`protocolHint = 'openaiChat'`
     - `/responses` → 剥离该段（保留 `/v1`），`protocolHint = 'openaiResponses'`
     - `/v1/messages` 或 `/messages` → 剥离该段，`protocolHint = 'anthropicMessages'`
     - `/v1beta/models/<id>(?::(?:generateContent|streamGenerateContent))?` 或 `/v1/models/<id>:(?:generateContent|streamGenerateContent)` → 剥离从 `/v1beta/models`（或 `/v1/models`）起的整段，`protocolHint = 'geminiNative'`，并把 `<id>` 加入 `candidateModels`
     - `/v1beta/models` → 剥离该段，`protocolHint = 'geminiNative'`
     - `/models` → 剥离该段（保留 `/v1`）
     最后移除末尾多余的 `/`。
     **4b. 高置信度专属前缀 Key 默认官方端点推断**（仅当未提取到任何 URL 且 `apiKeys` 非空时）：
     按首个 Key 的专属前缀自动补全官方 `baseUrl`、`vendorHint` 与 `protocolHint`：
     - `sk-ant-` → `https://api.anthropic.com` (`"Anthropic"`, `'anthropicMessages'`)
     - `AIza` / `AQ.` → `https://generativelanguage.googleapis.com` (`"Google Gemini"`, `'geminiNative'`)
     - `sk-or-v1-` → `https://openrouter.ai/api/v1` (`"OpenRouter"`, `'openaiChat'`)
     - `sk-proj-` / `sk-svcacct-` → `https://api.openai.com/v1` (`"OpenAI"`, `'openaiChat'`)
     - `gsk_` → `https://api.groq.com/openai/v1` (`"Groq"`, `'openaiChat'`)
     - `xai-` → `https://api.x.ai/v1` (`"xAI (Grok)"`, `'openaiChat'`)
     - `nvapi-` → `https://integrate.api.nvidia.com/v1` (`"NVIDIA NIM"`, `'openaiChat'`)
     - `hf_` → `https://router.huggingface.co/v1` (`"Hugging Face"`, `'openaiChat'`)
     通用模糊前缀 `sk-...` 不做自动 URL 补全（`baseUrl = null`），由 UI 引导用户 1-Click 选定供应商。
  5. **协议提示回退**（仅当步骤 4 未确定 `protocolHint` 时）：
     `x-api-key` / `ANTHROPIC_*` / `sk-ant-` / `api.anthropic.com` → `'anthropicMessages'`；
     `x-goog-api-key` / `GEMINI_API_KEY` / `GOOGLE_API_KEY` / `AIza` / `AQ.` / `generativelanguage.googleapis.com` → `'geminiNative'`；
     `OPENAI_BASE_URL` / `OPENAI_API_KEY` → `'openaiChat'`；其余为 `null`。
  6. **供应商提示 (`vendorHint`)**：优先匹配显式标签行
     `^\s*(?:供应商|提供商|渠道|平台|vendor|provider)\s*:\s*(.+)$`（大小写不敏感）；
     否则按主机名推断常见官方/本机服务（OpenRouter、DeepSeek、OpenAI、Anthropic、Google Gemini、
     xAI (Grok)、Groq、NVIDIA NIM、SiliconFlow、Qwen (DashScope)、Mistral、Hugging Face、
     Moonshot (Kimi)、Zhipu (GLM)、Ollama、LM Studio）；否则为 `null`。
  7. **候选模型 (`candidateModels`)**：按出现顺序提取并去重：步骤 4 捕获的 Gemini `<id>`、
     JSON `"model": "..."`、`(OPENAI_|ANTHROPIC_|GEMINI_)?MODEL[:=]...`、
     以 `✅`/`❌`/`-`/`*`/`•` 开头的模型行（token 含 `-`/`/`/`.`/`:` 之一）、
     以及 `^\s*\d+[.)、]\s*<token>` 编号列表行；排除 URL 与 API Key token。

---

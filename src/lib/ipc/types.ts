/**
 * The IPC contract between the React UI and the Rust backend.
 *
 * Every shape here mirrors a serde type in `modelprobe-core` or `src-tauri`
 * field-for-field (camelCase over the wire). `mock.ts` and `real.ts` both
 * implement `IpcApi`; components import from `@/lib/ipc` only.
 */

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export type Language = 'zh-CN' | 'en';

export type ProxyMode = 'system' | 'direct' | 'custom';

export interface ProxyConfig {
  mode: ProxyMode;
  url: string;
  bypassLocal: boolean;
}

export interface ProxyTestOutcome {
  ok: boolean;
  latencyMs: number | null;
  httpStatus: number | null;
  targetHost: string;
  message: string;
}

export interface TestProxyInput {
  proxy: ProxyConfig;
}

/** Mirrors `src-tauri/src/settings.rs::Settings`. */
export interface Settings {
  language: Language;
  showInMenuBar?: boolean;
  hideDockIconWhenClosed?: boolean;
  proxy?: ProxyConfig;
}

// ---------------------------------------------------------------------------
// Navigation events
// ---------------------------------------------------------------------------

export type AppScreenId = 'lab' | 'history' | 'settings';

export type UiNavigateAction =
  | 'consumeClipboard'
  | 'checkUpdates'
  | 'newSession'
  | 'toggleRail'
  | 'toggleTheme'
  | 'syncCatalog';

export interface UiNavigatePayload {
  screen?: AppScreenId;
  action?: UiNavigateAction | null;
  text?: string | null;
  historyRunId?: string | null;
}

export interface OpenMainWindowArgs {
  screen?: AppScreenId | null;
  action?: UiNavigateAction | null;
  text?: string | null;
  historyRunId?: string | null;
}

// ---------------------------------------------------------------------------
// Endpoint Lab — CONTRACT.md §3.4
// ---------------------------------------------------------------------------

export type ProtocolKind =
  'openaiChat' | 'openaiResponses' | 'anthropicMessages' | 'geminiNative';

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
  'verified' | 'partial' | 'unsupported' | 'untested';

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
  /**
   * Prompt tokens served from the provider's prompt cache (Anthropic
   * `cache_read_input_tokens`, OpenAI `*.cached_tokens`, Gemini
   * `cachedContentTokenCount`). Already included in `inputTokens`; absent on
   * runs recorded before cache tracking.
   */
  cacheReadTokens?: number | null;
  /** Tokens billed at the cache-write rate (Anthropic cache creation). */
  cacheCreationTokens?: number | null;
  /** Earlier primary attempts only. The final attempt's counts stay separate. */
  retryUsage?: {
    count: number;
    inputTokens: number | null;
    outputTokens: number | null;
  };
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
  /** Sanitized real HTTP request/response exchange (bounded to 64 KiB, secrets redacted). */
  requestUrl?: string | null;
  requestHeaders?: Record<string, string>;
  requestBody?: string | null;
  responseBody?: string | null;
}

/** Never includes plaintext apiKey; only exposes masked keyMasked (§3.1). */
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

/** Persisted probe history summary; never returns plaintext apiKey over IPC. */
export interface ProbeRunSummary {
  id: string;
  presetId: string | null;
  host: string;
  baseUrl: string;
  protocol: ProtocolKind;
  vendorHint: string | null;
  keyMasked: string | null;
  /** Whether a stored API key exists in Rust SQLite for `EndpointAuth::historyRun`. */
  hasKey: boolean;
  modelsTotal: number;
  modelsPassed: number;
  modelsFailed: number;
  summaryJson: string;
  /** When the run finished and was recorded. */
  createdAt: string;
  // Detailed-history fields (migration v11). Runs recorded before v11 report
  // null / false / [] here and `hasDetails: false`.
  profile: ProbeProfile | null;
  customPrompt: string | null;
  language: string | null;
  concurrency: number | null;
  activeCapabilities: CapabilityKey[];
  rawUrlMode: boolean;
  startedAt: string | null;
  durationMs: number | null;
  /** The user stopped the run before every model finished. */
  cancelled: boolean;
  /** Models whose upstream answered as a different model. */
  modelsMismatch: number;
  /**
   * The `User-Agent` the run presented (wire-client identity override).
   * Runs recorded before migration v2 report `null` (= ModelProbe default).
   */
  clientIdentity: string | null;
  /** Pinned runs are exempt from automatic retention pruning. */
  pinned: boolean;
  /** Full per-model results are stored. */
  hasDetails: boolean;
}

/** One recorded run with every per-model result as the probe returned it. */
export interface ProbeRunDetail {
  run: ProbeRunSummary;
  results: ProbeModelResult[];
  /** Balance the Lab showed when the run started. */
  balance: BalanceSnapshot | null;
}

export type ProbeHistoryOutcome =
  'all' | 'allPassed' | 'hasFailed' | 'hasMismatch';

export interface ProbeHistoryQuery {
  /** Host, base URL, vendor, masked key or any tested model ID. */
  search?: string | null;
  /** Exact tested model ID filter. */
  model?: string | null;
  outcome?: ProbeHistoryOutcome;
  protocol?: ProtocolKind | null;
  /** Runs where some model failed with this category. */
  errorCategory?: ProbeErrorCategory | null;
  /** RFC 3339; only runs recorded at or after this instant. */
  since?: string | null;
  pinnedOnly?: boolean;
  limit?: number | null;
  offset?: number | null;
}

export interface ProbeHistoryStats {
  runs: number;
  modelsTotal: number;
  modelsPassed: number;
  modelsFailed: number;
  modelsMismatch: number;
}

export interface ProbeHistoryPage {
  items: ProbeRunSummary[];
  /** Runs matching the filter (all pages). */
  total: number;
  stats: ProbeHistoryStats;
  /** Distinct model IDs recorded across history (ordered by frequency desc). */
  availableModels?: string[];
  /** Error categories across history with their run counts (desc). */
  availableErrorCategories?: Array<{
    category: ProbeErrorCategory;
    runs: number;
  }>;
}

/**
 * One per-model verification record across runs — the ledger behind the
 * history "model view". `result` is slimmed: no request/response bodies,
 * headers or exchange (the run detail still carries them).
 */
export interface ModelProbeRecord {
  runId: string;
  position: number;
  host: string;
  baseUrl: string;
  vendorHint: string | null;
  protocol: ProtocolKind;
  /** When the owning run was recorded. */
  createdAt: string;
  result: ProbeModelResult;
}

export interface ModelRecordPage {
  records: ModelProbeRecord[];
  /** Records matching the filter (all pages). */
  total: number;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type ChatStreamEvent =
  | {
      kind: 'delta';
      text: string;
      reasoning: string | null;
      ttftMs: number | null;
    }
  | {
      kind: 'done';
      totalMs: number;
      inputTokens: number | null;
      outputTokens: number | null;
      cacheReadTokens: number | null;
      cacheCreationTokens: number | null;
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

// Endpoint Lab command input shapes — CONTRACT.md §3.4.2

export type TesterParseInputArgs = {
  text: string;
};

export type TesterDetectEndpointArgs = {
  /** Optional Tauri channel. Without it the response includes the balance. */
  onBalance?: (endpoint: DetectedEndpoint, balance: BalanceSnapshot) => void;
  baseUrl: string;
  rawUrlMode: boolean;
  auth: EndpointAuth;
  protocolHint: ProtocolKind | null;
  vendorHint: string | null;
  candidateModels: string[];
  /** Wire-client identity override (User-Agent); `null` = ModelProbe default. */
  clientIdentity: string | null;
};

export type TesterProbeModelsArgs = {
  baseUrl: string;
  rawUrlMode: boolean;
  auth: EndpointAuth;
  protocol: ProtocolKind;
  /** Auto mode only. Models absent from this map use the batch protocol. */
  modelProtocols?: Record<string, ProtocolKind>;
  models: string[];
  profile: ProbeProfile;
  customPrompt: string | null;
  concurrency: number;
  language: Language;
  activeCapabilities: CapabilityKey[];
  presetId: string | null;
  vendorHint: string | null;
  saveHistory: boolean;
  /** Balance shown when the run started; recorded with the history. */
  balance?: BalanceSnapshot | null;
  /**
   * Client-generated run id (`crypto.randomUUID()`), so the UI can filter
   * `tester:probe-progress` by run from the very first event and cancel
   * before the command returns. Must be 1–64 chars of `[A-Za-z0-9-]`;
   * otherwise (or when omitted) the backend mints its own id.
   */
  runId?: string;
  /** Wire-client identity override (User-Agent); `null` = ModelProbe default. */
  clientIdentity: string | null;
};

export type TesterCancelProbeArgs = {
  runId: string;
};

export type TesterRecordProbeRunArgs = {
  baseUrl: string;
  rawUrlMode: boolean;
  auth: EndpointAuth;
  protocol: ProtocolKind;
  presetId: string | null;
  vendorHint: string | null;
  profile: ProbeProfile;
  language: Language;
  durationMs?: number | null;
  clientIdentity: string | null;
  balance?: BalanceSnapshot | null;
  results: ProbeModelResult[];
};

export interface TesterRecordProbeRunResult {
  historyId: string;
}

export type ReasoningEffort =
  'off' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export type TesterChatStreamArgs = {
  baseUrl: string;
  rawUrlMode: boolean;
  auth: EndpointAuth;
  protocol: ProtocolKind;
  model: string;
  messages: ChatMessage[];
  temperature: number | null;
  maxTokens: number | null;
  enableReasoning: boolean;
  reasoningEffort?: ReasoningEffort | null;
  /** Wire-client identity override (User-Agent); `null` = ModelProbe default. */
  clientIdentity: string | null;
};

export type TtsOutputFormat = 'mp3' | 'wav' | 'opus' | 'aac' | 'flac';

export type TesterGenerateImageArgs = {
  baseUrl: string;
  rawUrlMode: boolean;
  auth: EndpointAuth;
  protocol: ProtocolKind;
  model: string;
  prompt: string;
  /** Optional size such as '1024x1024', '1024x1792', '1792x1024', '512x512'; null = upstream default. */
  size?: string | null;
  clientIdentity: string | null;
  /** Optional client-generated runId so `testerCancelProbe` can cancel in flight. */
  runId?: string;
};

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

export type TesterGenerateSpeechArgs = {
  baseUrl: string;
  rawUrlMode: boolean;
  auth: EndpointAuth;
  protocol: ProtocolKind;
  model: string;
  input: string;
  /** Voice ID (e.g. 'alloy', 'nova', 'Cherry', 'Kore'); null/empty = model default. */
  voice?: string | null;
  responseFormat?: TtsOutputFormat | null;
  /** Synthesis speed (0.25..=4.0); null = upstream default (1.0). */
  speed?: number | null;
  clientIdentity: string | null;
  /** Optional client-generated runId so `testerCancelProbe` can cancel in flight. */
  runId?: string;
};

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

export type TesterCopyReportArgs = {
  reportMasked: string;
  reportTemplateWithKeyPlaceholder: string | null;
  includeFullKey: boolean;
  auth: EndpointAuth;
};

export type TesterPresetSaveArgs = {
  id: string | null;
  label: string;
  baseUrl: string;
  rawUrlMode: boolean;
  protocolHint: ProtocolKind | null;
  vendorHint: string | null;
  auth: EndpointAuth;
};

export type TesterPresetDeleteArgs = {
  id: string;
};

export type TesterHistoryListArgs = {
  limit: number | null;
};

export type TesterHistoryDeleteArgs = {
  id: string;
};

export type TesterHistoryGetArgs = {
  id: string;
};

export type TesterHistorySetPinnedArgs = {
  id: string;
  pinned: boolean;
};

export type TesterHistoryClearArgs = {
  /** Also delete pinned runs. Default false. */
  includePinned: boolean;
};

// models.dev Catalog types & command inputs

export type CatalogSource = 'bundled' | 'cache' | 'remote';

export interface CatalogModel {
  id: string;
  name: string;
  providerId: string;
  providerName: string;
  family?: string | null;
  releaseDate?: string | null;
  knowledge?: string | null;
  status?: string | null;
  reasoning: boolean;
  toolCall: boolean;
  structuredOutput: boolean;
  attachment: boolean;
  vision: boolean;
  pdf: boolean;
  textOutput: boolean;
  nonTextOutput: boolean;
  contextLimit?: number | null;
  outputLimit?: number | null;
  inputCostPerM?: number | null;
  outputCostPerM?: number | null;
  cacheReadCostPerM?: number | null;
}

export interface ModelsCatalogMeta {
  source: CatalogSource;
  fetchedAt: string | null;
  etag: string | null;
  providerCount: number;
  modelCount: number;
  stale: boolean;
}

export interface ModelsCatalogRecommendations {
  matchedProviderId: string | null;
  matchedProviderName: string | null;
  models: CatalogModel[];
  meta: ModelsCatalogMeta;
}

export type TesterModelsCatalogRecommendArgs = {
  baseUrl?: string | null;
  vendorHint?: string | null;
  protocol: ProtocolKind;
  limit?: number;
};

export type TesterModelsCatalogSearchArgs = {
  query: string;
  baseUrl?: string | null;
  vendorHint?: string | null;
  protocol?: ProtocolKind | null;
  limit?: number;
};

export type TesterModelsCatalogLookupArgs = {
  modelId: string;
  baseUrl?: string | null;
  vendorHint?: string | null;
};

export type TesterModelsCatalogRefreshArgs = {
  force?: boolean;
};

export interface IpcEventMap {
  'settings:updated': Settings;
  'ui:navigate': UiNavigatePayload;
  'tray:shown': Record<string, never>;
  'tester:probe-progress': TesterProbeProgress;
}

export type IpcEventName = keyof IpcEventMap;

export type UnlistenFn = () => void;

/**
 * The single surface every component talks to. `mock.ts` and `real.ts` both
 * implement this; `index.ts` picks one at runtime. Components import from
 * `@/lib/ipc` and never from either implementation directly.
 */
export interface IpcApi {
  settingsGet(): Promise<Settings>;
  settingsUpdate(patch: Partial<Settings>): Promise<Settings>;
  settingsTestProxy(input: TestProxyInput): Promise<ProxyTestOutcome>;
  appOpenMainWindow(input?: OpenMainWindowArgs): Promise<{ ok: true }>;
  appHideTrayPopover(): Promise<{ ok: true }>;
  appToggleTrayPopover(): Promise<{ ok: true }>;

  /** Endpoint Lab (CONTRACT.md §3.4.2). */
  testerParseInput(input: TesterParseInputArgs): Promise<ParsedEndpointInput>;
  testerDetectEndpoint(
    input: TesterDetectEndpointArgs,
  ): Promise<DetectedEndpoint>;
  testerProbeModels(
    input: TesterProbeModelsArgs,
  ): Promise<TesterProbeModelsResult>;
  testerCancelProbe(
    input: TesterCancelProbeArgs,
  ): Promise<{ cancelled: boolean }>;
  testerRecordProbeRun(
    input: TesterRecordProbeRunArgs,
  ): Promise<TesterRecordProbeRunResult>;
  testerChatStream(
    input: TesterChatStreamArgs,
    onEvent: (event: ChatStreamEvent) => void,
  ): Promise<{ runId: string }>;
  testerGenerateImage(
    input: TesterGenerateImageArgs,
  ): Promise<TesterGenerateImageResult>;
  testerGenerateSpeech(
    input: TesterGenerateSpeechArgs,
  ): Promise<TesterGenerateSpeechResult>;
  testerPeekClipboard(): Promise<TesterClipboardPeek>;
  testerConsumeClipboard(): Promise<ParsedEndpointInput | null>;
  testerCopyReport(input: TesterCopyReportArgs): Promise<{ ok: true }>;
  testerPresetsList(): Promise<EndpointPresetSummary[]>;
  testerPresetsSave(
    input: TesterPresetSaveArgs,
  ): Promise<EndpointPresetSummary>;
  testerPresetsDelete(input: TesterPresetDeleteArgs): Promise<{ ok: true }>;
  testerHistoryList(input: TesterHistoryListArgs): Promise<ProbeRunSummary[]>;
  testerHistoryDelete(input: TesterHistoryDeleteArgs): Promise<{ ok: true }>;
  testerHistoryQuery(input: ProbeHistoryQuery): Promise<ProbeHistoryPage>;

  testerHistoryModelRecords(input: ProbeHistoryQuery): Promise<ModelRecordPage>;
  testerHistoryGet(input: TesterHistoryGetArgs): Promise<ProbeRunDetail | null>;
  testerHistorySetPinned(
    input: TesterHistorySetPinnedArgs,
  ): Promise<{ ok: boolean }>;
  testerHistoryClear(
    input: TesterHistoryClearArgs,
  ): Promise<{ deleted: number }>;
  testerModelsCatalogRecommend(
    input: TesterModelsCatalogRecommendArgs,
  ): Promise<ModelsCatalogRecommendations>;
  testerModelsCatalogSearch(
    input: TesterModelsCatalogSearchArgs,
  ): Promise<CatalogModel[]>;
  testerModelsCatalogLookup(
    input: TesterModelsCatalogLookupArgs,
  ): Promise<CatalogModel | null>;
  testerModelsCatalogRefresh(
    input?: TesterModelsCatalogRefreshArgs,
  ): Promise<ModelsCatalogMeta>;

  listen<E extends IpcEventName>(
    event: E,
    handler: (payload: IpcEventMap[E]) => void,
  ): Promise<UnlistenFn>;
}

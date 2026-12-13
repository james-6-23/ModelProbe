/**
 * In-memory implementation of `IpcApi` for `pnpm dev` in a plain browser and
 * for Vitest. Deterministic when `liveEvents: false` and `latency: 0`.
 *
 * Endpoint Lab behaviour is simulated without any network access: detection,
 * probing and chat stream canned-but-plausible results.
 */

import {
  extractHost,
  isLocalEndpointUrl,
  maskApiKey,
  parseEndpointInput,
} from '@/lib/tester/parser';
import { API_KEY_PLACEHOLDER } from '@/lib/tester/report';
import type {
  ActiveProbeOutcome,
  BalanceSnapshot,
  CapabilityKey,
  CatalogModel,
  DetectedEndpoint,
  DiscoveredModel,
  EndpointPresetSummary,
  IpcApi,
  IpcEventMap,
  IpcEventName,
  ModelsCatalogMeta,
  ModelsCatalogRecommendations,
  ParsedEndpointInput,
  ProbeErrorCategory,
  ProbeModelResult,
  ProbeHistoryPage,
  ProbeHistoryQuery,
  ModelProbeRecord,
  ModelRecordPage,
  ProbeRunDetail,
  ProbeRunSummary,
  ProtocolDetection,
  ProtocolKind,
  Settings,
  TesterClipboardPeek,
  TesterGenerateImageArgs,
  TesterGenerateImageResult,
  TesterGenerateSpeechArgs,
  TesterGenerateSpeechResult,
  UnlistenFn,
} from './types';

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function randomInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Seed data
// ---------------------------------------------------------------------------

const DEFAULT_SETTINGS: Settings = {
  language: 'zh-CN',
  showInMenuBar: true,
  hideDockIconWhenClosed: false,
  proxy: {
    mode: 'system',
    url: '',
    bypassLocal: true,
  },
};

// ---------------------------------------------------------------------------
// Mock state + event bus
// ---------------------------------------------------------------------------

type Handler = (payload: never) => void;

export interface MockOptions {
  /** Set false in tests so nothing fires on its own during assertions. */
  liveEvents?: boolean;
  /** Set 0 in tests to remove artificial latency. */
  latency?: number;
  seed?: number;
  /**
   * Optional simulated clipboard payload for Endpoint Lab peek/consume.
   * Defaults to a realistic New API snippet when `liveEvents` is true, and
   * `null` in deterministic test mode (`liveEvents: false`).
   */
  mockClipboardText?: string | null;
}

const MOCK_RED_16X16_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mP4z8BAEmIY1TCqYfhqAACQ+f8B8u7oVwAAAABJRU5ErkJggg==';
// Valid 46-byte silent 8kHz 8-bit mono PCM RIFF WAV
const MOCK_SILENT_WAV_B64 =
  'UklGRiYAAABXQVZFZm10IBAAAAABAAEARKwAAESsAAABAAgAZGF0YQIAAACAgA==';

function isMockImageModelId(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return (
    lower.includes('dall-e') ||
    lower.includes('gpt-image') ||
    lower.includes('imagen') ||
    lower.includes('flux') ||
    lower.includes('seedream') ||
    lower.includes('kolors') ||
    lower.includes('stable-diffusion') ||
    lower.includes('sdxl') ||
    lower.includes('ideogram') ||
    lower.includes('recraft') ||
    lower.includes('cogview') ||
    lower.includes('wanx') ||
    lower.includes('-image') ||
    lower.includes('image-gen')
  );
}

function isMockTtsModelId(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return (
    lower.startsWith('tts-') ||
    lower.endsWith('-tts') ||
    lower.includes('-tts-') ||
    lower.includes('cosyvoice') ||
    lower.includes('kokoro') ||
    lower.includes('fish-speech') ||
    lower.startsWith('speech-0')
  );
}

const DEFAULT_MOCK_CLIPBOARD =
  '供应商: New API\nAPI: https://jojocode.com/v1\nkey: sk-z8kGcmFwTESTmockKEY0000000000000000000000hmlc';

const MOCK_LAB_MODELS: readonly DiscoveredModel[] = [
  {
    id: 'gpt-6-astra',
    ownedBy: 'openai',
    supportedProtocols: ['openaiChat', 'openaiResponses'],
    capabilities: [
      { capability: 'vision', source: 'metadata' },
      { capability: 'tools', source: 'metadata' },
      { capability: 'reasoning', source: 'metadata' },
      { capability: 'structuredOutput', source: 'metadata' },
      { capability: 'files', source: 'inferred' },
    ],
    skipBatchByDefault: false,
  },
  {
    id: 'gpt-5.6-sol',
    ownedBy: 'openai',
    supportedProtocols: ['openaiChat', 'openaiResponses'],
    capabilities: [
      { capability: 'vision', source: 'metadata' },
      { capability: 'tools', source: 'metadata' },
      { capability: 'reasoning', source: 'inferred' },
      { capability: 'structuredOutput', source: 'inferred' },
    ],
    skipBatchByDefault: false,
  },
  {
    id: 'claude-sonnet-4-5',
    ownedBy: 'anthropic',
    supportedProtocols: ['openaiChat', 'anthropicMessages'],
    capabilities: [
      { capability: 'vision', source: 'metadata' },
      { capability: 'tools', source: 'metadata' },
      { capability: 'reasoning', source: 'metadata' },
      { capability: 'files', source: 'inferred' },
    ],
    skipBatchByDefault: false,
  },
  {
    id: 'gemini-2.5-pro',
    ownedBy: 'google',
    supportedProtocols: ['openaiChat', 'geminiNative'],
    capabilities: [
      { capability: 'vision', source: 'metadata' },
      { capability: 'tools', source: 'metadata' },
      { capability: 'reasoning', source: 'metadata' },
      { capability: 'files', source: 'metadata' },
      { capability: 'webSearch', source: 'inferred' },
    ],
    skipBatchByDefault: false,
  },
  {
    id: 'codex-auto-review',
    ownedBy: 'custom',
    supportedProtocols: ['openaiResponses'],
    capabilities: [],
    skipBatchByDefault: false,
  },
  {
    id: 'gpt-image-1',
    ownedBy: 'openai',
    supportedProtocols: ['openaiChat'],
    capabilities: [{ capability: 'imageGen', source: 'inferred' }],
    skipBatchByDefault: true,
  },
];

export function createMockIpc(options: MockOptions = {}): IpcApi {
  const {
    liveEvents = true,
    latency = 1,
    seed = 20260728,
    mockClipboardText = liveEvents ? DEFAULT_MOCK_CLIPBOARD : null,
  } = options;

  const rng = makeRng(seed);
  const now = Date.now();
  let settings: Settings = { ...DEFAULT_SETTINGS };

  // Endpoint Lab in-memory state (secrets stay isolated from summaries)
  let testerClipboard: string | null = mockClipboardText;
  let nextTesterRunSeq = 1;
  const activeTesterRuns = new Map<string, { cancelled: boolean }>();
  const testerPresetSecrets = new Map<string, string>();
  const testerHistorySecrets = new Map<string, string>();
  let testerPresets: EndpointPresetSummary[] = [
    {
      id: 'preset-newapi-demo',
      label: 'New API · Jojocode',
      baseUrl: 'https://jojocode.com/v1',
      rawUrlMode: false,
      protocolHint: 'openaiChat',
      vendorHint: 'New API',
      keyMasked: 'sk-z8kGc…hmlc',
      hasKey: true,
      createdAt: new Date(now - 2 * 86_400_000).toISOString(),
      updatedAt: new Date(now - 3_600_000).toISOString(),
    },
  ];
  testerPresetSecrets.set(
    'preset-newapi-demo',
    'sk-z8kGcmFwTESTmockKEY0000000000000000000000hmlc',
  );
  testerHistorySecrets.set(
    'run-seed-2',
    'sk-z8kGcmFwTESTmockKEY0000000000000000000000hmlc',
  );
  testerHistorySecrets.set(
    'run-seed-3',
    'sk-ant-api03-TESTmockKEY000000000000000000009012',
  );
  const seedRunBase = {
    hasKey: false,
    profile: null,
    customPrompt: null,
    language: null,
    concurrency: null,
    activeCapabilities: [],
    rawUrlMode: false,
    startedAt: null,
    durationMs: null,
    cancelled: false,
    modelsMismatch: 0,
    clientIdentity: null,
    pinned: false,
    hasDetails: false,
  } satisfies Partial<ProbeRunSummary>;
  const seedResult = (
    modelId: string,
    overrides: Partial<ProbeModelResult> = {},
  ): ProbeModelResult => {
    const protocol = overrides.protocol ?? 'openaiChat';
    const returned = overrides.returnedModel ?? modelId;
    const reply =
      overrides.fullReply ?? `I am ${modelId}, a large language model.`;
    const isAnthropic = protocol === 'anthropicMessages';
    const defaultReqUrl = isAnthropic
      ? 'POST https://api.anthropic.com/v1/messages'
      : 'POST https://jojocode.com/v1/chat/completions';
    const defaultReqHeaders: Record<string, string> = isAnthropic
      ? {
          'content-type': 'application/json',
          accept: 'text/event-stream, application/json',
          'anthropic-version': '2023-06-01',
          'x-api-key': 'sk-ant-...9012',
        }
      : {
          'content-type': 'application/json',
          accept: 'text/event-stream, application/json',
          authorization: 'Bearer sk-z8kGc...hmlc',
        };
    const defaultReqBody = JSON.stringify(
      isAnthropic
        ? {
            model: modelId,
            max_tokens: 256,
            stream: true,
            messages: [
              { role: 'user', content: 'Briefly state which model you are.' },
            ],
          }
        : {
            model: modelId,
            messages: [
              { role: 'user', content: 'Briefly state which model you are.' },
            ],
            stream: true,
            max_tokens: 256,
            stream_options: { include_usage: true },
          },
      null,
      2,
    );
    const defaultRespBody = isAnthropic
      ? [
          `event: message_start`,
          `data: ${JSON.stringify({
            type: 'message_start',
            message: {
              id: 'msg_011ChmJKzy1Dq7PTSANc7eSz',
              type: 'message',
              role: 'assistant',
              model: returned,
              content: [],
              stop_reason: null,
              usage: { input_tokens: 21, output_tokens: 0 },
            },
          })}`,
          '',
          `event: content_block_start`,
          `data: ${JSON.stringify({
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'thinking', thinking: '', signature: '' },
          })}`,
          '',
          `event: content_block_delta`,
          `data: ${JSON.stringify({
            type: 'content_block_delta',
            index: 0,
            delta: {
              type: 'signature_delta',
              signature:
                'CAQSggcKEAgUGAI4AUIIdGhpbmtpbmcSDOrf+4lZ+jPLpLrKKxoMb7eF1Qv6H+mFoNAMIjAbqjNrh9Ui0zaG5jc9YUYnyPbiLc8Vi0Sy9vKW',
            },
          })}`,
          '',
          `event: content_block_start`,
          `data: ${JSON.stringify({
            type: 'content_block_start',
            index: 1,
            content_block: { type: 'text', text: '' },
          })}`,
          '',
          `event: content_block_delta`,
          `data: ${JSON.stringify({
            type: 'content_block_delta',
            index: 1,
            delta: { type: 'text_delta', text: reply },
          })}`,
          '',
          `event: message_delta`,
          `data: ${JSON.stringify({
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 28 },
          })}`,
          '',
          `event: message_stop`,
          `data: {"type":"message_stop"}`,
        ].join('\n')
      : [
          `data: ${JSON.stringify({
            id: 'chatcmpl-mock-01',
            object: 'chat.completion.chunk',
            model: returned,
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: reply },
                finish_reason: null,
              },
            ],
          })}`,
          `data: ${JSON.stringify({
            id: 'chatcmpl-mock-01',
            object: 'chat.completion.chunk',
            model: returned,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: {
              prompt_tokens: 21,
              completion_tokens: 28,
              total_tokens: 49,
            },
          })}`,
          'data: [DONE]',
        ].join('\n\n');

    return {
      modelId,
      protocol,
      status: 'passed',
      ttftMs: 420,
      totalMs: 1_380,
      outputTokens: 28,
      inputTokens: 21,
      cacheReadTokens: 12,
      cacheCreationTokens: null,
      tokensPerSec: 29.8,
      replyPreview: `I am ${modelId}.`,
      fullReply: reply,
      returnedModel: returned,
      modelMismatch: false,
      repetitionWarning: false,
      httpStatus: 200,
      errorCategory: null,
      errorDetail: null,
      suggestedProtocol: null,
      activeProbes: [],
      responseHeaders: { 'content-type': 'text/event-stream' },
      requestUrl: defaultReqUrl,
      requestHeaders: defaultReqHeaders,
      requestBody: defaultReqBody,
      responseBody: defaultRespBody,
      ...overrides,
    };
  };
  const testerHistoryDetails = new Map<
    string,
    { results: ProbeModelResult[]; balance: BalanceSnapshot | null }
  >();
  testerHistoryDetails.set('run-seed-2', {
    balance: {
      source: 'newApi',
      totalUsd: 50,
      usedUsd: 12.4,
      remainingUsd: 37.6,
      currency: 'USD',
      rawText: null,
    },
    results: [
      seedResult('gpt-6-astra', {
        returnedModel: 'gpt-6-astra-mini',
        modelMismatch: true,
        activeProbes: [
          { capability: 'tools', passed: true, latencyMs: 820, detail: null },
          {
            capability: 'vision',
            passed: false,
            latencyMs: 640,
            detail: 'I cannot see images.',
          },
        ],
      }),
      seedResult('gpt-5.6-sol'),
      seedResult('codex-auto-review', {
        status: 'failed',
        ttftMs: null,
        totalMs: 210,
        outputTokens: null,
        inputTokens: null,
        cacheReadTokens: null,
        cacheCreationTokens: null,
        tokensPerSec: null,
        replyPreview: null,
        fullReply: null,
        returnedModel: null,
        httpStatus: 403,
        errorCategory: 'permissionOrQuota',
        errorDetail: 'model codex-auto-review is not available for this group',
        responseHeaders: { 'content-type': 'application/json' },
        responseBody: JSON.stringify(
          {
            error: {
              message:
                'model codex-auto-review is not available for this group',
              type: 'permission_error',
              code: 'model_not_allowed',
            },
          },
          null,
          2,
        ),
      }),
    ],
  });
  testerHistoryDetails.set('run-seed-3', {
    balance: null,
    results: [
      seedResult('claude-sonnet-4-5', {
        protocol: 'anthropicMessages',
        ttftMs: 910,
        totalMs: 2_240,
      }),
    ],
  });
  const buildCompactSummaryJson = (items: ProbeModelResult[]): string =>
    JSON.stringify({
      models: items.map((r) => r.modelId),
      results: items.map((r) => ({
        modelId: r.modelId,
        protocol: r.protocol,
        status: r.status,
        ttftMs: r.ttftMs,
        totalMs: r.totalMs,
        tokensPerSec: r.tokensPerSec,
        modelMismatch: r.modelMismatch,
        returnedModel: r.returnedModel,
        httpStatus: r.httpStatus,
        errorCategory: r.errorCategory,
      })),
    });

  let testerHistory: ProbeRunSummary[] = [
    {
      ...seedRunBase,
      id: 'run-seed-2',
      presetId: 'preset-newapi-demo',
      host: 'jojocode.com',
      baseUrl: 'https://jojocode.com/v1',
      protocol: 'openaiChat',
      vendorHint: 'New API',
      keyMasked: 'sk-z8kGc…hmlc',
      hasKey: true,
      modelsTotal: 3,
      modelsPassed: 2,
      modelsFailed: 1,
      summaryJson: buildCompactSummaryJson(
        testerHistoryDetails.get('run-seed-2')!.results,
      ),
      createdAt: new Date(now - 1_800_000).toISOString(),
      profile: 'deep',
      language: 'zh-CN',
      concurrency: 3,
      activeCapabilities: ['vision', 'tools'],
      startedAt: new Date(now - 1_806_500).toISOString(),
      durationMs: 6_500,
      modelsMismatch: 1,
      pinned: true,
      hasDetails: true,
    },
    {
      ...seedRunBase,
      id: 'run-seed-3',
      presetId: null,
      host: 'api.anthropic.com',
      baseUrl: 'https://api.anthropic.com',
      protocol: 'anthropicMessages',
      vendorHint: 'Anthropic',
      keyMasked: 'sk-ant-…9012',
      hasKey: true,
      modelsTotal: 1,
      modelsPassed: 1,
      modelsFailed: 0,
      summaryJson: buildCompactSummaryJson(
        testerHistoryDetails.get('run-seed-3')!.results,
      ),
      createdAt: new Date(now - 26 * 3_600_000).toISOString(),
      profile: 'identity',
      language: 'zh-CN',
      concurrency: 3,
      startedAt: new Date(now - 26 * 3_600_000 - 2_300).toISOString(),
      durationMs: 2_300,
      hasDetails: true,
    },
    {
      ...seedRunBase,
      id: 'run-seed-1',
      presetId: 'preset-newapi-demo',
      host: 'jojocode.com',
      baseUrl: 'https://jojocode.com/v1',
      protocol: 'openaiChat',
      vendorHint: 'New API',
      keyMasked: 'sk-z8kGc…hmlc',
      modelsTotal: 1,
      modelsPassed: 0,
      modelsFailed: 1,
      summaryJson: JSON.stringify({
        models: ['gpt-6-astra'],
        results: [
          {
            modelId: 'gpt-6-astra',
            protocol: 'openaiChat',
            status: 'failed',
            ttftMs: null,
            totalMs: 80,
            tokensPerSec: null,
            httpStatus: 429,
            errorCategory: 'rateLimited',
          },
        ],
      }),
      createdAt: new Date(now - 4 * 86_400_000).toISOString(),
    },
  ];

  const listeners = new Map<IpcEventName, Set<Handler>>();

  function emit<E extends IpcEventName>(event: E, payload: IpcEventMap[E]) {
    const set = listeners.get(event);
    if (!set) return;
    for (const handler of set) {
      (handler as (p: IpcEventMap[E]) => void)(payload);
    }
  }

  function lag(): Promise<void> {
    if (latency <= 0) return Promise.resolve();
    return delay(latency * randomInt(rng, 80, 320));
  }

  /** Model IDs a run recorded, from its detail rows or legacy summary. */
  const runModelIds = (run: ProbeRunSummary): string[] => {
    const detailed = testerHistoryDetails
      .get(run.id)
      ?.results.map((r) => r.modelId);
    if (detailed && detailed.length > 0) return detailed;
    try {
      const parsed = JSON.parse(run.summaryJson) as {
        models?: unknown;
        results?: Array<{ modelId?: unknown }>;
      };
      if (Array.isArray(parsed.models)) {
        return parsed.models.filter((m): m is string => typeof m === 'string');
      }
      if (Array.isArray(parsed.results)) {
        return parsed.results
          .map((r) => r.modelId)
          .filter((m): m is string => typeof m === 'string');
      }
    } catch {
      /* ignore */
    }
    return [];
  };

  /** Run-level filter predicate shared by the page and ledger queries. */
  const runMatches = (
    run: ProbeRunSummary,
    input: ProbeHistoryQuery,
  ): boolean => {
    const term = input.search?.trim().toLowerCase() ?? '';
    const exactModel = input.model?.trim() ?? '';
    const since = input.since ? Date.parse(input.since) : null;
    const runModels = runModelIds(run);
    if (exactModel && !runModels.includes(exactModel)) return false;
    if (term) {
      // Mirrors the store: whitespace terms AND, `|` alternatives OR.
      const results = resultsForRun(run);
      const haystack = [
        run.host,
        run.baseUrl,
        run.vendorHint ?? '',
        run.keyMasked ?? '',
        run.clientIdentity ?? '',
        ...runModels,
        ...results.flatMap((r) => [
          r.returnedModel ?? '',
          r.errorDetail ?? '',
          r.errorCategory ?? '',
        ]),
      ].map((v) => v.toLowerCase());
      const statuses = results.map((r) => String(r.httpStatus ?? ''));
      const matches = term.split(/\s+/).every((t) => {
        const alts = t.split('|').filter(Boolean);
        return (
          alts.length === 0 ||
          alts.some(
            (alt) =>
              haystack.some((v) => v.includes(alt)) || statuses.includes(alt),
          )
        );
      });
      if (!matches) return false;
    }
    switch (input.outcome ?? 'all') {
      case 'allPassed':
        if (run.modelsFailed > 0 || run.modelsPassed === 0) return false;
        break;
      case 'hasFailed':
        if (run.modelsFailed === 0) return false;
        break;
      case 'hasMismatch':
        if (run.modelsMismatch === 0) return false;
        break;
      default:
        break;
    }
    if (input.protocol && run.protocol !== input.protocol) return false;
    if (
      input.errorCategory &&
      !resultsForRun(run).some((r) => r.errorCategory === input.errorCategory)
    ) {
      return false;
    }
    if (since !== null && Date.parse(run.createdAt) < since) return false;
    if (input.pinnedOnly && !run.pinned) return false;
    return true;
  };

  /** Per-model results of a run: stored details, else legacy summary. */
  const resultsForRun = (run: ProbeRunSummary): ProbeModelResult[] => {
    const stored = testerHistoryDetails.get(run.id);
    if (stored) return stored.results;
    try {
      const doc = JSON.parse(run.summaryJson) as {
        results?: Array<Partial<ProbeModelResult> & { modelId: string }>;
      };
      return (doc.results ?? []).map((r) => ({
        ...seedResult(r.modelId),
        replyPreview: null,
        fullReply: null,
        returnedModel: null,
        outputTokens: null,
        inputTokens: null,
        cacheReadTokens: null,
        cacheCreationTokens: null,
        responseHeaders: {},
        ...r,
      }));
    } catch {
      return [];
    }
  };

  // --- IpcApi implementation ------------------------------------------------

  return {
    async settingsGet() {
      await lag();
      return { ...settings };
    },

    async settingsUpdate(patch: Partial<Settings>) {
      await lag();
      if (
        patch.language !== undefined &&
        patch.language !== 'zh-CN' &&
        patch.language !== 'en'
      ) {
        throw new Error(
          `invalid settings: unknown language ${String(patch.language)}`,
        );
      }
      if (patch.proxy !== undefined) {
        const trimmedUrl = patch.proxy.url.trim();
        if (patch.proxy.mode === 'custom') {
          if (!trimmedUrl) {
            throw new Error(
              'invalid settings: proxy URL cannot be empty when custom proxy mode is selected',
            );
          }
          if (!/^(?:https?|socks5h?):\/\/[^\s]+$/i.test(trimmedUrl)) {
            throw new Error(
              'invalid settings: unsupported proxy scheme, use http, https, socks5, or socks5h',
            );
          }
        }
        patch = {
          ...patch,
          proxy: {
            ...patch.proxy,
            url: trimmedUrl,
          },
        };
      }
      settings = { ...settings, ...patch };
      emit('settings:updated', { ...settings });
      return { ...settings };
    },

    async settingsTestProxy(input) {
      await lag();
      const { proxy } = input;
      const trimmedUrl = proxy.url.trim();
      if (proxy.mode === 'custom') {
        if (!trimmedUrl) {
          return {
            ok: false,
            latencyMs: null,
            httpStatus: null,
            targetHost: 'api.openai.com',
            message:
              'proxy URL cannot be empty when custom proxy mode is selected',
          };
        }
        if (!/^(?:https?|socks5h?):\/\/[^\s]+$/i.test(trimmedUrl)) {
          return {
            ok: false,
            latencyMs: null,
            httpStatus: null,
            targetHost: 'api.openai.com',
            message:
              'unsupported proxy scheme: use http, https, socks5, or socks5h',
          };
        }
      }
      const latencyMs = randomInt(rng, 85, 240);
      return {
        ok: true,
        latencyMs,
        httpStatus: 401,
        targetHost: 'api.openai.com',
        message: `HTTP 401 · ${latencyMs}ms`,
      };
    },

    async appOpenMainWindow(input) {
      if (input) {
        emit('ui:navigate', {
          screen: input.screen ?? undefined,
          action: input.action ?? null,
          text: input.text ?? null,
          historyRunId: input.historyRunId ?? null,
        });
      }
      return { ok: true };
    },

    async appHideTrayPopover() {
      return { ok: true };
    },

    async appToggleTrayPopover() {
      emit('tray:shown', {});
      return { ok: true };
    },

    async testerParseInput(input) {
      return parseEndpointInput(input.text);
    },

    async testerDetectEndpoint(input): Promise<DetectedEndpoint> {
      await lag();
      const base = input.baseUrl.trim().replace(/\/+$/, '');
      const lower = base.toLowerCase();
      const preferred: ProtocolKind =
        input.protocolHint ??
        (lower.includes('anthropic')
          ? 'anthropicMessages'
          : lower.includes('generativelanguage.googleapis.com')
            ? 'geminiNative'
            : 'openaiChat');

      const v1Base = input.rawUrlMode
        ? base
        : /\/v\d+(?:beta)?$/i.test(base)
          ? base
          : `${base}/v1`;
      const rootBase = base.replace(/\/v1$/i, '');

      const protocols: ProtocolDetection[] = [
        {
          protocol: 'openaiChat',
          status: preferred === 'geminiNative' ? 'unsupported' : 'verified',
          endpointUrl: `${v1Base}/chat/completions`,
          detail: preferred === 'geminiNative' ? 'HTTP 404' : 'GET /models 200',
        },
        {
          protocol: 'openaiResponses',
          status: preferred === 'geminiNative' ? 'unsupported' : 'verified',
          endpointUrl: `${v1Base}/responses`,
          detail:
            preferred === 'geminiNative'
              ? 'HTTP 404'
              : 'supported_endpoint_types',
        },
        {
          protocol: 'anthropicMessages',
          status:
            preferred === 'anthropicMessages'
              ? 'verified'
              : preferred === 'geminiNative'
                ? 'unsupported'
                : 'partial',
          endpointUrl: `${rootBase}/v1/messages`,
          detail:
            preferred === 'anthropicMessages'
              ? 'Anthropic API ready'
              : 'Relay may support Claude models',
        },
        {
          protocol: 'geminiNative',
          status: preferred === 'geminiNative' ? 'verified' : 'unsupported',
          endpointUrl: `${rootBase}/v1beta/models`,
          detail: preferred === 'geminiNative' ? 'Gemini v1beta ready' : null,
        },
      ];

      const models: DiscoveredModel[] = MOCK_LAB_MODELS.map((m) => ({
        ...m,
        supportedProtocols: [...m.supportedProtocols],
        capabilities: m.capabilities.map((c) => ({ ...c })),
      }));
      const seen = new Set(models.map((m) => m.id));
      for (const candidate of input.candidateModels) {
        if (!seen.has(candidate)) {
          seen.add(candidate);
          models.push({
            id: candidate,
            ownedBy: null,
            supportedProtocols: [preferred],
            capabilities: [],
            skipBatchByDefault: false,
          });
        }
      }

      const isLocal = isLocalEndpointUrl(base);
      const isOpenAi = lower.includes('openai.com');
      const isAnthropic = lower.includes('anthropic.com');
      const balance =
        isLocal || isOpenAi || isAnthropic
          ? null
          : {
              source: lower.includes('openrouter')
                ? 'openrouter'
                : lower.includes('deepseek')
                  ? 'deepseek'
                  : 'new-api',
              totalUsd: 50,
              usedUsd: 7.2,
              remainingUsd: 42.8,
              currency: 'USD',
              rawText: '$42.80 / $50.00',
            };

      return {
        normalizedBaseUrl: base,
        rawUrlMode: input.rawUrlMode,
        vendorHint:
          input.vendorHint ??
          (isOpenAi
            ? 'OpenAI'
            : lower.includes('openrouter')
              ? 'OpenRouter'
              : lower.includes('deepseek')
                ? 'DeepSeek'
                : lower.includes('anthropic')
                  ? 'Anthropic'
                  : lower.includes('googleapis')
                    ? 'Google Gemini'
                    : isLocal
                      ? 'Ollama'
                      : 'New API'),
        preferredProtocol: preferred,
        protocols,
        models,
        balance,
        warnings: [],
      };
    },

    async testerProbeModels(input) {
      const requestedRunId = input.runId?.trim() ?? '';
      const runId =
        requestedRunId.length > 0 &&
        requestedRunId.length <= 64 &&
        /^[A-Za-z0-9-]+$/.test(requestedRunId)
          ? requestedRunId
          : `mock-probe-${nextTesterRunSeq++}`;
      const runState = { cancelled: false };
      activeTesterRuns.set(runId, runState);

      const results: ProbeModelResult[] = [];
      const total = input.models.length;
      const isZh = input.language === 'zh-CN';
      const runStartedAt = Date.now();

      try {
        for (let i = 0; i < total; i += 1) {
          const modelId = input.models[i]!;
          const protocol =
            input.modelProtocols && Object.hasOwn(input.modelProtocols, modelId)
              ? input.modelProtocols[modelId]!
              : input.protocol;
          if (runState.cancelled) {
            const cancelledRes: ProbeModelResult = {
              modelId,
              protocol,
              status: 'failed',
              ttftMs: null,
              totalMs: 0,
              outputTokens: null,
              inputTokens: null,
              cacheReadTokens: null,
              cacheCreationTokens: null,
              tokensPerSec: null,
              replyPreview: null,
              fullReply: null,
              returnedModel: null,
              modelMismatch: false,
              repetitionWarning: false,
              httpStatus: null,
              errorCategory: 'cancelled',
              errorDetail: isZh ? '已手动中止测试' : 'Probe cancelled by user',
              suggestedProtocol: null,
              activeProbes: [],
              responseHeaders: {},
            };
            results.push(cancelledRes);
            emit('tester:probe-progress', {
              runId,
              modelId,
              phase: 'done',
              completed: results.length,
              total,
              result: cancelledRes,
            });
            continue;
          }

          emit('tester:probe-progress', {
            runId,
            modelId,
            phase: 'running',
            completed: results.length,
            total,
            result: null,
          });

          if (latency > 0) {
            await delay(latency * randomInt(rng, 140, 320));
          }

          const shouldFailResponsesMismatch =
            modelId === 'codex-auto-review' && protocol === 'openaiChat';

          let result: ProbeModelResult;
          if (isMockTtsModelId(modelId)) {
            const cleanBase = input.baseUrl.replace(/\/+$/, '');
            const endpointUrl = `${cleanBase.endsWith('/v1') ? cleanBase : `${cleanBase}/v1`}/audio/speech`;
            result = {
              modelId,
              protocol,
              status: 'passed',
              ttftMs: 280,
              totalMs: 410,
              inputTokens: null,
              outputTokens: null,
              tokensPerSec: null,
              replyPreview: '🔊 MP3 · 8.4 KB (voice: alloy)',
              fullReply:
                'Audio synthesis verified: format=MP3 (audio/mpeg), size=8,612 bytes, voice=alloy',
              returnedModel: null,
              modelMismatch: false,
              repetitionWarning: false,
              httpStatus: 200,
              errorCategory: null,
              errorDetail: null,
              suggestedProtocol: null,
              activeProbes: [],
              responseHeaders: { 'content-type': 'audio/mpeg' },
              requestUrl: `POST ${endpointUrl}`,
              requestHeaders: {
                'content-type': 'application/json',
                authorization: 'Bearer sk-mock...1234',
              },
              requestBody: JSON.stringify(
                {
                  model: modelId,
                  input: isZh ? '你好。' : 'Hi.',
                  voice: 'alloy',
                  response_format: 'mp3',
                },
                null,
                2,
              ),
              responseBody:
                '[binary audio/mpeg payload: 8,612 bytes, format: MP3]',
            };
          } else if (isMockImageModelId(modelId)) {
            const cleanBase = input.baseUrl.replace(/\/+$/, '');
            const endpointUrl = `${cleanBase.endsWith('/v1') ? cleanBase : `${cleanBase}/v1`}/images/generations`;
            result = {
              modelId,
              protocol,
              status: 'passed',
              ttftMs: 1120,
              totalMs: 1450,
              inputTokens: null,
              outputTokens: null,
              tokensPerSec: null,
              replyPreview: '🎨 PNG 1024×1024 · 384.2 KB',
              fullReply:
                'Image generation verified: format=PNG (1024×1024), size=393,420 bytes',
              returnedModel: null,
              modelMismatch: false,
              repetitionWarning: false,
              httpStatus: 200,
              errorCategory: null,
              errorDetail: null,
              suggestedProtocol: null,
              activeProbes: [],
              responseHeaders: { 'content-type': 'application/json' },
              requestUrl: `POST ${endpointUrl}`,
              requestHeaders: {
                'content-type': 'application/json',
                authorization: 'Bearer sk-mock...1234',
              },
              requestBody: JSON.stringify(
                {
                  model: modelId,
                  prompt:
                    'A minimal flat red circle icon on a clean white background',
                  n: 1,
                },
                null,
                2,
              ),
              responseBody: JSON.stringify(
                {
                  created: Math.floor(Date.now() / 1000),
                  data: [
                    {
                      b64_json: '<base64 image/png: 393,420 bytes>',
                    },
                  ],
                },
                null,
                2,
              ),
            };
          } else if (shouldFailResponsesMismatch) {
            result = {
              modelId,
              protocol,
              status: 'failed',
              ttftMs: null,
              totalMs: 268,
              outputTokens: null,
              inputTokens: null,
              cacheReadTokens: null,
              cacheCreationTokens: null,
              tokensPerSec: null,
              replyPreview: null,
              fullReply: null,
              returnedModel: null,
              modelMismatch: false,
              repetitionWarning: false,
              httpStatus: 404,
              errorCategory: 'wrongPathOrProtocol',
              errorDetail:
                'This model is only supported in v1/responses and not in v1/chat/completions.',
              suggestedProtocol: 'openaiResponses',
              activeProbes: [],
              responseHeaders: { 'content-type': 'application/json' },
              requestUrl: `POST ${input.baseUrl.replace(/\/+$/, '')}/v1/chat/completions`,
              requestHeaders: {
                'content-type': 'application/json',
                accept: 'text/event-stream, application/json',
                authorization: 'Bearer sk-mock...1234',
              },
              requestBody: JSON.stringify(
                {
                  model: modelId,
                  messages: [{ role: 'user', content: 'Identify yourself.' }],
                  stream: true,
                  max_tokens: 128,
                },
                null,
                2,
              ),
              responseBody: JSON.stringify(
                {
                  error: {
                    message:
                      'This model is only supported in v1/responses and not in v1/chat/completions.',
                    type: 'invalid_request_error',
                    code: 'unsupported_endpoint',
                  },
                },
                null,
                2,
              ),
            };
          } else {
            const isSpoofed = modelId === 'gpt-6-astra';
            const returnedModel = isSpoofed ? 'codex-gpt-5' : modelId;
            const ttftMs =
              modelId === 'gpt-6-astra'
                ? 412
                : modelId === 'gpt-5.6-sol'
                  ? 365
                  : modelId === 'claude-sonnet-4-5'
                    ? 520
                    : 485;
            const totalMs = ttftMs + 760;
            const tps = Number((36 + (i % 4) * 5.2).toFixed(1));
            const replyText =
              input.profile === 'ping'
                ? 'pong'
                : isSpoofed
                  ? isZh
                    ? '我是 Codex（基于 GPT-5），一个面向软件开发的 AI 助手。'
                    : 'I am Codex (powered by GPT-5), an AI coding assistant.'
                  : modelId.includes('claude')
                    ? isZh
                      ? '我是 Claude Sonnet 4.5，由 Anthropic 开发的 AI 助手。'
                      : 'I am Claude Sonnet 4.5, an AI assistant built by Anthropic.'
                    : modelId.includes('gemini')
                      ? isZh
                        ? '我是 Gemini 2.5 Pro，由 Google 训练的多模态大语言模型。'
                        : 'I am Gemini 2.5 Pro, a multimodal model trained by Google.'
                      : isZh
                        ? `我是 ${modelId}，已通过 ${protocol} 接口正常响应。`
                        : `I am ${modelId}, responding normally over ${protocol}.`;

            const activeProbes: ActiveProbeOutcome[] =
              input.profile === 'deep'
                ? input.activeCapabilities.map((cap: CapabilityKey) => ({
                    capability: cap,
                    passed: !(isSpoofed && cap === 'tools'),
                    latencyMs: 320 + cap.length * 25,
                    detail:
                      isSpoofed && cap === 'tools'
                        ? 'Model replied in plain text instead of tool_calls'
                        : 'Verified',
                  }))
                : [];

            const isOpenAiTarget =
              input.baseUrl.toLowerCase().includes('openai.com') ||
              (input.auth.kind === 'ephemeral' &&
                (input.auth.apiKey.startsWith('sk-proj-') ||
                  input.auth.apiKey.startsWith('sk-svcacct-')));

            const isAnthropicTarget =
              input.baseUrl.toLowerCase().includes('anthropic.com') ||
              (input.auth.kind === 'ephemeral' &&
                input.auth.apiKey.startsWith('sk-ant-'));

            const responseHeaders: Record<string, string> = {
              'content-type': 'text/event-stream',
              'x-request-id': `req_${runId}_${i}`,
              ...(isOpenAiTarget
                ? {
                    'openai-organization': 'org-mock-openai',
                    'openai-version': '2020-10-01',
                    'x-ratelimit-limit-requests': '10000',
                    'x-ratelimit-limit-tokens': '4000000',
                  }
                : {}),
              ...(isAnthropicTarget
                ? {
                    'anthropic-organization-id': 'org-mock-anthropic',
                    'anthropic-ratelimit-requests-limit': '13000',
                    'anthropic-ratelimit-input-tokens-limit': '10000000',
                    'anthropic-ratelimit-output-tokens-limit': '2000000',
                    'anthropic-ratelimit-tokens-limit': '12000000',
                  }
                : {}),
            };

            result = {
              modelId,
              protocol,
              status: 'passed',
              ttftMs,
              totalMs,
              inputTokens: 16,
              outputTokens: 34,
              tokensPerSec: tps,
              replyPreview: replyText,
              fullReply: replyText,
              returnedModel,
              modelMismatch: isSpoofed,
              repetitionWarning: false,
              httpStatus: 200,
              errorCategory: null,
              errorDetail: null,
              suggestedProtocol: null,
              activeProbes,
              responseHeaders,
              requestUrl:
                protocol === 'anthropicMessages'
                  ? `POST ${input.baseUrl.replace(/\/+$/, '')}/v1/messages`
                  : protocol === 'openaiResponses'
                    ? `POST ${input.baseUrl.replace(/\/+$/, '')}/v1/responses`
                    : `POST ${input.baseUrl.replace(/\/+$/, '')}/v1/chat/completions`,
              requestHeaders:
                protocol === 'anthropicMessages'
                  ? {
                      'content-type': 'application/json',
                      accept: 'text/event-stream, application/json',
                      'anthropic-version': '2023-06-01',
                      'x-api-key': 'sk-ant-...1234',
                    }
                  : {
                      'content-type': 'application/json',
                      accept: 'text/event-stream, application/json',
                      authorization: 'Bearer sk-mock...1234',
                    },
              requestBody: JSON.stringify(
                protocol === 'anthropicMessages'
                  ? {
                      model: modelId,
                      max_tokens: 128,
                      stream: true,
                      messages: [
                        {
                          role: 'user',
                          content: input.customPrompt || 'Identify yourself.',
                        },
                      ],
                    }
                  : {
                      model: modelId,
                      messages: [
                        {
                          role: 'user',
                          content: input.customPrompt || 'Identify yourself.',
                        },
                      ],
                      stream: true,
                      max_tokens: 128,
                    },
                null,
                2,
              ),
              responseBody:
                protocol === 'anthropicMessages'
                  ? JSON.stringify(
                      {
                        id: `msg_${runId}_${i}`,
                        type: 'message',
                        role: 'assistant',
                        model: returnedModel,
                        content: [{ type: 'text', text: replyText }],
                        stop_reason: 'end_turn',
                        usage: { input_tokens: 16, output_tokens: 34 },
                      },
                      null,
                      2,
                    )
                  : JSON.stringify(
                      {
                        id: `chatcmpl_${runId}_${i}`,
                        object: 'chat.completion',
                        model: returnedModel,
                        choices: [
                          {
                            index: 0,
                            message: { role: 'assistant', content: replyText },
                            finish_reason: 'stop',
                          },
                        ],
                        usage: {
                          prompt_tokens: 16,
                          completion_tokens: 34,
                          total_tokens: 50,
                        },
                      },
                      null,
                      2,
                    ),
            };
          }

          results.push(result);
          emit('tester:probe-progress', {
            runId,
            modelId,
            phase: 'done',
            completed: results.length,
            total,
            result,
          });
        }
      } finally {
        activeTesterRuns.delete(runId);
      }

      let historyId: string | null = null;
      if (input.saveHistory && results.length > 0) {
        historyId = `run-${Date.now()}-${nextTesterRunSeq}`;
        const authPresetId =
          input.auth.kind === 'preset' ? input.auth.presetId : null;
        const authHistoryRunId =
          input.auth.kind === 'historyRun' ? input.auth.runId : null;
        const resolvedSecret =
          input.auth.kind === 'ephemeral'
            ? input.auth.apiKey.trim() || null
            : authPresetId !== null
              ? (testerPresetSecrets.get(authPresetId) ?? null)
              : authHistoryRunId !== null
                ? (testerHistorySecrets.get(authHistoryRunId) ?? null)
                : null;
        if (resolvedSecret) {
          testerHistorySecrets.set(historyId, resolvedSecret);
        }
        const keyMasked =
          resolvedSecret !== null
            ? maskApiKey(resolvedSecret)
            : authPresetId !== null
              ? (testerPresets.find((p) => p.id === authPresetId)?.keyMasked ??
                null)
              : authHistoryRunId !== null
                ? (testerHistory.find((h) => h.id === authHistoryRunId)
                    ?.keyMasked ?? null)
                : null;
        const summary: ProbeRunSummary = {
          id: historyId,
          presetId: input.presetId,
          host: extractHost(input.baseUrl) ?? input.baseUrl,
          baseUrl: input.baseUrl,
          protocol: input.protocol,
          vendorHint: input.vendorHint,
          keyMasked,
          hasKey: resolvedSecret !== null,
          modelsTotal: results.length,
          modelsPassed: results.filter((r) => r.status === 'passed').length,
          modelsFailed: results.filter((r) => r.status === 'failed').length,
          summaryJson: buildCompactSummaryJson(results),
          createdAt: new Date().toISOString(),
          profile: input.profile,
          customPrompt:
            input.profile !== 'ping' ? (input.customPrompt ?? null) : null,
          language: input.language,
          concurrency: Math.min(8, Math.max(1, input.concurrency)),
          activeCapabilities: [...input.activeCapabilities],
          rawUrlMode: input.rawUrlMode,
          startedAt: new Date(runStartedAt).toISOString(),
          durationMs: Date.now() - runStartedAt,
          cancelled: results.some((r) => r.errorCategory === 'cancelled'),
          modelsMismatch: results.filter((r) => r.modelMismatch).length,
          clientIdentity: input.clientIdentity ?? null,
          pinned: false,
          hasDetails: true,
        };
        testerHistoryDetails.set(historyId, {
          results: results.map((r) => ({ ...r })),
          balance: input.balance ?? null,
        });
        testerHistory = [summary, ...testerHistory];
      }

      return { runId, results, historyId };
    },

    async testerCancelProbe(input) {
      const state = activeTesterRuns.get(input.runId);
      if (!state) return { cancelled: false };
      state.cancelled = true;
      return { cancelled: true };
    },

    async testerRecordProbeRun(input) {
      const historyId = `run-${Date.now()}-${nextTesterRunSeq++}`;
      const authPresetId =
        input.auth.kind === 'preset' ? input.auth.presetId : null;
      const authHistoryRunId =
        input.auth.kind === 'historyRun' ? input.auth.runId : null;
      const resolvedSecret =
        input.auth.kind === 'ephemeral'
          ? input.auth.apiKey.trim() || null
          : authPresetId !== null
            ? (testerPresetSecrets.get(authPresetId) ?? null)
            : authHistoryRunId !== null
              ? (testerHistorySecrets.get(authHistoryRunId) ?? null)
              : null;
      if (resolvedSecret) {
        testerHistorySecrets.set(historyId, resolvedSecret);
      }
      const keyMasked =
        resolvedSecret !== null
          ? maskApiKey(resolvedSecret)
          : authPresetId !== null
            ? (testerPresets.find((p) => p.id === authPresetId)?.keyMasked ??
              null)
            : authHistoryRunId !== null
              ? (testerHistory.find((h) => h.id === authHistoryRunId)
                  ?.keyMasked ?? null)
              : null;
      const nowIso = new Date().toISOString();
      const summary: ProbeRunSummary = {
        id: historyId,
        presetId: input.presetId,
        host: extractHost(input.baseUrl) ?? input.baseUrl,
        baseUrl: input.baseUrl,
        protocol: input.protocol,
        vendorHint: input.vendorHint,
        keyMasked,
        hasKey: resolvedSecret !== null,
        modelsTotal: input.results.length,
        modelsPassed: input.results.filter((r) => r.status === 'passed').length,
        modelsFailed: input.results.filter((r) => r.status === 'failed').length,
        summaryJson: buildCompactSummaryJson(input.results),
        createdAt: nowIso,
        profile: input.profile,
        customPrompt: null,
        language: input.language,
        concurrency: 1,
        activeCapabilities: [],
        rawUrlMode: input.rawUrlMode,
        startedAt: nowIso,
        durationMs: input.durationMs ?? null,
        cancelled: input.results.some((r) => r.errorCategory === 'cancelled'),
        modelsMismatch: input.results.filter((r) => r.modelMismatch).length,
        clientIdentity: input.clientIdentity ?? null,
        pinned: false,
        hasDetails: true,
      };
      testerHistoryDetails.set(historyId, {
        results: input.results.map((r) => ({ ...r })),
        balance: input.balance ?? null,
      });
      testerHistory = [summary, ...testerHistory];
      return { historyId };
    },

    async testerChatStream(input, onEvent) {
      const runId = `mock-chat-${nextTesterRunSeq++}`;
      const runState = { cancelled: false };
      activeTesterRuns.set(runId, runState);

      const lastUser =
        [...input.messages].reverse().find((m) => m.role === 'user')?.content ??
        '';
      const chunks = [
        `[${input.model}] `,
        'Connected via ',
        `${input.protocol}. `,
        lastUser
          ? `Echoing prompt: "${lastUser.slice(0, 60)}"`
          : 'Ready for testing.',
      ];

      void (async () => {
        const start = Date.now();
        try {
          const effort =
            input.reasoningEffort ?? (input.enableReasoning ? 'medium' : null);
          if (effort && effort !== 'off' && effort !== 'none') {
            if (latency > 0) await delay(latency * 60);
            if (runState.cancelled) return;
            onEvent({
              kind: 'delta',
              text: '',
              reasoning: `Analyzing request for ${input.model} over ${input.protocol} (effort: ${effort})…`,
              ttftMs: Math.max(120, Date.now() - start),
            });
          }
          for (let i = 0; i < chunks.length; i += 1) {
            if (latency > 0) await delay(latency * 60);
            if (runState.cancelled) return;
            onEvent({
              kind: 'delta',
              text: chunks[i]!,
              reasoning: null,
              ttftMs: i === 0 ? Math.max(180, Date.now() - start) : null,
            });
          }
          if (runState.cancelled) return;
          onEvent({
            kind: 'done',
            totalMs: Math.max(420, Date.now() - start),
            inputTokens: 24,
            outputTokens: 36,
            cacheReadTokens: 16,
            cacheCreationTokens: null,
            tokensPerSec: 46.5,
            returnedModel:
              input.model === 'gpt-6-astra' ? 'codex-gpt-5' : input.model,
          });
        } finally {
          activeTesterRuns.delete(runId);
        }
      })();

      return { runId };
    },

    async testerGenerateImage(
      input: TesterGenerateImageArgs,
    ): Promise<TesterGenerateImageResult> {
      const requestedRunId = input.runId?.trim() ?? '';
      const runId =
        requestedRunId.length > 0
          ? requestedRunId
          : `mock-img-${nextTesterRunSeq++}`;
      const runState = { cancelled: false };
      activeTesterRuns.set(runId, runState);
      try {
        if (latency > 0) await delay(latency * 180);
        if (runState.cancelled) {
          throw new Error('Cancelled');
        }
        const cleanBase = input.baseUrl.replace(/\/+$/, '');
        const endpointUrl = `${cleanBase.endsWith('/v1') ? cleanBase : `${cleanBase}/v1`}/images/generations`;
        const [w, h] = (input.size ?? '1024x1024')
          .split('x')
          .map((n) => Number(n) || 1024);
        return {
          dataUri: `data:image/png;base64,${MOCK_RED_16X16_PNG_B64}`,
          mimeType: 'image/png',
          format: 'PNG',
          width: w ?? 1024,
          height: h ?? 1024,
          byteLength: 79,
          revisedPrompt: input.prompt.trim(),
          returnedModel: input.model,
          totalMs: 640,
          httpStatus: 200,
          endpointUrl,
        };
      } finally {
        activeTesterRuns.delete(runId);
      }
    },

    async testerGenerateSpeech(
      input: TesterGenerateSpeechArgs,
    ): Promise<TesterGenerateSpeechResult> {
      const requestedRunId = input.runId?.trim() ?? '';
      const runId =
        requestedRunId.length > 0
          ? requestedRunId
          : `mock-tts-${nextTesterRunSeq++}`;
      const runState = { cancelled: false };
      activeTesterRuns.set(runId, runState);
      try {
        if (latency > 0) await delay(latency * 120);
        if (runState.cancelled) {
          throw new Error('Cancelled');
        }
        const cleanBase = input.baseUrl.replace(/\/+$/, '');
        const endpointUrl = `${cleanBase.endsWith('/v1') ? cleanBase : `${cleanBase}/v1`}/audio/speech`;
        const fmt = (input.responseFormat ?? 'wav').toUpperCase();
        return {
          dataUri: `data:audio/wav;base64,${MOCK_SILENT_WAV_B64}`,
          mimeType: 'audio/wav',
          format: fmt,
          byteLength: 46,
          voiceUsed: input.voice?.trim() || 'alloy',
          ttftMs: 185,
          totalMs: 310,
          httpStatus: 200,
          endpointUrl,
        };
      } finally {
        activeTesterRuns.delete(runId);
      }
    },

    async testerPeekClipboard(): Promise<TesterClipboardPeek> {
      if (!testerClipboard) {
        return {
          detected: false,
          host: null,
          keyCount: 0,
          vendorHint: null,
          protocolHint: null,
        };
      }
      const parsed = parseEndpointInput(testerClipboard);
      const detected =
        parsed.baseUrl !== null &&
        (parsed.apiKeys.length > 0 || isLocalEndpointUrl(parsed.baseUrl));
      return {
        detected,
        host: detected ? extractHost(parsed.baseUrl) : null,
        keyCount: parsed.apiKeys.length,
        vendorHint: detected ? parsed.vendorHint : null,
        protocolHint: detected ? parsed.protocolHint : null,
      };
    },

    async testerConsumeClipboard(): Promise<ParsedEndpointInput | null> {
      if (!testerClipboard) return null;
      const parsed = parseEndpointInput(testerClipboard);
      testerClipboard = null;
      if (!parsed.baseUrl) return null;
      return parsed;
    },

    async testerCopyReport(input): Promise<{ ok: true }> {
      let textToCopy = input.reportMasked;
      if (
        input.includeFullKey &&
        input.reportTemplateWithKeyPlaceholder !== null &&
        input.auth.kind !== 'none'
      ) {
        const secret =
          input.auth.kind === 'ephemeral'
            ? input.auth.apiKey
            : input.auth.kind === 'preset'
              ? (testerPresetSecrets.get(input.auth.presetId) ?? null)
              : (testerHistorySecrets.get(input.auth.runId) ?? null);
        if (secret) {
          textToCopy = input.reportTemplateWithKeyPlaceholder.replaceAll(
            API_KEY_PLACEHOLDER,
            secret,
          );
        }
      }
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(textToCopy).catch(() => {});
      }
      return { ok: true };
    },

    async testerPresetsList(): Promise<EndpointPresetSummary[]> {
      return testerPresets.map((p) => ({ ...p }));
    },

    async testerPresetsSave(input): Promise<EndpointPresetSummary> {
      const nowIso = new Date().toISOString();
      const existing =
        input.id !== null
          ? testerPresets.find((p) => p.id === input.id)
          : undefined;
      const id = existing?.id ?? `preset-${Date.now()}-${nextTesterRunSeq++}`;

      let keyMasked: string | null = existing?.keyMasked ?? null;
      let hasKey = existing?.hasKey ?? false;

      if (input.auth.kind === 'ephemeral') {
        const trimmed = input.auth.apiKey.trim();
        if (trimmed) {
          testerPresetSecrets.set(id, trimmed);
          keyMasked = maskApiKey(trimmed);
          hasKey = true;
        } else {
          testerPresetSecrets.delete(id);
          keyMasked = null;
          hasKey = false;
        }
      } else if (input.auth.kind === 'none') {
        testerPresetSecrets.delete(id);
        keyMasked = null;
        hasKey = false;
      } else if (input.auth.kind === 'preset') {
        const srcPresetId = input.auth.presetId;
        const srcPreset =
          srcPresetId === existing?.id
            ? existing
            : testerPresets.find((p) => p.id === srcPresetId);
        const srcSecret = testerPresetSecrets.get(srcPresetId);
        if (srcSecret) {
          testerPresetSecrets.set(id, srcSecret);
          keyMasked = srcPreset?.keyMasked ?? maskApiKey(srcSecret);
          hasKey = true;
        } else if (existing && srcPresetId === existing.id) {
          // Keep existing stored secret untouched per CONTRACT.md §3.4.2 rule 3
          keyMasked = existing.keyMasked;
          hasKey = existing.hasKey;
        } else {
          testerPresetSecrets.delete(id);
          keyMasked = null;
          hasKey = false;
        }
      } else if (input.auth.kind === 'historyRun') {
        const srcRunId = input.auth.runId;
        const run = testerHistory.find((h) => h.id === srcRunId);
        if (!run) {
          throw new Error('History run no longer exists.');
        }
        const runHost = extractHost(run.baseUrl);
        const targetHost = extractHost(input.baseUrl);
        if (runHost && targetHost && runHost !== targetHost) {
          throw new Error(
            'History run credential host does not match the target preset base URL.',
          );
        }
        const secret = testerHistorySecrets.get(run.id);
        if (secret) {
          testerPresetSecrets.set(id, secret);
          keyMasked = run.keyMasked ?? maskApiKey(secret);
          hasKey = true;
        } else {
          testerPresetSecrets.delete(id);
          keyMasked = null;
          hasKey = false;
        }
      }

      const saved: EndpointPresetSummary = {
        id,
        label:
          input.label.trim() || extractHost(input.baseUrl) || input.baseUrl,
        baseUrl: input.baseUrl,
        rawUrlMode: input.rawUrlMode,
        protocolHint: input.protocolHint,
        vendorHint: input.vendorHint,
        keyMasked,
        hasKey,
        createdAt: existing?.createdAt ?? nowIso,
        updatedAt: nowIso,
      };

      if (existing) {
        testerPresets = testerPresets.map((p) => (p.id === id ? saved : p));
      } else {
        testerPresets = [saved, ...testerPresets];
      }
      return { ...saved };
    },

    async testerPresetsDelete(input): Promise<{ ok: true }> {
      testerPresets = testerPresets.filter((p) => p.id !== input.id);
      testerPresetSecrets.delete(input.id);
      return { ok: true };
    },

    async testerHistoryList(input): Promise<ProbeRunSummary[]> {
      const limit = input.limit ?? 30;
      return testerHistory.slice(0, limit).map((h) => ({ ...h }));
    },

    async testerHistoryDelete(input): Promise<{ ok: true }> {
      testerHistory = testerHistory.filter((h) => h.id !== input.id);
      testerHistoryDetails.delete(input.id);
      testerHistorySecrets.delete(input.id);
      return { ok: true };
    },

    async testerHistoryQuery(input): Promise<ProbeHistoryPage> {
      await lag();

      const modelCounts = new Map<string, number>();
      for (const r of testerHistory) {
        for (const id of runModelIds(r)) {
          const trimmed = id.trim();
          if (trimmed) {
            modelCounts.set(trimmed, (modelCounts.get(trimmed) ?? 0) + 1);
          }
        }
      }
      const availableModels = [...modelCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([id]) => id);

      const categoryRuns = new Map<ProbeErrorCategory, number>();
      for (const r of testerHistory) {
        const seen = new Set<ProbeErrorCategory>();
        for (const res of resultsForRun(r)) {
          if (res.errorCategory) seen.add(res.errorCategory);
        }
        for (const c of seen)
          categoryRuns.set(c, (categoryRuns.get(c) ?? 0) + 1);
      }
      const availableErrorCategories = [...categoryRuns.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([category, runs]) => ({ category, runs }));

      const matches = testerHistory.filter((run) => runMatches(run, input));
      const offset = input.offset ?? 0;
      const limit = Math.min(500, Math.max(1, input.limit ?? 50));
      return {
        items: matches.slice(offset, offset + limit).map((h) => ({ ...h })),
        total: matches.length,
        stats: {
          runs: matches.length,
          modelsTotal: matches.reduce((n, r) => n + r.modelsTotal, 0),
          modelsPassed: matches.reduce((n, r) => n + r.modelsPassed, 0),
          modelsFailed: matches.reduce((n, r) => n + r.modelsFailed, 0),
          modelsMismatch: matches.reduce((n, r) => n + r.modelsMismatch, 0),
        },
        availableModels,
        availableErrorCategories,
      };
    },

    async testerHistoryModelRecords(input): Promise<ModelRecordPage> {
      await lag();
      const runFilters = { ...input, protocol: null };
      const matching = testerHistory.filter((run) =>
        runMatches(run, runFilters),
      );
      const exactModel = input.model?.trim() ?? '';
      const records: ModelProbeRecord[] = [];
      for (const run of matching) {
        for (const [position, result] of resultsForRun(run).entries()) {
          if (input.protocol && result.protocol !== input.protocol) continue;
          if (exactModel && result.modelId !== exactModel) continue;
          if (
            input.errorCategory &&
            result.errorCategory !== input.errorCategory
          ) {
            continue;
          }
          records.push({
            runId: run.id,
            position,
            host: run.host,
            baseUrl: run.baseUrl,
            vendorHint: run.vendorHint,
            protocol: result.protocol,
            createdAt: run.createdAt,
            result: {
              ...result,
              fullReply: null,
              responseHeaders: {},
              requestUrl: null,
              requestHeaders: {},
              requestBody: null,
              responseBody: null,
            },
          });
        }
      }
      records.sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) ||
          b.runId.localeCompare(a.runId),
      );
      const offset = input.offset ?? 0;
      const limit = Math.min(500, Math.max(1, input.limit ?? 50));
      return {
        records: records.slice(offset, offset + limit),
        total: records.length,
      };
    },

    async testerHistoryGet(input): Promise<ProbeRunDetail | null> {
      await lag();
      const run = testerHistory.find((h) => h.id === input.id);
      if (!run) return null;
      const stored = testerHistoryDetails.get(run.id);
      return {
        run: { ...run },
        results: resultsForRun(run).map((r) => ({ ...r })),
        balance: stored?.balance ?? null,
      };
    },

    async testerHistorySetPinned(input): Promise<{ ok: boolean }> {
      let found = false;
      testerHistory = testerHistory.map((h) => {
        if (h.id !== input.id) return h;
        found = true;
        return { ...h, pinned: input.pinned };
      });
      return { ok: found };
    },

    async testerHistoryClear(input): Promise<{ deleted: number }> {
      const before = testerHistory.length;
      testerHistory = testerHistory.filter(
        (h) => !input.includePinned && h.pinned,
      );
      for (const id of [...testerHistoryDetails.keys()]) {
        if (!testerHistory.some((h) => h.id === id)) {
          testerHistoryDetails.delete(id);
          testerHistorySecrets.delete(id);
        }
      }
      for (const id of [...testerHistorySecrets.keys()]) {
        if (!testerHistory.some((h) => h.id === id)) {
          testerHistorySecrets.delete(id);
        }
      }
      return { deleted: before - testerHistory.length };
    },

    async testerModelsCatalogRecommend(
      input,
    ): Promise<ModelsCatalogRecommendations> {
      const MOCK_CATALOG: CatalogModel[] = [
        {
          id: 'gpt-6.2-astra',
          name: 'GPT-6.2 Astra',
          providerId: 'openai',
          providerName: 'OpenAI',
          family: 'gpt-astra',
          releaseDate: '2026-11-17',
          knowledge: '2026-05-18',
          reasoning: true,
          toolCall: true,
          structuredOutput: true,
          attachment: true,
          vision: true,
          pdf: true,
          textOutput: true,
          nonTextOutput: false,
          contextLimit: 1_050_000,
          outputLimit: 128_000,
          inputCostPerM: 8,
          outputCostPerM: 40,
          cacheReadCostPerM: 0.4,
        },
        {
          id: 'gpt-6.2-sol',
          name: 'GPT-6.2 Sol',
          providerId: 'openai',
          providerName: 'OpenAI',
          family: 'gpt-sol',
          releaseDate: '2026-11-17',
          knowledge: '2026-05-18',
          reasoning: true,
          toolCall: true,
          structuredOutput: true,
          attachment: true,
          vision: true,
          pdf: true,
          textOutput: true,
          nonTextOutput: false,
          contextLimit: 1_050_000,
          outputLimit: 128_000,
          inputCostPerM: 2,
          outputCostPerM: 10,
          cacheReadCostPerM: 0.2,
        },
        {
          id: 'gpt-6.1-terra',
          name: 'GPT-6.1 Terra',
          providerId: 'openai',
          providerName: 'OpenAI',
          family: 'gpt-terra',
          releaseDate: '2026-10-26',
          reasoning: true,
          toolCall: true,
          structuredOutput: true,
          attachment: true,
          vision: true,
          pdf: true,
          textOutput: true,
          nonTextOutput: false,
          contextLimit: 1_050_000,
          outputLimit: 128_000,
          inputCostPerM: 1,
          outputCostPerM: 5,
        },
        {
          id: 'gpt-6-luna',
          name: 'GPT-6 Luna',
          providerId: 'openai',
          providerName: 'OpenAI',
          family: 'gpt-luna',
          releaseDate: '2026-09-22',
          reasoning: true,
          toolCall: true,
          structuredOutput: true,
          attachment: true,
          vision: true,
          pdf: true,
          textOutput: true,
          nonTextOutput: false,
          contextLimit: 1_050_000,
          outputLimit: 128_000,
          inputCostPerM: 0.1,
          outputCostPerM: 0.5,
        },
        {
          id: 'claude-fable-5-2',
          name: 'Claude Fable 5.2',
          providerId: 'anthropic',
          providerName: 'Anthropic',
          family: 'claude-fable',
          releaseDate: '2026-11-09',
          reasoning: true,
          toolCall: true,
          structuredOutput: true,
          attachment: true,
          vision: true,
          pdf: true,
          textOutput: true,
          nonTextOutput: false,
          contextLimit: 1_000_000,
          outputLimit: 128_000,
          inputCostPerM: 8,
          outputCostPerM: 40,
        },
        {
          id: 'claude-haiku-5-5',
          name: 'Claude Haiku 5.5',
          providerId: 'anthropic',
          providerName: 'Anthropic',
          family: 'claude-haiku',
          releaseDate: '2026-10-07',
          reasoning: true,
          toolCall: true,
          structuredOutput: true,
          attachment: true,
          vision: true,
          pdf: true,
          textOutput: true,
          nonTextOutput: false,
          contextLimit: 1_000_000,
          outputLimit: 64_000,
          inputCostPerM: 0.1,
          outputCostPerM: 0.5,
        },
        {
          id: 'claude-sonnet-5-5',
          name: 'Claude Sonnet 5.5',
          providerId: 'anthropic',
          providerName: 'Anthropic',
          family: 'claude-sonnet',
          releaseDate: '2026-09-28',
          reasoning: true,
          toolCall: true,
          structuredOutput: true,
          attachment: true,
          vision: true,
          pdf: true,
          textOutput: true,
          nonTextOutput: false,
          contextLimit: 1_000_000,
          outputLimit: 128_000,
          inputCostPerM: 2,
          outputCostPerM: 10,
        },
        {
          id: 'claude-opus-5-5',
          name: 'Claude Opus 5.5',
          providerId: 'anthropic',
          providerName: 'Anthropic',
          family: 'claude-opus',
          releaseDate: '2026-09-22',
          reasoning: true,
          toolCall: true,
          structuredOutput: true,
          attachment: true,
          vision: true,
          pdf: true,
          textOutput: true,
          nonTextOutput: false,
          contextLimit: 1_000_000,
          outputLimit: 128_000,
          inputCostPerM: 4,
          outputCostPerM: 20,
        },
        {
          id: 'gemini-4-neon',
          name: 'Gemini 4 Neon',
          providerId: 'google',
          providerName: 'Google',
          family: 'gemini',
          releaseDate: '2026-11-18',
          reasoning: true,
          toolCall: true,
          structuredOutput: true,
          attachment: true,
          vision: true,
          pdf: true,
          textOutput: true,
          nonTextOutput: false,
          contextLimit: 1_048_576,
          outputLimit: 65_536,
          inputCostPerM: 3,
          outputCostPerM: 15,
        },
        {
          id: 'gemini-4-hydrogen',
          name: 'Gemini 4 Hydrogen',
          providerId: 'google',
          providerName: 'Google',
          family: 'gemini',
          releaseDate: '2026-11-12',
          reasoning: true,
          toolCall: true,
          structuredOutput: true,
          attachment: true,
          vision: true,
          pdf: true,
          textOutput: true,
          nonTextOutput: false,
          contextLimit: 1_048_576,
          outputLimit: 65_536,
          inputCostPerM: 1.5,
          outputCostPerM: 7.5,
        },
        {
          id: 'gemini-3.8-flash',
          name: 'Gemini 3.8 Flash',
          providerId: 'google',
          providerName: 'Google',
          family: 'gemini-flash',
          releaseDate: '2026-09-02',
          reasoning: true,
          toolCall: true,
          structuredOutput: true,
          attachment: true,
          vision: true,
          pdf: true,
          textOutput: true,
          nonTextOutput: false,
          contextLimit: 1_048_576,
          outputLimit: 65_536,
          inputCostPerM: 0.75,
          outputCostPerM: 3.75,
        },
        {
          id: 'deepseek-flash',
          name: 'DeepSeek V4.1 Flash',
          providerId: 'deepseek',
          providerName: 'DeepSeek',
          family: 'deepseek-flash',
          releaseDate: '2026-10-17',
          reasoning: true,
          toolCall: true,
          structuredOutput: true,
          attachment: false,
          vision: true,
          pdf: false,
          textOutput: true,
          nonTextOutput: false,
          contextLimit: 1_048_576,
          outputLimit: 65_536,
          inputCostPerM: 0.15,
          outputCostPerM: 0.6,
        },
        {
          id: 'deepseek-v4-pro',
          name: 'DeepSeek V4 Pro',
          providerId: 'deepseek',
          providerName: 'DeepSeek',
          family: 'deepseek-pro',
          releaseDate: '2026-08-13',
          reasoning: true,
          toolCall: true,
          structuredOutput: true,
          attachment: false,
          vision: false,
          pdf: false,
          textOutput: true,
          nonTextOutput: false,
          contextLimit: 1_048_576,
          outputLimit: 65_536,
          inputCostPerM: 0.66,
          outputCostPerM: 1.98,
        },
      ];
      const url = (input.baseUrl ?? '').toLowerCase();
      const hint = (input.vendorHint ?? '').toLowerCase();
      const matched =
        url.includes('api.openai.com') || hint === 'openai'
          ? { id: 'openai', name: 'OpenAI' }
          : url.includes('api.anthropic.com') || hint === 'anthropic'
            ? { id: 'anthropic', name: 'Anthropic' }
            : url.includes('generativelanguage.googleapis.com') ||
                hint.includes('gemini')
              ? { id: 'google', name: 'Google' }
              : url.includes('deepseek.com') || hint === 'deepseek'
                ? { id: 'deepseek', name: 'DeepSeek' }
                : null;
      const limit = input.limit ?? 5;
      let models: CatalogModel[];
      if (matched) {
        models = MOCK_CATALOG.filter((m) => m.providerId === matched.id).slice(
          0,
          limit,
        );
      } else if (input.protocol === 'anthropicMessages') {
        models = MOCK_CATALOG.filter((m) => m.providerId === 'anthropic').slice(
          0,
          limit,
        );
      } else if (input.protocol === 'geminiNative') {
        models = MOCK_CATALOG.filter((m) => m.providerId === 'google').slice(
          0,
          limit,
        );
      } else if (input.protocol === 'openaiResponses') {
        models = MOCK_CATALOG.filter((m) => m.providerId === 'openai').slice(
          0,
          limit,
        );
      } else {
        models = [
          ...MOCK_CATALOG.filter((m) => m.providerId === 'openai').slice(0, 2),
          ...MOCK_CATALOG.filter((m) => m.providerId === 'anthropic').slice(
            0,
            1,
          ),
          ...MOCK_CATALOG.filter((m) => m.providerId === 'google').slice(0, 1),
          ...MOCK_CATALOG.filter((m) => m.providerId === 'deepseek').slice(
            0,
            1,
          ),
        ].slice(0, limit);
      }
      return {
        matchedProviderId: matched?.id ?? null,
        matchedProviderName: matched?.name ?? null,
        models,
        meta: {
          source: 'bundled',
          fetchedAt: new Date().toISOString(),
          etag: null,
          providerCount: 24,
          modelCount: MOCK_CATALOG.length,
          stale: false,
        },
      };
    },

    async testerModelsCatalogSearch(input): Promise<CatalogModel[]> {
      const rec = await this.testerModelsCatalogRecommend({
        baseUrl: input.baseUrl,
        vendorHint: input.vendorHint,
        protocol: input.protocol ?? 'openaiChat',
        limit: 12,
      });
      const q = input.query.trim().toLowerCase();
      const all = [
        ...rec.models,
        ...(
          await this.testerModelsCatalogRecommend({
            protocol: 'anthropicMessages',
            limit: 6,
          })
        ).models,
        ...(
          await this.testerModelsCatalogRecommend({
            protocol: 'geminiNative',
            limit: 6,
          })
        ).models,
        ...(
          await this.testerModelsCatalogRecommend({
            protocol: 'openaiResponses',
            limit: 6,
          })
        ).models,
        ...(
          await this.testerModelsCatalogRecommend({
            baseUrl: 'https://api.deepseek.com/v1',
            protocol: 'openaiChat',
            limit: 4,
          })
        ).models,
      ];
      const dedup = new Map<string, CatalogModel>();
      for (const m of all) {
        if (!dedup.has(m.id)) dedup.set(m.id, m);
      }
      const list = [...dedup.values()];
      const filtered = q
        ? list.filter(
            (m) =>
              m.id.toLowerCase().includes(q) ||
              m.name.toLowerCase().includes(q) ||
              m.providerName.toLowerCase().includes(q),
          )
        : list;
      return filtered.slice(0, input.limit ?? 10);
    },

    async testerModelsCatalogLookup(input): Promise<CatalogModel | null> {
      const needle = input.modelId
        .trim()
        .toLowerCase()
        .replace(/^[^/]+\//, '');
      const results = await this.testerModelsCatalogSearch({
        query: needle,
        baseUrl: input.baseUrl,
        vendorHint: input.vendorHint,
        limit: 5,
      });
      return results.find((m) => m.id.toLowerCase() === needle) ?? null;
    },

    async testerModelsCatalogRefresh(): Promise<ModelsCatalogMeta> {
      await lag();
      return {
        source: 'remote',
        fetchedAt: new Date().toISOString(),
        etag: '"mock-etag"',
        providerCount: 24,
        modelCount: 579,
        stale: false,
      };
    },

    async listen<E extends IpcEventName>(
      event: E,
      handler: (payload: IpcEventMap[E]) => void,
    ): Promise<UnlistenFn> {
      const set = listeners.get(event) ?? new Set<Handler>();
      set.add(handler as Handler);
      listeners.set(event, set);
      return () => {
        set.delete(handler as Handler);
      };
    },
  };
}

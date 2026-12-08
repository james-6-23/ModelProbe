/**
 * Provider usage tier inference from rate-limit response headers and error codes
 * for both **OpenAI** and **Anthropic**.
 *
 * Kept in lockstep with `crates/modelprobe-core/src/tester/provider_tier.rs`.
 */

import type {
  DiscoveredModel,
  Language,
  ProbeModelResult,
  ProtocolKind,
} from '@/lib/ipc/types';
import { extractHost } from './parser';

// OpenAI flagship thresholds
export const GROW_TPM_THRESHOLD = 40_000_000;
export const GROW_RPM_THRESHOLD = 15_000;
export const LAUNCH_TPM_THRESHOLD = 4_000_000;
export const LAUNCH_RPM_THRESHOLD = 10_000;
export const BUILD_TPM_THRESHOLD = 1_000_000;
export const BUILD_RPM_THRESHOLD = 5_000;

// Anthropic standard thresholds
export const ANTHROPIC_SCALE_RPM_THRESHOLD = 10_000;
export const ANTHROPIC_SCALE_ITPM_THRESHOLD = 10_000_000;
export const ANTHROPIC_SCALE_OTPM_THRESHOLD = 2_000_000;
export const ANTHROPIC_BUILD_RPM_THRESHOLD = 5_000;
export const ANTHROPIC_BUILD_ITPM_THRESHOLD = 5_000_000;
export const ANTHROPIC_BUILD_OTPM_THRESHOLD = 1_000_000;
export const ANTHROPIC_START_RPM_THRESHOLD = 1_000;
export const ANTHROPIC_START_ITPM_THRESHOLD = 2_000_000;
export const ANTHROPIC_START_OTPM_THRESHOLD = 400_000;

export const DEFAULT_OPENAI_TIER_PROBE_MODEL = 'gpt-6-astra';
export const DEFAULT_ANTHROPIC_TIER_PROBE_MODEL = 'claude-sonnet-4-6';

export type TierProvider = 'openai' | 'anthropic';

export type ProviderTierKind =
  // OpenAI rate-limit tiers
  | 'grow'
  | 'launch'
  | 'build'
  | 'freeOrCustom'
  // Anthropic rate-limit tiers
  | 'anthropicCustom'
  | 'anthropicScale'
  | 'anthropicBuild'
  | 'anthropicStart'
  | 'anthropicEvaluation'
  // Error-based diagnostics
  | 'restrictedOrFree'
  | 'forbidden'
  | 'badRequestOrBalance'
  | 'quotaExhausted'
  | 'spendLimitExceeded'
  | 'authInvalid';

export type ProviderTierWarning =
  'quotaExhausted' | 'spendLimitExceeded' | 'spendCapReached' | 'rateLimited';

export interface ProviderTierInfo {
  provider: TierProvider;
  tier: ProviderTierKind;
  rpm: number | null;
  tpm: number | null;
  itpm: number | null;
  otpm: number | null;
  retryAfter: string | null;
  modelId: string;
  httpStatus: number | null;
  errorCode: string | null;
  warning: ProviderTierWarning | null;
  fromFlagshipModel: boolean;
}

export interface ProviderTierContext {
  baseUrl?: string | null;
  vendorHint?: string | null;
  apiKey?: string | null;
  keyMasked?: string | null;
}

const NON_FLAGSHIP_OPENAI_MARKERS = [
  'mini',
  'nano',
  'audio',
  'realtime',
  'transcribe',
  'tts',
  'whisper',
  'image',
  'dall-e',
  'embedding',
  'moderation',
  'search',
  'instruct',
] as const;

const PREFERRED_OPENAI_PROBE_MODELS = [
  'gpt-6-astra',
  'gpt-6.2-astra',
  'gpt-6.2-sol',
  'gpt-6.1-terra',
  'gpt-6-luna',
  'gpt-5.6-sol',
  'gpt-5.4',
  'gpt-5.2',
  'gpt-5.1',
  'gpt-5',
  'gpt-4.1',
  'gpt-4o',
] as const;

const PREFERRED_ANTHROPIC_PROBE_MODELS = [
  'claude-sonnet-4-6',
  'claude-sonnet-5-5',
  'claude-sonnet-4-5',
  'claude-sonnet-4-0',
  'claude-opus-5-5',
  'claude-opus-4-6',
  'claude-opus-4-5',
  'claude-haiku-5-5',
  'claude-haiku-4-5',
] as const;

export function isOpenAiKeyPrefix(key: string | null | undefined): boolean {
  if (!key) return false;
  const trimmed = key.trim();
  return (
    trimmed.startsWith('sk-proj-') ||
    trimmed.startsWith('sk-svcacct-') ||
    trimmed.startsWith('sk-proj') ||
    trimmed.startsWith('sk-svca')
  );
}

export function isAnthropicKeyPrefix(key: string | null | undefined): boolean {
  if (!key) return false;
  return key.trim().startsWith('sk-ant-');
}

export function isOpenAiEndpoint(
  context: ProviderTierContext,
  responseHeaders?: Record<string, string> | null,
): boolean {
  if (
    isOpenAiKeyPrefix(context.apiKey) ||
    isOpenAiKeyPrefix(context.keyMasked)
  ) {
    return true;
  }

  if (context.baseUrl) {
    const host = extractHost(context.baseUrl);
    if (host) {
      const hostNoPort = host.split(':')[0]!.toLowerCase();
      if (
        hostNoPort === 'api.openai.com' ||
        hostNoPort.endsWith('.openai.com')
      ) {
        return true;
      }
    }
  }

  if (context.vendorHint) {
    const lower = context.vendorHint.trim().toLowerCase();
    if (
      lower === 'openai' ||
      lower.startsWith('openai ') ||
      lower.startsWith('openai(')
    ) {
      return true;
    }
  }

  if (responseHeaders) {
    for (const key of Object.keys(responseHeaders)) {
      const lower = key.toLowerCase();
      if (
        lower === 'openai-organization' ||
        lower === 'openai-project' ||
        lower === 'openai-version' ||
        lower === 'openai-processing-ms'
      ) {
        return true;
      }
    }
  }

  return false;
}

export function isAnthropicEndpoint(
  context: ProviderTierContext,
  responseHeaders?: Record<string, string> | null,
): boolean {
  if (
    isAnthropicKeyPrefix(context.apiKey) ||
    isAnthropicKeyPrefix(context.keyMasked)
  ) {
    return true;
  }

  if (context.baseUrl) {
    const host = extractHost(context.baseUrl);
    if (host) {
      const hostNoPort = host.split(':')[0]!.toLowerCase();
      if (
        hostNoPort === 'api.anthropic.com' ||
        hostNoPort.endsWith('.anthropic.com')
      ) {
        return true;
      }
    }
  }

  if (context.vendorHint) {
    const lower = context.vendorHint.trim().toLowerCase();
    if (
      lower === 'anthropic' ||
      lower.startsWith('anthropic ') ||
      lower.startsWith('anthropic(') ||
      lower === 'claude' ||
      lower.startsWith('claude (anthropic') ||
      lower.startsWith('claude(anthropic')
    ) {
      return true;
    }
  }

  if (responseHeaders) {
    for (const key of Object.keys(responseHeaders)) {
      const lower = key.toLowerCase();
      if (
        lower === 'anthropic-organization-id' ||
        lower.startsWith('anthropic-ratelimit-')
      ) {
        return true;
      }
    }
  }

  return false;
}

/** Detect whether the current endpoint supports tier checking (OpenAI or Anthropic). */
export function detectTierProvider(
  context: ProviderTierContext,
  responseHeaders?: Record<string, string> | null,
): TierProvider | null {
  if (isAnthropicEndpoint(context, responseHeaders)) return 'anthropic';
  if (isOpenAiEndpoint(context, responseHeaders)) return 'openai';
  return null;
}

export function isFlagshipOpenAiModel(modelId: string): boolean {
  const leaf = (modelId.trim().split('/').pop() ?? modelId).toLowerCase();
  if (NON_FLAGSHIP_OPENAI_MARKERS.some((m) => leaf.includes(m))) {
    return false;
  }
  return (
    leaf === 'gpt-6-astra' ||
    leaf.startsWith('gpt-6') ||
    leaf.startsWith('gpt-5') ||
    leaf.startsWith('gpt-4.1') ||
    leaf.startsWith('gpt-4o') ||
    leaf.startsWith('gpt-4.5')
  );
}

export function isStandardAnthropicModel(modelId: string): boolean {
  const leaf = (modelId.trim().split('/').pop() ?? modelId).toLowerCase();
  return (
    leaf.includes('claude-sonnet') ||
    leaf.includes('claude-opus') ||
    leaf.includes('claude-3-5')
  );
}

function modelRank(provider: TierProvider, modelId: string): number {
  const leaf = (modelId.trim().split('/').pop() ?? modelId).toLowerCase();
  if (provider === 'openai') {
    if (leaf === 'gpt-6-astra') return 100;
    if (leaf.startsWith('gpt-6') && isFlagshipOpenAiModel(leaf)) return 90;
    if (leaf.startsWith('gpt-5') && isFlagshipOpenAiModel(leaf)) return 80;
    if (
      (leaf.startsWith('gpt-4.1') ||
        leaf.startsWith('gpt-4o') ||
        leaf.startsWith('gpt-4.5')) &&
      isFlagshipOpenAiModel(leaf)
    ) {
      return 70;
    }
    if (leaf.startsWith('gpt-')) return 40;
    return 10;
  }

  if (leaf === 'claude-sonnet-4-6') return 100;
  if (leaf.includes('claude-sonnet')) return 90;
  if (leaf.includes('claude-opus')) return 85;
  if (leaf.includes('claude-haiku')) return 60;
  if (leaf.includes('claude')) return 50;
  return 10;
}

/**
 * Pick the best flagship/standard model to probe when checking a provider's Tier.
 */
export function pickTierProbeModel(
  provider: TierProvider,
  models: readonly DiscoveredModel[],
): string {
  const eligible = models.filter((m) => !m.skipBatchByDefault);
  const byLower = new Map<string, string>();
  for (const m of eligible) {
    const key = m.id.toLowerCase();
    if (!byLower.has(key)) byLower.set(key, m.id);
  }

  const preferredList =
    provider === 'anthropic'
      ? PREFERRED_ANTHROPIC_PROBE_MODELS
      : PREFERRED_OPENAI_PROBE_MODELS;

  for (const preferred of preferredList) {
    const exact = byLower.get(preferred);
    if (exact) return exact;
  }

  const candidate = eligible
    .filter((m) =>
      provider === 'anthropic'
        ? m.id.toLowerCase().includes('claude')
        : isFlagshipOpenAiModel(m.id),
    )
    .sort((a, b) => modelRank(provider, b.id) - modelRank(provider, a.id))[0];
  if (candidate) return candidate.id;

  return provider === 'anthropic'
    ? DEFAULT_ANTHROPIC_TIER_PROBE_MODEL
    : DEFAULT_OPENAI_TIER_PROBE_MODEL;
}

export function preferredTierProbeProtocol(
  provider: TierProvider,
  effectiveProtocol: ProtocolKind,
): ProtocolKind {
  if (provider === 'anthropic') return 'anthropicMessages';
  return effectiveProtocol === 'openaiResponses'
    ? 'openaiResponses'
    : 'openaiChat';
}

function getHeaderString(
  headers: Record<string, string> | undefined,
  target: string,
): string | null {
  if (!headers) return null;
  const targetLower = target.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === targetLower) {
      const trimmed = v.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
  }
  return null;
}

function getHeaderNumber(
  headers: Record<string, string> | undefined,
  target: string,
): number | null {
  const raw = getHeaderString(headers, target);
  if (!raw) return null;
  const cleaned = raw.replace(/,/g, '');
  if (!/^\d+$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function extractErrorCode(
  responseBody: string | null | undefined,
  errorDetail: string | null | undefined,
): string | null {
  if (responseBody) {
    try {
      const parsed = JSON.parse(responseBody.trim()) as {
        error?: { code?: unknown; type?: unknown };
      };
      const code = parsed?.error?.code ?? parsed?.error?.type;
      if (typeof code === 'string' && code.trim()) {
        return code.trim().toLowerCase();
      }
    } catch {
      /* ignore non-JSON bodies */
    }
  }

  if (errorDetail) {
    const lower = errorDetail.toLowerCase();
    for (const known of [
      'insufficient_quota',
      'credit_balance_exhausted',
      'api_key_spend_limit_exceeded',
      'enforced_spend_limit_reached',
    ] as const) {
      if (lower.includes(known)) return known;
    }
  }

  return null;
}

function classifyOpenAi429Warning(
  errorCode: string | null,
): ProviderTierWarning | null {
  if (
    errorCode === 'insufficient_quota' ||
    errorCode === 'credit_balance_exhausted'
  ) {
    return 'quotaExhausted';
  }
  if (errorCode === 'api_key_spend_limit_exceeded') {
    return 'spendLimitExceeded';
  }
  return null;
}

export function hasRateLimitTierBasis(tier: ProviderTierKind): boolean {
  return (
    tier === 'grow' ||
    tier === 'launch' ||
    tier === 'build' ||
    tier === 'freeOrCustom' ||
    tier === 'anthropicCustom' ||
    tier === 'anthropicScale' ||
    tier === 'anthropicBuild' ||
    tier === 'anthropicStart' ||
    tier === 'anthropicEvaluation'
  );
}

/** Infer Anthropic Tier from a single `ProbeModelResult`. */
export function inferAnthropicTierFromResult(
  result: ProbeModelResult,
  context: ProviderTierContext = {},
): ProviderTierInfo | null {
  const rpm = getHeaderNumber(
    result.responseHeaders,
    'anthropic-ratelimit-requests-limit',
  );
  const itpm = getHeaderNumber(
    result.responseHeaders,
    'anthropic-ratelimit-input-tokens-limit',
  );
  const otpm = getHeaderNumber(
    result.responseHeaders,
    'anthropic-ratelimit-output-tokens-limit',
  );
  const tpm = getHeaderNumber(
    result.responseHeaders,
    'anthropic-ratelimit-tokens-limit',
  );

  const hasAnthropicRlHeaders = rpm !== null || itpm !== null || otpm !== null;
  if (result.protocol !== 'anthropicMessages' && !hasAnthropicRlHeaders) {
    return null;
  }

  if (!isAnthropicEndpoint(context, result.responseHeaders)) {
    return null;
  }

  const retryAfter = getHeaderString(result.responseHeaders, 'retry-after');
  const combinedLower =
    `${result.responseBody ?? ''} ${result.errorDetail ?? ''}`.toLowerCase();
  const isSpendCap =
    retryAfter === null &&
    combinedLower.includes('enforced_spend_limit_reached');

  const errorCode = isSpendCap
    ? 'enforced_spend_limit_reached'
    : extractErrorCode(result.responseBody, result.errorDetail);

  const warning: ProviderTierWarning | null =
    result.httpStatus === 429
      ? isSpendCap
        ? 'spendCapReached'
        : 'rateLimited'
      : null;

  const fromFlagshipModel = isStandardAnthropicModel(result.modelId);

  if (rpm !== null && itpm !== null && otpm !== null) {
    let tier: ProviderTierKind;
    if (
      rpm > ANTHROPIC_SCALE_RPM_THRESHOLD ||
      itpm > ANTHROPIC_SCALE_ITPM_THRESHOLD ||
      otpm > ANTHROPIC_SCALE_OTPM_THRESHOLD
    ) {
      tier = 'anthropicCustom';
    } else if (
      rpm >= ANTHROPIC_SCALE_RPM_THRESHOLD ||
      itpm >= ANTHROPIC_SCALE_ITPM_THRESHOLD ||
      otpm >= ANTHROPIC_SCALE_OTPM_THRESHOLD
    ) {
      tier = 'anthropicScale';
    } else if (
      rpm >= ANTHROPIC_BUILD_RPM_THRESHOLD ||
      itpm >= ANTHROPIC_BUILD_ITPM_THRESHOLD ||
      otpm >= ANTHROPIC_BUILD_OTPM_THRESHOLD
    ) {
      tier = 'anthropicBuild';
    } else if (
      rpm >= ANTHROPIC_START_RPM_THRESHOLD ||
      itpm >= ANTHROPIC_START_ITPM_THRESHOLD ||
      otpm >= ANTHROPIC_START_OTPM_THRESHOLD
    ) {
      tier = 'anthropicStart';
    } else {
      tier = 'anthropicEvaluation';
    }

    return {
      provider: 'anthropic',
      tier,
      rpm,
      tpm,
      itpm,
      otpm,
      retryAfter,
      modelId: result.modelId,
      httpStatus: result.httpStatus,
      errorCode,
      warning,
      fromFlagshipModel,
    };
  }

  let fallbackTier: ProviderTierKind | null = null;
  if (result.httpStatus === 401) {
    fallbackTier = 'authInvalid';
  } else if (result.httpStatus === 403) {
    fallbackTier = 'forbidden';
  } else if (result.httpStatus === 400) {
    fallbackTier =
      combinedLower.includes('credit balance') ||
      combinedLower.includes('balance is too low') ||
      combinedLower.includes('billing')
        ? 'quotaExhausted'
        : 'badRequestOrBalance';
  } else if (result.httpStatus === 429 && isSpendCap) {
    fallbackTier = 'spendLimitExceeded';
  }

  if (!fallbackTier) return null;

  return {
    provider: 'anthropic',
    tier: fallbackTier,
    rpm,
    tpm,
    itpm,
    otpm,
    retryAfter,
    modelId: result.modelId,
    httpStatus: result.httpStatus,
    errorCode,
    warning: null,
    fromFlagshipModel,
  };
}

/** Infer OpenAI Tier from a single `ProbeModelResult`. */
export function inferOpenAiTierFromResult(
  result: ProbeModelResult,
  context: ProviderTierContext = {},
): ProviderTierInfo | null {
  if (
    result.protocol !== 'openaiChat' &&
    result.protocol !== 'openaiResponses'
  ) {
    return null;
  }

  if (!isOpenAiEndpoint(context, result.responseHeaders)) {
    return null;
  }

  const rpm = getHeaderNumber(
    result.responseHeaders,
    'x-ratelimit-limit-requests',
  );
  const tpm = getHeaderNumber(
    result.responseHeaders,
    'x-ratelimit-limit-tokens',
  );
  const errorCode = extractErrorCode(result.responseBody, result.errorDetail);
  const warning =
    result.httpStatus === 429 ? classifyOpenAi429Warning(errorCode) : null;
  const fromFlagshipModel = isFlagshipOpenAiModel(result.modelId);

  if (rpm !== null && tpm !== null) {
    let tier: ProviderTierKind;
    if (tpm >= GROW_TPM_THRESHOLD || rpm >= GROW_RPM_THRESHOLD) {
      tier = 'grow';
    } else if (tpm >= LAUNCH_TPM_THRESHOLD || rpm >= LAUNCH_RPM_THRESHOLD) {
      tier = 'launch';
    } else if (tpm >= BUILD_TPM_THRESHOLD || rpm >= BUILD_RPM_THRESHOLD) {
      tier = 'build';
    } else {
      tier = 'freeOrCustom';
    }

    return {
      provider: 'openai',
      tier,
      rpm,
      tpm,
      itpm: null,
      otpm: null,
      retryAfter: null,
      modelId: result.modelId,
      httpStatus: result.httpStatus,
      errorCode,
      warning,
      fromFlagshipModel,
    };
  }

  let fallbackTier: ProviderTierKind | null = null;
  if (result.httpStatus === 401) {
    fallbackTier = 'authInvalid';
  } else if (result.httpStatus === 403 || result.httpStatus === 404) {
    fallbackTier = 'restrictedOrFree';
  } else if (result.httpStatus === 429) {
    if (warning === 'quotaExhausted') fallbackTier = 'quotaExhausted';
    else if (warning === 'spendLimitExceeded') {
      fallbackTier = 'spendLimitExceeded';
    }
  }

  if (!fallbackTier) return null;

  return {
    provider: 'openai',
    tier: fallbackTier,
    rpm,
    tpm,
    itpm: null,
    otpm: null,
    retryAfter: null,
    modelId: result.modelId,
    httpStatus: result.httpStatus,
    errorCode,
    warning: null,
    fromFlagshipModel,
  };
}

/** Infer Provider Tier (Anthropic or OpenAI) from a single `ProbeModelResult`. */
export function inferProviderTierFromResult(
  result: ProbeModelResult,
  context: ProviderTierContext = {},
): ProviderTierInfo | null {
  return (
    inferAnthropicTierFromResult(result, context) ??
    inferOpenAiTierFromResult(result, context)
  );
}

/**
 * Aggregate the most authoritative Provider Tier across multiple probe results.
 */
export function inferProviderTierFromResults(
  results: readonly ProbeModelResult[],
  context: ProviderTierContext = {},
): ProviderTierInfo | null {
  const candidates: ProviderTierInfo[] = [];
  for (const r of results) {
    const inferred = inferProviderTierFromResult(r, context);
    if (inferred) candidates.push(inferred);
  }
  if (candidates.length === 0) return null;

  const score = (info: ProviderTierInfo): [number, number, number, number] => {
    const basis = hasRateLimitTierBasis(info.tier)
      ? 3
      : info.tier === 'quotaExhausted' || info.tier === 'spendLimitExceeded'
        ? 2
        : info.tier === 'restrictedOrFree' ||
            info.tier === 'forbidden' ||
            info.tier === 'badRequestOrBalance'
          ? 1
          : 0;
    return [
      basis,
      modelRank(info.provider, info.modelId),
      info.itpm ?? info.tpm ?? 0,
      info.rpm ?? 0,
    ];
  };

  let best = candidates[0]!;
  let bestScore = score(best);
  for (let i = 1; i < candidates.length; i += 1) {
    const cur = candidates[i]!;
    const curScore = score(cur);
    for (let k = 0; k < 4; k += 1) {
      if (curScore[k]! !== bestScore[k]!) {
        if (curScore[k]! > bestScore[k]!) {
          best = cur;
          bestScore = curScore;
        }
        break;
      }
    }
  }
  return best;
}

export function formatRateLimitInteger(value: number): string {
  return value.toLocaleString('en-US');
}

export function formatProviderTierTitle(
  provider: TierProvider,
  language: Language = 'zh-CN',
): string {
  const zh = language === 'zh-CN';
  if (provider === 'anthropic') {
    return zh ? 'Anthropic 层级' : 'Anthropic Tier';
  }
  return zh ? 'OpenAI 等级' : 'OpenAI Tier';
}

export function formatProviderTierCompactLabel(
  tier: ProviderTierKind,
  language: Language = 'zh-CN',
): string {
  const zh = language === 'zh-CN';
  switch (tier) {
    case 'grow':
      return 'Grow · T5';
    case 'launch':
      return 'Launch · T3–4';
    case 'build':
      return 'Build · T1–2';
    case 'freeOrCustom':
      return zh ? 'Free / 限速' : 'Free / Custom';
    case 'anthropicCustom':
      return 'Custom';
    case 'anthropicScale':
      return 'Scale';
    case 'anthropicBuild':
      return 'Build';
    case 'anthropicStart':
      return 'Start';
    case 'anthropicEvaluation':
      return 'Evaluation';
    case 'restrictedOrFree':
      return zh ? '无权 / 疑似 Free' : 'Restricted / Free';
    case 'forbidden':
      return zh ? '无权访问 (403)' : 'Forbidden (403)';
    case 'badRequestOrBalance':
      return zh ? '参数/余额异常' : '400 / Balance';
    case 'quotaExhausted':
      return zh ? '余额耗尽' : 'Quota Exhausted';
    case 'spendLimitExceeded':
      return zh ? '消费达上限' : 'Spend Limit';
    case 'authInvalid':
      return zh ? '无效 Key' : 'Invalid Key';
  }
}

export function formatProviderTierFullLabel(
  tier: ProviderTierKind,
  language: Language = 'zh-CN',
): string {
  const zh = language === 'zh-CN';
  switch (tier) {
    case 'grow':
      return zh ? 'Grow (原 Tier 5)' : 'Grow (Tier 5)';
    case 'launch':
      return zh ? 'Launch (原 Tier 3–4)' : 'Launch (Tier 3–4)';
    case 'build':
      return zh ? 'Build (原 Tier 1–2)' : 'Build (Tier 1–2)';
    case 'freeOrCustom':
      return zh
        ? 'Free 或设置了自定义 Project 限速'
        : 'Free or Custom Project Limit';
    case 'anthropicCustom':
      return zh ? 'Custom (大客户定制层级)' : 'Custom (Enterprise)';
    case 'anthropicScale':
      return 'Scale';
    case 'anthropicBuild':
      return 'Build';
    case 'anthropicStart':
      return 'Start';
    case 'anthropicEvaluation':
      return zh
        ? 'Evaluation (新账号评估期) 或 Workspace 自定义限速'
        : 'Evaluation or Custom Workspace Limit';
    case 'restrictedOrFree':
      return zh
        ? '无权访问该模型（疑似 Free 或项目权限受限）'
        : 'No Model Access (Likely Free or Restricted Project)';
    case 'forbidden':
      return zh
        ? '无权访问或账号受限 (403 Forbidden)'
        : 'Access Forbidden or Account Restricted (403)';
    case 'badRequestOrBalance':
      return zh
        ? '请求参数错误或余额不足 (400 Bad Request)'
        : 'Bad Request or Low Credit Balance (400)';
    case 'quotaExhausted':
      return zh
        ? '账号余额已耗尽，无法通过响应头准确判断等级'
        : 'Quota / Credit Balance Exhausted';
    case 'spendLimitExceeded':
      return zh
        ? '该 Key / 账号已达到消费上限（429）'
        : 'Spend Limit Reached (429)';
    case 'authInvalid':
      return zh ? '无效的 API Key (401)' : 'Invalid API Key (401)';
  }
}

export function formatProviderTierMetrics(
  info: ProviderTierInfo,
): string | null {
  if (
    info.provider === 'anthropic' &&
    info.rpm !== null &&
    info.itpm !== null &&
    info.otpm !== null
  ) {
    return `${formatRateLimitInteger(info.rpm)} RPM / ${formatRateLimitInteger(info.itpm)} ITPM / ${formatRateLimitInteger(info.otpm)} OTPM`;
  }
  if (info.provider === 'openai' && info.rpm !== null && info.tpm !== null) {
    return `${formatRateLimitInteger(info.rpm)} RPM / ${formatRateLimitInteger(info.tpm)} TPM`;
  }
  return null;
}

export function formatProviderTierReportLine(
  info: ProviderTierInfo,
  language: Language = 'zh-CN',
): string {
  const label = formatProviderTierFullLabel(info.tier, language);
  const metrics = formatProviderTierMetrics(info);
  if (metrics) {
    return `${label} (${metrics} · ${info.modelId})`;
  }
  return `${label} (${info.modelId})`;
}

/** Semantic Tailwind pill classes for a Provider Tier badge. */
export function providerTierBadgeClass(tier: ProviderTierKind): string {
  switch (tier) {
    case 'grow':
    case 'anthropicCustom':
      return 'border-violet-500/35 bg-violet-500/12 text-violet-600 dark:text-violet-300';
    case 'launch':
    case 'anthropicScale':
      return 'border-primary/35 bg-primary/12 text-primary';
    case 'build':
    case 'anthropicBuild':
    case 'anthropicStart':
      return 'border-status-active/30 bg-status-active/10 text-status-active';
    case 'freeOrCustom':
    case 'anthropicEvaluation':
      return 'border-border bg-muted/60 text-muted-foreground';
    case 'restrictedOrFree':
    case 'forbidden':
    case 'badRequestOrBalance':
    case 'quotaExhausted':
    case 'spendLimitExceeded':
      return 'border-status-cooling/35 bg-status-cooling/12 text-status-cooling';
    case 'authInvalid':
      return 'border-status-dead/35 bg-status-dead/12 text-status-dead';
  }
}

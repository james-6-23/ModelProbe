import type { ParsedEndpointInput, ProtocolKind } from '@/lib/ipc/types';
import { matchExclusiveKeyProvider } from './providerCatalog';

const ZERO_WIDTH_RE = /[\u200B\u200C\u200D\uFEFF\u2060]/g;

const PLACEHOLDER_KEYS = new Set([
  'your_api_key',
  'your-api-key',
  'your_openai_api_key',
  'your-openai-api-key',
  'your_key',
  'your-key',
  'api_key',
  'api-key',
  'api_key_here',
  'sk-your-key',
  'sk-your-api-key',
  'sk-xxx',
  'sk-xxxx',
  'sk-xxxxx',
  'sk-xxxxxxxx',
  'sk-xxxxxxxxxxxx',
  'sk-...',
  'dummy',
  'placeholder',
  'replace_me',
  'replace-me',
  'changeme',
]);

const MODEL_ID_PREFIXES: readonly string[] = [
  'gpt-',
  'gpt_',
  'claude-',
  'claude_',
  'gemini-',
  'gemini_',
  'deepseek-',
  'deepseek_',
  'qwen',
  'llama',
  'mistral',
  'codex-',
  'o1-',
  'o3-',
  'o4-',
  'glm-',
  'kimi-',
  'text-embedding',
  'whisper',
  'dall-e',
  'tts-',
  'bge-',
  'jina-',
  'rerank',
  'embed-',
  'embedding-',
  'meta-',
  'google-',
  'openai-',
  'anthropic-',
  'cohere-',
  'moonshot-',
  'yi-',
  'baichuan',
  'internlm',
  'minimax',
  'doubao',
  'ernie',
  'spark-',
  'hunyuan',
  'step-',
  'sonar-',
  'command-',
  'gemma-',
  'phi-',
  'mixtral',
  'pixtral',
  'devstral',
  'magistral',
  'granite',
  'nova-',
  'titan-',
  'jamba-',
  'grok-',
  'flux-',
  'sdxl',
  'midjourney',
  'sora-',
];

const NON_KEY_PREFIX_SEGMENTS = new Set([
  'http',
  'https',
  'www',
  'utf',
  'iso',
  'sha',
  'md5',
  'base64',
  'uuid',
  'null',
  'true',
  'false',
  'model',
  'models',
  'chat',
  'completions',
  'messages',
  'responses',
  'bearer',
  'content',
  'application',
  'text',
  'image',
  'audio',
  'video',
  'file',
  'data',
  'error',
  'status',
  'version',
  'release',
  'build',
  'commit',
  'branch',
  'feature',
  'fix',
  'chore',
  'docs',
  'test',
  'tests',
  'spec',
  'config',
  'setting',
  'settings',
  'option',
  'options',
  'param',
  'params',
  'header',
  'headers',
  'request',
  'response',
  'client',
  'server',
  'endpoint',
  'anthropic',
  'openai',
  'google',
  'gemini',
  'claude',
  'deepseek',
  'qwen',
  'llama',
  'mistral',
  'codex',
  'gpt',
]);

const KEY_LINE_LABELS = new Set([
  'key',
  'api key',
  'api_key',
  'api-key',
  'apikey',
  'token',
  'api token',
  'api_token',
  'api-token',
  'auth token',
  'auth_token',
  'auth-token',
  'access token',
  'access_token',
  'access-token',
  'bearer token',
  'bearer_token',
  'bearer-token',
  'secret',
  'secret key',
  'secret_key',
  'secret-key',
  'api secret',
  'api_secret',
  'api-secret',
  '密钥',
  '接口密钥',
  'api密钥',
  'api 密钥',
  '令牌',
]);

const WRAPPED_KEY_LINE_RE =
  /^(?:.*?(?:key|api[_-]?key|token|secret|密钥|令牌)\s*:\s*|.*?\b)?(?:sk-(?:ant-|proj-|svcacct-|or-v1-)?|AIza|AQ\.|gsk_|xai-|nvapi-|hf_)[A-Za-z0-9._-]*$/i;

const WRAPPED_LABELED_CUSTOM_KEY_RE =
  /^(?:.*?(?:key|api[_-]?key|token|secret|密钥|令牌)\s*:\s*)([a-z][a-z0-9]{1,11}[_-][A-Za-z0-9._-]{0,12})$/i;

const CONTINUATION_TOKEN_RE = /^[A-Za-z0-9._-]{8,}$/;

const VENDOR_LABEL_RE =
  /^\s*(?:供应商|提供商|渠道|平台|vendor|provider)\s*:\s*(.+)$/i;

const HEADER_OR_ENV_KEY_PATTERNS: readonly RegExp[] = [
  /Authorization\s*:\s*Bearer\s+["']?([^\s"'`,;\\]+)["']?/gi,
  /x-api-key\s*:\s*["']?([^\s"'`,;\\]+)["']?/gi,
  /x-goog-api-key\s*:\s*["']?([^\s"'`,;\\]+)["']?/gi,
  /\b[A-Z0-9_]*API_KEY\s*=\s*["']?([^\s"'`,;\\]+)["']?/g,
  /\b[A-Z0-9_]*AUTH_TOKEN\s*=\s*["']?([^\s"'`,;\\]+)["']?/g,
  /\bOPENAI_KEY\s*=\s*["']?([^\s"'`,;\\]+)["']?/g,
];

const STANDALONE_KEY_RE =
  /(^|[^A-Za-z0-9_-])((?:sk-[A-Za-z0-9._-]{12,})|(?:AIza[A-Za-z0-9_-]{20,})|(?:AQ\.[A-Za-z0-9_-]{20,})|(?:nvapi-[A-Za-z0-9_-]{16,})|(?:xai-[A-Za-z0-9_-]{16,})|(?:gsk_[A-Za-z0-9]{16,})|(?:hf_[A-Za-z0-9]{16,}))(?=$|[^A-Za-z0-9._-])/g;

const PREFIXED_CUSTOM_KEY_RE =
  /^([A-Za-z][A-Za-z0-9]{1,11})(?:[_-](?:v\d+|live|test|prod|dev|api|key|proj|org|svc|pub|sec))?[_-]([A-Za-z0-9._-]{16,})$/;

const UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

const ZHIPU_DOTTED_KEY_RE = /^[0-9a-fA-F]{16,64}\.[A-Za-z0-9_-]{12,64}$/;

const JWT_KEY_RE =
  /^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/;

const URL_RE = /https?:\/\/[^\s"'<>`\\]+/i;

const TRAILING_URL_PUNCT_RE = /[.,;:!?)}\]'"，。；：！？）】》」』]+$/;

/**
 * Masks an API key for safe display / reports, preserving prefix + last 4 chars.
 * Example: `sk-z8kGcmFw...hmlc`
 */
export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 10) {
    if (trimmed.length <= 4) return '••••';
    return `${trimmed.slice(0, 3)}…${trimmed.slice(-2)}`;
  }
  const prefixLen = trimmed.startsWith('sk-or-v1-')
    ? 13
    : trimmed.startsWith('sk-ant-')
      ? 11
      : trimmed.startsWith('sk-proj-')
        ? 12
        : Math.min(8, Math.floor(trimmed.length / 3));
  const suffixLen = 4;
  if (prefixLen + suffixLen + 2 >= trimmed.length) {
    return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
  }
  return `${trimmed.slice(0, prefixLen)}…${trimmed.slice(-suffixLen)}`;
}

function stripOuterQuotesAndPunct(token: string): string {
  let s = token.trim();
  s = s.replace(/^["'`([{<]+/, '');
  s = s.replace(/["'`)\]}>.,;:!?，。；：！？]+$/, '');
  return s.trim();
}

function looksLikeModelPrefix(token: string): boolean {
  const lower = token.toLowerCase();
  return MODEL_ID_PREFIXES.some((p) => lower.startsWith(p));
}

function isPlaceholderKey(key: string): boolean {
  if (key.length < 12 || key.length > 512) return true;
  if (
    /\s/.test(key) ||
    key.includes('...') ||
    key.includes('…') ||
    key.includes('*') ||
    key.includes('•') ||
    key.startsWith('$') ||
    key.startsWith('<') ||
    /^https?:\/\//i.test(key)
  ) {
    return true;
  }
  const lower = key.toLowerCase();
  if (PLACEHOLDER_KEYS.has(lower)) return true;
  if (/^\$?[A-Z0-9_]+$/.test(key) && key.includes('_')) return true;
  if (/^sk-[x-]+$/i.test(key) || /^sk-\*+$/i.test(key)) return true;
  if (new Set(key).size <= 2) return true;
  return false;
}

interface EntropyStats {
  len: number;
  upper: number;
  lower: number;
  digit: number;
  hex: number;
  sep: number;
  maxAlnumRun: number;
  transitions: number;
  distinct: number;
}

function measureEntropyStats(s: string): EntropyStats {
  let upper = 0;
  let lower = 0;
  let digit = 0;
  let hex = 0;
  let sep = 0;
  let maxAlnumRun = 0;
  let curAlnumRun = 0;
  let transitions = 0;
  let prevClass = -1;
  const distinct = new Set<string>();

  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i]!;
    const code = s.charCodeAt(i);
    distinct.add(ch);
    let cls = -1;
    if (code >= 65 && code <= 90) {
      upper += 1;
      cls = 0;
      if (code <= 70) hex += 1;
    } else if (code >= 97 && code <= 122) {
      lower += 1;
      cls = 1;
      if (code <= 102) hex += 1;
    } else if (code >= 48 && code <= 57) {
      digit += 1;
      hex += 1;
      cls = 2;
    } else if (ch === '-' || ch === '_' || ch === '.') {
      sep += 1;
    }

    if (cls !== -1) {
      curAlnumRun += 1;
      if (curAlnumRun > maxAlnumRun) maxAlnumRun = curAlnumRun;
      if (prevClass !== -1 && cls !== prevClass) {
        transitions += 1;
      }
      prevClass = cls;
    } else {
      curAlnumRun = 0;
      prevClass = -1;
    }
  }

  return {
    len: s.length,
    upper,
    lower,
    digit,
    hex,
    sep,
    maxAlnumRun,
    transitions,
    distinct: distinct.size,
  };
}

/**
 * Matches non-`sk-` custom-prefixed high-entropy API keys such as
 * `dahl_...`, `fw_...`, `pplx-...`, `tgp_v1_...`, `csk-...`, `r8_...`, `ms-...`.
 */
function looksLikePrefixedHighEntropyKey(token: string): boolean {
  if (token.length < 20 || token.length > 256) return false;
  if (token.includes('..')) return false;
  if (isPlaceholderKey(token)) return false;
  if (looksLikeModelPrefix(token)) return false;

  const m = PREFIXED_CUSTOM_KEY_RE.exec(token);
  if (!m || !m[1] || !m[2]) return false;
  const firstSegment = m[1].toLowerCase();
  const tail = m[2];
  if (NON_KEY_PREFIX_SEGMENTS.has(firstSegment)) return false;

  const stats = measureEntropyStats(tail);
  if (stats.distinct < 8) return false;

  // Branch A: Mixed-case + digits (base62 / base64url)
  if (
    stats.len >= 16 &&
    (stats.upper >= 3 || (stats.upper >= 2 && stats.digit >= 2)) &&
    stats.lower >= 2 &&
    stats.digit >= 1 &&
    stats.maxAlnumRun >= 12 &&
    stats.sep <= 4 &&
    stats.transitions * 4 >= stats.len
  ) {
    return true;
  }

  // Branch B: Pure hex or UUID-like hex tail (e.g. pplx-<hex>, ms-<uuid>)
  if (
    stats.hex >= 32 &&
    /^[0-9a-fA-F-]+$/.test(tail) &&
    stats.digit >= 4 &&
    stats.hex - stats.digit >= 4
  ) {
    return true;
  }

  // Branch C: Interleaved lowercase + digits (base36 / base32, e.g. csk-...)
  if (
    stats.len >= 24 &&
    stats.upper === 0 &&
    stats.lower >= 4 &&
    stats.digit >= 4 &&
    stats.sep <= 1 &&
    stats.maxAlnumRun >= 20 &&
    stats.transitions >= 6
  ) {
    return true;
  }

  // Branch D: Mixed-case letters-only high-entropy tail (base52/base64 with 0 digits by chance)
  if (
    stats.len >= 20 &&
    stats.sep === 0 &&
    stats.upper >= 4 &&
    stats.lower >= 4 &&
    stats.maxAlnumRun >= 20 &&
    stats.transitions * 4 >= stats.len
  ) {
    return true;
  }

  return false;
}

/**
 * Matches bare (unprefixed) high-entropy secrets such as UUIDs, 32+ char hex,
 * Zhipu `<hex>.<secret>`, JWTs, or random base62/base64 tokens.
 * Only used when paired with an endpoint URL or inside a dedicated Key Pool box.
 */
function looksLikeBareHighEntropyKey(token: string): boolean {
  if (token.length < 24 || token.length > 512) return false;
  if (token.includes('..') || token.includes('/') || token.includes(':')) {
    return false;
  }
  if (isPlaceholderKey(token)) return false;
  if (looksLikeModelPrefix(token)) return false;

  // 1) UUID
  if (UUID_RE.test(token)) {
    return new Set(token.replace(/-/g, '').toLowerCase()).size >= 6;
  }

  // 2) Zhipu dotted `<hex>.<alnum>` or JWT `eyJ...`
  if (ZHIPU_DOTTED_KEY_RE.test(token)) {
    const [head, tail] = token.split('.');
    if (head && tail) {
      const hs = measureEntropyStats(head);
      const ts = measureEntropyStats(tail);
      if (hs.digit >= 4 && hs.hex - hs.digit >= 4 && ts.distinct >= 8) {
        return true;
      }
    }
  }
  if (JWT_KEY_RE.test(token)) {
    return true;
  }

  // 3) Pure hex secret (32..128 hex chars)
  if (/^[0-9a-fA-F]{32,128}$/.test(token)) {
    const stats = measureEntropyStats(token);
    if (
      stats.digit >= 4 &&
      stats.hex - stats.digit >= 4 &&
      stats.distinct >= 8
    ) {
      return true;
    }
  }

  // 4) Unprefixed high-entropy alphanumeric/base64 token
  if (!/^[A-Za-z0-9._+=/-]+$/.test(token) || token.includes('/')) {
    return false;
  }
  const stats = measureEntropyStats(token);
  if (stats.distinct < 8 || stats.sep > 2) return false;

  if (
    stats.upper >= 3 &&
    stats.lower >= 3 &&
    stats.digit >= 2 &&
    stats.transitions * 4 >= stats.len
  ) {
    return true;
  }

  if (
    stats.upper === 0 &&
    stats.lower >= 4 &&
    stats.digit >= 4 &&
    stats.sep === 0 &&
    stats.transitions * 4 >= stats.len
  ) {
    return true;
  }

  if (
    stats.len >= 28 &&
    stats.upper >= 5 &&
    stats.lower >= 5 &&
    stats.sep === 0 &&
    stats.transitions * 4 >= stats.len
  ) {
    return true;
  }

  return false;
}

/**
 * Returns true if a single token looks like a standalone API key (known prefix,
 * custom `<prefix>[_-]<high-entropy>` key, or optionally bare high-entropy secret).
 */
export function looksLikeApiKeyToken(
  token: string,
  allowBareHighEntropy = false,
): boolean {
  const cleaned = stripOuterQuotesAndPunct(token);
  if (!cleaned || isPlaceholderKey(cleaned)) return false;
  if (/^sk-[A-Za-z0-9._-]{12,}$/.test(cleaned)) return true;
  if (/^AIza[A-Za-z0-9_-]{20,}$/.test(cleaned)) return true;
  if (/^AQ\.[A-Za-z0-9_-]{20,}$/.test(cleaned)) return true;
  if (/^(?:nvapi-|xai-)[A-Za-z0-9_-]{16,}$/.test(cleaned)) return true;
  if (/^(?:gsk_|hf_)[A-Za-z0-9]{16,}$/.test(cleaned)) return true;
  if (looksLikePrefixedHighEntropyKey(cleaned)) return true;
  if (allowBareHighEntropy && looksLikeBareHighEntropyKey(cleaned)) return true;
  return false;
}

function looksLikeKeyOrUrl(token: string): boolean {
  const lower = token.toLowerCase();
  if (lower.startsWith('http://') || lower.startsWith('https://')) return true;
  return looksLikeApiKeyToken(token, false);
}

function preprocessLines(raw: string): string[] {
  const cleaned = raw
    .replace(ZERO_WIDTH_RE, '')
    .replace(/\r\n?/g, '\n')
    .replace(/：/g, ':');

  const rawLines = cleaned.split('\n');
  const filtered: string[] = [];
  for (const line of rawLines) {
    if (/^\s*```/.test(line)) continue;
    filtered.push(line);
  }

  // Step 2: Stitch wrapped keys split across lines (e.g. "key: sk-\nabcdef..." or "key: dahl_\nGX9D...")
  const stitched: string[] = [];
  let i = 0;
  while (i < filtered.length) {
    const line = filtered[i]!;
    const trimmedRight = line.trimEnd();
    const isKnownWrapped = WRAPPED_KEY_LINE_RE.test(trimmedRight);
    const customWrappedMatch = isKnownWrapped
      ? null
      : WRAPPED_LABELED_CUSTOM_KEY_RE.exec(trimmedRight);
    const isCustomWrapped =
      customWrappedMatch !== null && (customWrappedMatch[1]?.length ?? 99) < 16;

    if (isKnownWrapped || isCustomWrapped) {
      let nextIdx = i + 1;
      while (nextIdx < filtered.length && filtered[nextIdx]!.trim() === '') {
        nextIdx += 1;
      }
      if (nextIdx < filtered.length) {
        const candidate = filtered[nextIdx]!.trim();
        if (
          CONTINUATION_TOKEN_RE.test(candidate) &&
          !candidate.includes(':') &&
          !/^https?:\/\//i.test(candidate) &&
          !/^(?:sk-|AIza|AQ\.|gsk_|xai-|nvapi-|hf_)/i.test(candidate) &&
          !looksLikePrefixedHighEntropyKey(candidate) &&
          !(isCustomWrapped && looksLikeModelPrefix(candidate))
        ) {
          stitched.push(`${trimmedRight}${candidate}`);
          i = nextIdx + 1;
          continue;
        }
      }
    }
    stitched.push(line);
    i += 1;
  }

  return stitched;
}

function extractLabeledKeyFromLine(line: string): string | null {
  let trimmed = line.trim();
  if (!trimmed) return null;
  // Strip optional leading bullet/emoji and `export `
  trimmed = trimmed
    .replace(/^(?:✅|❌|🔑|[-*•])\s+/, '')
    .replace(/^export\s+/i, '')
    .trimStart();

  const sepIdx = trimmed.search(/[:=]/);
  if (sepIdx <= 0) return null;

  const rawLabel = trimmed
    .slice(0, sepIdx)
    .trim()
    .replace(/^["'`*]+|["'`*]+$/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

  if (!KEY_LINE_LABELS.has(rawLabel)) return null;

  let rhs = trimmed.slice(sepIdx + 1).trim();
  if (!rhs) return null;
  if (/^bearer\s+/i.test(rhs)) {
    rhs = rhs.replace(/^bearer\s+/i, '').trim();
  }

  let token = '';
  if (rhs.startsWith('"') || rhs.startsWith("'") || rhs.startsWith('`')) {
    const quote = rhs[0]!;
    const endQuote = rhs.indexOf(quote, 1);
    token = endQuote > 1 ? rhs.slice(1, endQuote) : rhs.slice(1);
  } else {
    const noComment = rhs.split('#')[0]?.trim() ?? '';
    token = noComment.split(/[\s,;]+/)[0] ?? '';
  }

  const cleaned = stripOuterQuotesAndPunct(token);
  if (!cleaned || isPlaceholderKey(cleaned)) return null;
  return cleaned;
}

function extractApiKeys(lines: string[], hasUrl: boolean): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];

  const pushKey = (raw: string) => {
    const cleaned = stripOuterQuotesAndPunct(raw);
    if (!cleaned || isPlaceholderKey(cleaned)) return;
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      keys.push(cleaned);
    }
  };

  for (const line of lines) {
    // 1) Auth headers and .env assignments
    for (const pattern of HEADER_OR_ENV_KEY_PATTERNS) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(line)) !== null) {
        if (match[1]) pushKey(match[1]);
      }
    }

    // 2) Labeled key lines (e.g. `Key: dahl_...`, `API Key: ...`, `密钥: ...`)
    const labeled = extractLabeledKeyFromLine(line);
    if (labeled) pushKey(labeled);

    // 3) Standalone known-prefix tokens (`sk-`, `AIza`, `AQ.`, `nvapi-`, `xai-`, `gsk_`, `hf_`)
    STANDALONE_KEY_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = STANDALONE_KEY_RE.exec(line)) !== null) {
      if (match[2]) pushKey(match[2]);
    }

    // 4) Generalized prefixed high-entropy keys (e.g. `dahl_...`, `fw_...`, `pplx-...`, `tgp_v1_...`)
    const rawTokens = line.split(/[\s"'`()[\]{}<>,;\\]+/);
    for (const rawTok of rawTokens) {
      if (!rawTok || rawTok.includes('://') || rawTok.includes('/')) continue;
      const subTokens =
        rawTok.includes(':') || rawTok.includes('=')
          ? rawTok.split(/[:=]/)
          : [rawTok];
      for (const sub of subTokens) {
        const cleaned = stripOuterQuotesAndPunct(sub);
        if (cleaned && looksLikePrefixedHighEntropyKey(cleaned)) {
          pushKey(cleaned);
        }
      }
    }

    // 5) Contextual bare high-entropy tokens when paired with an endpoint URL
    // (e.g. UUID, 32+ char hex, Zhipu `<hex>.<alnum>`, JWT, or unprefixed random secret —
    // either on its own line or whitespace-separated on the same line as the URL)
    if (hasUrl) {
      for (const rawTok of rawTokens) {
        if (!rawTok || rawTok.includes('://') || rawTok.includes('/')) continue;
        const cleaned = stripOuterQuotesAndPunct(rawTok);
        if (cleaned && looksLikeBareHighEntropyKey(cleaned)) {
          pushKey(cleaned);
        }
      }
    }
  }

  return keys;
}

function normalizeUrlAndExtractHint(rawUrl: string): {
  baseUrl: string;
  rawUrlMode: boolean;
  protocolHint: ProtocolKind | null;
  geminiModel: string | null;
} {
  let cleaned = rawUrl.trim().replace(TRAILING_URL_PUNCT_RE, '');

  // Cherry Studio raw URL mode: trailing `#` disables auto path stripping.
  if (cleaned.endsWith('#')) {
    return {
      baseUrl: cleaned.slice(0, -1),
      rawUrlMode: true,
      protocolHint: null,
      geminiModel: null,
    };
  }

  // Strip ?query and #fragment
  const hashIdx = cleaned.indexOf('#');
  if (hashIdx !== -1) cleaned = cleaned.slice(0, hashIdx);
  const queryIdx = cleaned.indexOf('?');
  if (queryIdx !== -1) cleaned = cleaned.slice(0, queryIdx);
  cleaned = cleaned.replace(/\/+$/, '');

  let protocolHint: ProtocolKind | null = null;
  let geminiModel: string | null = null;

  // Ordered endpoint suffix stripping per CONTRACT.md §3.4.4 rule 4
  const geminiModelMatch = cleaned.match(
    /^(.*?)(?:\/v1beta\/models\/([^/:]+)(?::(?:generateContent|streamGenerateContent))?|\/v1\/models\/([^/:]+):(?:generateContent|streamGenerateContent))$/i,
  );
  if (geminiModelMatch) {
    cleaned = geminiModelMatch[1] ?? cleaned;
    geminiModel =
      (geminiModelMatch[2] || geminiModelMatch[3] || '').trim() || null;
    protocolHint = 'geminiNative';
  } else if (/\/chat\/completions$/i.test(cleaned)) {
    cleaned = cleaned.replace(/\/chat\/completions$/i, '');
    protocolHint = 'openaiChat';
  } else if (/\/responses$/i.test(cleaned)) {
    cleaned = cleaned.replace(/\/responses$/i, '');
    protocolHint = 'openaiResponses';
  } else if (/\/v1\/messages$/i.test(cleaned)) {
    cleaned = cleaned.replace(/\/v1\/messages$/i, '');
    protocolHint = 'anthropicMessages';
  } else if (/\/messages$/i.test(cleaned)) {
    cleaned = cleaned.replace(/\/messages$/i, '');
    protocolHint = 'anthropicMessages';
  } else if (/\/v1beta\/models$/i.test(cleaned)) {
    cleaned = cleaned.replace(/\/v1beta\/models$/i, '');
    protocolHint = 'geminiNative';
  } else if (/\/models$/i.test(cleaned)) {
    cleaned = cleaned.replace(/\/models$/i, '');
  }

  cleaned = cleaned.replace(/\/+$/, '');

  return {
    baseUrl: cleaned,
    rawUrlMode: false,
    protocolHint,
    geminiModel,
  };
}

function inferProtocolFallback(
  text: string,
  baseUrl: string | null,
  apiKeys: string[],
): ProtocolKind | null {
  const lowerText = text.toLowerCase();
  const lowerUrl = (baseUrl ?? '').toLowerCase();

  if (
    lowerText.includes('x-api-key') ||
    /\banthropic_[a-z0-9_]+/i.test(text) ||
    apiKeys.some((k) => k.startsWith('sk-ant-')) ||
    lowerUrl.includes('api.anthropic.com')
  ) {
    return 'anthropicMessages';
  }

  if (
    lowerText.includes('x-goog-api-key') ||
    /\b(?:gemini|google)_api_key\b/i.test(text) ||
    apiKeys.some((k) => k.startsWith('AIza') || k.startsWith('AQ.')) ||
    lowerUrl.includes('generativelanguage.googleapis.com')
  ) {
    return 'geminiNative';
  }

  if (/\bopenai_(?:base_url|api_key)\b/i.test(text)) {
    return 'openaiChat';
  }

  return null;
}

function inferVendorHint(
  lines: string[],
  baseUrl: string | null,
): string | null {
  for (const line of lines) {
    const m = line.match(VENDOR_LABEL_RE);
    if (m && m[1]) {
      const value = stripOuterQuotesAndPunct(m[1]);
      if (value) return value;
    }
  }

  if (!baseUrl) return null;
  try {
    const parsed = new URL(baseUrl);
    const host = parsed.hostname.toLowerCase();
    const hostPort = parsed.port ? `${host}:${parsed.port}` : host;

    if (host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) {
      return 'OpenRouter';
    }
    if (host === 'api.deepseek.com' || host === 'deepseek.com') {
      return 'DeepSeek';
    }
    if (host === 'api.openai.com') {
      return 'OpenAI';
    }
    if (host === 'api.anthropic.com') {
      return 'Anthropic';
    }
    if (host === 'generativelanguage.googleapis.com') {
      return 'Google Gemini';
    }
    if (host === 'api.x.ai') {
      return 'xAI (Grok)';
    }
    if (host === 'api.groq.com') {
      return 'Groq';
    }
    if (host === 'integrate.api.nvidia.com') {
      return 'NVIDIA NIM';
    }
    if (host === 'api.siliconflow.cn' || host === 'api.siliconflow.com') {
      return 'SiliconFlow';
    }
    if (
      host === 'dashscope.aliyuncs.com' ||
      host === 'dashscope-intl.aliyuncs.com'
    ) {
      return 'Qwen (DashScope)';
    }
    if (host === 'api.mistral.ai') {
      return 'Mistral';
    }
    if (
      host === 'router.huggingface.co' ||
      host === 'api-inference.huggingface.co'
    ) {
      return 'Hugging Face';
    }
    if (host === 'api.moonshot.cn' || host === 'api.moonshot.ai') {
      return 'Moonshot (Kimi)';
    }
    if (host === 'open.bigmodel.cn') {
      return 'Zhipu (GLM)';
    }
    if (hostPort === '127.0.0.1:11434' || hostPort === 'localhost:11434') {
      return 'Ollama';
    }
    if (hostPort === '127.0.0.1:1234' || hostPort === 'localhost:1234') {
      return 'LM Studio';
    }
  } catch {
    return null;
  }

  return null;
}

function isValidModelToken(token: string, apiKeySet: Set<string>): boolean {
  if (!token || token.length < 2 || token.length > 120) return false;
  if (apiKeySet.has(token) || looksLikeKeyOrUrl(token)) return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(token)) return false;
  return true;
}

function extractCandidateModels(
  lines: string[],
  text: string,
  geminiModel: string | null,
  apiKeys: string[],
): string[] {
  const seen = new Set<string>();
  const apiKeySet = new Set(apiKeys);
  const models: string[] = [];

  const pushModel = (raw: string) => {
    const token = stripOuterQuotesAndPunct(raw);
    if (!isValidModelToken(token, apiKeySet)) return;
    if (!seen.has(token)) {
      seen.add(token);
      models.push(token);
    }
  };

  if (geminiModel) {
    pushModel(geminiModel);
  }

  // JSON `"model": "..."`
  const jsonModelRe = /"model"\s*:\s*"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = jsonModelRe.exec(text)) !== null) {
    if (m[1]) pushModel(m[1]);
  }

  for (const line of lines) {
    // `(OPENAI_|ANTHROPIC_|GEMINI_)?MODEL[:=]...`
    const envOrLabelMatch = line.match(
      /^\s*(?:(?:OPENAI_|ANTHROPIC_|GEMINI_)?MODEL)\s*[:=]\s*["']?([^\s"'`,;]+)["']?/i,
    );
    if (envOrLabelMatch && envOrLabelMatch[1]) {
      pushModel(envOrLabelMatch[1]);
      continue;
    }

    // Bullet / check status lines: `✅ gpt-6-astra`, `❌ ...`, `- model`, `* model`, `• model`
    const bulletMatch = line.match(
      /^\s*(?:✅|❌|[-*•])\s+([A-Za-z0-9][A-Za-z0-9._:/-]*)(?:\s|$)/,
    );
    if (bulletMatch && bulletMatch[1]) {
      const candidate = bulletMatch[1];
      if (/[-/.:]/.test(candidate)) {
        pushModel(candidate);
      }
      continue;
    }

    // Numbered list lines: `1. gpt-6-astra ✅ 👁 ...`
    const numberedMatch = line.match(
      /^\s*\d+\s*[.)、]\s*([A-Za-z0-9][A-Za-z0-9._:/-]*)(?:\s|$)/,
    );
    if (numberedMatch && numberedMatch[1]) {
      pushModel(numberedMatch[1]);
    }
  }

  return models;
}

/**
 * Extracts host label from a URL for compact display (banners, history rows).
 */
export function extractHost(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.port ? `${u.hostname}:${u.port}` : u.hostname;
  } catch {
    return null;
  }
}

/**
 * Returns true if the URL points to loopback or private LAN (no API key required).
 */
export function isLocalEndpointUrl(url: string | null): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    );
  } catch {
    return false;
  }
}

/**
 * Detects truncated / masked API key tokens in user-pasted text (such as
 * `sk-ant-api0…TwAA`, `sk-proj-abc...1234`, `sk-****abcd`, or env assignments
 * carrying ellipsis `…` / `...` / `***` / `•••`) so the UI can warn the user
 * immediately instead of silently ignoring them.
 */
export function detectMaskedKeyTokens(rawText: string): string[] {
  if (!rawText.trim()) return [];
  const found = new Set<string>();

  // 1) Prefix-recognizable tokens containing ellipsis, bullets, or asterisks
  const prefixMaskedRe =
    /\b((?:sk-(?:ant-|proj-|svcacct-|or-v1-)?|AIza|AQ\.|gsk_|xai-|nvapi-|hf_)[A-Za-z0-9._-]{0,32}(?:…|\.{2,}|\*{2,}|•{2,})[A-Za-z0-9._*-]{0,24})/g;
  let m: RegExpExecArray | null;
  while ((m = prefixMaskedRe.exec(rawText)) !== null) {
    const tok = stripOuterQuotesAndPunct(m[1] ?? '');
    if (tok && !PLACEHOLDER_KEYS.has(tok.toLowerCase())) {
      found.add(tok);
    }
  }

  // 2) Env, Bearer header, or labeled key values explicitly containing `…`, `...`, `***`, or `•••`
  const envOrHeaderMaskedRe =
    /(?:Authorization\s*:\s*Bearer|[A-Z0-9_]*(?:API_KEY|AUTH_TOKEN)|(?:^|\n)\s*(?:api[_ -]?key|key|token|secret|密钥|令牌))\s*[:=]\s*["']?([^\s"'`,;\\]+)["']?/gi;
  while ((m = envOrHeaderMaskedRe.exec(rawText)) !== null) {
    const tok = stripOuterQuotesAndPunct(m[1] ?? '');
    if (
      tok &&
      !PLACEHOLDER_KEYS.has(tok.toLowerCase()) &&
      /(?:…|\.{3,}|\*{3,}|•{2,})/.test(tok)
    ) {
      found.add(tok);
    }
  }

  return [...found];
}

/**
 * Smart Input Parser matching CONTRACT.md §3.4.4 and `fixtures/tester_parser_fixtures.json`.
 */
export function parseEndpointInput(rawText: string): ParsedEndpointInput {
  const lines = preprocessLines(rawText);
  const normalizedText = lines.join('\n');

  const urlMatch = normalizedText.match(URL_RE);
  let baseUrl: string | null = null;
  let rawUrlMode = false;
  let protocolHint: ProtocolKind | null = null;
  let geminiModel: string | null = null;

  if (urlMatch && urlMatch[0]) {
    const parsedUrl = normalizeUrlAndExtractHint(urlMatch[0]);
    baseUrl = parsedUrl.baseUrl || null;
    rawUrlMode = parsedUrl.rawUrlMode;
    protocolHint = parsedUrl.protocolHint;
    geminiModel = parsedUrl.geminiModel;
  }

  const apiKeys = extractApiKeys(lines, baseUrl !== null);

  // Step 4b: When no URL was provided, infer official endpoint ONLY for exclusive
  // high-confidence key prefixes (never guess for ambiguous generic `sk-` keys).
  let keyVendorHint: string | null = null;
  if (baseUrl === null && apiKeys.length > 0) {
    const matched = matchExclusiveKeyProvider(apiKeys[0]!);
    if (matched) {
      baseUrl = matched.baseUrl;
      keyVendorHint = matched.vendorHint;
      if (protocolHint === null) {
        protocolHint = matched.protocol;
      }
    }
  }

  if (protocolHint === null) {
    protocolHint = inferProtocolFallback(normalizedText, baseUrl, apiKeys);
  }

  const vendorHint = inferVendorHint(lines, baseUrl) ?? keyVendorHint;
  const candidateModels = extractCandidateModels(
    lines,
    normalizedText,
    geminiModel,
    apiKeys,
  );

  return {
    baseUrl,
    rawUrlMode,
    apiKeys,
    vendorHint,
    protocolHint,
    candidateModels,
  };
}

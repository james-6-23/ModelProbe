import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Coins,
  Copy,
  FileText,
  FilterX,
  KeyRound,
  Layers,
  Loader2,
  Play,
  Plus,
  ShieldCheck,
  Square,
  Trash2,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { copyTextViaBackend } from '@/hooks/useIpc';
import { getIpc } from '@/lib/ipc';
import { getUiPreferences } from '@/lib/preferences';
import type {
  BalanceSnapshot,
  DetectedEndpoint,
  DiscoveredModel,
  Language,
  ProbeModelResult,
  ProtocolKind,
} from '@/lib/ipc/types';
import { useTranslation } from '@/lib/i18n';
import {
  detectMaskedKeyTokens,
  looksLikeApiKeyToken,
  maskApiKey,
  parseEndpointInput,
} from '@/lib/tester/parser';
import { copyFullKeyViaBackend } from '@/lib/tester/clientSnippets';
import {
  benchmarkPickerCandidates,
  pickBenchmarkModel,
} from '@/lib/tester/benchmarkModels';
import {
  detectTierProvider,
  formatProviderTierReportLine,
  inferProviderTierFromResult,
  pickTierProbeModel,
  type ProviderTierInfo,
} from '@/lib/tester/providerTier';
import { cn } from '@/lib/utils';
import { ProviderTierBadge } from './ProviderTierBadge';
import { formatLatencyMs } from './types';

export type KeyCheckStatus =
  | 'untested'
  | 'testing'
  | 'active'
  | 'reachable'
  | 'quota'
  | 'rateLimited'
  | 'invalid'
  | 'error';

export interface KeyProbeEntry {
  status: KeyCheckStatus;
  balance: BalanceSnapshot | null;
  providerTier: ProviderTierInfo | null;
  modelsCount: number;
  latencyMs: number | null;
  testedModel: string | null;
  detail: string | null;
  detectedSnapshot: DetectedEndpoint | null;
  probeResult: ProbeModelResult | null;
}

interface KeyPoolPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  baseUrl: string;
  rawUrlMode: boolean;
  protocol: ProtocolKind;
  vendorHint: string | null;
  apiKeys: string[];
  activeKeyIndex: number;
  onSelectActiveKey: (
    index: number,
    detectedSnapshot?: DetectedEndpoint | null,
    probeResult?: ProbeModelResult | null,
  ) => void;
  onUpdateKeys: (nextKeys: string[], nextActiveIndex?: number) => void;
  availableModels: DiscoveredModel[];
  concurrency: number;
}

const FALLBACK_PING_MODEL: Record<ProtocolKind, string> = {
  openaiChat: 'gpt-4o-mini',
  openaiResponses: 'gpt-4.1-mini',
  anthropicMessages: 'claude-sonnet-4-5',
  geminiNative: 'gemini-2.5-flash',
};

const UNLIMITED_THRESHOLD = 10_000_000;

function extractBulkKeys(raw: string): string[] {
  const parsed = parseEndpointInput(raw);
  const set = new Set<string>(parsed.apiKeys);
  // Also catch comma / whitespace / semicolon separated tokens that look like API keys
  for (const tok of raw.split(/[\s,;]+/)) {
    const clean = tok.trim().replace(/^["']+|["']+$/g, '');
    if (looksLikeApiKeyToken(clean, true)) {
      set.add(clean);
    }
  }
  return [...set];
}

function classifyFailure(
  httpStatus: number | null,
  category: string | null,
  detail: string | null,
): KeyCheckStatus {
  const text = (detail ?? '').toLowerCase();
  if (
    httpStatus === 402 ||
    category === 'quota' ||
    /(quota|insufficient|balance|credit|billing|arrears|余额|额度)/i.test(text)
  ) {
    return 'quota';
  }
  if (
    httpStatus === 429 ||
    category === 'rateLimit' ||
    /rate.?limit/i.test(text)
  ) {
    return 'rateLimited';
  }
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    category === 'auth' ||
    /(401|403|unauthorized|invalid.*key|authentication|鉴权|无效)/i.test(text)
  ) {
    return 'invalid';
  }
  return 'error';
}

export function KeyPoolPanel({
  open,
  onOpenChange,
  baseUrl,
  rawUrlMode,
  protocol,
  vendorHint,
  apiKeys,
  activeKeyIndex,
  onSelectActiveKey,
  onUpdateKeys,
  availableModels,
  concurrency,
}: KeyPoolPanelProps) {
  const { t, i18n } = useTranslation();
  const [mode, setMode] = useState<'ping' | 'zeroCost'>('ping');
  const [benchmarkModel, setBenchmarkModel] = useState<string>('auto');
  const [collapsedMatrix, setCollapsedMatrix] = useState(false);
  const [showAppend, setShowAppend] = useState(false);
  const [appendDraft, setAppendDraft] = useState('');
  const [entries, setEntries] = useState<Record<string, KeyProbeEntry>>({});
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const abortRef = useRef(false);

  // Auto-openappend box if user clicked `+Keys` when there's only 0 or 1 key
  useEffect(() => {
    if (open && apiKeys.length <= 1) {
      setShowAppend(true);
    }
  }, [open, apiKeys.length]);

  const stats = useMemo(() => {
    let valid = 0;
    let invalid = 0;
    let totalUsd = 0;
    let hasFiniteBalance = false;
    let currency: 'USD' | 'CNY' = 'USD';

    for (const k of apiKeys) {
      const e = entries[k];
      if (!e) continue;
      if (e.status === 'active' || e.status === 'reachable') {
        valid += 1;
      } else if (
        e.status === 'invalid' ||
        e.status === 'quota' ||
        e.status === 'error'
      ) {
        invalid += 1;
      }
      if (
        e.balance?.remainingUsd !== null &&
        e.balance?.remainingUsd !== undefined &&
        e.balance.remainingUsd > 0 &&
        e.balance.remainingUsd < UNLIMITED_THRESHOLD
      ) {
        totalUsd += e.balance.remainingUsd;
        hasFiniteBalance = true;
        if (e.balance.currency === 'CNY') currency = 'CNY';
      }
    }

    return {
      valid,
      invalid,
      totalBalanceText: hasFiniteBalance
        ? `${currency === 'CNY' ? '¥' : '$'}${totalUsd.toFixed(2)}`
        : null,
    };
  }, [apiKeys, entries]);

  const validKeys = useMemo(
    () =>
      apiKeys.filter((k) => {
        const st = entries[k]?.status;
        return st === 'active' || st === 'reachable';
      }),
    [apiKeys, entries],
  );

  const deadKeySet = useMemo(
    () =>
      new Set(
        apiKeys.filter((k) => {
          const st = entries[k]?.status;
          return st === 'invalid' || st === 'quota';
        }),
      ),
    [apiKeys, entries],
  );

  // Lightweight-first candidate order for the ping picker; the current
  // selection stays visible even when it ranks below the option cap.
  const benchmarkOptions = useMemo(() => {
    const ranked = benchmarkPickerCandidates(availableModels);
    const top = ranked.slice(0, 25);
    if (
      benchmarkModel !== 'auto' &&
      !top.some((m) => m.id === benchmarkModel)
    ) {
      const selected = ranked.find((m) => m.id === benchmarkModel);
      if (selected) return [...top, selected];
    }
    return top;
  }, [availableModels, benchmarkModel]);

  const probeSingleKey = useCallback(
    async (key: string): Promise<KeyProbeEntry> => {
      const started = performance.now();
      const ipc = getIpc();
      try {
        const det = await ipc.testerDetectEndpoint({
          baseUrl,
          rawUrlMode,
          auth: { kind: 'ephemeral', apiKey: key },
          protocolHint: protocol,
          vendorHint,
          candidateModels: [],
          clientIdentity: getUiPreferences().defaultLabClientIdentity,
        });

        // Check if balance explicitly reports 0 remaining quota
        const exhaustedBalance =
          det.balance?.remainingUsd !== null &&
          det.balance?.remainingUsd !== undefined &&
          det.balance.remainingUsd <= 0 &&
          (det.balance.totalUsd ?? 1) > 0;

        // Check if every protocol failed with 401/403
        const anyVerified = det.protocols.some((p) => p.status === 'verified');
        const authDetail = det.protocols.find((p) => p.detail)?.detail ?? null;
        if (!anyVerified && det.models.length === 0) {
          const cls = classifyFailure(null, null, authDetail);
          if (cls === 'invalid' || cls === 'quota' || cls === 'rateLimited') {
            return {
              status: cls,
              balance: det.balance,
              providerTier: null,
              modelsCount: 0,
              latencyMs: Math.round(performance.now() - started),
              testedModel: null,
              detail: authDetail,
              detectedSnapshot: det,
              probeResult: null,
            };
          }
        }

        if (mode === 'zeroCost') {
          return {
            status: exhaustedBalance
              ? 'quota'
              : anyVerified || det.models.length > 0
                ? 'reachable'
                : 'error',
            balance: det.balance,
            providerTier: null,
            modelsCount: det.models.length,
            latencyMs: Math.round(performance.now() - started),
            testedModel: null,
            detail: authDetail,
            detectedSnapshot: det,
            probeResult: null,
          };
        }

        // Live 1-token ping mode
        const tierProv = detectTierProvider({
          baseUrl: det.normalizedBaseUrl || baseUrl,
          vendorHint: det.vendorHint ?? vendorHint,
          apiKey: key,
        });
        const targetModel =
          benchmarkModel !== 'auto'
            ? benchmarkModel
            : tierProv
              ? pickTierProbeModel(
                  tierProv,
                  det.models.length > 0 ? det.models : availableModels,
                )
              : (pickBenchmarkModel(
                  det.models.length > 0 ? det.models : availableModels,
                ) ??
                det.models.find((m) => !m.skipBatchByDefault)?.id ??
                availableModels.find((m) => !m.skipBatchByDefault)?.id ??
                FALLBACK_PING_MODEL[det.preferredProtocol ?? protocol]);

        const langCode = i18n.language.startsWith('zh') ? 'zh-CN' : 'en';
        const probeOut = await ipc.testerProbeModels({
          baseUrl: det.normalizedBaseUrl || baseUrl,
          rawUrlMode: det.rawUrlMode,
          auth: { kind: 'ephemeral', apiKey: key },
          protocol: det.preferredProtocol ?? protocol,
          models: [targetModel],
          profile: 'ping',
          customPrompt: null,
          concurrency: 1,
          language: langCode,
          activeCapabilities: [],
          clientIdentity: getUiPreferences().defaultLabClientIdentity,
          presetId: null,
          vendorHint: det.vendorHint ?? vendorHint,
          saveHistory: false,
        });

        const first = probeOut.results[0] ?? null;
        const providerTier = first
          ? inferProviderTierFromResult(first, {
              baseUrl: det.normalizedBaseUrl || baseUrl,
              vendorHint: det.vendorHint ?? vendorHint,
              apiKey: key,
            })
          : null;
        if (first && first.status === 'passed') {
          return {
            status: exhaustedBalance ? 'quota' : 'active',
            balance: det.balance,
            providerTier,
            modelsCount: det.models.length,
            latencyMs: first.ttftMs ?? first.totalMs,
            testedModel: targetModel,
            detail: first.replyPreview ?? null,
            detectedSnapshot: det,
            probeResult: first,
          };
        }

        const failureStatus = classifyFailure(
          first?.httpStatus ?? null,
          first?.errorCategory ?? null,
          first?.errorDetail ?? authDetail,
        );
        return {
          status: failureStatus,
          balance: det.balance,
          providerTier,
          modelsCount: det.models.length,
          latencyMs: first?.totalMs ?? Math.round(performance.now() - started),
          testedModel: targetModel,
          detail: first?.errorDetail ?? authDetail,
          detectedSnapshot: det,
          probeResult: first,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          status: classifyFailure(null, null, msg),
          balance: null,
          providerTier: null,
          modelsCount: 0,
          latencyMs: Math.round(performance.now() - started),
          testedModel: null,
          detail: msg,
          detectedSnapshot: null,
          probeResult: null,
        };
      }
    },
    [
      availableModels,
      baseUrl,
      benchmarkModel,
      i18n.language,
      mode,
      protocol,
      rawUrlMode,
      vendorHint,
    ],
  );

  const runPoolProbe = async (targetKeys: string[]) => {
    if (!baseUrl.trim() || targetKeys.length === 0 || running) return;
    abortRef.current = false;
    setRunning(true);
    setProgress({ done: 0, total: targetKeys.length });
    setEntries((prev) => {
      const next = { ...prev };
      for (const k of targetKeys) {
        next[k] = {
          status: 'testing',
          balance: prev[k]?.balance ?? null,
          providerTier: prev[k]?.providerTier ?? null,
          modelsCount: prev[k]?.modelsCount ?? 0,
          latencyMs: null,
          testedModel: null,
          detail: null,
          detectedSnapshot: prev[k]?.detectedSnapshot ?? null,
          probeResult: prev[k]?.probeResult ?? null,
        };
      }
      return next;
    });

    const workers = Math.max(1, Math.min(8, concurrency, targetKeys.length));
    let cursor = 0;
    let completed = 0;

    const workerLoop = async () => {
      while (!abortRef.current) {
        const idx = cursor++;
        if (idx >= targetKeys.length) break;
        const key = targetKeys[idx]!;
        const res = await probeSingleKey(key);
        if (abortRef.current) break;
        completed += 1;
        setEntries((prev) => ({ ...prev, [key]: res }));
        setProgress({ done: completed, total: targetKeys.length });
      }
    };

    await Promise.all(Array.from({ length: workers }, () => workerLoop()));
    setRunning(false);
    setProgress(null);
  };

  const handleStop = () => {
    abortRef.current = true;
    setRunning(false);
    setProgress(null);
  };

  const handleAppendSubmit = () => {
    const masked = detectMaskedKeyTokens(appendDraft);
    if (masked.length > 0) {
      toast.warning(t('keyCopy.maskedKeyDetectedTitle'), {
        description: masked.slice(0, 2).join(', '),
      });
    }
    const extracted = extractBulkKeys(appendDraft);
    if (extracted.length === 0) return;
    const merged = [...new Set([...apiKeys.filter(Boolean), ...extracted])];
    onUpdateKeys(merged, activeKeyIndex);
    setAppendDraft('');
    setShowAppend(false);
  };

  const handleCopyValid = (sep: '\n' | ',') => {
    if (validKeys.length === 0) return;
    void copyTextViaBackend(validKeys.join(sep))
      .then(() =>
        toast.success(
          t('keyPool.copiedValidToast', { count: validKeys.length }),
        ),
      )
      .catch(() => toast.error(t('common.copyFailed')));
  };

  const handlePruneInvalid = () => {
    if (deadKeySet.size === 0) return;
    const removedCount = deadKeySet.size;
    const currentActiveKey = apiKeys[activeKeyIndex];
    const remaining = apiKeys.filter((k) => !deadKeySet.has(k));
    const nextKeys = remaining.length > 0 ? remaining : [''];
    const nextIdx = currentActiveKey
      ? Math.max(0, nextKeys.indexOf(currentActiveKey))
      : 0;
    onUpdateKeys(nextKeys, nextIdx);
    toast.success(t('keyPool.prunedToast', { count: removedCount }));
  };

  const handleCopySummary = () => {
    const langCode: Language = i18n.language.startsWith('zh') ? 'zh-CN' : 'en';
    const lines = [
      `# ${t('keyPool.title')} · ${baseUrl}`,
      t('keyPool.summaryCounts', {
        active: stats.valid,
        failed: stats.invalid,
        total: apiKeys.length,
      }) +
        (stats.totalBalanceText
          ? ` · ${t('keyPool.totalBalance', { amount: stats.totalBalanceText })}`
          : ''),
      '',
      ...apiKeys.map((k, idx) => {
        const e = entries[k];
        const st = t(`keyPool.status.${e?.status ?? 'untested'}`);
        const bal =
          e?.balance?.remainingUsd !== null &&
          e?.balance?.remainingUsd !== undefined
            ? e.balance.remainingUsd >= UNLIMITED_THRESHOLD
              ? '∞'
              : `${e.balance.currency === 'CNY' ? '¥' : '$'}${e.balance.remainingUsd.toFixed(2)}`
            : '—';
        const tierPart = e?.providerTier
          ? ` · ${formatProviderTierReportLine(e.providerTier, langCode)}`
          : '';
        const lat = e?.latencyMs != null ? formatLatencyMs(e.latencyMs) : '—';
        return `${idx + 1}. \`${maskApiKey(k)}\` · ${st}${tierPart} · ${bal} · ${lat}`;
      }),
    ];
    void copyTextViaBackend(lines.join('\n'))
      .then(() => toast.success(t('keyPool.copiedSummaryToast')))
      .catch(() => toast.error(t('common.copyFailed')));
  };

  if (!open && apiKeys.length <= 1) return null;

  return (
    <section
      aria-label={t('keyPool.title')}
      className="glass-surface shrink-0 border-b border-border/70 px-4 py-2.5"
    >
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setCollapsedMatrix((v) => !v)}
            className="inline-flex items-center gap-1.5 text-[12px] font-semibold tracking-tight text-foreground hover:text-primary"
          >
            <Layers className="h-3.5 w-3.5 text-primary" aria-hidden />
            <span>{t('keyPool.title')}</span>
            <span className="rounded-full bg-primary/12 px-2 py-px font-mono text-[10.5px] font-medium text-primary">
              {t('keyPool.badgeCount', {
                count: apiKeys.filter(Boolean).length,
              })}
            </span>
            {collapsedMatrix ? (
              <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
            ) : (
              <ChevronUp className="h-3.5 w-3.5 text-muted-foreground" />
            )}
          </button>

          {(stats.valid > 0 || stats.invalid > 0) && (
            <span className="tabular text-[11px] text-muted-foreground">
              {t('keyPool.summaryCounts', {
                active: stats.valid,
                failed: stats.invalid,
                total: apiKeys.filter(Boolean).length,
              })}
            </span>
          )}

          {stats.totalBalanceText && (
            <span className="tabular inline-flex items-center gap-1 rounded-full border border-status-active/25 bg-status-active/10 px-2 py-px font-mono text-[10.5px] font-medium text-status-active">
              <Coins className="h-3 w-3" />
              {t('keyPool.totalBalance', { amount: stats.totalBalanceText })}
            </span>
          )}
        </div>

        {/* Mode toggle + Benchmark model + Batch Actions */}
        <div className="flex flex-wrap items-center gap-1.5">
          <div role="tablist" className="seg-track">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'ping'}
                  data-active={mode === 'ping'}
                  onClick={() => setMode('ping')}
                  className="seg-item px-2.5 text-[11px]"
                >
                  <Zap className="h-3 w-3 text-primary" />
                  <span>{t('keyPool.modePing')}</span>
                </button>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                className="max-w-[260px] text-[11px]"
              >
                {t('keyPool.modePingHint')}
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'zeroCost'}
                  data-active={mode === 'zeroCost'}
                  onClick={() => setMode('zeroCost')}
                  className="seg-item px-2.5 text-[11px]"
                >
                  <ShieldCheck className="h-3 w-3 text-muted-foreground" />
                  <span>{t('keyPool.modeZeroCost')}</span>
                </button>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                className="max-w-[260px] text-[11px]"
              >
                {t('keyPool.modeZeroCostHint')}
              </TooltipContent>
            </Tooltip>
          </div>

          {mode === 'ping' && availableModels.length > 0 && (
            <Tooltip>
              <TooltipTrigger asChild>
                <select
                  value={benchmarkModel}
                  onChange={(e) => setBenchmarkModel(e.target.value)}
                  aria-label={t('keyPool.benchmarkModel')}
                  className="h-7 max-w-[160px] truncate rounded-md border border-border bg-background/80 px-2 font-mono text-[11px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="auto">{t('keyPool.benchmarkAuto')}</option>
                  {benchmarkOptions.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id}
                    </option>
                  ))}
                </select>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                className="max-w-[280px] text-[11px]"
              >
                {t('keyPool.benchmarkHint')}
              </TooltipContent>
            </Tooltip>
          )}

          {running ? (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              className="h-7 gap-1 px-2.5 text-[11.5px]"
              onClick={handleStop}
            >
              <Square className="h-3 w-3 fill-current" />
              <span>
                {t('keyPool.stop', {
                  done: progress?.done ?? 0,
                  total: progress?.total ?? apiKeys.length,
                })}
              </span>
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={!baseUrl.trim() || apiKeys.filter(Boolean).length === 0}
              className="h-7 gap-1 px-2.5 text-[11.5px]"
              onClick={() => void runPoolProbe(apiKeys.filter(Boolean))}
            >
              <Play className="h-3 w-3 fill-current" />
              <span>
                {t('keyPool.runAll', { count: apiKeys.filter(Boolean).length })}
              </span>
            </Button>
          )}

          {validKeys.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 px-2.5 text-[11.5px] text-status-active"
                >
                  <Copy className="h-3 w-3" />
                  <span>
                    {t('keyPool.copyValid', { count: validKeys.length })}
                  </span>
                  <ChevronDown className="h-3 w-3 opacity-65" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem
                  onSelect={() => handleCopyValid('\n')}
                  className="text-[12px]"
                >
                  {t('keyPool.copyNewline')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => handleCopyValid(',')}
                  className="text-[12px]"
                >
                  {t('keyPool.copyComma')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {deadKeySet.size > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handlePruneInvalid}
              className="h-7 gap-1 px-2 text-[11.5px] text-status-dead hover:bg-status-dead/10"
            >
              <FilterX className="h-3 w-3" />
              <span>
                {t('keyPool.pruneInvalid', { count: deadKeySet.size })}
              </span>
            </Button>
          )}

          {(stats.valid > 0 || stats.invalid > 0) && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleCopySummary}
              className="h-7 gap-1 px-2 text-[11.5px]"
            >
              <FileText className="h-3 w-3" />
              <span className="hidden lg:inline">
                {t('keyPool.copySummary')}
              </span>
            </Button>
          )}

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setCollapsedMatrix(false);
              setShowAppend((v) => !v);
            }}
            className="h-7 gap-1 px-2 text-[11.5px]"
          >
            <Plus className="h-3 w-3" />
            <span>{t('keyPool.addKeys')}</span>
          </Button>

          {apiKeys.length <= 1 && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => onOpenChange(false)}
              className="h-6 w-6 text-muted-foreground"
              aria-label={t('common.close')}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </div>

      {/* Live progress bar */}
      {running && progress && progress.total > 0 && (
        <div className="mt-2 h-[2px] w-full overflow-hidden rounded-full bg-primary/15">
          <div
            style={{
              width: `${Math.max(8, Math.round((progress.done / progress.total) * 100))}%`,
            }}
            className="h-full bg-primary transition-[width] duration-200"
          />
        </div>
      )}

      {/* Inline Append Keys Box */}
      {showAppend && !collapsedMatrix && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-border/80 bg-background/70 p-2">
          <textarea
            rows={2}
            value={appendDraft}
            onChange={(e) => setAppendDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                handleAppendSubmit();
              }
            }}
            placeholder={t('keyPool.addKeysPlaceholder')}
            className="min-w-[240px] flex-1 resize-none bg-transparent px-2 py-1 font-mono text-[11.5px] text-foreground placeholder:font-sans placeholder:text-muted-foreground/70 focus:outline-none"
            autoFocus
          />
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              disabled={!appendDraft.trim()}
              onClick={handleAppendSubmit}
              className="h-7 px-3 text-[11.5px]"
            >
              {t('keyPool.appendBtn')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowAppend(false)}
              className="h-7 px-2 text-[11.5px]"
            >
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      )}

      {/* Key Matrix Grid */}
      {!collapsedMatrix && apiKeys.filter(Boolean).length > 0 && (
        <div className="mt-2.5 grid max-h-[188px] grid-cols-1 gap-1.5 overflow-y-auto pr-0.5 md:grid-cols-2 xl:grid-cols-3">
          {apiKeys.map((key, idx) => {
            if (!key.trim()) return null;
            const entry = entries[key];
            const status: KeyCheckStatus = entry?.status ?? 'untested';
            const isSelected = idx === activeKeyIndex;
            const bal = entry?.balance;
            const balanceLabel =
              bal?.remainingUsd !== null && bal?.remainingUsd !== undefined
                ? bal.remainingUsd >= UNLIMITED_THRESHOLD
                  ? '∞'
                  : `${bal.currency === 'CNY' ? '¥' : '$'}${bal.remainingUsd.toFixed(2)}`
                : null;

            return (
              <div
                key={`${idx}-${key.slice(0, 8)}`}
                onClick={(e) => {
                  if (
                    e.target instanceof HTMLElement &&
                    e.target.closest('button')
                  ) {
                    return;
                  }
                  onSelectActiveKey(
                    idx,
                    entry?.detectedSnapshot,
                    entry?.probeResult,
                  );
                }}
                className={cn(
                  'group flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[11.5px] transition-all',
                  isSelected
                    ? 'border-primary/45 bg-primary/[0.08] shadow-soft'
                    : 'border-border/75 bg-card/75 hover:border-primary/30 hover:bg-accent/40',
                )}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="tabular flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-md bg-foreground/[0.06] px-1 font-mono text-[10px] font-semibold text-muted-foreground">
                    #{idx + 1}
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <KeyRound className="h-3 w-3 shrink-0 text-muted-foreground" />
                      <code className="truncate font-mono text-[11.5px] font-medium text-foreground">
                        {maskApiKey(key)}
                      </code>
                      {isSelected && (
                        <span className="shrink-0 rounded-full bg-primary/15 px-1.5 py-px text-[9.5px] font-medium text-primary">
                          {t('keyPool.activeInUse')}
                        </span>
                      )}
                    </div>

                    <div className="tabular mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px]">
                      {status === 'testing' ? (
                        <span className="inline-flex items-center gap-1 text-primary">
                          <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          {t('keyPool.status.testing')}
                        </span>
                      ) : status === 'active' || status === 'reachable' ? (
                        <span className="inline-flex items-center gap-1 font-medium text-status-active">
                          <CheckCircle2 className="h-2.5 w-2.5" />
                          {t(`keyPool.status.${status}`)}
                        </span>
                      ) : status === 'untested' ? (
                        <span className="text-muted-foreground/75">
                          {t('keyPool.status.untested')}
                        </span>
                      ) : (
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 font-medium',
                            status === 'quota' || status === 'rateLimited'
                              ? 'text-status-cooling'
                              : 'text-status-dead',
                          )}
                          title={entry?.detail ?? undefined}
                        >
                          {status === 'quota' || status === 'rateLimited' ? (
                            <AlertTriangle className="h-2.5 w-2.5" />
                          ) : (
                            <XCircle className="h-2.5 w-2.5" />
                          )}
                          {t(`keyPool.status.${status}`)}
                        </span>
                      )}

                      {entry?.providerTier && (
                        <ProviderTierBadge
                          info={entry.providerTier}
                          size="sm"
                        />
                      )}
                      {balanceLabel && (
                        <span className="font-mono font-medium text-status-active">
                          · {balanceLabel}
                        </span>
                      )}
                      {entry?.latencyMs != null && (
                        <span className="font-mono text-muted-foreground">
                          · {formatLatencyMs(entry.latencyMs)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Per-key quick actions */}
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    disabled={running}
                    title={t('lab.models.testOne')}
                    onClick={() => void runPoolProbe([key])}
                    className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-primary disabled:opacity-40"
                  >
                    <Play className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    title={t('keyCopy.copyFullKey')}
                    aria-label={t('keyCopy.copyFullKey')}
                    onClick={() => {
                      void copyFullKeyViaBackend(
                        { kind: 'ephemeral', apiKey: key },
                        maskApiKey(key),
                      )
                        .then(() => toast.success(t('keyCopy.copiedFullKey')))
                        .catch(() => toast.error(t('common.copyFailed')));
                    }}
                    className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground"
                  >
                    <Copy className="h-3 w-3" />
                  </button>
                  {apiKeys.length > 1 && (
                    <button
                      type="button"
                      title={t('common.delete')}
                      onClick={() => {
                        const next = apiKeys.filter((_, i) => i !== idx);
                        const nextActive =
                          idx < activeKeyIndex
                            ? activeKeyIndex - 1
                            : Math.min(activeKeyIndex, next.length - 1);
                        onUpdateKeys(next, nextActive);
                      }}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground opacity-65 transition-colors hover:bg-status-dead/10 hover:text-status-dead hover:opacity-100"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                  {isSelected && (
                    <Check
                      className="ml-0.5 h-3.5 w-3.5 shrink-0 text-primary"
                      aria-hidden
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

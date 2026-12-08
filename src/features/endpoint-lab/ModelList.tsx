import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Claude, DeepSeek, Gemini, Ollama, OpenAI } from '@lobehub/icons';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  ArrowUpDown,
  Check,
  CheckCircle2,
  Cpu,
  KeyRound,
  Loader2,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  Repeat2,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  X,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { getIpc } from '@/lib/ipc';
import type {
  CapabilityBadge,
  CapabilityKey,
  CatalogModel,
  DiscoveredModel,
  ModelsCatalogRecommendations,
  ProbeModelResult,
  ProbeProfile,
  ProtocolKind,
} from '@/lib/ipc/types';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { CapabilityIcon, CapabilityIconBadge } from './CapabilityIcon';
import {
  catalogModelToCapabilities,
  formatContextWindow,
  formatModelCost,
} from './catalogUtils';
import { ModelAutocompleteInput } from './ModelAutocompleteInput';
import {
  capabilityLabelKey,
  DEEP_PROBE_CAPABILITIES,
  errorCategoryLabelKey,
  formatLatencyMs,
  protocolShortLabelKey,
  type DeepProbeCapability,
  type ModelFilterChip,
} from './types';

interface ModelListProps {
  models: DiscoveredModel[];
  manualModelIds: Set<string>;
  results: Record<string, ProbeModelResult>;
  runningModels: Set<string>;
  selectedModels: Set<string>;
  onToggleModel: (modelId: string) => void;
  onSelectModels: (ids: string[]) => void;

  effectiveProtocol: ProtocolKind;
  baseUrl?: string;
  vendorHint?: string | null;
  needsKeyHint: boolean;
  onFocusApiKey: () => void;
  onAddManualModels: (ids: string[], autoProbe: boolean) => void;
  onRemoveManualModel: (modelId: string) => void;

  profile: ProbeProfile;
  onProfileChange: (profile: ProbeProfile) => void;
  deepCapabilities: DeepProbeCapability[];
  onToggleDeepCapability: (cap: DeepProbeCapability) => void;
  customPrompt: string;
  onCustomPromptChange: (value: string) => void;

  concurrency: number;
  onConcurrencyChange: (value: number) => void;

  isProbing: boolean;
  progress: { completed: number; total: number } | null;
  onRunSelected: () => void;
  onRunSingle: (modelId: string) => void;
  onRetryWithProtocol: (modelId: string, protocol: ProtocolKind) => void;
  onCancelProbe: () => void;
  onInspectModel: (modelId: string, tab: 'playground' | 'inspect') => void;
  inspectedModelId?: string | null;
  onVisibleModelsChange?: (modelIds: string[]) => void;
}

const FILTER_CHIPS: readonly ModelFilterChip[] = [
  'all',
  'passed',
  'failed',
  'vision',
  'tools',
  'reasoning',
  'files',
  'untested',
];

const PROBE_PROFILES: readonly ProbeProfile[] = [
  'identity',
  'ping',
  'deep',
  'custom',
];

/** Instant first-frame fallback before `testerModelsCatalogRecommend` resolves. */
const FALLBACK_QUICK_MODELS_BY_PROTOCOL: Record<
  ProtocolKind,
  readonly string[]
> = {
  anthropicMessages: [
    'claude-fable-5-2',
    'claude-haiku-5-5',
    'claude-sonnet-5-5',
    'claude-opus-5-5',
  ],
  openaiChat: [
    'gpt-6.2-astra',
    'gpt-6.2-sol',
    'claude-sonnet-5-5',
    'gemini-4-neon',
    'deepseek-flash',
  ],
  openaiResponses: [
    'gpt-6.2-astra',
    'gpt-6.2-sol',
    'gpt-6.1-terra',
    'gpt-6-luna',
  ],
  geminiNative: [
    'gemini-4-neon',
    'gemini-4-hydrogen',
    'gemini-4-carbon',
    'gemini-3.8-flash',
  ],
};

function parseManualModelIds(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\s,，;；]+/)) {
    const cleaned = part.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

function ModelFamilyIcon({ modelId }: { modelId: string }) {
  const lower = modelId.toLowerCase();
  if (lower.includes('claude') || lower.includes('anthropic')) {
    return <Claude.Color size={14} />;
  }
  if (lower.includes('gemini') || lower.includes('gemma')) {
    return <Gemini.Color size={14} />;
  }
  if (lower.includes('deepseek')) {
    return <DeepSeek.Color size={14} />;
  }
  if (
    lower.includes('gpt') ||
    lower.includes('codex') ||
    /^o[134]/.test(lower)
  ) {
    return <OpenAI size={14} />;
  }
  if (lower.includes('qwen') || lower.includes('llama')) {
    return <Ollama size={14} />;
  }
  return <Cpu className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />;
}

function mergeCapabilityBadges(
  model: DiscoveredModel,
  result?: ProbeModelResult,
): CapabilityBadge[] {
  const map = new Map<CapabilityKey, CapabilityBadge>();
  for (const b of model.capabilities) {
    map.set(b.capability, b);
  }
  if (result) {
    for (const probe of result.activeProbes) {
      map.set(probe.capability, {
        capability: probe.capability,
        source: probe.passed ? 'verified' : 'failed',
        detail: probe.detail,
      });
    }
  }
  return [...map.values()];
}

const MODEL_ROW_ESTIMATE = 49;

interface ModelRowHandlers {
  onToggleModel: (modelId: string) => void;
  onRunSingle: (modelId: string) => void;
  onRetryWithProtocol: (modelId: string, protocol: ProtocolKind) => void;
  onInspectModel: (modelId: string, tab: 'playground' | 'inspect') => void;
  onRemoveManualModel: (modelId: string) => void;
  copyModelId: (modelId: string) => void;
}

interface ModelRowProps {
  model: DiscoveredModel;
  result: ProbeModelResult | undefined;
  isRunning: boolean;
  checked: boolean;
  isManual: boolean;
  isCopied: boolean;
  isInspected: boolean;
  /** True while any probe run is active: no new run may be started. */
  runDisabled: boolean;
  handlers: ModelRowHandlers;
}

const ModelRow = memo(function ModelRow({
  model,
  result,
  isRunning,
  checked,
  isManual,
  isCopied,
  isInspected,
  runDisabled,
  handlers,
}: ModelRowProps) {
  const { t } = useTranslation();
  const {
    onToggleModel,
    onRunSingle,
    onRetryWithProtocol,
    onInspectModel,
    onRemoveManualModel,
    copyModelId,
  } = handlers;
  const badges = useMemo(
    () => mergeCapabilityBadges(model, result),
    [model, result],
  );

  return (
    <div
      onClick={(e) => {
        if (
          e.target instanceof HTMLElement &&
          e.target.closest('button, input, a, [role="checkbox"]')
        ) {
          return;
        }
        onInspectModel(model.id, result ? 'inspect' : 'playground');
      }}
      className={cn(
        'model-row-density row-hover group flex cursor-pointer items-center gap-x-3 gap-y-1.5 border-b border-border/55 px-4 py-2 text-[12px] transition-colors',
        isInspected
          ? 'bg-primary/[0.09] shadow-[inset_2px_0_0_hsl(var(--primary))]'
          : result?.status === 'passed'
            ? 'bg-status-active/[0.025]'
            : result?.status === 'failed'
              ? 'bg-status-dead/[0.025]'
              : '',
      )}
    >
      {/* Col 1: Checkbox + Icon + Model ID (single clean line) */}
      <div className="flex min-w-[150px] max-w-[260px] flex-[1.1] items-center gap-2">
        <Checkbox
          checked={checked}
          onCheckedChange={() => onToggleModel(model.id)}
          aria-label={t('lab.models.selectModelAria', {
            model: model.id,
          })}
        />
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border bg-[hsl(var(--surface-subtle))]">
          <ModelFamilyIcon modelId={model.id} />
        </span>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <button
            type="button"
            onClick={() => copyModelId(model.id)}
            title={t('lab.models.clickToCopy')}
            className="truncate rounded font-mono text-[12px] font-medium text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {model.id}
          </button>
          {isCopied && (
            <Check className="h-3 w-3 shrink-0 text-status-active" />
          )}
          {isManual && (
            <span className="shrink-0 rounded bg-primary/12 px-1 py-[1px] text-[9.5px] font-medium text-primary">
              {t('lab.models.manualBadge')}
            </span>
          )}
          {model.skipBatchByDefault && (
            <span className="shrink-0 rounded bg-foreground/[0.06] px-1 py-0.5 text-[9.5px] font-medium text-muted-foreground">
              {t('lab.models.skippedBatch')}
            </span>
          )}
        </div>
      </div>

      {/* Col 2: Compact Vector Capability Icons (auto-hidden when center pane < 600px) */}
      <div className="matrix-col-caps w-[132px] shrink-0 items-center gap-1">
        {badges.map((badge) => (
          <CapabilityIconBadge key={badge.capability} badge={badge} />
        ))}
      </div>

      {/* Col 3: Telemetry / Reply Preview / Error Diagnosis */}
      <div className="min-w-0 flex-[1.45]">
        {isRunning ? (
          <div className="flex items-center gap-1.5 text-[11.5px] text-primary">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>{t('lab.models.probing')}</span>
          </div>
        ) : result ? (
          result.status === 'passed' ? (
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-status-active/25 bg-status-active/10 px-1.5 py-px font-medium text-status-active">
                  <CheckCircle2 className="h-3 w-3" />
                  {t('lab.models.passed')}
                </span>
                <span
                  className={cn(
                    'tabular shrink-0 whitespace-nowrap rounded border border-border/70 bg-muted/40 px-1.5 py-px font-mono text-[10.5px]',
                    result.ttftMs !== null && result.ttftMs <= 600
                      ? 'text-status-active'
                      : result.ttftMs !== null && result.ttftMs >= 2200
                        ? 'text-status-cooling'
                        : 'text-muted-foreground',
                  )}
                >
                  TTFT {formatLatencyMs(result.ttftMs)}
                </span>
                <span className="tabular shrink-0 whitespace-nowrap font-mono text-[10.5px] text-muted-foreground">
                  {formatLatencyMs(result.totalMs)}
                </span>
                {result.tokensPerSec !== null && (
                  <span className="tabular shrink-0 whitespace-nowrap rounded border border-border/70 bg-background px-1.5 py-px font-mono text-[10.5px] font-medium text-foreground/90">
                    {result.tokensPerSec.toFixed(1)} tok/s
                  </span>
                )}
                {result.modelMismatch && result.returnedModel && (
                  <span className="inline-flex max-w-full items-center gap-1 truncate rounded border border-status-cooling/30 bg-status-cooling/12 px-1.5 py-px text-[10.5px] font-medium text-status-cooling">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    <span className="truncate">
                      {t('lab.models.returnedModelMismatch', {
                        model: result.returnedModel,
                      })}
                    </span>
                  </span>
                )}
                {result.repetitionWarning && (
                  <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-status-cooling/30 bg-status-cooling/12 px-1.5 py-px text-[10.5px] font-medium text-status-cooling">
                    <Repeat2 className="h-3 w-3" />
                    {t('lab.models.repetitionWarning')}
                  </span>
                )}
              </div>
              {result.replyPreview && (
                <p className="truncate text-[11.5px] text-muted-foreground">
                  {result.replyPreview}
                </p>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex items-center gap-1 rounded border border-status-dead/25 bg-status-dead/10 px-1.5 py-px text-[11px] font-medium text-status-dead">
                    <XCircle className="h-3 w-3 shrink-0" />
                    {result.httpStatus ? `${result.httpStatus} · ` : ''}
                    {result.errorCategory
                      ? t(errorCategoryLabelKey(result.errorCategory))
                      : t('lab.models.failed')}
                  </span>
                </TooltipTrigger>
                {result.errorDetail && (
                  <TooltipContent
                    side="bottom"
                    className="max-w-sm break-words font-mono text-[11px]"
                  >
                    {result.errorDetail}
                  </TooltipContent>
                )}
              </Tooltip>

              {result.suggestedProtocol && (
                <button
                  type="button"
                  disabled={runDisabled}
                  onClick={() =>
                    onRetryWithProtocol(model.id, result.suggestedProtocol!)
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-primary/35 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/20 disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ArrowRightLeft className="h-3 w-3" />
                  {t('lab.models.retryWithProtocol', {
                    protocol: t(
                      protocolShortLabelKey(result.suggestedProtocol),
                    ),
                  })}
                </button>
              )}

              {result.errorDetail && !result.suggestedProtocol && (
                <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                  {result.errorDetail}
                </span>
              )}
            </div>
          )
        ) : (
          <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground/60">
            <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/30" />
            {t('lab.models.untested')}
          </span>
        )}
      </div>

      {/* Col 4: Quick actions */}
      <div className="flex shrink-0 items-center gap-0.5 opacity-80 transition-opacity group-hover:opacity-100">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={isRunning || runDisabled}
          onClick={() => onRunSingle(model.id)}
          className="h-6 gap-1 px-1.5 text-[11px]"
          title={t('lab.models.testOne')}
          aria-label={t('lab.models.testOne')}
        >
          <Play className="h-3 w-3 shrink-0" />
          <span className="matrix-action-label">{t('lab.models.testOne')}</span>
        </Button>
        <Button
          type="button"
          variant={isInspected ? 'secondary' : 'ghost'}
          size="xs"
          onClick={() =>
            onInspectModel(model.id, result ? 'inspect' : 'playground')
          }
          className={cn(
            'h-6 gap-1 px-1.5 text-[11px]',
            isInspected && 'text-primary',
          )}
          title={t('lab.models.chatInspect')}
          aria-label={t('lab.models.chatInspect')}
        >
          <MessageSquare className="h-3 w-3 shrink-0" />
          <span className="matrix-action-label">
            {t('lab.models.chatInspect')}
          </span>
        </Button>
        {isManual && (
          <button
            type="button"
            onClick={() => onRemoveManualModel(model.id)}
            aria-label={t('lab.models.removeManual')}
            title={t('lab.models.removeManual')}
            className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground/70 opacity-0 transition-all hover:bg-foreground/[0.08] hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>
  );
});

export function ModelList({
  models,
  manualModelIds,
  results,
  runningModels,
  selectedModels,
  onToggleModel,
  onSelectModels,
  effectiveProtocol,
  baseUrl,
  vendorHint,
  needsKeyHint,
  onFocusApiKey,
  onAddManualModels,
  onRemoveManualModel,
  profile,
  onProfileChange,
  deepCapabilities,
  onToggleDeepCapability,
  customPrompt,
  onCustomPromptChange,
  concurrency,
  onConcurrencyChange,
  isProbing,
  progress,
  onRunSelected,
  onRunSingle,
  onRetryWithProtocol,
  onCancelProbe,
  onInspectModel,
  inspectedModelId = null,
  onVisibleModelsChange,
}: ModelListProps) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [chip, setChip] = useState<ModelFilterChip>('all');
  const [sortKey, setSortKey] = useState<
    'default' | 'name' | 'status' | 'ttft' | 'tps'
  >('default');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [manualDraft, setManualDraft] = useState('');
  const [showInlineAdd, setShowInlineAdd] = useState(false);
  const [catalogRec, setCatalogRec] =
    useState<ModelsCatalogRecommendations | null>(null);
  const [refreshingCatalog, setRefreshingCatalog] = useState(false);

  const loadRecommendations = useCallback(() => {
    let cancelled = false;
    void getIpc()
      .testerModelsCatalogRecommend({
        baseUrl: baseUrl || null,
        vendorHint: vendorHint || null,
        protocol: effectiveProtocol,
        limit: 5,
      })
      .then((res) => {
        if (!cancelled) setCatalogRec(res);
      })
      .catch(() => {
        // Keep fallback chips if IPC isn't available in isolated unit tests.
      });
    return () => {
      cancelled = true;
    };
  }, [baseUrl, vendorHint, effectiveProtocol]);

  useEffect(() => loadRecommendations(), [loadRecommendations]);

  const handleRefreshCatalog = async () => {
    if (refreshingCatalog) return;
    setRefreshingCatalog(true);
    try {
      const meta = await getIpc().testerModelsCatalogRefresh({ force: true });
      toast.success(
        t('lab.models.catalogRefreshedToast', { count: meta.modelCount }),
      );
      loadRecommendations();
    } catch {
      toast.warning(t('lab.models.catalogRefreshFailed'));
    } finally {
      setRefreshingCatalog(false);
    }
  };

  const existingModelIds = useMemo(
    () => new Set(models.map((m) => m.id)),
    [models],
  );

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase();
    const base = models.filter((model) => {
      if (q && !model.id.toLowerCase().includes(q)) return false;
      const res = results[model.id];
      switch (chip) {
        case 'all':
          return true;
        case 'passed':
          return res?.status === 'passed';
        case 'failed':
          return res?.status === 'failed';
        case 'untested':
          return res === undefined;
        case 'vision':
        case 'tools':
        case 'reasoning':
        case 'files': {
          const merged = mergeCapabilityBadges(model, res);
          return merged.some(
            (b) => b.capability === chip && b.source !== 'failed',
          );
        }
      }
    });

    if (sortKey === 'default') return base;

    const dir = sortDir === 'asc' ? 1 : -1;
    return [...base].sort((a, b) => {
      const ra = results[a.id];
      const rb = results[b.id];
      if (sortKey === 'name') {
        return a.id.localeCompare(b.id) * dir;
      }
      if (sortKey === 'status') {
        const rank = (r: ProbeModelResult | undefined) =>
          r?.status === 'passed' ? 0 : r?.status === 'failed' ? 1 : 2;
        const diff = rank(ra) - rank(rb);
        return diff !== 0 ? diff * dir : a.id.localeCompare(b.id);
      }
      if (sortKey === 'ttft') {
        const va = ra?.ttftMs ?? null;
        const vb = rb?.ttftMs ?? null;
        if (va === null && vb === null) return a.id.localeCompare(b.id);
        if (va === null) return 1;
        if (vb === null) return -1;
        return (va - vb) * dir;
      }
      // tps
      const va = ra?.tokensPerSec ?? null;
      const vb = rb?.tokensPerSec ?? null;
      if (va === null && vb === null) return a.id.localeCompare(b.id);
      if (va === null) return 1;
      if (vb === null) return -1;
      return (va - vb) * dir;
    });
  }, [models, results, search, chip, sortKey, sortDir]);

  const toggleSort = (next: 'name' | 'status' | 'ttft' | 'tps') => {
    if (sortKey !== next) {
      setSortKey(next);
      setSortDir(next === 'tps' ? 'desc' : 'asc');
      return;
    }
    const defaultFirst = next === 'tps' ? 'desc' : 'asc';
    if (sortDir === defaultFirst) {
      setSortDir(defaultFirst === 'asc' ? 'desc' : 'asc');
    } else {
      setSortKey('default');
      setSortDir('asc');
    }
  };

  useEffect(() => {
    onVisibleModelsChange?.(filteredModels.map((m) => m.id));
  }, [filteredModels, onVisibleModelsChange]);

  const counts = useMemo(() => {
    let passed = 0;
    let failed = 0;
    for (const m of models) {
      const r = results[m.id];
      if (r?.status === 'passed') passed += 1;
      else if (r?.status === 'failed') failed += 1;
    }
    return { total: models.length, passed, failed };
  }, [models, results]);

  const selectTop5 = () => {
    const eligible = filteredModels
      .filter((m) => !m.skipBatchByDefault)
      .slice(0, 5)
      .map((m) => m.id);
    onSelectModels(eligible);
  };

  const selectAllFiltered = () => {
    const eligible = filteredModels
      .filter((m) => !m.skipBatchByDefault)
      .map((m) => m.id);
    onSelectModels(eligible);
  };

  const submitManualModels = (autoProbe: boolean) => {
    const ids = parseManualModelIds(manualDraft);
    if (ids.length === 0) return;
    onAddManualModels(ids, autoProbe);
    setManualDraft('');
    setShowInlineAdd(false);
  };

  const copyModelId = (modelId: string) => {
    void navigator.clipboard
      ?.writeText(modelId)
      .then(() => {
        setCopiedId(modelId);
        toast.success(t('lab.models.copiedId', { model: modelId }));
        window.setTimeout(() => {
          setCopiedId((cur) => (cur === modelId ? null : cur));
        }, 1200);
      })
      .catch(() => {});
  };

  // Rows are memoized; give them one stable handler object that always calls
  // the latest props, so parent re-renders (inline callbacks) and probe ticks
  // only re-render the rows whose own data changed.
  const latest = {
    onToggleModel,
    onRunSingle,
    onRetryWithProtocol,
    onInspectModel,
    onRemoveManualModel,
    copyModelId,
  };
  const latestRef = useRef(latest);
  latestRef.current = latest;
  const rowHandlers = useMemo<ModelRowHandlers>(
    () => ({
      onToggleModel: (id) => latestRef.current.onToggleModel(id),
      onRunSingle: (id) => latestRef.current.onRunSingle(id),
      onRetryWithProtocol: (id, protocol) =>
        latestRef.current.onRetryWithProtocol(id, protocol),
      onInspectModel: (id, tab) => latestRef.current.onInspectModel(id, tab),
      onRemoveManualModel: (id) => latestRef.current.onRemoveManualModel(id),
      copyModelId: (id) => latestRef.current.copyModelId(id),
    }),
    [],
  );

  const scrollParentRef = useRef<HTMLDivElement>(null);
  const rowVirtualizer = useVirtualizer({
    count: filteredModels.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => MODEL_ROW_ESTIMATE,
    getItemKey: (index) => filteredModels[index]?.id ?? index,
    overscan: 10,
    initialRect: { width: 1000, height: 600 },
  });
  const virtualItems = rowVirtualizer.getVirtualItems();
  // jsdom / first paint before the scroll element is measured: fall back to
  // a bounded slice laid out at estimated offsets.
  const renderedRows =
    virtualItems.length > 0
      ? virtualItems
      : filteredModels.slice(0, 40).map((_, index) => ({
          index,
          start: index * MODEL_ROW_ESTIMATE,
        }));
  const totalSize =
    virtualItems.length > 0
      ? rowVirtualizer.getTotalSize()
      : renderedRows.length * MODEL_ROW_ESTIMATE;

  const recommendedModels: CatalogModel[] = useMemo(() => {
    if (catalogRec && catalogRec.models.length > 0) {
      return catalogRec.models;
    }
    return FALLBACK_QUICK_MODELS_BY_PROTOCOL[effectiveProtocol].map((id) => ({
      id,
      name: id,
      providerId: '',
      providerName: '',
      reasoning: false,
      toolCall: false,
      structuredOutput: false,
      attachment: false,
      vision: false,
      pdf: false,
      textOutput: true,
      nonTextOutput: false,
    }));
  }, [catalogRec, effectiveProtocol]);
  const hasModels = models.length > 0;

  return (
    <div className="model-matrix-container flex min-h-0 flex-1 flex-col overflow-hidden bg-transparent">
      {/* Toolbar Row 1: Probe mode + Concurrency + Run/Stop */}
      <div className="glass-surface flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border/60 px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label={t('lab.profile.aria')}
            className="seg-track"
          >
            {PROBE_PROFILES.map((p) => {
              const active = profile === p;
              return (
                <button
                  key={p}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-active={active}
                  onClick={() => onProfileChange(p)}
                  className="seg-item px-2.5 text-[11.5px]"
                >
                  {t(`lab.profile.${p}`)}
                </button>
              );
            })}
          </div>

          {profile === 'deep' && (
            <div className="flex flex-wrap items-center gap-1.5">
              {DEEP_PROBE_CAPABILITIES.map((cap) => {
                const checked = deepCapabilities.includes(cap);
                return (
                  <label
                    key={cap}
                    className={cn(
                      'inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors select-none',
                      checked
                        ? 'border-primary/40 bg-primary/12 text-primary'
                        : 'border-border bg-background text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={() => onToggleDeepCapability(cap)}
                      className="h-3 w-3"
                    />
                    <span className="inline-flex items-center gap-1">
                      <CapabilityIcon
                        capability={cap}
                        colored={!checked}
                        className="h-3 w-3"
                      />
                      <span>{t(capabilityLabelKey(cap))}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          )}

          {profile === 'custom' && (
            <Input
              value={customPrompt}
              onChange={(e) => onCustomPromptChange(e.target.value)}
              placeholder={t('lab.profile.customPlaceholder')}
              aria-label={t('lab.profile.customPlaceholder')}
              className="h-7 w-56 px-2.5 text-[11.5px]"
            />
          )}
        </div>

        <div className="flex items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
            <SlidersHorizontal className="h-3 w-3" aria-hidden />
            <span className="hidden sm:inline">
              {t('lab.models.concurrency')}
            </span>
            <select
              value={concurrency}
              onChange={(e) => onConcurrencyChange(Number(e.target.value))}
              aria-label={t('lab.models.concurrency')}
              className="h-7 rounded-md border border-border bg-background px-2 font-mono text-[11.5px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>

          {isProbing ? (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              className="h-7 gap-1.5 px-3 text-[12px]"
              onClick={onCancelProbe}
            >
              <Square className="h-3 w-3 fill-current" />
              <span>
                {t('lab.models.stop')}
                {progress ? ` (${progress.completed}/${progress.total})` : ''}
              </span>
            </Button>
          ) : hasModels ? (
            <Button
              type="button"
              size="sm"
              className="h-7 gap-1.5 px-3 text-[12px]"
              disabled={selectedModels.size === 0}
              onClick={onRunSelected}
            >
              <Play className="h-3 w-3 fill-current" />
              <span>
                {t('lab.models.testSelected', { count: selectedModels.size })}
              </span>
            </Button>
          ) : null}
        </div>
      </div>

      {/* Live Batch Probe Hairline Progress Strip */}
      {isProbing && (
        <div
          className="h-[2px] w-full overflow-hidden bg-primary/15"
          aria-hidden
        >
          <div
            style={{
              width:
                progress && progress.total > 0
                  ? `${Math.max(6, Math.round((progress.completed / progress.total) * 100))}%`
                  : '35%',
            }}
            className="h-full bg-primary transition-[width] duration-200 ease-out"
          />
        </div>
      )}

      {/* Toolbar Row 2: Only render search/filter/batch controls when models exist */}
      {hasModels && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-1.5">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <div className="relative min-w-[130px] max-w-[230px] flex-1">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden
                />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('lab.models.searchPlaceholder')}
                  aria-label={t('lab.models.searchPlaceholder')}
                  className="h-7 w-full rounded-md border border-border bg-background pl-8 pr-7 text-[12px] text-foreground placeholder:text-muted-foreground transition-colors focus-visible:border-primary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/20"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    aria-label={t('common.clear')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>

              <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                {FILTER_CHIPS.map((id) => {
                  const active = chip === id;
                  const suffix =
                    id === 'all'
                      ? ` ${counts.total}`
                      : id === 'passed' && counts.passed > 0
                        ? ` ${counts.passed}`
                        : id === 'failed' && counts.failed > 0
                          ? ` ${counts.failed}`
                          : '';
                  const chipCap: CapabilityKey | null =
                    id === 'vision' ||
                    id === 'tools' ||
                    id === 'reasoning' ||
                    id === 'files'
                      ? id
                      : null;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setChip(id)}
                      className={cn(
                        'inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        active
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted/70 text-muted-foreground hover:bg-accent hover:text-foreground',
                      )}
                    >
                      {chipCap && (
                        <CapabilityIcon
                          capability={chipCap}
                          colored={!active}
                          className="h-3 w-3"
                        />
                      )}
                      <span>{t(`lab.filters.${id}`)}</span>
                      {suffix && (
                        <span className="tabular opacity-85">{suffix}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1 text-[11px]">
              <button
                type="button"
                onClick={() => setShowInlineAdd((v) => !v)}
                className={cn(
                  'inline-flex h-6 items-center gap-1 rounded-md border px-2 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  showInlineAdd
                    ? 'border-primary/40 bg-primary/12 text-primary'
                    : 'border-border bg-card text-foreground/85 hover:border-foreground/20',
                )}
              >
                <Plus className="h-3 w-3" />
                {t('lab.models.addManual')}
              </button>
              <button
                type="button"
                onClick={selectTop5}
                className="h-6 rounded-md px-2 font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t('lab.models.selectTop5')}
              </button>
              <button
                type="button"
                onClick={selectAllFiltered}
                className="h-6 rounded-md px-2 font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t('lab.models.selectFiltered')}
              </button>
              {selectedModels.size > 0 && (
                <button
                  type="button"
                  onClick={() => onSelectModels([])}
                  className="h-6 rounded-md px-2 font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {t('common.clear')}
                </button>
              )}
            </div>
          </div>

          {showInlineAdd && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitManualModels(false);
              }}
              className="flex flex-wrap items-center gap-2 border-b border-border bg-primary/[0.04] px-4 py-2"
            >
              <ModelAutocompleteInput
                value={manualDraft}
                onChange={setManualDraft}
                onSubmitProbe={() => submitManualModels(true)}
                baseUrl={baseUrl}
                vendorHint={vendorHint}
                protocol={effectiveProtocol}
                existingModelIds={existingModelIds}
                autoFocus
                placeholder={t('lab.models.manualPlaceholder')}
                ariaLabel={t('lab.models.manualPlaceholder')}
                containerClassName="min-w-[240px]"
                inputClassName="h-7 w-full rounded-md border border-border bg-background px-2.5 font-mono text-[12px] text-foreground placeholder:font-sans placeholder:text-muted-foreground/70 focus-visible:border-primary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/20"
              />
              <Button
                type="submit"
                variant="outline"
                size="sm"
                disabled={!manualDraft.trim()}
                className="h-7 gap-1 px-2.5 text-[11.5px]"
              >
                <Plus className="h-3 w-3" />
                {t('lab.models.addModel')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!manualDraft.trim() || isProbing}
                onClick={() => submitManualModels(true)}
                className="h-7 gap-1 px-2.5 text-[11.5px]"
              >
                <Play className="h-3 w-3 fill-current" />
                {t('lab.models.addAndTest')}
              </Button>
            </form>
          )}

          {/* Precision Column Header & Quick-Sort Band */}
          {filteredModels.length > 0 && (
            <div className="flex shrink-0 select-none items-center gap-x-3 border-b border-border bg-[hsl(var(--surface-subtle))]/75 px-4 py-1 text-[10.5px] font-medium uppercase tracking-wider text-muted-foreground">
              <div className="flex min-w-[150px] max-w-[260px] flex-[1.1] items-center gap-2">
                <Checkbox
                  checked={
                    filteredModels.length > 0 &&
                    filteredModels.every((m) => selectedModels.has(m.id))
                  }
                  onCheckedChange={(checked) => {
                    if (checked) {
                      selectAllFiltered();
                    } else {
                      onSelectModels([]);
                    }
                  }}
                  aria-label={t('lab.models.selectFiltered')}
                />
                <button
                  type="button"
                  onClick={() => toggleSort('name')}
                  data-active={sortKey === 'name'}
                  className="inline-flex items-center gap-1 transition-colors hover:text-foreground data-[active=true]:text-primary"
                >
                  <span>MODEL</span>
                  {sortKey === 'name' ? (
                    sortDir === 'asc' ? (
                      <ArrowUp className="h-2.5 w-2.5" />
                    ) : (
                      <ArrowDown className="h-2.5 w-2.5" />
                    )
                  ) : (
                    <ArrowUpDown className="h-2.5 w-2.5 opacity-40" />
                  )}
                </button>
              </div>

              <div className="matrix-col-caps w-[132px] shrink-0">CAPS</div>

              <div className="flex min-w-0 flex-[1.45] items-center gap-3">
                <button
                  type="button"
                  onClick={() => toggleSort('status')}
                  data-active={sortKey === 'status'}
                  className="inline-flex items-center gap-1 transition-colors hover:text-foreground data-[active=true]:text-primary"
                >
                  <span>STATUS</span>
                  {sortKey === 'status' &&
                    (sortDir === 'asc' ? (
                      <ArrowUp className="h-2.5 w-2.5" />
                    ) : (
                      <ArrowDown className="h-2.5 w-2.5" />
                    ))}
                </button>
                <button
                  type="button"
                  onClick={() => toggleSort('ttft')}
                  data-active={sortKey === 'ttft'}
                  className="inline-flex items-center gap-1 transition-colors hover:text-foreground data-[active=true]:text-primary"
                >
                  <span>TTFT</span>
                  {sortKey === 'ttft' &&
                    (sortDir === 'asc' ? (
                      <ArrowUp className="h-2.5 w-2.5" />
                    ) : (
                      <ArrowDown className="h-2.5 w-2.5" />
                    ))}
                </button>
                <button
                  type="button"
                  onClick={() => toggleSort('tps')}
                  data-active={sortKey === 'tps'}
                  className="inline-flex items-center gap-1 transition-colors hover:text-foreground data-[active=true]:text-primary"
                >
                  <span>TOK/S</span>
                  {sortKey === 'tps' &&
                    (sortDir === 'asc' ? (
                      <ArrowUp className="h-2.5 w-2.5" />
                    ) : (
                      <ArrowDown className="h-2.5 w-2.5" />
                    ))}
                </button>
              </div>

              <div className="tabular shrink-0 font-mono text-[10px] text-muted-foreground/80">
                {filteredModels.length}/{models.length}
              </div>
            </div>
          )}
        </>
      )}

      {/* Body: Actionable Empty Manual Model Entry OR Model Rows (virtualized) */}
      <div ref={scrollParentRef} className="min-h-0 flex-1 overflow-y-auto">
        {!hasModels ? (
          <div className="flex h-full min-h-[260px] flex-col items-center justify-center px-6 py-10 text-center">
            <div className="w-full max-w-lg space-y-4">
              <div className="flex flex-col items-center gap-2">
                <span
                  className={cn(
                    'flex h-10 w-10 items-center justify-center rounded-lg border',
                    needsKeyHint
                      ? 'border-status-cooling/35 bg-status-cooling/10 text-status-cooling'
                      : 'border-primary/30 bg-primary/10 text-primary',
                  )}
                >
                  {needsKeyHint ? (
                    <KeyRound className="h-5 w-5" aria-hidden />
                  ) : (
                    <Sparkles className="h-5 w-5" aria-hidden />
                  )}
                </span>
                <h3 className="text-[14px] font-semibold tracking-tight text-foreground">
                  {needsKeyHint
                    ? t('lab.models.emptyNeedsKeyTitle')
                    : t('lab.models.emptyNoModelsTitle')}
                </h3>
                <p className="max-w-md text-[12px] leading-relaxed text-muted-foreground">
                  {needsKeyHint
                    ? t('lab.models.emptyNeedsKeyDesc')
                    : t('lab.models.emptyNoModelsDesc')}
                </p>
                {needsKeyHint && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={onFocusApiKey}
                    className="mt-1 h-8 gap-1.5 px-3.5 text-[12px]"
                  >
                    <KeyRound className="h-3.5 w-3.5 text-status-cooling" />
                    {t('lab.models.focusApiKey')}
                  </Button>
                )}
              </div>

              {/* Manual model input form with models.dev autocomplete */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  submitManualModels(false);
                }}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-2 shadow-soft"
              >
                <ModelAutocompleteInput
                  value={manualDraft}
                  onChange={setManualDraft}
                  onSubmitProbe={() => submitManualModels(true)}
                  baseUrl={baseUrl}
                  vendorHint={vendorHint}
                  protocol={effectiveProtocol}
                  existingModelIds={existingModelIds}
                  placeholder={t('lab.models.manualPlaceholder')}
                  ariaLabel={t('lab.models.manualPlaceholder')}
                  containerClassName="min-w-[200px]"
                  inputClassName="h-[34px] w-full bg-transparent px-2.5 font-mono text-[12px] text-foreground placeholder:font-sans placeholder:text-muted-foreground/70 focus:outline-none"
                />
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="submit"
                    variant="outline"
                    size="sm"
                    disabled={!manualDraft.trim()}
                    className="h-8 gap-1 px-3 text-[12px]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {t('lab.models.addModel')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!manualDraft.trim() || isProbing}
                    onClick={() => submitManualModels(true)}
                    className="h-8 gap-1 px-3 text-[12px]"
                  >
                    <Play className="h-3 w-3 fill-current" />
                    {t('lab.models.addAndTest')}
                  </Button>
                </div>
              </form>

              {/* Provider & protocol-aware latest model recommendations from models.dev */}
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">
                  {catalogRec?.matchedProviderName
                    ? t('lab.models.quickPickProviderLabel', {
                        provider: catalogRec.matchedProviderName,
                      })
                    : t('lab.models.quickPickLabel', {
                        protocol: t(protocolShortLabelKey(effectiveProtocol)),
                      })}
                </span>
                {recommendedModels.map((item) => {
                  const ctx = formatContextWindow(item.contextLimit);
                  const cost = formatModelCost(
                    item.inputCostPerM,
                    item.outputCostPerM,
                  );
                  const caps = catalogModelToCapabilities(item).filter(
                    (c) => c.capability !== 'structuredOutput',
                  );
                  const hasMeta = Boolean(
                    item.releaseDate || ctx || cost || caps.length > 0,
                  );
                  const chipBtn = (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onAddManualModels([item.id], false)}
                      className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-card px-2 font-mono text-[11px] text-foreground/85 transition-colors hover:border-primary/45 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Plus className="h-2.5 w-2.5 opacity-70" />
                      <span>{item.id}</span>
                    </button>
                  );
                  if (!hasMeta) return chipBtn;
                  return (
                    <Tooltip key={item.id}>
                      <TooltipTrigger asChild>{chipBtn}</TooltipTrigger>
                      <TooltipContent
                        side="bottom"
                        className="max-w-[260px] space-y-1.5 px-3 py-2 text-left"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-foreground">
                            {item.name}
                          </span>
                          {item.providerName && (
                            <span className="text-[10px] text-muted-foreground">
                              {item.providerName}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[10.5px] text-muted-foreground">
                          {item.releaseDate && (
                            <span>
                              {t('lab.models.catalogRelease')}{' '}
                              {item.releaseDate}
                            </span>
                          )}
                          {ctx && (
                            <span>
                              {t('lab.models.catalogContext')} {ctx}
                            </span>
                          )}
                          {cost && (
                            <span>
                              {t('lab.models.catalogPrice')} {cost}
                            </span>
                          )}
                        </div>
                        {caps.length > 0 && (
                          <div className="flex items-center gap-1 pt-0.5">
                            {caps.map((b) => (
                              <CapabilityIcon
                                key={b.capability}
                                capability={b.capability}
                                colored
                                className="h-3 w-3"
                              />
                            ))}
                          </div>
                        )}
                      </TooltipContent>
                    </Tooltip>
                  );
                })}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => void handleRefreshCatalog()}
                      disabled={refreshingCatalog}
                      aria-label={t('lab.models.catalogRefresh')}
                      className="inline-flex h-[24px] w-[24px] items-center justify-center rounded-full text-muted-foreground/75 transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <RefreshCw
                        className={cn(
                          'h-3 w-3',
                          refreshingCatalog && 'animate-spin',
                        )}
                      />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className="text-[11px]">
                    <p>{t('lab.models.catalogRefresh')}</p>
                    {catalogRec?.meta && (
                      <p className="mt-0.5 text-[10px] text-muted-foreground">
                        {t('lab.models.catalogTooltipMeta', {
                          source: t(
                            catalogRec.meta.source === 'remote'
                              ? 'lab.models.catalogSourceRemote'
                              : catalogRec.meta.source === 'cache'
                                ? 'lab.models.catalogSourceCache'
                                : 'lab.models.catalogSourceBundled',
                          ),
                        })}
                        {catalogRec.meta.fetchedAt
                          ? ` · ${catalogRec.meta.fetchedAt.slice(0, 10)}`
                          : ''}
                      </p>
                    )}
                  </TooltipContent>
                </Tooltip>
              </div>
            </div>
          </div>
        ) : filteredModels.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-center text-[12.5px] text-muted-foreground">
            <p>{t('lab.models.emptyFiltered')}</p>
            {(search || chip !== 'all') && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 rounded-full px-3 text-[11.5px]"
                onClick={() => {
                  setSearch('');
                  setChip('all');
                }}
              >
                {t('common.clear')}
              </Button>
            )}
          </div>
        ) : (
          <div
            style={{
              height: `${totalSize}px`,
              position: 'relative',
              width: '100%',
            }}
          >
            {renderedRows.map((virtualRow) => {
              const model = filteredModels[virtualRow.index];
              if (!model) return null;
              return (
                <div
                  key={model.id}
                  data-index={virtualRow.index}
                  ref={rowVirtualizer.measureElement}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  <ModelRow
                    model={model}
                    result={results[model.id]}
                    isRunning={runningModels.has(model.id)}
                    checked={selectedModels.has(model.id)}
                    isManual={manualModelIds.has(model.id)}
                    isCopied={copiedId === model.id}
                    isInspected={inspectedModelId === model.id}
                    runDisabled={isProbing}
                    handlers={rowHandlers}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

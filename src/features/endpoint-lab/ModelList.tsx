import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  ArrowUpDown,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  FolderTree,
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
  Terminal,
  X,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { stripMarkdownPreview } from '@/components/MarkdownContent';
import { ModelBrandIcon } from '@/components/ModelBrandIcon';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ClientIdentityIcon } from '@/components/ClientIdentityIcon';
import { getIpc } from '@/lib/ipc';
import { CLIENT_IDENTITY_PRESETS } from '@/lib/clientIdentities';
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
import { updateUiPreferences, useUiPreferences } from '@/lib/preferences';
import { cn } from '@/lib/utils';
import { CapabilityIcon, CapabilityIconBadge } from './CapabilityIcon';
import {
  catalogModelToCapabilities,
  formatContextWindow,
  formatModelCost,
} from './catalogUtils';
import { ModelAutocompleteInput } from './ModelAutocompleteInput';
import {
  buildModelPrefixGroups,
  deriveModelPrefix,
  type ModelGroupMode,
  type ModelPrefixGroup,
} from './modelGrouping';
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
  autoProtocols?: ReadonlyMap<string, ProtocolKind>;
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

  /**
   * Wire-client identity override (User-Agent) for runs; `null` = the
   * honest ModelProbe default. Rendered as the toolbar's client picker
   * (relays that whitelist Coding CLIs reject the default UA).
   */
  clientIdentity: string | null;
  onClientIdentityChange: (value: string | null) => void;

  isProbing: boolean;
  progress: { completed: number; total: number } | null;
  onRunSelected: () => void;
  onRunSingle: (modelId: string) => void;
  onRunModels?: (modelIds: string[]) => void;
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
  'imageGen',
  'tts',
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
const GROUP_ROW_ESTIMATE = 36;

const GROUP_MODES: readonly ModelGroupMode[] = [
  'subPrefix',
  'majorPrefix',
  'flat',
];

type FlatListEntry =
  | { kind: 'group'; group: ModelPrefixGroup }
  | { kind: 'model'; model: DiscoveredModel; grouped: boolean };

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
  protocolOverride?: ProtocolKind;
  grouped?: boolean;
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
  protocolOverride,
  grouped = false,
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
        'model-row-density row-hover group flex cursor-pointer items-center gap-x-3 gap-y-1.5 border-b border-border/55 py-2 pr-4 text-[12px] transition-colors',
        grouped ? 'pl-7' : 'pl-4',
        isInspected
          ? 'bg-primary/[0.09] shadow-[inset_2px_0_0_hsl(var(--primary))]'
          : result?.status === 'passed'
            ? 'bg-status-active/[0.025]'
            : result?.status === 'failed'
              ? 'bg-status-dead/[0.025]'
              : '',
      )}
    >
      {/* Col 1: Checkbox + Icon + Model ID (wraps to show the full id) */}
      <div className="flex min-w-[150px] flex-[1.1] items-center gap-2">
        <Checkbox
          checked={checked}
          onCheckedChange={() => onToggleModel(model.id)}
          aria-label={t('lab.models.selectModelAria', {
            model: model.id,
          })}
        />
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border bg-[hsl(var(--surface-subtle))]">
          <ModelBrandIcon modelId={model.id} size={14} />
        </span>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <button
            type="button"
            onClick={() => copyModelId(model.id)}
            title={t('lab.models.clickToCopy')}
            className="break-words rounded text-left font-mono text-[12px] font-medium text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {model.id}
          </button>
          {protocolOverride && (
            <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
              {t(protocolShortLabelKey(protocolOverride))}
            </span>
          )}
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
                  {stripMarkdownPreview(result.replyPreview)}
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
  autoProtocols,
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
  clientIdentity,
  onClientIdentityChange,
  isProbing,
  progress,
  onRunSelected,
  onRunSingle,
  onRunModels,
  onRetryWithProtocol,
  onCancelProbe,
  onInspectModel,
  inspectedModelId = null,
  onVisibleModelsChange,
}: ModelListProps) {
  const { t } = useTranslation();
  const { modelGroupMode } = useUiPreferences();
  const [search, setSearch] = useState('');
  const [chip, setChip] = useState<ModelFilterChip>('all');
  const [sortKey, setSortKey] = useState<
    'default' | 'name' | 'status' | 'ttft' | 'tps'
  >('default');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(
    () => new Set(),
  );
  const [collapsedInSearch, setCollapsedInSearch] = useState<Set<string>>(
    () => new Set(),
  );
  const autoExpandedModelIdsRef = useRef<Set<string>>(new Set());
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
        case 'files':
        case 'imageGen':
        case 'tts': {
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
    setExpandedGroups(new Set());
    autoExpandedModelIdsRef.current = new Set();
  }, [baseUrl]);

  useEffect(() => {
    autoExpandedModelIdsRef.current = new Set();
  }, [modelGroupMode]);

  useEffect(() => {
    setCollapsedInSearch(new Set());
  }, [search]);

  useEffect(() => {
    if (modelGroupMode === 'flat') return;
    const newlyActiveGroupKeys: string[] = [];
    for (const id of manualModelIds) {
      const token = `manual:${id}`;
      if (!autoExpandedModelIdsRef.current.has(token)) {
        autoExpandedModelIdsRef.current.add(token);
        newlyActiveGroupKeys.push(deriveModelPrefix(id, modelGroupMode).key);
      }
    }
    for (const id of runningModels) {
      const token = `probe:${id}`;
      if (!autoExpandedModelIdsRef.current.has(token)) {
        autoExpandedModelIdsRef.current.add(token);
        newlyActiveGroupKeys.push(deriveModelPrefix(id, modelGroupMode).key);
      }
    }
    for (const id of Object.keys(results)) {
      const token = `probe:${id}`;
      if (!autoExpandedModelIdsRef.current.has(token)) {
        autoExpandedModelIdsRef.current.add(token);
        newlyActiveGroupKeys.push(deriveModelPrefix(id, modelGroupMode).key);
      }
    }
    if (newlyActiveGroupKeys.length > 0) {
      setExpandedGroups((prev) => {
        const next = new Set(prev);
        let changed = false;
        for (const key of newlyActiveGroupKeys) {
          if (!next.has(key)) {
            next.add(key);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  }, [manualModelIds, runningModels, results, modelGroupMode]);

  const isSearchActive = search.trim().length > 0;
  const isGroupExpanded = useCallback(
    (groupKey: string) =>
      isSearchActive
        ? !collapsedInSearch.has(groupKey)
        : expandedGroups.has(groupKey),
    [isSearchActive, collapsedInSearch, expandedGroups],
  );

  const groups = useMemo<ModelPrefixGroup[]>(() => {
    if (modelGroupMode === 'flat') return [];
    return buildModelPrefixGroups(
      filteredModels,
      modelGroupMode,
      sortKey !== 'default',
    );
  }, [filteredModels, modelGroupMode, sortKey]);

  // Only groups containing 2+ models need a collapsible prefix header;
  // singleton prefixes unwrap into direct top-level model rows automatically.
  const collapsibleGroups = useMemo<ModelPrefixGroup[]>(
    () => groups.filter((g) => g.models.length > 1),
    [groups],
  );

  const orderedModels = useMemo<DiscoveredModel[]>(
    () =>
      modelGroupMode === 'flat'
        ? filteredModels
        : groups.flatMap((g) => g.models),
    [modelGroupMode, filteredModels, groups],
  );

  const visibleOrderedModels = useMemo<DiscoveredModel[]>(
    () =>
      modelGroupMode === 'flat'
        ? filteredModels
        : groups.flatMap((g) =>
            g.models.length <= 1 || isGroupExpanded(g.key) ? g.models : [],
          ),
    [modelGroupMode, filteredModels, groups, isGroupExpanded],
  );

  useEffect(() => {
    onVisibleModelsChange?.(visibleOrderedModels.map((m) => m.id));
  }, [visibleOrderedModels, onVisibleModelsChange]);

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

  const allFilteredIds = useMemo(
    () => orderedModels.map((m) => m.id),
    [orderedModels],
  );
  const chatFilteredIds = useMemo(
    () => orderedModels.filter((m) => !m.skipBatchByDefault).map((m) => m.id),
    [orderedModels],
  );
  const hasSkippedInFiltered =
    chatFilteredIds.length > 0 &&
    chatFilteredIds.length < allFilteredIds.length;

  const selectedFilteredCount = useMemo(
    () => allFilteredIds.filter((id) => selectedModels.has(id)).length,
    [allFilteredIds, selectedModels],
  );

  const allFilteredSelected =
    allFilteredIds.length > 0 &&
    selectedFilteredCount === allFilteredIds.length;
  const someFilteredSelected =
    selectedFilteredCount > 0 && selectedFilteredCount < allFilteredIds.length;
  const exactChatSelected =
    hasSkippedInFiltered &&
    selectedFilteredCount === chatFilteredIds.length &&
    chatFilteredIds.every((id) => selectedModels.has(id));

  const selectTop5 = () => {
    const pool = chatFilteredIds.length > 0 ? chatFilteredIds : allFilteredIds;
    onSelectModels(pool.slice(0, 5));
  };

  const handleToggleChatOnly = () => {
    if (exactChatSelected) {
      const chatSet = new Set(chatFilteredIds);
      onSelectModels([...selectedModels].filter((id) => !chatSet.has(id)));
    } else {
      const filteredSet = new Set(allFilteredIds);
      const next = new Set(
        [...selectedModels].filter((id) => !filteredSet.has(id)),
      );
      for (const id of chatFilteredIds) {
        next.add(id);
      }
      onSelectModels([...next]);
    }
  };

  const handleToggleAllFiltered = () => {
    if (allFilteredSelected) {
      if (!isSearchActive && chip === 'all') {
        onSelectModels([]);
      } else {
        const filteredSet = new Set(allFilteredIds);
        onSelectModels(
          [...selectedModels].filter((id) => !filteredSet.has(id)),
        );
      }
    } else {
      const next = new Set(selectedModels);
      for (const id of allFilteredIds) {
        next.add(id);
      }
      onSelectModels([...next]);
    }
  };

  const toggleGroupExpanded = useCallback(
    (groupKey: string) => {
      if (isSearchActive) {
        setCollapsedInSearch((prev) => {
          const next = new Set(prev);
          if (next.has(groupKey)) next.delete(groupKey);
          else next.add(groupKey);
          return next;
        });
      } else {
        setExpandedGroups((prev) => {
          const next = new Set(prev);
          if (next.has(groupKey)) next.delete(groupKey);
          else next.add(groupKey);
          return next;
        });
      }
    },
    [isSearchActive],
  );

  const toggleGroupSelection = useCallback(
    (group: ModelPrefixGroup) => {
      const allGroupIds = group.models.map((m) => m.id);
      const allGroupChecked =
        allGroupIds.length > 0 &&
        allGroupIds.every((id) => selectedModels.has(id));
      const hasMixedSkipped =
        group.eligibleIds.length > 0 &&
        group.eligibleIds.length < allGroupIds.length;
      const allEligibleChecked = group.eligibleIds.every((id) =>
        selectedModels.has(id),
      );

      const next = new Set(selectedModels);
      if (allGroupChecked) {
        for (const id of allGroupIds) {
          next.delete(id);
        }
      } else if (hasMixedSkipped && !allEligibleChecked) {
        for (const id of group.eligibleIds) {
          next.add(id);
        }
      } else {
        for (const id of allGroupIds) {
          next.add(id);
        }
      }
      onSelectModels([...next]);
    },
    [selectedModels, onSelectModels],
  );

  const allGroupsExpanded =
    collapsibleGroups.length > 0 &&
    collapsibleGroups.every((g) => isGroupExpanded(g.key));

  const toggleExpandCollapseAll = () => {
    if (allGroupsExpanded) {
      if (isSearchActive) {
        setCollapsedInSearch(new Set(collapsibleGroups.map((g) => g.key)));
      } else {
        setExpandedGroups(new Set());
      }
    } else if (isSearchActive) {
      setCollapsedInSearch(new Set());
    } else {
      setExpandedGroups(new Set(collapsibleGroups.map((g) => g.key)));
    }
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

  const flatEntries = useMemo<FlatListEntry[]>(() => {
    if (modelGroupMode === 'flat') {
      return filteredModels.map((model) => ({
        kind: 'model',
        model,
        grouped: false,
      }));
    }
    const entries: FlatListEntry[] = [];
    for (const group of groups) {
      if (group.models.length <= 1) {
        for (const model of group.models) {
          entries.push({ kind: 'model', model, grouped: false });
        }
        continue;
      }
      entries.push({ kind: 'group', group });
      if (isGroupExpanded(group.key)) {
        for (const model of group.models) {
          entries.push({ kind: 'model', model, grouped: true });
        }
      }
    }
    return entries;
  }, [modelGroupMode, filteredModels, groups, isGroupExpanded]);

  const scrollParentRef = useRef<HTMLDivElement>(null);
  const rowVirtualizer = useVirtualizer({
    count: flatEntries.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: (index) =>
      flatEntries[index]?.kind === 'group'
        ? GROUP_ROW_ESTIMATE
        : MODEL_ROW_ESTIMATE,
    getItemKey: (index) => {
      const entry = flatEntries[index];
      if (!entry) return index;
      return entry.kind === 'group'
        ? `group:${entry.group.key}`
        : `model:${entry.model.id}`;
    },
    overscan: 12,
    initialRect: { width: 1000, height: 600 },
  });
  const virtualItems = rowVirtualizer.getVirtualItems();
  // jsdom / first paint before the scroll element is measured: fall back to
  // a bounded slice laid out at estimated offsets.
  let fallbackTotalSize = 0;
  const renderedRows =
    virtualItems.length > 0
      ? virtualItems
      : flatEntries.slice(0, 60).map((entry, index) => {
          const start = fallbackTotalSize;
          fallbackTotalSize +=
            entry.kind === 'group' ? GROUP_ROW_ESTIMATE : MODEL_ROW_ESTIMATE;
          return { index, start };
        });
  const totalSize =
    virtualItems.length > 0 ? rowVirtualizer.getTotalSize() : fallbackTotalSize;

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

  // Which client-picker option the current UA override maps to: a preset id,
  // or 'custom' when a recorded UA (e.g. restored from history) matches none.
  const clientPicker = useMemo(() => {
    const ua = (clientIdentity ?? '').trim();
    if (ua === '') return { value: 'default', isCustom: false, rawUa: '' };
    const matched = CLIENT_IDENTITY_PRESETS.find((p) => p.userAgent === ua);
    return matched
      ? { value: matched.id, isCustom: false, rawUa: '' }
      : { value: 'custom', isCustom: true, rawUa: ua };
  }, [clientIdentity]);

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
          <div className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
            <Terminal className="h-3 w-3" aria-hidden />
            <span className="hidden sm:inline">
              {t('lab.models.clientIdentity')}
            </span>
            <Select
              value={clientPicker.value}
              onValueChange={(v) => {
                const preset = CLIENT_IDENTITY_PRESETS.find((p) => p.id === v);
                onClientIdentityChange(
                  preset && preset.userAgent !== '' ? preset.userAgent : null,
                );
              }}
            >
              <SelectTrigger
                aria-label={t('lab.models.clientIdentity')}
                title={
                  clientPicker.isCustom
                    ? clientPicker.rawUa
                    : CLIENT_IDENTITY_PRESETS.find(
                        (p) => p.id === clientPicker.value,
                      )?.userAgent || undefined
                }
                className="h-7 w-auto min-w-32 max-w-44 gap-1.5 px-2 text-[11.5px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CLIENT_IDENTITY_PRESETS.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    <span className="inline-flex items-center gap-1.5">
                      <ClientIdentityIcon presetId={p.id} />
                      {p.id === 'default'
                        ? t('lab.models.clientIdentityDefault')
                        : p.label}
                    </span>
                  </SelectItem>
                ))}
                {clientPicker.isCustom && (
                  <SelectItem value="custom">
                    <span
                      className="inline-flex items-center gap-1.5"
                      title={clientPicker.rawUa}
                    >
                      <ClientIdentityIcon presetId="custom" />
                      {clientPicker.rawUa.slice(0, 24)}…
                    </span>
                  </SelectItem>
                )}
              </SelectContent>
            </Select>
          </div>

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

            <div className="flex shrink-0 flex-wrap items-center gap-1 text-[11px]">
              {/* Grouping dropdown: same compact-control language as the
                  key pool's benchmark select; the per-mode hint rides along
                  as the native tooltip of the current choice. */}
              <label
                className="inline-flex items-center gap-1"
                title={
                  modelGroupMode === 'subPrefix'
                    ? t('lab.models.groupSubPrefixHint')
                    : modelGroupMode === 'majorPrefix'
                      ? t('lab.models.groupMajorPrefixHint')
                      : undefined
                }
              >
                <FolderTree
                  className="h-3 w-3 shrink-0 text-muted-foreground/80"
                  aria-hidden
                />
                <select
                  value={modelGroupMode}
                  onChange={(e) =>
                    updateUiPreferences({
                      modelGroupMode: e.target.value as ModelGroupMode,
                    })
                  }
                  aria-label={t('lab.models.groupModeAria')}
                  className="h-6 rounded-md border border-border/70 bg-background/80 px-1.5 text-[10.5px] font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {GROUP_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {mode === 'subPrefix'
                        ? t('lab.models.groupSubPrefix')
                        : mode === 'majorPrefix'
                          ? t('lab.models.groupMajorPrefix')
                          : t('lab.models.groupFlat')}
                    </option>
                  ))}
                </select>
              </label>

              {modelGroupMode !== 'flat' && collapsibleGroups.length > 0 && (
                <button
                  type="button"
                  onClick={toggleExpandCollapseAll}
                  aria-label={
                    allGroupsExpanded
                      ? t('lab.models.collapseAllGroups')
                      : t('lab.models.expandAllGroups')
                  }
                  title={
                    allGroupsExpanded
                      ? t('lab.models.collapseAllGroups')
                      : t('lab.models.expandAllGroups')
                  }
                  className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {allGroupsExpanded ? (
                    <ChevronsDownUp className="h-3 w-3" />
                  ) : (
                    <ChevronsUpDown className="h-3 w-3" />
                  )}
                  <span className="hidden sm:inline">
                    {allGroupsExpanded
                      ? t('lab.models.collapseAllGroups')
                      : t('lab.models.expandAllGroups')}
                  </span>
                </button>
              )}

              <span className="mx-0.5 h-3.5 w-px bg-border/70" aria-hidden />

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
              {hasSkippedInFiltered && (
                <button
                  type="button"
                  onClick={handleToggleChatOnly}
                  title={t('lab.models.selectChatOnlyHint')}
                  aria-pressed={exactChatSelected}
                  className={cn(
                    'h-6 rounded-md px-2 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    exactChatSelected
                      ? 'bg-primary/12 text-primary'
                      : 'text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground',
                  )}
                >
                  {t('lab.models.selectChatOnly')}
                </button>
              )}
              <button
                type="button"
                onClick={handleToggleAllFiltered}
                className={cn(
                  'h-6 rounded-md px-2 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  allFilteredSelected
                    ? 'bg-primary/12 text-primary hover:bg-primary/18'
                    : 'text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground',
                )}
              >
                {allFilteredSelected
                  ? t('lab.models.deselectAll')
                  : isSearchActive || chip !== 'all'
                    ? t('lab.models.selectFiltered')
                    : t('lab.models.selectAll')}
              </button>
              {selectedModels.size > 0 && !allFilteredSelected && (
                <button
                  type="button"
                  onClick={() => onSelectModels([])}
                  className="h-6 rounded-md px-2 font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {t('lab.models.clearSelection')}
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
                  checked={allFilteredSelected}
                  indeterminate={someFilteredSelected}
                  onCheckedChange={() => handleToggleAllFiltered()}
                  aria-label={
                    allFilteredSelected
                      ? t('lab.models.deselectAll')
                      : t('lab.models.selectAll')
                  }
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
              const entry = flatEntries[virtualRow.index];
              if (!entry) return null;

              if (entry.kind === 'group') {
                const { group } = entry;
                const expanded = isGroupExpanded(group.key);
                const selectedIdsInGroup: string[] = [];
                let passedInGroup = 0;
                let failedInGroup = 0;
                let runningInGroup = 0;
                for (const m of group.models) {
                  if (selectedModels.has(m.id)) selectedIdsInGroup.push(m.id);
                  if (runningModels.has(m.id)) runningInGroup += 1;
                  const res = results[m.id];
                  if (res?.status === 'passed') passedInGroup += 1;
                  else if (res?.status === 'failed') failedInGroup += 1;
                }
                const selectedInGroup = selectedIdsInGroup.length;
                const allGroupSelected =
                  group.models.length > 0 &&
                  selectedInGroup === group.models.length;
                const someGroupSelected =
                  selectedInGroup > 0 && selectedInGroup < group.models.length;
                const groupRunTargets =
                  selectedIdsInGroup.length > 0
                    ? selectedIdsInGroup
                    : group.eligibleIds;

                return (
                  <div
                    key={`group:${group.key}`}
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
                    <div
                      onClick={(e) => {
                        if (
                          e.target instanceof HTMLElement &&
                          e.target.closest(
                            'button, input, a, [role="checkbox"]',
                          )
                        ) {
                          return;
                        }
                        toggleGroupExpanded(group.key);
                      }}
                      className="group/hdr flex h-9 cursor-pointer select-none items-center justify-between gap-3 border-b border-border/60 bg-foreground/[0.032] px-4 transition-colors hover:bg-foreground/[0.055] dark:bg-white/[0.032] dark:hover:bg-white/[0.055]"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <Checkbox
                          checked={allGroupSelected}
                          indeterminate={someGroupSelected}
                          onCheckedChange={() => toggleGroupSelection(group)}
                          aria-label={t('lab.models.selectGroupAria', {
                            group: group.label,
                          })}
                        />
                        <button
                          type="button"
                          aria-expanded={expanded}
                          onClick={() => toggleGroupExpanded(group.key)}
                          className="flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <ChevronDown
                            className={cn(
                              'h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150',
                              !expanded && '-rotate-90',
                            )}
                          />
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] border border-border/70 bg-[hsl(var(--surface-subtle))]">
                            <ModelBrandIcon
                              modelId={group.models[0]?.id ?? group.rootFamily}
                              size={14}
                            />
                          </span>
                          <span className="truncate font-mono text-[12px] font-semibold tracking-tight text-foreground">
                            {group.label}
                          </span>
                          <span className="tabular inline-flex h-[18px] min-w-[20px] shrink-0 items-center justify-center rounded-full bg-foreground/[0.08] px-1.5 font-mono text-[10.5px] font-medium text-muted-foreground dark:bg-white/[0.09]">
                            {group.models.length}
                          </span>
                        </button>

                        {group.allSkippedByDefault && (
                          <span className="shrink-0 rounded bg-foreground/[0.06] px-1.5 py-0.5 text-[9.5px] font-medium text-muted-foreground">
                            {t('lab.models.skippedBatch')}
                          </span>
                        )}

                        {selectedInGroup > 0 && (
                          <span className="tabular shrink-0 rounded-full border border-primary/30 bg-primary/12 px-1.5 py-px text-[10px] font-medium text-primary">
                            {t('lab.models.selectedInGroup', {
                              count: selectedInGroup,
                            })}
                          </span>
                        )}

                        {runningInGroup > 0 && (
                          <span className="tabular inline-flex shrink-0 items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-1.5 py-px font-mono text-[10px] font-medium text-primary">
                            <Loader2 className="h-2.5 w-2.5 animate-spin" />
                            {runningInGroup}
                          </span>
                        )}

                        {passedInGroup > 0 && (
                          <span className="tabular inline-flex shrink-0 items-center gap-0.5 rounded-full border border-status-active/25 bg-status-active/10 px-1.5 py-px font-mono text-[10px] font-medium text-status-active">
                            <CheckCircle2 className="h-2.5 w-2.5" />
                            {passedInGroup}
                          </span>
                        )}

                        {failedInGroup > 0 && (
                          <span className="tabular inline-flex shrink-0 items-center gap-0.5 rounded-full border border-status-dead/25 bg-status-dead/10 px-1.5 py-px font-mono text-[10px] font-medium text-status-dead">
                            <XCircle className="h-2.5 w-2.5" />
                            {failedInGroup}
                          </span>
                        )}
                      </div>

                      {onRunModels && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={isProbing || groupRunTargets.length === 0}
                          onClick={() => onRunModels(groupRunTargets)}
                          className="h-6 shrink-0 gap-1 px-2 text-[11px] opacity-80 transition-opacity hover:opacity-100 group-hover/hdr:opacity-100"
                          title={`${t('lab.models.testGroup')} (${groupRunTargets.length})`}
                        >
                          <Play className="h-2.5 w-2.5 shrink-0 fill-current" />
                          <span>{t('lab.models.testGroup')}</span>
                        </Button>
                      )}
                    </div>
                  </div>
                );
              }

              const { model, grouped } = entry;
              return (
                <div
                  key={`model:${model.id}`}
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
                    protocolOverride={autoProtocols?.get(model.id)}
                    grouped={grouped}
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

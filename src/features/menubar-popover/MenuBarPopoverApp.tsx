import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast, Toaster } from 'sonner';
import {
  AlertTriangle,
  Bookmark,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Coins,
  Copy,
  ExternalLink,
  History,
  KeyRound,
  Loader2,
  Play,
  Settings2,
  Sparkles,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { BrandLogo } from '@/components/BrandLogo';
import { TOAST_ICONS } from '@/components/toastIcons';
import { Button } from '@/components/ui/button';
import { TooltipProvider } from '@/components/ui/tooltip';
import { copyTextViaBackend } from '@/hooks/useIpc';
import { useLanguageSync } from '@/hooks/useLanguageSync';
import { useTauriEvent } from '@/hooks/useTauriEvent';
import { useTheme } from '@/hooks/useTheme';
import { getIpc, isTauri } from '@/lib/ipc';
import type {
  DetectedEndpoint,
  EndpointAuth,
  EndpointPresetSummary,
  Language,
  OpenMainWindowArgs,
  ParsedEndpointInput,
  ProbeModelResult,
  ProbeRunSummary,
  TesterClipboardPeek,
} from '@/lib/ipc/types';
import { useTranslation } from '@/lib/i18n';
import { getUiPreferences } from '@/lib/preferences';
import { copyFullKeyViaBackend } from '@/lib/tester/clientSnippets';
import { maskApiKey, parseEndpointInput } from '@/lib/tester/parser';
import { formatEndpointReport } from '@/lib/tester/report';
import { modelProtocolOverrides } from '@/lib/tester/protocols';
import { cn } from '@/lib/utils';
import { VendorIcon } from '@/features/endpoint-lab/ProviderBrandIcon';
import {
  errorCategoryLabelKey,
  formatLatencyMs,
  protocolShortLabelKey,
} from '@/features/endpoint-lab/types';
import { PassBar } from '@/features/probe-history/HistoryRunList';
import { HistoryRunModelsHoverCard } from '@/features/probe-history/HistoryRunModelsHoverCard';

interface QuickSessionState {
  label: string;
  rawInputText: string | null;
  auth: EndpointAuth;
  keyMasked: string | null;
  detected: DetectedEndpoint;
  pinnedProtocol: DetectedEndpoint['preferredProtocol'] | null;
  probingModels: Set<string>;
  results: Record<string, ProbeModelResult>;
}

export function MenuBarPopoverPanel({
  onHandoffToMain,
  onDismiss,
}: {
  onHandoffToMain: (args: OpenMainWindowArgs) => void;
  onDismiss: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang: Language = i18n.language.startsWith('zh') ? 'zh-CN' : 'en';

  const [tab, setTab] = useState<'presets' | 'recent'>('presets');
  const [draft, setDraft] = useState('');
  const [clipboardPeek, setClipboardPeek] =
    useState<TesterClipboardPeek | null>(null);
  const [presets, setPresets] = useState<EndpointPresetSummary[]>([]);
  const [recentRuns, setRecentRuns] = useState<ProbeRunSummary[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [session, setSession] = useState<QuickSessionState | null>(null);

  const refreshData = useCallback(async () => {
    const ipc = getIpc();
    const [peekRes, presetsRes, runsRes] = await Promise.allSettled([
      ipc.testerPeekClipboard(),
      ipc.testerPresetsList(),
      ipc.testerHistoryList({ limit: 8 }),
    ]);
    if (peekRes.status === 'fulfilled') {
      setClipboardPeek(peekRes.value.detected ? peekRes.value : null);
    }
    if (presetsRes.status === 'fulfilled') {
      setPresets(presetsRes.value);
      if (presetsRes.value.length === 0) {
        setTab((cur) => (cur === 'presets' ? 'recent' : cur));
      }
    }
    if (runsRes.status === 'fulfilled') {
      setRecentRuns(runsRes.value);
    }
  }, []);

  useEffect(() => {
    void refreshData();
    const onFocus = () => void refreshData();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshData();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refreshData]);

  useTauriEvent('tray:shown', () => {
    void refreshData();
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onDismiss();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onDismiss]);

  const probeModelInSession = useCallback(
    async (
      modelId: string,
      target: {
        detected: DetectedEndpoint;
        pinnedProtocol: QuickSessionState['pinnedProtocol'];
        auth: EndpointAuth;
        presetId?: string | null;
      },
    ) => {
      setSession((prev) => {
        if (!prev) return prev;
        const nextSet = new Set(prev.probingModels);
        nextSet.add(modelId);
        return { ...prev, probingModels: nextSet };
      });
      try {
        const res = await getIpc().testerProbeModels({
          baseUrl: target.detected.normalizedBaseUrl,
          rawUrlMode: target.detected.rawUrlMode,
          auth: target.auth,
          protocol:
            target.pinnedProtocol ??
            modelProtocolOverrides(target.detected).get(modelId) ??
            target.detected.preferredProtocol,
          models: [modelId],
          profile: 'identity',
          customPrompt: null,
          concurrency: 1,
          language: lang,
          activeCapabilities: [],
          clientIdentity: getUiPreferences().defaultLabClientIdentity,
          presetId: target.presetId ?? null,
          vendorHint: target.detected.vendorHint,
          saveHistory: true,
          balance: target.detected.balance,
        });
        const first = res.results[0];
        if (first) {
          setSession((prev) => {
            if (!prev) return prev;
            const nextSet = new Set(prev.probingModels);
            nextSet.delete(modelId);
            return {
              ...prev,
              probingModels: nextSet,
              results: { ...prev.results, [modelId]: first },
            };
          });
        }
        const latestRuns = await getIpc().testerHistoryList({ limit: 8 });
        setRecentRuns(latestRuns);
      } catch (err) {
        setSession((prev) => {
          if (!prev) return prev;
          const nextSet = new Set(prev.probingModels);
          nextSet.delete(modelId);
          return { ...prev, probingModels: nextSet };
        });
        toast.error(err instanceof Error ? err.message : String(err));
      }
    },
    [lang],
  );

  const runQuickDetect = useCallback(
    async (opts: {
      baseUrl: string;
      rawUrlMode: boolean;
      auth: EndpointAuth;
      keyMasked: string | null;
      protocolHint: DetectedEndpoint['preferredProtocol'] | null;
      vendorHint: string | null;
      candidateModels: string[];
      presetId?: string | null;
      rawInputText: string | null;
    }) => {
      setDetecting(true);
      try {
        const det = await getIpc().testerDetectEndpoint({
          onBalance: (endpoint, balance) => {
            setSession((current) =>
              current?.detected === endpoint
                ? { ...current, detected: { ...endpoint, balance } }
                : current,
            );
          },
          baseUrl: opts.baseUrl,
          rawUrlMode: opts.rawUrlMode,
          auth: opts.auth,
          protocolHint: opts.protocolHint,
          vendorHint: opts.vendorHint,
          candidateModels: opts.candidateModels,
          clientIdentity: getUiPreferences().defaultLabClientIdentity,
        });
        const firstTestable = det.models.find((m) => !m.skipBatchByDefault);
        const pinnedProtocol = opts.presetId ? opts.protocolHint : null;
        setSession({
          label: det.vendorHint ?? opts.baseUrl,
          rawInputText: opts.rawInputText,
          auth: opts.auth,
          keyMasked: opts.keyMasked,
          detected: det,
          pinnedProtocol,
          probingModels: firstTestable
            ? new Set([firstTestable.id])
            : new Set(),
          results: {},
        });
        if (firstTestable) {
          void probeModelInSession(firstTestable.id, {
            detected: det,
            pinnedProtocol,
            auth: opts.auth,
            presetId: opts.presetId ?? null,
          });
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setDetecting(false);
      }
    },
    [probeModelInSession],
  );

  const handleQuickSubmitParsed = useCallback(
    (parsed: ParsedEndpointInput, rawText: string | null) => {
      if (!parsed.baseUrl) {
        toast.error(t('lab.paste.noUrlDetected'));
        return;
      }
      const key = parsed.apiKeys[0] ?? null;
      const auth: EndpointAuth = key
        ? { kind: 'ephemeral', apiKey: key }
        : { kind: 'none' };
      void runQuickDetect({
        baseUrl: parsed.baseUrl,
        rawUrlMode: parsed.rawUrlMode,
        auth,
        keyMasked: key ? maskApiKey(key) : null,
        protocolHint: parsed.protocolHint,
        vendorHint: parsed.vendorHint,
        candidateModels: parsed.candidateModels,
        rawInputText: rawText,
      });
    },
    [runQuickDetect, t],
  );

  const handleSubmitDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed || detecting) return;
    const parsed = parseEndpointInput(trimmed);
    handleQuickSubmitParsed(parsed, trimmed);
  };

  const handleQuickTestClipboardHere = async () => {
    try {
      const parsed = await getIpc().testerConsumeClipboard();
      setClipboardPeek(null);
      if (!parsed || !parsed.baseUrl) {
        toast.info(t('lab.clipboard.empty'));
        return;
      }
      const reconstructed = [
        parsed.baseUrl,
        ...parsed.apiKeys,
        ...parsed.candidateModels,
      ].join('\n');
      handleQuickSubmitParsed(parsed, reconstructed);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleQuickTestPresetHere = (preset: EndpointPresetSummary) => {
    void runQuickDetect({
      baseUrl: preset.baseUrl,
      rawUrlMode: preset.rawUrlMode,
      auth: preset.hasKey
        ? { kind: 'preset', presetId: preset.id }
        : { kind: 'none' },
      keyMasked: preset.keyMasked,
      protocolHint: preset.protocolHint,
      vendorHint: preset.vendorHint,
      candidateModels: [],
      presetId: preset.id,
      rawInputText: null,
    });
  };

  const handleCopyFullKey = (
    itemKey: string,
    auth: EndpointAuth,
    masked: string | null,
  ) => {
    if (auth.kind === 'none') return;
    void copyFullKeyViaBackend(auth, masked)
      .then(() => {
        setCopiedId(itemKey);
        window.setTimeout(() => {
          setCopiedId((cur) => (cur === itemKey ? null : cur));
        }, 1300);
        toast.success(t('keyCopy.copiedFullKey'));
      })
      .catch(() => toast.error(t('common.copyFailed')));
  };

  const handleCopyMiniReport = async () => {
    if (!session) return;
    const testedIds = Object.keys(session.results);
    const report = formatEndpointReport({
      format: 'telegram',
      testedOnly: testedIds.length > 0,
      keyMasked: session.keyMasked,
      vendorHint: session.detected.vendorHint,
      baseUrl: session.detected.normalizedBaseUrl,
      protocol: session.detected.preferredProtocol,
      models: session.detected.models,
      results: session.results,
      testedOrder: testedIds,
      language: lang,
    });
    await copyTextViaBackend(report);
    toast.success(t('lab.toast.reportCopiedMasked'));
  };

  const displaySessionModels = useMemo(() => {
    if (!session) return [];
    const chat = session.detected.models.filter((m) => !m.skipBatchByDefault);
    const rest = session.detected.models.filter((m) => m.skipBatchByDefault);
    return [...chat, ...rest].slice(0, 5);
  }, [session]);

  return (
    <div
      data-testid="menubar-popover-panel"
      className="flex h-full w-full select-none flex-col overflow-hidden text-foreground"
    >
      {/* Top Frosted Brand & Handoff Header */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border/55 bg-foreground/[0.02] px-3.5 py-2.5 dark:bg-white/[0.025]">
        <div className="flex min-w-0 items-center gap-2">
          <BrandLogo className="h-5 w-5 shrink-0" />
          <span className="text-[13px] font-semibold tracking-tight text-foreground">
            ModelProbe
          </span>
          <span className="rounded-full border border-primary/25 bg-primary/10 px-1.5 py-px font-mono text-[9.5px] font-medium text-primary">
            {t('menubar.badge')}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => onHandoffToMain({ screen: 'lab' })}
            className="inline-flex h-6 items-center gap-1 rounded-full border border-border/70 bg-card/80 px-2.5 text-[11px] font-medium text-foreground/90 shadow-sm transition-colors hover:border-primary/40 hover:text-primary"
          >
            <span>{t('menubar.openWorkbench')}</span>
            <ExternalLink className="h-2.5 w-2.5 opacity-75" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => onHandoffToMain({ screen: 'settings' })}
            title={t('menubar.navSettings')}
            aria-label={t('menubar.navSettings')}
            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/[0.07] hover:text-foreground"
          >
            <Settings2 className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      </header>

      {/* Quick Clipboard Banner + Instant Input Area */}
      <div className="shrink-0 space-y-2 border-b border-border/50 px-3.5 py-2.5">
        {clipboardPeek?.detected && clipboardPeek.host && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/[0.08] px-2.5 py-1.5 text-[11px]">
            <div className="flex min-w-0 items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span className="truncate font-medium text-foreground">
                {t('menubar.clipboardFound', { host: clipboardPeek.host })}
              </span>
              {clipboardPeek.keyCount > 0 && (
                <span className="shrink-0 rounded bg-primary/15 px-1 py-px font-mono text-[9.5px] text-primary">
                  {t('menubar.clipboardKeys', {
                    count: clipboardPeek.keyCount,
                  })}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => void handleQuickTestClipboardHere()}
                className="rounded-md bg-primary px-2 py-0.5 text-[10.5px] font-medium text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
              >
                {t('menubar.quickTestHere')}
              </button>
              <button
                type="button"
                onClick={() =>
                  onHandoffToMain({
                    screen: 'lab',
                    action: 'consumeClipboard',
                  })
                }
                className="rounded-md border border-border/70 bg-background/75 px-1.5 py-0.5 text-[10.5px] font-medium text-foreground/85 hover:text-primary"
              >
                {t('menubar.openInLab')}
              </button>
            </div>
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmitDraft();
          }}
          className="space-y-1.5"
        >
          <div className="relative">
            <textarea
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (
                  (e.metaKey || e.ctrlKey || !e.shiftKey) &&
                  e.key === 'Enter'
                ) {
                  if (!draft.includes('\n') || e.metaKey || e.ctrlKey) {
                    e.preventDefault();
                    handleSubmitDraft();
                  }
                }
              }}
              placeholder={t('menubar.inputPlaceholder')}
              aria-label={t('menubar.inputPlaceholder')}
              className="w-full resize-none rounded-xl border border-border/75 bg-background/70 px-2.5 py-1.5 font-mono text-[11.5px] leading-snug text-foreground placeholder:font-sans placeholder:text-muted-foreground/75 focus-visible:border-primary/65 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
            />
            {draft && (
              <button
                type="button"
                onClick={() => setDraft('')}
                aria-label={t('common.clear')}
                className="absolute right-2 top-2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-1.5">
            <span className="truncate text-[10.5px] text-muted-foreground/80">
              {detecting ? t('menubar.probing') : t('menubar.inputHint')}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              {draft.trim() && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    onHandoffToMain({ screen: 'lab', text: draft.trim() })
                  }
                  className="h-6 gap-1 rounded-lg px-2 text-[10.5px]"
                >
                  <span>{t('menubar.openInLab')}</span>
                  <ExternalLink className="h-2.5 w-2.5" />
                </Button>
              )}
              <Button
                type="submit"
                size="xs"
                disabled={!draft.trim() || detecting}
                className="h-6 gap-1 rounded-lg px-2.5 text-[11px]"
              >
                {detecting ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Zap className="h-3 w-3 fill-current" />
                )}
                <span>{t('menubar.quickProbeBtn')}</span>
              </Button>
            </div>
          </div>
        </form>
      </div>

      {/* Scrollable Middle: Live Mini-Probe Result Card OR Presets & Recent Runs */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-2.5">
        {session ? (
          <div className="space-y-2.5">
            <div className="overflow-hidden rounded-xl border border-primary/30 bg-card/85 shadow-soft">
              <div className="flex items-center justify-between gap-2 border-b border-border/50 bg-foreground/[0.025] px-2.5 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background/80">
                    <VendorIcon
                      vendorHint={session.detected.vendorHint}
                      baseUrl={session.detected.normalizedBaseUrl}
                      size={13}
                    />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[12px] font-semibold text-foreground">
                        {session.detected.vendorHint ??
                          session.detected.normalizedBaseUrl}
                      </span>
                      <span className="shrink-0 rounded bg-primary/12 px-1.5 py-px text-[10px] font-medium text-primary">
                        {t(
                          protocolShortLabelKey(
                            session.detected.preferredProtocol,
                          ),
                        )}
                      </span>
                    </div>
                    <div className="truncate font-mono text-[10px] text-muted-foreground">
                      {session.detected.normalizedBaseUrl}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {session.detected.balance?.rawText && (
                    <span className="tabular inline-flex items-center gap-1 rounded-full border border-status-active/30 bg-status-active/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-status-active">
                      <Coins className="h-2.5 w-2.5" />
                      {session.detected.balance.rawText}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setSession(null)}
                    title={t('menubar.clearResult')}
                    aria-label={t('menubar.clearResult')}
                    className="inline-flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between px-2.5 py-1 text-[10px] text-muted-foreground">
                <span>
                  {t('menubar.modelsFound', {
                    count: session.detected.models.length,
                  })}
                </span>
                <span>{t('menubar.testModelHint')}</span>
              </div>

              <ul className="divide-y divide-border/45 border-t border-border/45">
                {displaySessionModels.map((model) => {
                  const isRunning = session.probingModels.has(model.id);
                  const res = session.results[model.id];
                  return (
                    <li key={model.id}>
                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={() =>
                          void probeModelInSession(model.id, {
                            detected: session.detected,
                            pinnedProtocol: session.pinnedProtocol,
                            auth: session.auth,
                          })
                        }
                        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] transition-colors hover:bg-foreground/[0.04]"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          {isRunning ? (
                            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
                          ) : res?.status === 'passed' ? (
                            res.modelMismatch ? (
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-status-cooling" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-status-active" />
                            )
                          ) : res?.status === 'failed' ? (
                            <XCircle className="h-3.5 w-3.5 shrink-0 text-status-dead" />
                          ) : (
                            <Play className="h-3 w-3 shrink-0 text-muted-foreground/70" />
                          )}
                          <code className="truncate font-mono text-[11px] font-medium text-foreground">
                            {model.id}
                          </code>
                        </div>

                        <div className="shrink-0 font-mono text-[10px]">
                          {isRunning ? (
                            <span className="text-primary">
                              {t('lab.models.probing')}
                            </span>
                          ) : res?.status === 'passed' ? (
                            res.modelMismatch && res.returnedModel ? (
                              <span className="rounded bg-status-cooling/15 px-1.5 py-px font-sans text-status-cooling">
                                {t('lab.models.returnedModelMismatch', {
                                  model: res.returnedModel,
                                })}
                              </span>
                            ) : (
                              <span className="tabular text-status-active">
                                {formatLatencyMs(res.ttftMs)}
                                {res.tokensPerSec !== null
                                  ? ` · ${res.tokensPerSec.toFixed(1)} tok/s`
                                  : ''}
                              </span>
                            )
                          ) : res?.status === 'failed' ? (
                            <span className="rounded bg-status-dead/12 px-1.5 py-px font-sans text-status-dead">
                              {res.httpStatus ? `${res.httpStatus} · ` : ''}
                              {res.errorCategory
                                ? t(errorCategoryLabelKey(res.errorCategory))
                                : t('lab.models.failed')}
                            </span>
                          ) : (
                            <span className="text-muted-foreground/60">
                              {t('lab.models.testOne')}
                            </span>
                          )}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>

              <div className="flex items-center justify-between gap-2 border-t border-border/50 bg-foreground/[0.02] px-2.5 py-1.5">
                <button
                  type="button"
                  onClick={() => void handleCopyMiniReport()}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                >
                  <ClipboardCopy className="h-3 w-3" />
                  <span>{t('lab.actionBar.copyReport')}</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    onHandoffToMain({
                      screen: 'lab',
                      text:
                        session.rawInputText ??
                        session.detected.normalizedBaseUrl,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-md bg-primary/12 px-2 py-1 text-[10.5px] font-medium text-primary transition-colors hover:bg-primary/20"
                >
                  <span>{t('menubar.continueInLab')}</span>
                  <ExternalLink className="h-2.5 w-2.5" />
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {/* Segmented Switcher: Saved Presets vs Recent Runs */}
            <div role="tablist" className="seg-track w-full">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'presets'}
                data-active={tab === 'presets'}
                onClick={() => setTab('presets')}
                className="seg-item flex-1 justify-center gap-1.5 py-1 text-[11px]"
              >
                <Bookmark className="h-3 w-3" aria-hidden />
                <span>{t('menubar.presetsTab')}</span>
                <span className="tabular font-mono text-[10px] opacity-75">
                  {presets.length}
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'recent'}
                data-active={tab === 'recent'}
                onClick={() => setTab('recent')}
                className="seg-item flex-1 justify-center gap-1.5 py-1 text-[11px]"
              >
                <History className="h-3 w-3" aria-hidden />
                <span>{t('menubar.recentTab')}</span>
                <span className="tabular font-mono text-[10px] opacity-75">
                  {recentRuns.length}
                </span>
              </button>
            </div>

            {tab === 'presets' ? (
              presets.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border/65 px-4 py-8 text-center text-[11.5px] leading-relaxed text-muted-foreground">
                  {t('menubar.emptyPresets')}
                </div>
              ) : (
                <ul className="space-y-1.5">
                  {presets.map((preset) => {
                    const copyToken = `preset:${preset.id}`;
                    const isCopied = copiedId === copyToken;
                    return (
                      <li
                        key={preset.id}
                        className="group flex items-center justify-between gap-2 rounded-xl border border-border/55 bg-card/65 px-2.5 py-2 transition-colors hover:border-border hover:bg-card/95"
                      >
                        <button
                          type="button"
                          onClick={() => handleQuickTestPresetHere(preset)}
                          title={t('menubar.quickLoadHere')}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-border/55 bg-background/80">
                            <VendorIcon
                              vendorHint={preset.vendorHint}
                              baseUrl={preset.baseUrl}
                              size={14}
                            />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[12px] font-medium text-foreground group-hover:text-primary">
                                {preset.label}
                              </span>
                              {preset.protocolHint && (
                                <span className="shrink-0 rounded bg-primary/10 px-1 py-px text-[9.5px] font-medium text-primary">
                                  {t(
                                    protocolShortLabelKey(preset.protocolHint),
                                  )}
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 truncate font-mono text-[10px] text-muted-foreground">
                              {preset.keyMasked && (
                                <span className="inline-flex shrink-0 items-center gap-0.5">
                                  <KeyRound className="h-2.5 w-2.5 opacity-65" />
                                  {preset.keyMasked}
                                </span>
                              )}
                              <span className="truncate opacity-75">
                                · {preset.baseUrl}
                              </span>
                            </div>
                          </div>
                        </button>

                        <div className="flex shrink-0 items-center gap-1">
                          {preset.hasKey && (
                            <button
                              type="button"
                              onClick={() =>
                                handleCopyFullKey(
                                  copyToken,
                                  { kind: 'preset', presetId: preset.id },
                                  preset.keyMasked,
                                )
                              }
                              title={t('keyCopy.copyFullKey')}
                              aria-label={t('keyCopy.copyFullKey')}
                              className={cn(
                                'inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[10.5px] font-medium transition-colors',
                                isCopied
                                  ? 'border-status-active/35 bg-status-active/12 text-status-active'
                                  : 'border-border/70 bg-background/80 text-foreground/85 hover:border-primary/40 hover:text-primary',
                              )}
                            >
                              {isCopied ? (
                                <Check className="h-2.5 w-2.5" />
                              ) : (
                                <Copy className="h-2.5 w-2.5" />
                              )}
                              <span>
                                {isCopied
                                  ? t('common.copied')
                                  : t('keyCopy.copyKeyShort')}
                              </span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleQuickTestPresetHere(preset)}
                            title={t('menubar.quickLoadHere')}
                            aria-label={t('menubar.quickLoadHere')}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-primary transition-colors hover:bg-primary/12"
                          >
                            <Zap className="h-3 w-3" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )
            ) : recentRuns.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border/65 px-4 py-8 text-center text-[11.5px] text-muted-foreground">
                {t('menubar.emptyRecent')}
              </div>
            ) : (
              <ul className="space-y-1.5">
                {recentRuns.map((run) => {
                  const copyToken = `run:${run.id}`;
                  const isCopied = copiedId === copyToken;
                  const runAuth: EndpointAuth = run.hasKey
                    ? { kind: 'historyRun', runId: run.id }
                    : run.presetId
                      ? { kind: 'preset', presetId: run.presetId }
                      : { kind: 'none' };
                  return (
                    <li
                      key={run.id}
                      className="group flex items-center justify-between gap-2 rounded-xl border border-border/55 bg-card/65 px-2.5 py-2 transition-colors hover:border-border hover:bg-card/95"
                    >
                      <HistoryRunModelsHoverCard run={run} side="bottom">
                        <button
                          type="button"
                          onClick={() =>
                            onHandoffToMain({
                              screen: 'history',
                              historyRunId: run.id,
                            })
                          }
                          title={t('menubar.openRunDetail')}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-border/55 bg-background/80">
                            <VendorIcon
                              vendorHint={run.vendorHint}
                              baseUrl={run.baseUrl}
                              size={14}
                            />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="truncate text-[12px] font-medium text-foreground group-hover:text-primary">
                                {run.host}
                              </span>
                              <span className="tabular shrink-0 font-mono text-[10.5px] text-muted-foreground">
                                <span className="font-semibold text-status-active">
                                  {run.modelsPassed}
                                </span>
                                /{run.modelsTotal}
                              </span>
                            </div>
                            <div className="mt-1 flex items-center gap-2">
                              <PassBar
                                passed={run.modelsPassed}
                                failed={run.modelsFailed}
                                total={run.modelsTotal}
                                className="flex-1"
                              />
                              {run.keyMasked && (
                                <span className="shrink-0 font-mono text-[9.5px] text-muted-foreground">
                                  {run.keyMasked}
                                </span>
                              )}
                            </div>
                          </div>
                        </button>
                      </HistoryRunModelsHoverCard>

                      {runAuth.kind !== 'none' && (
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyFullKey(copyToken, runAuth, run.keyMasked)
                          }
                          title={t('keyCopy.copyFullKey')}
                          aria-label={t('keyCopy.copyFullKey')}
                          className={cn(
                            'inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-2 text-[10.5px] font-medium transition-colors',
                            isCopied
                              ? 'border-status-active/35 bg-status-active/12 text-status-active'
                              : 'border-border/70 bg-background/80 text-foreground/85 hover:border-primary/40 hover:text-primary',
                          )}
                        >
                          {isCopied ? (
                            <Check className="h-2.5 w-2.5" />
                          ) : (
                            <Copy className="h-2.5 w-2.5" />
                          )}
                          <span>
                            {isCopied
                              ? t('common.copied')
                              : t('keyCopy.copyKeyShort')}
                          </span>
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Bottom Raycast-style Micro Footer */}
      <footer className="flex shrink-0 items-center justify-between border-t border-border/50 bg-foreground/[0.02] px-3.5 py-1.5 text-[10.5px] text-muted-foreground dark:bg-white/[0.025]">
        <span>{t('menubar.footerHint')}</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onHandoffToMain({ screen: 'history' })}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
          >
            <History className="h-3 w-3" />
            <span>{t('menubar.navHistory')}</span>
          </button>
          <button
            type="button"
            onClick={() => onHandoffToMain({ screen: 'settings' })}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
          >
            <Settings2 className="h-3 w-3" />
            <span>{t('menubar.navSettings')}</span>
          </button>
        </div>
      </footer>
    </div>
  );
}

/**
 * Standalone entrypoint rendered inside Tauri's `tray-popover` window (`index.html?window=tray`).
 */
export function MenuBarPopoverApp() {
  const [theme] = useTheme();
  useLanguageSync();

  const handleHandoffToMain = useCallback((args: OpenMainWindowArgs) => {
    void getIpc().appOpenMainWindow(args);
  }, []);

  const handleDismiss = useCallback(() => {
    void getIpc().appHideTrayPopover();
  }, []);

  return (
    <TooltipProvider delayDuration={200}>
      <div
        className={cn(
          'flex h-screen w-screen overflow-hidden',
          !isTauri() && 'items-start justify-center bg-background/60 pt-6',
        )}
      >
        <div
          className={cn(
            'workbench-canvas overflow-hidden rounded-[16px] border border-border/75 shadow-2xl',
            isTauri() ? 'h-full w-full' : 'h-[516px] w-[384px]',
          )}
        >
          <MenuBarPopoverPanel
            onHandoffToMain={handleHandoffToMain}
            onDismiss={handleDismiss}
          />
          <Toaster
            position="top-center"
            theme={theme}
            className="app-toaster"
            icons={TOAST_ICONS}
          />
        </div>
      </div>
    </TooltipProvider>
  );
}

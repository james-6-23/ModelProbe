import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  Clock,
  KeyRound,
  Loader2,
  Play,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useInvalidateProbeHistory, useSettings } from '@/hooks/useIpc';
import { useTauriEvent } from '@/hooks/useTauriEvent';
import { getIpc, isTauri } from '@/lib/ipc';
import { CLIENT_IDENTITY_PRESETS } from '@/lib/clientIdentities';
import { getUiPreferences, useUiPreferences } from '@/lib/preferences';
import type {
  BalanceSnapshot,
  CapabilityBadge,
  DetectedEndpoint,
  DiscoveredModel,
  EndpointAuth,
  EndpointPresetSummary,
  Language,
  ParsedEndpointInput,
  ProbeModelResult,
  ProbeProfile,
  ProbeRunSummary,
  ProtocolKind,
  TesterClipboardPeek,
  TesterProbeProgress,
} from '@/lib/ipc/types';
import { useTranslation } from '@/lib/i18n';
import {
  copyClientSnippetViaBackend,
  copyFullKeyViaBackend,
  type ClientSnippetTarget,
} from '@/lib/tester/clientSnippets';
import {
  detectTierProvider,
  inferProviderTierFromResult,
  inferProviderTierFromResults,
  pickTierProbeModel,
  preferredTierProbeProtocol,
} from '@/lib/tester/providerTier';
import {
  detectMaskedKeyTokens,
  extractHost,
  maskApiKey,
  parseEndpointInput,
} from '@/lib/tester/parser';
import {
  providerDisplayName,
  type BuiltinProviderPreset,
} from '@/lib/tester/providerCatalog';
import { buildCopyReportPayload, type ReportFormat } from '@/lib/tester/report';
import { newProbeRunId } from '@/lib/tester/runId';
import {
  batchProtocols,
  hasMixedProtocols,
  modelProtocolOverrides,
} from '@/lib/tester/protocols';
import { useWorkbench, useWorkbenchActions } from '@/stores/workbenchStore';
import { KeyPoolPanel } from '@/features/endpoint-lab/KeyPoolPanel';
import { LabActionBar } from '@/features/endpoint-lab/LabActionBar';
import { LabHistoryRail } from '@/features/endpoint-lab/LabHistoryRail';
import { ModelInspectorDrawer } from '@/features/endpoint-lab/ModelInspectorDrawer';
import { ModelList } from '@/features/endpoint-lab/ModelList';
import { OmniPasteBar, VendorIcon } from '@/features/endpoint-lab/OmniPasteBar';
import { ProtocolStrip } from '@/features/endpoint-lab/ProtocolStrip';
import { catalogModelToCapabilities } from '@/features/endpoint-lab/catalogUtils';
import {
  DEEP_PROBE_CAPABILITIES,
  isImageGenModelId,
  isTtsModelId,
  protocolShortLabelKey,
  type DeepProbeCapability,
  type ProtocolSelection,
} from '@/features/endpoint-lab/types';
import { cn, formatRelative } from '@/lib/utils';

/** Batch window for `tester:probe-progress` events (see flushPendingProgress). */
const PROBE_PROGRESS_FLUSH_MS = 100;

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

function currentLanguage(lng: string): Language {
  return lng === 'zh-CN' || lng.startsWith('zh') ? 'zh-CN' : 'en';
}

function inferManualCapabilities(modelId: string): CapabilityBadge[] {
  const lower = modelId.toLowerCase();
  const caps: CapabilityBadge[] = [];
  const add = (capability: CapabilityBadge['capability']) =>
    caps.push({ capability, source: 'inferred', detail: null });

  if (isTtsModelId(modelId)) {
    add('tts');
    return caps;
  }
  if (isImageGenModelId(modelId)) {
    add('imageGen');
    return caps;
  }
  if (lower.includes('embed')) {
    add('embedding');
    return caps;
  }
  if (lower.includes('rerank')) {
    add('rerank');
    return caps;
  }

  if (
    lower.includes('claude-3') ||
    lower.includes('claude-4') ||
    lower.includes('claude-5') ||
    lower.includes('claude-sonnet-') ||
    lower.includes('claude-opus-') ||
    lower.includes('claude-haiku-') ||
    lower.includes('claude-fable') ||
    lower.includes('gpt-4o') ||
    lower.includes('gpt-4.1') ||
    lower.includes('gpt-5') ||
    lower.includes('gpt-6') ||
    lower.includes('gemini-2') ||
    lower.includes('gemini-3') ||
    lower.includes('gemini-4') ||
    lower.includes('gemini-1.5') ||
    lower.includes('vision') ||
    lower.includes('vl')
  ) {
    add('vision');
  }
  if (
    lower.includes('claude') ||
    lower.includes('gpt-') ||
    lower.includes('gemini') ||
    lower.includes('deepseek') ||
    lower.includes('qwen') ||
    lower.includes('minimax') ||
    lower.includes('glm') ||
    lower.includes('kimi')
  ) {
    add('tools');
  }
  if (
    /^o[134]/.test(lower) ||
    lower.includes('r1') ||
    lower.includes('reasoner') ||
    lower.includes('thinking') ||
    lower.includes('gpt-5') ||
    lower.includes('gpt-6') ||
    lower.includes('claude-sonnet-4') ||
    lower.includes('claude-opus-4') ||
    lower.includes('claude-sonnet-5') ||
    lower.includes('claude-opus-5') ||
    lower.includes('claude-haiku-5') ||
    lower.includes('claude-fable') ||
    lower.includes('claude-3-7') ||
    lower.includes('gemini-2.5') ||
    lower.includes('gemini-3') ||
    lower.includes('gemini-4') ||
    lower.includes('deepseek-v4') ||
    lower.includes('deepseek-flash')
  ) {
    add('reasoning');
  }
  if (
    lower.includes('claude-3') ||
    lower.includes('claude-4') ||
    lower.includes('claude-5') ||
    lower.includes('claude-sonnet-') ||
    lower.includes('claude-opus-') ||
    lower.includes('claude-fable') ||
    lower.includes('gemini-2') ||
    lower.includes('gemini-3') ||
    lower.includes('gemini-4') ||
    lower.includes('gpt-5') ||
    lower.includes('gpt-6')
  ) {
    add('files');
  }
  return caps;
}

export interface EndpointLabScreenProps {
  /** True when the Lab tab is currently visible; kept mounted in background when false. */
  isActive?: boolean;
}

export function EndpointLabScreen({ isActive = true }: EndpointLabScreenProps) {
  const { t, i18n } = useTranslation();
  const wb = useWorkbench(
    'labHistoryOpen',
    'labResetNonce',
    'pendingLabAction',
  );
  const wbActions = useWorkbenchActions();
  const invalidateHistory = useInvalidateProbeHistory();
  const settingsQuery = useSettings();
  const lang = currentLanguage(i18n.language);

  const activeProxyLabel = useMemo(() => {
    const proxy = settingsQuery.data?.proxy;
    if (!proxy || proxy.mode !== 'custom' || !proxy.url.trim()) return null;
    try {
      const parsed = new URL(proxy.url.trim());
      return parsed.port
        ? `${parsed.hostname}:${parsed.port}`
        : parsed.hostname;
    } catch {
      return proxy.url.trim();
    }
  }, [settingsQuery.data?.proxy]);

  // Clipboard peek
  const [clipboardPeek, setClipboardPeek] =
    useState<TesterClipboardPeek | null>(null);
  const [clipboardDismissed, setClipboardDismissed] = useState(false);
  const dismissedClipboardSigRef = useRef<string | null>(null);

  // Endpoint session state
  const [baseUrl, setBaseUrl] = useState('');
  const [rawUrlMode, setRawUrlMode] = useState(false);
  const [apiKeys, setApiKeys] = useState<string[]>([]);
  const [activeKeyIndex, setActiveKeyIndex] = useState(0);
  const [vendorHint, setVendorHint] = useState<string | null>(null);
  const [candidateModels, setCandidateModels] = useState<string[]>([]);
  const [awaitingProviderChoice, setAwaitingProviderChoice] = useState(false);

  // Preset-backed auth state (plaintext stays in Rust SQLite)
  const [presetId, setPresetId] = useState<string | null>(null);
  const [presetLabel, setPresetLabel] = useState<string | null>(null);
  const [presetKeyMasked, setPresetKeyMasked] = useState<string | null>(null);
  // History-run-backed auth state (plaintext stays in Rust SQLite)
  const [historyRunId, setHistoryRunId] = useState<string | null>(null);
  const [historyRunKeyMasked, setHistoryRunKeyMasked] = useState<string | null>(
    null,
  );

  // Detection & model probe state
  const [detecting, setDetecting] = useState(false);
  const [detected, setDetected] = useState<DetectedEndpoint | null>(null);
  const [protocolSelection, setProtocolSelection] =
    useState<ProtocolSelection>('auto');

  const uiPrefs = useUiPreferences();
  const [profile, setProfile] = useState<ProbeProfile>(
    () => getUiPreferences().defaultLabProfile,
  );
  const [deepCapabilities, setDeepCapabilities] = useState<
    DeepProbeCapability[]
  >(['vision', 'tools', 'reasoning', 'structuredOutput']);
  const [customPrompt, setCustomPrompt] = useState(
    () => getUiPreferences().defaultLabPrompt,
  );
  const lastDefaultPromptRef = useRef(uiPrefs.defaultLabPrompt);
  useEffect(() => {
    if (uiPrefs.defaultLabPrompt === lastDefaultPromptRef.current) return;
    const prevDefault = lastDefaultPromptRef.current;
    lastDefaultPromptRef.current = uiPrefs.defaultLabPrompt;
    setCustomPrompt((cur) =>
      cur === prevDefault ? uiPrefs.defaultLabPrompt : cur,
    );
  }, [uiPrefs.defaultLabPrompt]);
  const [concurrency, setConcurrency] = useState(
    () => getUiPreferences().defaultLabConcurrency,
  );
  /**
   * Wire-client identity override (User-Agent) for this session's runs —
   * the "spoofed client" option for relays that whitelist Coding CLIs.
   * `null` = the honest `ModelProbe/<version>` default. The toolbar picker
   * in ModelList sets it; history restore reproduces the run's recorded UA.
   */
  const [clientIdentity, setClientIdentity] = useState<string | null>(
    () => getUiPreferences().defaultLabClientIdentity,
  );
  // Selecting a wire-client preset also nudges the protocol switch to the
  // path that client natively speaks (Codex CLI → Responses, Claude Code →
  // Messages); presets without a preference leave the selection untouched.
  const handleClientIdentityChange = useCallback((ua: string | null) => {
    setClientIdentity(ua);
    if (ua === null) return;
    const preset = CLIENT_IDENTITY_PRESETS.find((p) => p.userAgent === ua);
    if (preset?.preferredProtocol) {
      setProtocolSelection(preset.preferredProtocol);
    }
  }, []);

  const [autoTestTop3, setAutoTestTop3] = useState(
    () => getUiPreferences().defaultLabAutoTestTop3,
  );

  const [selectedModels, setSelectedModels] = useState<Set<string>>(new Set());
  const [manualModels, setManualModels] = useState<DiscoveredModel[]>([]);
  const [results, setResults] = useState<Record<string, ProbeModelResult>>({});
  const [testedOrder, setTestedOrder] = useState<string[]>([]);
  const [runningModels, setRunningModels] = useState<Set<string>>(new Set());
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [probeProgress, setProbeProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);

  // Report options
  const [reportFormat, setReportFormat] = useState<ReportFormat>(
    () => getUiPreferences().defaultReportFormat,
  );
  const [includeFullKey, setIncludeFullKey] = useState(false);
  const [testedOnly, setTestedOnly] = useState(false);

  // Inspector drawer
  const [inspectedModelId, setInspectedModelId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<'playground' | 'inspect'>(
    'playground',
  );
  const [visibleModelIds, setVisibleModelIds] = useState<string[]>([]);
  const [maskedKeySamples, setMaskedKeySamples] = useState<string[]>([]);
  const [keyPoolOpen, setKeyPoolOpen] = useState(false);

  // Presets & History rail data
  const [presets, setPresets] = useState<EndpointPresetSummary[]>([]);
  const [history, setHistory] = useState<ProbeRunSummary[]>([]);
  const [savingPreset, setSavingPreset] = useState(false);
  const [checkingTier, setCheckingTier] = useState(false);

  // The run whose progress events we accept. Set synchronously, before the
  // probe command is invoked, from a client-generated id — so the very first
  // progress event is already filtered, and a run can be cancelled before
  // the command returns. `null` means no run is in flight.
  const activeRunIdRef = useRef<string | null>(null);
  // Monotonic token for runDetect: only the latest request may apply its
  // result or clear `detecting`.
  const detectSeqRef = useRef(0);
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null);
  const lastResetNonceRef = useRef(wb.labResetNonce);

  const activeKey = apiKeys[activeKeyIndex] ?? '';
  const storedKeyMasked =
    (presetId !== null ? presetKeyMasked : null) ??
    (historyRunId !== null ? historyRunKeyMasked : null);
  const effectiveProtocol: ProtocolKind =
    protocolSelection === 'auto'
      ? (detected?.preferredProtocol ?? 'openaiChat')
      : protocolSelection;
  const autoProtocols = useMemo(
    () =>
      protocolSelection === 'auto' && detected
        ? modelProtocolOverrides(detected)
        : undefined,
    [detected, protocolSelection],
  );

  const buildAuth = useCallback(
    (overrideKey?: string, overridePresetId?: string | null): EndpointAuth => {
      const k = (overrideKey ?? activeKey).trim();
      if (k) return { kind: 'ephemeral', apiKey: k };
      if (overridePresetId !== undefined) {
        return overridePresetId !== null
          ? { kind: 'preset', presetId: overridePresetId }
          : { kind: 'none' };
      }
      if (presetId !== null && presetKeyMasked !== null) {
        return { kind: 'preset', presetId };
      }
      if (historyRunId !== null && historyRunKeyMasked !== null) {
        return { kind: 'historyRun', runId: historyRunId };
      }
      return { kind: 'none' };
    },
    [activeKey, presetId, presetKeyMasked, historyRunId, historyRunKeyMasked],
  );

  const refreshSavedLists = useCallback(async () => {
    try {
      const ipc = getIpc();
      const [presetList, historyList] = await Promise.all([
        ipc.testerPresetsList(),
        ipc.testerHistoryList({ limit: 30 }),
      ]);
      setPresets(presetList);
      setHistory(historyList);
    } catch (err) {
      toast.error(t('lab.toast.savedListsFailed'), {
        id: 'lab-saved-lists-failed',
        description: err instanceof Error ? err.message : String(err),
        action: {
          label: t('common.retry'),
          onClick: () => void refreshSavedListsRef.current(),
        },
      });
    }
  }, [t]);
  const refreshSavedListsRef = useRef(refreshSavedLists);
  refreshSavedListsRef.current = refreshSavedLists;

  const clipboardPeekSig = (peek: TesterClipboardPeek) =>
    `${peek.host ?? ''}|${peek.keyCount}|${peek.vendorHint ?? ''}|${peek.protocolHint ?? ''}`;

  const clipboardPeekInFlightRef = useRef(false);

  const refreshClipboardPeek = useCallback(async () => {
    if (clipboardPeekInFlightRef.current) return;
    clipboardPeekInFlightRef.current = true;
    try {
      const peek = await getIpc().testerPeekClipboard();
      setClipboardPeek((prev) => {
        if (
          prev &&
          prev.detected === peek.detected &&
          prev.host === peek.host &&
          prev.keyCount === peek.keyCount &&
          prev.vendorHint === peek.vendorHint &&
          prev.protocolHint === peek.protocolHint
        ) {
          return prev;
        }
        return peek;
      });
      if (!peek.detected) {
        dismissedClipboardSigRef.current = null;
        setClipboardDismissed(false);
        return;
      }
      const sig = clipboardPeekSig(peek);
      if (dismissedClipboardSigRef.current !== sig) {
        dismissedClipboardSigRef.current = null;
        setClipboardDismissed(false);
      }
    } catch {
      /* clipboard may be unavailable */
    } finally {
      clipboardPeekInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    void refreshSavedLists();
  }, [refreshSavedLists]);

  useEffect(() => {
    if (!isActive || !uiPrefs.labClipboardPeek) {
      if (!uiPrefs.labClipboardPeek) setClipboardPeek(null);
      return;
    }
    void refreshClipboardPeek();
    const windowFocusedRef = {
      current: typeof document !== 'undefined' ? document.hasFocus() : true,
    };
    const onFocus = () => {
      windowFocusedRef.current = true;
      void refreshClipboardPeek();
    };
    const onBlur = () => {
      windowFocusedRef.current = false;
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshClipboardPeek();
      }
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);

    let unlistenTauriFocus: (() => void) | null = null;
    let disposed = false;
    let pollTimer: number | null = null;

    if (isTauri()) {
      void import('@tauri-apps/api/window')
        .then(({ getCurrentWindow }) =>
          getCurrentWindow().onFocusChanged(({ payload: focused }) => {
            windowFocusedRef.current = focused;
            if (focused) {
              void refreshClipboardPeek();
            }
          }),
        )
        .then((unlisten) => {
          if (disposed) {
            unlisten();
          } else {
            unlistenTauriFocus = unlisten;
          }
        })
        .catch(() => {
          /* ignore outside Tauri */
        });

      // Only poll while the window is actively focused; background / hidden
      // windows sleep with zero IPC wakeups and refresh immediately on focus.
      pollTimer = window.setInterval(() => {
        if (
          windowFocusedRef.current &&
          document.visibilityState === 'visible'
        ) {
          void refreshClipboardPeek();
        }
      }, 5000);
    }

    return () => {
      disposed = true;
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (unlistenTauriFocus) unlistenTauriFocus();
      if (pollTimer !== null) window.clearInterval(pollTimer);
    };
  }, [isActive, refreshClipboardPeek, uiPrefs.labClipboardPeek]);

  // Subscribe to streaming probe progress events. Strictly filtered by the
  // active run id: events from a cancelled/superseded run (or any run this
  // screen did not start) are dropped.
  // Progress arrives as one event per model transition. Buffer them and apply
  // the whole batch once per PROBE_PROGRESS_FLUSH_MS: a run with many models
  // then costs one screen render per flush instead of one per event (each of
  // which also copied the whole `results` map).
  const pendingProgressRef = useRef<TesterProbeProgress[]>([]);
  const progressFlushTimerRef = useRef<number | null>(null);

  const discardPendingProgress = useCallback(() => {
    if (progressFlushTimerRef.current !== null) {
      window.clearTimeout(progressFlushTimerRef.current);
      progressFlushTimerRef.current = null;
    }
    pendingProgressRef.current = [];
  }, []);

  const flushPendingProgress = useCallback(() => {
    if (progressFlushTimerRef.current !== null) {
      window.clearTimeout(progressFlushTimerRef.current);
      progressFlushTimerRef.current = null;
    }
    const batch = pendingProgressRef.current;
    pendingProgressRef.current = [];
    // Re-check the active run: a batch must never apply after its run was
    // cancelled or superseded.
    const runId = activeRunIdRef.current;
    const events =
      runId === null ? [] : batch.filter((ev) => ev.runId === runId);
    const last = events[events.length - 1];
    if (!last) return;

    setProbeProgress({ completed: last.completed, total: last.total });
    setRunningModels((prev) => {
      let next: Set<string> | null = null;
      for (const ev of events) {
        const current = next ?? prev;
        if (ev.phase === 'running') {
          if (current.has(ev.modelId)) continue;
          next = next ?? new Set(prev);
          next.add(ev.modelId);
        } else {
          if (!current.has(ev.modelId)) continue;
          next = next ?? new Set(prev);
          next.delete(ev.modelId);
        }
      }
      return next ?? prev;
    });

    const finished = events.flatMap((ev) =>
      ev.phase !== 'running' && ev.result ? [ev.result] : [],
    );
    if (finished.length > 0) {
      setResults((prev) => {
        const next = { ...prev };
        for (const res of finished) next[res.modelId] = res;
        return next;
      });
      setTestedOrder((prev) => {
        let next = prev;
        for (const res of finished) {
          if (!next.includes(res.modelId)) {
            next =
              next === prev ? [...prev, res.modelId] : [...next, res.modelId];
          }
        }
        return next;
      });
    }
  }, []);

  useTauriEvent('tester:probe-progress', (ev) => {
    if (
      activeRunIdRef.current === null ||
      ev.runId !== activeRunIdRef.current
    ) {
      return;
    }
    pendingProgressRef.current.push(ev);
    if (progressFlushTimerRef.current === null) {
      progressFlushTimerRef.current = window.setTimeout(
        flushPendingProgress,
        PROBE_PROGRESS_FLUSH_MS,
      );
    }
  });

  useEffect(() => discardPendingProgress, [discardPendingProgress]);

  /**
   * Abandon the in-flight probe run (if any): ask the backend to stop it and
   * immediately stop accepting its progress events and final results.
   */
  const cancelActiveRun = useCallback(() => {
    const runId = activeRunIdRef.current;
    if (runId === null) return;
    activeRunIdRef.current = null;
    discardPendingProgress();
    void getIpc()
      .testerCancelProbe({ runId })
      .catch(() => {
        /* already finished */
      });
    setActiveRunId(null);
    setRunningModels(new Set());
    setProbeProgress(null);
  }, [discardPendingProgress]);

  // Reset session when TopBar "New Session" is clicked
  useEffect(() => {
    if (wb.labResetNonce === lastResetNonceRef.current) return;
    lastResetNonceRef.current = wb.labResetNonce;
    cancelActiveRun();
    // Invalidate any in-flight detect so it cannot repopulate the session.
    detectSeqRef.current += 1;
    setDetecting(false);
    setBaseUrl('');
    setRawUrlMode(false);
    setApiKeys([]);
    setActiveKeyIndex(0);
    setVendorHint(null);
    setCandidateModels([]);
    setAwaitingProviderChoice(false);
    setPresetId(null);
    setPresetLabel(null);
    setPresetKeyMasked(null);
    setHistoryRunId(null);
    setHistoryRunKeyMasked(null);
    setDetected(null);
    setCustomPrompt(getUiPreferences().defaultLabPrompt);
    setManualModels([]);
    setProtocolSelection('auto');
    setSelectedModels(new Set());
    setResults({});
    setTestedOrder([]);
    setRunningModels(new Set());
    setProbeProgress(null);
    setInspectedModelId(null);
    setMaskedKeySamples([]);
    setKeyPoolOpen(false);
  }, [wb.labResetNonce, cancelActiveRun]);

  const runProbeForModels = useCallback(
    async (
      modelIds: string[],
      overrides?: {
        baseUrl?: string;
        rawUrlMode?: boolean;
        auth?: EndpointAuth;
        protocol?: ProtocolKind;
        discovered?: DetectedEndpoint;
        presetId?: string | null;
        vendorHint?: string | null;
        balance?: BalanceSnapshot | null;
        profile?: ProbeProfile;
        saveHistory?: boolean;
      },
    ): Promise<ProbeModelResult[] | null> => {
      if (modelIds.length === 0) return null;
      // One run at a time: every run-starting control is disabled while
      // probing, and this ref check also blocks a second click that lands
      // before React has re-rendered.
      if (activeRunIdRef.current !== null) return null;
      const targetUrl = (overrides?.baseUrl ?? baseUrl).trim();
      if (!targetUrl) return null;
      const targetRaw = overrides?.rawUrlMode ?? rawUrlMode;
      const targetAuth = overrides?.auth ?? buildAuth();
      // Auto-test may run before the new discovery reaches React state.
      const routes = overrides?.protocol
        ? { protocol: overrides.protocol }
        : overrides?.discovered
          ? batchProtocols(
              modelIds,
              overrides.discovered.preferredProtocol,
              modelProtocolOverrides(overrides.discovered),
            )
          : batchProtocols(modelIds, effectiveProtocol, autoProtocols);
      const targetPresetId =
        overrides?.presetId !== undefined ? overrides.presetId : presetId;
      const targetVendor =
        overrides?.vendorHint !== undefined ? overrides.vendorHint : vendorHint;
      const targetProfile = overrides?.profile ?? profile;
      const targetSaveHistory = overrides?.saveHistory ?? true;

      const runId = newProbeRunId();
      activeRunIdRef.current = runId;
      setActiveRunId(runId);
      setProbeProgress({ completed: 0, total: modelIds.length });
      setRunningModels(new Set(modelIds));

      try {
        const out = await getIpc().testerProbeModels({
          runId,
          baseUrl: targetUrl,
          rawUrlMode: targetRaw,
          auth: targetAuth,
          ...routes,
          models: modelIds,
          profile: targetProfile,
          customPrompt:
            targetProfile !== 'ping' && customPrompt.trim()
              ? customPrompt.trim()
              : null,
          concurrency,
          language: lang,
          activeCapabilities: targetProfile === 'deep' ? deepCapabilities : [],
          clientIdentity,
          presetId: targetPresetId,
          vendorHint: targetVendor,
          saveHistory: targetSaveHistory,
          balance:
            overrides?.balance !== undefined
              ? overrides.balance
              : (detected?.balance ?? null),
        });
        if (out.historyId) void invalidateHistory();
        // Cancelled by a new detect / session reset: the results belong to
        // a session the user has already left. History still refreshes.
        if (activeRunIdRef.current !== runId) {
          if (out.historyId) void refreshSavedLists();
          return null;
        }
        const merged: Record<string, ProbeModelResult> = {};
        for (const r of out.results) {
          merged[r.modelId] = r;
        }
        setResults((prev) => ({ ...prev, ...merged }));
        setTestedOrder((prev) => {
          const next = [...prev];
          for (const r of out.results) {
            if (!next.includes(r.modelId)) next.push(r.modelId);
          }
          return next;
        });
        if (out.historyId) {
          void refreshSavedLists();
          const historyId = out.historyId;
          const passed = out.results.filter(
            (r) => r.status === 'passed',
          ).length;
          toast.success(
            t('lab.toast.runRecorded', {
              passed,
              total: out.results.length,
            }),
            {
              id: 'lab-run-recorded',
              action: {
                label: t('lab.toast.viewRecord'),
                onClick: () => wbActions.openHistoryRun(historyId),
              },
            },
          );
        }
        return out.results;
      } catch (err) {
        if (activeRunIdRef.current === runId) {
          toast.error(err instanceof Error ? err.message : String(err));
        }
        return null;
      } finally {
        // Only tear down state that still belongs to this run.
        if (activeRunIdRef.current === runId) {
          // Apply any buffered events for this run before tearing it down,
          // so the last results are not lost to the flush timer.
          flushPendingProgress();
          activeRunIdRef.current = null;
          setActiveRunId(null);
          setRunningModels(new Set());
          setProbeProgress(null);
        }
      }
    },
    [
      baseUrl,
      rawUrlMode,
      buildAuth,
      effectiveProtocol,
      autoProtocols,
      clientIdentity,
      presetId,
      vendorHint,
      profile,
      customPrompt,
      concurrency,
      lang,
      deepCapabilities,
      refreshSavedLists,
      detected,
      invalidateHistory,
      t,
      wbActions,
      flushPendingProgress,
    ],
  );

  const runDetect = useCallback(
    async (opts: {
      baseUrl: string;
      rawUrlMode: boolean;
      auth: EndpointAuth;
      protocolHint: ProtocolKind | null;
      vendorHint: string | null;
      candidateModels: string[];
      presetId?: string | null;
      triggerAutoTest?: boolean;
      /** Select exactly these models (e.g. re-testing a history run). */
      preselectModels?: string[];
    }) => {
      const trimmedUrl = opts.baseUrl.trim();
      if (!trimmedUrl) return;
      const seq = ++detectSeqRef.current;
      // A new endpoint invalidates any probe still running against the old one.
      cancelActiveRun();
      setDetecting(true);
      setManualModels([]);
      setResults({});
      setTestedOrder([]);
      try {
        const res = await getIpc().testerDetectEndpoint({
          onBalance: (endpoint, balance) => {
            if (seq !== detectSeqRef.current) return;
            setDetected((current) =>
              current === endpoint ? { ...current, balance } : current,
            );
          },
          baseUrl: trimmedUrl,
          rawUrlMode: opts.rawUrlMode,
          auth: opts.auth,
          protocolHint: opts.protocolHint,
          vendorHint: opts.vendorHint,
          candidateModels: opts.candidateModels,
          clientIdentity,
        });
        if (seq !== detectSeqRef.current) return;
        setDetected(res);
        setBaseUrl(res.normalizedBaseUrl);
        setRawUrlMode(res.rawUrlMode);
        setVendorHint(res.vendorHint ?? opts.vendorHint);
        const autoProbeTargets = res.models
          .filter((m) => !m.skipBatchByDefault)
          .slice(0, 3)
          .map((m) => m.id);
        const preselect = opts.preselectModels ?? [];
        if (preselect.length > 0) {
          // Models the catalog no longer lists come back as manual entries.
          const known = new Set(res.models.map((m) => m.id));
          const extras: DiscoveredModel[] = preselect
            .filter((id) => !known.has(id))
            .map((id) => ({
              id,
              ownedBy: null,
              supportedProtocols: [opts.protocolHint ?? res.preferredProtocol],
              capabilities: inferManualCapabilities(id),
              skipBatchByDefault: false,
            }));
          if (extras.length > 0) setManualModels(extras);
          setSelectedModels(new Set(preselect));
        } else {
          // Start clean with 0 models pre-selected so users choose by prefix group or model
          setSelectedModels(new Set());
        }

        if (opts.triggerAutoTest && autoProbeTargets.length > 0) {
          void runProbeForModels(autoProbeTargets, {
            baseUrl: res.normalizedBaseUrl,
            rawUrlMode: res.rawUrlMode,
            auth: opts.auth,
            discovered: res,
            presetId: opts.presetId ?? null,
            vendorHint: res.vendorHint ?? opts.vendorHint,
            balance: res.balance,
          });
        }
      } catch (err) {
        if (seq === detectSeqRef.current) {
          toast.error(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (seq === detectSeqRef.current) setDetecting(false);
      }
    },
    [cancelActiveRun, clientIdentity, runProbeForModels],
  );

  const applyParsedInput = useCallback(
    (parsed: ParsedEndpointInput, opts?: { hadExplicitUrl?: boolean }) => {
      if (!parsed.baseUrl) {
        if (parsed.apiKeys.length > 0) {
          // Generic `sk-...` key with no URL: load key and open 1-click provider picker
          setApiKeys(parsed.apiKeys);
          setActiveKeyIndex(0);
          setPresetId(null);
          setPresetLabel(null);
          setPresetKeyMasked(null);
          setHistoryRunId(null);
          setHistoryRunKeyMasked(null);
          setCandidateModels(parsed.candidateModels);
          setAwaitingProviderChoice(true);
          return;
        }
        toast.error(t('lab.paste.noUrlDetected'));
        return;
      }
      setAwaitingProviderChoice(false);
      setBaseUrl(parsed.baseUrl);
      setRawUrlMode(parsed.rawUrlMode);
      setApiKeys(parsed.apiKeys);
      setActiveKeyIndex(0);
      setVendorHint(parsed.vendorHint);
      setCandidateModels(parsed.candidateModels);
      setPresetId(null);
      setPresetLabel(null);
      setPresetKeyMasked(null);
      setHistoryRunId(null);
      setHistoryRunKeyMasked(null);
      // A pasted hint seeds discovery. Only a manual selection pins the batch.
      setProtocolSelection('auto');

      if (opts?.hadExplicitUrl === false && parsed.vendorHint) {
        toast.info(
          t('lab.toast.autoMatchedProvider', { vendor: parsed.vendorHint }),
        );
      }

      const auth: EndpointAuth = parsed.apiKeys[0]
        ? { kind: 'ephemeral', apiKey: parsed.apiKeys[0] }
        : { kind: 'none' };

      void runDetect({
        baseUrl: parsed.baseUrl,
        rawUrlMode: parsed.rawUrlMode,
        auth,
        protocolHint: parsed.protocolHint,
        vendorHint: parsed.vendorHint,
        candidateModels: parsed.candidateModels,
        presetId: null,
        triggerAutoTest: autoTestTop3,
      });
    },
    [autoTestTop3, runDetect, t],
  );

  const handlePasteRawText = useCallback(
    (raw: string) => {
      const masked = detectMaskedKeyTokens(raw);
      setMaskedKeySamples(masked);
      const parsed = parseEndpointInput(raw);
      if (parsed.apiKeys.length > 1) {
        setKeyPoolOpen(true);
      }
      if (!parsed.baseUrl && parsed.apiKeys.length === 0 && masked.length > 0) {
        return;
      }
      const hadExplicitUrl = /https?:\/\//i.test(raw);
      applyParsedInput(parsed, { hadExplicitUrl });
    },
    [applyParsedInput],
  );

  const handleSelectBuiltinProvider = useCallback(
    (preset: BuiltinProviderPreset, overrideKey?: string) => {
      const keyToUse = (overrideKey ?? activeKey).trim();
      setAwaitingProviderChoice(false);
      setBaseUrl(preset.baseUrl);
      setRawUrlMode(false);
      setVendorHint(providerDisplayName(preset, lang));
      setProtocolSelection(preset.protocol);
      setPresetId(null);
      setPresetLabel(null);
      setPresetKeyMasked(null);
      setHistoryRunId(null);
      setHistoryRunKeyMasked(null);
      setCandidateModels([]);
      if (overrideKey !== undefined) {
        setApiKeys(keyToUse ? [keyToUse] : []);
        setActiveKeyIndex(0);
      }

      if (preset.keyOptional || keyToUse) {
        const auth: EndpointAuth = keyToUse
          ? { kind: 'ephemeral', apiKey: keyToUse }
          : { kind: 'none' };
        void runDetect({
          baseUrl: preset.baseUrl,
          rawUrlMode: false,
          auth,
          protocolHint: preset.protocol,
          vendorHint: preset.vendorHint,
          candidateModels: [],
          presetId: null,
          triggerAutoTest: false,
        });
      } else {
        setDetected(null);
        setCustomPrompt(getUiPreferences().defaultLabPrompt);
        setManualModels([]);
        setResults({});
        setTestedOrder([]);
        window.setTimeout(() => apiKeyInputRef.current?.focus(), 0);
      }
    },
    [activeKey, lang, runDetect],
  );

  const handleSubmitCustomUrlWithPendingKeys = useCallback(
    (customUrl: string) => {
      const trimmed = customUrl.trim();
      if (!trimmed) return;
      const withScheme = /^https?:\/\//i.test(trimmed)
        ? trimmed
        : `https://${trimmed}`;
      const combined =
        apiKeys.length > 0
          ? `${withScheme}\n${apiKeys.join('\n')}`
          : withScheme;
      handlePasteRawText(combined);
    },
    [apiKeys, handlePasteRawText],
  );

  const handleConsumeClipboard = useCallback(async () => {
    try {
      const parsed = await getIpc().testerConsumeClipboard();
      if (clipboardPeek?.detected) {
        dismissedClipboardSigRef.current = clipboardPeekSig(clipboardPeek);
      }
      setClipboardDismissed(true);
      setClipboardPeek(null);
      if (!parsed || !parsed.baseUrl) {
        toast.info(t('lab.clipboard.empty'));
        return;
      }
      applyParsedInput(parsed);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, [applyParsedInput, clipboardPeek, t]);

  // Process handoff actions from Popover / ⌘⇧V / ⌘K direct paste
  useEffect(() => {
    const action = wb.pendingLabAction;
    if (!action) return;
    wb.setPendingLabAction(null);
    if (action.kind === 'consumeClipboard') {
      void handleConsumeClipboard();
    } else if (action.kind === 'pasteText') {
      handlePasteRawText(action.text);
    } else if (action.kind === 'loadHistoryRun') {
      void handleLoadHistoryRunRef.current(action.run, action.models);
    }
  }, [wb, handleConsumeClipboard, handlePasteRawText]);

  // Document-level paste listener ONLY when Endpoint Lab is actively visible and focus is NOT in an input
  useEffect(() => {
    if (!isActive) return;
    const onPaste = (e: ClipboardEvent) => {
      if (
        isEditableElement(e.target) ||
        isEditableElement(document.activeElement)
      ) {
        return;
      }
      const text = e.clipboardData?.getData('text');
      if (!text || !text.trim()) return;
      const parsed = parseEndpointInput(text);
      if (parsed.baseUrl || parsed.apiKeys.length > 0) {
        e.preventDefault();
        applyParsedInput(parsed, { hadExplicitUrl: /https?:\/\//i.test(text) });
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [isActive, applyParsedInput]);

  const handleManualDetect = () => {
    void runDetect({
      baseUrl,
      rawUrlMode,
      auth: buildAuth(),
      protocolHint: protocolSelection === 'auto' ? null : protocolSelection,
      vendorHint,
      candidateModels,
      presetId,
      triggerAutoTest: false,
    });
  };

  const handleCancelProbe = () => {
    const runId = activeRunIdRef.current ?? activeRunId;
    if (runId) {
      void getIpc()
        .testerCancelProbe({ runId })
        .catch(() => {
          /* already finished */
        });
    }
  };

  const handleRetryWithProtocol = (
    modelId: string,
    nextProto: ProtocolKind,
  ) => {
    if (activeRunIdRef.current !== null) return;
    setProtocolSelection(nextProto);
    void runProbeForModels([modelId], { protocol: nextProto });
  };

  const handleLoadPreset = (
    preset: EndpointPresetSummary,
    fromRun?: { protocol: ProtocolKind; models: string[]; mixed: boolean },
  ) => {
    setBaseUrl(preset.baseUrl);
    setRawUrlMode(preset.rawUrlMode);
    setApiKeys([]);
    setActiveKeyIndex(0);
    setVendorHint(preset.vendorHint);
    setCandidateModels([]);
    setPresetId(preset.id);
    setPresetLabel(preset.label);
    setPresetKeyMasked(preset.keyMasked);
    setHistoryRunId(null);
    setHistoryRunKeyMasked(null);
    const protocolHint = fromRun?.protocol ?? preset.protocolHint;
    setProtocolSelection(fromRun?.mixed ? 'auto' : (protocolHint ?? 'auto'));

    const auth: EndpointAuth = preset.hasKey
      ? { kind: 'preset', presetId: preset.id }
      : { kind: 'none' };

    void runDetect({
      baseUrl: preset.baseUrl,
      rawUrlMode: preset.rawUrlMode,
      auth,
      protocolHint,
      vendorHint: preset.vendorHint,
      candidateModels: [],
      presetId: preset.id,
      triggerAutoTest: false,
      preselectModels: fromRun?.models,
    });
  };

  /**
   * Re-open a recorded run: same endpoint, protocol, probe settings, model
   * selection and (when stored in Rust SQLite) its API key without exposing
   * plaintext over IPC. Legacy pre-v14 runs without a saved key fall back to
   * matching presets / newer runs for the same host + masked key before
   * prompting the user to paste the key again.
   */
  const handleLoadHistoryRun = async (
    run: ProbeRunSummary,
    models: string[] = [],
  ) => {
    const mixed = hasMixedProtocols(run.summaryJson);
    if (run.profile) setProfile(run.profile);
    if (run.profile === 'custom' && run.customPrompt) {
      setCustomPrompt(run.customPrompt);
    }
    if (run.concurrency !== null) setConcurrency(run.concurrency);
    // Faithful reproduction: the run presented this User-Agent (or the
    // honest default when the row predates migration v2 / used no override).
    setClientIdentity(run.clientIdentity ?? null);
    if (run.profile === 'deep') {
      const caps = run.activeCapabilities.filter(
        (c): c is DeepProbeCapability =>
          (DEEP_PROBE_CAPABILITIES as readonly string[]).includes(c),
      );
      if (caps.length > 0) setDeepCapabilities(caps);
    }

    let presetList = presets;
    let linkedPreset = run.presetId
      ? (presetList.find((p) => p.id === run.presetId) ?? null)
      : null;
    if (
      (!linkedPreset && run.presetId) ||
      (!run.hasKey && run.keyMasked && presetList.length === 0)
    ) {
      // The Lab may have been mounted by this very action, before its
      // preset list loaded.
      try {
        presetList = await getIpc().testerPresetsList();
        setPresets(presetList);
        if (run.presetId) {
          linkedPreset = presetList.find((p) => p.id === run.presetId) ?? null;
        }
      } catch {
        /* fall through */
      }
    }
    if (linkedPreset && (linkedPreset.hasKey || !run.hasKey)) {
      handleLoadPreset(linkedPreset, { protocol: run.protocol, models, mixed });
      return;
    }

    // For legacy pre-v14 runs that have no saved key on the row itself, check
    // whether a saved preset or a newer history run for the same host + masked
    // key already stores the secret.
    const runHost = (extractHost(run.baseUrl) ?? run.host).toLowerCase();
    let fallbackPreset: EndpointPresetSummary | null = null;
    let fallbackHistoryRun: ProbeRunSummary | null = null;
    if (!run.hasKey && run.keyMasked) {
      fallbackPreset =
        presetList.find(
          (p) =>
            p.hasKey &&
            p.keyMasked === run.keyMasked &&
            (extractHost(p.baseUrl) ?? '').toLowerCase() === runHost,
        ) ?? null;
      if (!fallbackPreset) {
        fallbackHistoryRun =
          history.find(
            (h) =>
              h.hasKey &&
              h.keyMasked === run.keyMasked &&
              (extractHost(h.baseUrl) ?? h.host).toLowerCase() === runHost,
          ) ?? null;
      }
    }

    if (fallbackPreset) {
      handleLoadPreset(fallbackPreset, {
        protocol: run.protocol,
        models,
        mixed,
      });
      return;
    }

    const activeHistoryAuthRun = run.hasKey ? run : fallbackHistoryRun;
    const auth: EndpointAuth = activeHistoryAuthRun
      ? { kind: 'historyRun', runId: activeHistoryAuthRun.id }
      : { kind: 'none' };

    setBaseUrl(run.baseUrl);
    setRawUrlMode(run.rawUrlMode);
    setApiKeys([]);
    setActiveKeyIndex(0);
    setVendorHint(run.vendorHint);
    setCandidateModels([]);
    setPresetId(linkedPreset?.id ?? null);
    setPresetLabel(linkedPreset?.label ?? null);
    setPresetKeyMasked(null);
    setHistoryRunId(activeHistoryAuthRun?.id ?? null);
    setHistoryRunKeyMasked(
      activeHistoryAuthRun
        ? (activeHistoryAuthRun.keyMasked ?? run.keyMasked ?? '•••')
        : null,
    );
    setProtocolSelection(mixed ? 'auto' : run.protocol);
    if (!activeHistoryAuthRun && run.keyMasked) {
      toast.info(t('lab.toast.historyKeyNeeded', { key: run.keyMasked }), {
        id: 'lab-history-key-needed',
      });
      window.setTimeout(() => apiKeyInputRef.current?.focus(), 0);
    }
    void runDetect({
      baseUrl: run.baseUrl,
      rawUrlMode: run.rawUrlMode,
      auth,
      protocolHint: run.protocol,
      vendorHint: run.vendorHint,
      candidateModels: [],
      presetId: linkedPreset?.id ?? null,
      triggerAutoTest: false,
      preselectModels: models,
    });
  };
  const handleLoadHistoryRunRef = useRef(handleLoadHistoryRun);
  handleLoadHistoryRunRef.current = handleLoadHistoryRun;

  const handleSavePreset = async (label: string) => {
    if (!baseUrl.trim()) return;
    setSavingPreset(true);
    try {
      const saved = await getIpc().testerPresetsSave({
        id: presetId,
        label,
        baseUrl: baseUrl.trim(),
        rawUrlMode,
        protocolHint: protocolSelection === 'auto' ? null : protocolSelection,
        vendorHint,
        auth: buildAuth(),
      });
      setPresetId(saved.id);
      setPresetLabel(saved.label);
      setPresetKeyMasked(saved.keyMasked);
      setHistoryRunId(null);
      setHistoryRunKeyMasked(null);
      toast.success(t('lab.toast.presetSaved', { label: saved.label }));
      void refreshSavedLists();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPreset(false);
    }
  };

  const handleRenamePreset = async (
    preset: EndpointPresetSummary,
    nextLabel: string,
  ) => {
    try {
      await getIpc().testerPresetsSave({
        id: preset.id,
        label: nextLabel,
        baseUrl: preset.baseUrl,
        rawUrlMode: preset.rawUrlMode,
        protocolHint: preset.protocolHint,
        vendorHint: preset.vendorHint,
        auth: preset.hasKey
          ? { kind: 'preset', presetId: preset.id }
          : { kind: 'none' },
      });
      if (presetId === preset.id) {
        setPresetLabel(nextLabel);
      }
      toast.success(t('lab.toast.presetRenamed'));
      void refreshSavedLists();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeletePreset = async (id: string) => {
    try {
      await getIpc().testerPresetsDelete({ id });
      if (presetId === id) {
        setPresetId(null);
        setPresetLabel(null);
        setPresetKeyMasked(null);
      }
      toast.success(t('lab.toast.presetDeleted'));
      void refreshSavedLists();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteHistoryRun = async (id: string) => {
    try {
      await getIpc().testerHistoryDelete({ id });
      if (historyRunId === id) {
        setHistoryRunId(null);
        setHistoryRunKeyMasked(null);
      }
      void refreshSavedLists();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCopyReport = async () => {
    if (!detected) return;
    const keyMaskedDisplay = activeKey.trim()
      ? maskApiKey(activeKey.trim())
      : storedKeyMasked;
    const { reportMasked, reportTemplateWithKeyPlaceholder } =
      buildCopyReportPayload({
        format: reportFormat,
        testedOnly,
        keyMasked: keyMaskedDisplay,
        ephemeralApiKey: activeKey.trim() || null,
        vendorHint: vendorHint ?? detected.vendorHint,
        baseUrl: baseUrl || detected.normalizedBaseUrl,
        protocol: effectiveProtocol,
        models,
        results,
        testedOrder,
        language: lang,
      });

    try {
      await getIpc().testerCopyReport({
        reportMasked,
        reportTemplateWithKeyPlaceholder,
        includeFullKey,
        auth: buildAuth(),
      });
      toast.success(
        includeFullKey
          ? t('lab.toast.reportCopiedFull')
          : t('lab.toast.reportCopiedMasked'),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCopyClientConfig = (target: ClientSnippetTarget) => {
    const firstModel =
      testedOrder[0] ??
      [...selectedModels][0] ??
      detected?.models[0]?.id ??
      'gpt-5';
    const plainKey = activeKey.trim();
    const auth = buildAuth();
    void copyClientSnippetViaBackend(
      target,
      {
        baseUrl: baseUrl || detected?.normalizedBaseUrl || '',
        rawUrlMode,
        protocol: autoProtocols?.get(firstModel) ?? effectiveProtocol,
        apiKey: plainKey || null,
        keyMasked: plainKey ? maskApiKey(plainKey) : storedKeyMasked,
        modelId: firstModel,
        vendorHint,
      },
      auth,
    )
      .then(() =>
        toast.success(
          auth.kind !== 'none'
            ? t('keyCopy.configCopiedWithFullKey')
            : t('lab.toast.configCopied'),
        ),
      )
      .catch(() => toast.error(t('common.copyFailed')));
  };

  const handleCopyFullKey = useCallback(() => {
    const auth = buildAuth();
    const plainKey = activeKey.trim();
    const maskedFallback = plainKey ? maskApiKey(plainKey) : storedKeyMasked;
    if (auth.kind === 'none') {
      toast.info(t('keyCopy.noKeyAvailable'));
      return;
    }
    void copyFullKeyViaBackend(auth, maskedFallback)
      .then(() => toast.success(t('keyCopy.copiedFullKey')))
      .catch(() => toast.error(t('common.copyFailed')));
  }, [activeKey, buildAuth, storedKeyMasked, t]);

  const hasSession = Boolean(baseUrl.trim() || detected);
  const manualModelIds = useMemo(
    () => new Set(manualModels.map((m) => m.id)),
    [manualModels],
  );
  const models = useMemo(() => {
    const discovered = detected?.models ?? [];
    if (manualModels.length === 0) return discovered;
    const seen = new Set(discovered.map((m) => m.id));
    const extras = manualModels.filter((m) => !seen.has(m.id));
    return [...discovered, ...extras];
  }, [detected, manualModels]);

  const handleAddManualModels = useCallback(
    (ids: string[], autoProbe: boolean) => {
      if (ids.length === 0) return;
      const existing = new Set(models.map((m) => m.id));
      const created: DiscoveredModel[] = [];
      for (const id of ids) {
        if (existing.has(id)) continue;
        existing.add(id);
        created.push({
          id,
          ownedBy: null,
          supportedProtocols: [effectiveProtocol],
          capabilities: inferManualCapabilities(id),
          skipBatchByDefault: false,
        });
      }
      if (created.length > 0) {
        setManualModels((prev) => [...prev, ...created]);
        toast.success(
          t('lab.models.addedManualToast', { count: created.length }),
        );
        // Enrich newly added manual models asynchronously from models.dev catalog.
        const lookupBaseUrl = baseUrl || detected?.normalizedBaseUrl || null;
        const lookupVendor = vendorHint || detected?.vendorHint || null;
        void Promise.all(
          created.map((item) =>
            getIpc()
              .testerModelsCatalogLookup({
                modelId: item.id,
                baseUrl: lookupBaseUrl,
                vendorHint: lookupVendor,
              })
              .then((found) => ({ id: item.id, found }))
              .catch(() => ({ id: item.id, found: null })),
          ),
        ).then((enriched) => {
          const updates = new Map<string, CapabilityBadge[]>();
          for (const { id, found } of enriched) {
            if (found && !isImageGenModelId(id) && !isTtsModelId(id)) {
              updates.set(id, catalogModelToCapabilities(found));
            }
          }
          if (updates.size === 0) return;
          setManualModels((prev) =>
            prev.map((m) => {
              const nextCaps = updates.get(m.id);
              return nextCaps ? { ...m, capabilities: nextCaps } : m;
            }),
          );
        });
      }
      setSelectedModels((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.add(id);
        return next;
      });
      if (autoProbe) {
        void runProbeForModels(ids);
      }
    },
    [
      baseUrl,
      detected,
      effectiveProtocol,
      models,
      runProbeForModels,
      t,
      vendorHint,
    ],
  );

  const handleRemoveManualModel = useCallback((modelId: string) => {
    setManualModels((prev) => prev.filter((m) => m.id !== modelId));
    setSelectedModels((prev) => {
      if (!prev.has(modelId)) return prev;
      const next = new Set(prev);
      next.delete(modelId);
      return next;
    });
  }, []);

  const hasAnyAuth = Boolean(activeKey.trim() || storedKeyMasked !== null);
  const needsKeyHint = Boolean(
    !hasAnyAuth &&
    ((detected &&
      models.length === 0 &&
      detected.protocols.some((p) => p.status === 'partial')) ||
      (hasSession && !detected && !detecting)),
  );

  const passedCount = Object.values(results).filter(
    (r) => r.status === 'passed',
  ).length;
  const failedCount = Object.values(results).filter(
    (r) => r.status === 'failed',
  ).length;
  const isProbing = runningModels.size > 0 || probeProgress !== null;

  const tierContext = useMemo(
    () => ({
      baseUrl: baseUrl || detected?.normalizedBaseUrl || null,
      vendorHint: vendorHint ?? detected?.vendorHint ?? null,
      apiKey: activeKey.trim() || null,
      keyMasked: storedKeyMasked,
    }),
    [baseUrl, detected, vendorHint, activeKey, storedKeyMasked],
  );

  const tierProvider = useMemo(
    () => detectTierProvider(tierContext),
    [tierContext],
  );

  const providerTier = useMemo(
    () => inferProviderTierFromResults(Object.values(results), tierContext),
    [results, tierContext],
  );

  const tierProbeModel = useMemo(
    () =>
      tierProvider ? pickTierProbeModel(tierProvider, models) : 'gpt-6-astra',
    [tierProvider, models],
  );

  const handleCheckProviderTier = useCallback(async () => {
    if (!tierProvider || checkingTier || isProbing || !hasAnyAuth) return;
    setCheckingTier(true);
    try {
      const targetProtocol = preferredTierProbeProtocol(
        tierProvider,
        effectiveProtocol,
      );
      const probed = await runProbeForModels([tierProbeModel], {
        protocol: targetProtocol,
        profile: 'ping',
        saveHistory: false,
      });
      const first = probed?.[0];
      if (first && !inferProviderTierFromResult(first, tierContext)) {
        toast.info(t('lab.providerTier.noHeaders'));
      }
    } finally {
      setCheckingTier(false);
    }
  }, [
    checkingTier,
    effectiveProtocol,
    hasAnyAuth,
    isProbing,
    runProbeForModels,
    t,
    tierContext,
    tierProbeModel,
    tierProvider,
  ]);

  const handleActiveKeyEdit = useCallback(
    (val: string) => {
      setApiKeys((prev) => {
        if (prev.length === 0) return [val];
        const next = [...prev];
        next[activeKeyIndex] = val;
        return next;
      });
    },
    [activeKeyIndex],
  );

  // Report live session / background-probing state to TopBar
  const setLabStatus = wb.setLabStatus;
  const sessionHost = useMemo(() => {
    if (!hasSession) return null;
    return (
      presetLabel ||
      vendorHint ||
      extractHost(baseUrl || detected?.normalizedBaseUrl || '') ||
      null
    );
  }, [hasSession, presetLabel, vendorHint, baseUrl, detected]);

  useEffect(() => {
    setLabStatus({
      hasSession,
      isProbing,
      progress: probeProgress,
      host: sessionHost,
    });
  }, [setLabStatus, hasSession, isProbing, probeProgress, sessionHost]);

  const omniBarProps = {
    clipboardPeek,
    clipboardDismissed,
    onDismissClipboard: () => {
      if (clipboardPeek?.detected) {
        dismissedClipboardSigRef.current = clipboardPeekSig(clipboardPeek);
      }
      setClipboardDismissed(true);
    },
    onConsumeClipboard: () => void handleConsumeClipboard(),
    hasSession,
    baseUrl,
    onBaseUrlChange: setBaseUrl,
    rawUrlMode,
    onRawUrlModeChange: setRawUrlMode,
    apiKeys,
    activeKeyIndex,
    onActiveKeyEdit: handleActiveKeyEdit,
    apiKeyInputRef,
    needsKeyHint,
    awaitingProviderChoice,
    onDismissProviderChoice: () => setAwaitingProviderChoice(false),
    onSelectBuiltinProvider: handleSelectBuiltinProvider,
    onSubmitCustomUrlWithPendingKeys: handleSubmitCustomUrlWithPendingKeys,
    presetId,
    presetLabel,
    presetKeyMasked: storedKeyMasked,
    hasStoredSecret: historyRunId !== null && historyRunKeyMasked !== null,
    onClearPresetKey: () => {
      setPresetKeyMasked(null);
      setHistoryRunId(null);
      setHistoryRunKeyMasked(null);
      setApiKeys(['']);
      setActiveKeyIndex(0);
      window.setTimeout(() => apiKeyInputRef.current?.focus(), 0);
    },
    presets,
    onLoadPreset: handleLoadPreset,
    vendorHint,
    balance: detected?.balance ?? null,
    providerTier,
    tierProvider,
    canCheckProviderTier: Boolean(tierProvider && hasAnyAuth && detected),
    checkingProviderTier: checkingTier || isProbing,
    tierProbeModel,
    onCheckProviderTier: () => void handleCheckProviderTier(),
    warnings: detected?.warnings ?? [],
    modelsCount: models.length,
    autoTestTop3,
    onAutoTestTop3Change: setAutoTestTop3,
    detecting,
    onPasteRawText: handlePasteRawText,
    onDetect: handleManualDetect,
    onCopyFullKey: hasAnyAuth ? handleCopyFullKey : undefined,
    maskedKeySamples,
    onDismissMaskedWarning: () => setMaskedKeySamples([]),
    keyPoolOpen,
    onToggleKeyPool: () => setKeyPoolOpen((v) => !v),
    activeProxyLabel,
    onOpenProxySettings: () => wbActions.openSettingsSection('proxy'),
  };

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-transparent">
      {/* Left Collapsible Inline Presets & Recent Runs Rail */}
      <LabHistoryRail
        open={isActive && wb.labHistoryOpen}
        onOpenChange={(open) => {
          if (isActive || !open) wb.setLabHistoryOpen(open);
        }}
        presets={presets}
        history={history}
        onLoadPreset={handleLoadPreset}
        onRenamePreset={(preset, nextLabel) =>
          void handleRenamePreset(preset, nextLabel)
        }
        onDeletePreset={(id) => void handleDeletePreset(id)}
        onLoadHistoryRun={(run) => void handleLoadHistoryRun(run)}
        onOpenHistoryRun={(id) => wbActions.openHistoryRun(id)}
        onDeleteHistoryRun={(id) => void handleDeleteHistoryRun(id)}
      />

      {/* Center Workspace: Raycast Launchpad when idle -> Full-Bleed Workbench when active */}
      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col overflow-hidden',
          inspectedModelId ? 'min-w-[420px]' : 'min-w-0',
        )}
      >
        {!hasSession && !detecting ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex w-full max-w-[780px] flex-col gap-5 px-6 py-8">
              {/* Centered Smart Paste & Built-in Providers Command Card */}
              <OmniPasteBar {...omniBarProps} />

              {/* Recent Runs Quick-Access Grid with Pass-Rate Micro-Bars */}
              {history.length > 0 && (
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between px-0.5">
                    <h3 className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                      <Clock className="h-3 w-3" aria-hidden />
                      {t('lab.history.runsTab')}
                    </h3>
                    <button
                      type="button"
                      onClick={() => wbActions.openHistoryRun(null)}
                      className="inline-flex items-center gap-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                    >
                      <span>{t('lab.history.openFullHistory')}</span>
                      <ArrowUpRight className="h-3 w-3" aria-hidden />
                    </button>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {history.slice(0, 4).map((run) => {
                      const ratio =
                        run.modelsTotal > 0
                          ? Math.round(
                              (run.modelsPassed / run.modelsTotal) * 100,
                            )
                          : 0;
                      return (
                        <button
                          key={run.id}
                          type="button"
                          onClick={() => void handleLoadHistoryRun(run)}
                          className="rc-group group relative flex flex-col justify-between gap-2 px-4 py-3 text-left transition-all duration-150 ease-apple hover:bg-white dark:hover:bg-white/[0.06] active:scale-[0.992] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <div className="flex w-full items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <VendorIcon
                                vendorHint={null}
                                baseUrl={run.baseUrl}
                                size={14}
                              />
                              <span className="truncate text-[12.5px] font-medium text-foreground">
                                {run.host}
                              </span>
                              <span className="shrink-0 rounded border border-border bg-background px-1.5 py-px font-mono text-[9.5px] text-muted-foreground">
                                {t(protocolShortLabelKey(run.protocol))}
                              </span>
                            </div>
                            <Play className="h-3 w-3 shrink-0 text-muted-foreground/50 transition-colors group-hover:text-primary" />
                          </div>

                          <div className="flex w-full items-center gap-2.5">
                            <div className="tabular flex items-center gap-2 font-mono text-[11px]">
                              <span className="inline-flex items-center gap-1 text-status-active">
                                <CheckCircle2 className="h-3 w-3" />
                                {run.modelsPassed}
                              </span>
                              {run.modelsFailed > 0 && (
                                <span className="inline-flex items-center gap-1 text-status-dead">
                                  <XCircle className="h-3 w-3" />
                                  {run.modelsFailed}
                                </span>
                              )}
                              <span className="text-muted-foreground">
                                / {run.modelsTotal}
                              </span>
                            </div>

                            {run.modelsTotal > 0 && (
                              <div className="h-1 w-14 overflow-hidden rounded-full bg-foreground/[0.08]">
                                <div
                                  style={{ width: `${ratio}%` }}
                                  className={cn(
                                    'h-full rounded-full transition-[width]',
                                    run.modelsFailed === 0
                                      ? 'bg-status-active'
                                      : run.modelsPassed > 0
                                        ? 'bg-status-cooling'
                                        : 'bg-status-dead',
                                  )}
                                />
                              </div>
                            )}

                            <span className="ml-auto text-[10.5px] text-muted-foreground">
                              {formatRelative(t, run.createdAt)}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          </div>
        ) : (
          <>
            <OmniPasteBar {...omniBarProps} />

            <KeyPoolPanel
              open={keyPoolOpen}
              onOpenChange={setKeyPoolOpen}
              baseUrl={baseUrl || detected?.normalizedBaseUrl || ''}
              rawUrlMode={rawUrlMode}
              protocol={effectiveProtocol}
              autoProtocol={protocolSelection === 'auto'}
              vendorHint={vendorHint || detected?.vendorHint || null}
              clientIdentity={clientIdentity}
              apiKeys={apiKeys}
              activeKeyIndex={activeKeyIndex}
              onSelectActiveKey={(idx, snapshot, probeResult) => {
                setActiveKeyIndex(idx);
                if (probeResult && probeResult.modelId !== '/models') {
                  setResults({ [probeResult.modelId]: probeResult });
                  setTestedOrder([probeResult.modelId]);
                } else {
                  setResults({});
                  setTestedOrder([]);
                }
                if (snapshot) {
                  setDetected(snapshot);
                } else {
                  const chosen = apiKeys[idx]?.trim();
                  if (chosen && (baseUrl || detected?.normalizedBaseUrl)) {
                    void runDetect({
                      baseUrl: baseUrl || detected?.normalizedBaseUrl || '',
                      rawUrlMode,
                      auth: { kind: 'ephemeral', apiKey: chosen },
                      protocolHint:
                        protocolSelection === 'auto' ? null : protocolSelection,
                      vendorHint,
                      candidateModels,
                      presetId: null,
                      triggerAutoTest: false,
                    });
                  }
                }
              }}
              onUpdateKeys={(nextKeys, nextActiveIdx) => {
                setApiKeys(nextKeys);
                if (nextActiveIdx !== undefined) {
                  setActiveKeyIndex(nextActiveIdx);
                }
              }}
              onHistoryRecorded={() => {
                void refreshSavedLists();
              }}
              availableModels={models}
              concurrency={concurrency}
            />

            {detecting && !detected ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2.5 text-[12.5px] text-muted-foreground">
                <Loader2 className="h-5 w-5 animate-spin text-primary" />
                <span>{t('lab.detecting')}</span>
              </div>
            ) : detected ? (
              <>
                <ProtocolStrip
                  selected={protocolSelection}
                  perModel={Boolean(autoProtocols?.size)}
                  effectiveProtocol={effectiveProtocol}
                  detections={detected.protocols}
                  onSelect={setProtocolSelection}
                  autoTestTop3={autoTestTop3}
                  onAutoTestTop3Change={setAutoTestTop3}
                />

                <ModelList
                  models={models}
                  autoProtocols={autoProtocols}
                  manualModelIds={manualModelIds}
                  results={results}
                  runningModels={runningModels}
                  selectedModels={selectedModels}
                  inspectedModelId={inspectedModelId}
                  onVisibleModelsChange={setVisibleModelIds}
                  onToggleModel={(id) =>
                    setSelectedModels((prev) => {
                      const next = new Set(prev);
                      if (next.has(id)) next.delete(id);
                      else next.add(id);
                      return next;
                    })
                  }
                  onSelectModels={(ids) => setSelectedModels(new Set(ids))}
                  effectiveProtocol={effectiveProtocol}
                  baseUrl={baseUrl || detected?.normalizedBaseUrl || ''}
                  vendorHint={vendorHint || detected?.vendorHint || null}
                  needsKeyHint={needsKeyHint}
                  onFocusApiKey={() => apiKeyInputRef.current?.focus()}
                  onAddManualModels={handleAddManualModels}
                  onRemoveManualModel={handleRemoveManualModel}
                  profile={profile}
                  onProfileChange={setProfile}
                  deepCapabilities={deepCapabilities}
                  onToggleDeepCapability={(cap) =>
                    setDeepCapabilities((prev) =>
                      prev.includes(cap)
                        ? prev.filter((c) => c !== cap)
                        : [...prev, cap],
                    )
                  }
                  customPrompt={customPrompt}
                  onCustomPromptChange={setCustomPrompt}
                  concurrency={concurrency}
                  onConcurrencyChange={setConcurrency}
                  clientIdentity={clientIdentity}
                  onClientIdentityChange={handleClientIdentityChange}
                  isProbing={isProbing}
                  progress={probeProgress}
                  onRunSelected={() =>
                    void runProbeForModels([...selectedModels])
                  }
                  onRunSingle={(id) => void runProbeForModels([id])}
                  onRunModels={(ids) => void runProbeForModels(ids)}
                  onRetryWithProtocol={handleRetryWithProtocol}
                  onCancelProbe={handleCancelProbe}
                  onInspectModel={(id, tab) => {
                    setInspectedModelId(id);
                    setInspectorTab(tab);
                  }}
                />

                <LabActionBar
                  passedCount={passedCount}
                  failedCount={failedCount}
                  totalModels={models.length}
                  reportFormat={reportFormat}
                  onReportFormatChange={setReportFormat}
                  includeFullKey={includeFullKey}
                  onIncludeFullKeyChange={setIncludeFullKey}
                  testedOnly={testedOnly}
                  onTestedOnlyChange={setTestedOnly}
                  onCopyReport={() => void handleCopyReport()}
                  defaultPresetLabel={
                    presetLabel ||
                    vendorHint ||
                    extractHost(baseUrl) ||
                    t('lab.vendorCustom')
                  }
                  savingPreset={savingPreset}
                  onSavePreset={(label) => void handleSavePreset(label)}
                  onCopyClientConfig={handleCopyClientConfig}
                  hasAnyKey={hasAnyAuth}
                  onCopyFullKey={handleCopyFullKey}
                />
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center px-6 py-10 text-center">
                <div className="surface-card w-full max-w-md space-y-4 rounded-2xl p-6 shadow-elevated">
                  <div className="flex flex-col items-center gap-2.5">
                    <span className="flex h-11 w-11 items-center justify-center rounded-lg border border-primary/25 bg-primary/10">
                      {detecting ? (
                        <Loader2
                          className="h-5 w-5 animate-spin text-primary"
                          aria-hidden
                        />
                      ) : (
                        <VendorIcon
                          vendorHint={vendorHint}
                          baseUrl={baseUrl}
                          size={22}
                        />
                      )}
                    </span>
                    <div className="space-y-1">
                      <h3 className="text-[14px] font-semibold tracking-tight text-foreground">
                        {detecting
                          ? t('lab.readyForKey.detectingTitle', {
                              vendor:
                                presetLabel ||
                                vendorHint ||
                                extractHost(baseUrl) ||
                                t('lab.vendorCustom'),
                            })
                          : t('lab.readyForKey.title', {
                              vendor:
                                presetLabel ||
                                vendorHint ||
                                extractHost(baseUrl) ||
                                t('lab.vendorCustom'),
                            })}
                      </h3>
                      <p className="text-[12px] leading-relaxed text-muted-foreground">
                        {detecting
                          ? t('lab.detecting')
                          : t('lab.readyForKey.desc')}
                      </p>
                      {baseUrl.trim() && (
                        <p className="truncate font-mono text-[11px] text-muted-foreground/80">
                          {baseUrl}
                        </p>
                      )}
                    </div>
                  </div>

                  {!detecting && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleManualDetect();
                      }}
                      className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-background p-1.5 focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-ring/20"
                    >
                      <KeyRound
                        className="ml-1.5 h-3.5 w-3.5 shrink-0 text-primary/80"
                        aria-hidden
                      />
                      <input
                        type="password"
                        autoFocus
                        value={activeKey}
                        onChange={(e) => handleActiveKeyEdit(e.target.value)}
                        placeholder={t('lab.readyForKey.placeholder', {
                          vendor:
                            presetLabel ||
                            vendorHint ||
                            extractHost(baseUrl) ||
                            t('lab.vendorCustom'),
                        })}
                        aria-label={t('lab.readyForKey.placeholder', {
                          vendor:
                            presetLabel ||
                            vendorHint ||
                            extractHost(baseUrl) ||
                            t('lab.vendorCustom'),
                        })}
                        className="h-8 min-w-[160px] flex-1 bg-transparent px-1 font-mono text-[12px] text-foreground placeholder:font-sans placeholder:text-muted-foreground/70 focus:outline-none"
                      />
                      <Button
                        type="submit"
                        size="sm"
                        disabled={!baseUrl.trim() || detecting}
                        className="h-8 shrink-0 gap-1.5 px-3 text-[12px]"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        {t('lab.endpoint.detectInitial')}
                      </Button>
                    </form>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Right Inline Docked Inspector / Playground Split Pane */}
      <ModelInspectorDrawer
        open={isActive && inspectedModelId !== null}
        onOpenChange={(open) => {
          if (!open && isActive) setInspectedModelId(null);
        }}
        modelId={inspectedModelId}
        initialTab={inspectorTab}
        baseUrl={baseUrl || detected?.normalizedBaseUrl || ''}
        vendorHint={vendorHint || detected?.vendorHint || null}
        rawUrlMode={rawUrlMode}
        protocol={
          autoProtocols?.get(inspectedModelId ?? '') ?? effectiveProtocol
        }
        auth={buildAuth()}
        ephemeralApiKey={activeKey.trim() || null}
        keyMasked={
          activeKey.trim() ? maskApiKey(activeKey.trim()) : storedKeyMasked
        }
        probeResult={
          inspectedModelId ? (results[inspectedModelId] ?? null) : null
        }
        modelCapabilities={
          inspectedModelId
            ? models.find((m) => m.id === inspectedModelId)?.capabilities
            : undefined
        }
        clientIdentity={clientIdentity}
        canStepPrev={(() => {
          if (inspectedModelId === null) return false;
          const order =
            visibleModelIds.length > 0
              ? visibleModelIds
              : models.map((m) => m.id);
          return order.indexOf(inspectedModelId) > 0;
        })()}
        canStepNext={(() => {
          if (inspectedModelId === null) return false;
          const order =
            visibleModelIds.length > 0
              ? visibleModelIds
              : models.map((m) => m.id);
          const idx = order.indexOf(inspectedModelId);
          return idx >= 0 && idx < order.length - 1;
        })()}
        onStepModel={(delta) => {
          if (!inspectedModelId) return;
          const order =
            visibleModelIds.length > 0
              ? visibleModelIds
              : models.map((m) => m.id);
          const idx = order.indexOf(inspectedModelId);
          const targetId = order[idx + delta];
          if (targetId) setInspectedModelId(targetId);
        }}
        onRetestModel={
          inspectedModelId && !isProbing
            ? () => void runProbeForModels([inspectedModelId])
            : undefined
        }
        isModelRunning={
          inspectedModelId !== null && runningModels.has(inspectedModelId)
        }
      />
    </div>
  );
}

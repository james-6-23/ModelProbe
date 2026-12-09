import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Eraser,
  FileSearch,
  Loader2,
  MessageSquare,
  Play,
  Send,
  Square,
  X,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { MarkdownContent } from '@/components/MarkdownContent';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { getIpc } from '@/lib/ipc';
import type {
  CatalogModel,
  ChatMessage,
  ChatStreamEvent,
  EndpointAuth,
  ProbeModelResult,
  ProtocolKind,
  ReasoningEffort,
} from '@/lib/ipc/types';
import { copyClientSnippetViaBackend } from '@/lib/tester/clientSnippets';
import { extractProbePromptFromRequestBody } from '@/lib/tester/exchangeFormat';
import {
  formatProviderTierMetrics,
  inferProviderTierFromResult,
} from '@/lib/tester/providerTier';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { CapabilityIcon } from './CapabilityIcon';
import { ProviderTierBadge } from './ProviderTierBadge';
import {
  catalogModelToCapabilities,
  formatContextWindow,
  formatModelCost,
} from './catalogUtils';
import { HttpExchangeViewer } from './HttpExchangeViewer';
import {
  capabilityLabelKey,
  errorCategoryLabelKey,
  formatLatencyMs,
  protocolShortLabelKey,
} from './types';

interface PlaygroundEntry {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  error?: string;
}

/** One in-flight playground stream. Replaced (never reused) per message. */
interface StreamSession {
  assistantId: string;
  /** Backend run id, known only once `testerChatStream` resolves. */
  runId: string | null;
  /** A terminal `done`/`error` event has been received. */
  finished: boolean;
  /** Deltas received since the last flush, applied once per frame. */
  pendingText: string;
  pendingReasoning: string;
  rafId: number | null;
  timerId: ReturnType<typeof setTimeout> | null;
}

interface StreamTelemetry {
  ttftMs: number | null;
  totalMs: number | null;
  tokensPerSec: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  returnedModel: string | null;
}

type ReasoningEffortOption = 'default' | ReasoningEffort;

const REASONING_EFFORT_OPTIONS: ReadonlyArray<{
  value: ReasoningEffortOption;
  labelKey: string;
}> = [
  { value: 'default', labelKey: 'lab.drawer.reasoningEffortDefault' },
  { value: 'off', labelKey: 'lab.drawer.reasoningEffortOff' },
  { value: 'none', labelKey: 'lab.drawer.reasoningEffortNone' },
  { value: 'minimal', labelKey: 'lab.drawer.reasoningEffortMinimal' },
  { value: 'low', labelKey: 'lab.drawer.reasoningEffortLow' },
  { value: 'medium', labelKey: 'lab.drawer.reasoningEffortMedium' },
  { value: 'high', labelKey: 'lab.drawer.reasoningEffortHigh' },
  { value: 'xhigh', labelKey: 'lab.drawer.reasoningEffortXhigh' },
];

const INSPECTOR_WIDTH_KEY = 'modelprobe:inspector-width';
const DEFAULT_INSPECTOR_WIDTH = 450;

function readStoredInspectorWidth(): number {
  try {
    const raw = Number(localStorage.getItem(INSPECTOR_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= 340 && raw <= 680) return raw;
  } catch {
    /* ignore */
  }
  return DEFAULT_INSPECTOR_WIDTH;
}

export interface ModelInspectorDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  modelId: string | null;
  initialTab: 'playground' | 'inspect';
  baseUrl: string;
  vendorHint?: string | null;
  rawUrlMode: boolean;
  protocol: ProtocolKind;
  auth: EndpointAuth;
  ephemeralApiKey: string | null;
  keyMasked: string | null;
  probeResult: ProbeModelResult | null;
  /**
   * Wire-client identity override (User-Agent) for playground chat;
   * `null` = the honest ModelProbe default.
   */
  clientIdentity?: string | null;
  onStepModel?: (delta: -1 | 1) => void;
  canStepPrev?: boolean;
  canStepNext?: boolean;
  onRetestModel?: () => void;
  isModelRunning?: boolean;
}

export function ModelInspectorDrawer({
  open,
  onOpenChange,
  modelId,
  initialTab,
  baseUrl,
  vendorHint,
  rawUrlMode,
  protocol,
  auth,
  ephemeralApiKey,
  keyMasked,
  probeResult,
  clientIdentity = null,
  onStepModel,
  canStepPrev = false,
  canStepNext = false,
  onRetestModel,
  isModelRunning = false,
}: ModelInspectorDrawerProps) {
  const { t } = useTranslation();
  const [panelWidth, setPanelWidth] = useState<number>(
    readStoredInspectorWidth,
  );
  const [isDraggingWidth, setIsDraggingWidth] = useState(false);
  const [tab, setTab] = useState<'playground' | 'inspect'>(initialTab);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [temperature, setTemperature] = useState<string>('0.7');
  const [reasoningEffort, setReasoningEffort] =
    useState<ReasoningEffortOption>('default');
  const [draft, setDraft] = useState('');
  const [entries, setEntries] = useState<PlaygroundEntry[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<StreamTelemetry | null>(null);
  const [catalogSpec, setCatalogSpec] = useState<CatalogModel | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // The current stream. Events from any other (stale) session are ignored.
  const sessionRef = useRef<StreamSession | null>(null);

  /** Apply buffered deltas for `session` to its assistant entry now. */
  const flushSession = useCallback((session: StreamSession) => {
    if (session.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(session.rafId);
    }
    if (session.timerId !== null) clearTimeout(session.timerId);
    session.rafId = null;
    session.timerId = null;
    const text = session.pendingText;
    const reasoning = session.pendingReasoning;
    if (!text && !reasoning) return;
    session.pendingText = '';
    session.pendingReasoning = '';
    setEntries((prev) =>
      prev.map((item) =>
        item.id === session.assistantId
          ? {
              ...item,
              content: item.content + text,
              reasoning: reasoning
                ? (item.reasoning ?? '') + reasoning
                : item.reasoning,
            }
          : item,
      ),
    );
  }, []);

  const scheduleFlush = useCallback(
    (session: StreamSession) => {
      if (session.rafId !== null || session.timerId !== null) return;
      const run = () => flushSession(session);
      if (typeof requestAnimationFrame === 'function') {
        session.rafId = requestAnimationFrame(run);
      }
      // rAF is paused in hidden windows; never hold text back for long.
      session.timerId = setTimeout(run, 100);
    },
    [flushSession],
  );

  /**
   * Abandon the current stream: keep whatever text already arrived, ask the
   * backend to stop (if we know the run id yet — otherwise it is cancelled as
   * soon as `testerChatStream` resolves), and ignore any further events.
   */
  const cancelActiveStream = useCallback(
    (opts: { keepPartial: boolean }) => {
      const session = sessionRef.current;
      if (!session) return;
      sessionRef.current = null;
      if (opts.keepPartial) {
        flushSession(session);
      } else {
        if (
          session.rafId !== null &&
          typeof cancelAnimationFrame === 'function'
        ) {
          cancelAnimationFrame(session.rafId);
        }
        if (session.timerId !== null) clearTimeout(session.timerId);
      }
      if (session.runId !== null && !session.finished) {
        void getIpc()
          .testerCancelProbe({ runId: session.runId })
          .catch(() => {
            /* already finished */
          });
      }
      setActiveRunId(null);
      setStreaming(false);
    },
    [flushSession],
  );

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, modelId, open]);

  useEffect(() => {
    // Switching to a different model (or closing): stop the old stream so its
    // deltas cannot land in the new model's conversation, then reset chat.
    cancelActiveStream({ keepPartial: false });
    setEntries([]);
    setTelemetry(null);
    setDraft('');
  }, [modelId, cancelActiveStream]);

  useEffect(() => {
    if (!open || !modelId) {
      setCatalogSpec(null);
      return;
    }
    let cancelled = false;
    void getIpc()
      .testerModelsCatalogLookup({
        modelId,
        baseUrl: baseUrl || null,
        vendorHint: vendorHint || null,
      })
      .then((spec) => {
        if (!cancelled) setCatalogSpec(spec);
      })
      .catch(() => {
        if (!cancelled) setCatalogSpec(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, modelId, baseUrl, vendorHint]);

  useEffect(
    () => () => cancelActiveStream({ keepPartial: false }),
    [cancelActiveStream],
  );

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [entries]);

  const stopStream = () => {
    cancelActiveStream({ keepPartial: true });
  };

  const sendMessage = async () => {
    if (!modelId || streaming) return;
    const text = draft.trim();
    if (!text) return;

    const userEntry: PlaygroundEntry = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
    };
    const assistantId = `a-${Date.now() + 1}`;
    const session: StreamSession = {
      assistantId,
      runId: null,
      finished: false,
      pendingText: '',
      pendingReasoning: '',
      rafId: null,
      timerId: null,
    };
    sessionRef.current = session;
    const assistantEntry: PlaygroundEntry = {
      id: assistantId,
      role: 'assistant',
      content: '',
      reasoning: '',
    };

    const nextHistory: ChatMessage[] = [];
    if (systemPrompt.trim()) {
      nextHistory.push({ role: 'system', content: systemPrompt.trim() });
    }
    for (const e of entries) {
      if (!e.error) {
        nextHistory.push({ role: e.role, content: e.content });
      }
    }
    nextHistory.push({ role: 'user', content: text });

    setEntries((prev) => [...prev, userEntry, assistantEntry]);
    setDraft('');
    setStreaming(true);
    setTelemetry({
      ttftMs: null,
      totalMs: null,
      tokensPerSec: null,
      inputTokens: null,
      outputTokens: null,
      returnedModel: null,
    });

    const parsedTemp = Number(temperature);
    const tempVal = Number.isFinite(parsedTemp)
      ? Math.min(2, Math.max(0, parsedTemp))
      : null;

    const handleEvent = (ev: ChatStreamEvent) => {
      // Stale stream (stopped, or the drawer moved to another model).
      if (sessionRef.current !== session || session.finished) return;
      if (ev.kind === 'delta') {
        session.pendingText += ev.text;
        if (ev.reasoning) session.pendingReasoning += ev.reasoning;
        scheduleFlush(session);
        if (ev.ttftMs !== null) {
          setTelemetry((prev) =>
            prev && prev.ttftMs === null
              ? { ...prev, ttftMs: ev.ttftMs }
              : prev,
          );
        }
      } else if (ev.kind === 'done') {
        session.finished = true;
        flushSession(session);
        sessionRef.current = null;
        setTelemetry((prev) => ({
          ttftMs: prev?.ttftMs ?? null,
          totalMs: ev.totalMs,
          tokensPerSec: ev.tokensPerSec,
          inputTokens: ev.inputTokens,
          outputTokens: ev.outputTokens,
          returnedModel: ev.returnedModel,
        }));
        setActiveRunId(null);
        setStreaming(false);
      } else if (ev.kind === 'error') {
        session.finished = true;
        flushSession(session);
        sessionRef.current = null;
        setEntries((prev) =>
          prev.map((item) =>
            item.id === assistantId ? { ...item, error: ev.message } : item,
          ),
        );
        setActiveRunId(null);
        setStreaming(false);
      }
    };

    const selectedEffort: ReasoningEffort | null =
      reasoningEffort === 'default' ? null : reasoningEffort;
    const enableReasoning =
      selectedEffort !== null &&
      selectedEffort !== 'off' &&
      selectedEffort !== 'none';

    try {
      const { runId } = await getIpc().testerChatStream(
        {
          baseUrl,
          rawUrlMode,
          auth,
          protocol,
          model: modelId,
          messages: nextHistory,
          temperature: tempVal,
          maxTokens: null,
          enableReasoning,
          reasoningEffort: selectedEffort,
          clientIdentity,
        },
        handleEvent,
      );
      session.runId = runId;
      if (session.finished) {
        // `done`/`error` raced ahead of the invoke reply: nothing to track.
        return;
      }
      if (sessionRef.current !== session) {
        // Stopped / model switched before we learned the id: cancel it now.
        void getIpc()
          .testerCancelProbe({ runId })
          .catch(() => {
            /* already finished */
          });
        return;
      }
      setActiveRunId(runId);
    } catch (err) {
      if (sessionRef.current !== session) return;
      session.finished = true;
      sessionRef.current = null;
      const msg = err instanceof Error ? err.message : String(err);
      setEntries((prev) =>
        prev.map((item) =>
          item.id === assistantId ? { ...item, error: msg } : item,
        ),
      );
      setStreaming(false);
    }
  };

  const copyCurl = () => {
    if (!modelId) return;
    void copyClientSnippetViaBackend(
      'curl',
      {
        baseUrl,
        rawUrlMode,
        protocol,
        apiKey: ephemeralApiKey,
        keyMasked,
        modelId,
      },
      auth,
    )
      .then(() => toast.success(t('lab.drawer.copiedCurl')))
      .catch(() => toast.error(t('common.copyFailed')));
  };

  const startResize = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = panelWidth;
      let latestW = startW;
      setIsDraggingWidth(true);

      const onMove = (ev: PointerEvent) => {
        // Dragging left edge: moving pointer left (smaller clientX) widens the right pane
        const next = Math.min(
          680,
          Math.max(340, Math.round(startW + (startX - ev.clientX))),
        );
        latestW = next;
        setPanelWidth(next);
      };
      const onUp = () => {
        setIsDraggingWidth(false);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        try {
          localStorage.setItem(INSPECTOR_WIDTH_KEY, String(latestW));
        } catch {
          /* ignore */
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [panelWidth],
  );

  useEffect(() => {
    if (!open || modelId === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const target = e.target;
        if (
          target instanceof HTMLElement &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT')
        ) {
          return;
        }
        e.preventDefault();
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, modelId, onOpenChange]);

  if (!open || modelId === null) return null;

  return (
    <aside
      aria-label={modelId}
      style={{ width: `${panelWidth}px` }}
      className="glass-surface animate-sheet-in relative flex max-w-[52vw] shrink-0 flex-col overflow-hidden border-l border-border/65"
    >
      {/* Draggable Left-Edge Resize Handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        onPointerDown={startResize}
        onDoubleClick={() => {
          setPanelWidth(DEFAULT_INSPECTOR_WIDTH);
          try {
            localStorage.setItem(
              INSPECTOR_WIDTH_KEY,
              String(DEFAULT_INSPECTOR_WIDTH),
            );
          } catch {
            /* ignore */
          }
        }}
        className="group absolute inset-y-0 left-0 z-20 flex w-1.5 cursor-col-resize items-center justify-center select-none"
      >
        <span
          aria-hidden
          className={cn(
            'h-10 w-[3px] rounded-full transition-opacity',
            isDraggingWidth
              ? 'bg-primary opacity-100'
              : 'bg-primary/65 opacity-0 group-hover:opacity-100',
          )}
        />
      </div>

      {/* Inline Inspector Header */}
      <div className="border-b border-border/60 bg-foreground/[0.02] px-4 pb-2.5 pt-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="truncate font-mono text-[13px] font-semibold tracking-tight text-foreground">
              {modelId}
            </h2>
            <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
              {t(protocolShortLabelKey(protocol))} · {baseUrl}
            </p>
            {catalogSpec && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1 font-mono text-[10px] text-muted-foreground">
                {formatContextWindow(catalogSpec.contextLimit) && (
                  <span className="rounded border border-border bg-background px-1.5 py-px">
                    {formatContextWindow(catalogSpec.contextLimit)} ctx
                  </span>
                )}
                {formatModelCost(
                  catalogSpec.inputCostPerM,
                  catalogSpec.outputCostPerM,
                ) && (
                  <span className="rounded border border-border bg-background px-1.5 py-px">
                    {formatModelCost(
                      catalogSpec.inputCostPerM,
                      catalogSpec.outputCostPerM,
                    )}
                    /1M
                  </span>
                )}
                {catalogSpec.releaseDate && (
                  <span className="rounded border border-border bg-background px-1.5 py-px">
                    {catalogSpec.releaseDate}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {onStepModel && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={!canStepPrev}
                  onClick={() => onStepModel(-1)}
                  className="h-6 w-6 text-muted-foreground hover:text-foreground"
                  title="Previous model"
                >
                  <ChevronUp className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={!canStepNext}
                  onClick={() => onStepModel(1)}
                  className="h-6 w-6 text-muted-foreground hover:text-foreground"
                  title="Next model"
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                </Button>
              </>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-6 w-6 shrink-0 text-muted-foreground hover:text-foreground"
              onClick={() => onOpenChange(false)}
              aria-label={t('common.close')}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        <div className="mt-2.5 flex items-center justify-between gap-2">
          <div role="tablist" className="seg-track">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'playground'}
              data-active={tab === 'playground'}
              onClick={() => setTab('playground')}
              className="seg-item px-2.5 text-[11.5px]"
            >
              <MessageSquare className="h-3 w-3" />
              {t('lab.drawer.tabPlayground')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'inspect'}
              data-active={tab === 'inspect'}
              onClick={() => setTab('inspect')}
              className="seg-item px-2.5 text-[11.5px]"
            >
              <FileSearch className="h-3 w-3" />
              {t('lab.drawer.tabInspect')}
            </button>
          </div>

          <div className="flex items-center gap-1">
            {onRetestModel && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={isModelRunning}
                className="h-6 gap-1 px-2 text-[11px]"
                onClick={onRetestModel}
              >
                {isModelRunning ? (
                  <Loader2 className="h-3 w-3 animate-spin text-primary" />
                ) : (
                  <Play className="h-2.5 w-2.5 text-primary" />
                )}
                <span>{t('lab.models.testOne')}</span>
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="h-6 gap-1 px-2 text-[11px]"
              onClick={copyCurl}
            >
              <Copy className="h-3 w-3" />
              cURL
            </Button>
          </div>
        </div>
      </div>

      {tab === 'playground' ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Compact controls */}
          <div className="space-y-2 border-b border-border/50 px-4 py-2.5 text-[11.5px]">
            <Input
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder={t('lab.drawer.systemPromptPlaceholder')}
              aria-label={t('lab.drawer.systemPrompt')}
              className="h-7 bg-background/60 text-[11.5px]"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-1.5 text-muted-foreground">
                <span>{t('lab.drawer.temperature')}</span>
                <input
                  type="number"
                  min={0}
                  max={2}
                  step={0.1}
                  value={temperature}
                  onChange={(e) => setTemperature(e.target.value)}
                  className="h-6 w-14 rounded-md border border-border/70 bg-background/60 px-1.5 font-mono text-[11px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </label>

              <div className="inline-flex items-center gap-1.5 text-muted-foreground">
                <Brain
                  className={cn(
                    'h-3.5 w-3.5 transition-colors',
                    reasoningEffort !== 'default' &&
                      reasoningEffort !== 'off' &&
                      reasoningEffort !== 'none' &&
                      'text-primary',
                  )}
                />
                <span>{t('lab.drawer.reasoning')}</span>
                <Select
                  value={reasoningEffort}
                  onValueChange={(v) =>
                    setReasoningEffort(v as ReasoningEffortOption)
                  }
                >
                  <SelectTrigger
                    aria-label={t('lab.drawer.reasoningEffort')}
                    className="h-6 w-auto min-w-[96px] gap-1 rounded-md border border-border/70 bg-background/60 px-2 py-0 text-[11px] text-foreground"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align="end">
                    {REASONING_EFFORT_OPTIONS.map((opt) => (
                      <SelectItem
                        key={opt.value}
                        value={opt.value}
                        className="text-[12px]"
                      >
                        {t(opt.labelKey)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {entries.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    stopStream();
                    setEntries([]);
                    setTelemetry(null);
                  }}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
                >
                  <Eraser className="h-3 w-3" />
                  {t('common.clear')}
                </button>
              )}
            </div>
          </div>

          {/* Message transcript */}
          <div
            ref={scrollRef}
            className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-4 py-3"
          >
            {entries.length === 0 ? (
              <div className="py-10 text-center text-[12px] text-muted-foreground">
                {t('lab.drawer.playgroundEmpty')}
              </div>
            ) : (
              entries.map((entry) => (
                <div
                  key={entry.id}
                  className={cn(
                    'rounded-lg px-3 py-2 text-[12px] leading-relaxed',
                    entry.role === 'user'
                      ? 'ml-8 bg-primary text-primary-foreground'
                      : 'mr-3 border border-border bg-background text-foreground',
                  )}
                >
                  {entry.reasoning && (
                    <details className="mb-1.5 rounded-lg bg-foreground/[0.04] px-2.5 py-1.5 text-[11px] text-muted-foreground">
                      <summary className="cursor-pointer font-medium select-none">
                        {t('lab.drawer.thinkingTrace')}
                      </summary>
                      <MarkdownContent
                        content={entry.reasoning}
                        className="mt-1.5 space-y-1.5 text-[11px] text-muted-foreground"
                      />
                    </details>
                  )}
                  {entry.error ? (
                    <div className="flex items-start gap-1.5 text-status-dead">
                      <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span className="break-words">{entry.error}</span>
                    </div>
                  ) : entry.content ? (
                    entry.role === 'assistant' ? (
                      <MarkdownContent content={entry.content} />
                    ) : (
                      <div className="whitespace-pre-wrap break-words">
                        {entry.content}
                      </div>
                    )
                  ) : streaming ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                  ) : (
                    ''
                  )}
                </div>
              ))
            )}
          </div>

          {/* Telemetry footer + composer */}
          <div className="border-t border-border/60 px-4 py-3 space-y-2">
            {telemetry && (
              <div className="tabular flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] font-mono text-muted-foreground">
                <span>TTFT {formatLatencyMs(telemetry.ttftMs)}</span>
                {telemetry.totalMs !== null && (
                  <span>Total {formatLatencyMs(telemetry.totalMs)}</span>
                )}
                {telemetry.tokensPerSec !== null && (
                  <span>{telemetry.tokensPerSec.toFixed(1)} tok/s</span>
                )}
                {telemetry.returnedModel &&
                  telemetry.returnedModel !== modelId && (
                    <span className="text-status-cooling">
                      → {telemetry.returnedModel}
                    </span>
                  )}
              </div>
            )}

            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                void sendMessage();
              }}
            >
              <Input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={t('lab.drawer.chatPlaceholder')}
                aria-label={t('lab.drawer.chatPlaceholder')}
                className="h-8 flex-1 px-2.5 text-[12px]"
              />
              {streaming || activeRunId ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="icon"
                  className="h-8 w-8 shrink-0"
                  onClick={stopStream}
                  aria-label={t('lab.models.stop')}
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </Button>
              ) : (
                <Button
                  type="submit"
                  size="icon"
                  disabled={!draft.trim()}
                  className="h-8 w-8 shrink-0"
                  aria-label={t('lab.drawer.send')}
                >
                  <Send className="h-3.5 w-3.5" />
                </Button>
              )}
            </form>
          </div>
        </div>
      ) : (
        /* Inspect Tab */
        <div
          style={{ overflowAnchor: 'none' }}
          className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 py-4 text-[12px]"
        >
          {catalogSpec && (
            <section>
              <h3 className="mb-1.5 px-1 text-[11px] font-medium text-muted-foreground">
                {t('lab.drawer.catalogSpecTitle')}
              </h3>
              <div className="overflow-hidden rounded-lg border border-border bg-background divide-y divide-border">
                <div className="flex items-center justify-between gap-3 px-3 py-2">
                  <span className="text-muted-foreground">
                    {t('lab.drawer.catalogSpecProvider')}
                  </span>
                  <span className="truncate font-medium">
                    {catalogSpec.providerName} · {catalogSpec.name}
                  </span>
                </div>
                {catalogSpec.releaseDate && (
                  <div className="flex items-center justify-between px-3 py-2">
                    <span className="text-muted-foreground">
                      {t('lab.drawer.catalogSpecRelease')}
                    </span>
                    <span className="tabular font-mono text-[11.5px]">
                      {catalogSpec.releaseDate}
                    </span>
                  </div>
                )}
                {catalogSpec.knowledge && (
                  <div className="flex items-center justify-between px-3 py-2">
                    <span className="text-muted-foreground">
                      {t('lab.drawer.catalogSpecKnowledge')}
                    </span>
                    <span className="tabular font-mono text-[11.5px]">
                      {catalogSpec.knowledge}
                    </span>
                  </div>
                )}
                {(catalogSpec.contextLimit || catalogSpec.outputLimit) && (
                  <div className="flex items-center justify-between px-3 py-2">
                    <span className="text-muted-foreground">
                      {t('lab.drawer.catalogSpecContext')}
                    </span>
                    <span className="tabular font-mono text-[11.5px]">
                      {formatContextWindow(catalogSpec.contextLimit) ?? '—'} /{' '}
                      {formatContextWindow(catalogSpec.outputLimit) ?? '—'}
                    </span>
                  </div>
                )}
                {formatModelCost(
                  catalogSpec.inputCostPerM,
                  catalogSpec.outputCostPerM,
                ) && (
                  <div className="flex items-center justify-between px-3 py-2">
                    <span className="text-muted-foreground">
                      {t('lab.drawer.catalogSpecPrice')}
                    </span>
                    <span className="tabular font-mono text-[11.5px]">
                      {formatModelCost(
                        catalogSpec.inputCostPerM,
                        catalogSpec.outputCostPerM,
                      )}
                      {catalogSpec.cacheReadCostPerM != null
                        ? ` (${t('lab.drawer.catalogSpecCacheRead')} $${Number(catalogSpec.cacheReadCostPerM.toFixed(3))})`
                        : ''}
                    </span>
                  </div>
                )}
                {catalogModelToCapabilities(catalogSpec).length > 0 && (
                  <div className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="text-muted-foreground">
                      {t('lab.drawer.catalogSpecCapabilities')}
                    </span>
                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                      {catalogModelToCapabilities(catalogSpec).map((b) => (
                        <span
                          key={b.capability}
                          className="inline-flex items-center gap-1 rounded border border-border bg-muted/60 px-1.5 py-0.5 text-[10.5px]"
                        >
                          <CapabilityIcon
                            capability={b.capability}
                            colored
                            className="h-3 w-3"
                          />
                          <span>{t(capabilityLabelKey(b.capability))}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}

          {!probeResult ? (
            <div className="py-10 text-center text-muted-foreground">
              {t('lab.drawer.inspectEmpty')}
            </div>
          ) : (
            <>
              {/* Status & Model identity comparison */}
              <div className="overflow-hidden rounded-lg border border-border bg-background divide-y divide-border">
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-muted-foreground">
                    {t('lab.drawer.status')}
                  </span>
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 font-medium',
                      probeResult.status === 'passed'
                        ? 'text-status-active'
                        : 'text-status-dead',
                    )}
                  >
                    {probeResult.status === 'passed' ? (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5" />
                    )}
                    {probeResult.httpStatus ?? '—'} ·{' '}
                    {probeResult.status === 'passed'
                      ? t('lab.models.passed')
                      : probeResult.errorCategory
                        ? t(errorCategoryLabelKey(probeResult.errorCategory))
                        : t('lab.models.failed')}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3 px-3 py-2">
                  <span className="text-muted-foreground">
                    {t('lab.drawer.requestedModel')}
                  </span>
                  <code className="truncate font-mono text-[11.5px]">
                    {probeResult.modelId}
                  </code>
                </div>
                <div className="flex items-center justify-between gap-3 px-3 py-2">
                  <span className="text-muted-foreground">
                    {t('lab.drawer.returnedModel')}
                  </span>
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 truncate font-mono text-[11.5px]',
                      probeResult.modelMismatch &&
                        'font-semibold text-status-cooling',
                    )}
                  >
                    {probeResult.modelMismatch && (
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    )}
                    {probeResult.returnedModel ?? '—'}
                  </span>
                </div>
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-muted-foreground">
                    {t('lab.drawer.latency')}
                  </span>
                  <span className="tabular font-mono text-[11.5px]">
                    TTFT {formatLatencyMs(probeResult.ttftMs)} / Total{' '}
                    {formatLatencyMs(probeResult.totalMs)}
                  </span>
                </div>
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-muted-foreground">
                    {t('lab.drawer.tokens')}
                  </span>
                  <span className="tabular font-mono text-[11.5px]">
                    {probeResult.inputTokens ?? '—'} in /{' '}
                    {probeResult.outputTokens ?? '—'} out
                    {probeResult.tokensPerSec !== null
                      ? ` (${probeResult.tokensPerSec.toFixed(1)} tok/s)`
                      : ''}
                  </span>
                </div>
                {(() => {
                  const tierInfo = inferProviderTierFromResult(probeResult, {
                    baseUrl,
                    vendorHint,
                    apiKey: ephemeralApiKey,
                    keyMasked,
                  });
                  if (!tierInfo) return null;
                  const metrics = formatProviderTierMetrics(tierInfo);
                  return (
                    <div className="flex items-center justify-between gap-2 px-3 py-2">
                      <span className="text-muted-foreground">
                        {t(
                          tierInfo.provider === 'anthropic'
                            ? 'lab.providerTier.anthropicTitle'
                            : 'lab.providerTier.openaiTitle',
                        )}
                      </span>
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <ProviderTierBadge info={tierInfo} size="sm" />
                        {metrics && (
                          <span className="tabular font-mono text-[10.5px] text-muted-foreground">
                            {metrics}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Test request prompt card (when captured from requestBody) */}
              {(() => {
                const promptText = extractProbePromptFromRequestBody(
                  probeResult.requestBody,
                );
                if (!promptText) return null;
                return (
                  <section>
                    <h3 className="mb-1.5 px-1 text-[11px] font-medium text-muted-foreground">
                      {t('lab.drawer.testRequest')}
                    </h3>
                    <div className="rounded-xl border border-primary/20 bg-primary/[0.045] px-3.5 py-2 text-[12px] leading-relaxed text-foreground/90 whitespace-pre-wrap break-words">
                      {promptText}
                    </div>
                  </section>
                );
              })()}

              {/* Full reply (Markdown) or error detail (monospace) */}
              <section>
                <h3 className="mb-1.5 px-1 text-[11px] font-medium text-muted-foreground">
                  {probeResult.status === 'passed'
                    ? t('lab.drawer.fullReply')
                    : t('lab.drawer.errorDetail')}
                </h3>
                <div className="max-h-72 overflow-auto rounded-xl border border-border/70 bg-background/80 px-3.5 py-2.5">
                  {probeResult.status === 'passed' &&
                  (probeResult.fullReply ?? probeResult.replyPreview) ? (
                    <MarkdownContent
                      content={
                        probeResult.fullReply ?? probeResult.replyPreview ?? ''
                      }
                      className="text-[12.5px] leading-relaxed text-foreground/95"
                    />
                  ) : (
                    <pre className="whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-foreground/90">
                      {probeResult.errorDetail ??
                        probeResult.fullReply ??
                        probeResult.replyPreview ??
                        '—'}
                    </pre>
                  )}
                </div>
              </section>

              {/* Active probes breakdown */}
              {probeResult.activeProbes.length > 0 && (
                <section>
                  <h3 className="mb-1.5 px-1 text-[11px] font-medium text-muted-foreground">
                    {t('lab.drawer.activeProbes')}
                  </h3>
                  <div className="overflow-hidden rounded-lg border border-border bg-background divide-y divide-border">
                    {probeResult.activeProbes.map((ap) => (
                      <div
                        key={ap.capability}
                        className="flex items-start justify-between gap-2 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="inline-flex items-center gap-1.5 font-medium">
                            <CapabilityIcon
                              capability={ap.capability}
                              className="h-3.5 w-3.5"
                            />
                            <span>{t(capabilityLabelKey(ap.capability))}</span>
                          </div>
                          {ap.detail && (
                            <div className="text-[11px] text-muted-foreground">
                              {ap.detail}
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5 font-mono text-[11px]">
                          <span className="text-muted-foreground">
                            {formatLatencyMs(ap.latencyMs)}
                          </span>
                          {ap.passed ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-status-active" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5 text-status-dead" />
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Full HTTP Request & Response Exchange (JSON / Raw SSE / Headers) */}
              <section>
                <h3 className="mb-1.5 px-1 text-[11px] font-medium text-muted-foreground">
                  {t('lab.exchange.title')}
                </h3>
                <HttpExchangeViewer result={probeResult} />
              </section>
            </>
          )}
        </div>
      )}
    </aside>
  );
}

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
  Download,
  Eraser,
  FileSearch,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  Play,
  Send,
  Sparkles,
  Square,
  Volume2,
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
  CapabilityBadge,
  CatalogModel,
  ChatMessage,
  ChatStreamEvent,
  EndpointAuth,
  ProbeModelResult,
  ProtocolKind,
  ReasoningEffort,
  TesterGenerateImageResult,
  TesterGenerateSpeechResult,
  TtsOutputFormat,
} from '@/lib/ipc/types';
import {
  copyClientSnippetViaBackend,
  type PlaygroundModality,
} from '@/lib/tester/clientSnippets';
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
  isImageGenModelId,
  isTtsModelId,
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
  cacheReadTokens: number | null;
  cacheCreationTokens: number | null;
  returnedModel: string | null;
}

interface ImagePlaygroundItem {
  id: string;
  prompt: string;
  size: string | null;
  loading: boolean;
  result?: TesterGenerateImageResult;
  error?: string;
}

interface TtsPlaygroundItem {
  id: string;
  input: string;
  loading: boolean;
  result?: TesterGenerateSpeechResult;
  error?: string;
}

const IMAGE_SIZE_OPTIONS = [
  'auto',
  '1024x1024',
  '1024x1792',
  '1792x1024',
  '512x512',
] as const;

const TTS_VOICE_PRESETS = [
  'alloy',
  'nova',
  'shimmer',
  'echo',
  'onyx',
  'fable',
  'ash',
  'coral',
  'sage',
  'Cherry',
  'Kore',
  'af_heart',
] as const;

const TTS_FORMATS: readonly TtsOutputFormat[] = [
  'mp3',
  'wav',
  'opus',
  'aac',
  'flac',
];

const TTS_SPEED_OPTIONS = ['0.75', '1.0', '1.25', '1.5', '2.0'] as const;

function inferDefaultTtsVoice(
  modelId: string | null,
  protocol: ProtocolKind,
): string {
  if (protocol === 'geminiNative') return 'Kore';
  const lower = (modelId ?? '').toLowerCase();
  if (lower.includes('qwen') && lower.includes('tts')) return 'Cherry';
  if (lower.includes('kokoro')) return 'af_heart';
  return 'alloy';
}

function detectInitialPlaygroundMode(
  modelId: string | null,
  capabilities?: CapabilityBadge[],
): PlaygroundModality {
  if (
    capabilities?.some((b) => b.capability === 'tts' && b.source !== 'failed')
  ) {
    return 'tts';
  }
  if (
    capabilities?.some(
      (b) => b.capability === 'imageGen' && b.source !== 'failed',
    )
  ) {
    return 'image';
  }
  if (modelId && isTtsModelId(modelId)) return 'tts';
  if (modelId && isImageGenModelId(modelId)) return 'image';
  return 'chat';
}

function formatMediaBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function makeMediaRunId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `media-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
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
  modelCapabilities?: CapabilityBadge[];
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
  modelCapabilities,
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
  const [playgroundMode, setPlaygroundMode] = useState<PlaygroundModality>(() =>
    detectInitialPlaygroundMode(modelId, modelCapabilities),
  );
  // Image Generation playground state
  const [imageDraft, setImageDraft] = useState('');
  const [imageSize, setImageSize] = useState<string>('auto');
  const [imageItems, setImageItems] = useState<ImagePlaygroundItem[]>([]);
  // TTS Speech playground state
  const [ttsDraft, setTtsDraft] = useState('');
  const [ttsVoiceSelect, setTtsVoiceSelect] = useState<string>(() =>
    inferDefaultTtsVoice(modelId, protocol),
  );
  const [ttsCustomVoice, setTtsCustomVoice] = useState('');
  const [ttsFormat, setTtsFormat] = useState<TtsOutputFormat>('mp3');
  const [ttsSpeed, setTtsSpeed] = useState<string>('1.0');
  const [ttsItems, setTtsItems] = useState<TtsPlaygroundItem[]>([]);
  const [mediaRunning, setMediaRunning] = useState(false);
  const mediaRunIdRef = useRef<string | null>(null);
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

  const cancelActiveMedia = useCallback(() => {
    const rid = mediaRunIdRef.current;
    if (!rid) return;
    mediaRunIdRef.current = null;
    void getIpc()
      .testerCancelProbe({ runId: rid })
      .catch(() => {
        /* already finished */
      });
    setMediaRunning(false);
  }, []);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, modelId, open]);

  const modelCapabilitiesRef = useRef(modelCapabilities);
  modelCapabilitiesRef.current = modelCapabilities;

  useEffect(() => {
    // Switching to a different model (or closing): stop old streams/media runs
    // and reset playground state to match the new model's primary modality.
    cancelActiveStream({ keepPartial: false });
    cancelActiveMedia();
    setEntries([]);
    setTelemetry(null);
    setDraft('');
    setImageItems([]);
    setImageDraft('');
    setTtsItems([]);
    setTtsDraft('');
    setPlaygroundMode(
      detectInitialPlaygroundMode(modelId, modelCapabilitiesRef.current),
    );
    setTtsVoiceSelect(inferDefaultTtsVoice(modelId, protocol));
  }, [modelId, protocol, cancelActiveStream, cancelActiveMedia]);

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
    () => () => {
      cancelActiveStream({ keepPartial: false });
      cancelActiveMedia();
    },
    [cancelActiveStream, cancelActiveMedia],
  );

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [entries, imageItems, ttsItems]);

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
      cacheReadTokens: null,
      cacheCreationTokens: null,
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
          cacheReadTokens: ev.cacheReadTokens,
          cacheCreationTokens: ev.cacheCreationTokens,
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

  const runImageGeneration = async (promptOverride?: string) => {
    if (!modelId || mediaRunning) return;
    const prompt = (promptOverride ?? imageDraft).trim();
    if (!prompt) return;

    const itemId = `img-${Date.now()}`;
    const runId = makeMediaRunId();
    mediaRunIdRef.current = runId;
    setMediaRunning(true);
    if (!promptOverride) setImageDraft('');
    const chosenSize = imageSize === 'auto' ? null : imageSize;
    setImageItems((prev) => [
      ...prev,
      { id: itemId, prompt, size: chosenSize, loading: true },
    ]);

    try {
      const res = await getIpc().testerGenerateImage({
        baseUrl,
        rawUrlMode,
        auth,
        protocol,
        model: modelId,
        prompt,
        size: chosenSize,
        clientIdentity,
        runId,
      });
      if (mediaRunIdRef.current !== runId) return;
      mediaRunIdRef.current = null;
      setMediaRunning(false);
      setImageItems((prev) =>
        prev.map((it) =>
          it.id === itemId ? { ...it, loading: false, result: res } : it,
        ),
      );
    } catch (err) {
      const wasActive = mediaRunIdRef.current === runId;
      if (wasActive) {
        mediaRunIdRef.current = null;
        setMediaRunning(false);
      }
      const msg = err instanceof Error ? err.message : String(err);
      setImageItems((prev) =>
        prev.map((it) =>
          it.id === itemId
            ? { ...it, loading: false, error: wasActive ? msg : 'Cancelled' }
            : it,
        ),
      );
    }
  };

  const runTtsSynthesis = async (textOverride?: string) => {
    if (!modelId || mediaRunning) return;
    const text = (textOverride ?? ttsDraft).trim();
    if (!text) return;

    const itemId = `tts-${Date.now()}`;
    const runId = makeMediaRunId();
    mediaRunIdRef.current = runId;
    setMediaRunning(true);
    if (!textOverride) setTtsDraft('');
    const effectiveVoice =
      ttsVoiceSelect === '__custom__'
        ? ttsCustomVoice.trim() || null
        : ttsVoiceSelect;
    const parsedSpeed = Number(ttsSpeed);
    const speedVal =
      Number.isFinite(parsedSpeed) && parsedSpeed !== 1.0 ? parsedSpeed : null;

    setTtsItems((prev) => [
      ...prev,
      { id: itemId, input: text, loading: true },
    ]);

    try {
      const res = await getIpc().testerGenerateSpeech({
        baseUrl,
        rawUrlMode,
        auth,
        protocol,
        model: modelId,
        input: text,
        voice: effectiveVoice,
        responseFormat: ttsFormat,
        speed: speedVal,
        clientIdentity,
        runId,
      });
      if (mediaRunIdRef.current !== runId) return;
      mediaRunIdRef.current = null;
      setMediaRunning(false);
      setTtsItems((prev) =>
        prev.map((it) =>
          it.id === itemId ? { ...it, loading: false, result: res } : it,
        ),
      );
    } catch (err) {
      const wasActive = mediaRunIdRef.current === runId;
      if (wasActive) {
        mediaRunIdRef.current = null;
        setMediaRunning(false);
      }
      const msg = err instanceof Error ? err.message : String(err);
      setTtsItems((prev) =>
        prev.map((it) =>
          it.id === itemId
            ? { ...it, loading: false, error: wasActive ? msg : 'Cancelled' }
            : it,
        ),
      );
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
        modality: playgroundMode,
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
              {playgroundMode === 'image' ? (
                <ImageIcon className="h-3 w-3" />
              ) : playgroundMode === 'tts' ? (
                <Volume2 className="h-3 w-3" />
              ) : (
                <MessageSquare className="h-3 w-3" />
              )}
              {playgroundMode === 'image'
                ? t('lab.drawer.tabPlaygroundImage')
                : playgroundMode === 'tts'
                  ? t('lab.drawer.tabPlaygroundTts')
                  : t('lab.drawer.tabPlayground')}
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
          {/* Modality switcher bar (Chat / Image / TTS) */}
          <div className="flex items-center justify-between gap-2 border-b border-border/45 bg-foreground/[0.015] px-4 py-1.5">
            {/* Modality dropdown: a select keeps the bar compact even when
                more modalities land later; the leading icon mirrors the
                current choice since <option> cannot render SVG. */}
            <label className="inline-flex items-center gap-1.5">
              {playgroundMode === 'image' ? (
                <ImageIcon
                  className="h-3 w-3 shrink-0 text-muted-foreground"
                  aria-hidden
                />
              ) : playgroundMode === 'tts' ? (
                <Volume2
                  className="h-3 w-3 shrink-0 text-muted-foreground"
                  aria-hidden
                />
              ) : (
                <MessageSquare
                  className="h-3 w-3 shrink-0 text-muted-foreground"
                  aria-hidden
                />
              )}
              <select
                value={playgroundMode}
                onChange={(e) =>
                  setPlaygroundMode(e.target.value as PlaygroundModality)
                }
                aria-label={t('lab.drawer.modeAria')}
                className="h-6 rounded-md border border-border/70 bg-background/80 px-1.5 text-[11px] font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="chat">{t('lab.drawer.modeChat')}</option>
                <option value="image">{t('lab.drawer.modeImage')}</option>
                <option value="tts">{t('lab.drawer.modeTts')}</option>
              </select>
            </label>

            {((playgroundMode === 'chat' && entries.length > 0) ||
              (playgroundMode === 'image' && imageItems.length > 0) ||
              (playgroundMode === 'tts' && ttsItems.length > 0)) && (
              <button
                type="button"
                onClick={() => {
                  if (playgroundMode === 'chat') {
                    stopStream();
                    setEntries([]);
                    setTelemetry(null);
                  } else if (playgroundMode === 'image') {
                    cancelActiveMedia();
                    setImageItems([]);
                  } else {
                    cancelActiveMedia();
                    setTtsItems([]);
                  }
                }}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
              >
                <Eraser className="h-3 w-3" />
                {t('common.clear')}
              </button>
            )}
          </div>

          {playgroundMode === 'image' ? (
            <>
              {/* Image Generation Controls */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 px-4 py-2 text-[11.5px]">
                <div className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <span>{t('lab.drawer.imageSize')}</span>
                  <Select value={imageSize} onValueChange={setImageSize}>
                    <SelectTrigger
                      aria-label={t('lab.drawer.imageSize')}
                      className="h-6 w-auto min-w-[112px] gap-1 rounded-md border border-border/70 bg-background/60 px-2 py-0 font-mono text-[11px] text-foreground"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {IMAGE_SIZE_OPTIONS.map((sz) => (
                        <SelectItem
                          key={sz}
                          value={sz}
                          className="font-mono text-[12px]"
                        >
                          {sz === 'auto' ? t('lab.drawer.imageSizeAuto') : sz}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Image Gallery Canvas */}
              <div
                ref={scrollRef}
                className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3"
              >
                {imageItems.length === 0 ? (
                  <div className="space-y-3 py-8 text-center">
                    <p className="px-2 text-[12px] text-muted-foreground">
                      {t('lab.drawer.imageEmpty')}
                    </p>
                    <div className="flex flex-col gap-1.5 px-2">
                      {[
                        t('lab.drawer.imageSample1'),
                        t('lab.drawer.imageSample2'),
                      ].map((sample) => (
                        <button
                          key={sample}
                          type="button"
                          disabled={mediaRunning}
                          onClick={() => void runImageGeneration(sample)}
                          className="rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-left text-[11.5px] text-foreground/90 transition-colors hover:border-primary/40 hover:bg-primary/[0.05] disabled:opacity-50"
                        >
                          <Sparkles className="mr-1.5 inline h-3 w-3 text-rose-500" />
                          {sample}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  imageItems.map((item) => (
                    <div
                      key={item.id}
                      className="overflow-hidden rounded-xl border border-border/75 bg-background/85 shadow-sm"
                    >
                      <div className="border-b border-border/50 bg-foreground/[0.02] px-3 py-2 text-[11.5px] text-foreground/90">
                        {item.prompt}
                      </div>
                      <div className="p-3">
                        {item.loading ? (
                          <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border py-12 text-[11.5px] text-muted-foreground">
                            <Loader2 className="h-5 w-5 animate-spin text-primary" />
                            <span>{t('lab.drawer.imageGenerating')}</span>
                          </div>
                        ) : item.error ? (
                          <div className="flex items-start gap-1.5 text-[12px] text-status-dead">
                            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span className="break-words">{item.error}</span>
                          </div>
                        ) : item.result ? (
                          <div className="space-y-2.5">
                            <div className="overflow-hidden rounded-lg border border-border/60 bg-muted/30">
                              <img
                                src={item.result.dataUri}
                                alt={item.prompt}
                                className="mx-auto max-h-[340px] w-auto object-contain"
                              />
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10.5px] text-muted-foreground">
                              <span>
                                {item.result.format}
                                {item.result.width && item.result.height
                                  ? ` · ${item.result.width}×${item.result.height}`
                                  : ''}
                                {' · '}
                                {formatMediaBytes(item.result.byteLength)}
                                {' · '}
                                {formatLatencyMs(item.result.totalMs)}
                              </span>
                              <a
                                href={item.result.dataUri}
                                download={`${modelId.replace(/[^a-zA-Z0-9._-]/g, '_')}-${item.id}.${item.result.format.toLowerCase() === 'jpeg' ? 'jpg' : item.result.format.toLowerCase()}`}
                                className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5 font-sans text-[11px] text-foreground hover:border-primary/40 hover:text-primary"
                              >
                                <Download className="h-3 w-3" />
                                {t('lab.drawer.imageDownload')}
                              </a>
                            </div>
                            {item.result.revisedPrompt &&
                              item.result.revisedPrompt !== item.prompt && (
                                <details className="rounded-lg bg-foreground/[0.04] px-2.5 py-1.5 text-[11px] text-muted-foreground">
                                  <summary className="cursor-pointer font-medium select-none">
                                    {t('lab.drawer.imageRevisedPrompt')}
                                  </summary>
                                  <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed">
                                    {item.result.revisedPrompt}
                                  </p>
                                </details>
                              )}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* Image Prompt Composer */}
              <div className="border-t border-border/60 px-4 py-3">
                <form
                  className="flex items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runImageGeneration();
                  }}
                >
                  <Input
                    value={imageDraft}
                    onChange={(e) => setImageDraft(e.target.value)}
                    placeholder={t('lab.drawer.imagePlaceholder')}
                    aria-label={t('lab.drawer.imagePlaceholder')}
                    className="h-8 flex-1 px-2.5 text-[12px]"
                  />
                  {mediaRunning ? (
                    <Button
                      type="button"
                      variant="destructive"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      onClick={cancelActiveMedia}
                      aria-label={t('lab.models.stop')}
                    >
                      <Square className="h-3.5 w-3.5 fill-current" />
                    </Button>
                  ) : (
                    <Button
                      type="submit"
                      size="sm"
                      disabled={!imageDraft.trim()}
                      className="h-8 shrink-0 gap-1 px-2.5 text-[11.5px]"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {t('lab.drawer.imageGenerate')}
                    </Button>
                  )}
                </form>
              </div>
            </>
          ) : playgroundMode === 'tts' ? (
            <>
              {/* TTS Voice / Format / Speed Controls */}
              <div className="space-y-2 border-b border-border/50 px-4 py-2 text-[11.5px]">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center gap-1.5 text-muted-foreground">
                    <span>{t('lab.drawer.ttsVoice')}</span>
                    <Select
                      value={ttsVoiceSelect}
                      onValueChange={setTtsVoiceSelect}
                    >
                      <SelectTrigger
                        aria-label={t('lab.drawer.ttsVoice')}
                        className="h-6 w-auto min-w-[94px] gap-1 rounded-md border border-border/70 bg-background/60 px-2 py-0 font-mono text-[11px] text-foreground"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {TTS_VOICE_PRESETS.map((v) => (
                          <SelectItem
                            key={v}
                            value={v}
                            className="font-mono text-[12px]"
                          >
                            {v}
                          </SelectItem>
                        ))}
                        <SelectItem value="__custom__" className="text-[12px]">
                          {t('lab.drawer.ttsVoiceCustom')}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="inline-flex items-center gap-1.5 text-muted-foreground">
                    <span>{t('lab.drawer.ttsFormat')}</span>
                    <Select
                      value={ttsFormat}
                      onValueChange={(v) => setTtsFormat(v as TtsOutputFormat)}
                    >
                      <SelectTrigger
                        aria-label={t('lab.drawer.ttsFormat')}
                        className="h-6 w-auto min-w-[72px] gap-1 rounded-md border border-border/70 bg-background/60 px-2 py-0 font-mono text-[11px] uppercase text-foreground"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {TTS_FORMATS.map((fmt) => (
                          <SelectItem
                            key={fmt}
                            value={fmt}
                            className="font-mono text-[12px] uppercase"
                          >
                            {fmt.toUpperCase()}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="inline-flex items-center gap-1.5 text-muted-foreground">
                    <span>{t('lab.drawer.ttsSpeed')}</span>
                    <Select value={ttsSpeed} onValueChange={setTtsSpeed}>
                      <SelectTrigger
                        aria-label={t('lab.drawer.ttsSpeed')}
                        className="h-6 w-auto min-w-[66px] gap-1 rounded-md border border-border/70 bg-background/60 px-2 py-0 font-mono text-[11px] text-foreground"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {TTS_SPEED_OPTIONS.map((spd) => (
                          <SelectItem
                            key={spd}
                            value={spd}
                            className="font-mono text-[12px]"
                          >
                            {spd}x
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {ttsVoiceSelect === '__custom__' && (
                  <Input
                    value={ttsCustomVoice}
                    onChange={(e) => setTtsCustomVoice(e.target.value)}
                    placeholder={t('lab.drawer.ttsVoiceCustomPlaceholder')}
                    aria-label={t('lab.drawer.ttsVoiceCustomPlaceholder')}
                    className="h-7 bg-background/60 font-mono text-[11.5px]"
                  />
                )}
              </div>

              {/* TTS Synthesized Audio Stream */}
              <div
                ref={scrollRef}
                className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3"
              >
                {ttsItems.length === 0 ? (
                  <div className="space-y-3 py-8 text-center">
                    <p className="px-2 text-[12px] text-muted-foreground">
                      {t('lab.drawer.ttsEmpty')}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={mediaRunning}
                      onClick={() =>
                        void runTtsSynthesis(t('lab.drawer.ttsSampleText'))
                      }
                      className="h-7 gap-1.5 px-3 text-[11.5px]"
                    >
                      <Volume2 className="h-3.5 w-3.5 text-fuchsia-500" />
                      {t('lab.drawer.ttsSampleBtn')}
                    </Button>
                  </div>
                ) : (
                  ttsItems.map((item) => (
                    <div
                      key={item.id}
                      className="overflow-hidden rounded-xl border border-border/75 bg-background/85 shadow-sm"
                    >
                      <div className="border-b border-border/50 bg-foreground/[0.02] px-3 py-2 text-[11.5px] text-foreground/90">
                        {item.input}
                      </div>
                      <div className="p-3">
                        {item.loading ? (
                          <div className="flex items-center gap-2 py-3 text-[11.5px] text-muted-foreground">
                            <Loader2 className="h-4 w-4 animate-spin text-primary" />
                            <span>{t('lab.drawer.ttsSynthesizing')}</span>
                          </div>
                        ) : item.error ? (
                          <div className="flex items-start gap-1.5 text-[12px] text-status-dead">
                            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span className="break-words">{item.error}</span>
                          </div>
                        ) : item.result ? (
                          <div className="space-y-2">
                            <audio
                              controls
                              autoPlay
                              src={item.result.dataUri}
                              aria-label={item.input}
                              className="h-9 w-full"
                            />
                            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10.5px] text-muted-foreground">
                              <span>
                                {item.result.format} ·{' '}
                                {formatMediaBytes(item.result.byteLength)} ·{' '}
                                {item.result.voiceUsed} · TTFT{' '}
                                {formatLatencyMs(item.result.ttftMs)} /{' '}
                                {formatLatencyMs(item.result.totalMs)}
                              </span>
                              <a
                                href={item.result.dataUri}
                                download={`${modelId.replace(/[^a-zA-Z0-9._-]/g, '_')}-${item.id}.${item.result.format.toLowerCase()}`}
                                className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5 font-sans text-[11px] text-foreground hover:border-primary/40 hover:text-primary"
                              >
                                <Download className="h-3 w-3" />
                                {t('lab.drawer.ttsDownload')}
                              </a>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* TTS Composer */}
              <div className="border-t border-border/60 px-4 py-3">
                <form
                  className="flex items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runTtsSynthesis();
                  }}
                >
                  <Input
                    value={ttsDraft}
                    onChange={(e) => setTtsDraft(e.target.value)}
                    placeholder={t('lab.drawer.ttsPlaceholder')}
                    aria-label={t('lab.drawer.ttsPlaceholder')}
                    className="h-8 flex-1 px-2.5 text-[12px]"
                  />
                  {mediaRunning ? (
                    <Button
                      type="button"
                      variant="destructive"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      onClick={cancelActiveMedia}
                      aria-label={t('lab.models.stop')}
                    >
                      <Square className="h-3.5 w-3.5 fill-current" />
                    </Button>
                  ) : (
                    <Button
                      type="submit"
                      size="sm"
                      disabled={!ttsDraft.trim()}
                      className="h-8 shrink-0 gap-1 px-2.5 text-[11.5px]"
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                      {t('lab.drawer.ttsSynthesize')}
                    </Button>
                  )}
                </form>
              </div>
            </>
          ) : (
            <>
              {/* Compact chat controls */}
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
                    {(telemetry.cacheReadTokens ?? 0) > 0 && (
                      <span title={t('lab.drawer.cacheReadHint')}>
                        {t('lab.drawer.cacheRead', {
                          count: telemetry.cacheReadTokens ?? 0,
                        })}
                      </span>
                    )}
                    {(telemetry.cacheCreationTokens ?? 0) > 0 && (
                      <span title={t('lab.drawer.cacheWriteHint')}>
                        {t('lab.drawer.cacheWrite', {
                          count: telemetry.cacheCreationTokens ?? 0,
                        })}
                      </span>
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
            </>
          )}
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
                    {(probeResult.cacheReadTokens ?? 0) > 0 && (
                      <span
                        className="text-status-active"
                        title={t('lab.drawer.cacheReadHint')}
                      >
                        {' '}
                        ·{' '}
                        {t('lab.drawer.cacheRead', {
                          count: probeResult.cacheReadTokens ?? 0,
                        })}
                      </span>
                    )}
                    {(probeResult.cacheCreationTokens ?? 0) > 0 && (
                      <span title={t('lab.drawer.cacheWriteHint')}>
                        {' '}
                        ·{' '}
                        {t('lab.drawer.cacheWrite', {
                          count: probeResult.cacheCreationTokens ?? 0,
                        })}
                      </span>
                    )}
                  </span>
                </div>
                {probeResult.retryUsage && (
                  <div className="flex items-center justify-between px-3 py-2">
                    <span className="text-muted-foreground">
                      {t('lab.drawer.retryUsage', {
                        count: probeResult.retryUsage.count,
                      })}
                    </span>
                    <span className="tabular font-mono text-[11.5px]">
                      {probeResult.retryUsage.inputTokens ?? '—'} in /{' '}
                      {probeResult.retryUsage.outputTokens ?? '—'} out
                    </span>
                  </div>
                )}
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

import {
  useEffect,
  useMemo,
  useState,
  type ClipboardEvent,
  type RefObject,
} from 'react';
import {
  AlertTriangle,
  Bookmark,
  Check,
  ChevronDown,
  ClipboardPaste,
  Coins,
  Copy,
  Eye,
  EyeOff,
  Gauge,
  Globe,
  Hash,
  KeyRound,
  Layers,
  Link2,
  Loader2,
  Lock,
  RefreshCw,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import type {
  BalanceSnapshot,
  EndpointPresetSummary,
  Language,
  TesterClipboardPeek,
} from '@/lib/ipc/types';
import {
  detectMaskedKeyTokens,
  extractHost,
  maskApiKey,
  parseEndpointInput,
} from '@/lib/tester/parser';
import {
  BUILTIN_PROVIDER_PRESETS,
  FEATURED_PROVIDERS,
  GENERIC_SK_PROVIDERS,
  providerDisplayName,
  type BuiltinProviderPreset,
} from '@/lib/tester/providerCatalog';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { ProviderTierInfo, TierProvider } from '@/lib/tester/providerTier';
import { ProviderTierBadge } from './ProviderTierBadge';
import { ProviderBrandIcon, VendorIcon } from './ProviderBrandIcon';

export { VendorIcon } from './ProviderBrandIcon';

export interface OmniPasteBarProps {
  clipboardPeek: TesterClipboardPeek | null;
  clipboardDismissed: boolean;
  onDismissClipboard: () => void;
  onConsumeClipboard: () => void;

  hasSession: boolean;
  baseUrl: string;
  onBaseUrlChange: (value: string) => void;
  rawUrlMode: boolean;
  onRawUrlModeChange: (next: boolean) => void;

  apiKeys: string[];
  activeKeyIndex: number;
  onActiveKeyEdit: (value: string) => void;
  apiKeyInputRef?: RefObject<HTMLInputElement>;
  needsKeyHint?: boolean;

  /** True when user pasted a generic `sk-...` key with no URL and needs to pick a provider. */
  awaitingProviderChoice?: boolean;
  onDismissProviderChoice?: () => void;
  onSelectBuiltinProvider?: (
    preset: BuiltinProviderPreset,
    overrideKey?: string,
  ) => void;
  onSubmitCustomUrlWithPendingKeys?: (url: string) => void;

  /** When loaded from a saved preset or history run, secret lives in Rust SQLite only. */
  presetId: string | null;
  presetLabel: string | null;
  presetKeyMasked: string | null;
  hasStoredSecret?: boolean;
  onClearPresetKey: () => void;

  presets?: EndpointPresetSummary[];
  onLoadPreset?: (preset: EndpointPresetSummary) => void;

  vendorHint: string | null;
  balance: BalanceSnapshot | null;
  providerTier?: ProviderTierInfo | null;
  tierProvider?: TierProvider | null;
  canCheckProviderTier?: boolean;
  checkingProviderTier?: boolean;
  tierProbeModel?: string;
  onCheckProviderTier?: () => void;
  warnings: string[];
  modelsCount: number;

  autoTestTop3: boolean;
  onAutoTestTop3Change: (next: boolean) => void;

  detecting: boolean;
  onPasteRawText: (raw: string) => void;
  onDetect: () => void;

  onCopyFullKey?: () => void;
  maskedKeySamples?: string[];
  onDismissMaskedWarning?: () => void;
  keyPoolOpen?: boolean;
  onToggleKeyPool?: () => void;
  activeProxyLabel?: string | null;
  onOpenProxySettings?: () => void;
}

const UNLIMITED_QUOTA_THRESHOLD = 10_000_000;

function formatBalanceText(
  balance: BalanceSnapshot,
  unlimitedLabel: string,
): { compact: string; full: string } {
  const sym = balance.currency === 'CNY' ? '¥' : '$';
  const full =
    balance.remainingUsd !== null && balance.totalUsd !== null
      ? `${sym}${balance.remainingUsd.toFixed(2)} / ${sym}${balance.totalUsd.toFixed(2)}`
      : balance.remainingUsd !== null
        ? `${sym}${balance.remainingUsd.toFixed(2)}`
        : (balance.rawText ?? '—');

  const isUnlimited =
    (balance.totalUsd !== null &&
      balance.totalUsd >= UNLIMITED_QUOTA_THRESHOLD) ||
    (balance.remainingUsd !== null &&
      balance.remainingUsd >= UNLIMITED_QUOTA_THRESHOLD);

  return {
    compact: isUnlimited ? unlimitedLabel : full,
    full,
  };
}

function localizeWarning(
  warning: string,
  t: (key: string) => string,
): { text: string; isNoModels: boolean } {
  const lower = warning.toLowerCase();
  if (lower.includes('no models discovered from /models')) {
    return { text: t('lab.warnings.noModels'), isNoModels: true };
  }
  if (lower.includes('populated from pasted candidate models')) {
    return { text: t('lab.warnings.fallbackCandidates'), isNoModels: false };
  }
  if (lower.includes('duplicate nextpagetoken')) {
    return { text: t('lab.warnings.geminiCycle'), isNoModels: false };
  }
  return { text: warning, isNoModels: false };
}

export function OmniPasteBar({
  clipboardPeek,
  clipboardDismissed,
  onDismissClipboard,
  onConsumeClipboard,
  hasSession,
  baseUrl,
  onBaseUrlChange,
  rawUrlMode,
  onRawUrlModeChange,
  apiKeys,
  activeKeyIndex,
  onActiveKeyEdit,
  apiKeyInputRef,
  needsKeyHint = false,
  awaitingProviderChoice = false,
  onDismissProviderChoice,
  onSelectBuiltinProvider,
  onSubmitCustomUrlWithPendingKeys,
  presetId,
  presetLabel,
  presetKeyMasked,
  hasStoredSecret = false,
  onClearPresetKey,
  presets = [],
  onLoadPreset,
  vendorHint,
  balance,
  providerTier = null,
  tierProvider = null,
  canCheckProviderTier = false,
  checkingProviderTier = false,
  tierProbeModel = 'gpt-6-astra',
  onCheckProviderTier,
  warnings,
  modelsCount,
  autoTestTop3,
  onAutoTestTop3Change,
  detecting,
  onPasteRawText,
  onDetect,
  onCopyFullKey,
  maskedKeySamples = [],
  onDismissMaskedWarning,
  keyPoolOpen = false,
  onToggleKeyPool,
  activeProxyLabel = null,
  onOpenProxySettings,
}: OmniPasteBarProps) {
  const { t, i18n } = useTranslation();
  const lang: Language =
    i18n.language === 'zh-CN' || i18n.language.startsWith('zh')
      ? 'zh-CN'
      : 'en';

  const [pasteDraft, setPasteDraft] = useState('');
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [revealKey, setRevealKey] = useState(false);
  const [quickUrl, setQuickUrl] = useState('');
  const [quickKey, setQuickKey] = useState('');
  const [showAllProviders, setShowAllProviders] = useState(false);
  const [pendingCustomUrl, setPendingCustomUrl] = useState('');

  // Reset transient paste-box toggle whenever the session is cleared so
  // selecting a provider or preset next time lands directly in the session bar.
  useEffect(() => {
    if (!hasSession) {
      setShowPasteBox(false);
    }
  }, [hasSession]);

  const activeKey = apiKeys[activeKeyIndex] ?? '';
  const usingPresetSecret =
    (presetId !== null || hasStoredSecret) &&
    activeKey.trim().length === 0 &&
    presetKeyMasked !== null;

  const submitDraft = () => {
    const trimmed = pasteDraft.trim();
    if (!trimmed) return;
    onPasteRawText(trimmed);
    setPasteDraft('');
    setShowPasteBox(false);
  };

  const submitQuickManual = () => {
    const u = quickUrl.trim();
    const k = quickKey.trim();
    if (!u && !k) return;
    const raw = u && k ? `${u}\nAPI_KEY=${k}` : u || k;
    onPasteRawText(raw);
    setQuickUrl('');
    setQuickKey('');
  };

  const handleSmartFieldPaste = (
    e: ClipboardEvent<HTMLInputElement>,
    allowExclusiveKeyAutoRoute = false,
  ) => {
    const pasted = e.clipboardData.getData('text');
    if (!pasted.trim()) return;
    const hasNewline = /[\r\n]/.test(pasted.trim());
    const parsed = parseEndpointInput(pasted);
    const hasExplicitUrl = /https?:\/\//i.test(pasted);
    if (
      (hasExplicitUrl && parsed.baseUrl && parsed.apiKeys.length > 0) ||
      (hasNewline && parsed.baseUrl) ||
      (allowExclusiveKeyAutoRoute &&
        !quickUrl.trim() &&
        !baseUrl.trim() &&
        parsed.baseUrl &&
        parsed.apiKeys.length > 0)
    ) {
      e.preventDefault();
      onPasteRawText(pasted);
      setQuickUrl('');
      setQuickKey('');
    }
  };

  const showClipboardBanner =
    clipboardPeek?.detected === true &&
    clipboardPeek.host !== null &&
    !clipboardDismissed;

  const visibleWarnings = warnings
    .map((w) => localizeWarning(w, t))
    .filter((w) => !(w.isNoModels && modelsCount === 0));

  const displayedProviders = showAllProviders
    ? BUILTIN_PROVIDER_PRESETS
    : FEATURED_PROVIDERS;

  const draftPreview = useMemo(() => {
    const raw = pasteDraft.trim();
    if (!raw) return null;
    const parsed = parseEndpointInput(raw);
    const maskedTokens = detectMaskedKeyTokens(raw);
    const host = extractHost(parsed.baseUrl);
    if (
      !host &&
      parsed.apiKeys.length === 0 &&
      parsed.candidateModels.length === 0 &&
      maskedTokens.length === 0
    ) {
      return null;
    }
    return {
      host: host || parsed.baseUrl || null,
      vendorHint: parsed.vendorHint,
      keyCount: parsed.apiKeys.length,
      firstKeyMasked: parsed.apiKeys[0] ? maskApiKey(parsed.apiKeys[0]) : null,
      modelCount: parsed.candidateModels.length,
      rawUrlMode: parsed.rawUrlMode,
      maskedTokens,
    };
  }, [pasteDraft]);

  const isInlineSession = hasSession && !showPasteBox;

  return (
    <div
      className={cn(
        isInlineSession
          ? 'glass-surface shrink-0 border-b border-border/65 px-4 py-2.5'
          : 'space-y-3',
      )}
    >
      {showClipboardBanner && (
        <div
          role="region"
          aria-label={t('lab.clipboard.bannerAria')}
          className={cn(
            'animate-page-in flex items-center justify-between gap-2 rounded-lg border border-primary/35 bg-primary/[0.08] px-3 py-2 text-[12px] dark:bg-primary/[0.12]',
            isInlineSession && 'mb-2',
          )}
        >
          <button
            type="button"
            onClick={onConsumeClipboard}
            className="flex min-w-0 flex-1 items-center gap-2 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Zap className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
            <span className="truncate font-medium text-foreground">
              {t('lab.clipboard.banner', {
                host: clipboardPeek.host,
                count: clipboardPeek.keyCount,
              })}
            </span>
            {clipboardPeek.vendorHint && (
              <span className="hidden rounded border border-border bg-background px-1.5 py-px font-mono text-[10px] font-medium text-muted-foreground sm:inline">
                {clipboardPeek.vendorHint}
              </span>
            )}
            <span className="ml-auto shrink-0 rounded-md bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground">
              {t('lab.clipboard.quickTest')}
            </span>
          </button>
          <button
            type="button"
            onClick={onDismissClipboard}
            aria-label={t('common.close')}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {maskedKeySamples.length > 0 && (
        <div
          role="alert"
          className={cn(
            'animate-page-in flex items-start justify-between gap-2.5 rounded-xl border border-status-cooling/40 bg-status-cooling/[0.09] px-3.5 py-2.5 text-[12px] text-foreground',
            isInlineSession && 'mb-2',
          )}
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-status-cooling"
              aria-hidden
            />
            <div className="min-w-0 space-y-0.5">
              <div className="font-semibold text-status-cooling">
                {t('keyCopy.maskedKeyDetectedTitle')}
              </div>
              <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                {t('keyCopy.maskedKeyDetectedDesc', {
                  samples: maskedKeySamples.slice(0, 2).join(', '),
                })}
              </p>
            </div>
          </div>
          {onDismissMaskedWarning && (
            <button
              type="button"
              onClick={onDismissMaskedWarning}
              aria-label={t('common.close')}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {/* 1-Click Provider Picker when user pastes a generic `sk-...` key with no URL */}
      {awaitingProviderChoice && apiKeys.length > 0 && (
        <div
          className={cn(
            'animate-page-in rounded-lg border border-primary/35 bg-primary/[0.05] p-3.5',
            isInlineSession && 'mb-2',
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary">
                <KeyRound className="h-3.5 w-3.5" aria-hidden />
              </span>
              <span className="truncate text-[12.5px] font-medium text-foreground">
                {t('lab.paste.pickProviderTitle')}
              </span>
              <span className="shrink-0 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                {maskApiKey(apiKeys[0]!)}
                {apiKeys.length > 1 ? ` +${apiKeys.length - 1}` : ''}
              </span>
            </div>
            {onDismissProviderChoice && (
              <button
                type="button"
                onClick={onDismissProviderChoice}
                aria-label={t('common.close')}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {GENERIC_SK_PROVIDERS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  setShowPasteBox(false);
                  onSelectBuiltinProvider?.(preset);
                }}
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-[11.5px] font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ProviderBrandIcon icon={preset.icon} size={13} />
                <span>{providerDisplayName(preset, lang)}</span>
              </button>
            ))}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const u = pendingCustomUrl.trim();
                if (!u) return;
                onSubmitCustomUrlWithPendingKeys?.(u);
                setPendingCustomUrl('');
              }}
              className="flex min-w-[220px] flex-1 items-center gap-1.5"
            >
              <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-ring/20">
                <Link2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <input
                  type="text"
                  value={pendingCustomUrl}
                  onChange={(e) => setPendingCustomUrl(e.target.value)}
                  placeholder={t('lab.paste.pickProviderCustomUrl')}
                  className="h-full min-w-0 flex-1 bg-transparent font-mono text-[11.5px] text-foreground placeholder:font-sans placeholder:text-muted-foreground/70 focus:outline-none"
                />
              </div>
              <Button
                type="submit"
                size="sm"
                disabled={!pendingCustomUrl.trim() || detecting}
                className="h-7 shrink-0 px-3 text-[11.5px]"
              >
                {t('lab.endpoint.detectInitial')}
              </Button>
            </form>
          </div>
        </div>
      )}

      {!hasSession || showPasteBox ? (
        <div
          className={cn(
            hasSession
              ? 'glass-surface border-b border-black/[0.06] p-4 dark:border-white/[0.06]'
              : 'rc-group shadow-elevated',
          )}
        >
          {/* Command Header Strip */}
          <div
            className={cn(
              'flex flex-wrap items-center justify-between gap-3',
              !hasSession &&
                'border-b border-black/[0.055] px-5 py-3.5 dark:border-white/[0.05]',
            )}
          >
            <div className="flex items-center gap-2.5">
              <span className="rc-squircle !h-7 !w-7 !rounded-[7px] bg-gradient-to-b from-[#3B9EFF] to-[#126DFF]">
                <ClipboardPaste
                  className="h-3.5 w-3.5 text-white"
                  aria-hidden
                />
              </span>
              <div>
                <h2 className="text-[13.5px] font-semibold tracking-tight text-foreground">
                  {t('lab.paste.title')}
                </h2>
                <p className="text-[11.5px] text-muted-foreground">
                  {t('lab.paste.subtitle')}
                </p>
              </div>
            </div>
            {hasSession ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2.5 text-[11.5px]"
                onClick={() => setShowPasteBox(false)}
              >
                {t('common.cancel')}
              </Button>
            ) : (
              <div className="hidden flex-wrap items-center gap-1 sm:flex">
                <span className="code-chip text-[10.5px]">OpenAI Chat</span>
                <span className="code-chip text-[10.5px]">Responses</span>
                <span className="code-chip text-[10.5px]">Anthropic</span>
                <span className="code-chip text-[10.5px]">Gemini</span>
              </div>
            )}
          </div>

          <div className={cn(!hasSession ? 'p-5 pt-4' : 'pt-3')}>
            <div className="relative">
              <textarea
                value={pasteDraft}
                onChange={(e) => setPasteDraft(e.target.value)}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData('text');
                  if (pasted.trim()) {
                    e.preventDefault();
                    onPasteRawText(pasted);
                    setPasteDraft('');
                    setShowPasteBox(false);
                  }
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    submitDraft();
                  }
                }}
                rows={3}
                placeholder={t('lab.paste.placeholder')}
                aria-label={t('lab.paste.placeholder')}
                className="w-full resize-none rounded-[10px] border border-black/[0.08] bg-black/[0.025] px-3.5 py-2.5 font-mono text-[12px] leading-relaxed text-foreground placeholder:font-sans placeholder:text-muted-foreground/65 transition-all focus-visible:border-primary/55 focus-visible:bg-white focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary/15 dark:border-white/[0.08] dark:bg-black/25 dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.2)] dark:focus-visible:border-white/[0.2] dark:focus-visible:bg-black/35"
              />

              {/* Live Real-Time Parse Telemetry Strip while typing */}
              {draftPreview && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 rounded-md border border-border/80 bg-[hsl(var(--surface-subtle))] px-2.5 py-1 text-[11px]">
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-active"
                    aria-hidden
                  />
                  {draftPreview.vendorHint && (
                    <span className="rounded bg-primary/12 px-1.5 py-px font-medium text-primary">
                      {draftPreview.vendorHint}
                    </span>
                  )}
                  {draftPreview.host && (
                    <code className="truncate font-mono text-foreground/90">
                      {draftPreview.host}
                    </code>
                  )}
                  {draftPreview.keyCount > 0 && (
                    <span className="inline-flex items-center gap-1 rounded border border-border bg-background px-1.5 py-px font-mono text-[10.5px] text-muted-foreground">
                      <KeyRound className="h-2.5 w-2.5 text-status-active" />
                      {draftPreview.firstKeyMasked}
                      {draftPreview.keyCount > 1
                        ? ` (+${draftPreview.keyCount - 1})`
                        : ''}
                    </span>
                  )}
                  {draftPreview.rawUrlMode && (
                    <span className="rounded bg-primary/15 px-1.5 py-px font-mono text-[10px] font-semibold text-primary">
                      # RAW
                    </span>
                  )}
                  {draftPreview.maskedTokens.length > 0 && (
                    <span className="inline-flex items-center gap-1 rounded border border-status-cooling/35 bg-status-cooling/15 px-1.5 py-px font-mono text-[10.5px] font-medium text-status-cooling">
                      <AlertTriangle className="h-3 w-3 shrink-0" />
                      {draftPreview.maskedTokens[0]}
                    </span>
                  )}
                  <span className="ml-auto hidden items-center gap-1 text-[10.5px] text-muted-foreground sm:inline-flex">
                    <kbd className="kbd-chip">⌘↵</kbd>
                  </span>
                </div>
              )}
            </div>

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 text-[11.5px] text-muted-foreground select-none">
                <Switch
                  checked={autoTestTop3}
                  onCheckedChange={onAutoTestTop3Change}
                  aria-label={t('lab.paste.autoTestTop3')}
                />
                <span>{t('lab.paste.autoTestTop3')}</span>
              </label>

              <div className="flex items-center gap-2.5">
                <span className="hidden text-[11px] text-muted-foreground sm:inline">
                  {t('lab.paste.zeroCostNote')}
                </span>
                <Button
                  type="button"
                  size="sm"
                  className="h-8 gap-1.5 px-3.5 text-[12px]"
                  disabled={!pasteDraft.trim() || detecting}
                  onClick={submitDraft}
                >
                  {detecting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  <span>{t('lab.paste.parseAndDetect')}</span>
                </Button>
              </div>
            </div>

            {!hasSession && (
              <>
                <div className="mt-4 flex items-center gap-3">
                  <div className="h-px flex-1 bg-border" />
                  <span className="text-[11px] text-muted-foreground">
                    {t('lab.paste.orManual')}
                  </span>
                  <div className="h-px flex-1 bg-border" />
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitQuickManual();
                  }}
                  className="mt-3 flex flex-wrap items-center gap-2"
                >
                  <div className="flex h-8 min-w-[220px] flex-[2] items-center gap-2 rounded-md border border-border bg-background px-2.5 transition-colors focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-ring/20">
                    <Link2
                      className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                    <input
                      type="text"
                      value={quickUrl}
                      onChange={(e) => setQuickUrl(e.target.value)}
                      onPaste={(e) => handleSmartFieldPaste(e, true)}
                      placeholder="https://api.example.com/v1"
                      className="h-full min-w-0 flex-1 bg-transparent font-mono text-[12px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
                    />
                  </div>
                  <div className="flex h-8 min-w-[180px] flex-[1.4] items-center gap-2 rounded-md border border-border bg-background px-2.5 transition-colors focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-ring/20">
                    <KeyRound
                      className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                    <input
                      type="password"
                      value={quickKey}
                      onChange={(e) => setQuickKey(e.target.value)}
                      onPaste={(e) => handleSmartFieldPaste(e, true)}
                      placeholder={t('lab.endpoint.apiKeyOptional')}
                      className="h-full min-w-0 flex-1 bg-transparent font-mono text-[12px] text-foreground placeholder:font-sans placeholder:text-muted-foreground/60 focus:outline-none"
                    />
                  </div>
                  <Button
                    type="submit"
                    variant="outline"
                    size="sm"
                    disabled={
                      (!quickUrl.trim() && !quickKey.trim()) || detecting
                    }
                    className="h-8 shrink-0 gap-1.5 px-3 text-[12px]"
                  >
                    {detecting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    {t('lab.endpoint.detectInitial')}
                  </Button>
                </form>

                {/* Built-in Popular Official Providers quick-launch strip */}
                {onSelectBuiltinProvider && (
                  <div className="mt-4 space-y-2 border-t border-border pt-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                        {t('lab.paste.popularProviders')}
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowAllProviders((v) => !v)}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                      >
                        <span>
                          {showAllProviders
                            ? t('lab.paste.collapseProviders')
                            : t('lab.paste.showAllProviders', {
                                count: BUILTIN_PROVIDER_PRESETS.length,
                              })}
                        </span>
                        <ChevronDown
                          className={cn(
                            'h-3 w-3 transition-transform',
                            showAllProviders && 'rotate-180',
                          )}
                        />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {displayedProviders.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => {
                            setShowPasteBox(false);
                            onSelectBuiltinProvider(
                              preset,
                              quickKey.trim() || undefined,
                            );
                          }}
                          className="rc-pill-btn !h-[30px] !rounded-full !px-3 !py-0 !text-[11.5px] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <ProviderBrandIcon icon={preset.icon} size={13} />
                          <span>{providerDisplayName(preset, lang)}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {presets.length > 0 && onLoadPreset && (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border pt-3">
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                      <Bookmark className="h-3 w-3" aria-hidden />
                      {t('lab.paste.recentPresets')}:
                    </span>
                    {presets.slice(0, 6).map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setShowPasteBox(false);
                          onLoadPreset(preset);
                        }}
                        className="glass-pill inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[11px] font-medium text-foreground/90 transition-all hover:border-primary/45 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <VendorIcon
                          vendorHint={preset.vendorHint}
                          baseUrl={preset.baseUrl}
                          size={12}
                        />
                        <span className="max-w-[140px] truncate">
                          {preset.label}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      ) : (
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Interactive Vendor Switcher */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={t('lab.endpoint.switchProviderAria')}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-[12px] font-medium text-foreground transition-colors hover:border-foreground/20 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <VendorIcon vendorHint={vendorHint} baseUrl={baseUrl} />
                  <span className="max-w-[120px] truncate">
                    {presetLabel || vendorHint || t('lab.vendorCustom')}
                  </span>
                  <ChevronDown
                    className="h-3 w-3 shrink-0 opacity-60"
                    aria-hidden
                  />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                side="bottom"
                className="max-h-[360px] w-60 overflow-y-auto"
              >
                <div className="px-2 py-1 text-[10.5px] font-medium text-muted-foreground">
                  {t('lab.endpoint.builtinProvidersGroup')}
                </div>
                {BUILTIN_PROVIDER_PRESETS.map((preset) => (
                  <DropdownMenuItem
                    key={preset.id}
                    onSelect={() => onSelectBuiltinProvider?.(preset)}
                    className="gap-2 text-[12px]"
                  >
                    <ProviderBrandIcon icon={preset.icon} size={14} />
                    <span className="truncate">
                      {providerDisplayName(preset, lang)}
                    </span>
                  </DropdownMenuItem>
                ))}
                {presets.length > 0 && onLoadPreset && (
                  <>
                    <DropdownMenuSeparator />
                    <div className="px-2 py-1 text-[10.5px] font-medium text-muted-foreground">
                      {t('lab.endpoint.savedPresetsGroup')}
                    </div>
                    {presets.map((preset) => (
                      <DropdownMenuItem
                        key={preset.id}
                        onSelect={() => onLoadPreset(preset)}
                        className="gap-2 text-[12px]"
                      >
                        <VendorIcon
                          vendorHint={preset.vendorHint}
                          baseUrl={preset.baseUrl}
                          size={14}
                        />
                        <span className="truncate">{preset.label}</span>
                      </DropdownMenuItem>
                    ))}
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Unified Base URL + # Raw URL toggle */}
            <div className="flex h-8 min-w-[145px] flex-[2] items-center gap-1.5 rounded-md border border-border bg-background px-2.5 transition-colors focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-ring/20">
              <input
                type="text"
                value={baseUrl}
                onChange={(e) => onBaseUrlChange(e.target.value)}
                onPaste={(e) => handleSmartFieldPaste(e, false)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    onDetect();
                  }
                }}
                aria-label={t('lab.endpoint.baseUrlAria')}
                placeholder="https://api.example.com/v1"
                className="h-full min-w-0 flex-1 bg-transparent font-mono text-[12px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => onRawUrlModeChange(!rawUrlMode)}
                    aria-pressed={rawUrlMode}
                    aria-label={t('lab.endpoint.rawUrlToggle')}
                    className={cn(
                      'inline-flex h-5 shrink-0 items-center gap-0.5 rounded px-1.5 font-mono text-[10.5px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      rawUrlMode
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-foreground/[0.06] text-muted-foreground hover:bg-foreground/[0.11] hover:text-foreground',
                    )}
                  >
                    <Hash className="h-3 w-3" />
                    {rawUrlMode && <Check className="h-2.5 w-2.5" />}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {t('lab.endpoint.rawUrlHelp')}
                </TooltipContent>
              </Tooltip>
            </div>

            {/* Unified Key input / preset badge + multi-key switcher */}
            <div
              className={cn(
                'flex h-8 min-w-[130px] flex-[1.3] items-center gap-1.5 rounded-md border bg-background px-2.5 transition-colors focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-ring/20',
                needsKeyHint
                  ? 'border-status-cooling/60 bg-status-cooling/[0.05]'
                  : 'border-border',
              )}
            >
              {usingPresetSecret ? (
                <div className="flex h-full min-w-0 flex-1 items-center gap-1.5">
                  <Lock className="h-3 w-3 shrink-0 text-primary" aria-hidden />
                  <span className="truncate font-mono text-[11.5px] text-foreground/90">
                    {presetKeyMasked}
                  </span>
                  {onCopyFullKey && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          onClick={onCopyFullKey}
                          aria-label={t('keyCopy.copyFullKey')}
                          className="ml-auto flex h-5 w-5 shrink-0 items-center justify-center rounded text-primary/85 transition-colors hover:bg-primary/12 hover:text-primary"
                        >
                          <Copy className="h-3 w-3" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="bottom">
                        {t('keyCopy.copyFullKey')}
                      </TooltipContent>
                    </Tooltip>
                  )}
                  <button
                    type="button"
                    onClick={onClearPresetKey}
                    className={cn(
                      'shrink-0 rounded px-1.5 py-0.5 text-[10.5px] text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground',
                      !onCopyFullKey && 'ml-auto',
                    )}
                  >
                    {t('lab.endpoint.overrideKey')}
                  </button>
                </div>
              ) : (
                <>
                  <KeyRound
                    className={cn(
                      'h-3.5 w-3.5 shrink-0',
                      needsKeyHint
                        ? 'text-status-cooling'
                        : 'text-muted-foreground',
                    )}
                    aria-hidden
                  />
                  <input
                    ref={apiKeyInputRef}
                    type={revealKey ? 'text' : 'password'}
                    value={activeKey}
                    onChange={(e) => onActiveKeyEdit(e.target.value)}
                    onPaste={(e) => handleSmartFieldPaste(e, false)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        onDetect();
                      }
                    }}
                    aria-label={t('lab.endpoint.apiKeyAria')}
                    placeholder={
                      activeKey
                        ? maskApiKey(activeKey)
                        : needsKeyHint
                          ? t('lab.endpoint.apiKeyNeeded')
                          : t('lab.endpoint.apiKeyOptional')
                    }
                    className="h-full min-w-0 flex-1 bg-transparent font-mono text-[12px] text-foreground placeholder:font-sans placeholder:text-muted-foreground/65 focus:outline-none"
                  />
                  {activeKey && (
                    <>
                      <button
                        type="button"
                        onClick={() => setRevealKey((v) => !v)}
                        aria-label={
                          revealKey
                            ? t('lab.endpoint.hideKey')
                            : t('lab.endpoint.revealKey')
                        }
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {revealKey ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                      {onCopyFullKey && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <button
                              type="button"
                              onClick={onCopyFullKey}
                              aria-label={t('keyCopy.copyFullKey')}
                              className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              <Copy className="h-3 w-3" />
                            </button>
                          </TooltipTrigger>
                          <TooltipContent side="bottom">
                            {t('keyCopy.copyFullKey')}
                          </TooltipContent>
                        </Tooltip>
                      )}
                    </>
                  )}
                </>
              )}

              {onToggleKeyPool && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={onToggleKeyPool}
                      aria-pressed={keyPoolOpen}
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        keyPoolOpen || apiKeys.length > 1
                          ? 'bg-primary/15 text-primary hover:bg-primary/25'
                          : 'bg-foreground/[0.06] text-muted-foreground hover:bg-foreground/[0.11] hover:text-foreground',
                      )}
                    >
                      <Layers className="h-2.5 w-2.5" />
                      <span>
                        {apiKeys.length > 1
                          ? `${activeKeyIndex + 1}/${apiKeys.length}`
                          : '+Keys'}
                      </span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    {t('keyPool.title')}
                  </TooltipContent>
                </Tooltip>
              )}
            </div>

            {/* Balance badge */}
            {balance &&
              (() => {
                const formatted = formatBalanceText(
                  balance,
                  t('lab.endpoint.unlimitedBalance'),
                );
                return (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <div className="tabular inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-status-active/25 bg-status-active/[0.08] px-2.5 font-mono text-[11.5px] font-medium text-status-active">
                        <Coins className="h-3.5 w-3.5 shrink-0" aria-hidden />
                        <span>{formatted.compact}</span>
                      </div>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className="space-y-0.5">
                      <div>
                        {t('lab.endpoint.balanceSource', {
                          source: balance.source,
                        })}
                      </div>
                      {formatted.compact !== formatted.full && (
                        <div className="font-mono text-[10.5px] opacity-80">
                          {formatted.full}
                        </div>
                      )}
                    </TooltipContent>
                  </Tooltip>
                );
              })()}

            {/* Provider Tier badge (or 1-click Check Tier trigger for OpenAI / Anthropic) */}
            {providerTier ? (
              <ProviderTierBadge info={providerTier} size="md" />
            ) : (
              canCheckProviderTier &&
              onCheckProviderTier && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={checkingProviderTier || detecting}
                      onClick={onCheckProviderTier}
                      className="h-8 shrink-0 gap-1.5 px-2.5 text-[11.5px]"
                    >
                      {checkingProviderTier ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                      ) : (
                        <Gauge className="h-3.5 w-3.5 text-primary" />
                      )}
                      <span>
                        {checkingProviderTier
                          ? t('lab.providerTier.checking')
                          : t('lab.providerTier.checkBtn')}
                      </span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className="max-w-xs">
                    {t(
                      tierProvider === 'anthropic'
                        ? 'lab.providerTier.checkHelpAnthropic'
                        : 'lab.providerTier.checkHelpOpenAi',
                      {
                        model: tierProbeModel,
                      },
                    )}
                  </TooltipContent>
                </Tooltip>
              )
            )}

            {/* Active custom proxy status pill (1-click jump to Settings -> Proxy) */}
            {activeProxyLabel && onOpenProxySettings && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={onOpenProxySettings}
                    className="inline-flex h-8 max-w-[170px] shrink-0 items-center gap-1.5 rounded-md border border-primary/30 bg-primary/[0.08] px-2 font-mono text-[11px] text-primary transition-colors hover:border-primary/50 hover:bg-primary/[0.14]"
                  >
                    <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden />
                    <span className="truncate">{activeProxyLabel}</span>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {t('settings.proxy.activeBadgeTitle')}
                </TooltipContent>
              </Tooltip>
            )}

            {/* Actions: Detect + compact Paste New icon button */}
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                size="sm"
                className="h-8 gap-1.5 px-3 text-[12px]"
                disabled={!baseUrl.trim() || detecting}
                onClick={onDetect}
              >
                {detecting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                {t('lab.endpoint.detect')}
              </Button>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label={t('lab.endpoint.pasteNew')}
                    className="h-8 w-8 text-muted-foreground hover:text-foreground"
                    onClick={() => setShowPasteBox(true)}
                  >
                    <ClipboardPaste className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {t('lab.endpoint.pasteNew')} · {t('lab.paste.shortcutHint')}
                </TooltipContent>
              </Tooltip>
            </div>
          </div>

          {visibleWarnings.length > 0 && (
            <div className="mt-2 flex items-start gap-2 rounded-md border border-status-cooling/30 bg-status-cooling/[0.07] px-2.5 py-1.5 text-[11.5px] text-status-cooling">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="min-w-0 space-y-0.5">
                {visibleWarnings.map((w, idx) => (
                  <div key={idx}>{w.text}</div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

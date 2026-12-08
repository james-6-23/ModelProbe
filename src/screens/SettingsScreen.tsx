import { useEffect, useState, type ReactNode } from 'react';
import {
  Database,
  FlaskConical,
  Keyboard,
  Monitor,
  Moon,
  RotateCcw,
  Search,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import {
  useClearProbeHistory,
  useProbeHistory,
  useSettings,
  useUpdateSettings,
} from '@/hooks/useIpc';
import { useTheme } from '@/hooks/useTheme';
import { LANGUAGES, setLanguage, useTranslation } from '@/lib/i18n';
import {
  resetUiPreferences,
  updateUiPreferences,
  useUiPreferences,
  type DefaultLabProfilePref,
  type DefaultScreenPref,
} from '@/lib/preferences';
import type { Language } from '@/lib/ipc';
import type { ReportFormat } from '@/lib/tester/report';
import { cn } from '@/lib/utils';

type SettingsSection = 'lab' | 'desktop' | 'data';

const LAB_CONCURRENCY_OPTIONS = [1, 2, 3, 5, 8] as const;

function currentLanguage(lng: string): Language {
  return lng === 'zh-CN' || lng.startsWith('zh') ? 'zh-CN' : 'en';
}

function SettingsCard({
  title,
  description,
  icon,
  badge,
  action,
  children,
  className,
}: {
  title: string;
  description?: string;
  icon?: ReactNode;
  badge?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col rounded-2xl border border-border/55 bg-foreground/[0.02] dark:bg-white/[0.025]',
        className,
      )}
    >
      <div className="flex items-start justify-between gap-3 border-b border-border/45 px-4 py-3">
        <div className="flex min-w-0 items-start gap-2.5">
          {icon && (
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-border/55 bg-background/70 text-primary dark:bg-white/[0.05]">
              {icon}
            </span>
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[13px] font-semibold tracking-tight text-foreground">
                {title}
              </h3>
              {badge}
            </div>
            {description && (
              <p className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">
                {description}
              </p>
            )}
          </div>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div className="flex-1 p-4">{children}</div>
    </div>
  );
}

function InstantBadge({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center rounded-full border border-status-active/25 bg-status-active/10 px-2 py-[1px] text-[10px] font-medium text-status-active">
      {label}
    </span>
  );
}

/**
 * Every setting here applies the moment it changes: Lab defaults and
 * appearance live in local UI preferences, and the language is the only value
 * persisted by the backend (its error messages follow it too).
 */
export function SettingsScreen() {
  const { t, i18n } = useTranslation();
  const [theme, toggleTheme] = useTheme();
  const uiPrefs = useUiPreferences();
  const settings = useSettings();
  const updateSettings = useUpdateSettings();
  const historySummary = useProbeHistory({ limit: 1 });
  const clearProbeHistory = useClearProbeHistory();

  const [section, setSection] = useState<SettingsSection>('lab');
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  const language: Language =
    settings.data?.language ?? currentLanguage(i18n.language);

  const changeLanguage = (next: Language) => {
    setLanguage(next);
    updateSettings.mutate(
      { language: next },
      { onError: (err) => toast.error(err.message) },
    );
  };

  const sections: Array<{
    id: SettingsSection;
    label: string;
    subtitle: string;
    icon: typeof FlaskConical;
    keywords: string;
  }> = [
    {
      id: 'lab',
      label: t('settings.section.lab.title'),
      subtitle: t('settings.section.lab.desc'),
      icon: FlaskConical,
      keywords:
        'lab endpoint verify profile concurrency report format markdown clipboard auto test 验真 接口 探测 并发 报告 格式 剪贴板',
    },
    {
      id: 'desktop',
      label: t('settings.section.desktop.title'),
      subtitle: t('settings.section.desktop.desc'),
      icon: Monitor,
      keywords:
        'theme dark light language startup screen 主题 深色 浅色 语言 启动',
    },
    {
      id: 'data',
      label: t('settings.section.data.title'),
      subtitle: t('settings.section.data.desc'),
      icon: Database,
      keywords:
        'data clear history reset defaults shortcuts keyboard hotkey 数据 清理 历史 重置 快捷键',
    },
  ];

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const visibleSections = normalizedQuery
    ? sections.filter(
        (s) =>
          s.label.toLowerCase().includes(normalizedQuery) ||
          s.subtitle.toLowerCase().includes(normalizedQuery) ||
          s.keywords.toLowerCase().includes(normalizedQuery),
      )
    : sections;

  useEffect(() => {
    if (
      normalizedQuery &&
      visibleSections.length > 0 &&
      !visibleSections.some((s) => s.id === section)
    ) {
      setSection(visibleSections[0]!.id);
    }
  }, [normalizedQuery, visibleSections, section]);

  const activeSectionMeta =
    sections.find((s) => s.id === section) ?? sections[0]!;
  const ActiveSectionIcon = activeSectionMeta.icon;

  const shortcuts: ReadonlyArray<{ keys: string[]; label: string }> = [
    { keys: ['⌘', 'K'], label: t('settings.shortcuts.commandPalette') },
    { keys: ['⌘', 'T'], label: t('settings.shortcuts.endpointLab') },
    { keys: ['⌘', '⇧', 'V'], label: t('settings.shortcuts.labClipboard') },
    { keys: ['/'], label: t('settings.shortcuts.focusSearch') },
    { keys: ['⌘', '1–3'], label: t('settings.shortcuts.switchScreens') },
    { keys: ['↑', '↓'], label: t('settings.shortcuts.navigateHistory') },
    { keys: ['Esc'], label: t('settings.shortcuts.dismiss') },
  ];

  return (
    <div className="flex h-full flex-col overflow-hidden px-4 pb-3 pt-1">
      <div className="surface-card flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl md:flex-row">
        {/* Left Settings Navigation Rail */}
        <aside className="flex shrink-0 flex-col border-b border-border/50 bg-foreground/[0.015] md:w-[232px] md:border-b-0 md:border-r">
          <div className="p-3 pb-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/75"
                aria-hidden
              />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('settings.searchPlaceholder')}
                className="h-8 rounded-full pl-8 pr-7 text-[12px]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label={t('common.clear')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          <nav
            role="tablist"
            aria-label={t('app.nav.settings')}
            className="flex gap-1 overflow-x-auto px-2 pb-2 md:flex-1 md:flex-col md:overflow-y-auto md:overflow-x-hidden"
          >
            {visibleSections.map((s) => {
              const Icon = s.icon;
              const active = section === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-active={active}
                  onClick={() => setSection(s.id)}
                  className={cn(
                    'group flex shrink-0 items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-all duration-150 md:w-full',
                    active
                      ? 'bg-primary/12 text-foreground shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.25)]'
                      : 'text-muted-foreground hover:bg-foreground/[0.045] hover:text-foreground',
                  )}
                >
                  <span
                    className={cn(
                      'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors',
                      active
                        ? 'border-primary/30 bg-primary/15 text-primary'
                        : 'border-border/50 bg-background/60 text-muted-foreground group-hover:text-foreground dark:bg-white/[0.04]',
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-medium leading-tight">
                      {s.label}
                    </span>
                    <div className="mt-0.5 hidden truncate text-[10.5px] leading-tight text-muted-foreground/80 md:block">
                      {s.subtitle}
                    </div>
                  </div>
                </button>
              );
            })}
            {visibleSections.length === 0 && (
              <div className="px-3 py-4 text-center text-[11.5px] text-muted-foreground">
                {t('settings.noMatchingSection')}
              </div>
            )}
          </nav>
        </aside>

        {/* Right Structured Multi-Card Workspace */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 lg:px-6">
            <div className="mx-auto flex w-full max-w-[58rem] flex-col gap-4">
              {/* Section Header Banner */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-0.5">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-primary/25 bg-primary/10 text-primary">
                    <ActiveSectionIcon className="h-4 w-4" aria-hidden />
                  </span>
                  <div>
                    <h2 className="text-[15px] font-semibold tracking-tight text-foreground">
                      {activeSectionMeta.label}
                    </h2>
                    <p className="text-[11.5px] text-muted-foreground">
                      {activeSectionMeta.subtitle}
                    </p>
                  </div>
                </div>
              </div>

              {/* ── SECTION: ENDPOINT LAB ── */}
              <section
                className={section === 'lab' ? 'flex flex-col gap-4' : 'hidden'}
              >
                <SettingsCard
                  title={t('settings.card.labDefaults.title')}
                  description={t('settings.card.labDefaults.desc')}
                  icon={<FlaskConical className="h-3.5 w-3.5" />}
                  badge={<InstantBadge label={t('settings.instantApply')} />}
                >
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    <div className="space-y-1.5">
                      <Label className="text-[12px]">
                        {t('settings.labDefaults.profile')}
                      </Label>
                      <Select
                        value={uiPrefs.defaultLabProfile}
                        onValueChange={(v) =>
                          updateUiPreferences({
                            defaultLabProfile: v as DefaultLabProfilePref,
                          })
                        }
                      >
                        <SelectTrigger className="h-9 text-[12px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="identity">
                            {t('lab.profile.identity')}
                          </SelectItem>
                          <SelectItem value="ping">
                            {t('lab.profile.ping')}
                          </SelectItem>
                          <SelectItem value="deep">
                            {t('lab.profile.deep')}
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-1.5">
                      <Label className="text-[12px]">
                        {t('settings.labDefaults.concurrency')}
                      </Label>
                      <div className="flex h-9 items-center gap-1 rounded-xl border border-border/55 bg-background/60 p-1 dark:bg-white/[0.03]">
                        {LAB_CONCURRENCY_OPTIONS.map((c) => {
                          const active = uiPrefs.defaultLabConcurrency === c;
                          return (
                            <button
                              key={c}
                              type="button"
                              onClick={() =>
                                updateUiPreferences({
                                  defaultLabConcurrency: c,
                                })
                              }
                              className={cn(
                                'tabular flex-1 rounded-lg py-1 font-mono text-[11.5px] font-medium transition-colors',
                                active
                                  ? 'bg-primary text-primary-foreground shadow-sm'
                                  : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground',
                              )}
                            >
                              {c}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label className="text-[12px]">
                        {t('settings.labDefaults.reportFormat')}
                      </Label>
                      <Select
                        value={uiPrefs.defaultReportFormat}
                        onValueChange={(v) =>
                          updateUiPreferences({
                            defaultReportFormat: v as ReportFormat,
                          })
                        }
                      >
                        <SelectTrigger className="h-9 text-[12px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="telegram">
                            {t('lab.actionBar.formatTelegram')}
                          </SelectItem>
                          <SelectItem value="markdown">
                            {t('lab.actionBar.formatMarkdown')}
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="mt-4 grid gap-3 border-t border-border/45 pt-4 sm:grid-cols-2">
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-border/45 bg-background/50 px-3.5 py-2.5 dark:bg-white/[0.02]">
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium">
                          {t('settings.labDefaults.autoTestTop3')}
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          {t('settings.labDefaults.autoTestTop3Help')}
                        </p>
                      </div>
                      <Switch
                        checked={uiPrefs.defaultLabAutoTestTop3}
                        onCheckedChange={(checked) =>
                          updateUiPreferences({
                            defaultLabAutoTestTop3: checked,
                          })
                        }
                      />
                    </div>

                    <div className="flex items-center justify-between gap-3 rounded-xl border border-border/45 bg-background/50 px-3.5 py-2.5 dark:bg-white/[0.02]">
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium">
                          {t('settings.labDefaults.clipboardPeek')}
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          {t('settings.labDefaults.clipboardPeekHelp')}
                        </p>
                      </div>
                      <Switch
                        checked={uiPrefs.labClipboardPeek}
                        onCheckedChange={(checked) =>
                          updateUiPreferences({ labClipboardPeek: checked })
                        }
                      />
                    </div>
                  </div>
                </SettingsCard>
              </section>

              {/* ── SECTION: APPEARANCE ── */}
              <section
                className={
                  section === 'desktop' ? 'flex flex-col gap-4' : 'hidden'
                }
              >
                <SettingsCard
                  title={t('settings.card.appearance.title')}
                  description={t('settings.card.appearance.desc')}
                  icon={<Monitor className="h-3.5 w-3.5" />}
                  badge={<InstantBadge label={t('settings.instantApply')} />}
                >
                  <div className="space-y-4">
                    {/* Visual Theme Selector */}
                    <div className="space-y-1.5">
                      <Label className="text-[12px]">
                        {t('settings.appearance.theme')}
                      </Label>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (theme !== 'dark') toggleTheme();
                          }}
                          className={cn(
                            'flex items-center gap-2 rounded-xl border px-3 py-2 text-[12px] font-medium transition-all',
                            theme === 'dark'
                              ? 'border-primary/45 bg-primary/10 text-foreground'
                              : 'border-border/50 bg-background/50 text-muted-foreground hover:text-foreground',
                          )}
                        >
                          <Moon className="h-3.5 w-3.5 text-primary" />
                          <span>{t('settings.appearance.dark')}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (theme !== 'light') toggleTheme();
                          }}
                          className={cn(
                            'flex items-center gap-2 rounded-xl border px-3 py-2 text-[12px] font-medium transition-all',
                            theme === 'light'
                              ? 'border-primary/45 bg-primary/10 text-foreground'
                              : 'border-border/50 bg-background/50 text-muted-foreground hover:text-foreground',
                          )}
                        >
                          <Sun className="h-3.5 w-3.5 text-amber-500" />
                          <span>{t('settings.appearance.light')}</span>
                        </button>
                      </div>
                    </div>

                    {/* Language + Startup Screen */}
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label className="text-[12px]">
                          {t('settings.language.label')}
                        </Label>
                        <Select
                          value={language}
                          onValueChange={(v) => changeLanguage(v as Language)}
                        >
                          <SelectTrigger className="h-9 text-[12px]">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {LANGUAGES.map((l) => (
                              <SelectItem key={l.value} value={l.value}>
                                {l.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="space-y-1.5">
                        <Label className="text-[12px]">
                          {t('settings.appearance.defaultScreen')}
                        </Label>
                        <Select
                          value={uiPrefs.defaultScreen}
                          onValueChange={(v) =>
                            updateUiPreferences({
                              defaultScreen: v as DefaultScreenPref,
                            })
                          }
                        >
                          <SelectTrigger className="h-9 text-[12px]">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="lab">
                              {t('app.nav.lab')}
                            </SelectItem>
                            <SelectItem value="history">
                              {t('app.nav.history')}
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  </div>
                </SettingsCard>
              </section>

              {/* ── SECTION: DATA & SHORTCUTS ── */}
              <section
                className={
                  section === 'data' ? 'flex flex-col gap-4' : 'hidden'
                }
              >
                <div className="grid gap-4 lg:grid-cols-2">
                  <SettingsCard
                    title={t('settings.card.maintenance.title')}
                    description={t('settings.card.maintenance.desc')}
                    icon={<Database className="h-3.5 w-3.5" />}
                  >
                    <div className="divide-y divide-border/45">
                      <div className="flex items-center justify-between gap-3 pb-3.5">
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-medium">
                            {t('settings.data.clearHistory')}
                          </div>
                          <p className="mt-0.5 text-[11px] text-muted-foreground">
                            {t('settings.data.clearHistoryHelp', {
                              count: historySummary.data?.total ?? 0,
                            })}
                          </p>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={
                            clearProbeHistory.isPending ||
                            (historySummary.data?.total ?? 0) === 0
                          }
                          onClick={() => setConfirmClearHistory(true)}
                          className="h-8 shrink-0 gap-1.5 border-status-dead/30 text-status-dead hover:bg-status-dead/10 hover:text-status-dead"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden />
                          <span>{t('settings.data.clearBtn')}</span>
                        </Button>
                      </div>

                      <div className="flex items-center justify-between gap-3 pt-3.5">
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-medium">
                            {t('settings.data.resetUiPrefs')}
                          </div>
                          <p className="mt-0.5 text-[11px] text-muted-foreground">
                            {t('settings.data.resetUiPrefsHelp')}
                          </p>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            resetUiPreferences();
                            toast.success(t('settings.data.uiPrefsReset'));
                          }}
                          className="h-8 shrink-0 gap-1.5"
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                          <span>{t('settings.bar.reset')}</span>
                        </Button>
                      </div>
                    </div>
                  </SettingsCard>

                  <SettingsCard
                    title={t('settings.card.shortcuts.title')}
                    description={t('settings.card.shortcuts.desc')}
                    icon={<Keyboard className="h-3.5 w-3.5" />}
                  >
                    <div className="divide-y divide-border/40">
                      {shortcuts.map((item) => (
                        <div
                          key={item.label}
                          className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
                        >
                          <span className="text-[12px] text-foreground/90">
                            {item.label}
                          </span>
                          <span className="flex shrink-0 items-center gap-1">
                            {item.keys.map((k) => (
                              <kbd
                                key={k}
                                className="inline-flex min-w-[22px] items-center justify-center rounded-md border border-border/65 bg-background/80 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-muted-foreground shadow-soft dark:bg-white/[0.06]"
                              >
                                {k}
                              </kbd>
                            ))}
                          </span>
                        </div>
                      ))}
                    </div>
                  </SettingsCard>
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmClearHistory}
        onOpenChange={setConfirmClearHistory}
        title={t('settings.data.clearHistory')}
        description={t('settings.data.clearHistoryConfirm')}
        confirmLabel={t('settings.data.clearBtn')}
        cancelLabel={t('workbench.confirm.cancel')}
        destructive
        pending={clearProbeHistory.isPending}
        onConfirm={() => {
          clearProbeHistory.mutate(
            { includePinned: false },
            {
              onSuccess: (deleted) => {
                setConfirmClearHistory(false);
                toast.success(
                  t('settings.data.clearHistoryDone', { count: deleted }),
                );
              },
              onError: (err) => toast.error(err.message),
            },
          );
        }}
      />
    </div>
  );
}

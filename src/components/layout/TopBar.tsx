import {
  FlaskConical,
  History,
  Languages,
  Loader2,
  Moon,
  PanelLeft,
  Search,
  Settings2,
  Sun,
  X,
} from 'lucide-react';
import { BrandLogo } from '@/components/BrandLogo';
import { Button } from '@/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { useUpdateSettings } from '@/hooks/useIpc';
import { isTauri } from '@/lib/ipc';
import type { Language } from '@/lib/ipc/types';
import { setLanguage, useTranslation } from '@/lib/i18n';
import type { NavLayoutPref } from '@/lib/preferences';
import { cn } from '@/lib/utils';
import {
  useWorkbench,
  useWorkbenchActions,
  useWorkbenchSelector,
  type ScreenId,
} from '@/stores/workbenchStore';

export const PRIMARY_NAV_ITEMS: ReadonlyArray<{
  id: ScreenId;
  icon: typeof FlaskConical;
  shortcut: string;
  squircleClass: string;
}> = [
  {
    id: 'lab',
    icon: FlaskConical,
    shortcut: '⌘1',
    squircleClass: 'bg-gradient-to-b from-[#3B9EFF] to-[#126DFF]',
  },
  {
    id: 'history',
    icon: History,
    shortcut: '⌘2',
    squircleClass: 'bg-gradient-to-b from-[#34D399] to-[#0D9488]',
  },
  {
    id: 'settings',
    icon: Settings2,
    shortcut: '⌘3',
    squircleClass: 'bg-gradient-to-b from-[#748094] to-[#454E5E]',
  },
];

function currentLanguage(lng: string): Language {
  return lng === 'zh-CN' || lng.startsWith('zh') ? 'zh-CN' : 'en';
}

/** Isolated progress subscriber so probe ticks only re-render this micro badge. */
export function LabProgressBadge() {
  const completed = useWorkbenchSelector(
    (st) => st.labStatus.progress?.completed ?? null,
  );
  const total = useWorkbenchSelector(
    (st) => st.labStatus.progress?.total ?? null,
  );
  if (completed === null || total === null) return null;
  return (
    <span className="tabular rounded-full bg-primary/15 px-1.5 py-px font-mono text-[10px] font-medium text-primary">
      {completed}/{total}
    </span>
  );
}

export function TopBar({
  theme,
  onToggleTheme,
  navLayout = 'topCapsules',
}: {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  navLayout?: NavLayoutPref;
}) {
  const { t, i18n } = useTranslation();
  const wb = useWorkbench('screen', 'labHistoryOpen');
  const actions = useWorkbenchActions();
  const updateSettings = useUpdateSettings();
  const labHasSession = useWorkbenchSelector((s) => s.labStatus.hasSession);
  const labIsProbing = useWorkbenchSelector((s) => s.labStatus.isProbing);
  const labHost = useWorkbenchSelector((s) => s.labStatus.host ?? null);

  const isLab = wb.screen === 'lab';
  const isHistory = wb.screen === 'history';
  const lang = currentLanguage(i18n.language);
  const inTopCapsuleMode = navLayout === 'topCapsules';

  const switchLanguage = () => {
    const next: Language = lang === 'zh-CN' ? 'en' : 'zh-CN';
    setLanguage(next);
    updateSettings.mutate({ language: next });
  };

  return (
    <header
      data-tauri-drag-region
      className={cn(
        'app-topbar titlebar-drag flex h-[52px] shrink-0 select-none items-center justify-between gap-3 px-4',
        inTopCapsuleMode && 'topbar-traffic-inset',
      )}
    >
      {/* Left: Brand + macOS 27 Floating Liquid Glass Navigation Capsule */}
      <div className="titlebar-no-drag flex min-w-0 items-center gap-3">
        {inTopCapsuleMode ? (
          <>
            <div className="flex shrink-0 items-center gap-2">
              <BrandLogo className="h-[24px] w-[24px] shrink-0 drop-shadow-sm" />
              <span className="hidden text-[13.5px] font-semibold tracking-tight text-foreground sm:inline">
                ModelProbe
              </span>
              {!isTauri() && (
                <span
                  title={t('app.mockTitle')}
                  className="hidden rounded-full border border-primary/25 bg-primary/12 px-2 py-px font-mono text-[9.5px] font-semibold uppercase tracking-wide text-primary md:inline-flex"
                >
                  Mock
                </span>
              )}
            </div>

            <h1 className="sr-only">{t(`app.nav.${wb.screen}`)}</h1>

            <nav
              aria-label={t('app.navAria')}
              className="glass-capsule inline-flex items-center gap-0.5 rounded-full p-[3px]"
            >
              {PRIMARY_NAV_ITEMS.map(({ id, icon: Icon, shortcut }) => {
                const active = wb.screen === id;
                const label = t(`app.nav.${id}`);
                const showProbeSpin = id === 'lab' && labIsProbing;
                const showLabAliveDot =
                  id === 'lab' && !active && labHasSession && !labIsProbing;

                return (
                  <Tooltip key={id}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-current={active ? 'page' : undefined}
                        data-active={active}
                        onClick={() => actions.navigate(id)}
                        className="topbar-nav-item"
                      >
                        {showProbeSpin ? (
                          <Loader2
                            className="h-3.5 w-3.5 shrink-0 animate-spin text-primary"
                            aria-hidden
                          />
                        ) : (
                          <Icon
                            className={cn(
                              'h-3.5 w-3.5 shrink-0 transition-colors',
                              active ? 'text-primary' : 'text-muted-foreground',
                            )}
                            strokeWidth={active ? 2.1 : 1.75}
                            aria-hidden
                          />
                        )}
                        <span className="hidden truncate sm:inline">
                          {label}
                        </span>
                        {id === 'lab' && labIsProbing && <LabProgressBadge />}
                        {showLabAliveDot && (
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary shadow-[0_0_6px_hsl(var(--primary)/0.7)]"
                            aria-hidden
                          />
                        )}
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">
                      {`${label}  ${shortcut}`}
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </nav>
          </>
        ) : (
          <h1 className="truncate text-[15px] font-semibold tracking-tight text-foreground">
            {t(`app.nav.${wb.screen}`)}
          </h1>
        )}

        {/* Background active-session breadcrumb glass pill when browsing History or Settings */}
        {!isLab && labHasSession && labHost && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => actions.navigate('lab')}
                className="glass-pill hidden h-7 max-w-[190px] items-center gap-1.5 rounded-full px-2.5 font-mono text-[11px] text-primary transition-all hover:border-primary/45 hover:brightness-[1.03] lg:inline-flex"
              >
                <span
                  className={cn(
                    'h-1.5 w-1.5 shrink-0 rounded-full bg-status-active shadow-[0_0_6px_hsl(var(--status-active)/0.7)]',
                    labIsProbing && 'animate-pulse bg-primary',
                  )}
                  aria-hidden
                />
                <span className="truncate">{labHost}</span>
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('app.nav.lab')}</TooltipContent>
          </Tooltip>
        )}
      </div>

      {/* Right: Floating Glass Contextual Capsules + ⌘K + Quick System Controls */}
      <div className="titlebar-no-drag flex shrink-0 items-center gap-2">
        {isLab && (
          <div className="flex items-center gap-1.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant={wb.labHistoryOpen ? 'secondary' : 'outline'}
                  size="sm"
                  aria-pressed={wb.labHistoryOpen}
                  onClick={() => wb.setLabHistoryOpen((open) => !open)}
                  className={cn(
                    'h-8 gap-1.5 rounded-full px-3 text-[12px]',
                    wb.labHistoryOpen &&
                      'border border-primary/35 bg-primary/12 text-primary',
                  )}
                >
                  <PanelLeft className="h-3.5 w-3.5" aria-hidden />
                  <span className="workbench-label-wide">
                    {t('lab.topbar.history')}
                  </span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {`${t('lab.topbar.history')}  ⌘B`}
              </TooltipContent>
            </Tooltip>

            {labHasSession && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1 rounded-full px-3 text-[12px] text-muted-foreground hover:border-status-dead/40 hover:bg-status-dead/10 hover:text-status-dead"
                onClick={() => wb.triggerLabReset()}
              >
                <X className="h-3.5 w-3.5" aria-hidden />
                <span className="workbench-label-wide">
                  {t('lab.topbar.closeSession')}
                </span>
              </Button>
            )}
          </div>
        )}

        {isHistory && (
          <Button
            type="button"
            size="sm"
            className="h-8 gap-1.5 rounded-full px-3.5 text-[12px]"
            onClick={() => actions.navigate('lab')}
          >
            <FlaskConical className="h-3.5 w-3.5" aria-hidden />
            <span className="workbench-label-wide">{t('history.newTest')}</span>
          </Button>
        )}

        <button
          type="button"
          onClick={() => wb.setCommandPaletteOpen(true)}
          aria-label={t('workbench.command.trigger')}
          className="inline-flex h-8 items-center gap-2 rounded-full border border-black/[0.08] bg-black/[0.04] px-2.5 text-[12px] text-muted-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] transition-all hover:bg-black/[0.065] hover:text-foreground active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/[0.09] dark:bg-white/[0.065] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] dark:hover:bg-white/[0.105] sm:px-3"
        >
          <Search className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden />
          <span className="workbench-label-wide">
            {t('workbench.command.trigger')}
          </span>
          <kbd className="rc-kbd !h-[20px] !rounded-[5px] !px-1.5 !text-[10.5px] hidden sm:inline-flex">
            ⌘K
          </kbd>
        </button>

        {inTopCapsuleMode && (
          <div className="glass-capsule inline-flex h-8 items-center gap-0.5 rounded-full px-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={t('app.langAria')}
                  onClick={switchLanguage}
                  className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                >
                  <Languages className="h-3.5 w-3.5" aria-hidden />
                  <span className="hidden font-mono text-[10.5px] sm:inline">
                    {lang === 'zh-CN' ? '中' : 'EN'}
                  </span>
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {lang === 'zh-CN' ? t('app.langZh') : t('app.langEn')}
              </TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={onToggleTheme}
                  aria-label={
                    theme === 'dark' ? t('app.toLight') : t('app.toDark')
                  }
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                >
                  {theme === 'dark' ? (
                    <Sun className="h-3.5 w-3.5" aria-hidden />
                  ) : (
                    <Moon className="h-3.5 w-3.5" aria-hidden />
                  )}
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {theme === 'dark' ? t('app.toLight') : t('app.toDark')}
              </TooltipContent>
            </Tooltip>
          </div>
        )}
      </div>
    </header>
  );
}

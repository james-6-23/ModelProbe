import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Toaster } from 'sonner';
import { TOAST_ICONS } from '@/components/toastIcons';
import {
  FlaskConical,
  History,
  Languages,
  Loader2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Settings2,
  Sun,
} from 'lucide-react';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { BrandLogo } from '@/components/BrandLogo';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ScreenErrorBoundary } from '@/components/ScreenErrorBoundary';
import { TopBar } from '@/components/layout/TopBar';
import { CommandPalette } from '@/features/command-palette/CommandPalette';
import { cn } from '@/lib/utils';
import { setLanguage, useTranslation } from '@/lib/i18n';
import { useTheme } from '@/hooks/useTheme';
import { useLanguageSync } from '@/hooks/useLanguageSync';
import { useIpcEventBridge } from '@/hooks/useIpcEvents';
import { useTauriEvent } from '@/hooks/useTauriEvent';
import { useUpdateSettings } from '@/hooks/useIpc';
import { isTauri } from '@/lib/ipc';
import type { Language } from '@/lib/ipc/types';
import {
  WorkbenchProvider,
  useWorkbench,
  useWorkbenchActions,
  useWorkbenchSelector,
  type ScreenId,
} from '@/stores/workbenchStore';

const EndpointLabScreen = lazy(() =>
  import('@/screens/EndpointLabScreen').then((m) => ({
    default: m.EndpointLabScreen,
  })),
);
const ProbeHistoryScreen = lazy(() =>
  import('@/screens/ProbeHistoryScreen').then((m) => ({
    default: m.ProbeHistoryScreen,
  })),
);
const SettingsScreen = lazy(() =>
  import('@/screens/SettingsScreen').then((m) => ({
    default: m.SettingsScreen,
  })),
);

const NAV_SECTIONS: ReadonlyArray<{
  id: 'workspace' | 'system';
  items: ReadonlyArray<{ id: ScreenId; icon: typeof FlaskConical }>;
}> = [
  {
    id: 'workspace',
    items: [
      { id: 'lab', icon: FlaskConical },
      { id: 'history', icon: History },
    ],
  },
  {
    id: 'system',
    items: [{ id: 'settings', icon: Settings2 }],
  },
];

const SCREEN_ORDER: readonly ScreenId[] = NAV_SECTIONS.flatMap((s) =>
  s.items.map((item) => item.id),
);

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'modelprobe:sidebar-collapsed';
const NARROW_WINDOW_QUERY = '(max-width: 1023px)';

function loadSidebarCollapsed() {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function currentLanguage(lng: string): Language {
  return lng === 'zh-CN' || lng.startsWith('zh') ? 'zh-CN' : 'en';
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

function useNarrowWindow(): boolean {
  const [narrow, setNarrow] = useState(
    () =>
      typeof window.matchMedia === 'function' &&
      window.matchMedia(NARROW_WINDOW_QUERY).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(NARROW_WINDOW_QUERY);
    const onChange = () => setNarrow(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return narrow;
}

function SidebarTooltip({
  collapsed,
  label,
  children,
}: {
  collapsed: boolean;
  label: string;
  children: ReactNode;
}) {
  if (!collapsed) return <>{children}</>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

function ScreenFallback() {
  const { t } = useTranslation();
  return (
    <div className="flex h-full items-center justify-center">
      <div className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        <span>{t('app.loadingScreen')}</span>
      </div>
    </div>
  );
}

function persistSidebarCollapsed(next: boolean) {
  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(next));
  } catch {
    /* private mode */
  }
}

/** Always-current ref to a value, for listeners registered exactly once. */
function useLatest<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

export function App() {
  return (
    <WorkbenchProvider>
      <AppShell />
    </WorkbenchProvider>
  );
}

function AppShell() {
  const { t } = useTranslation();
  // Only the fields AppShell itself renders. Lab progress, filters, the
  // palette etc. are subscribed to by the components that show them, so a
  // probe tick or a keystroke does not re-render the whole shell.
  const wb = useWorkbench('screen', 'unsavedPrompt');
  const actions = useWorkbenchActions();
  const [sidebarPrefCollapsed, setSidebarPrefCollapsed] =
    useState(loadSidebarCollapsed);
  const narrowWindow = useNarrowWindow();
  const sidebarCollapsed = narrowWindow || sidebarPrefCollapsed;
  // Keep EndpointLabScreen mounted once visited so switching to History/Settings preserves the active session & probes
  const [labMounted, setLabMounted] = useState<boolean>(wb.screen === 'lab');

  useEffect(() => {
    if (wb.screen === 'lab') {
      setLabMounted(true);
    }
  }, [wb.screen]);

  const [theme, toggleTheme] = useTheme();

  useIpcEventBridge();
  useLanguageSync();

  const toggleSidebar = () => {
    const next = !sidebarPrefCollapsed;
    setSidebarPrefCollapsed(next);
    persistSidebarCollapsed(next);
  };

  // Global keyboard shortcuts: ⌘K command palette, ⌘1–⌘3 screens, ⌘B sidebar,
  // ⌘T Endpoint Lab, ⌘⇧V Lab + consume clipboard.
  // Registered once; the handler reads the latest actions through a ref.
  const actionsRef = useLatest(actions);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const wbActions = actionsRef.current;
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey) {
        if (e.key.toLowerCase() === 'v' && !isEditableTarget(e.target)) {
          e.preventDefault();
          wbActions.openLabWithAction({ kind: 'consumeClipboard' });
          return;
        }
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'k') {
          e.preventDefault();
          wbActions.setCommandPaletteOpen((open) => !open);
          return;
        }
        if (lower === 't' && !isEditableTarget(e.target)) {
          e.preventDefault();
          wbActions.navigate('lab');
          return;
        }
        if (lower === 'b' && !isEditableTarget(e.target)) {
          e.preventDefault();
          setSidebarPrefCollapsed((prev) => {
            const next = !prev;
            persistSidebarCollapsed(next);
            return next;
          });
          return;
        }
        const index = Number(e.key) - 1;
        if (index >= 0 && index < SCREEN_ORDER.length) {
          e.preventDefault();
          wbActions.navigate(SCREEN_ORDER[index]!);
          return;
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [actionsRef]);

  // Native menu navigation ("Settings…") and other backend-driven jumps.
  useTauriEvent('ui:navigate', ({ screen, action }) => {
    if (screen === 'lab' && action === 'consumeClipboard') {
      actions.openLabWithAction({ kind: 'consumeClipboard' });
      return;
    }
    if (screen) {
      actions.navigate(screen);
    }
  });

  return (
    <TooltipProvider delayDuration={250}>
      <div className="app-frame flex h-screen w-screen overflow-hidden text-foreground">
        {/* macOS 26/27 Liquid Glass floating sidebar island */}
        <aside
          aria-label={t('app.navAria')}
          className={cn(
            'app-sidebar my-2.5 ml-2.5 flex shrink-0 select-none flex-col rounded-[20px] transition-[width] duration-200 ease-apple',
            sidebarCollapsed ? 'w-[84px]' : 'w-[214px]',
          )}
        >
          {/* Traffic-light row (macOS lights are inset at x=24,y=31 so their
              centre lines up with this row's 29pt midline and the TopBar). */}
          <div
            data-tauri-drag-region
            className="titlebar-drag flex h-[2.75rem] shrink-0 items-center justify-end px-2.5"
          >
            {!narrowWindow && !sidebarCollapsed && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={toggleSidebar}
                    aria-label={t('app.collapseSidebar')}
                    className="titlebar-no-drag h-7 w-7 rounded-full text-muted-foreground hover:bg-foreground/[0.06]"
                  >
                    <PanelLeftClose className="h-4 w-4" strokeWidth={1.75} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right">
                  {`${t('app.collapseSidebar')}  ⌘B`}
                </TooltipContent>
              </Tooltip>
            )}
          </div>

          {/* Collapsed: the toggle drops below the traffic lights so the two
              never overlap inside the narrow island. */}
          {!narrowWindow && sidebarCollapsed && (
            <div className="mb-2 flex justify-center">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={toggleSidebar}
                    aria-label={t('app.expandSidebar')}
                    className="h-7 w-7 rounded-full text-muted-foreground hover:bg-foreground/[0.06]"
                  >
                    <PanelLeftOpen className="h-4 w-4" strokeWidth={1.75} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right">{`${t('app.expandSidebar')}  ⌘B`}</TooltipContent>
              </Tooltip>
            </div>
          )}

          {/* Brand identity */}
          {!sidebarCollapsed && (
            <div className="mb-3 flex items-center gap-2.5 px-3.5">
              <BrandLogo className="h-[34px] w-[34px] shrink-0" />
              <div className="min-w-0">
                <div className="truncate text-[13.5px] font-semibold leading-tight tracking-tight">
                  ModelProbe
                </div>
                <div className="truncate text-[11px] text-muted-foreground">
                  {t('app.tagline')}
                </div>
              </div>
            </div>
          )}

          {/* Primary navigation */}
          <SidebarNav collapsed={sidebarCollapsed} />

          {/* Compact footer: language + theme */}
          <SidebarFooter
            collapsed={sidebarCollapsed}
            theme={theme}
            onToggleTheme={toggleTheme}
          />
        </aside>

        {/* Main workbench column — the `workbench` container spans the TopBar
            too, so its container-query labels (search / import) resolve. */}
        <div className="workbench-canvas flex min-w-0 flex-1 flex-col overflow-hidden bg-transparent">
          <TopBar />

          <main className="min-h-0 flex-1 overflow-hidden">
            {labMounted && (
              <div
                className={cn(
                  'h-full',
                  wb.screen === 'lab' ? 'animate-page-in' : 'hidden',
                )}
              >
                <ScreenErrorBoundary name="lab">
                  <Suspense fallback={<ScreenFallback />}>
                    <EndpointLabScreen isActive={wb.screen === 'lab'} />
                  </Suspense>
                </ScreenErrorBoundary>
              </div>
            )}
            {wb.screen !== 'lab' && (
              <div key={wb.screen} className="animate-page-in h-full">
                <ScreenErrorBoundary name={wb.screen} resetKeys={[wb.screen]}>
                  <Suspense fallback={<ScreenFallback />}>
                    {wb.screen === 'history' && <ProbeHistoryScreen />}
                    {wb.screen === 'settings' && <SettingsScreen />}
                  </Suspense>
                </ScreenErrorBoundary>
              </div>
            )}
          </main>
        </div>

        {/* Global overlays */}
        <CommandPalette />
        <ConfirmDialog
          open={wb.unsavedPrompt !== null}
          onOpenChange={(open) => {
            if (!open) actions.dismissUnsavedPrompt();
          }}
          title={t('workbench.confirm.unsavedTitle')}
          description={t('workbench.confirm.unsavedDesc')}
          confirmLabel={t('workbench.confirm.discardAndLeave')}
          cancelLabel={t('workbench.confirm.stay')}
          destructive
          onConfirm={() => wb.unsavedPrompt?.onConfirm()}
        />

        <Toaster
          position="top-center"
          theme={theme}
          className="app-toaster"
          closeButton
          icons={TOAST_ICONS}
        />
      </div>
    </TooltipProvider>
  );
}

function SidebarNav({ collapsed: sidebarCollapsed }: { collapsed: boolean }) {
  const { t } = useTranslation();
  const screen = useWorkbenchSelector((st) => st.screen);
  const { navigate } = useWorkbenchActions();
  const labIsProbing = useWorkbenchSelector((st) => st.labStatus.isProbing);
  const labHasSession = useWorkbenchSelector((st) => st.labStatus.hasSession);

  return (
    <nav className="flex flex-1 flex-col gap-4 overflow-y-auto px-2.5 py-1">
      {NAV_SECTIONS.map((section) => (
        <div key={section.id} className="space-y-1">
          {!sidebarCollapsed && (
            <div className="px-2.5 pb-0.5 text-[10.5px] font-medium uppercase tracking-wider text-muted-foreground/75">
              {t(`app.section.${section.id}`)}
            </div>
          )}
          {section.items.map(({ id, icon: Icon }) => {
            const active = screen === id;
            const label = t(`app.nav.${id}`);
            const showProbeSpin = id === 'lab' && labIsProbing;
            const showLabAliveDot =
              id === 'lab' && !active && labHasSession && !labIsProbing;
            return (
              <SidebarTooltip
                key={id}
                collapsed={sidebarCollapsed}
                label={label}
              >
                <button
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  data-active={active}
                  onClick={() => navigate(id)}
                  className={cn(
                    'sidebar-nav-item border border-transparent',
                    sidebarCollapsed && 'justify-center px-0',
                  )}
                >
                  {showProbeSpin ? (
                    <Loader2
                      className="h-4 w-4 shrink-0 animate-spin text-primary"
                      aria-hidden
                    />
                  ) : (
                    <Icon
                      className={cn(
                        'h-4 w-4 shrink-0 transition-colors',
                        active && 'text-primary',
                      )}
                      strokeWidth={active ? 2.1 : 1.75}
                      aria-hidden
                    />
                  )}
                  {!sidebarCollapsed && (
                    <>
                      <span className="truncate">{label}</span>
                      {id === 'lab' && labIsProbing && <LabProgressBadge />}
                      {showLabAliveDot && (
                        <span
                          className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-primary/80 shadow-[0_0_6px_hsl(var(--primary)/0.6)]"
                          aria-hidden
                        />
                      )}
                    </>
                  )}
                </button>
              </SidebarTooltip>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

/** The only sidebar node that re-renders on every Lab probe tick. */
function LabProgressBadge() {
  const completed = useWorkbenchSelector(
    (st) => st.labStatus.progress?.completed ?? null,
  );
  const total = useWorkbenchSelector(
    (st) => st.labStatus.progress?.total ?? null,
  );
  if (completed === null || total === null) return null;
  return (
    <span className="tabular ml-auto rounded-full bg-primary/12 px-1.5 py-0.5 text-[10px] font-medium text-primary">
      {completed}/{total}
    </span>
  );
}

function SidebarFooter({
  collapsed: sidebarCollapsed,
  theme,
  onToggleTheme: toggleTheme,
}: {
  collapsed: boolean;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
}) {
  const { t, i18n } = useTranslation();
  const updateSettings = useUpdateSettings();
  const lang = currentLanguage(i18n.language);

  const switchLanguage = () => {
    const next: Language = lang === 'zh-CN' ? 'en' : 'zh-CN';
    setLanguage(next);
    updateSettings.mutate({ language: next });
  };

  return (
    <div className="space-y-2 border-t border-border/40 p-2.5">
      {!isTauri() && !sidebarCollapsed && (
        <div
          title={t('app.mockTitle')}
          className="rounded-full bg-primary/15 px-2 py-0.5 text-center text-[9.5px] font-semibold uppercase text-primary"
        >
          Mock
        </div>
      )}

      <div
        className={cn(
          'flex items-center gap-1',
          sidebarCollapsed && 'flex-col',
        )}
      >
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t('app.langAria')}
          onClick={switchLanguage}
          className={cn(
            'h-7 flex-1 gap-1.5 rounded-full text-[11.5px] text-muted-foreground',
            sidebarCollapsed && 'w-full px-0',
          )}
        >
          <Languages className="h-3.5 w-3.5" aria-hidden />
          {!sidebarCollapsed && (
            <span>{lang === 'zh-CN' ? t('app.langZh') : t('app.langEn')}</span>
          )}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? t('app.toLight') : t('app.toDark')}
          className="h-7 w-7 shrink-0 rounded-full text-muted-foreground"
        >
          {theme === 'dark' ? (
            <Sun className="h-3.5 w-3.5" aria-hidden />
          ) : (
            <Moon className="h-3.5 w-3.5" aria-hidden />
          )}
        </Button>
      </div>
    </div>
  );
}

import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { toast, Toaster } from 'sonner';
import {
  Languages,
  Loader2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Sun,
} from 'lucide-react';
import { TOAST_ICONS } from '@/components/toastIcons';
import { BrandLogo } from '@/components/BrandLogo';
import { Button } from '@/components/ui/button';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ScreenErrorBoundary } from '@/components/ScreenErrorBoundary';
import {
  LabProgressBadge,
  PRIMARY_NAV_ITEMS,
  TopBar,
} from '@/components/layout/TopBar';
import { CommandPalette } from '@/features/command-palette/CommandPalette';
import { useUpdateSettings } from '@/hooks/useIpc';
import { getIpc, isTauri } from '@/lib/ipc';
import type { Language, OpenMainWindowArgs } from '@/lib/ipc/types';
import { useUiPreferences } from '@/lib/preferences';
import { checkForAppUpdates } from '@/lib/updater';
import { cn } from '@/lib/utils';
import { setLanguage, useTranslation } from '@/lib/i18n';
import { useTheme } from '@/hooks/useTheme';
import { useLanguageSync } from '@/hooks/useLanguageSync';
import { useIpcEventBridge } from '@/hooks/useIpcEvents';
import { useTauriEvent } from '@/hooks/useTauriEvent';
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
const MenuBarPopoverPanel = lazy(() =>
  import('@/features/menubar-popover/MenuBarPopoverApp').then((m) => ({
    default: m.MenuBarPopoverPanel,
  })),
);

const SCREEN_ORDER: readonly ScreenId[] = ['lab', 'history', 'settings'];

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

function ScreenFallback() {
  const { t } = useTranslation();
  return (
    <div className="flex h-full items-center justify-center">
      <div className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden />
        <span>{t('app.loadingScreen')}</span>
      </div>
    </div>
  );
}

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

function FloatingGlassSidebar({
  theme,
  onToggleTheme,
}: {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
}) {
  const { t, i18n } = useTranslation();
  const screen = useWorkbenchSelector((st) => st.screen);
  const { navigate } = useWorkbenchActions();
  const labIsProbing = useWorkbenchSelector((st) => st.labStatus.isProbing);
  const labHasSession = useWorkbenchSelector((st) => st.labStatus.hasSession);
  const updateSettings = useUpdateSettings();
  const [collapsed, setCollapsed] = useState(false);

  const lang: Language =
    i18n.language === 'zh-CN' || i18n.language.startsWith('zh')
      ? 'zh-CN'
      : 'en';

  const switchLanguage = () => {
    const next: Language = lang === 'zh-CN' ? 'en' : 'zh-CN';
    setLanguage(next);
    updateSettings.mutate({ language: next });
  };

  return (
    <aside
      aria-label={t('app.navAria')}
      className={cn(
        'rc-vibrancy-sidebar flex shrink-0 select-none flex-col transition-[width] duration-200 ease-apple',
        collapsed ? 'w-[72px]' : 'w-[216px]',
      )}
    >
      <div
        data-tauri-drag-region
        className="titlebar-drag flex h-[2.875rem] shrink-0 items-center justify-end px-2.5"
      >
        {!collapsed && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setCollapsed(true)}
            aria-label={t('app.collapseSidebar')}
            className="titlebar-no-drag h-7 w-7 rounded-full text-muted-foreground"
          >
            <PanelLeftClose className="h-4 w-4" strokeWidth={1.75} />
          </Button>
        )}
      </div>

      {collapsed && (
        <div className="mb-2 flex justify-center">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setCollapsed(false)}
            aria-label={t('app.expandSidebar')}
            className="h-7 w-7 rounded-full text-muted-foreground"
          >
            <PanelLeftOpen className="h-4 w-4" strokeWidth={1.75} />
          </Button>
        </div>
      )}

      {!collapsed && (
        <div className="mb-3 flex items-center gap-2.5 px-3.5">
          <BrandLogo className="h-[32px] w-[32px] shrink-0" />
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

      <nav className="flex flex-1 flex-col gap-1 overflow-y-auto px-2.5 py-1">
        {PRIMARY_NAV_ITEMS.map(({ id, icon: Icon, squircleClass }) => {
          const active = screen === id;
          const label = t(`app.nav.${id}`);
          const showProbeSpin = id === 'lab' && labIsProbing;
          const showLabAliveDot =
            id === 'lab' && !active && labHasSession && !labIsProbing;

          return (
            <button
              key={id}
              type="button"
              aria-current={active ? 'page' : undefined}
              data-active={active}
              onClick={() => navigate(id)}
              title={collapsed ? label : undefined}
              className={cn(
                'sidebar-nav-item',
                collapsed && 'justify-center px-0',
              )}
            >
              <span className={cn('rc-squircle', squircleClass)}>
                {showProbeSpin ? (
                  <Loader2
                    className="h-3.5 w-3.5 shrink-0 animate-spin text-white"
                    aria-hidden
                  />
                ) : (
                  <Icon
                    className="h-3.5 w-3.5 shrink-0 text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.25)]"
                    strokeWidth={2}
                    aria-hidden
                  />
                )}
              </span>
              {!collapsed && (
                <>
                  <span className="truncate">{label}</span>
                  {id === 'lab' && labIsProbing && <LabProgressBadge />}
                  {showLabAliveDot && (
                    <span
                      className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-primary shadow-[0_0_6px_hsl(var(--primary)/0.65)]"
                      aria-hidden
                    />
                  )}
                </>
              )}
            </button>
          );
        })}
      </nav>

      <div className="space-y-2 border-t border-border/45 p-2.5">
        {!isTauri() && !collapsed && (
          <div className="rounded-full bg-primary/14 px-2 py-0.5 text-center text-[9.5px] font-semibold uppercase text-primary">
            Mock
          </div>
        )}
        <div className={cn('flex items-center gap-1', collapsed && 'flex-col')}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('app.langAria')}
            onClick={switchLanguage}
            className={cn(
              'h-7 flex-1 gap-1.5 rounded-full text-[11.5px] text-muted-foreground',
              collapsed && 'w-full px-0',
            )}
          >
            <Languages className="h-3.5 w-3.5" aria-hidden />
            {!collapsed && (
              <span>
                {lang === 'zh-CN' ? t('app.langZh') : t('app.langEn')}
              </span>
            )}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onToggleTheme}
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
    </aside>
  );
}

function AppShell() {
  const { t } = useTranslation();
  const wb = useWorkbench('screen', 'unsavedPrompt');
  const actions = useWorkbenchActions();
  const uiPrefs = useUiPreferences();
  const [labMounted, setLabMounted] = useState<boolean>(wb.screen === 'lab');

  useEffect(() => {
    if (wb.screen === 'lab') {
      setLabMounted(true);
    }
  }, [wb.screen]);

  const [theme, toggleTheme] = useTheme();
  const [menubarPreviewOpen, setMenubarPreviewOpen] = useState(false);

  useIpcEventBridge();
  useLanguageSync();

  const toggleMenuBarPopover = () => {
    if (isTauri()) {
      void getIpc().appToggleTrayPopover();
    } else {
      setMenubarPreviewOpen((open) => !open);
    }
  };

  const handlePreviewHandoff = (args: OpenMainWindowArgs) => {
    setMenubarPreviewOpen(false);
    if (args.text) {
      actions.openLabWithAction({ kind: 'pasteText', text: args.text });
      return;
    }
    if (args.historyRunId) {
      actions.openHistoryRun(args.historyRunId);
      return;
    }
    if (args.action === 'consumeClipboard') {
      actions.openLabWithAction({ kind: 'consumeClipboard' });
      return;
    }
    if (args.screen) {
      actions.navigate(args.screen);
    }
  };

  useEffect(() => {
    const onToggleEvent = () => {
      if (isTauri()) {
        void getIpc().appToggleTrayPopover();
      } else {
        setMenubarPreviewOpen((open) => !open);
      }
    };
    window.addEventListener('modelprobe:preview-menubar', onToggleEvent);
    return () =>
      window.removeEventListener('modelprobe:preview-menubar', onToggleEvent);
  }, []);

  const actionsRef = useLatest(actions);
  const screenRef = useLatest(wb.screen);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const wbActions = actionsRef.current;
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey) {
        const lowerShift = e.key.toLowerCase();
        if (lowerShift === 'v' && !isEditableTarget(e.target)) {
          e.preventDefault();
          wbActions.openLabWithAction({ kind: 'consumeClipboard' });
          return;
        }
        if (lowerShift === 'm') {
          e.preventDefault();
          if (isTauri()) {
            void getIpc().appToggleTrayPopover();
          } else {
            setMenubarPreviewOpen((open) => !open);
          }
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
        if (
          lower === 'b' &&
          !isEditableTarget(e.target) &&
          screenRef.current === 'lab'
        ) {
          e.preventDefault();
          wbActions.setLabHistoryOpen((open) => !open);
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
  }, [actionsRef, screenRef]);

  useTauriEvent('ui:navigate', ({ screen, action, text, historyRunId }) => {
    if (text) {
      actions.openLabWithAction({ kind: 'pasteText', text });
      return;
    }
    if (historyRunId) {
      actions.openHistoryRun(historyRunId);
      return;
    }
    if (action === 'consumeClipboard') {
      actions.openLabWithAction({ kind: 'consumeClipboard' });
      return;
    }
    if (action === 'newSession') {
      actions.navigate('lab');
      actions.triggerLabReset();
      return;
    }
    if (action === 'commandPalette') {
      actions.setCommandPaletteOpen((open) => !open);
      return;
    }
    if (action === 'toggleRail') {
      actions.navigate('lab');
      actions.setLabHistoryOpen((open) => !open);
      return;
    }
    if (action === 'toggleTheme') {
      toggleTheme();
      return;
    }
    if (action === 'syncCatalog') {
      void getIpc()
        .testerModelsCatalogRefresh({ force: true })
        .then((meta) => {
          toast.success(t('menubar.catalogSynced', { count: meta.modelCount }));
        })
        .catch((err) => {
          toast.error(err instanceof Error ? err.message : String(err));
        });
      return;
    }
    if (action === 'checkUpdates') {
      actions.openSettingsSection('about');
      void checkForAppUpdates();
      return;
    }
    if (screen) {
      actions.navigate(screen);
    }
  });

  // Silent background update check on desktop startup when enabled
  const autoCheckedRef = useRef(false);
  useEffect(() => {
    if (autoCheckedRef.current) return;
    if (!isTauri() || !uiPrefs.autoCheckUpdates) return;
    autoCheckedRef.current = true;
    const timer = window.setTimeout(() => {
      void checkForAppUpdates().then((snap) => {
        if (snap.phase === 'available' && snap.latestVersion) {
          toast.info(
            t('updater.toastAvailable', { version: snap.latestVersion }),
            {
              action: {
                label: t('updater.toastViewAction'),
                onClick: () => actionsRef.current.openSettingsSection('about'),
              },
            },
          );
        }
      });
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [uiPrefs.autoCheckUpdates, actionsRef, t]);

  const isFloatingSidebar = uiPrefs.navLayout === 'floatingSidebar';
  const isCrispOpaque = uiPrefs.visualStyle === 'crispStudio';

  return (
    <TooltipProvider delayDuration={250}>
      <div
        className={cn(
          'app-frame flex h-screen w-screen overflow-hidden text-foreground',
          !isFloatingSidebar && 'workbench-canvas flex-col',
        )}
      >
        {isFloatingSidebar && (
          <FloatingGlassSidebar theme={theme} onToggleTheme={toggleTheme} />
        )}

        <div
          className={cn(
            'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
            isFloatingSidebar && 'workbench-canvas',
          )}
        >
          <TopBar
            theme={theme}
            onToggleTheme={toggleTheme}
            onToggleMenuBarPopover={toggleMenuBarPopover}
            menuBarPopoverOpen={menubarPreviewOpen}
            navLayout={uiPrefs.navLayout}
          />

          <main
            className={cn(
              'min-h-0 flex-1 overflow-hidden',
              !isCrispOpaque && !isFloatingSidebar && 'px-2 pb-2 pt-1.5',
            )}
          >
            <div
              className={cn(
                'rc-canvas h-full w-full overflow-hidden',
                !isCrispOpaque &&
                  !isFloatingSidebar &&
                  'glass-island rounded-[16px]',
              )}
            >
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
            </div>
          </main>
        </div>

        {/* Global overlays */}
        {menubarPreviewOpen && (
          <div className="fixed inset-0 z-50">
            <div
              aria-hidden
              onClick={() => setMenubarPreviewOpen(false)}
              className="absolute inset-0 bg-black/15 backdrop-blur-[1px] dark:bg-black/30"
            />
            <div
              role="dialog"
              aria-label={t('menubar.badge')}
              className="workbench-canvas glass-elevated animate-in fade-in zoom-in-95 slide-in-from-top-2 absolute right-3.5 top-[56px] flex h-[516px] w-[384px] max-w-[calc(100vw-1.75rem)] flex-col overflow-hidden rounded-[16px] border border-border/80 shadow-2xl duration-150"
            >
              {/* macOS Popover subtle top-right pointer caret */}
              <Suspense fallback={<ScreenFallback />}>
                <MenuBarPopoverPanel
                  onHandoffToMain={handlePreviewHandoff}
                  onDismiss={() => setMenubarPreviewOpen(false)}
                />
              </Suspense>
            </div>
          </div>
        )}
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

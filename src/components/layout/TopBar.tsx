import { FlaskConical, History, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/lib/i18n';
import { useWorkbench, useWorkbenchSelector } from '@/stores/workbenchStore';

export function TopBar() {
  const { t } = useTranslation();
  const wb = useWorkbench('screen');
  const labHasSession = useWorkbenchSelector((s) => s.labStatus.hasSession);

  const isLab = wb.screen === 'lab';
  const isHistory = wb.screen === 'history';

  return (
    <header
      data-tauri-drag-region
      className="titlebar-drag flex h-[3.75rem] shrink-0 select-none items-center justify-between gap-3 px-5 pb-1 pt-2.5"
    >
      <div className="titlebar-no-drag flex min-w-0 items-center gap-3.5">
        <h1 className="truncate text-[16px] font-semibold tracking-tight text-foreground">
          {t(`app.nav.${wb.screen}`)}
        </h1>
      </div>

      <div className="titlebar-no-drag flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => wb.setCommandPaletteOpen(true)}
          className="glass-pill inline-flex h-8 items-center gap-2 rounded-full px-3 text-[12px] text-muted-foreground transition-all hover:text-foreground hover:brightness-[1.03] active:scale-[0.985]"
        >
          <Search className="h-3.5 w-3.5" aria-hidden />
          <span className="workbench-label-wide">
            {t('workbench.command.trigger')}
          </span>
          <kbd className="rounded-full border border-border/60 bg-foreground/[0.05] px-1.5 py-0.5 font-mono text-[10px]">
            ⌘K
          </kbd>
        </button>

        {isLab ? (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 rounded-full px-3 text-[12px]"
              onClick={() => wb.setLabHistoryOpen((open) => !open)}
            >
              <History className="h-3.5 w-3.5" aria-hidden />
              <span className="workbench-label-wide">
                {t('lab.topbar.history')}
              </span>
            </Button>
            {labHasSession && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 rounded-full px-3 text-[12px] text-muted-foreground hover:border-status-dead/40 hover:text-status-dead"
                onClick={() => wb.triggerLabReset()}
              >
                <X className="h-3.5 w-3.5" aria-hidden />
                <span className="workbench-label-wide">
                  {t('lab.topbar.closeSession')}
                </span>
              </Button>
            )}
          </>
        ) : isHistory ? (
          <Button
            type="button"
            size="sm"
            className="h-8 gap-1.5 rounded-full px-3.5 text-[12px]"
            onClick={() => wb.navigate('lab')}
          >
            <FlaskConical className="h-3.5 w-3.5" aria-hidden />
            <span className="workbench-label-wide">{t('history.newTest')}</span>
          </Button>
        ) : null}
      </div>
    </header>
  );
}

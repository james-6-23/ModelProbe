import { useMemo, useState } from 'react';
import {
  Bookmark,
  Check,
  CheckCircle2,
  Clock,
  History,
  PanelRightOpen,
  Pencil,
  Play,
  Search,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { EndpointPresetSummary, ProbeRunSummary } from '@/lib/ipc/types';
import { useTranslation } from '@/lib/i18n';
import { formatRelative } from '@/lib/utils';
import { VendorIcon } from './ProviderBrandIcon';
import { protocolShortLabelKey } from './types';
import { HistoryRunModelsHoverCard } from '@/features/probe-history/HistoryRunModelsHoverCard';

interface LabHistoryRailProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  presets: EndpointPresetSummary[];
  history: ProbeRunSummary[];
  onLoadPreset: (preset: EndpointPresetSummary) => void;
  onRenamePreset: (preset: EndpointPresetSummary, nextLabel: string) => void;
  onDeletePreset: (id: string) => void;
  onLoadHistoryRun: (run: ProbeRunSummary) => void;
  onDeleteHistoryRun: (id: string) => void;
  /** Open the Verification History screen, optionally focused on one run. */
  onOpenHistoryRun: (id: string | null) => void;
}

export function LabHistoryRail({
  open,
  onOpenChange,
  presets,
  history,
  onLoadPreset,
  onRenamePreset,
  onDeletePreset,
  onLoadHistoryRun,
  onDeleteHistoryRun,
  onOpenHistoryRun,
}: LabHistoryRailProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<'presets' | 'history'>('presets');
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState('');

  const q = query.trim().toLowerCase();
  const visiblePresets = useMemo(
    () =>
      !q
        ? presets
        : presets.filter(
            (p) =>
              p.label.toLowerCase().includes(q) ||
              p.baseUrl.toLowerCase().includes(q) ||
              (p.vendorHint?.toLowerCase().includes(q) ?? false),
          ),
    [presets, q],
  );
  const visibleHistory = useMemo(
    () =>
      !q
        ? history
        : history.filter(
            (r) =>
              r.host.toLowerCase().includes(q) ||
              r.baseUrl.toLowerCase().includes(q),
          ),
    [history, q],
  );

  if (!open) return null;

  const showSearch =
    Boolean(q) || (tab === 'presets' ? presets.length : history.length) >= 3;

  return (
    <aside
      aria-label={t('lab.history.title')}
      className="rc-vibrancy-sidebar flex w-[272px] shrink-0 flex-col"
    >
      {/* Rail header */}
      <div className="border-b border-black/[0.06] px-3 py-2.5 dark:border-white/[0.06]">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate text-[12.5px] font-semibold tracking-tight text-foreground">
              {t('lab.history.title')}
            </h2>
          </div>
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

        <div role="tablist" className="seg-track mt-2 grid w-full grid-cols-2">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'presets'}
            data-active={tab === 'presets'}
            onClick={() => setTab('presets')}
            className="seg-item px-2 text-[11.5px]"
          >
            <Bookmark className="h-3 w-3 shrink-0" />
            <span className="truncate">{t('lab.history.presetsTab')}</span>
            <span className="tabular font-mono text-[10px] opacity-70">
              {presets.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'history'}
            data-active={tab === 'history'}
            onClick={() => setTab('history')}
            className="seg-item px-2 text-[11.5px]"
          >
            <Clock className="h-3 w-3 shrink-0" />
            <span className="truncate">{t('lab.history.runsTab')}</span>
            <span className="tabular font-mono text-[10px] opacity-70">
              {history.length}
            </span>
          </button>
        </div>

        {showSearch && (
          <div className="relative mt-2">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('history.searchPlaceholder')}
              className="rc-search-input !h-7 !pl-7 !pr-6 !text-[11.5px]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Rail list */}
      <div className="min-h-0 flex-1 divide-y divide-border/70 overflow-y-auto">
        {tab === 'presets' ? (
          visiblePresets.length === 0 ? (
            <div className="px-4 py-12 text-center text-[12px] text-muted-foreground">
              {t('lab.history.emptyPresets')}
            </div>
          ) : (
            visiblePresets.map((preset) => {
              const isEditing = editingId === preset.id;
              return (
                <div
                  key={preset.id}
                  onClick={(e) => {
                    if (
                      isEditing ||
                      (e.target instanceof HTMLElement &&
                        e.target.closest('button, input, form'))
                    ) {
                      return;
                    }
                    onLoadPreset(preset);
                  }}
                  className="group cursor-pointer px-3 py-2.5 text-[12px] transition-colors hover:bg-foreground/[0.035]"
                >
                  {isEditing ? (
                    <form
                      className="flex items-center gap-1"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const next = draftLabel.trim();
                        if (next) onRenamePreset(preset, next);
                        setEditingId(null);
                      }}
                    >
                      <Input
                        value={draftLabel}
                        onChange={(e) => setDraftLabel(e.target.value)}
                        className="h-7 flex-1 text-[12px]"
                        autoFocus
                      />
                      <Button
                        type="submit"
                        size="icon"
                        className="h-7 w-7 shrink-0"
                        aria-label={t('common.save')}
                      >
                        <Check className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 shrink-0"
                        onClick={() => setEditingId(null)}
                        aria-label={t('common.cancel')}
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </form>
                  ) : (
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <VendorIcon
                            vendorHint={preset.vendorHint}
                            baseUrl={preset.baseUrl}
                            size={13}
                          />
                          <span className="truncate font-medium text-foreground group-hover:text-primary">
                            {preset.label}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[10.5px] text-muted-foreground">
                          {preset.baseUrl}
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
                          {preset.keyMasked && (
                            <code className="rounded border border-border/80 bg-background px-1.5 py-px font-mono">
                              {preset.keyMasked}
                            </code>
                          )}
                          {preset.protocolHint && (
                            <span className="rounded border border-primary/25 bg-primary/10 px-1.5 py-px text-primary">
                              {t(protocolShortLabelKey(preset.protocolHint))}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          title={t('lab.history.loadPreset')}
                          aria-label={t('lab.history.loadPreset')}
                          onClick={() => onLoadPreset(preset)}
                        >
                          <Play className="h-3 w-3 text-primary" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6 opacity-70 hover:opacity-100"
                          title={t('lab.history.renamePreset')}
                          aria-label={t('lab.history.renamePreset')}
                          onClick={() => {
                            setEditingId(preset.id);
                            setDraftLabel(preset.label);
                          }}
                        >
                          <Pencil className="h-3 w-3 text-muted-foreground" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6 opacity-70 hover:text-destructive hover:opacity-100"
                          title={t('common.delete')}
                          aria-label={t('common.delete')}
                          onClick={() => onDeletePreset(preset.id)}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )
        ) : visibleHistory.length === 0 ? (
          <div className="px-4 py-12 text-center text-[12px] text-muted-foreground">
            {t('lab.history.emptyRuns')}
          </div>
        ) : (
          visibleHistory.map((run) => (
            <div
              key={run.id}
              onClick={(e) => {
                if (
                  e.target instanceof HTMLElement &&
                  e.target.closest('button')
                ) {
                  return;
                }
                onLoadHistoryRun(run);
              }}
              className="group cursor-pointer px-3 py-2.5 text-[12px] transition-colors hover:bg-foreground/[0.035]"
            >
              <div className="flex items-start justify-between gap-2">
                <HistoryRunModelsHoverCard run={run} side="right">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-foreground group-hover:text-primary">
                        {run.host}
                      </span>
                      <span className="shrink-0 rounded border border-border bg-background px-1.5 py-px font-mono text-[9.5px] text-muted-foreground">
                        {t(protocolShortLabelKey(run.protocol))}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10.5px] text-muted-foreground">
                      {run.baseUrl}
                    </div>
                    <div className="tabular mt-1.5 flex items-center gap-2 text-[11px]">
                      <span className="inline-flex items-center gap-1 font-mono font-medium text-status-active">
                        <CheckCircle2 className="h-3 w-3" />
                        {run.modelsPassed}
                      </span>
                      {run.modelsFailed > 0 && (
                        <span className="inline-flex items-center gap-1 font-mono font-medium text-status-dead">
                          <XCircle className="h-3 w-3" />
                          {run.modelsFailed}
                        </span>
                      )}
                      <span className="font-mono text-muted-foreground">
                        / {run.modelsTotal}
                      </span>
                      <span className="ml-auto text-[10px] text-muted-foreground">
                        {formatRelative(t, run.createdAt)}
                      </span>
                    </div>
                  </div>
                </HistoryRunModelsHoverCard>
                <div className="flex shrink-0 items-center gap-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 opacity-75 hover:opacity-100"
                    title={t('lab.history.viewDetail')}
                    aria-label={t('lab.history.viewDetail')}
                    onClick={() => onOpenHistoryRun(run.id)}
                  >
                    <PanelRightOpen className="h-3 w-3 text-muted-foreground" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6"
                    title={t('lab.history.rerun')}
                    aria-label={t('lab.history.rerun')}
                    onClick={() => onLoadHistoryRun(run)}
                  >
                    <Play className="h-3 w-3 text-primary" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 opacity-75 hover:text-destructive hover:opacity-100"
                    title={t('common.delete')}
                    aria-label={t('common.delete')}
                    onClick={() => onDeleteHistoryRun(run.id)}
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      {tab === 'history' && (
        <div className="border-t border-border p-2.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 w-full gap-1.5 text-[11.5px]"
            onClick={() => onOpenHistoryRun(null)}
          >
            <History className="h-3.5 w-3.5" aria-hidden />
            {t('lab.history.openFullHistory')}
          </Button>
        </div>
      )}
    </aside>
  );
}

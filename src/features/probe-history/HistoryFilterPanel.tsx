import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Pin, SlidersHorizontal, X } from 'lucide-react';
import type {
  ProbeErrorCategory,
  ProbeHistoryOutcome,
  ProtocolKind,
} from '@/lib/ipc/types';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import {
  errorCategoryLabelKey,
  PROTOCOL_ORDER,
  protocolShortLabelKey,
} from '@/features/endpoint-lab/types';

export const HISTORY_OUTCOMES: readonly ProbeHistoryOutcome[] = [
  'all',
  'allPassed',
  'hasFailed',
  'hasMismatch',
];

export interface HistoryPanelFilters {
  outcome: ProbeHistoryOutcome;
  errorCategory: ProbeErrorCategory | null;
  protocol: ProtocolKind | 'all';
  pinnedOnly: boolean;
}

function OptionChip({
  active,
  onClick,
  children,
  count,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  count?: number;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'inline-flex max-w-full items-center gap-1 rounded-lg border px-2 py-1 text-[11.5px] transition-colors',
        active
          ? 'border-primary/40 bg-primary/12 font-medium text-primary'
          : 'border-border/60 bg-background/60 text-foreground/85 hover:bg-foreground/[0.05] dark:hover:bg-white/[0.06]',
      )}
    >
      <span className="truncate">{children}</span>
      {count !== undefined && (
        <span className="tabular shrink-0 font-mono text-[10px] opacity-60">
          {count}
        </span>
      )}
    </button>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </div>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

/**
 * The secondary history filters (result, error type, protocol, pinned) live
 * behind one "Filters" button so the toolbar keeps only search, time range
 * and model at hand; what is active shows up as removable chips instead.
 */
export function HistoryFilterPanel({
  value,
  errorCategories,
  onChange,
}: {
  value: HistoryPanelFilters;
  errorCategories: ReadonlyArray<{
    category: ProbeErrorCategory;
    runs: number;
  }>;
  onChange: (patch: Partial<HistoryPanelFilters>) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // Opens leftwards when there is no room on the right (narrow windows).
  const [alignRight, setAlignRight] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        e.target instanceof Node &&
        !containerRef.current.contains(e.target)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const activeCount =
    Number(value.outcome !== 'all') +
    Number(value.errorCategory !== null) +
    Number(value.protocol !== 'all') +
    Number(value.pinnedOnly);

  // Keep the active category selectable even if it no longer occurs.
  const categories =
    value.errorCategory &&
    !errorCategories.some((c) => c.category === value.errorCategory)
      ? [{ category: value.errorCategory, runs: 0 }, ...errorCategories]
      : errorCategories;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          const rect = containerRef.current?.getBoundingClientRect();
          setAlignRight(!!rect && rect.left + 368 > window.innerWidth);
          setOpen((v) => !v);
        }}
        className={cn(
          'inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[11.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          activeCount > 0
            ? 'border-primary/40 bg-primary/10 text-primary'
            : 'border-border bg-background/80 text-foreground hover:bg-accent/50',
        )}
      >
        <SlidersHorizontal className="h-3 w-3 shrink-0" aria-hidden />
        <span>{t('history.filters.button')}</span>
        {activeCount > 0 && (
          <span className="tabular inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 font-mono text-[10px] font-semibold text-primary-foreground">
            {activeCount}
          </span>
        )}
        <ChevronDown
          className={cn(
            'h-3 w-3 shrink-0 opacity-60 transition-transform',
            open && 'rotate-180',
          )}
          aria-hidden
        />
      </button>

      {open && (
        <div
          role="group"
          aria-label={t('history.filters.button')}
          className={cn(
            'absolute top-[calc(100%+6px)] z-40 w-[22rem] max-w-[calc(100vw-2rem)] space-y-3.5 rounded-xl border border-border/80 bg-popover/[0.96] p-3.5 shadow-[0_18px_40px_-10px_rgba(0,0,0,0.35)] backdrop-blur-xl dark:border-white/[0.12] dark:bg-[#191D23]/[0.95]',
            alignRight ? 'right-0' : 'left-0',
          )}
        >
          <Section title={t('history.filters.outcome')}>
            {HISTORY_OUTCOMES.map((o) => (
              <OptionChip
                key={o}
                active={value.outcome === o}
                onClick={() => onChange({ outcome: o })}
              >
                {t(`history.outcome.${o}`)}
              </OptionChip>
            ))}
          </Section>

          <Section title={t('history.filters.errorType')}>
            <OptionChip
              active={value.errorCategory === null}
              onClick={() => onChange({ errorCategory: null })}
            >
              {t('history.filters.anyError')}
            </OptionChip>
            {categories.length === 0 ? (
              <span className="self-center text-[11px] text-muted-foreground">
                {t('history.filters.noErrors')}
              </span>
            ) : (
              categories.map(({ category, runs }) => (
                <OptionChip
                  key={category}
                  active={value.errorCategory === category}
                  count={runs}
                  onClick={() =>
                    onChange({
                      errorCategory:
                        value.errorCategory === category ? null : category,
                    })
                  }
                >
                  {t(errorCategoryLabelKey(category))}
                </OptionChip>
              ))
            )}
          </Section>

          <Section title={t('history.filters.protocol')}>
            <OptionChip
              active={value.protocol === 'all'}
              onClick={() => onChange({ protocol: 'all' })}
            >
              {t('history.allProtocols')}
            </OptionChip>
            {PROTOCOL_ORDER.map((p) => (
              <OptionChip
                key={p}
                active={value.protocol === p}
                onClick={() => onChange({ protocol: p })}
              >
                {t(protocolShortLabelKey(p))}
              </OptionChip>
            ))}
          </Section>

          <div className="flex items-center justify-between border-t border-border/50 pt-3">
            <button
              type="button"
              aria-pressed={value.pinnedOnly}
              onClick={() => onChange({ pinnedOnly: !value.pinnedOnly })}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11.5px] transition-colors',
                value.pinnedOnly
                  ? 'border-primary/40 bg-primary/12 font-medium text-primary'
                  : 'border-border/60 text-foreground/85 hover:bg-foreground/[0.05]',
              )}
            >
              <Pin
                className={cn('h-3 w-3', value.pinnedOnly && 'fill-current')}
                aria-hidden
              />
              {t('history.pinnedOnly')}
            </button>
            {activeCount > 0 && (
              <button
                type="button"
                onClick={() =>
                  onChange({
                    outcome: 'all',
                    errorCategory: null,
                    protocol: 'all',
                    pinnedOnly: false,
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground"
              >
                <X className="h-3 w-3" aria-hidden />
                {t('history.filters.resetPanel')}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** One removable chip per active filter, under the toolbar. */
export function HistoryActiveFilterChips({
  chips,
  onClearAll,
}: {
  chips: ReadonlyArray<{ key: string; label: string; onRemove: () => void }>;
  onClearAll: () => void;
}) {
  const { t } = useTranslation();
  if (chips.length === 0) return null;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/45 px-4 py-1.5">
      {chips.map((chip) => (
        <span
          key={chip.key}
          className="inline-flex max-w-[16rem] items-center gap-1 rounded-full border border-primary/30 bg-primary/[0.08] py-0.5 pl-2.5 pr-1 text-[11px] text-primary"
        >
          <span className="truncate">{chip.label}</span>
          <button
            type="button"
            onClick={chip.onRemove}
            aria-label={t('history.filters.removeChip', { label: chip.label })}
            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full hover:bg-primary/20"
          >
            <X className="h-2.5 w-2.5" aria-hidden />
          </button>
        </span>
      ))}
      {chips.length > 1 && (
        <button
          type="button"
          onClick={onClearAll}
          className="rounded-full px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground"
        >
          {t('history.resetFilters')}
        </button>
      )}
    </div>
  );
}

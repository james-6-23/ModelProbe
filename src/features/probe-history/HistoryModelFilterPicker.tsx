import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Cpu, Search, X } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { ModelFamilyMiniIcon } from './HistoryRunModelsHoverCard';

export function HistoryModelFilterPicker({
  value,
  models,
  onChange,
}: {
  value: string | null;
  models: readonly string[];
  onChange: (modelId: string | null) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Include active value even if current list hasn't loaded yet
  const allOptions = useMemo(() => {
    if (value && !models.includes(value)) {
      return [value, ...models];
    }
    return models;
  }, [models, value]);

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allOptions;
    return allOptions.filter((m) => m.toLowerCase().includes(q));
  }, [allOptions, query]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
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
      window.clearTimeout(timer);
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const active = value !== null;

  return (
    <div ref={containerRef} className="relative">
      <div
        className={cn(
          'inline-flex h-7 items-center rounded-md border text-[11.5px] transition-colors',
          active
            ? 'border-primary/40 bg-primary/10 text-primary'
            : 'border-border bg-background/80 text-foreground hover:bg-accent/50',
        )}
      >
        <button
          type="button"
          aria-label={t('history.modelFilterAria')}
          aria-expanded={open}
          aria-haspopup="listbox"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex h-full max-w-[11.5rem] items-center gap-1.5 px-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {value ? (
            <ModelFamilyMiniIcon modelId={value} size={12} />
          ) : (
            <Cpu
              className="h-3 w-3 shrink-0 text-muted-foreground"
              aria-hidden
            />
          )}
          <span
            className={cn(
              'truncate',
              value ? 'font-mono text-[11px] font-medium' : '',
            )}
          >
            {value ?? t('history.allModels')}
          </span>
          {!active && (
            <ChevronDown
              className={cn(
                'h-3 w-3 shrink-0 opacity-60 transition-transform',
                open && 'rotate-180',
              )}
              aria-hidden
            />
          )}
        </button>

        {active && (
          <button
            type="button"
            aria-label={t('common.clear')}
            title={t('common.clear')}
            onClick={(e) => {
              e.stopPropagation();
              onChange(null);
              setOpen(false);
            }}
            className="inline-flex h-full items-center border-l border-primary/25 px-1.5 text-primary/80 transition-colors hover:bg-primary/15 hover:text-primary focus-visible:outline-none"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>

      {open && (
        <div
          role="listbox"
          aria-label={t('history.modelFilterAria')}
          className="absolute left-0 top-[calc(100%+6px)] z-40 w-64 overflow-hidden rounded-xl border border-border/80 bg-popover/[0.95] shadow-[0_18px_40px_-10px_rgba(0,0,0,0.35)] backdrop-blur-xl dark:border-white/[0.12] dark:bg-[#191D23]/[0.94]"
        >
          <div className="relative border-b border-border/55 px-2.5 py-2">
            <Search
              className="pointer-events-none absolute left-4 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('history.searchModelsPlaceholder')}
              aria-label={t('history.searchModelsPlaceholder')}
              className="h-7 w-full rounded-lg border border-border/60 bg-background/70 pl-7 pr-6 text-[11.5px] text-foreground placeholder:text-muted-foreground focus-visible:border-primary/60 focus-visible:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-4 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div className="max-h-64 overflow-y-auto p-1">
            {!query.trim() && (
              <button
                type="button"
                role="option"
                aria-selected={value === null}
                onClick={() => {
                  onChange(null);
                  setOpen(false);
                }}
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] transition-colors',
                  value === null
                    ? 'bg-primary/12 font-medium text-primary'
                    : 'text-foreground/90 hover:bg-foreground/[0.06] dark:hover:bg-white/[0.07]',
                )}
              >
                <span className="inline-flex items-center gap-2">
                  <Cpu className="h-3.5 w-3.5 opacity-70" aria-hidden />
                  <span>{t('history.allModels')}</span>
                </span>
                {value === null && (
                  <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
                )}
              </button>
            )}

            {allOptions.length === 0 ? (
              <div className="px-3 py-4 text-center text-[11px] text-muted-foreground">
                {t('history.noModelsTested')}
              </div>
            ) : filteredModels.length === 0 ? (
              <div className="px-3 py-4 text-center text-[11px] text-muted-foreground">
                {t('history.noModelMatch')}
              </div>
            ) : (
              filteredModels.map((modelId) => {
                const selected = value === modelId;
                return (
                  <button
                    key={modelId}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      onChange(modelId);
                      setOpen(false);
                    }}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] transition-colors',
                      selected
                        ? 'bg-primary/12 font-medium text-primary'
                        : 'text-foreground/90 hover:bg-foreground/[0.06] dark:hover:bg-white/[0.07]',
                    )}
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <ModelFamilyMiniIcon modelId={modelId} size={13} />
                      <code className="truncate font-mono text-[11px]">
                        {modelId}
                      </code>
                    </span>
                    {selected && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

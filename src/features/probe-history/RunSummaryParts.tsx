import { Fragment, useMemo } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  CheckCircle2,
  SearchCheck,
  XCircle,
} from 'lucide-react';
import type { ProbeRunSummary } from '@/lib/ipc/types';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { errorCategoryLabelKey } from '@/features/endpoint-lab/types';
import {
  parseCompactSummaryModels,
  type CompactPreviewModelRow,
} from './HistoryRunModelsHoverCard';
import {
  allTermsVisible,
  Highlight,
  useHistorySearchTerms,
} from './historySearch';

export function useRunModelRows(
  run: ProbeRunSummary,
): CompactPreviewModelRow[] {
  return useMemo(
    () => parseCompactSummaryModels(run.summaryJson),
    [run.summaryJson],
  );
}

/** One glyph for the whole run: pass / partial / fail / fake-model / cancelled. */
export function RunStatusIcon({
  run,
  className,
}: {
  run: ProbeRunSummary;
  className?: string;
}) {
  const { t } = useTranslation();
  const cls = cn('h-3.5 w-3.5 shrink-0', className);
  if (run.modelsMismatch > 0) {
    return (
      <AlertTriangle
        className={cn(cls, 'text-status-cooling')}
        aria-label={t('history.mismatchCount', { count: run.modelsMismatch })}
      />
    );
  }
  if (run.modelsPassed > 0 && run.modelsFailed === 0) {
    return (
      <CheckCircle2
        className={cn(cls, 'text-status-active')}
        aria-label={t('history.runStatus.passed')}
      />
    );
  }
  if (run.modelsPassed > 0) {
    return (
      <AlertCircle
        className={cn(cls, 'text-status-cooling')}
        aria-label={t('history.runStatus.partial')}
      />
    );
  }
  if (run.modelsFailed > 0) {
    return (
      <XCircle
        className={cn(cls, 'text-status-dead')}
        aria-label={t('history.runStatus.failed')}
      />
    );
  }
  return (
    <Ban
      className={cn(cls, 'text-muted-foreground')}
      aria-label={t('history.cancelled')}
    />
  );
}

/**
 * The tested models, inline: the full ID for a single-model run, else the
 * first two plus "+N". Models matching the active search float to the front
 * so a hit is visible without opening the run.
 */
export function RunModelsLine({
  run,
  rows,
  className,
}: {
  run: ProbeRunSummary;
  rows: CompactPreviewModelRow[];
  className?: string;
}) {
  const terms = useHistorySearchTerms();
  const ordered = useMemo(() => {
    if (terms.length === 0) return rows;
    const hit = (id: string) =>
      terms.some((alts) => alts.some((a) => id.toLowerCase().includes(a)));
    return [...rows].sort(
      (a, b) => Number(hit(b.modelId)) - Number(hit(a.modelId)),
    );
  }, [rows, terms]);

  if (rows.length === 0) return null;
  const shown = ordered.slice(0, rows.length === 1 ? 1 : 2);
  const rest = rows.length - shown.length;

  return (
    <div className={cn('flex min-w-0 items-center gap-1.5', className)}>
      <RunStatusIcon run={run} />
      <span className="min-w-0 truncate font-mono text-[11.5px] font-medium text-foreground/90">
        {shown.map((r, i) => (
          <Fragment key={`${r.modelId}-${i}`}>
            {i > 0 && <span className="text-muted-foreground/60">, </span>}
            <span
              className={cn(
                r.status === 'failed' &&
                  rows.length > 1 &&
                  'text-status-dead/90',
              )}
            >
              <Highlight text={r.modelId} />
            </span>
          </Fragment>
        ))}
      </span>
      {rest > 0 && (
        <span className="tabular shrink-0 rounded bg-foreground/[0.06] px-1 py-px font-mono text-[10px] font-medium text-muted-foreground">
          +{rest}
        </span>
      )}
    </div>
  );
}

/** The most frequent failure of the run, e.g. "触发频率限制 (429)" ×2. */
export function useRunErrorDigest(
  rows: CompactPreviewModelRow[],
): { label: string; count: number; failed: number } | null {
  const { t } = useTranslation();
  return useMemo(() => {
    const failed = rows.filter((r) => r.status === 'failed');
    if (failed.length === 0) return null;
    const tally = new Map<string, { label: string; count: number }>();
    for (const r of failed) {
      const label = r.errorCategory
        ? t(errorCategoryLabelKey(r.errorCategory))
        : r.httpStatus
          ? `HTTP ${r.httpStatus}`
          : t('history.runStatus.failed');
      const entry = tally.get(label) ?? { label, count: 0 };
      entry.count += 1;
      tally.set(label, entry);
    }
    const top = [...tally.values()].sort((a, b) => b.count - a.count)[0]!;
    return { ...top, failed: failed.length };
  }, [rows, t]);
}

export function RunErrorChip({
  digest,
  className,
}: {
  digest: { label: string; count: number; failed: number } | null;
  className?: string;
}) {
  if (!digest) return null;
  return (
    <span
      title={digest.label}
      className={cn(
        'inline-flex min-w-0 items-center gap-1 rounded-md bg-status-dead/10 px-1.5 py-px text-[10.5px] font-medium text-status-dead',
        className,
      )}
    >
      <span className="truncate">
        <Highlight text={digest.label} />
      </span>
      {digest.failed > 1 && (
        <span className="tabular shrink-0 font-mono text-[10px] opacity-80">
          ×{digest.failed}
        </span>
      )}
    </span>
  );
}

/**
 * Shown when the search matched something the row does not display (an
 * error message, the returned model, a preset name…), so a hit never looks
 * like a false positive.
 */
export function HiddenMatchHint({
  texts,
  className,
}: {
  texts: ReadonlyArray<string | null | undefined>;
  className?: string;
}) {
  const { t } = useTranslation();
  const terms = useHistorySearchTerms();
  if (terms.length === 0 || allTermsVisible(terms, texts)) return null;
  return (
    <div
      className={cn(
        'flex items-center gap-1 text-[10.5px] text-primary/85',
        className,
      )}
    >
      <SearchCheck className="h-3 w-3 shrink-0" aria-hidden />
      <span className="truncate">{t('history.matchHidden')}</span>
    </div>
  );
}

/** Everything a run row renders as text, for `HiddenMatchHint`. */
export function visibleRunTexts(
  run: ProbeRunSummary,
  rows: CompactPreviewModelRow[],
  errorLabel: string | null,
): Array<string | null> {
  return [
    run.host,
    run.keyMasked,
    run.vendorHint,
    errorLabel,
    ...rows.map((r) => r.modelId),
    ...rows.map((r) => r.errorCategory),
    ...rows.map((r) => (r.httpStatus ? String(r.httpStatus) : null)),
  ];
}

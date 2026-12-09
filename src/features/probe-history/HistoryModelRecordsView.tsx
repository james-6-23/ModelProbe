import { AlertTriangle, CheckCircle2, Repeat2, XCircle } from 'lucide-react';
import { ModelBrandIcon } from '@/components/ModelBrandIcon';
import {
  formatLatencyMs,
  protocolShortLabelKey,
} from '@/features/endpoint-lab/types';
import { useTranslation } from '@/lib/i18n';
import type { ModelProbeRecord } from '@/lib/ipc/types';
import { cn, formatClock } from '@/lib/utils';
import {
  cacheHint,
  fmtCacheSubLine,
  ResultTokensLabel,
} from './HistoryRunDetail';

/**
 * The history "model view": a flat ledger of every per-model verification
 * record across runs (newest run first), the model-centric companion to the
 * site-centric run lists. Rows drill into the owning run.
 *
 * Column responsiveness lives in `.history-models-grid` (index.css): the
 * site / protocol / time / tok·s / tokens columns collapse on narrow panes.
 */
export function HistoryModelRecordsView({
  records,
  onSelectRun,
}: {
  records: ModelProbeRecord[];
  onSelectRun: (runId: string) => void;
}) {
  const { t, i18n } = useTranslation();

  return (
    <div className="overflow-hidden rounded-xl border border-border/55 bg-card/40">
      <div className="history-models-grid border-b border-border/60 bg-[hsl(var(--surface-subtle))] py-1.5 text-[10.5px] font-medium text-muted-foreground">
        <span>{t('history.detail.colModel')}</span>
        <span className="history-models-col-site">
          {t('history.table.host')}
        </span>
        <span className="history-models-col-protocol">
          {t('history.models.colProtocol')}
        </span>
        <span className="history-models-col-time">
          {t('history.table.time')}
        </span>
        <span>{t('history.detail.colStatus')}</span>
        <span className="history-models-col-tps text-right">
          {t('history.detail.colTps')}
        </span>
        <span className="history-models-col-tokens text-right">
          {t('history.detail.colTokens')}
        </span>
        <span className="text-right">{t('history.detail.colTtft')}</span>
        <span className="text-right">{t('history.detail.colTotal')}</span>
      </div>

      <ul className="[&>li+li]:border-t [&>li+li]:border-border/50">
        {records.map((rec) => {
          const result = rec.result;
          const passed = result.status === 'passed';
          const cacheRead = result.cacheReadTokens ?? 0;
          const cacheWrite = result.cacheCreationTokens ?? 0;
          const created = new Date(rec.createdAt);
          const dateShort = created.toLocaleDateString(i18n.language, {
            month: 'numeric',
            day: 'numeric',
          });
          return (
            <li key={`${rec.runId}:${rec.createdAt}:${result.modelId}`}>
              <button
                type="button"
                onClick={() => onSelectRun(rec.runId)}
                title={t('history.models.drillHint', { host: rec.host })}
                className="history-models-grid w-full py-2 text-left transition-colors hover:bg-foreground/[0.035] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
              >
                {/* Model: status icon, brand icon, id + anomaly badges */}
                <span className="flex min-w-0 items-center gap-1.5">
                  {passed ? (
                    <CheckCircle2
                      className="h-3.5 w-3.5 shrink-0 text-status-active"
                      aria-label={t('lab.models.passed')}
                    />
                  ) : (
                    <XCircle
                      className="h-3.5 w-3.5 shrink-0 text-status-dead"
                      aria-label={t('lab.models.failed')}
                    />
                  )}
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-border/55 bg-background/70">
                    <ModelBrandIcon modelId={result.modelId} size={11} />
                  </span>
                  <code className="truncate font-mono text-[11.5px] font-medium text-foreground">
                    {result.modelId}
                  </code>
                  {result.modelMismatch && (
                    <AlertTriangle
                      className="h-3 w-3 shrink-0 text-status-cooling"
                      aria-label={t('history.detail.mismatchBadge')}
                    />
                  )}
                  {result.repetitionWarning && (
                    <Repeat2
                      className="h-3 w-3 shrink-0 text-status-cooling"
                      aria-label={t('lab.models.repetitionWarning')}
                    />
                  )}
                </span>

                {/* Site */}
                <span
                  className="history-models-col-site min-w-0 truncate text-[11px] text-muted-foreground"
                  title={rec.baseUrl}
                >
                  {rec.host}
                </span>

                {/* Protocol */}
                <span className="history-models-col-protocol truncate text-[11px] text-muted-foreground">
                  {t(protocolShortLabelKey(rec.protocol))}
                </span>

                {/* Time */}
                <span className="history-models-col-time tabular truncate text-right font-mono text-[10.5px] text-muted-foreground">
                  {dateShort} {formatClock(rec.createdAt).slice(0, 5)}
                </span>

                {/* Status */}
                <span
                  className={cn(
                    'truncate text-[11px]',
                    passed ? 'text-status-active' : 'text-status-dead',
                  )}
                >
                  {passed
                    ? t('lab.models.passed')
                    : result.httpStatus !== null
                      ? String(result.httpStatus)
                      : t('lab.models.failed')}
                </span>

                {/* Throughput */}
                <span className="history-models-col-tps tabular text-right font-mono text-[11px] text-muted-foreground">
                  {result.tokensPerSec !== null
                    ? result.tokensPerSec.toFixed(1)
                    : '—'}
                </span>

                {/* Tokens + cache-hit sub-line */}
                <span className="history-models-col-tokens tabular text-right font-mono text-[11px] text-foreground/90">
                  <span className="block leading-tight">
                    <ResultTokensLabel result={result} />
                  </span>
                  {(cacheRead > 0 || cacheWrite > 0) && (
                    <span
                      className="block text-[10px] leading-tight text-status-active"
                      title={cacheHint(cacheRead, cacheWrite, t)}
                    >
                      {fmtCacheSubLine(cacheRead, cacheWrite)}
                    </span>
                  )}
                </span>

                {/* Latency */}
                <span className="tabular text-right font-mono text-[11px] text-muted-foreground">
                  {formatLatencyMs(result.ttftMs)}
                </span>
                <span className="tabular text-right font-mono text-[11px] text-muted-foreground">
                  {formatLatencyMs(result.totalMs)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

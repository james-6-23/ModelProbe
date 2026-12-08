import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Claude, DeepSeek, Gemini, Ollama, OpenAI } from '@lobehub/icons';
import { AlertTriangle, CheckCircle2, Cpu, XCircle } from 'lucide-react';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { useProbeRunDetail } from '@/hooks/useIpc';
import type {
  ProbeErrorCategory,
  ProbeModelResult,
  ProbeRunSummary,
} from '@/lib/ipc/types';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { VendorIcon } from '@/features/endpoint-lab/ProviderBrandIcon';
import {
  errorCategoryLabelKey,
  formatLatencyMs,
} from '@/features/endpoint-lab/types';

export interface CompactPreviewModelRow {
  modelId: string;
  status: ProbeModelResult['status'] | null;
  ttftMs: number | null;
  totalMs: number | null;
  tokensPerSec: number | null;
  modelMismatch: boolean;
  returnedModel: string | null;
  httpStatus: number | null;
  errorCategory: ProbeErrorCategory | null;
}

export function ModelFamilyMiniIcon({
  modelId,
  size = 12,
}: {
  modelId: string;
  size?: number;
}) {
  const lower = modelId.toLowerCase();
  if (lower.includes('claude') || lower.includes('anthropic')) {
    return <Claude.Color size={size} />;
  }
  if (lower.includes('gemini') || lower.includes('gemma')) {
    return <Gemini.Color size={size} />;
  }
  if (lower.includes('deepseek')) {
    return <DeepSeek.Color size={size} />;
  }
  if (
    lower.includes('gpt') ||
    lower.includes('codex') ||
    /^o[134]/.test(lower)
  ) {
    return <OpenAI size={size} />;
  }
  if (lower.includes('qwen') || lower.includes('llama')) {
    return <Ollama size={size} />;
  }
  return (
    <Cpu
      style={{ width: size, height: size }}
      className="shrink-0 text-muted-foreground"
      aria-hidden
    />
  );
}

export function parseCompactSummaryModels(
  summaryJson: string,
): CompactPreviewModelRow[] {
  if (!summaryJson) return [];
  try {
    const doc = JSON.parse(summaryJson) as {
      models?: unknown;
      results?: Array<Record<string, unknown>>;
    };
    if (Array.isArray(doc.results) && doc.results.length > 0) {
      const rows: CompactPreviewModelRow[] = [];
      for (const item of doc.results) {
        if (!item || typeof item.modelId !== 'string') continue;
        const status =
          item.status === 'passed' || item.status === 'failed'
            ? item.status
            : null;
        rows.push({
          modelId: item.modelId,
          status,
          ttftMs: typeof item.ttftMs === 'number' ? item.ttftMs : null,
          totalMs: typeof item.totalMs === 'number' ? item.totalMs : null,
          tokensPerSec:
            typeof item.tokensPerSec === 'number' ? item.tokensPerSec : null,
          modelMismatch: Boolean(item.modelMismatch),
          returnedModel:
            typeof item.returnedModel === 'string' ? item.returnedModel : null,
          httpStatus:
            typeof item.httpStatus === 'number' ? item.httpStatus : null,
          errorCategory:
            typeof item.errorCategory === 'string'
              ? (item.errorCategory as ProbeErrorCategory)
              : null,
        });
      }
      if (rows.length > 0) return rows;
    }
    if (Array.isArray(doc.models)) {
      return doc.models
        .filter(
          (m): m is string => typeof m === 'string' && m.trim().length > 0,
        )
        .map((modelId) => ({
          modelId,
          status: null,
          ttftMs: null,
          totalMs: null,
          tokensPerSec: null,
          modelMismatch: false,
          returnedModel: null,
          httpStatus: null,
          errorCategory: null,
        }));
    }
  } catch {
    /* ignore malformed legacy summaryJson */
  }
  return [];
}

const MAX_PREVIEW_ROWS = 10;

export function HistoryRunModelsHoverCard({
  run,
  side = 'right',
  align = 'start',
  isLatestHostHint = false,
  children,
}: {
  run: ProbeRunSummary;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  isLatestHostHint?: boolean;
  children: React.ReactElement;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearTimers = () => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  useEffect(() => clearTimers, []);

  const handlePointerEnter = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (open) return;
    openTimerRef.current = window.setTimeout(() => {
      setOpen(true);
    }, 150);
  };

  const handlePointerLeave = () => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
    }, 90);
  };

  const compactRows = useMemo(
    () => parseCompactSummaryModels(run.summaryJson),
    [run.summaryJson],
  );

  // Hydrate full per-model outcomes on hover if summaryJson lacked status/mismatch details
  const needsDetailHydration =
    open &&
    run.hasDetails &&
    (compactRows.length === 0 ||
      compactRows.some((r) => r.status === null) ||
      (run.modelsMismatch > 0 && !compactRows.some((r) => r.modelMismatch)));
  const detailQuery = useProbeRunDetail(needsDetailHydration ? run.id : null);

  const rows: CompactPreviewModelRow[] = useMemo(() => {
    if (detailQuery.data?.results && detailQuery.data.results.length > 0) {
      return detailQuery.data.results.map((r) => ({
        modelId: r.modelId,
        status: r.status,
        ttftMs: r.ttftMs,
        totalMs: r.totalMs,
        tokensPerSec: r.tokensPerSec,
        modelMismatch: r.modelMismatch,
        returnedModel: r.returnedModel,
        httpStatus: r.httpStatus,
        errorCategory: r.errorCategory,
      }));
    }
    return compactRows;
  }, [detailQuery.data, compactRows]);

  const shownRows = rows.slice(0, MAX_PREVIEW_ROWS);
  const extraCount = Math.max(0, rows.length - shownRows.length);
  const allOk = run.modelsTotal > 0 && run.modelsFailed === 0;
  const allFail = run.modelsTotal > 0 && run.modelsPassed === 0;

  return (
    <Tooltip open={open} disableHoverableContent>
      <TooltipTrigger
        asChild
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent
        side={side}
        align={align}
        sideOffset={8}
        data-testid="history-channel-models-preview"
        className="w-[332px] max-w-[90vw] overflow-hidden rounded-xl border border-border/80 bg-popover/[0.96] p-0 text-popover-foreground shadow-[0_18px_42px_-12px_rgba(0,0,0,0.36)] backdrop-blur-xl dark:border-white/[0.12] dark:bg-[#191D24]/[0.95]"
      >
        {/* Header: Channel Host + Base URL + Pass Summary */}
        <div className="flex items-center justify-between gap-2 border-b border-border/55 bg-foreground/[0.025] px-3 py-2 dark:bg-white/[0.03]">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background/85">
              <VendorIcon
                vendorHint={run.vendorHint}
                baseUrl={run.baseUrl}
                size={13}
              />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-[12px] font-semibold tracking-tight text-foreground">
                  {run.host}
                </span>
                {isLatestHostHint && (
                  <span className="shrink-0 rounded bg-foreground/[0.07] px-1 py-px text-[9.5px] font-medium text-muted-foreground">
                    {t('history.hoverPreview.latestRunHint')}
                  </span>
                )}
              </div>
              <div className="truncate font-mono text-[10px] text-muted-foreground">
                {run.baseUrl}
              </div>
            </div>
          </div>

          <span
            className={cn(
              'tabular shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-semibold',
              allOk
                ? 'border-status-active/30 bg-status-active/12 text-status-active'
                : allFail
                  ? 'border-status-dead/30 bg-status-dead/12 text-status-dead'
                  : 'border-border/70 bg-foreground/[0.06] text-foreground/90',
            )}
          >
            {t('history.hoverPreview.passedCount', {
              passed: run.modelsPassed,
              total: run.modelsTotal,
            })}
          </span>
        </div>

        {/* Tested Models & Corresponding Outcomes */}
        {shownRows.length === 0 ? (
          <div className="px-3 py-3 text-center text-[11px] text-muted-foreground">
            {t('history.hoverPreview.noModels')}
          </div>
        ) : (
          <ul className="divide-y divide-border/40 py-0.5">
            {shownRows.map((item) => {
              const passed = item.status === 'passed';
              const failed = item.status === 'failed';
              return (
                <li
                  key={item.modelId}
                  className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11px]"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    {passed ? (
                      item.modelMismatch ? (
                        <AlertTriangle
                          className="h-3.5 w-3.5 shrink-0 text-status-cooling"
                          aria-hidden
                        />
                      ) : (
                        <CheckCircle2
                          className="h-3.5 w-3.5 shrink-0 text-status-active"
                          aria-hidden
                        />
                      )
                    ) : failed ? (
                      <XCircle
                        className="h-3.5 w-3.5 shrink-0 text-status-dead"
                        aria-hidden
                      />
                    ) : (
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/45" />
                    )}
                    <ModelFamilyMiniIcon modelId={item.modelId} size={12} />
                    <code className="truncate font-mono text-[11px] font-medium text-foreground">
                      {item.modelId}
                    </code>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10px]">
                    {passed ? (
                      item.modelMismatch && item.returnedModel ? (
                        <span className="max-w-[130px] truncate rounded border border-status-cooling/30 bg-status-cooling/12 px-1.5 py-px font-sans text-[10px] font-medium text-status-cooling">
                          {t('lab.models.returnedModelMismatch', {
                            model: item.returnedModel,
                          })}
                        </span>
                      ) : (
                        <>
                          {item.ttftMs !== null && (
                            <span className="tabular text-muted-foreground">
                              {formatLatencyMs(item.ttftMs)}
                            </span>
                          )}
                          {item.tokensPerSec !== null && (
                            <span className="tabular text-foreground/80">
                              {item.tokensPerSec.toFixed(1)} tok/s
                            </span>
                          )}
                          <span className="rounded bg-status-active/12 px-1.5 py-px font-sans text-[10px] font-medium text-status-active">
                            {t('lab.models.passed')}
                          </span>
                        </>
                      )
                    ) : failed ? (
                      <span className="max-w-[145px] truncate rounded bg-status-dead/12 px-1.5 py-px font-sans text-[10px] font-medium text-status-dead">
                        {item.httpStatus ? `${item.httpStatus} · ` : ''}
                        {item.errorCategory
                          ? t(errorCategoryLabelKey(item.errorCategory))
                          : t('lab.models.failed')}
                      </span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {extraCount > 0 && (
          <div className="border-t border-border/45 bg-foreground/[0.02] px-3 py-1 text-center text-[10.5px] text-muted-foreground">
            {t('history.hoverPreview.moreModels', { count: extraCount })}
          </div>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

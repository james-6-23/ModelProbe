import Claude from '@lobehub/icons/es/Claude/components/Color';
import Gemini from '@lobehub/icons/es/Gemini/components/Color';
import OpenAI from '@lobehub/icons/es/OpenAI/components/Mono';
import { Sparkles, Zap } from 'lucide-react';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import type {
  ProtocolDetection,
  ProtocolDetectionStatus,
  ProtocolKind,
} from '@/lib/ipc/types';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import {
  PROTOCOL_ORDER,
  protocolShortLabelKey,
  type ProtocolSelection,
} from './types';

interface ProtocolStripProps {
  selected: ProtocolSelection;
  perModel?: boolean;
  effectiveProtocol: ProtocolKind;
  detections: ProtocolDetection[];
  onSelect: (next: ProtocolSelection) => void;
  autoTestTop3: boolean;
  onAutoTestTop3Change: (next: boolean) => void;
}

function ProtocolIcon({ protocol }: { protocol: ProtocolKind }) {
  switch (protocol) {
    case 'openaiChat':
    case 'openaiResponses':
      return <OpenAI size={13} />;
    case 'anthropicMessages':
      return <Claude size={13} />;
    case 'geminiNative':
      return <Gemini size={13} />;
  }
}

function statusDotClass(status: ProtocolDetectionStatus): string {
  switch (status) {
    case 'verified':
      return 'bg-status-active shadow-[0_0_7px_hsl(var(--status-active)/0.65)]';
    case 'partial':
      return 'bg-status-cooling';
    case 'unsupported':
      return 'bg-status-dead/80';
    case 'untested':
      return 'bg-muted-foreground/40';
  }
}

function resolveStatusLabelKey(info: ProtocolDetection | undefined): string {
  if (!info) return 'lab.protocol.status.untested';
  if (
    info.status === 'partial' &&
    info.detail &&
    /(401|403|auth|key|unauthorized)/i.test(info.detail)
  ) {
    return 'lab.protocol.status.authRequired';
  }
  return `lab.protocol.status.${info.status}`;
}

function endpointPathTail(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.pathname || '/';
  } catch {
    return url;
  }
}

export function ProtocolStrip({
  selected,
  perModel,
  effectiveProtocol,
  detections,
  onSelect,
  autoTestTop3,
  onAutoTestTop3Change,
}: ProtocolStripProps) {
  const { t } = useTranslation();
  const byProtocol = new Map(detections.map((d) => [d.protocol, d]));
  const activeInfo = byProtocol.get(effectiveProtocol);
  const activeStatus: ProtocolDetectionStatus =
    activeInfo?.status ?? 'untested';

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-foreground/[0.015] px-4 py-1.5">
      <div
        role="tablist"
        aria-label={t('lab.protocol.aria')}
        className="seg-track max-w-full overflow-x-auto"
      >
        <button
          type="button"
          role="tab"
          aria-selected={selected === 'auto'}
          data-active={selected === 'auto'}
          onClick={() => onSelect('auto')}
          className="seg-item shrink-0"
        >
          <Sparkles className="h-3 w-3 text-primary" aria-hidden />
          <span>{t('lab.protocol.auto')}</span>
          {selected === 'auto' && (
            <span className="rounded bg-primary/15 px-1.5 py-px font-mono text-[10px] font-medium text-primary">
              {perModel
                ? t('lab.protocol.perModel')
                : t(protocolShortLabelKey(effectiveProtocol))}
            </span>
          )}
        </button>

        {PROTOCOL_ORDER.map((protocol) => {
          const active = selected === protocol;
          const info = byProtocol.get(protocol);
          const status: ProtocolDetectionStatus = info?.status ?? 'untested';
          const statusLabel = t(resolveStatusLabelKey(info));
          const btn = (
            <button
              type="button"
              role="tab"
              aria-selected={active}
              data-active={active}
              onClick={() => onSelect(protocol)}
              className="seg-item shrink-0"
            >
              <ProtocolIcon protocol={protocol} />
              <span>{t(protocolShortLabelKey(protocol))}</span>
              <span
                aria-label={statusLabel}
                className={cn(
                  'h-1.5 w-1.5 shrink-0 rounded-full',
                  statusDotClass(status),
                )}
              />
            </button>
          );

          if (!info) return <span key={protocol}>{btn}</span>;
          return (
            <Tooltip key={protocol}>
              <TooltipTrigger asChild>{btn}</TooltipTrigger>
              <TooltipContent side="bottom" className="max-w-xs space-y-0.5">
                <div className="font-medium">
                  {t(protocolShortLabelKey(protocol))} · {statusLabel}
                </div>
                <div className="break-all font-mono text-[10.5px] opacity-85">
                  {info.endpointUrl}
                </div>
                {info.detail && (
                  <div className="text-[11px] opacity-80">{info.detail}</div>
                )}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>

      {/* Right side: live status readout for active protocol + compact auto-test pill */}
      <div className="flex min-w-0 items-center gap-2">
        {activeInfo && (
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="hidden min-w-0 items-center gap-1.5 rounded-md border border-border bg-[hsl(var(--surface-subtle))] px-2 py-1 text-[11px] text-muted-foreground lg:inline-flex">
                <span
                  className={cn(
                    'h-1.5 w-1.5 shrink-0 rounded-full',
                    statusDotClass(activeStatus),
                  )}
                />
                <span className="shrink-0 font-medium text-foreground/85">
                  {t(resolveStatusLabelKey(activeInfo))}
                </span>
                <span className="max-w-[170px] truncate font-mono text-[10.5px] text-muted-foreground/80">
                  {endpointPathTail(activeInfo.endpointUrl)}
                </span>
              </div>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-sm space-y-0.5">
              <div className="break-all font-mono text-[10.5px]">
                {activeInfo.endpointUrl}
              </div>
              {activeInfo.detail && (
                <div className="text-[11px] opacity-80">
                  {activeInfo.detail}
                </div>
              )}
            </TooltipContent>
          </Tooltip>
        )}

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              role="switch"
              aria-checked={autoTestTop3}
              aria-label={t('lab.paste.autoTestTop3')}
              onClick={() => onAutoTestTop3Change(!autoTestTop3)}
              className={cn(
                'inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                autoTestTop3
                  ? 'border-primary/40 bg-primary/12 text-primary'
                  : 'border-border bg-card text-muted-foreground hover:border-foreground/20 hover:text-foreground',
              )}
            >
              <Zap
                className={cn(
                  'h-3 w-3',
                  autoTestTop3 ? 'fill-current text-primary' : 'opacity-70',
                )}
                aria-hidden
              />
              <span>{t('lab.paste.autoTestShort')}</span>
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="max-w-xs">
            {t('lab.paste.autoTestHelp')}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}

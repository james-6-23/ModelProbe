import { AlertTriangle, Gauge } from 'lucide-react';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import type { Language } from '@/lib/ipc/types';
import { useTranslation } from '@/lib/i18n';
import {
  formatProviderTierCompactLabel,
  formatProviderTierFullLabel,
  formatProviderTierTitle,
  formatRateLimitInteger,
  providerTierBadgeClass,
  type ProviderTierInfo,
} from '@/lib/tester/providerTier';
import { cn } from '@/lib/utils';

export interface ProviderTierBadgeProps {
  info: ProviderTierInfo;
  size?: 'sm' | 'md';
  className?: string;
}

export function ProviderTierBadge({
  info,
  size = 'md',
  className,
}: ProviderTierBadgeProps) {
  const { t, i18n } = useTranslation();
  const lang: Language =
    i18n.language === 'zh-CN' || i18n.language.startsWith('zh')
      ? 'zh-CN'
      : 'en';

  const title = formatProviderTierTitle(info.provider, lang);
  const compactLabel = formatProviderTierCompactLabel(info.tier, lang);
  const fullLabel = formatProviderTierFullLabel(info.tier, lang);

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid="provider-tier-badge"
          data-provider={info.provider}
          className={cn(
            'tabular inline-flex shrink-0 items-center gap-1 font-mono font-medium',
            size === 'sm'
              ? 'rounded-md border px-1.5 py-px text-[10px] leading-tight'
              : 'h-8 rounded-md border px-2.5 text-[11.5px]',
            providerTierBadgeClass(info.tier),
            className,
          )}
        >
          <Gauge
            className={cn(
              size === 'sm' ? 'h-2.5 w-2.5' : 'h-3.5 w-3.5',
              'shrink-0',
            )}
            aria-hidden
          />
          <span>{compactLabel}</span>
          {info.warning && (
            <AlertTriangle
              className={cn(
                size === 'sm' ? 'h-2.5 w-2.5' : 'h-3 w-3',
                'shrink-0 text-status-cooling',
              )}
              aria-hidden
            />
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        className="max-w-xs space-y-1 text-[11.5px]"
      >
        <div className="font-semibold">
          {title}: {fullLabel}
        </div>
        {info.provider === 'anthropic' &&
          info.rpm !== null &&
          info.itpm !== null &&
          info.otpm !== null && (
            <div className="space-y-0.5 font-mono text-[10.5px] opacity-90">
              <div>
                RPM: {formatRateLimitInteger(info.rpm)}{' '}
                {t('lab.providerTier.rpmUnit')}
              </div>
              <div>
                ITPM: {formatRateLimitInteger(info.itpm)}{' '}
                {t('lab.providerTier.itpmUnit')}
              </div>
              <div>
                OTPM: {formatRateLimitInteger(info.otpm)}{' '}
                {t('lab.providerTier.otpmUnit')}
              </div>
            </div>
          )}
        {info.provider === 'openai' &&
          info.rpm !== null &&
          info.tpm !== null && (
            <div className="space-y-0.5 font-mono text-[10.5px] opacity-90">
              <div>
                RPM: {formatRateLimitInteger(info.rpm)}{' '}
                {t('lab.providerTier.rpmUnit')}
              </div>
              <div>
                TPM: {formatRateLimitInteger(info.tpm)}{' '}
                {t('lab.providerTier.tpmUnit')}
              </div>
            </div>
          )}
        <div className="font-mono text-[10.5px] opacity-75">
          {t('lab.providerTier.basedOnModel', { model: info.modelId })}
          {info.httpStatus !== null ? ` · HTTP ${info.httpStatus}` : ''}
        </div>
        {info.warning === 'quotaExhausted' && (
          <div className="text-[11px] text-status-cooling">
            {t('lab.providerTier.warningQuotaExhausted')}
          </div>
        )}
        {info.warning === 'spendLimitExceeded' && (
          <div className="text-[11px] text-status-cooling">
            {t('lab.providerTier.warningSpendLimit')}
          </div>
        )}
        {info.warning === 'spendCapReached' && (
          <div className="text-[11px] text-status-cooling">
            {t('lab.providerTier.warningSpendCap')}
          </div>
        )}
        {info.warning === 'rateLimited' && (
          <div className="text-[11px] text-status-cooling">
            {info.retryAfter
              ? t('lab.providerTier.warningRateLimitedWithRetry', {
                  seconds: info.retryAfter,
                })
              : t('lab.providerTier.warningRateLimited')}
          </div>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

import { useState } from 'react';
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  Code2,
  Copy,
  FileText,
  KeyRound,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import type { ClientSnippetTarget } from '@/lib/tester/clientSnippets';
import type { ReportFormat } from '@/lib/tester/report';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';

interface LabActionBarProps {
  passedCount: number;
  failedCount: number;
  totalModels: number;

  reportFormat: ReportFormat;
  onReportFormatChange: (fmt: ReportFormat) => void;
  includeFullKey: boolean;
  onIncludeFullKeyChange: (next: boolean) => void;
  testedOnly: boolean;
  onTestedOnlyChange: (next: boolean) => void;
  onCopyReport: () => void;

  defaultPresetLabel: string;
  savingPreset: boolean;
  onSavePreset: (label: string) => void;

  onCopyClientConfig: (target: ClientSnippetTarget) => void;
  hasAnyKey?: boolean;
  onCopyFullKey?: () => void;
}

export function LabActionBar({
  passedCount,
  failedCount,
  totalModels,
  reportFormat,
  onReportFormatChange,
  includeFullKey,
  onIncludeFullKeyChange,
  testedOnly,
  onTestedOnlyChange,
  onCopyReport,
  defaultPresetLabel,
  savingPreset,
  onSavePreset,
  onCopyClientConfig,
  hasAnyKey = false,
  onCopyFullKey,
}: LabActionBarProps) {
  const { t } = useTranslation();
  const [presetFormOpen, setPresetFormOpen] = useState(false);
  const [presetName, setPresetName] = useState('');

  const canCopyReport = totalModels > 0;

  const openPresetForm = () => {
    setPresetName(defaultPresetLabel);
    setPresetFormOpen(true);
  };

  return (
    <div className="glass-surface flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/60 px-4 py-2">
      <div className="tabular flex items-center gap-3 font-mono text-[11.5px] text-muted-foreground">
        <span>{t('lab.actionBar.modelsCount', { count: totalModels })}</span>
        {passedCount > 0 && (
          <span className="inline-flex items-center gap-1.5 font-medium text-status-active">
            <span className="h-1.5 w-1.5 rounded-full bg-status-active" />
            {passedCount}
          </span>
        )}
        {failedCount > 0 && (
          <span className="inline-flex items-center gap-1.5 font-medium text-status-dead">
            <span className="h-1.5 w-1.5 rounded-full bg-status-dead" />
            {failedCount}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {/* Copy Report split button */}
        <div
          className={cn(
            'inline-flex items-center overflow-hidden rounded-md border transition-colors',
            canCopyReport
              ? 'border-primary/40 bg-primary text-primary-foreground shadow-soft'
              : 'border-border bg-muted text-muted-foreground opacity-60',
          )}
        >
          <button
            type="button"
            disabled={!canCopyReport}
            onClick={onCopyReport}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 px-2.5 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              canCopyReport ? 'hover:bg-white/10' : 'cursor-not-allowed',
            )}
          >
            <FileText className="h-3.5 w-3.5" />
            <span>{t('lab.actionBar.copyReport')}</span>
          </button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                disabled={!canCopyReport}
                aria-label={t('lab.actionBar.reportOptionsAria')}
                className={cn(
                  'inline-flex h-7 items-center border-l px-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  canCopyReport
                    ? 'border-white/20 hover:bg-white/15'
                    : 'cursor-not-allowed border-border/50',
                )}
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top" className="w-56">
              <DropdownMenuItem
                onSelect={(e) => {
                  e.preventDefault();
                  onReportFormatChange('telegram');
                }}
                className="justify-between text-[12px]"
              >
                <span>{t('lab.actionBar.formatTelegram')}</span>
                {reportFormat === 'telegram' && (
                  <Check className="h-3.5 w-3.5 text-primary" />
                )}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={(e) => {
                  e.preventDefault();
                  onReportFormatChange('markdown');
                }}
                className="justify-between text-[12px]"
              >
                <span>{t('lab.actionBar.formatMarkdown')}</span>
                {reportFormat === 'markdown' && (
                  <Check className="h-3.5 w-3.5 text-primary" />
                )}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={(e) => {
                  e.preventDefault();
                  onIncludeFullKeyChange(!includeFullKey);
                }}
                className="justify-between text-[12px]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5 text-muted-foreground" />
                  {includeFullKey
                    ? t('lab.actionBar.fullKeyOn')
                    : t('lab.actionBar.maskedKeyDefault')}
                </span>
                {includeFullKey && (
                  <Check className="h-3.5 w-3.5 text-status-cooling" />
                )}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={(e) => {
                  e.preventDefault();
                  onTestedOnlyChange(!testedOnly);
                }}
                className="justify-between text-[12px]"
              >
                <span>{t('lab.actionBar.testedOnly')}</span>
                {testedOnly && <Check className="h-3.5 w-3.5 text-primary" />}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* Save Preset inline form or trigger */}
        {presetFormOpen ? (
          <form
            className="flex items-center gap-1 rounded-md border border-border bg-background py-0.5 pl-2 pr-1"
            onSubmit={(e) => {
              e.preventDefault();
              onSavePreset(presetName.trim() || defaultPresetLabel);
              setPresetFormOpen(false);
            }}
          >
            <Input
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              placeholder={t('lab.actionBar.presetLabelPlaceholder')}
              aria-label={t('lab.actionBar.presetLabelPlaceholder')}
              className="h-6 w-36 border-0 bg-transparent px-1 text-[11.5px] shadow-none focus-visible:ring-0"
              autoFocus
            />
            <Button
              type="submit"
              size="xs"
              disabled={savingPreset}
              className="h-6 px-2 text-[11px]"
            >
              {savingPreset ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                t('common.save')
              )}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setPresetFormOpen(false)}
              className="h-6 px-2 text-[11px]"
            >
              {t('common.cancel')}
            </Button>
          </form>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-[12px]"
            onClick={openPresetForm}
          >
            <BookmarkPlus className="h-3.5 w-3.5" />
            <span>{t('lab.actionBar.savePreset')}</span>
          </Button>
        )}

        {/* Copy Config dropdown */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-[12px]"
            >
              <Code2 className="h-3.5 w-3.5" />
              <span>{t('lab.actionBar.copyConfig')}</span>
              <ChevronDown className="h-3 w-3 opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top" className="w-52">
            {hasAnyKey && onCopyFullKey && (
              <>
                <DropdownMenuItem
                  onSelect={() => onCopyFullKey()}
                  className="gap-2 text-[12px] font-medium text-primary"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  {t('keyCopy.copyFullKey')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem
              onSelect={() => onCopyClientConfig('claudeCode')}
              className="gap-2 text-[12px]"
            >
              <Copy className="h-3.5 w-3.5 text-muted-foreground" />
              Claude Code (.env)
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => onCopyClientConfig('openaiCodex')}
              className="gap-2 text-[12px]"
            >
              <Copy className="h-3.5 w-3.5 text-muted-foreground" />
              OpenAI / Codex (.env)
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => onCopyClientConfig('cherryStudio')}
              className="gap-2 text-[12px]"
            >
              <Copy className="h-3.5 w-3.5 text-muted-foreground" />
              Cherry Studio (JSON)
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => onCopyClientConfig('curl')}
              className="gap-2 text-[12px]"
            >
              <Copy className="h-3.5 w-3.5 text-muted-foreground" />
              cURL
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

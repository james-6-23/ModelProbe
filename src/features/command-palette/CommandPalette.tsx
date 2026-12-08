import { useEffect, useMemo, useState } from 'react';
import {
  ClipboardPaste,
  DownloadCloud,
  FlaskConical,
  History,
  Languages,
  Moon,
  Search,
  Settings2,
  Sun,
  Zap,
} from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useUpdateSettings } from '@/hooks/useIpc';
import { useTheme } from '@/hooks/useTheme';
import { setLanguage, useTranslation } from '@/lib/i18n';
import {
  extractHost,
  isLocalEndpointUrl,
  parseEndpointInput,
} from '@/lib/tester/parser';
import { checkForAppUpdates } from '@/lib/updater';
import { useWorkbench, type ScreenId } from '@/stores/workbenchStore';
import { cn } from '@/lib/utils';

interface CommandItem {
  id: string;
  group: 'quickTest' | 'nav' | 'actions';
  label: string;
  subtitle?: string;
  shortcut?: string;
  keywords: string;
  icon: React.ReactNode;
  squircleClass: string;
  run: () => void;
}

export function CommandPalette() {
  const { t, i18n } = useTranslation();
  const wb = useWorkbench('commandPaletteOpen');
  const updateSettings = useUpdateSettings();
  const [theme, toggleTheme] = useTheme();

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    if (wb.commandPaletteOpen) {
      setQuery('');
      setSelectedIndex(0);
    }
  }, [wb.commandPaletteOpen]);

  const items = useMemo<CommandItem[]>(() => {
    const close = () => wb.setCommandPaletteOpen(false);
    const navItems: Array<{
      id: ScreenId;
      icon: React.ReactNode;
      squircleClass: string;
      shortcut: string;
    }> = [
      {
        id: 'lab',
        icon: <FlaskConical className="h-3.5 w-3.5 text-white" />,
        squircleClass: 'bg-gradient-to-b from-[#3B9EFF] to-[#126DFF]',
        shortcut: '⌘1',
      },
      {
        id: 'history',
        icon: <History className="h-3.5 w-3.5 text-white" />,
        squircleClass: 'bg-gradient-to-b from-[#34D399] to-[#0D9488]',
        shortcut: '⌘2',
      },
      {
        id: 'settings',
        icon: <Settings2 className="h-3.5 w-3.5 text-white" />,
        squircleClass: 'bg-gradient-to-b from-[#7C8594] to-[#48505E]',
        shortcut: '⌘3',
      },
    ];

    const rawTrimmed = query.trim();
    const directPasteItem: CommandItem[] = [];
    if (rawTrimmed.length > 0) {
      const parsed = parseEndpointInput(rawTrimmed);
      const host = extractHost(parsed.baseUrl);
      if (
        parsed.baseUrl &&
        host &&
        (parsed.apiKeys.length > 0 || isLocalEndpointUrl(parsed.baseUrl))
      ) {
        directPasteItem.push({
          id: 'lab:direct-paste',
          group: 'quickTest',
          label: t('workbench.command.quickTestDirect', { host }),
          subtitle:
            parsed.apiKeys.length > 0
              ? `${parsed.vendorHint ? `${parsed.vendorHint} · ` : ''}${t('workbench.command.keyCount', { count: parsed.apiKeys.length })}`
              : (parsed.vendorHint ?? parsed.baseUrl),
          keywords: rawTrimmed,
          icon: <Zap className="h-3.5 w-3.5 text-white" />,
          squircleClass: 'bg-gradient-to-b from-[#FF6B6B] to-[#E11D48]',
          run: () => {
            wb.openLabWithAction({ kind: 'pasteText', text: rawTrimmed });
            close();
          },
        });
      } else if (parsed.apiKeys.length > 0) {
        directPasteItem.push({
          id: 'lab:direct-paste-key',
          group: 'quickTest',
          label: t('workbench.command.quickTestKeyOnly'),
          subtitle: t('workbench.command.keyCount', {
            count: parsed.apiKeys.length,
          }),
          keywords: rawTrimmed,
          icon: <Zap className="h-3.5 w-3.5 text-white" />,
          squircleClass: 'bg-gradient-to-b from-[#FF6B6B] to-[#E11D48]',
          run: () => {
            wb.openLabWithAction({ kind: 'pasteText', text: rawTrimmed });
            close();
          },
        });
      }
    }

    const list: CommandItem[] = [
      ...directPasteItem,
      ...navItems.map((n) => ({
        id: `nav:${n.id}`,
        group: 'nav' as const,
        label: t(`app.nav.${n.id}`),
        shortcut: n.shortcut,
        keywords: `${n.id} ${t(`app.nav.${n.id}`)} ${n.id === 'lab' ? 'endpoint lab tester 验真 测活' : n.id === 'history' ? 'probe history records 验真历史 记录' : ''}`,
        icon: n.icon,
        squircleClass: n.squircleClass,
        run: () => {
          wb.navigate(n.id);
          close();
        },
      })),
      {
        id: 'act:lab-clipboard',
        group: 'actions',
        label: t('workbench.command.quickTestClipboard'),
        shortcut: '⌘⇧V',
        keywords: 'clipboard test endpoint lab paste 剪贴板 秒测 验真',
        icon: <ClipboardPaste className="h-3.5 w-3.5 text-white" />,
        squircleClass: 'bg-gradient-to-b from-[#FFB938] to-[#EA580C]',
        run: () => {
          wb.openLabWithAction({ kind: 'consumeClipboard' });
          close();
        },
      },
      {
        id: 'act:check-updates',
        group: 'actions',
        label: t('updater.commandCheckUpdates'),
        keywords: 'update upgrade version release 检查更新 升级 新版本',
        icon: <DownloadCloud className="h-3.5 w-3.5 text-white" />,
        squircleClass: 'bg-gradient-to-b from-[#34D399] to-[#059669]',
        run: () => {
          wb.openSettingsSection('about');
          void checkForAppUpdates();
          close();
        },
      },
      {
        id: 'act:theme',
        group: 'actions',
        label: t('workbench.command.toggleTheme'),
        keywords: 'theme dark light 主题 暗色 浅色',
        icon:
          theme === 'dark' ? (
            <Sun className="h-3.5 w-3.5 text-white" />
          ) : (
            <Moon className="h-3.5 w-3.5 text-white" />
          ),
        squircleClass: 'bg-gradient-to-b from-[#818CF8] to-[#4F46E5]',
        run: () => {
          toggleTheme();
          close();
        },
      },
      {
        id: 'act:lang',
        group: 'actions',
        label: t('workbench.command.toggleLang'),
        keywords: 'language chinese english 语言 中文 英文',
        icon: <Languages className="h-3.5 w-3.5 text-white" />,
        squircleClass: 'bg-gradient-to-b from-[#C084FC] to-[#9333EA]',
        run: () => {
          const nextLang = i18n.language === 'zh-CN' ? 'en' : 'zh-CN';
          setLanguage(nextLang);
          updateSettings.mutate({ language: nextLang });
          close();
        },
      },
    ];

    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (item) =>
        item.group === 'quickTest' ||
        item.label.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q) ||
        (item.subtitle?.toLowerCase().includes(q) ?? false),
    );
  }, [wb, t, theme, toggleTheme, i18n.language, updateSettings, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  // Keep the keyboard-highlighted row visible while arrowing through a long list.
  useEffect(() => {
    if (!wb.commandPaletteOpen) return;
    document
      .querySelector<HTMLElement>(`[data-cmd-index="${selectedIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, wb.commandPaletteOpen]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((i) =>
        items.length === 0 ? 0 : (i + 1) % items.length,
      );
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((i) =>
        items.length === 0 ? 0 : (i - 1 + items.length) % items.length,
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      items[selectedIndex]?.run();
    }
  };

  const groups: Array<{ id: CommandItem['group']; title: string }> = [
    { id: 'quickTest', title: t('workbench.command.groupQuickTest') },
    { id: 'nav', title: t('workbench.command.groupNav') },
    { id: 'actions', title: t('workbench.command.groupActions') },
  ];

  let flatCursor = 0;

  return (
    <Dialog
      open={wb.commandPaletteOpen}
      onOpenChange={wb.setCommandPaletteOpen}
    >
      <DialogContent
        hideClose
        aria-describedby={undefined}
        className="top-[15%] max-w-[36.5rem] translate-y-0 gap-0 overflow-hidden rounded-[16px] border border-black/[0.08] bg-white/[0.96] p-0 shadow-[0_24px_68px_-12px_rgba(15,23,42,0.28),inset_0_1px_0_#fff] backdrop-blur-3xl dark:border-white/[0.11] dark:bg-[#191D23]/[0.94] dark:shadow-[0_28px_72px_-12px_rgba(0,0,0,0.72),inset_0_1px_0_rgba(255,255,255,0.12)]"
        onKeyDown={onKeyDown}
      >
        <DialogTitle className="sr-only">
          {t('workbench.command.trigger')}
        </DialogTitle>
        <div className="flex items-center gap-3 border-b border-black/[0.06] px-4 py-3 dark:border-white/[0.06]">
          <Search
            className="h-4 w-4 shrink-0 text-muted-foreground/80"
            aria-hidden
          />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('workbench.command.placeholder')}
            className="h-7 w-full bg-transparent text-[14px] text-foreground placeholder:text-muted-foreground/75 focus:outline-none"
          />
          <kbd className="rc-kbd !h-[21px] !px-1.5 !text-[10.5px]">Esc</kbd>
        </div>

        <div className="max-h-[min(24rem,60vh)] overflow-y-auto p-2">
          {items.length === 0 ? (
            <div className="py-10 text-center text-[12.5px] text-muted-foreground">
              {t('workbench.command.empty')}
            </div>
          ) : (
            groups.map((group) => {
              const groupItems = items.filter(
                (item) => item.group === group.id,
              );
              if (groupItems.length === 0) return null;
              return (
                <div key={group.id} className="mb-2 last:mb-0">
                  <div className="px-2.5 py-1 text-[11px] font-semibold tracking-tight text-muted-foreground/85">
                    {group.title}
                  </div>
                  {groupItems.map((item) => {
                    const idx = flatCursor++;
                    const active = idx === selectedIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-cmd-index={idx}
                        onMouseEnter={() => setSelectedIndex(idx)}
                        onClick={item.run}
                        className={cn(
                          'flex w-full items-center gap-3 rounded-[9px] px-2.5 py-2 text-left text-[13px] transition-colors duration-100',
                          active
                            ? 'bg-black/[0.065] text-foreground dark:bg-white/[0.095] dark:text-white dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
                            : 'text-foreground/85 hover:bg-black/[0.035] dark:hover:bg-white/[0.045]',
                        )}
                      >
                        <span className={cn('rc-squircle', item.squircleClass)}>
                          {item.icon}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium">
                          {item.label}
                        </span>
                        {item.subtitle && (
                          <span className="truncate font-mono text-[11px] text-muted-foreground">
                            {item.subtitle}
                          </span>
                        )}
                        {item.shortcut && (
                          <kbd className="rc-kbd !h-[21px] !px-1.5 !text-[10.5px]">
                            {item.shortcut}
                          </kbd>
                        )}
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-black/[0.06] bg-black/[0.02] px-4 py-2 text-[11px] text-muted-foreground dark:border-white/[0.06] dark:bg-white/[0.02]">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="rc-kbd !h-[20px] !px-1.5 !text-[10px]">↑</kbd>
              <kbd className="rc-kbd !h-[20px] !px-1.5 !text-[10px]">↓</kbd>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="kbd-chip">↵</kbd>
            </span>
          </div>
          <span className="font-mono text-[10px] opacity-75">ModelProbe</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}

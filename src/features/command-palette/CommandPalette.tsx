import { useEffect, useMemo, useState } from 'react';
import {
  ClipboardPaste,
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
      shortcut: string;
    }> = [
      {
        id: 'lab',
        icon: <FlaskConical className="h-3.5 w-3.5" />,
        shortcut: '⌘1',
      },
      {
        id: 'history',
        icon: <History className="h-3.5 w-3.5" />,
        shortcut: '⌘2',
      },
      {
        id: 'settings',
        icon: <Settings2 className="h-3.5 w-3.5" />,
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
          icon: <Zap className="h-3.5 w-3.5 text-primary" />,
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
          icon: <Zap className="h-3.5 w-3.5 text-primary" />,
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
        icon: <ClipboardPaste className="h-3.5 w-3.5 text-primary" />,
        run: () => {
          wb.openLabWithAction({ kind: 'consumeClipboard' });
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
            <Sun className="h-3.5 w-3.5" />
          ) : (
            <Moon className="h-3.5 w-3.5" />
          ),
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
        icon: <Languages className="h-3.5 w-3.5" />,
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
        className="top-[18%] max-w-[35rem] translate-y-0 gap-0 overflow-hidden rounded-[22px] p-0"
        onKeyDown={onKeyDown}
      >
        <DialogTitle className="sr-only">
          {t('workbench.command.trigger')}
        </DialogTitle>
        <div className="flex items-center gap-2.5 border-b border-border/50 px-4 py-3">
          <Search
            className="h-4 w-4 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('workbench.command.placeholder')}
            className="h-7 w-full bg-transparent text-[13.5px] text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <kbd className="rounded-full border border-border/60 bg-foreground/[0.05] px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
            ESC
          </kbd>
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
                  <div className="px-2.5 py-1 text-[10.5px] font-medium uppercase tracking-wider text-muted-foreground/80">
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
                          'flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[12.5px] transition-all duration-150',
                          active
                            ? 'bg-primary/[0.13] text-foreground dark:bg-primary/[0.2]'
                            : 'text-foreground/85 hover:bg-foreground/[0.045]',
                        )}
                      >
                        <span
                          className={cn(
                            'flex h-5 w-5 shrink-0 items-center justify-center',
                            active ? 'text-primary' : 'text-muted-foreground',
                          )}
                        >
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
                          <kbd className="rounded-full border border-border/60 bg-foreground/[0.05] px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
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
      </DialogContent>
    </Dialog>
  );
}

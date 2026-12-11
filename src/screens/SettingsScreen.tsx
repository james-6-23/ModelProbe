import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Database,
  DownloadCloud,
  FlaskConical,
  Globe,
  Loader2,
  Moon,
  Palette,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { BrandLogo } from '@/components/BrandLogo';
import { MarkdownContent } from '@/components/MarkdownContent';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import {
  useClearProbeHistory,
  useProbeHistory,
  useSettings,
  useUpdateSettings,
} from '@/hooks/useIpc';
import { useTheme, useThemeMode } from '@/hooks/useTheme';
import { LANGUAGES, setLanguage, useTranslation } from '@/lib/i18n';
import {
  COLOR_THEME_MODE,
  resetUiPreferences,
  resolveEffectiveColorTheme,
  updateUiPreferences,
  useUiPreferences,
  type AccentColorPref,
  type ColorThemePref,
  type DefaultLabProfilePref,
  type DefaultScreenPref,
  type GlassIntensityPref,
  type NavLayoutPref,
  type UiDensityPref,
  type VisualStylePref,
} from '@/lib/preferences';
import { CLIENT_IDENTITY_PRESETS } from '@/lib/clientIdentities';
import { ClientIdentityIcon } from '@/components/ClientIdentityIcon';
import {
  getIpc,
  type Language,
  type ProxyConfig,
  type ProxyMode,
  type ProxyTestOutcome,
} from '@/lib/ipc';
import type { ReportFormat } from '@/lib/tester/report';
import {
  checkForAppUpdates,
  installAppUpdate,
  openReleaseDownloadPage,
  restartToApplyUpdate,
  useAppUpdater,
} from '@/lib/updater';
import { cn, isMacOS } from '@/lib/utils';
import { REPLAY_SPLASH_EVENT } from '@/components/SplashScreen';
import { useWorkbench, type SettingsSectionId } from '@/stores/workbenchStore';

type SettingsSection = SettingsSectionId;

const LAB_CONCURRENCY_OPTIONS = [1, 2, 3, 5, 8] as const;

const ACCENT_SWATCHES: ReadonlyArray<{
  id: AccentColorPref;
  bg: string;
  ring: string;
}> = [
  {
    id: 'appleBlue',
    bg: 'bg-gradient-to-b from-[#3B9EFF] to-[#007AFF]',
    ring: 'ring-[#3B9EFF]/45',
  },
  {
    id: 'indigo',
    bg: 'bg-gradient-to-b from-[#7C7AFF] to-[#5E5CE6]',
    ring: 'ring-[#6E6CE8]/45',
  },
  {
    id: 'violet',
    bg: 'bg-gradient-to-b from-[#C96DF8] to-[#AF52DE]',
    ring: 'ring-[#AF52DE]/45',
  },
  {
    id: 'emerald',
    bg: 'bg-gradient-to-b from-[#3CE362] to-[#24B83B]',
    ring: 'ring-[#28CD41]/45',
  },
  {
    id: 'amber',
    bg: 'bg-gradient-to-b from-[#FFB938] to-[#F59000]',
    ring: 'ring-[#FF9F0A]/45',
  },
  {
    id: 'rose',
    bg: 'bg-gradient-to-b from-[#FF5475] to-[#E62249]',
    ring: 'ring-[#FF2D55]/45',
  },
  {
    id: 'graphite',
    bg: 'bg-gradient-to-b from-[#8A8F99] to-[#585C65]',
    ring: 'ring-[#8A8F99]/45',
  },
];

const VISUAL_STYLES: readonly VisualStylePref[] = [
  'liquidGlass',
  'frostedCrystal',
  'crispStudio',
];

const GLASS_INTENSITIES: readonly GlassIntensityPref[] = [
  'airy',
  'balanced',
  'deep',
];

interface GradientThemeMeta {
  id: ColorThemePref;
  mode: 'dark' | 'light';
  ringGradient: string;
  swatchGradient: string;
  iconColor: string;
}

const GRADIENT_THEMES: readonly GradientThemeMeta[] = [
  {
    id: 'raycastDark',
    mode: 'dark',
    ringGradient: 'linear-gradient(135deg, #9CA3AF 0%, #4B5563 100%)',
    swatchGradient: 'linear-gradient(135deg, #232830 0%, #16191E 100%)',
    iconColor: '#E5E7EB',
  },
  {
    id: 'sky',
    mode: 'dark',
    ringGradient: 'linear-gradient(135deg, #60A5FA 0%, #2563EB 100%)',
    swatchGradient:
      'radial-gradient(90% 90% at 15% 15%, #3B82F6 0%, #162844 58%, #0F1724 100%)',
    iconColor: '#93C5FD',
  },
  {
    id: 'sunset',
    mode: 'dark',
    ringGradient: 'linear-gradient(135deg, #FBBF24 0%, #F43F5E 100%)',
    swatchGradient:
      'radial-gradient(90% 90% at 15% 15%, #FB7185 0%, #4C1D3D 55%, #181520 100%)',
    iconColor: '#FDBA74',
  },
  {
    id: 'midnight',
    mode: 'dark',
    ringGradient: 'linear-gradient(135deg, #C084FC 0%, #6366F1 100%)',
    swatchGradient:
      'radial-gradient(90% 90% at 15% 15%, #8B5CF6 0%, #281D54 58%, #121322 100%)',
    iconColor: '#C4B5FD',
  },
  {
    id: 'aurora',
    mode: 'dark',
    ringGradient: 'linear-gradient(135deg, #34D399 0%, #38BDF8 100%)',
    swatchGradient:
      'radial-gradient(90% 90% at 15% 15%, #14B8A6 0%, #133A42 58%, #0F1822 100%)',
    iconColor: '#5EEAD4',
  },
  {
    id: 'crimson',
    mode: 'dark',
    ringGradient: 'linear-gradient(135deg, #FB7185 0%, #BE123C 100%)',
    swatchGradient:
      'radial-gradient(90% 90% at 15% 15%, #F43F5E 0%, #481528 58%, #16131B 100%)',
    iconColor: '#FDA4AF',
  },
  {
    id: 'raycastLight',
    mode: 'light',
    ringGradient: 'linear-gradient(135deg, #CBD5E1 0%, #94A3B8 100%)',
    swatchGradient: 'linear-gradient(135deg, #FFFFFF 0%, #E8EDF5 100%)',
    iconColor: '#334155',
  },
  {
    id: 'skyLight',
    mode: 'light',
    ringGradient: 'linear-gradient(135deg, #38BDF8 0%, #6366F1 100%)',
    swatchGradient:
      'radial-gradient(90% 90% at 15% 15%, #BAE6FD 0%, #E0ECFF 58%, #F8FAFC 100%)',
    iconColor: '#0284C7',
  },
  {
    id: 'dawn',
    mode: 'light',
    ringGradient: 'linear-gradient(135deg, #FB923C 0%, #F472B6 100%)',
    swatchGradient:
      'radial-gradient(90% 90% at 15% 15%, #FED7AA 0%, #FCE7F3 58%, #FFFBF7 100%)',
    iconColor: '#EA580C',
  },
  {
    id: 'mintLight',
    mode: 'light',
    ringGradient: 'linear-gradient(135deg, #2DD4BF 0%, #38BDF8 100%)',
    swatchGradient:
      'radial-gradient(90% 90% at 15% 15%, #A7F3D0 0%, #E0F7F4 58%, #F7FCFB 100%)',
    iconColor: '#0D9488',
  },
];

/**
 * Raycast circular Moon / Sun gradient-ring badge icon (matches Raycast Theme dropdown).
 */
function ThemeMoonSunBadge({ meta }: { meta: GradientThemeMeta }) {
  const isDark = meta.mode === 'dark';
  return (
    <span
      className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full p-[1.5px] shadow-sm"
      style={{ background: meta.ringGradient }}
      aria-hidden
    >
      <span
        className={cn(
          'flex h-full w-full items-center justify-center rounded-full',
          isDark ? 'bg-[#121722]' : 'bg-white',
        )}
      >
        {isDark ? (
          <Moon
            className="h-2.5 w-2.5"
            style={{ color: meta.iconColor }}
            strokeWidth={2.3}
          />
        ) : (
          <Sun
            className="h-2.5 w-2.5"
            style={{ color: meta.iconColor }}
            strokeWidth={2.4}
          />
        )}
      </span>
    </span>
  );
}

function currentLanguage(lng: string): Language {
  return lng === 'zh-CN' || lng.startsWith('zh') ? 'zh-CN' : 'en';
}

/**
 * Raycast-inspired silk mesh wallpaper artwork thumbnails for Surface Material modes.
 */
function MaterialArtwork({
  style,
  active,
}: {
  style: VisualStylePref;
  active: boolean;
}) {
  if (style === 'liquidGlass') {
    return (
      <div
        className={cn(
          'relative aspect-[16/10] w-full overflow-hidden rounded-[10px] p-2.5 transition-all duration-200 ease-apple',
          active
            ? 'ring-2 ring-primary/85 shadow-[0_8px_24px_-8px_rgba(37,99,235,0.55)]'
            : 'ring-1 ring-black/[0.08] group-hover:ring-black/[0.18] dark:ring-white/[0.1] dark:group-hover:ring-white/[0.22]',
        )}
        style={{
          background:
            'radial-gradient(110% 95% at 15% 10%, #5B6CFF 0%, transparent 58%), radial-gradient(95% 95% at 88% 18%, #1E40AF 0%, transparent 62%), radial-gradient(100% 90% at 65% 95%, #3B82F6 0%, #0F172A 85%)',
        }}
      >
        <div className="preview-glow pointer-events-none absolute -left-3 top-2 h-12 w-20 rotate-[-14deg] rounded-full bg-white/25 blur-xl" />
        <div className="relative flex h-full w-full flex-col justify-between rounded-[7px] border border-white/25 bg-[#0D1322]/65 p-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_8px_18px_rgba(0,0,0,0.38)] backdrop-blur-md">
          <div className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-white/45" />
            <span className="h-1.5 w-1.5 rounded-full bg-white/30" />
            <span className="ml-auto h-2 w-8 rounded-full bg-white/[0.18]" />
          </div>
          <div className="flex items-end justify-between gap-1.5">
            <span className="h-2.5 w-10 rounded-[4px] bg-white/[0.14]" />
            <span className="h-2.5 w-6 rounded-full bg-[#4F9BFF]/80 shadow-[0_0_8px_rgba(79,155,255,0.7)]" />
          </div>
        </div>
      </div>
    );
  }

  if (style === 'frostedCrystal') {
    return (
      <div
        className={cn(
          'relative aspect-[16/10] w-full overflow-hidden rounded-[10px] p-2.5 transition-all duration-200 ease-apple',
          active
            ? 'ring-2 ring-primary/85 shadow-[0_8px_24px_-8px_rgba(0,0,0,0.45)]'
            : 'ring-1 ring-black/[0.08] group-hover:ring-black/[0.18] dark:ring-white/[0.1] dark:group-hover:ring-white/[0.22]',
        )}
        style={{
          background:
            'radial-gradient(95% 80% at 25% 15%, #757C88 0%, transparent 60%), radial-gradient(85% 90% at 82% 85%, #565C66 0%, transparent 62%), linear-gradient(145deg, #2D323A 0%, #1C1F24 55%, #373C45 100%)',
        }}
      >
        <div className="preview-glow pointer-events-none absolute inset-x-2 top-3 h-7 rotate-[-8deg] rounded-full bg-white/15 blur-lg" />
        <div className="relative flex h-full w-full items-center justify-center">
          <div className="flex h-6 w-[82%] items-center gap-1.5 rounded-[7px] border border-white/[0.18] bg-[#181B20]/[0.78] px-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_6px_14px_rgba(0,0,0,0.36)] backdrop-blur-md">
            <span className="h-2 w-2 rounded-full bg-white/45" />
            <span className="h-1.5 flex-1 rounded-full bg-white/20" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        'relative aspect-[16/10] w-full overflow-hidden rounded-[10px] bg-[#121418] p-2.5 transition-all duration-200 ease-apple',
        active
          ? 'ring-2 ring-primary/85 shadow-[0_8px_24px_-8px_rgba(0,0,0,0.45)]'
          : 'ring-1 ring-black/[0.08] group-hover:ring-black/[0.18] dark:ring-white/[0.1] dark:group-hover:ring-white/[0.22]',
      )}
    >
      <div className="flex h-full w-full flex-col justify-between rounded-[6px] border border-white/[0.12] bg-[#191C22] p-2">
        <div className="flex items-center gap-1 border-b border-white/[0.07] pb-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-zinc-500" />
          <span className="h-1.5 w-1.5 rounded-full bg-zinc-600" />
          <span className="ml-1.5 h-1.5 w-10 rounded-sm bg-white/25" />
        </div>
        <div className="grid grid-cols-3 gap-1">
          <span className="h-4 rounded-[3px] border border-white/[0.07] bg-white/[0.04]" />
          <span className="col-span-2 h-4 rounded-[3px] border border-white/[0.07] bg-white/[0.06]" />
        </div>
      </div>
    </div>
  );
}

/**
 * Raycast Window-Mode-style miniature artwork for Top Capsules vs Left Sidebar layout.
 */
function NavLayoutArtwork({
  layout,
  active,
}: {
  layout: NavLayoutPref;
  active: boolean;
}) {
  return (
    <div
      className={cn(
        'relative h-[68px] w-[112px] overflow-hidden rounded-[9px] p-2 transition-all duration-200 ease-apple',
        active
          ? 'ring-2 ring-primary/85 shadow-[0_6px_18px_-6px_rgba(37,99,235,0.5)]'
          : 'ring-1 ring-black/[0.08] group-hover:ring-black/[0.18] dark:ring-white/[0.1] dark:group-hover:ring-white/[0.22]',
      )}
      style={{
        background:
          layout === 'topCapsules'
            ? 'radial-gradient(100% 90% at 15% 15%, #3B82F6 0%, #1D283A 68%, #111827 100%)'
            : 'radial-gradient(100% 90% at 85% 20%, #6366F1 0%, #1E2536 68%, #111827 100%)',
      }}
    >
      {layout === 'topCapsules' ? (
        <div className="flex h-full w-full flex-col gap-1.5 rounded-[6px] border border-white/20 bg-[#0F1420]/70 p-1.5 backdrop-blur-sm">
          <div className="flex items-center justify-center gap-1">
            <span className="h-2 w-8 rounded-full bg-white/35" />
            <span className="h-2 w-4 rounded-full bg-[#4F9BFF]/75" />
          </div>
          <div className="flex-1 rounded-[4px] bg-white/[0.08]" />
        </div>
      ) : (
        <div className="flex h-full w-full overflow-hidden rounded-[6px] border border-white/20 bg-[#0F1420]/70 backdrop-blur-sm">
          <div className="flex w-6 flex-col gap-1 border-r border-white/10 bg-sky-400/15 p-1">
            <span className="h-1.5 w-full rounded-sm bg-[#4F9BFF]/80" />
            <span className="h-1.5 w-3/4 rounded-sm bg-white/25" />
            <span className="h-1.5 w-3/4 rounded-sm bg-white/20" />
          </div>
          <div className="flex-1 p-1.5">
            <div className="h-full rounded-[3px] bg-white/[0.08]" />
          </div>
        </div>
      )}
    </div>
  );
}

export function SettingsScreen() {
  const { t, i18n } = useTranslation();
  const [resolvedTheme] = useTheme();
  const [themeMode, setThemeMode] = useThemeMode();
  const uiPrefs = useUiPreferences();
  const settings = useSettings();
  const updateSettings = useUpdateSettings();
  const menuBarEnabled = settings.data?.showInMenuBar ?? true;
  const historySummary = useProbeHistory({ limit: 1 });
  const clearProbeHistory = useClearProbeHistory();
  const updater = useAppUpdater();
  const wb = useWorkbench('settingsFocusSection');

  const [section, setSection] = useState<SettingsSection>('desktop');

  useEffect(() => {
    if (wb.settingsFocusSection) {
      setSection(wb.settingsFocusSection);
      wb.setSettingsFocusSection(null);
    }
  }, [wb]);
  const [searchQuery, setSearchQuery] = useState('');
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [themeFilter, setThemeFilter] = useState('');
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  const savedProxy: ProxyConfig = settings.data?.proxy ?? {
    mode: 'system',
    url: '',
    bypassLocal: true,
  };
  const [proxyMode, setProxyMode] = useState<ProxyMode>(savedProxy.mode);
  const [proxyUrl, setProxyUrl] = useState(savedProxy.url);
  const [proxyBypassLocal, setProxyBypassLocal] = useState(
    savedProxy.bypassLocal,
  );
  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTestResult, setProxyTestResult] =
    useState<ProxyTestOutcome | null>(null);

  useEffect(() => {
    const p = settings.data?.proxy;
    if (!p) return;
    setProxyMode(p.mode);
    setProxyUrl(p.url);
    setProxyBypassLocal(p.bypassLocal);
  }, [
    settings.data?.proxy?.mode,
    settings.data?.proxy?.url,
    settings.data?.proxy?.bypassLocal,
  ]);

  const proxyDirty =
    proxyMode !== savedProxy.mode ||
    proxyUrl.trim() !== savedProxy.url.trim() ||
    proxyBypassLocal !== savedProxy.bypassLocal;

  const commitProxyConfig = (next: ProxyConfig, showToast = true) => {
    setProxyTestResult(null);
    updateSettings.mutate(
      { proxy: { ...next, url: next.url.trim() } },
      {
        onSuccess: () => {
          if (showToast) toast.success(t('settings.proxy.saved'));
        },
        onError: (err) => toast.error(err.message),
      },
    );
  };

  const handleSelectProxyMode = (nextMode: ProxyMode) => {
    setProxyMode(nextMode);
    setProxyTestResult(null);
    if (nextMode !== 'custom') {
      commitProxyConfig({
        mode: nextMode,
        url: proxyUrl,
        bypassLocal: proxyBypassLocal,
      });
    } else if (proxyUrl.trim()) {
      commitProxyConfig({
        mode: 'custom',
        url: proxyUrl,
        bypassLocal: proxyBypassLocal,
      });
    }
  };

  const handleToggleProxyBypassLocal = (checked: boolean) => {
    setProxyBypassLocal(checked);
    setProxyTestResult(null);
    if (proxyMode !== 'custom' || proxyUrl.trim()) {
      commitProxyConfig(
        {
          mode: proxyMode,
          url: proxyUrl,
          bypassLocal: checked,
        },
        false,
      );
    }
  };

  const handleTestProxy = async () => {
    setTestingProxy(true);
    setProxyTestResult(null);
    try {
      const outcome = await getIpc().settingsTestProxy({
        proxy: {
          mode: proxyMode,
          url: proxyUrl.trim(),
          bypassLocal: proxyBypassLocal,
        },
      });
      setProxyTestResult(outcome);
    } catch (err) {
      setProxyTestResult({
        ok: false,
        latencyMs: null,
        httpStatus: null,
        targetHost: 'api.openai.com',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingProxy(false);
    }
  };

  const effectiveColorTheme = resolveEffectiveColorTheme(
    uiPrefs.colorTheme,
    resolvedTheme === 'dark',
  );
  const activeThemeMeta =
    GRADIENT_THEMES.find((item) => item.id === effectiveColorTheme) ??
    GRADIENT_THEMES[1]!;

  const handleSelectColorTheme = (themeId: ColorThemePref) => {
    updateUiPreferences({ colorTheme: themeId });
    setThemeMode(COLOR_THEME_MODE[themeId]);
    setThemeMenuOpen(false);
    setThemeFilter('');
  };

  const normalizedThemeFilter = themeFilter.trim().toLowerCase();
  const filteredDarkThemes = GRADIENT_THEMES.filter(
    (item) =>
      item.mode === 'dark' &&
      (!normalizedThemeFilter ||
        item.id.toLowerCase().includes(normalizedThemeFilter) ||
        t(`appearanceStudio.gradientThemes.items.${item.id}`)
          .toLowerCase()
          .includes(normalizedThemeFilter)),
  );
  const filteredLightThemes = GRADIENT_THEMES.filter(
    (item) =>
      item.mode === 'light' &&
      (!normalizedThemeFilter ||
        item.id.toLowerCase().includes(normalizedThemeFilter) ||
        t(`appearanceStudio.gradientThemes.items.${item.id}`)
          .toLowerCase()
          .includes(normalizedThemeFilter)),
  );

  const language: Language =
    settings.data?.language ?? currentLanguage(i18n.language);

  const changeLanguage = (next: Language) => {
    setLanguage(next);
    updateSettings.mutate(
      { language: next },
      { onError: (err) => toast.error(err.message) },
    );
  };

  const sections: Array<{
    id: SettingsSection;
    label: string;
    subtitle: string;
    icon: typeof FlaskConical;
    squircleClass: string;
    keywords: string;
  }> = [
    {
      id: 'desktop',
      label: t('settings.section.desktop.title'),
      subtitle: t('settings.section.desktop.desc'),
      icon: Palette,
      squircleClass: 'bg-gradient-to-b from-[#6C72FF] to-[#4338CA]',
      keywords:
        'appearance liquid glass frosted crisp theme dark light auto system accent color vibrancy density sidebar topbar language menu bar tray status bar popover 外观 液态玻璃 磨砂 纯色 主题 深色 浅色 跟随系统 强调色 透底 导航 侧栏 顶栏 密度 语言 菜单栏 状态栏 常驻图标 极速小窗',
    },
    {
      id: 'lab',
      label: t('settings.section.lab.title'),
      subtitle: t('settings.section.lab.desc'),
      icon: FlaskConical,
      squircleClass: 'bg-gradient-to-b from-[#38BDF8] to-[#0284C7]',
      keywords:
        'lab endpoint verify profile prompt custom concurrency report format markdown clipboard auto test 验真 接口 探测 提示词 并发 报告 格式 剪贴板',
    },
    {
      id: 'proxy',
      label: t('settings.section.proxy.title'),
      subtitle: t('settings.section.proxy.desc'),
      icon: Globe,
      squircleClass: 'bg-gradient-to-b from-[#2DD4BF] to-[#0D9488]',
      keywords:
        'proxy socks socks5 http https clash surge v2ray network bypass local 代理 网络 翻墙 节点 连通性',
    },
    {
      id: 'data',
      label: t('settings.section.data.title'),
      subtitle: t('settings.section.data.desc'),
      icon: Database,
      squircleClass: 'bg-gradient-to-b from-[#7C8594] to-[#48505E]',
      keywords: 'data clear history reset defaults 数据 清理 历史 重置',
    },
    {
      id: 'about',
      label: t('updater.navTitle'),
      subtitle: t('updater.navSubtitle'),
      icon: DownloadCloud,
      squircleClass: 'bg-gradient-to-b from-[#34D399] to-[#059669]',
      keywords:
        'about update upgrade version release changelog check github 关于 更新 升级 版本 新版本 检查更新',
    },
  ];

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const visibleSections = normalizedQuery
    ? sections.filter(
        (s) =>
          s.label.toLowerCase().includes(normalizedQuery) ||
          s.subtitle.toLowerCase().includes(normalizedQuery) ||
          s.keywords.toLowerCase().includes(normalizedQuery),
      )
    : sections;

  useEffect(() => {
    if (
      normalizedQuery &&
      visibleSections.length > 0 &&
      !visibleSections.some((s) => s.id === section)
    ) {
      setSection(visibleSections[0]!.id);
    }
  }, [normalizedQuery, visibleSections, section]);

  const activeSectionMeta =
    sections.find((s) => s.id === section) ?? sections[0]!;
  const ActiveSectionIcon = activeSectionMeta.icon;

  const isGlassActive = uiPrefs.visualStyle !== 'crispStudio';

  return (
    <div className="flex h-full flex-col overflow-hidden bg-transparent">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
        {/* Left Raycast-Style Translucent Vibrancy Sidebar */}
        <aside className="rc-vibrancy-sidebar flex shrink-0 select-none flex-col md:w-[232px]">
          {/* Frosted Pill Search */}
          <div className="p-3 pb-2.5">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/80"
                aria-hidden
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('settings.searchPlaceholder')}
                className="rc-search-input"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label={t('common.clear')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          {/* Raycast-style subtle workspace identity row */}
          <div className="mx-3 mb-2.5 hidden items-center gap-2.5 border-b border-black/[0.06] pb-3 dark:border-white/[0.06] md:flex">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-black/[0.08] bg-white/75 shadow-sm dark:border-white/[0.1] dark:bg-white/[0.07]">
              <BrandLogo className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-[12.5px] font-medium leading-tight text-foreground">
                  ModelProbe
                </span>
                <span className="rounded bg-black/[0.06] px-1.5 py-px font-mono text-[10px] text-muted-foreground dark:bg-white/[0.08]">
                  v{updater.currentVersion}
                </span>
              </div>
              <div className="truncate text-[11px] text-muted-foreground">
                {t('settings.instantApply')}
              </div>
            </div>
          </div>

          <nav
            role="tablist"
            aria-label={t('app.nav.settings')}
            className="flex gap-1 overflow-x-auto px-2.5 pb-2.5 md:flex-1 md:flex-col md:overflow-y-auto md:overflow-x-hidden"
          >
            {visibleSections.map((s) => {
              const Icon = s.icon;
              const active = section === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-active={active}
                  onClick={() => setSection(s.id)}
                  className="sidebar-nav-item shrink-0 md:w-full"
                >
                  <span className={cn('rc-squircle', s.squircleClass)}>
                    <Icon
                      className="h-3.5 w-3.5 text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.25)]"
                      strokeWidth={2}
                      aria-hidden
                    />
                  </span>
                  <span className="truncate text-[13px] font-medium">
                    {s.label}
                  </span>
                  {s.id === 'about' &&
                    (updater.phase === 'available' ||
                      updater.phase === 'readyToRestart') && (
                      <span
                        className="ml-auto h-2 w-2 shrink-0 rounded-full bg-status-active shadow-[0_0_8px_hsl(var(--status-active)/0.8)]"
                        aria-hidden
                      />
                    )}
                </button>
              );
            })}
            {visibleSections.length === 0 && (
              <div className="px-3 py-4 text-center text-[12px] text-muted-foreground">
                {t('settings.noMatchingSection')}
              </div>
            )}
          </nav>
        </aside>

        {/* Right Raycast Satin Content Canvas */}
        <div className="rc-canvas flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 lg:px-10">
            <div className="mx-auto flex w-full max-w-[680px] flex-col gap-6 pb-10">
              {/* Raycast Top Intro Banner Card */}
              <div className="rc-group flex items-center justify-between gap-4 px-4 py-3.5">
                <div className="flex min-w-0 items-center gap-3.5">
                  <div
                    className={cn(
                      'relative flex h-11 w-14 shrink-0 items-center justify-center overflow-hidden rounded-[9px] border border-white/15 shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_4px_12px_rgba(0,0,0,0.25)]',
                      activeSectionMeta.squircleClass,
                    )}
                  >
                    <div className="absolute inset-0 bg-gradient-to-tr from-black/35 via-transparent to-white/20" />
                    <ActiveSectionIcon
                      className="relative h-5 w-5 text-white drop-shadow"
                      strokeWidth={1.9}
                      aria-hidden
                    />
                  </div>
                  <div className="min-w-0">
                    <h2 className="truncate text-[13.5px] font-semibold tracking-[-0.01em] text-foreground">
                      {section === 'desktop'
                        ? t('appearanceStudio.studioTitle')
                        : activeSectionMeta.label}
                    </h2>
                    <p className="mt-0.5 line-clamp-1 text-[12px] text-muted-foreground">
                      {section === 'desktop'
                        ? t('appearanceStudio.studioDesc')
                        : activeSectionMeta.subtitle}
                    </p>
                  </div>
                </div>

                {section === 'desktop' && (
                  <button
                    type="button"
                    onClick={() => {
                      resetUiPreferences();
                      setThemeMode('system');
                      toast.success(t('settings.data.uiPrefsReset'));
                    }}
                    className="rc-pill-btn shrink-0 text-[12px]"
                  >
                    <RotateCcw className="h-3.5 w-3.5 opacity-75" aria-hidden />
                    <span>{t('settings.bar.reset')}</span>
                  </button>
                )}
              </div>

              {/* ── SECTION 1: RAYCAST × macOS APPEARANCE STUDIO ── */}
              <section
                className={
                  section === 'desktop' ? 'flex flex-col gap-6' : 'hidden'
                }
              >
                {/* Group A: Appearance (Follow System, Color Mode, Accent Jewels, Interface Density) */}
                <div>
                  <h3 className="rc-section-label">
                    {t('appearanceStudio.colorModeTitle')}
                  </h3>
                  <div className="rc-group">
                    {/* Row 1: Follow System Appearance toggle (exact Raycast row) */}
                    <div className="rc-row">
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-foreground">
                          {t('appearanceStudio.colorModes.system')}
                        </div>
                      </div>
                      <Switch
                        checked={themeMode === 'system'}
                        aria-label={t('appearanceStudio.colorModes.system')}
                        onCheckedChange={(checked) =>
                          setThemeMode(checked ? 'system' : 'dark')
                        }
                      />
                    </div>

                    {/* Row 2: Raycast Frosted-Glass Gradient Theme Picker + Live Silk Swatch Strip */}
                    <div className="rc-row flex-col items-stretch gap-3">
                      <div className="flex items-center justify-between gap-4">
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-foreground">
                            {t('appearanceStudio.gradientThemes.themeLabel')}
                          </div>
                          <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                            {t('appearanceStudio.gradientThemes.themeSub')}
                          </p>
                        </div>

                        <DropdownMenu
                          open={themeMenuOpen}
                          onOpenChange={(open) => {
                            setThemeMenuOpen(open);
                            if (!open) setThemeFilter('');
                          }}
                        >
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              aria-label={t(
                                'appearanceStudio.gradientThemes.themeLabel',
                              )}
                              className="rc-pill-btn h-[30px] shrink-0 gap-2 px-2.5 text-[12.5px]"
                            >
                              <ThemeMoonSunBadge meta={activeThemeMeta} />
                              <span>
                                {t(
                                  `appearanceStudio.gradientThemes.items.${activeThemeMeta.id}`,
                                )}
                              </span>
                              <ChevronDown
                                className={cn(
                                  'h-3.5 w-3.5 opacity-65 transition-transform duration-150',
                                  themeMenuOpen && 'rotate-180',
                                )}
                                aria-hidden
                              />
                            </button>
                          </DropdownMenuTrigger>

                          <DropdownMenuContent
                            align="end"
                            sideOffset={6}
                            className="w-[252px] rounded-[14px] p-0"
                          >
                            {/* Raycast-style inline frosted search input */}
                            <div className="border-b border-black/[0.06] px-3 py-2 dark:border-white/[0.08]">
                              <input
                                type="text"
                                autoFocus
                                value={themeFilter}
                                onChange={(e) => setThemeFilter(e.target.value)}
                                onKeyDown={(e) => {
                                  if (
                                    e.key !== 'Escape' &&
                                    e.key !== 'ArrowDown' &&
                                    e.key !== 'ArrowUp' &&
                                    e.key !== 'Enter'
                                  ) {
                                    e.stopPropagation();
                                  }
                                }}
                                placeholder={t(
                                  'appearanceStudio.gradientThemes.searchThemes',
                                )}
                                className="w-full border-0 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground/75 focus:outline-none focus:ring-0 focus-visible:outline-none"
                              />
                            </div>

                            <div className="max-h-[296px] overflow-y-auto p-1.5">
                              {filteredDarkThemes.length > 0 && (
                                <div className="mb-1.5">
                                  <div className="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                                    {t(
                                      'appearanceStudio.gradientThemes.darkGroup',
                                    )}
                                  </div>
                                  {filteredDarkThemes.map((item) => {
                                    const active =
                                      effectiveColorTheme === item.id;
                                    return (
                                      <DropdownMenuItem
                                        key={item.id}
                                        onSelect={() =>
                                          handleSelectColorTheme(item.id)
                                        }
                                        className={cn(
                                          'gap-2.5 rounded-[8px] px-2.5 py-1.5 text-[13px]',
                                          active &&
                                            'bg-black/[0.065] font-medium dark:bg-white/[0.12]',
                                        )}
                                      >
                                        <ThemeMoonSunBadge meta={item} />
                                        <span className="flex-1 truncate">
                                          {t(
                                            `appearanceStudio.gradientThemes.items.${item.id}`,
                                          )}
                                        </span>
                                        <span
                                          className="h-3 w-5 shrink-0 rounded-full ring-1 ring-white/20"
                                          style={{
                                            background: item.swatchGradient,
                                          }}
                                          aria-hidden
                                        />
                                      </DropdownMenuItem>
                                    );
                                  })}
                                </div>
                              )}

                              {filteredLightThemes.length > 0 && (
                                <div>
                                  <div className="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                                    {t(
                                      'appearanceStudio.gradientThemes.lightGroup',
                                    )}
                                  </div>
                                  {filteredLightThemes.map((item) => {
                                    const active =
                                      effectiveColorTheme === item.id;
                                    return (
                                      <DropdownMenuItem
                                        key={item.id}
                                        onSelect={() =>
                                          handleSelectColorTheme(item.id)
                                        }
                                        className={cn(
                                          'gap-2.5 rounded-[8px] px-2.5 py-1.5 text-[13px]',
                                          active &&
                                            'bg-black/[0.065] font-medium dark:bg-white/[0.12]',
                                        )}
                                      >
                                        <ThemeMoonSunBadge meta={item} />
                                        <span className="flex-1 truncate">
                                          {t(
                                            `appearanceStudio.gradientThemes.items.${item.id}`,
                                          )}
                                        </span>
                                        <span
                                          className="h-3 w-5 shrink-0 rounded-full ring-1 ring-black/10"
                                          style={{
                                            background: item.swatchGradient,
                                          }}
                                          aria-hidden
                                        />
                                      </DropdownMenuItem>
                                    );
                                  })}
                                </div>
                              )}

                              {filteredDarkThemes.length === 0 &&
                                filteredLightThemes.length === 0 && (
                                  <div className="py-5 text-center text-[12px] text-muted-foreground">
                                    {t(
                                      'appearanceStudio.gradientThemes.noThemeMatch',
                                    )}
                                  </div>
                                )}
                            </div>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>

                      {/* 1-Click Live Silk Gradient Swatch Gallery */}
                      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
                        {GRADIENT_THEMES.map((item) => {
                          const active = effectiveColorTheme === item.id;
                          const fullName = t(
                            `appearanceStudio.gradientThemes.items.${item.id}`,
                          );
                          return (
                            <button
                              key={item.id}
                              type="button"
                              aria-pressed={active}
                              onClick={() => handleSelectColorTheme(item.id)}
                              className={cn(
                                'group flex items-center gap-2 rounded-[9px] border px-2 py-1.5 text-left transition-all duration-150 ease-apple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                                active
                                  ? 'border-primary/65 bg-black/[0.055] shadow-sm dark:border-white/[0.22] dark:bg-white/[0.1] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                                  : 'border-black/[0.06] bg-black/[0.018] hover:border-black/[0.14] hover:bg-black/[0.04] dark:border-white/[0.055] dark:bg-white/[0.025] dark:hover:border-white/[0.12] dark:hover:bg-white/[0.06]',
                              )}
                            >
                              <span
                                className="h-5 w-5 shrink-0 rounded-[6px] shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_1px_2px_rgba(0,0,0,0.2)] ring-1 ring-black/10 dark:ring-white/15"
                                style={{ background: item.swatchGradient }}
                                aria-hidden
                              />
                              <span
                                className={cn(
                                  'truncate text-[11.5px] font-medium',
                                  active
                                    ? 'text-foreground'
                                    : 'text-muted-foreground group-hover:text-foreground',
                                )}
                              >
                                {fullName
                                  .replace(/^.*·\s*/, '')
                                  .replace(
                                    /^Raycast\s+(?=[\u4e00-\u9fa5])/,
                                    '',
                                  )}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Row 3: Apple Accent Color Jewels */}
                    <div className="rc-row flex-wrap">
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-foreground">
                          {t('appearanceStudio.accentTitle')}
                        </div>
                        <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                          {t(`appearanceStudio.accents.${uiPrefs.accentColor}`)}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2.5">
                        {ACCENT_SWATCHES.map((sw) => {
                          const active = uiPrefs.accentColor === sw.id;
                          const label = t(`appearanceStudio.accents.${sw.id}`);
                          return (
                            <button
                              key={sw.id}
                              type="button"
                              title={label}
                              aria-label={label}
                              aria-pressed={active}
                              onClick={() =>
                                updateUiPreferences({ accentColor: sw.id })
                              }
                              className={cn(
                                'relative flex h-6 w-6 items-center justify-center rounded-full shadow-[inset_0_1px_1px_rgba(255,255,255,0.5),0_1px_3px_rgba(0,0,0,0.28)] transition-transform duration-150 ease-apple hover:scale-110 focus-visible:outline-none',
                                sw.bg,
                                active &&
                                  `scale-110 ring-2 ring-offset-2 ring-offset-background ${sw.ring}`,
                              )}
                            >
                              {active && (
                                <Check
                                  className="h-3 w-3 text-white drop-shadow"
                                  strokeWidth={2.5}
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Row 4: Interface Density (Raycast 'Aa  Aa' row) */}
                    <div className="rc-row flex-wrap">
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-foreground">
                          {t('appearanceStudio.densityLabel')}
                        </div>
                        <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                          {t(`appearanceStudio.densities.${uiPrefs.uiDensity}`)}
                        </div>
                      </div>
                      <div className="rc-inline-seg">
                        {(['compact', 'comfortable'] as UiDensityPref[]).map(
                          (den) => {
                            const active = uiPrefs.uiDensity === den;
                            return (
                              <button
                                key={den}
                                type="button"
                                aria-pressed={active}
                                data-active={active}
                                onClick={() =>
                                  updateUiPreferences({ uiDensity: den })
                                }
                                className="rc-inline-seg-item gap-1.5"
                              >
                                <span
                                  className={cn(
                                    'font-semibold opacity-75',
                                    den === 'compact'
                                      ? 'text-[11px]'
                                      : 'text-[13.5px]',
                                  )}
                                  aria-hidden
                                >
                                  Aa
                                </span>
                                <span>
                                  {t(`appearanceStudio.densities.${den}`)}
                                </span>
                              </button>
                            );
                          },
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Group B: Surface Material & Window Layout (Raycast Silk Wallpaper Artwork Row!) */}
                <div>
                  <h3 className="rc-section-label">
                    {t('appearanceStudio.materialTitle')}
                  </h3>
                  <div className="rc-group">
                    {/* Row 1: 3 Silk Wallpaper Thumbnails with centered Raycast pill labels */}
                    <div className="rc-row flex-col items-stretch gap-3.5 py-4">
                      <div className="flex items-baseline justify-between gap-3">
                        <div>
                          <div className="text-[13px] font-medium text-foreground">
                            {t(
                              `appearanceStudio.materials.${uiPrefs.visualStyle}.name`,
                            )}
                          </div>
                          <p className="mt-0.5 text-[12px] text-muted-foreground">
                            {t(
                              `appearanceStudio.materials.${uiPrefs.visualStyle}.desc`,
                            )}
                          </p>
                        </div>
                        <Sparkles
                          className="h-4 w-4 shrink-0 text-primary/80"
                          aria-hidden
                        />
                      </div>

                      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                        {VISUAL_STYLES.map((st) => {
                          const active = uiPrefs.visualStyle === st;
                          return (
                            <button
                              key={st}
                              type="button"
                              aria-pressed={active}
                              onClick={() =>
                                updateUiPreferences({ visualStyle: st })
                              }
                              className="group flex flex-col items-center gap-2 text-center focus-visible:outline-none"
                            >
                              <MaterialArtwork style={st} active={active} />
                              <span
                                className={cn(
                                  'inline-flex items-center rounded-[6px] px-2.5 py-0.5 text-[12px] font-medium transition-all',
                                  active
                                    ? 'bg-black/[0.075] text-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.6)] dark:bg-white/[0.12] dark:text-white dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                                    : 'text-muted-foreground group-hover:text-foreground',
                                )}
                              >
                                {t(`appearanceStudio.materials.${st}.name`)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Row 2: Primary Navigation Layout (exact Raycast 'Window Mode' side-by-side layout!) */}
                    <div className="rc-row flex-col items-start gap-4 py-4 sm:flex-row sm:items-center">
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-medium text-foreground">
                          {t('appearanceStudio.navLayoutLabel')}
                        </div>
                        <p className="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">
                          {t(
                            `appearanceStudio.navLayouts.${uiPrefs.navLayout}`,
                          )}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-3.5">
                        {(
                          ['topCapsules', 'floatingSidebar'] as NavLayoutPref[]
                        ).map((navId) => {
                          const active = uiPrefs.navLayout === navId;
                          const fullLabel = t(
                            `appearanceStudio.navLayouts.${navId}`,
                          );
                          const shortLabel =
                            navId === 'topCapsules'
                              ? language === 'zh-CN'
                                ? '悬浮胶囊顶栏'
                                : 'Top Capsules'
                              : language === 'zh-CN'
                                ? '经典毛玻璃侧栏'
                                : 'Glass Sidebar';
                          return (
                            <button
                              key={navId}
                              type="button"
                              aria-label={fullLabel}
                              aria-pressed={active}
                              onClick={() =>
                                updateUiPreferences({ navLayout: navId })
                              }
                              className="group flex flex-col items-center gap-2 text-center focus-visible:outline-none"
                            >
                              <NavLayoutArtwork
                                layout={navId}
                                active={active}
                              />
                              <span
                                className={cn(
                                  'inline-flex items-center rounded-[6px] px-2.5 py-0.5 text-[11.5px] font-medium transition-all',
                                  active
                                    ? 'bg-black/[0.075] text-foreground dark:bg-white/[0.12] dark:text-white dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                                    : 'text-muted-foreground group-hover:text-foreground',
                                )}
                              >
                                {shortLabel}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Group C: Liquid Glass Optical Fine-Tuning */}
                <div className={cn(!isGlassActive && 'opacity-55')}>
                  <h3 className="rc-section-label">
                    {t('appearanceStudio.glassTuningTitle')}
                  </h3>
                  <div className="rc-group">
                    <div className="rc-row flex-wrap">
                      <div className="text-[13px] font-medium text-foreground">
                        {t('appearanceStudio.intensityLabel')}
                      </div>
                      <div role="tablist" className="rc-inline-seg">
                        {GLASS_INTENSITIES.map((lvl) => {
                          const active = uiPrefs.glassIntensity === lvl;
                          return (
                            <button
                              key={lvl}
                              type="button"
                              role="tab"
                              disabled={!isGlassActive}
                              aria-selected={active}
                              data-active={active}
                              onClick={() =>
                                updateUiPreferences({ glassIntensity: lvl })
                              }
                              className="rc-inline-seg-item"
                            >
                              {t(`appearanceStudio.intensities.${lvl}`)}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="rc-row">
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-foreground">
                          {t('appearanceStudio.ambientGlow')}
                        </div>
                        <p className="mt-0.5 text-[12px] text-muted-foreground">
                          {t('appearanceStudio.ambientGlowHelp')}
                        </p>
                      </div>
                      <Switch
                        disabled={!isGlassActive}
                        checked={uiPrefs.ambientGlow}
                        onCheckedChange={(checked) =>
                          updateUiPreferences({ ambientGlow: checked })
                        }
                      />
                    </div>

                    <div className="rc-row">
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-foreground">
                          {t('appearanceStudio.desktopVibrancy')}
                        </div>
                        <p className="mt-0.5 text-[12px] text-muted-foreground">
                          {t('appearanceStudio.desktopVibrancyHelp')}
                        </p>
                      </div>
                      <Switch
                        disabled={!isGlassActive}
                        checked={uiPrefs.desktopVibrancy}
                        onCheckedChange={(checked) =>
                          updateUiPreferences({ desktopVibrancy: checked })
                        }
                      />
                    </div>
                  </div>
                </div>

                {/* Group D: Language & Startup Screen */}
                <div>
                  <h3 className="rc-section-label">
                    {t('appearanceStudio.layoutDensityTitle')}
                  </h3>
                  <div className="rc-group">
                    <div className="rc-row">
                      <div className="text-[13px] font-medium text-foreground">
                        {t('settings.language.label')}
                      </div>
                      <Select
                        value={language}
                        onValueChange={(v) => changeLanguage(v as Language)}
                      >
                        <SelectTrigger className="h-8 w-[148px] text-[12.5px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {LANGUAGES.map((l) => (
                            <SelectItem key={l.value} value={l.value}>
                              {l.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="rc-row">
                      <div className="text-[13px] font-medium text-foreground">
                        {t('settings.appearance.defaultScreen')}
                      </div>
                      <Select
                        value={uiPrefs.defaultScreen}
                        onValueChange={(v) =>
                          updateUiPreferences({
                            defaultScreen: v as DefaultScreenPref,
                          })
                        }
                      >
                        <SelectTrigger className="h-8 w-[148px] text-[12.5px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="lab">
                            {t('app.nav.lab')}
                          </SelectItem>
                          <SelectItem value="history">
                            {t('app.nav.history')}
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="rc-row">
                      <div className="min-w-0 pr-3">
                        <div className="text-[13px] font-medium text-foreground">
                          {t('appearanceStudio.launchAnimation')}
                        </div>
                        <p className="mt-0.5 text-[12px] text-muted-foreground">
                          {t('appearanceStudio.launchAnimationHelp')}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            window.dispatchEvent(
                              new CustomEvent(REPLAY_SPLASH_EVENT),
                            )
                          }
                          className="h-7 rounded-lg px-2.5 text-[11.5px]"
                        >
                          {t('appearanceStudio.previewLaunchAnimation')}
                        </Button>
                        <Switch
                          aria-label={t('appearanceStudio.launchAnimation')}
                          checked={uiPrefs.launchAnimation}
                          onCheckedChange={(checked) =>
                            updateUiPreferences({ launchAnimation: checked })
                          }
                        />
                      </div>
                    </div>
                    <div className="rc-row">
                      <div className="min-w-0 pr-3">
                        <div className="text-[13px] font-medium text-foreground">
                          {t('appearanceStudio.showInMenuBar')}
                        </div>
                        <p className="mt-0.5 text-[12px] text-muted-foreground">
                          {t('appearanceStudio.showInMenuBarHelp')}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            window.dispatchEvent(
                              new CustomEvent('modelprobe:preview-menubar'),
                            );
                          }}
                          className="h-7 rounded-lg px-2.5 text-[11.5px]"
                        >
                          {t('appearanceStudio.previewMenuBarPopover')}
                        </Button>
                        <Switch
                          aria-label={t('appearanceStudio.showInMenuBar')}
                          checked={menuBarEnabled}
                          onCheckedChange={(checked) =>
                            updateSettings.mutate(
                              { showInMenuBar: checked },
                              { onError: (err) => toast.error(err.message) },
                            )
                          }
                        />
                      </div>
                    </div>
                    {isMacOS() && (
                      <div className="rc-row">
                        <div className="min-w-0 pr-3">
                          <div className="text-[13px] font-medium text-foreground">
                            {t('appearanceStudio.hideDockIcon')}
                          </div>
                          <p className="mt-0.5 text-[12px] text-muted-foreground">
                            {menuBarEnabled
                              ? t('appearanceStudio.hideDockIconHelp')
                              : t('appearanceStudio.hideDockIconNeedsMenuBar')}
                          </p>
                        </div>
                        <Switch
                          aria-label={t('appearanceStudio.hideDockIcon')}
                          checked={
                            menuBarEnabled &&
                            (settings.data?.hideDockIconWhenClosed ?? false)
                          }
                          disabled={!menuBarEnabled}
                          onCheckedChange={(checked) =>
                            updateSettings.mutate(
                              { hideDockIconWhenClosed: checked },
                              { onError: (err) => toast.error(err.message) },
                            )
                          }
                        />
                      </div>
                    )}
                  </div>
                </div>
              </section>

              {/* ── SECTION 2: ENDPOINT LAB DEFAULTS ── */}
              <section
                className={section === 'lab' ? 'flex flex-col gap-6' : 'hidden'}
              >
                <div>
                  <h3 className="rc-section-label">
                    {t('settings.card.labDefaults.title')}
                  </h3>
                  <div className="rc-group">
                    <div className="rc-row">
                      <div className="text-[13px] font-medium text-foreground">
                        {t('settings.labDefaults.profile')}
                      </div>
                      <Select
                        value={uiPrefs.defaultLabProfile}
                        onValueChange={(v) =>
                          updateUiPreferences({
                            defaultLabProfile: v as DefaultLabProfilePref,
                          })
                        }
                      >
                        <SelectTrigger className="h-8 w-[180px] text-[12.5px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="identity">
                            {t('lab.profile.identity')}
                          </SelectItem>
                          <SelectItem value="ping">
                            {t('lab.profile.ping')}
                          </SelectItem>
                          <SelectItem value="deep">
                            {t('lab.profile.deep')}
                          </SelectItem>
                          <SelectItem value="custom">
                            {t('lab.profile.custom')}
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="rc-row flex-col !items-stretch gap-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <label
                            htmlFor="settings-default-lab-prompt"
                            className="text-[13px] font-medium text-foreground"
                          >
                            {t('settings.labDefaults.testPrompt')}
                          </label>
                          <p className="mt-0.5 text-[12px] text-muted-foreground">
                            {t('settings.labDefaults.testPromptHelp')}
                          </p>
                        </div>
                      </div>

                      <textarea
                        id="settings-default-lab-prompt"
                        rows={3}
                        value={uiPrefs.defaultLabPrompt}
                        onChange={(e) =>
                          updateUiPreferences({
                            defaultLabPrompt: e.target.value,
                          })
                        }
                        placeholder={t(
                          'settings.labDefaults.testPromptPlaceholder',
                        )}
                        className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-[12.5px] leading-relaxed text-foreground placeholder:text-muted-foreground/60 focus:border-primary/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
                      />

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] text-muted-foreground">
                            {t('settings.labDefaults.testPromptPresets')}:
                          </span>
                          {(
                            [
                              [
                                'settings.labDefaults.testPromptPresetIdentity',
                                language === 'zh-CN'
                                  ? '用一句话简短回答：你是什么模型？由哪家公司开发？'
                                  : 'Reply in one short sentence: What model are you and who developed you?',
                              ],
                              [
                                'settings.labDefaults.testPromptPresetLogic',
                                language === 'zh-CN'
                                  ? '9.11 和 9.9 哪个数字更大？直接给出结论和一句理由。'
                                  : 'Which number is larger, 9.11 or 9.9? Give the answer and a one-line reason.',
                              ],
                              [
                                'settings.labDefaults.testPromptPresetCode',
                                language === 'zh-CN'
                                  ? '用 Python 写一行判断回文字符串的函数，不要多余解释。'
                                  : 'Write a one-line Python function to check if a string is a palindrome. No extra prose.',
                              ],
                            ] as const
                          ).map(([labelKey, promptText]) => (
                            <button
                              key={labelKey}
                              type="button"
                              onClick={() =>
                                updateUiPreferences({
                                  defaultLabPrompt: promptText,
                                })
                              }
                              className={cn(
                                'rounded-md border px-2 py-0.5 text-[11px] transition-colors',
                                uiPrefs.defaultLabPrompt.trim() === promptText
                                  ? 'border-primary/45 bg-primary/12 text-primary'
                                  : 'border-border/70 bg-background/70 text-muted-foreground hover:border-foreground/25 hover:text-foreground',
                              )}
                            >
                              {t(labelKey)}
                            </button>
                          ))}
                        </div>

                        {uiPrefs.defaultLabPrompt.trim().length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              updateUiPreferences({ defaultLabPrompt: '' })
                            }
                            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                          >
                            <RotateCcw className="h-3 w-3" aria-hidden />
                            <span>
                              {t('settings.labDefaults.testPromptReset')}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="rc-row">
                      <div className="text-[13px] font-medium text-foreground">
                        {t('settings.labDefaults.concurrency')}
                      </div>
                      <div className="rc-inline-seg">
                        {LAB_CONCURRENCY_OPTIONS.map((c) => {
                          const active = uiPrefs.defaultLabConcurrency === c;
                          return (
                            <button
                              key={c}
                              type="button"
                              data-active={active}
                              onClick={() =>
                                updateUiPreferences({
                                  defaultLabConcurrency: c,
                                })
                              }
                              className="rc-inline-seg-item tabular min-w-[30px] font-mono"
                            >
                              {c}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="rc-row">
                      <div className="text-[13px] font-medium text-foreground">
                        {t('settings.labDefaults.clientIdentity')}
                      </div>
                      <Select
                        value={
                          CLIENT_IDENTITY_PRESETS.find(
                            (p) =>
                              p.userAgent ===
                              (uiPrefs.defaultLabClientIdentity ?? ''),
                          )?.id ?? 'default'
                        }
                        onValueChange={(v) => {
                          const preset = CLIENT_IDENTITY_PRESETS.find(
                            (p) => p.id === v,
                          );
                          updateUiPreferences({
                            defaultLabClientIdentity:
                              preset && preset.userAgent !== ''
                                ? preset.userAgent
                                : null,
                          });
                        }}
                      >
                        <SelectTrigger className="w-56">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {CLIENT_IDENTITY_PRESETS.map((p) => (
                            <SelectItem key={p.id} value={p.id}>
                              <span className="inline-flex items-center gap-1.5">
                                <ClientIdentityIcon presetId={p.id} />
                                {p.id === 'default'
                                  ? t(
                                      'settings.labDefaults.clientIdentityDefault',
                                    )
                                  : p.label}
                              </span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="rc-row">
                      <div className="text-[13px] font-medium text-foreground">
                        {t('settings.labDefaults.reportFormat')}
                      </div>
                      <Select
                        value={uiPrefs.defaultReportFormat}
                        onValueChange={(v) =>
                          updateUiPreferences({
                            defaultReportFormat: v as ReportFormat,
                          })
                        }
                      >
                        <SelectTrigger className="h-8 w-[180px] text-[12.5px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="telegram">
                            {t('lab.actionBar.formatTelegram')}
                          </SelectItem>
                          <SelectItem value="markdown">
                            {t('lab.actionBar.formatMarkdown')}
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="rc-row">
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-foreground">
                          {t('settings.labDefaults.autoTestTop3')}
                        </div>
                        <p className="mt-0.5 text-[12px] text-muted-foreground">
                          {t('settings.labDefaults.autoTestTop3Help')}
                        </p>
                      </div>
                      <Switch
                        checked={uiPrefs.defaultLabAutoTestTop3}
                        onCheckedChange={(checked) =>
                          updateUiPreferences({
                            defaultLabAutoTestTop3: checked,
                          })
                        }
                      />
                    </div>

                    <div className="rc-row">
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-foreground">
                          {t('settings.labDefaults.clipboardPeek')}
                        </div>
                        <p className="mt-0.5 text-[12px] text-muted-foreground">
                          {t('settings.labDefaults.clipboardPeekHelp')}
                        </p>
                      </div>
                      <Switch
                        checked={uiPrefs.labClipboardPeek}
                        onCheckedChange={(checked) =>
                          updateUiPreferences({ labClipboardPeek: checked })
                        }
                      />
                    </div>
                  </div>
                </div>
              </section>

              {/* ── SECTION 3: NETWORK PROXY ── */}
              <section
                className={
                  section === 'proxy' ? 'flex flex-col gap-6' : 'hidden'
                }
              >
                <div>
                  <h3 className="rc-section-label">
                    {t('settings.card.proxy.title')}
                  </h3>
                  <div className="rc-group">
                    <div className="rc-row">
                      <div className="min-w-0 pr-3">
                        <div className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
                          <Globe
                            className="h-3.5 w-3.5 text-primary"
                            aria-hidden
                          />
                          <span>{t('settings.proxy.mode')}</span>
                        </div>
                        <p className="mt-0.5 text-[12px] text-muted-foreground">
                          {proxyMode === 'system'
                            ? t('settings.proxy.modeSystemHelp')
                            : proxyMode === 'direct'
                              ? t('settings.proxy.modeDirectHelp')
                              : t('settings.proxy.modeCustomHelp')}
                        </p>
                      </div>
                      <div
                        role="tablist"
                        aria-label={t('settings.proxy.mode')}
                        className="rc-inline-seg shrink-0"
                      >
                        {(
                          [
                            ['system', 'settings.proxy.modeSystem'],
                            ['direct', 'settings.proxy.modeDirect'],
                            ['custom', 'settings.proxy.modeCustom'],
                          ] as const
                        ).map(([mode, labelKey]) => {
                          const active = proxyMode === mode;
                          return (
                            <button
                              key={mode}
                              type="button"
                              role="tab"
                              aria-selected={active}
                              data-active={active}
                              onClick={() => handleSelectProxyMode(mode)}
                              className="rc-inline-seg-item px-2.5"
                            >
                              {t(labelKey)}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {proxyMode === 'custom' && (
                      <>
                        <div className="rc-row flex-col !items-stretch gap-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <label
                              htmlFor="settings-proxy-url"
                              className="text-[13px] font-medium text-foreground"
                            >
                              {t('settings.proxy.url')}
                            </label>
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="mr-0.5 text-[11px] text-muted-foreground">
                                {t('settings.proxy.presets')}:
                              </span>
                              {(
                                [
                                  ['Clash :7890', 'http://127.0.0.1:7890'],
                                  ['Verge :7897', 'http://127.0.0.1:7897'],
                                  ['HTTP :1087', 'http://127.0.0.1:1087'],
                                  ['SOCKS5 :1080', 'socks5h://127.0.0.1:1080'],
                                ] as const
                              ).map(([label, presetUrl]) => (
                                <button
                                  key={presetUrl}
                                  type="button"
                                  onClick={() => {
                                    setProxyUrl(presetUrl);
                                    setProxyTestResult(null);
                                  }}
                                  className={cn(
                                    'rounded-md border px-1.5 py-0.5 font-mono text-[10.5px] transition-colors',
                                    proxyUrl.trim() === presetUrl
                                      ? 'border-primary/45 bg-primary/12 text-primary'
                                      : 'border-border/70 bg-background/70 text-muted-foreground hover:border-foreground/25 hover:text-foreground',
                                  )}
                                >
                                  {label}
                                </button>
                              ))}
                            </div>
                          </div>

                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              commitProxyConfig({
                                mode: 'custom',
                                url: proxyUrl,
                                bypassLocal: proxyBypassLocal,
                              });
                            }}
                            className="flex items-center gap-2"
                          >
                            <input
                              id="settings-proxy-url"
                              type="text"
                              value={proxyUrl}
                              onChange={(e) => {
                                setProxyUrl(e.target.value);
                                setProxyTestResult(null);
                              }}
                              placeholder={t('settings.proxy.urlPlaceholder')}
                              spellCheck={false}
                              autoComplete="off"
                              className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 font-mono text-[12px] text-foreground placeholder:font-sans placeholder:text-muted-foreground/60 focus:border-primary/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
                            />
                            <Button
                              type="submit"
                              size="sm"
                              disabled={
                                !proxyUrl.trim() ||
                                !proxyDirty ||
                                updateSettings.isPending
                              }
                              className="h-8 shrink-0 px-3 text-[12px]"
                            >
                              {t('settings.proxy.save')}
                            </Button>
                          </form>
                        </div>

                        <div className="rc-row">
                          <div className="min-w-0 pr-3">
                            <div className="text-[13px] font-medium text-foreground">
                              {t('settings.proxy.bypassLocal')}
                            </div>
                            <p className="mt-0.5 text-[12px] text-muted-foreground">
                              {t('settings.proxy.bypassLocalHelp')}
                            </p>
                          </div>
                          <Switch
                            aria-label={t('settings.proxy.bypassLocal')}
                            checked={proxyBypassLocal}
                            onCheckedChange={handleToggleProxyBypassLocal}
                          />
                        </div>
                      </>
                    )}

                    <div className="rc-row">
                      <div className="min-w-0 flex-1 pr-3">
                        {proxyTestResult ? (
                          <div
                            className={cn(
                              'flex items-center gap-1.5 text-[12px]',
                              proxyTestResult.ok
                                ? 'text-status-active'
                                : 'text-status-dead',
                            )}
                          >
                            {proxyTestResult.ok ? (
                              <CheckCircle2
                                className="h-3.5 w-3.5 shrink-0"
                                aria-hidden
                              />
                            ) : (
                              <AlertCircle
                                className="h-3.5 w-3.5 shrink-0"
                                aria-hidden
                              />
                            )}
                            <span className="truncate font-medium">
                              {proxyTestResult.ok
                                ? t('settings.proxy.testOk', {
                                    host: proxyTestResult.targetHost,
                                    ms: proxyTestResult.latencyMs ?? 0,
                                  })
                                : `${t('settings.proxy.testFailed')}: ${proxyTestResult.message}`}
                            </span>
                          </div>
                        ) : (
                          <p className="text-[12px] text-muted-foreground">
                            {t('settings.card.proxy.desc')}
                          </p>
                        )}
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={
                          testingProxy ||
                          (proxyMode === 'custom' && !proxyUrl.trim())
                        }
                        onClick={() => void handleTestProxy()}
                        className="h-8 shrink-0 gap-1.5 px-3 text-[12px]"
                      >
                        {testingProxy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {testingProxy
                            ? t('settings.proxy.testing')
                            : t('settings.proxy.test')}
                        </span>
                      </Button>
                    </div>
                  </div>
                </div>
              </section>

              {/* ── SECTION 3: DATA ── */}
              <section
                className={
                  section === 'data' ? 'flex flex-col gap-6' : 'hidden'
                }
              >
                <div>
                  <h3 className="rc-section-label">
                    {t('settings.card.maintenance.title')}
                  </h3>
                  <div className="rc-group">
                    <div className="rc-row">
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-foreground">
                          {t('settings.data.clearHistory')}
                        </div>
                        <p className="mt-0.5 text-[12px] text-muted-foreground">
                          {t('settings.data.clearHistoryHelp', {
                            count: historySummary.data?.total ?? 0,
                          })}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={
                          clearProbeHistory.isPending ||
                          (historySummary.data?.total ?? 0) === 0
                        }
                        onClick={() => setConfirmClearHistory(true)}
                        className="h-8 shrink-0 gap-1.5 text-status-dead hover:border-status-dead/40 hover:bg-status-dead/10 hover:text-status-dead"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden />
                        <span>{t('settings.data.clearBtn')}</span>
                      </Button>
                    </div>

                    <div className="rc-row">
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-foreground">
                          {t('settings.data.resetUiPrefs')}
                        </div>
                        <p className="mt-0.5 text-[12px] text-muted-foreground">
                          {t('settings.data.resetUiPrefsHelp')}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          resetUiPreferences();
                          toast.success(t('settings.data.uiPrefsReset'));
                        }}
                        className="h-8 shrink-0 gap-1.5"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                        <span>{t('settings.bar.reset')}</span>
                      </Button>
                    </div>
                  </div>
                </div>
              </section>

              {/* ── SECTION 4: ABOUT & IN-APP SOFTWARE UPDATES ── */}
              <section
                className={
                  section === 'about' ? 'flex flex-col gap-6' : 'hidden'
                }
              >
                <div>
                  <h3 className="rc-section-label">
                    {t('updater.sectionTitle')}
                  </h3>
                  <div className="rc-group">
                    {/* Hero App Version & Update Action Row */}
                    <div className="rc-row flex-col items-stretch gap-3.5 py-4">
                      <div className="flex flex-wrap items-center justify-between gap-4">
                        <div className="flex min-w-0 items-center gap-3.5">
                          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[12px] border border-black/[0.08] bg-white/90 shadow-sm dark:border-white/[0.12] dark:bg-white/[0.07]">
                            <BrandLogo className="h-8 w-8" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[14px] font-semibold tracking-tight text-foreground">
                                ModelProbe
                              </span>
                              <span className="rounded-md border border-black/[0.08] bg-black/[0.04] px-2 py-0.5 font-mono text-[11px] font-medium text-foreground/85 dark:border-white/[0.1] dark:bg-white/[0.07]">
                                v{updater.currentVersion}
                              </span>
                            </div>

                            <div className="mt-1 flex items-center gap-1.5 text-[12px] text-muted-foreground">
                              {updater.phase === 'checking' && (
                                <>
                                  <Loader2
                                    className="h-3.5 w-3.5 animate-spin text-primary"
                                    aria-hidden
                                  />
                                  <span>{t('updater.checking')}</span>
                                </>
                              )}
                              {updater.phase === 'upToDate' && (
                                <>
                                  <CheckCircle2
                                    className="h-3.5 w-3.5 text-status-active"
                                    aria-hidden
                                  />
                                  <span className="text-foreground/90">
                                    {t('updater.upToDate', {
                                      version: updater.currentVersion,
                                    })}
                                  </span>
                                </>
                              )}
                              {updater.phase === 'available' &&
                                updater.latestVersion && (
                                  <span className="font-medium text-primary">
                                    {t('updater.newVersionAvailable', {
                                      version: updater.latestVersion,
                                    })}
                                  </span>
                                )}
                              {updater.phase === 'downloading' && (
                                <>
                                  <Loader2
                                    className="h-3.5 w-3.5 animate-spin text-primary"
                                    aria-hidden
                                  />
                                  <span>
                                    {t('updater.downloading')}
                                    {updater.percent !== null
                                      ? ` (${updater.percent}%)`
                                      : ''}
                                  </span>
                                </>
                              )}
                              {updater.phase === 'readyToRestart' && (
                                <>
                                  <CheckCircle2
                                    className="h-3.5 w-3.5 text-status-active"
                                    aria-hidden
                                  />
                                  <span className="font-medium text-status-active">
                                    {t('updater.readyToRestart', {
                                      version:
                                        updater.latestVersion ??
                                        updater.currentVersion,
                                    })}
                                  </span>
                                </>
                              )}
                              {updater.phase === 'error' && (
                                <span className="text-status-dead">
                                  {t('updater.checkFailed', {
                                    error: updater.errorMessage ?? 'Unknown',
                                  })}
                                </span>
                              )}
                              {updater.phase === 'idle' && (
                                <span>{t('updater.idleHint')}</span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          {updater.phase === 'available' &&
                          updater.latestVersion ? (
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => void installAppUpdate()}
                              className="h-8 gap-1.5 px-3.5 text-[12.5px]"
                            >
                              <DownloadCloud
                                className="h-3.5 w-3.5"
                                aria-hidden
                              />
                              <span>
                                {updater.mode === 'external'
                                  ? t('updater.openDownloadPage', {
                                      version: updater.latestVersion,
                                    })
                                  : t('updater.downloadAndInstall', {
                                      version: updater.latestVersion,
                                    })}
                              </span>
                            </Button>
                          ) : updater.phase === 'readyToRestart' ? (
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => void restartToApplyUpdate()}
                              className="h-8 gap-1.5 px-3.5 text-[12.5px]"
                            >
                              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                              <span>{t('updater.restartNow')}</span>
                            </Button>
                          ) : (
                            <button
                              type="button"
                              disabled={
                                updater.phase === 'checking' ||
                                updater.phase === 'downloading'
                              }
                              onClick={() => void checkForAppUpdates()}
                              className="rc-pill-btn h-8 gap-1.5 text-[12.5px] disabled:pointer-events-none disabled:opacity-45"
                            >
                              <RefreshCw
                                className={cn(
                                  'h-3.5 w-3.5 opacity-80',
                                  updater.phase === 'checking' &&
                                    'animate-spin',
                                )}
                                aria-hidden
                              />
                              <span>{t('updater.checkNow')}</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Download Progress Bar */}
                      {updater.phase === 'downloading' && (
                        <div className="space-y-1">
                          <div
                            role="progressbar"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={updater.percent ?? undefined}
                            className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.08] dark:bg-white/[0.1]"
                          >
                            <div
                              className="h-full rounded-full bg-primary transition-[width] duration-150 ease-out"
                              style={{
                                width: `${Math.max(6, updater.percent ?? 25)}%`,
                              }}
                            />
                          </div>
                          {updater.totalBytes && updater.totalBytes > 0 && (
                            <div className="flex justify-between font-mono text-[11px] text-muted-foreground">
                              <span>
                                {(updater.downloadedBytes / 1048576).toFixed(1)}{' '}
                                MB / {(updater.totalBytes / 1048576).toFixed(1)}{' '}
                                MB
                              </span>
                              <span>{updater.percent ?? 0}%</span>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Release Notes Preview */}
                      {(updater.phase === 'available' ||
                        updater.phase === 'downloading' ||
                        updater.phase === 'readyToRestart') &&
                        updater.releaseNotes && (
                          <div className="rounded-[10px] border border-black/[0.06] bg-black/[0.025] p-3.5 dark:border-white/[0.07] dark:bg-black/25">
                            <div className="mb-1.5 text-[11.5px] font-semibold text-foreground/85">
                              {t('updater.releaseNotesLabel')}
                            </div>
                            <div className="max-h-52 overflow-y-auto text-[12px] leading-relaxed text-muted-foreground">
                              <MarkdownContent content={updater.releaseNotes} />
                            </div>
                          </div>
                        )}
                    </div>

                    {/* Auto-check on startup switch */}
                    <div className="rc-row">
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-foreground">
                          {t('updater.autoCheckLabel')}
                        </div>
                        <p className="mt-0.5 text-[12px] text-muted-foreground">
                          {t('updater.autoCheckHelp')}
                        </p>
                      </div>
                      <Switch
                        checked={uiPrefs.autoCheckUpdates}
                        aria-label={t('updater.autoCheckLabel')}
                        onCheckedChange={(checked) =>
                          updateUiPreferences({ autoCheckUpdates: checked })
                        }
                      />
                    </div>

                    {/* View GitHub Releases link */}
                    <div className="rc-row">
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-foreground">
                          {t('updater.viewReleasesLabel')}
                        </div>
                        <p className="mt-0.5 text-[12px] text-muted-foreground">
                          {t('updater.viewReleasesHelp')}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void openReleaseDownloadPage()}
                        className="rc-pill-btn h-8 shrink-0 gap-1.5 text-[12px]"
                      >
                        <span>{t('updater.viewReleasesBtn')}</span>
                        <ArrowUpRight
                          className="h-3.5 w-3.5 opacity-75"
                          aria-hidden
                        />
                      </button>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmClearHistory}
        onOpenChange={setConfirmClearHistory}
        title={t('settings.data.clearHistory')}
        description={t('settings.data.clearHistoryConfirm')}
        confirmLabel={t('settings.data.clearBtn')}
        cancelLabel={t('workbench.confirm.cancel')}
        destructive
        pending={clearProbeHistory.isPending}
        onConfirm={() => {
          clearProbeHistory.mutate(
            { includePinned: false },
            {
              onSuccess: (deleted) => {
                setConfirmClearHistory(false);
                toast.success(
                  t('settings.data.clearHistoryDone', { count: deleted }),
                );
              },
              onError: (err) => toast.error(err.message),
            },
          );
        }}
      />
    </div>
  );
}

import { useSyncExternalStore } from 'react';
import type { ProbeProfile } from '@/lib/ipc/types';
import type { ReportFormat } from '@/lib/tester/report';

export type DefaultScreenPref = 'lab' | 'history';
export type DefaultLabProfilePref = ProbeProfile;
export type HistoryLayoutMode =
  'split' | 'cards' | 'table' | 'stacked' | 'models';

export type VisualStylePref = 'liquidGlass' | 'frostedCrystal' | 'crispStudio';
export type ColorThemePref =
  | 'raycastDark'
  | 'sky'
  | 'sunset'
  | 'midnight'
  | 'aurora'
  | 'crimson'
  | 'raycastLight'
  | 'skyLight'
  | 'dawn'
  | 'mintLight';
export type AccentColorPref =
  'appleBlue' | 'indigo' | 'violet' | 'emerald' | 'amber' | 'rose' | 'graphite';
export type GlassIntensityPref = 'airy' | 'balanced' | 'deep';
export type NavLayoutPref = 'topCapsules' | 'floatingSidebar';
export type UiDensityPref = 'comfortable' | 'compact';
export type ModelGroupModePref = 'subPrefix' | 'majorPrefix' | 'flat';

export const COLOR_THEME_MODE: Record<ColorThemePref, 'dark' | 'light'> = {
  raycastDark: 'dark',
  sky: 'dark',
  sunset: 'dark',
  midnight: 'dark',
  aurora: 'dark',
  crimson: 'dark',
  raycastLight: 'light',
  skyLight: 'light',
  dawn: 'light',
  mintLight: 'light',
};

export function resolveEffectiveColorTheme(
  colorTheme: ColorThemePref,
  isDark: boolean,
): ColorThemePref {
  if (isDark) {
    if (COLOR_THEME_MODE[colorTheme] === 'dark') return colorTheme;
    switch (colorTheme) {
      case 'skyLight':
        return 'sky';
      case 'dawn':
        return 'sunset';
      case 'mintLight':
        return 'aurora';
      default:
        return 'raycastDark';
    }
  }
  if (COLOR_THEME_MODE[colorTheme] === 'light') return colorTheme;
  switch (colorTheme) {
    case 'sky':
    case 'midnight':
      return 'skyLight';
    case 'sunset':
    case 'crimson':
      return 'dawn';
    case 'aurora':
      return 'mintLight';
    default:
      return 'raycastLight';
  }
}

export interface UiPreferences {
  defaultScreen: DefaultScreenPref;
  defaultLabProfile: DefaultLabProfilePref;
  defaultLabPrompt: string;
  defaultLabConcurrency: number;
  defaultLabAutoTestTop3: boolean;
  /**
   * Default wire-client identity override for Endpoint Lab runs (the
   * "spoofed client" option): a `User-Agent` string such as
   * `claude-cli/2.1.337`, or `null` for the honest `ModelProbe/<version>`.
   */
  defaultLabClientIdentity: string | null;
  defaultReportFormat: ReportFormat;
  labClipboardPeek: boolean;
  historyLayout: HistoryLayoutMode;
  historySplitWidth: number;
  historyStackedHeight: number;

  // Appearance Studio preferences
  visualStyle: VisualStylePref;
  colorTheme: ColorThemePref;
  accentColor: AccentColorPref;
  glassIntensity: GlassIntensityPref;
  ambientGlow: boolean;
  desktopVibrancy: boolean;
  navLayout: NavLayoutPref;
  uiDensity: UiDensityPref;
  autoCheckUpdates: boolean;
  modelGroupMode: ModelGroupModePref;
  /** Play the boot splash when the main window cold-starts. */
  launchAnimation: boolean;
}

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
  defaultScreen: 'lab',
  defaultLabProfile: 'identity',
  defaultLabPrompt: '',
  defaultLabConcurrency: 3,
  defaultLabAutoTestTop3: false,
  defaultLabClientIdentity: null,
  defaultReportFormat: 'telegram',
  labClipboardPeek: true,
  historyLayout: 'split',
  historySplitWidth: 300,
  historyStackedHeight: 224,

  visualStyle: 'liquidGlass',
  colorTheme: 'sky',
  accentColor: 'appleBlue',
  glassIntensity: 'balanced',
  ambientGlow: true,
  desktopVibrancy: true,
  navLayout: 'topCapsules',
  uiDensity: 'comfortable',
  autoCheckUpdates: true,
  modelGroupMode: 'subPrefix',
  launchAnimation: true,
};

const STORAGE_KEY = 'modelprobe:ui-preferences:v1';

const VALID_SCREENS = new Set<DefaultScreenPref>(['lab', 'history']);
const VALID_LAB_PROFILES = new Set<DefaultLabProfilePref>([
  'identity',
  'ping',
  'deep',
  'custom',
]);
const VALID_REPORT_FORMATS = new Set<ReportFormat>(['telegram', 'markdown']);
const VALID_HISTORY_LAYOUTS = new Set<HistoryLayoutMode>([
  'split',
  'cards',
  'table',
  'stacked',
  'models',
]);
const VALID_VISUAL_STYLES = new Set<VisualStylePref>([
  'liquidGlass',
  'frostedCrystal',
  'crispStudio',
]);
const VALID_COLOR_THEMES = new Set<ColorThemePref>([
  'raycastDark',
  'sky',
  'sunset',
  'midnight',
  'aurora',
  'crimson',
  'raycastLight',
  'skyLight',
  'dawn',
  'mintLight',
]);
const VALID_ACCENTS = new Set<AccentColorPref>([
  'appleBlue',
  'indigo',
  'violet',
  'emerald',
  'amber',
  'rose',
  'graphite',
]);
const VALID_INTENSITIES = new Set<GlassIntensityPref>([
  'airy',
  'balanced',
  'deep',
]);
const VALID_NAV_LAYOUTS = new Set<NavLayoutPref>([
  'topCapsules',
  'floatingSidebar',
]);
const VALID_DENSITIES = new Set<UiDensityPref>(['comfortable', 'compact']);
const VALID_MODEL_GROUP_MODES = new Set<ModelGroupModePref>([
  'subPrefix',
  'majorPrefix',
  'flat',
]);

function normalizePreferences(raw: unknown): UiPreferences {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_UI_PREFERENCES };
  const obj = raw as Record<string, unknown>;
  const concurrency =
    typeof obj.defaultLabConcurrency === 'number' &&
    Number.isFinite(obj.defaultLabConcurrency)
      ? Math.max(1, Math.min(8, Math.round(obj.defaultLabConcurrency)))
      : DEFAULT_UI_PREFERENCES.defaultLabConcurrency;
  const splitWidth =
    typeof obj.historySplitWidth === 'number' &&
    Number.isFinite(obj.historySplitWidth)
      ? Math.max(240, Math.min(440, Math.round(obj.historySplitWidth)))
      : DEFAULT_UI_PREFERENCES.historySplitWidth;
  const stackedHeight =
    typeof obj.historyStackedHeight === 'number' &&
    Number.isFinite(obj.historyStackedHeight)
      ? Math.max(140, Math.min(380, Math.round(obj.historyStackedHeight)))
      : DEFAULT_UI_PREFERENCES.historyStackedHeight;

  return {
    defaultScreen: VALID_SCREENS.has(obj.defaultScreen as DefaultScreenPref)
      ? (obj.defaultScreen as DefaultScreenPref)
      : DEFAULT_UI_PREFERENCES.defaultScreen,
    defaultLabProfile: VALID_LAB_PROFILES.has(
      obj.defaultLabProfile as DefaultLabProfilePref,
    )
      ? (obj.defaultLabProfile as DefaultLabProfilePref)
      : DEFAULT_UI_PREFERENCES.defaultLabProfile,
    defaultLabPrompt:
      typeof obj.defaultLabPrompt === 'string'
        ? obj.defaultLabPrompt.slice(0, 2000)
        : DEFAULT_UI_PREFERENCES.defaultLabPrompt,
    defaultLabConcurrency: concurrency,
    defaultLabAutoTestTop3:
      typeof obj.defaultLabAutoTestTop3 === 'boolean'
        ? obj.defaultLabAutoTestTop3
        : DEFAULT_UI_PREFERENCES.defaultLabAutoTestTop3,
    defaultLabClientIdentity:
      typeof obj.defaultLabClientIdentity === 'string' &&
      obj.defaultLabClientIdentity.trim().length > 0
        ? obj.defaultLabClientIdentity.trim().slice(0, 300)
        : null,
    defaultReportFormat: VALID_REPORT_FORMATS.has(
      obj.defaultReportFormat as ReportFormat,
    )
      ? (obj.defaultReportFormat as ReportFormat)
      : DEFAULT_UI_PREFERENCES.defaultReportFormat,
    labClipboardPeek:
      typeof obj.labClipboardPeek === 'boolean'
        ? obj.labClipboardPeek
        : DEFAULT_UI_PREFERENCES.labClipboardPeek,
    historyLayout: VALID_HISTORY_LAYOUTS.has(
      obj.historyLayout as HistoryLayoutMode,
    )
      ? (obj.historyLayout as HistoryLayoutMode)
      : DEFAULT_UI_PREFERENCES.historyLayout,
    historySplitWidth: splitWidth,
    historyStackedHeight: stackedHeight,

    visualStyle: VALID_VISUAL_STYLES.has(obj.visualStyle as VisualStylePref)
      ? (obj.visualStyle as VisualStylePref)
      : DEFAULT_UI_PREFERENCES.visualStyle,
    colorTheme: VALID_COLOR_THEMES.has(obj.colorTheme as ColorThemePref)
      ? (obj.colorTheme as ColorThemePref)
      : DEFAULT_UI_PREFERENCES.colorTheme,
    accentColor: VALID_ACCENTS.has(obj.accentColor as AccentColorPref)
      ? (obj.accentColor as AccentColorPref)
      : DEFAULT_UI_PREFERENCES.accentColor,
    glassIntensity: VALID_INTENSITIES.has(
      obj.glassIntensity as GlassIntensityPref,
    )
      ? (obj.glassIntensity as GlassIntensityPref)
      : DEFAULT_UI_PREFERENCES.glassIntensity,
    ambientGlow:
      typeof obj.ambientGlow === 'boolean'
        ? obj.ambientGlow
        : DEFAULT_UI_PREFERENCES.ambientGlow,
    desktopVibrancy:
      typeof obj.desktopVibrancy === 'boolean'
        ? obj.desktopVibrancy
        : DEFAULT_UI_PREFERENCES.desktopVibrancy,
    navLayout: VALID_NAV_LAYOUTS.has(obj.navLayout as NavLayoutPref)
      ? (obj.navLayout as NavLayoutPref)
      : DEFAULT_UI_PREFERENCES.navLayout,
    uiDensity: VALID_DENSITIES.has(obj.uiDensity as UiDensityPref)
      ? (obj.uiDensity as UiDensityPref)
      : DEFAULT_UI_PREFERENCES.uiDensity,
    autoCheckUpdates:
      typeof obj.autoCheckUpdates === 'boolean'
        ? obj.autoCheckUpdates
        : DEFAULT_UI_PREFERENCES.autoCheckUpdates,
    modelGroupMode: VALID_MODEL_GROUP_MODES.has(
      obj.modelGroupMode as ModelGroupModePref,
    )
      ? (obj.modelGroupMode as ModelGroupModePref)
      : DEFAULT_UI_PREFERENCES.modelGroupMode,
    launchAnimation:
      typeof obj.launchAnimation === 'boolean'
        ? obj.launchAnimation
        : DEFAULT_UI_PREFERENCES.launchAnimation,
  };
}

function readStoredPreferences(): UiPreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_UI_PREFERENCES };
    return normalizePreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_UI_PREFERENCES };
  }
}

let currentPrefs: UiPreferences = readStoredPreferences();
const listeners = new Set<() => void>();

export function applyAppearanceAttributes(
  prefs: UiPreferences = currentPrefs,
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const isDark = root.classList.contains('dark');
  root.dataset.style = prefs.visualStyle;
  root.dataset.colorTheme = resolveEffectiveColorTheme(
    prefs.colorTheme,
    isDark,
  );
  root.dataset.accent = prefs.accentColor;
  root.dataset.glassIntensity = prefs.glassIntensity;
  root.dataset.ambient = String(prefs.ambientGlow);
  root.dataset.vibrancy = String(
    prefs.desktopVibrancy && prefs.visualStyle !== 'crispStudio',
  );
  root.dataset.navLayout = prefs.navLayout;
  root.dataset.density = prefs.uiDensity;
}

if (typeof document !== 'undefined') {
  applyAppearanceAttributes(currentPrefs);
}

function notify() {
  applyAppearanceAttributes(currentPrefs);
  for (const listener of listeners) listener();
}

export function getUiPreferences(): UiPreferences {
  return currentPrefs;
}

export function updateUiPreferences(patch: Partial<UiPreferences>): void {
  currentPrefs = normalizePreferences({ ...currentPrefs, ...patch });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(currentPrefs));
  } catch {
    /* ignore private mode */
  }
  notify();
}

export function resetUiPreferences(): void {
  currentPrefs = { ...DEFAULT_UI_PREFERENCES };
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore private mode */
  }
  notify();
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return;
    currentPrefs = readStoredPreferences();
    notify();
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useUiPreferences(): UiPreferences {
  return useSyncExternalStore(subscribe, getUiPreferences, getUiPreferences);
}

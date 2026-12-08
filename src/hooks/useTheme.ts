import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { isTauri } from '@/lib/ipc';
import { applyAppearanceAttributes } from '@/lib/preferences';

export type Theme = 'dark' | 'light';
export type ThemeMode = 'system' | 'dark' | 'light';

const STORAGE_KEY = 'modelprobe:theme';

function readStoredMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
    return 'dark';
  } catch {
    return 'dark';
  }
}

function systemPrefersDark(): boolean {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return true;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function resolveTheme(mode: ThemeMode): Theme {
  if (mode === 'system') {
    return systemPrefersDark() ? 'dark' : 'light';
  }
  return mode;
}

let currentMode: ThemeMode = readStoredMode();
let currentTheme: Theme = resolveTheme(currentMode);
const listeners = new Set<() => void>();

function applyResolvedTheme(mode: ThemeMode, persist = true) {
  const resolved = resolveTheme(mode);
  currentTheme = resolved;
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', resolved === 'dark');
    applyAppearanceAttributes();
  }
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      /* private mode */
    }
  }
  if (isTauri()) {
    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) =>
        getCurrentWindow().setTheme(mode === 'system' ? null : resolved),
      )
      .catch(() => {});
  }
}

export function setThemeMode(mode: ThemeMode, persist = true) {
  if (mode === currentMode && resolveTheme(mode) === currentTheme) return;
  currentMode = mode;
  applyResolvedTheme(mode, persist);
  for (const listener of listeners) listener();
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return;
    const raw = event.newValue;
    const next: ThemeMode =
      raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'dark';
    setThemeMode(next, false);
  });

  if (typeof window.matchMedia === 'function') {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', () => {
      if (currentMode === 'system') {
        applyResolvedTheme('system', false);
        for (const listener of listeners) listener();
      }
    });
  }
}

export function bootTheme(): void {
  if (typeof document === 'undefined') return;
  currentTheme = resolveTheme(currentMode);
  document.documentElement.classList.toggle('dark', currentTheme === 'dark');
  applyAppearanceAttributes();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => currentTheme;
const getModeSnapshot = () => currentMode;

export function useThemeMode(): [ThemeMode, (next: ThemeMode) => void, Theme] {
  const mode = useSyncExternalStore(
    subscribe,
    getModeSnapshot,
    getModeSnapshot,
  );
  const resolved = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const update = useCallback((next: ThemeMode) => {
    setThemeMode(next);
  }, []);
  return [mode, update, resolved];
}

export function useTheme(): [Theme, () => void] {
  const theme = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    applyResolvedTheme(currentMode, false);
  }, []);

  const toggle = useCallback(() => {
    setThemeMode(currentTheme === 'dark' ? 'light' : 'dark');
  }, []);

  return [theme, toggle];
}

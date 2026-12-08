import { useSyncExternalStore } from 'react';
import type { DownloadEvent } from '@tauri-apps/plugin-updater';
import { isTauri } from '@/lib/ipc';

const GITHUB_RELEASES_LATEST_API =
  'https://api.github.com/repos/james-6-23/ModelProbe/releases/latest';
const GITHUB_RELEASES_PAGE =
  'https://github.com/james-6-23/ModelProbe/releases/latest';

export type UpdaterPhase =
  | 'idle'
  | 'checking'
  | 'upToDate'
  | 'available'
  | 'downloading'
  | 'readyToRestart'
  | 'error';

export interface UpdaterSnapshot {
  phase: UpdaterPhase;
  currentVersion: string;
  latestVersion: string | null;
  releaseNotes: string | null;
  releaseDate: string | null;
  mode: 'native' | 'external';
  externalUrl: string | null;
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  lastCheckedAt: string | null;
  errorMessage: string | null;
}

export interface UpdaterHandle {
  version: string;
  date?: string;
  body?: string;
  downloadAndInstall: (
    onEvent?: (event: DownloadEvent) => void,
  ) => Promise<void>;
  close: () => Promise<void>;
}

export interface UpdaterTestDriver {
  getVersion?: () => Promise<string> | string;
  check: () => Promise<UpdaterHandle | null>;
  relaunch?: () => Promise<void>;
}

const FALLBACK_VERSION =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.0';

let testDriver: UpdaterTestDriver | null = null;
let pendingHandle: UpdaterHandle | null = null;
let inFlightCheck: Promise<UpdaterSnapshot> | null = null;

function createInitialSnapshot(): UpdaterSnapshot {
  return {
    phase: 'idle',
    currentVersion: FALLBACK_VERSION,
    latestVersion: null,
    releaseNotes: null,
    releaseDate: null,
    mode: 'native',
    externalUrl: null,
    downloadedBytes: 0,
    totalBytes: null,
    percent: null,
    lastCheckedAt: null,
    errorMessage: null,
  };
}

let state: UpdaterSnapshot = createInitialSnapshot();
const listeners = new Set<() => void>();

function setState(patch: Partial<UpdaterSnapshot>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getUpdaterSnapshot(): UpdaterSnapshot {
  return state;
}

export function useAppUpdater(): UpdaterSnapshot {
  return useSyncExternalStore(
    subscribe,
    getUpdaterSnapshot,
    getUpdaterSnapshot,
  );
}

/** Parses `v1.2.3` or `1.2.3-beta.1` and returns true if `candidate > current`. */
export function isNewerSemver(candidate: string, current: string): boolean {
  const clean = (v: string) => v.trim().replace(/^v/i, '');
  const [candCore = '0.0.0', candPre] = clean(candidate).split('-', 2);
  const [currCore = '0.0.0', currPre] = clean(current).split('-', 2);

  const candNums = candCore.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const currNums = currCore.split('.').map((n) => Number.parseInt(n, 10) || 0);

  for (let i = 0; i < 3; i += 1) {
    const a = candNums[i] ?? 0;
    const b = currNums[i] ?? 0;
    if (a > b) return true;
    if (a < b) return false;
  }

  // Stable > pre-release for equal core numbers (e.g. 0.2.0 > 0.2.0-beta.1)
  if (!candPre && currPre) return true;
  if (candPre && !currPre) return false;
  if (candPre && currPre) return candPre.localeCompare(currPre) > 0;
  return false;
}

async function resolveCurrentVersion(): Promise<string> {
  if (testDriver?.getVersion) {
    return await testDriver.getVersion();
  }
  if (isTauri()) {
    try {
      const { getVersion } = await import('@tauri-apps/api/app');
      const v = await getVersion();
      if (v) return v;
    } catch {
      /* fallback below */
    }
  }
  return FALLBACK_VERSION;
}

async function releasePendingHandle() {
  if (pendingHandle) {
    const old = pendingHandle;
    pendingHandle = null;
    try {
      await old.close();
    } catch {
      /* ignore resource cleanup error */
    }
  }
}

async function checkGithubFallback(
  currentVersion: string,
): Promise<UpdaterSnapshot | null> {
  try {
    const res = await fetch(GITHUB_RELEASES_LATEST_API, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (res.status === 404) {
      // Repository has no published release yet — current build is latest.
      setState({
        phase: 'upToDate',
        currentVersion,
        latestVersion: currentVersion,
        releaseNotes: null,
        releaseDate: null,
        externalUrl: null,
        lastCheckedAt: new Date().toISOString(),
        errorMessage: null,
      });
      return state;
    }
    if (!res.ok) return null;

    const json = (await res.json()) as {
      tag_name?: string;
      body?: string;
      published_at?: string;
      html_url?: string;
    };
    const remoteVer = (json.tag_name ?? '').replace(/^v/i, '');
    if (remoteVer && isNewerSemver(remoteVer, currentVersion)) {
      setState({
        phase: 'available',
        currentVersion,
        latestVersion: remoteVer,
        releaseNotes: json.body ?? null,
        releaseDate: json.published_at ?? null,
        mode: 'external',
        externalUrl: json.html_url ?? GITHUB_RELEASES_PAGE,
        downloadedBytes: 0,
        totalBytes: null,
        percent: null,
        lastCheckedAt: new Date().toISOString(),
        errorMessage: null,
      });
      return state;
    }

    setState({
      phase: 'upToDate',
      currentVersion,
      latestVersion: currentVersion,
      releaseNotes: null,
      releaseDate: null,
      externalUrl: null,
      lastCheckedAt: new Date().toISOString(),
      errorMessage: null,
    });
    return state;
  } catch {
    return null;
  }
}

export async function checkForAppUpdates(): Promise<UpdaterSnapshot> {
  if (inFlightCheck) return inFlightCheck;

  inFlightCheck = (async () => {
    const currentVersion = await resolveCurrentVersion();
    await releasePendingHandle();
    setState({
      phase: 'checking',
      currentVersion,
      errorMessage: null,
    });

    try {
      if (testDriver) {
        const update = await testDriver.check();
        if (update) {
          pendingHandle = update;
          setState({
            phase: 'available',
            currentVersion,
            latestVersion: update.version,
            releaseNotes: update.body ?? null,
            releaseDate: update.date ?? null,
            mode: 'native',
            externalUrl: null,
            downloadedBytes: 0,
            totalBytes: null,
            percent: null,
            lastCheckedAt: new Date().toISOString(),
            errorMessage: null,
          });
        } else {
          setState({
            phase: 'upToDate',
            currentVersion,
            latestVersion: currentVersion,
            releaseNotes: null,
            releaseDate: null,
            externalUrl: null,
            lastCheckedAt: new Date().toISOString(),
            errorMessage: null,
          });
        }
        return state;
      }

      if (!isTauri()) {
        // Web / Mock preview mode
        setState({
          phase: 'upToDate',
          currentVersion,
          latestVersion: currentVersion,
          releaseNotes: null,
          releaseDate: null,
          externalUrl: null,
          lastCheckedAt: new Date().toISOString(),
          errorMessage: null,
        });
        return state;
      }

      const { check } = await import('@tauri-apps/plugin-updater');
      const update = await check({ timeout: 15_000 });
      if (update) {
        pendingHandle = update;
        setState({
          phase: 'available',
          currentVersion,
          latestVersion: update.version,
          releaseNotes: update.body ?? null,
          releaseDate: update.date ?? null,
          mode: 'native',
          externalUrl: null,
          downloadedBytes: 0,
          totalBytes: null,
          percent: null,
          lastCheckedAt: new Date().toISOString(),
          errorMessage: null,
        });
        return state;
      }

      setState({
        phase: 'upToDate',
        currentVersion,
        latestVersion: currentVersion,
        releaseNotes: null,
        releaseDate: null,
        externalUrl: null,
        lastCheckedAt: new Date().toISOString(),
        errorMessage: null,
      });
      return state;
    } catch (err) {
      // Fallback to GitHub Releases API if latest.json does not exist yet (e.g. before first release)
      const fallback = await checkGithubFallback(currentVersion);
      if (fallback) return fallback;

      const message = err instanceof Error ? err.message : String(err);
      setState({
        phase: 'error',
        currentVersion,
        lastCheckedAt: new Date().toISOString(),
        errorMessage: message,
      });
      return state;
    } finally {
      inFlightCheck = null;
    }
  })();

  return inFlightCheck;
}

export async function openReleaseDownloadPage(
  url?: string | null,
): Promise<void> {
  const target = url || state.externalUrl || GITHUB_RELEASES_PAGE;
  if (isTauri()) {
    try {
      const { openUrl } = await import('@tauri-apps/plugin-opener');
      await openUrl(target);
      return;
    } catch {
      /* fallback */
    }
  }
  if (typeof window !== 'undefined') {
    window.open(target, '_blank', 'noopener,noreferrer');
  }
}

export async function installAppUpdate(): Promise<UpdaterSnapshot> {
  if (state.phase === 'available' && state.mode === 'external') {
    await openReleaseDownloadPage(state.externalUrl);
    return state;
  }

  const handle = pendingHandle;
  if (!handle) return state;

  let downloaded = 0;
  let total: number | null = null;
  setState({
    phase: 'downloading',
    downloadedBytes: 0,
    totalBytes: null,
    percent: 0,
    errorMessage: null,
  });

  try {
    await handle.downloadAndInstall((event) => {
      if (event.event === 'Started') {
        total = event.data.contentLength ?? null;
        setState({
          totalBytes: total,
          percent: total && total > 0 ? 0 : null,
        });
      } else if (event.event === 'Progress') {
        downloaded += event.data.chunkLength;
        const pct =
          total && total > 0
            ? Math.min(100, Math.round((downloaded / total) * 100))
            : null;
        setState({
          downloadedBytes: downloaded,
          totalBytes: total,
          percent: pct,
        });
      } else if (event.event === 'Finished') {
        setState({
          percent: 100,
        });
      }
    });

    pendingHandle = null;
    setState({
      phase: 'readyToRestart',
      percent: 100,
    });
    return state;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    setState({
      phase: 'error',
      errorMessage: message,
    });
    return state;
  }
}

export async function restartToApplyUpdate(): Promise<void> {
  if (testDriver?.relaunch) {
    await testDriver.relaunch();
    return;
  }
  if (isTauri()) {
    const { relaunch } = await import('@tauri-apps/plugin-process');
    await relaunch();
  }
}

export function __setUpdaterDriverForTests(
  driver: UpdaterTestDriver | null,
): void {
  testDriver = driver;
  pendingHandle = null;
  inFlightCheck = null;
  state = createInitialSnapshot();
  for (const listener of listeners) listener();
}

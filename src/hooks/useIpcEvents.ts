import { useQueryClient } from '@tanstack/react-query';
import type { Settings } from '@/lib/ipc';
import { queryKeys } from './useIpc';
import { useTauriEvent } from './useTauriEvent';

/**
 * Mirrors backend push events into the query cache. Mounted once at the app
 * root so every screen sees the same, current data.
 */
export function useIpcEventBridge(): void {
  const qc = useQueryClient();

  useTauriEvent('settings:updated', (settings: Settings) => {
    qc.setQueryData(queryKeys.settings, settings);
  });
}

import { afterEach, describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { __setIpcForTests, type IpcApi } from '@/lib/ipc';
import { createMockIpc } from '@/lib/ipc/mock';
import { useIpcEventBridge } from './useIpcEvents';
import { queryKeys } from './useIpc';

/**
 * A hand-driven IPC stub, so the tests decide exactly when an event fires.
 */
function makeControllableIpc() {
  const base = createMockIpc({ liveEvents: false, latency: 0 });
  const handlers = new Map<string, Set<(p: never) => void>>();

  const ipc: IpcApi = {
    ...base,
    listen: async (event, handler) => {
      const set = handlers.get(event) ?? new Set();
      set.add(handler as (p: never) => void);
      handlers.set(event, set);
      return () => set.delete(handler as (p: never) => void);
    },
  };

  const emit = (event: string, payload: unknown) => {
    for (const handler of handlers.get(event) ?? []) {
      (handler as (p: unknown) => void)(payload);
    }
  };

  const listenerCount = (event: string) => handlers.get(event)?.size ?? 0;

  return { ipc, emit, listenerCount };
}

afterEach(() => {
  __setIpcForTests(null);
});

describe('useIpcEventBridge', () => {
  it('writes settings:updated payloads into the settings query cache', async () => {
    const harness = makeControllableIpc();
    __setIpcForTests(harness.ipc);
    const qc = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );

    renderHook(() => useIpcEventBridge(), { wrapper });
    await waitFor(() =>
      expect(harness.listenerCount('settings:updated')).toBe(1),
    );

    act(() => harness.emit('settings:updated', { language: 'en' }));
    expect(qc.getQueryData(queryKeys.settings)).toEqual({ language: 'en' });
  });
});

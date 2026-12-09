/**
 * Every IPC call the UI makes for shared data goes through a hook in this
 * file. Components do not call `getIpc()` for cached data themselves — that
 * keeps cache keys in one place.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { getIpc } from '@/lib/ipc';
import type {
  ModelRecordPage,
  ProbeHistoryPage,
  ProbeHistoryQuery,
  ProbeRunDetail,
  Settings,
} from '@/lib/ipc';

export const queryKeys = {
  settings: ['settings'] as const,
  /** Prefix shared by every verification-history query. */
  probeHistoryAll: ['probeHistory'] as const,
  probeHistory: (query: ProbeHistoryQuery) =>
    ['probeHistory', 'page', query] as const,
  /** Per-model ledger for the history "model view". */
  modelRecords: (query: ProbeHistoryQuery) =>
    ['probeHistory', 'modelRecords', query] as const,
  probeRunDetail: (id: string | null) =>
    ['probeHistory', 'detail', id] as const,
};

// --- settings --------------------------------------------------------------

export function useSettings<T = Settings>(
  select?: (settings: Settings) => T,
): UseQueryResult<T> {
  return useQuery({
    queryKey: queryKeys.settings,
    queryFn: () => getIpc().settingsGet(),
    select,
  });
}

export function useUpdateSettings(): UseMutationResult<
  Settings,
  Error,
  Partial<Settings>
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<Settings>) => getIpc().settingsUpdate(patch),
    onSuccess: (settings) => {
      qc.setQueryData(queryKeys.settings, settings);
    },
  });
}

// --- verification history ---------------------------------------------------

export function useProbeHistory(
  query: ProbeHistoryQuery,
): UseQueryResult<ProbeHistoryPage> {
  return useQuery({
    queryKey: queryKeys.probeHistory(query),
    queryFn: () => getIpc().testerHistoryQuery(query),
    placeholderData: (prev) => prev,
  });
}

/** The per-model verification ledger (history "model view"). */
export function useModelProbeRecords(
  query: ProbeHistoryQuery,
): UseQueryResult<ModelRecordPage> {
  return useQuery({
    queryKey: queryKeys.modelRecords(query),
    queryFn: () => getIpc().testerHistoryModelRecords(query),
    placeholderData: (prev) => prev,
  });
}

export function useProbeRunDetail(
  id: string | null,
): UseQueryResult<ProbeRunDetail | null> {
  return useQuery({
    queryKey: queryKeys.probeRunDetail(id),
    queryFn: () => (id ? getIpc().testerHistoryGet({ id }) : null),
    enabled: id !== null,
    // A recorded run never changes except for its pin.
    staleTime: 60_000,
  });
}

/** Refetch every history list and detail (after a run, pin, delete…). */
export function useInvalidateProbeHistory(): () => Promise<void> {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: queryKeys.probeHistoryAll });
}

export function useSetProbeRunPinned(): UseMutationResult<
  { ok: boolean },
  Error,
  { id: string; pinned: boolean }
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input) => getIpc().testerHistorySetPinned(input),
    onSettled: () =>
      qc.invalidateQueries({ queryKey: queryKeys.probeHistoryAll }),
  });
}

export function useDeleteProbeRun(): UseMutationResult<
  { ok: true },
  Error,
  string
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id) => getIpc().testerHistoryDelete({ id }),
    onSettled: () =>
      qc.invalidateQueries({ queryKey: queryKeys.probeHistoryAll }),
  });
}

export function useClearProbeHistory(): UseMutationResult<
  { deleted: number },
  Error,
  { includePinned: boolean }
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input) => getIpc().testerHistoryClear(input),
    onSettled: () =>
      qc.invalidateQueries({ queryKey: queryKeys.probeHistoryAll }),
  });
}

/**
 * Copy text through the Rust clipboard (same path as the Lab report copy).
 * Only ever pass text that is already safe to share — no plaintext keys.
 */
export function copyTextViaBackend(text: string): Promise<{ ok: true }> {
  return getIpc().testerCopyReport({
    reportMasked: text,
    reportTemplateWithKeyPlaceholder: null,
    includeFullKey: false,
    auth: { kind: 'none' },
  });
}

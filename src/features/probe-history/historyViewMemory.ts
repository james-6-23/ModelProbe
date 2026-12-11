import type {
  ProbeErrorCategory,
  ProbeHistoryOutcome,
  ProtocolKind,
} from '@/lib/ipc/types';
import type { HistoryGroupMode, HistoryTimeRange } from './historyFormat';

/**
 * The history screen unmounts whenever another screen is shown, so its
 * search, filters, selection, loaded pages and list scroll would otherwise
 * reset on every visit (e.g. after "Re-test" sends you to the Lab and back).
 * This module-level snapshot survives for the app session; it is
 * deliberately not persisted to disk.
 */
export interface HistoryViewMemory {
  searchInput: string;
  range: HistoryTimeRange;
  outcome: ProbeHistoryOutcome;
  protocol: ProtocolKind | 'all';
  errorCategory: ProbeErrorCategory | null;
  modelFilter: string | null;
  pinnedOnly: boolean;
  groupMode: HistoryGroupMode;
  pages: number;
  selectedId: string | null;
  listScrollTop: number;
}

const DEFAULTS: HistoryViewMemory = {
  searchInput: '',
  range: 'all',
  outcome: 'all',
  protocol: 'all',
  errorCategory: null,
  modelFilter: null,
  pinnedOnly: false,
  groupMode: 'timeline',
  pages: 1,
  selectedId: null,
  listScrollTop: 0,
};

let memory: HistoryViewMemory = { ...DEFAULTS };

export function readHistoryViewMemory(): HistoryViewMemory {
  return memory;
}

export function writeHistoryViewMemory(
  patch: Partial<HistoryViewMemory>,
): void {
  memory = { ...memory, ...patch };
}

export function resetHistoryViewMemory(): void {
  memory = { ...DEFAULTS };
}

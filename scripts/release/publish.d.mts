export interface CommitEntry {
  fullSha: string;
  shortSha: string;
  subject: string;
  body?: string;
}

export interface HistoryOverride {
  prevTag: string | null;
  commits: CommitEntry[];
}

export function formatSimpleCommitList(commits: CommitEntry[]): string[];

export function buildInAppUpdateNotes(
  version: string,
  tag: string,
  repository?: string,
  historyOverride?: HistoryOverride | null,
): string;

export function buildReleaseNotes(
  version: string,
  tag: string,
  repository?: string,
  historyOverride?: HistoryOverride | null,
): string;

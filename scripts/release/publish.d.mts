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

export interface CategorizedCommitGroups {
  features: string[];
  improvements: string[];
  fixes: string[];
  maintenance: string[];
}

export function categorizeCommits(
  commits: CommitEntry[],
  repository?: string,
): CategorizedCommitGroups;

export function formatCategorizedChangelog(options: {
  commits: CommitEntry[];
  prevTag?: string | null;
  tag: string;
  repository?: string;
  allowHtmlDetails?: boolean;
}): string;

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

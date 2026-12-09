/**
 * Candidate ordering for the Key Pool's "lightweight benchmark model" picker.
 *
 * The upstream `/v1/models` feed arrives in provider order, which buries the
 * cheap chat models under image / voice / moderation rows and dated legacy
 * snapshots — exactly what the screenshot feedback complained about. The
 * per-key ping probe only needs *some* working text model, so we re-rank:
 *
 *   0. text models from a lightweight family (`…-mini`, `…-luna`)
 *   1. legacy-family lightweight models (`gpt-4o-mini` …)
 *   2. other text models, newest generation / snapshot first
 *   3. legacy or ancient text models (`o3-*`, `gpt-4o-*`, pre-2025 snapshots)
 *   4. non-text utilities (image / tts / realtime / moderation / …)
 *
 * Within a tier, rolling aliases (no `-YYYY-MM-DD` snapshot date, i.e. the
 * upstream's current pointer) outrank dated snapshots, then higher generation
 * numbers win, then the upstream order keeps things stable.
 *
 * `benchmarkPickerCandidates` additionally drops the tier-4 utility rows
 * (image gen / voice / moderation …) from the picker pool — a 1-token text
 * ping can never use them — and only keeps them when the endpoint exposes
 * nothing else, so the select is never empty.
 */

import type { DiscoveredModel } from '@/lib/ipc/types';

/** Utility modalities that never make sense as a 1-token text ping target. */
const NON_TEXT_MARKERS = [
  'image',
  'tts',
  'realtime',
  'transcribe',
  'whisper',
  'moderation',
  'embedding',
  'rerank',
  'audio',
  'dall-e',
  'video',
  'music',
] as const;

/** Generations that count as "远古" (ancient) regardless of snapshot dates. */
const LEGACY_FAMILIES = [
  'gpt-4o',
  'gpt-4-',
  'gpt-3',
  'o1-',
  'o3-',
  'omni-',
  'tts-',
  'whisper',
  'dall-e',
  'babbage',
  'davinci',
  'text-embedding',
  'text-similarity',
] as const;

/** Name segments marking a lightweight family. */
const LIGHTWEIGHT_SEGMENTS = new Set(['mini', 'luna']);

/** Dated snapshots older than this year are treated as ancient. */
const ANCIENT_SNAPSHOT_YEAR = 2025;

export function modelLeaf(id: string): string {
  return (id.trim().split('/').pop() ?? id.trim()).toLowerCase();
}

function isTextModel(leaf: string): boolean {
  return !NON_TEXT_MARKERS.some((marker) => leaf.includes(marker));
}

function isLightweightFamily(leaf: string): boolean {
  return leaf
    .split(/[-._]/)
    .some((segment) => LIGHTWEIGHT_SEGMENTS.has(segment));
}

function isLegacyFamily(leaf: string): boolean {
  return LEGACY_FAMILIES.some((family) => leaf.startsWith(family));
}

function isAncient(leaf: string): boolean {
  const dated = leaf.match(/-(\d{4})(?:-(\d{2}))?(?:-\d{2})?$/);
  if (dated && Number(dated[1]) < ANCIENT_SNAPSHOT_YEAR) return true;
  return isLegacyFamily(leaf);
}

/** Rolling aliases carry no snapshot date and point at upstream's current model. */
function snapshotRank(leaf: string): number {
  const dated = leaf.match(/-(\d{4})-(\d{2})(?:-\d{2})?$/);
  if (!dated) return Number.MAX_SAFE_INTEGER;
  return Number(dated[1]) * 100 + Number(dated[2] ?? '01');
}

/** Coarse generation score (`gpt-6` → 600, `gpt-5.6` → 506) for tie-breaks. */
function generationRank(leaf: string): number {
  const match = leaf.match(/(\d+)(?:[.-](\d+))?/);
  if (!match) return 0;
  return Number(match[1]) * 100 + Number(match[2] ?? 0);
}

function tierOf(leaf: string): number {
  const text = isTextModel(leaf);
  const lightweight = isLightweightFamily(leaf);
  const ancient = isAncient(leaf);
  if (text && lightweight && !ancient) return 0;
  if (text && lightweight) return 1;
  if (text && !ancient) return 2;
  if (text) return 3;
  return 4;
}

/** Returns the models re-ranked for the lightweight benchmark picker. */
export function rankBenchmarkModels(
  models: readonly DiscoveredModel[],
): DiscoveredModel[] {
  return models
    .map((model, index) => ({ model, index, leaf: modelLeaf(model.id) }))
    .sort((a, b) => {
      const tierA = tierOf(a.leaf);
      const tierB = tierOf(b.leaf);
      if (tierA !== tierB) return tierA - tierB;

      const snapA = snapshotRank(a.leaf);
      const snapB = snapshotRank(b.leaf);
      if (snapA !== snapB) return snapB - snapA;

      const genA = generationRank(a.leaf);
      const genB = generationRank(b.leaf);
      if (genA !== genB) return genB - genA;

      return a.index - b.index;
    })
    .map((entry) => entry.model);
}

/**
 * The picker pool: ranked text models only. Utility rows (image / voice /
 * moderation …) stay in the ranking for reference but are dropped here,
 * falling back to the full list when an endpoint exposes nothing textual.
 */
export function benchmarkPickerCandidates(
  models: readonly DiscoveredModel[],
): DiscoveredModel[] {
  const ranked = rankBenchmarkModels(models);
  const textOnly = ranked.filter((model) => tierOf(modelLeaf(model.id)) < 4);
  return textOnly.length > 0 ? textOnly : ranked;
}

/** First candidate of the picker pool — what "auto" pings by default. */
export function pickBenchmarkModel(
  models: readonly DiscoveredModel[],
): string | null {
  return benchmarkPickerCandidates(models)[0]?.id ?? null;
}

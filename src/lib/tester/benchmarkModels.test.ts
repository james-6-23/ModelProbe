import { describe, expect, it } from 'vitest';
import type { DiscoveredModel } from '@/lib/ipc/types';
import {
  benchmarkPickerCandidates,
  pickBenchmarkModel,
  rankBenchmarkModels,
} from './benchmarkModels';

function model(id: string, skipBatchByDefault = false): DiscoveredModel {
  return {
    id,
    ownedBy: null,
    supportedProtocols: ['openaiChat'],
    capabilities: [],
    skipBatchByDefault,
  };
}

/** The upstream order from the reported screenshot. */
const UPSTREAM_ORDER = [
  'o3-2025-04-16',
  'gpt-5.2-2025-12-11',
  'gpt-4.1-mini',
  'gpt-4o-mini',
  'gpt-image-2.5-sunburst',
  'gpt-image-2.5-flare-2026-09-08',
  'gpt-6-luna',
  'gpt-6-astra-healthcare',
  'gpt-realtime-2.1-mini',
  'tts-1',
  'gpt-5-mini',
  'omni-moderation-2024-09-26',
  'gpt-5-mini-2025-08-07',
  'gpt-realtime-2025-08-28',
  'gpt-5.4-2026-03-05',
  'gpt-live-transcribe',
  'gpt-5-nano',
  'gpt-5.6-luna',
  'gpt-image-2.5-sunburst-2026-09-08',
  'gpt-image-2.6-flare',
  'gpt-4o-2024-11-20',
  'omni-moderation-latest',
  'gpt-realtime',
  'tts-1-hd',
  'gpt-realtime-1.5',
];

const ids = (list: DiscoveredModel[]) => list.map((m) => m.id);

describe('rankBenchmarkModels', () => {
  it('leads with lightweight text models, rolling aliases before dated snapshots', () => {
    const ranked = ids(
      rankBenchmarkModels(UPSTREAM_ORDER.map((id) => model(id))),
    );

    expect(ranked.slice(0, 5)).toEqual([
      'gpt-6-luna',
      'gpt-5.6-luna',
      'gpt-5-mini',
      'gpt-4.1-mini',
      'gpt-5-mini-2025-08-07',
    ]);
    // Legacy-family lightweight still outranks everything non-lightweight.
    expect(ranked[5]).toBe('gpt-4o-mini');
  });

  it('keeps other current text models above legacy and non-text rows', () => {
    const ranked = ids(
      rankBenchmarkModels(UPSTREAM_ORDER.map((id) => model(id))),
    );

    const firstText = (id: string) => ranked.indexOf(id);
    expect(firstText('gpt-6-astra-healthcare')).toBeLessThan(
      firstText('gpt-5.4-2026-03-05'),
    );
    expect(firstText('gpt-5.4-2026-03-05')).toBeLessThan(
      firstText('o3-2025-04-16'),
    );
    expect(firstText('o3-2025-04-16')).toBeLessThan(
      firstText('gpt-4o-2024-11-20'),
    );
    expect(firstText('gpt-4o-2024-11-20')).toBeLessThan(
      firstText('gpt-image-2.5-sunburst'),
    );
    expect(firstText('tts-1')).toBeGreaterThan(firstText('gpt-5.4-2026-03-05'));
  });

  it('never lets image / voice / moderation rows beat a text model', () => {
    const ranked = ids(
      rankBenchmarkModels(UPSTREAM_ORDER.map((id) => model(id))),
    );
    const lastText = Math.max(
      ...ranked
        .map((id, index) => ({ id, index }))
        .filter(
          ({ id }) =>
            !/image|tts|realtime|transcribe|moderation/.test(id.toLowerCase()),
        )
        .map(({ index }) => index),
    );
    const firstUtility = ranked.findIndex((id) =>
      /image|tts|realtime|transcribe|moderation/.test(id.toLowerCase()),
    );
    expect(firstUtility).toBeGreaterThan(lastText);
  });

  it('is stable for equal-tier models and preserves the input set', () => {
    const ranked = rankBenchmarkModels(UPSTREAM_ORDER.map((id) => model(id)));
    expect(ranked).toHaveLength(UPSTREAM_ORDER.length);
    expect(new Set(ids(ranked))).toEqual(new Set(UPSTREAM_ORDER));
  });

  it('ranks lightweight families above flagships on single-family endpoints', () => {
    const ranked = ids(
      rankBenchmarkModels(
        ['gpt-6-astra', 'gpt-5.4', 'gpt-5-mini', 'gpt-5.6-luna'].map((id) =>
          model(id),
        ),
      ),
    );
    expect(ranked[0]).toBe('gpt-5.6-luna');
    expect(ranked[1]).toBe('gpt-5-mini');
  });
});

describe('benchmarkPickerCandidates', () => {
  it('drops image / voice / moderation rows when text models exist', () => {
    const pool = ids(
      benchmarkPickerCandidates(UPSTREAM_ORDER.map((id) => model(id))),
    );

    expect(
      pool.some((id) =>
        /image|tts|realtime|transcribe|moderation|embedding/.test(id),
      ),
    ).toBe(false);
    expect(pool).toHaveLength(12);
    expect(pool[0]).toBe('gpt-6-luna');
  });

  it('falls back to the full list when an endpoint only exposes utilities', () => {
    const pool = ids(
      benchmarkPickerCandidates(
        ['tts-1', 'gpt-image-2.6-flare'].map((id) => model(id)),
      ),
    );

    expect(pool).toEqual(['gpt-image-2.6-flare', 'tts-1']);
  });
});

describe('pickBenchmarkModel', () => {
  it('pings the top lightweight candidate', () => {
    expect(pickBenchmarkModel(UPSTREAM_ORDER.map((id) => model(id)))).toBe(
      'gpt-6-luna',
    );
  });

  it('pings a utility model only when nothing textual exists', () => {
    expect(
      pickBenchmarkModel(
        ['tts-1', 'gpt-image-2.6-flare'].map((id) => model(id)),
      ),
    ).toBe('gpt-image-2.6-flare');
  });

  it('falls back to the first ranked model when nothing is lightweight', () => {
    expect(
      pickBenchmarkModel(['gpt-5.4', 'tts-1'].map((id) => model(id))),
    ).toBe('gpt-5.4');
  });

  it('returns null for an empty catalog', () => {
    expect(pickBenchmarkModel([])).toBeNull();
  });
});

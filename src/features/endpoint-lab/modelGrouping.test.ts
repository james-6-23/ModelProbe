import { describe, expect, it } from 'vitest';
import type { DiscoveredModel } from '@/lib/ipc/types';
import { buildModelPrefixGroups, deriveModelPrefix } from './modelGrouping';

function makeModel(id: string, skipBatchByDefault = false): DiscoveredModel {
  return {
    id,
    ownedBy: null,
    supportedProtocols: ['openaiChat'],
    capabilities: [],
    skipBatchByDefault,
  };
}

describe('modelGrouping', () => {
  it('derives generation/series sub-prefixes (gpt-6-*, gpt-5-*, gpt-4o-*, claude-5-*, gemini-2.5-*)', () => {
    expect(deriveModelPrefix('gpt-6-astra', 'subPrefix').label).toBe('gpt-6-*');
    expect(deriveModelPrefix('openai/gpt-6.2-sol', 'subPrefix').label).toBe(
      'gpt-6-*',
    );
    expect(deriveModelPrefix('gpt-5.5-2026-04-23', 'subPrefix').label).toBe(
      'gpt-5-*',
    );
    expect(deriveModelPrefix('gpt-5', 'subPrefix').label).toBe('gpt-5-*');
    expect(deriveModelPrefix('gpt-4o-2024-11-20', 'subPrefix').label).toBe(
      'gpt-4o-*',
    );
    expect(deriveModelPrefix('gpt-4.1-mini', 'subPrefix').label).toBe(
      'gpt-4-*',
    );
    expect(deriveModelPrefix('gpt-3.5-turbo', 'subPrefix').label).toBe(
      'gpt-3.5-*',
    );
    expect(deriveModelPrefix('gpt-realtime-1.5', 'subPrefix').label).toBe(
      'gpt-realtime-*',
    );
    expect(deriveModelPrefix('gpt-image-2', 'subPrefix').label).toBe(
      'gpt-image-*',
    );
    expect(deriveModelPrefix('o3-mini', 'subPrefix').label).toBe('o3-*');
    expect(deriveModelPrefix('claude-sonnet-4-5', 'subPrefix').label).toBe(
      'claude-4-*',
    );
    expect(deriveModelPrefix('claude-fable-5-2', 'subPrefix').label).toBe(
      'claude-5-*',
    );
    expect(deriveModelPrefix('claude-3.7-sonnet', 'subPrefix').label).toBe(
      'claude-3-*',
    );
    expect(deriveModelPrefix('gemini-2.5-pro', 'subPrefix').label).toBe(
      'gemini-2.5-*',
    );
    expect(deriveModelPrefix('deepseek-r1-0528', 'subPrefix').label).toBe(
      'deepseek-r1-*',
    );
    expect(deriveModelPrefix('qwen3-235b-a22b', 'subPrefix').label).toBe(
      'qwen3-*',
    );
    expect(deriveModelPrefix('omni-moderation-latest', 'subPrefix').label).toBe(
      'omni-moderation-*',
    );
    expect(deriveModelPrefix('tts-1-hd', 'subPrefix').label).toBe('tts-*');
  });

  it('derives root family prefixes in majorPrefix mode (gpt-*, claude-*, gemini-*, chat-*)', () => {
    expect(deriveModelPrefix('gpt-6.2-sol', 'majorPrefix').label).toBe('gpt-*');
    expect(deriveModelPrefix('gpt-4o-2024-11-20', 'majorPrefix').label).toBe(
      'gpt-*',
    );
    expect(deriveModelPrefix('gpt-image-1', 'majorPrefix').label).toBe('gpt-*');
    expect(deriveModelPrefix('claude-sonnet-4-5', 'majorPrefix').label).toBe(
      'claude-*',
    );
    expect(deriveModelPrefix('gemini-2.5-pro', 'majorPrefix').label).toBe(
      'gemini-*',
    );
    expect(deriveModelPrefix('chat-latest', 'majorPrefix').label).toBe(
      'chat-*',
    );
  });

  it('orders newest generations first and sinks all-skipped utility groups to the bottom', () => {
    const unordered = [
      makeModel('gpt-4o-2024-11-20'),
      makeModel('omni-moderation-latest', true),
      makeModel('gpt-realtime', true),
      makeModel('tts-1-hd', true),
      makeModel('gpt-realtime-2', true),
      makeModel('gpt-5-search-api'),
      makeModel('gpt-5.5-2026-04-23'),
      makeModel('gpt-6.1-terra'),
      makeModel('gpt-6.2-sol'),
    ];

    const subGroups = buildModelPrefixGroups(unordered, 'subPrefix', false);
    expect(subGroups.map((g) => g.label)).toEqual([
      'gpt-6-*',
      'gpt-5-*',
      'gpt-4o-*',
      'gpt-realtime-*',
      'omni-moderation-*',
      'tts-*',
    ]);
    expect(subGroups[0]?.models.map((m) => m.id)).toEqual([
      'gpt-6.2-sol',
      'gpt-6.1-terra',
    ]);
    expect(subGroups[1]?.models.map((m) => m.id)).toEqual([
      'gpt-5.5-2026-04-23',
      'gpt-5-search-api',
    ]);
    expect(subGroups[3]?.allSkippedByDefault).toBe(true);

    const majorGroups = buildModelPrefixGroups(unordered, 'majorPrefix', false);
    expect(majorGroups.map((g) => g.label)).toEqual([
      'gpt-*',
      'omni-moderation-*',
      'tts-*',
    ]);
    // Within gpt-*, eligible chat models exclude skipped realtime models
    expect(majorGroups[0]?.eligibleIds).toEqual([
      'gpt-6.2-sol',
      'gpt-6.1-terra',
      'gpt-5.5-2026-04-23',
      'gpt-5-search-api',
      'gpt-4o-2024-11-20',
    ]);
  });
});

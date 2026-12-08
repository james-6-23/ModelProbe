import { describe, expect, it } from 'vitest';
import fixtures from '../../../fixtures/tester_parser_fixtures.json';
import {
  detectMaskedKeyTokens,
  extractHost,
  isLocalEndpointUrl,
  maskApiKey,
  parseEndpointInput,
} from './parser';

describe('parseEndpointInput (shared golden fixtures)', () => {
  it('contains all 18 golden fixture cases', () => {
    expect(fixtures).toHaveLength(18);
  });

  for (const fixture of fixtures) {
    it(`matches golden fixture: ${fixture.name}`, () => {
      const actual = parseEndpointInput(fixture.input);
      expect(actual).toEqual(fixture.expected);
    });
  }
});

describe('maskApiKey & URL helpers', () => {
  it('masks standard and provider-prefixed API keys safely', () => {
    expect(
      maskApiKey('sk-z8kGcmFwTESTfixtureKEY0000000000000000000000hmlc'),
    ).toBe('sk-z8kGc…hmlc');
    expect(maskApiKey('sk-or-v1-envOpenRouterKey1234567890abcdef')).toBe(
      'sk-or-v1-envO…cdef',
    );
    expect(maskApiKey('')).toBe('');
    expect(maskApiKey('short')).toBe('sho…rt');
  });

  it('detects truncated / masked API keys in pasted snippets without false positives on full keys', () => {
    const maskedEnv = [
      'export ANTHROPIC_BASE_URL="https://api.anthropic.com"',
      'export ANTHROPIC_AUTH_TOKEN="sk-ant-api0…TwAA"',
      'export ANTHROPIC_API_KEY=""',
    ].join('\n');
    expect(detectMaskedKeyTokens(maskedEnv)).toEqual(['sk-ant-api0…TwAA']);

    expect(
      detectMaskedKeyTokens('Key1: sk-proj-abc...1234\nKey2: sk-****abcd'),
    ).toEqual(['sk-proj-abc...1234', 'sk-****abcd']);

    // Real full keys must never be flagged
    expect(
      detectMaskedKeyTokens(
        'export ANTHROPIC_AUTH_TOKEN="sk-ant-api03-realFullKey1234567890abcd"\nAIzaSyRealFullGeminiKey1234567890',
      ),
    ).toEqual([]);
  });

  it('extracts host and detects local endpoints', () => {
    expect(extractHost('https://jojocode.com/v1')).toBe('jojocode.com');
    expect(extractHost('http://127.0.0.1:11434/v1')).toBe('127.0.0.1:11434');
    expect(extractHost('not-a-url')).toBeNull();
    expect(isLocalEndpointUrl('http://127.0.0.1:11434/v1')).toBe(true);
    expect(isLocalEndpointUrl('http://localhost:1234/v1')).toBe(true);
    expect(isLocalEndpointUrl('http://192.168.1.20:8000/v1')).toBe(true);
    expect(isLocalEndpointUrl('https://jojocode.com/v1')).toBe(false);
  });
});

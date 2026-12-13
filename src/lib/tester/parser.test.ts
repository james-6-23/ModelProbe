import { describe, expect, it } from 'vitest';
import fixtures from '../../../fixtures/tester_parser_fixtures.json';
import {
  detectMaskedKeyTokens,
  extractHost,
  isLocalEndpointUrl,
  looksLikeApiKeyToken,
  maskApiKey,
  parseEndpointInput,
} from './parser';

describe('parseEndpointInput (shared golden fixtures)', () => {
  it('contains all 24 golden fixture cases', () => {
    expect(fixtures).toHaveLength(24);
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

    expect(
      detectMaskedKeyTokens(
        'Key: dahl_Fake…kL0m\nexport ANTHROPIC_AUTH_TOKEN="sk-ant-api03-realFullKey1234567890abcd"',
      ),
    ).toEqual(['dahl_Fake…kL0m']);

    // Real full keys must never be flagged
    expect(
      detectMaskedKeyTokens(
        'export ANTHROPIC_AUTH_TOKEN="sk-ant-api03-realFullKey1234567890abcd"\nAIzaSyRealFullGeminiKey1234567890\nAQ.Ab8RN6RealFullGeminiAuthKey1234567890abcdef',
      ),
    ).toEqual([]);

    expect(detectMaskedKeyTokens('AQ.Ab8R...lBrA')).toEqual(['AQ.Ab8R...lBrA']);
  });

  it('recognizes non-sk custom-prefixed and bare high-entropy key tokens safely', () => {
    expect(
      looksLikeApiKeyToken(
        'AQ.Ab8RN6BareGeminiFixtureKey1234567890abcdefghijk',
      ),
    ).toBe(true);
    expect(looksLikeApiKeyToken('AQ.short')).toBe(false);
    expect(
      looksLikeApiKeyToken('dahl_FakeFixtureKey7aB9cD2eF4gH6iJ8kL0mN'),
    ).toBe(true);
    expect(
      looksLikeApiKeyToken('DAHL_FakeFixtureKey7aB9cD2eF4gH6iJ8kL0mN'),
    ).toBe(true);
    expect(looksLikeApiKeyToken('dahl_AbCdEfGhIjKlMnOpQrStUvWxYz')).toBe(true);
    expect(looksLikeApiKeyToken('fw_3Z9kLm2Pq8Rs4Tv6Wx8Y')).toBe(true);
    expect(
      looksLikeApiKeyToken('12345678-90ab-4cde-8f01-23456789abcd', true),
    ).toBe(true);
    expect(looksLikeApiKeyToken('claude-sonnet-4-5-20250929', true)).toBe(
      false,
    );
    expect(looksLikeApiKeyToken('my_awesome_camelCaseVariable2026', true)).toBe(
      false,
    );

    const sameLineUuid = parseEndpointInput(
      'https://ark.example.com/api/v3 12345678-90ab-4cde-8f01-23456789abcd',
    );
    expect(sameLineUuid.baseUrl).toBe('https://ark.example.com/api/v3');
    expect(sameLineUuid.apiKeys).toEqual([
      '12345678-90ab-4cde-8f01-23456789abcd',
    ]);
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

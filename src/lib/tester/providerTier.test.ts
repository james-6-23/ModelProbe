import { describe, expect, it } from 'vitest';
import type { DiscoveredModel, ProbeModelResult } from '@/lib/ipc/types';
import {
  DEFAULT_ANTHROPIC_TIER_PROBE_MODEL,
  DEFAULT_OPENAI_TIER_PROBE_MODEL,
  detectTierProvider,
  formatProviderTierCompactLabel,
  formatProviderTierReportLine,
  inferProviderTierFromResult,
  inferProviderTierFromResults,
  isAnthropicEndpoint,
  isOpenAiEndpoint,
  pickTierProbeModel,
} from './providerTier';

function makeResult(
  overrides: Partial<ProbeModelResult> = {},
): ProbeModelResult {
  return {
    modelId: 'gpt-6-astra',
    protocol: 'openaiChat',
    status: 'passed',
    ttftMs: 200,
    totalMs: 420,
    outputTokens: 1,
    inputTokens: 5,
    tokensPerSec: 12,
    replyPreview: 'OK',
    fullReply: 'OK',
    returnedModel: 'gpt-6-astra',
    modelMismatch: false,
    repetitionWarning: false,
    httpStatus: 200,
    errorCategory: null,
    errorDetail: null,
    suggestedProtocol: null,
    activeProbes: [],
    responseHeaders: {},
    requestUrl: null,
    requestHeaders: {},
    requestBody: null,
    responseBody: null,
    ...overrides,
  };
}

describe('providerTier', () => {
  it('recognizes OpenAI and Anthropic endpoints, key prefixes, and headers', () => {
    expect(isOpenAiEndpoint({ baseUrl: 'https://api.openai.com/v1' })).toBe(
      true,
    );
    expect(isOpenAiEndpoint({ apiKey: 'sk-proj-fakekey1234567890' })).toBe(
      true,
    );
    expect(isOpenAiEndpoint({ apiKey: 'sk-svcacct-fakekey1234567890' })).toBe(
      true,
    );
    expect(isAnthropicEndpoint({ baseUrl: 'https://api.anthropic.com' })).toBe(
      true,
    );
    expect(
      isAnthropicEndpoint({ apiKey: 'sk-ant-api03-fakekey1234567890' }),
    ).toBe(true);
    expect(
      isAnthropicEndpoint(
        { baseUrl: 'https://proxy.example.com' },
        { 'anthropic-organization-id': 'org-123' },
      ),
    ).toBe(true);
    expect(detectTierProvider({ baseUrl: 'https://api.anthropic.com' })).toBe(
      'anthropic',
    );
    expect(detectTierProvider({ baseUrl: 'https://api.openai.com/v1' })).toBe(
      'openai',
    );
    expect(
      detectTierProvider({
        baseUrl: 'https://relay.example.com/v1',
        vendorHint: 'New API',
        apiKey: 'sk-generic1234567890',
      }),
    ).toBeNull();
  });

  it('classifies OpenAI Grow, Launch, Build, and Free/Custom tiers', () => {
    const ctx = { baseUrl: 'https://api.openai.com/v1' };

    expect(
      inferProviderTierFromResult(
        makeResult({
          responseHeaders: {
            'x-ratelimit-limit-requests': '15000',
            'x-ratelimit-limit-tokens': '2000000',
          },
        }),
        ctx,
      )?.tier,
    ).toBe('grow');

    expect(
      inferProviderTierFromResult(
        makeResult({
          responseHeaders: {
            'x-ratelimit-limit-requests': '5000',
            'x-ratelimit-limit-tokens': '4000000',
          },
        }),
        ctx,
      )?.tier,
    ).toBe('launch');

    expect(
      inferProviderTierFromResult(
        makeResult({
          responseHeaders: {
            'x-ratelimit-limit-requests': '500',
            'x-ratelimit-limit-tokens': '1000000',
          },
        }),
        ctx,
      )?.tier,
    ).toBe('build');

    expect(
      inferProviderTierFromResult(
        makeResult({
          responseHeaders: {
            'x-ratelimit-limit-requests': '200',
            'x-ratelimit-limit-tokens': '200000',
          },
        }),
        ctx,
      )?.tier,
    ).toBe('freeOrCustom');
  });

  it('classifies Anthropic Custom, Scale, Build, Start, and Evaluation tiers', () => {
    const ctx = { baseUrl: 'https://api.anthropic.com' };

    const custom = inferProviderTierFromResult(
      makeResult({
        protocol: 'anthropicMessages',
        modelId: 'claude-opus-5-5',
        responseHeaders: {
          'anthropic-organization-id': 'org-1',
          'anthropic-ratelimit-requests-limit': '13000',
          'anthropic-ratelimit-input-tokens-limit': '10000000',
          'anthropic-ratelimit-output-tokens-limit': '2000000',
        },
      }),
      ctx,
    );
    expect(custom?.provider).toBe('anthropic');
    expect(custom?.tier).toBe('anthropicCustom');
    expect(formatProviderTierCompactLabel(custom!.tier, 'zh-CN')).toBe(
      'Custom',
    );
    expect(formatProviderTierReportLine(custom!, 'zh-CN')).toContain(
      '13,000 RPM / 10,000,000 ITPM / 2,000,000 OTPM',
    );

    expect(
      inferProviderTierFromResult(
        makeResult({
          protocol: 'anthropicMessages',
          modelId: 'claude-sonnet-4-6',
          responseHeaders: {
            'anthropic-ratelimit-requests-limit': '10000',
            'anthropic-ratelimit-input-tokens-limit': '10000000',
            'anthropic-ratelimit-output-tokens-limit': '2000000',
          },
        }),
        ctx,
      )?.tier,
    ).toBe('anthropicScale');

    expect(
      inferProviderTierFromResult(
        makeResult({
          protocol: 'anthropicMessages',
          modelId: 'claude-sonnet-4-6',
          responseHeaders: {
            'anthropic-ratelimit-requests-limit': '5000',
            'anthropic-ratelimit-input-tokens-limit': '5000000',
            'anthropic-ratelimit-output-tokens-limit': '1000000',
          },
        }),
        ctx,
      )?.tier,
    ).toBe('anthropicBuild');

    expect(
      inferProviderTierFromResult(
        makeResult({
          protocol: 'anthropicMessages',
          modelId: 'claude-sonnet-4-6',
          responseHeaders: {
            'anthropic-ratelimit-requests-limit': '1000',
            'anthropic-ratelimit-input-tokens-limit': '2000000',
            'anthropic-ratelimit-output-tokens-limit': '400000',
          },
        }),
        ctx,
      )?.tier,
    ).toBe('anthropicStart');

    expect(
      inferProviderTierFromResult(
        makeResult({
          protocol: 'anthropicMessages',
          modelId: 'claude-sonnet-4-6',
          responseHeaders: {
            'anthropic-ratelimit-requests-limit': '50',
            'anthropic-ratelimit-input-tokens-limit': '30000',
            'anthropic-ratelimit-output-tokens-limit': '8000',
          },
        }),
        ctx,
      )?.tier,
    ).toBe('anthropicEvaluation');
  });

  it('handles Anthropic 400 low balance, 403 forbidden, and 429 spend cap / retry-after', () => {
    const ctx = { baseUrl: 'https://api.anthropic.com' };

    expect(
      inferProviderTierFromResult(
        makeResult({
          protocol: 'anthropicMessages',
          modelId: 'claude-sonnet-4-6',
          status: 'failed',
          httpStatus: 400,
          responseBody: JSON.stringify({
            error: {
              type: 'invalid_request_error',
              message:
                'Your credit balance is too low to access the Anthropic API.',
            },
          }),
        }),
        ctx,
      )?.tier,
    ).toBe('quotaExhausted');

    expect(
      inferProviderTierFromResult(
        makeResult({
          protocol: 'anthropicMessages',
          modelId: 'claude-sonnet-4-6',
          status: 'failed',
          httpStatus: 403,
        }),
        ctx,
      )?.tier,
    ).toBe('forbidden');

    const spendCap = inferProviderTierFromResult(
      makeResult({
        protocol: 'anthropicMessages',
        modelId: 'claude-sonnet-4-6',
        status: 'failed',
        httpStatus: 429,
        responseHeaders: {
          'anthropic-ratelimit-requests-limit': '5000',
          'anthropic-ratelimit-input-tokens-limit': '5000000',
          'anthropic-ratelimit-output-tokens-limit': '1000000',
        },
        responseBody: JSON.stringify({
          error: {
            type: 'rate_limit_error',
            message: 'enforced_spend_limit_reached',
          },
        }),
      }),
      ctx,
    );
    expect(spendCap?.tier).toBe('anthropicBuild');
    expect(spendCap?.warning).toBe('spendCapReached');

    const rateLimited = inferProviderTierFromResult(
      makeResult({
        protocol: 'anthropicMessages',
        modelId: 'claude-sonnet-4-6',
        status: 'failed',
        httpStatus: 429,
        responseHeaders: {
          'retry-after': '15',
          'anthropic-ratelimit-requests-limit': '1000',
          'anthropic-ratelimit-input-tokens-limit': '2000000',
          'anthropic-ratelimit-output-tokens-limit': '400000',
        },
      }),
      ctx,
    );
    expect(rateLimited?.tier).toBe('anthropicStart');
    expect(rateLimited?.warning).toBe('rateLimited');
    expect(rateLimited?.retryAfter).toBe('15');
  });

  it('picks flagship models for OpenAI and Anthropic tier probes', () => {
    const mk = (id: string): DiscoveredModel => ({
      id,
      ownedBy: null,
      supportedProtocols: ['openaiChat'],
      capabilities: [],
      skipBatchByDefault: false,
    });

    expect(
      pickTierProbeModel('openai', [mk('gpt-4o-mini'), mk('gpt-6-astra')]),
    ).toBe('gpt-6-astra');
    expect(pickTierProbeModel('openai', [])).toBe(
      DEFAULT_OPENAI_TIER_PROBE_MODEL,
    );

    expect(
      pickTierProbeModel('anthropic', [
        mk('claude-haiku-4-5'),
        mk('claude-sonnet-4-6'),
      ]),
    ).toBe('claude-sonnet-4-6');
    expect(pickTierProbeModel('anthropic', [])).toBe(
      DEFAULT_ANTHROPIC_TIER_PROBE_MODEL,
    );
  });

  it('prefers flagship rate-limit result when aggregating multiple probes', () => {
    const best = inferProviderTierFromResults(
      [
        makeResult({
          modelId: 'gpt-4o-mini',
          responseHeaders: {
            'x-ratelimit-limit-requests': '200',
            'x-ratelimit-limit-tokens': '200000',
          },
        }),
        makeResult({
          modelId: 'gpt-6-astra',
          responseHeaders: {
            'x-ratelimit-limit-requests': '15000',
            'x-ratelimit-limit-tokens': '40000000',
          },
        }),
      ],
      { baseUrl: 'https://api.openai.com/v1' },
    );
    expect(best?.modelId).toBe('gpt-6-astra');
    expect(best?.tier).toBe('grow');
  });
});

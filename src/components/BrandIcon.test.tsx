import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BrandIcon, matchVendorIconId, type BrandIconId } from './BrandIcon';

describe('matchVendorIconId', () => {
  it('matches all supported channel presets and major AI vendors', () => {
    expect(matchVendorIconId('https://api.anthropic.com')).toBe('claude');
    expect(matchVendorIconId('anthropic')).toBe('claude');
    expect(matchVendorIconId('Claude Official')).toBe('claude');

    expect(matchVendorIconId('https://api.openai.com')).toBe('openai');
    expect(matchVendorIconId('openai-2')).toBe('openai');

    expect(matchVendorIconId('https://api.x.ai')).toBe('grok');
    expect(matchVendorIconId('xai')).toBe('grok');
    expect(matchVendorIconId('xai-2')).toBe('grok');
    expect(matchVendorIconId('xAI / Grok')).toBe('grok');

    // Groq's official OpenAI-compatible URL contains `/openai` — Groq must win.
    expect(matchVendorIconId('https://api.groq.com/openai')).toBe('groq');
    expect(matchVendorIconId('groq')).toBe('groq');

    expect(matchVendorIconId('http://127.0.0.1:11434')).toBe('ollama');
    expect(matchVendorIconId('ollama')).toBe('ollama');

    expect(matchVendorIconId('https://api.siliconflow.cn')).toBe('siliconflow');
    expect(matchVendorIconId('硅基流动')).toBe('siliconflow');

    expect(matchVendorIconId('https://api.minimaxi.com')).toBe('minimax');
    expect(matchVendorIconId('https://api.cerebras.ai')).toBe('cerebras');
    expect(matchVendorIconId('https://api.z.ai')).toBe('zai');
    expect(matchVendorIconId('Z.ai')).toBe('zai');
    expect(matchVendorIconId('zai-2')).toBe('zai');
    expect(matchVendorIconId('https://opencode.ai/zen/go')).toBe('opencode');
    expect(matchVendorIconId('https://open.bigmodel.cn')).toBe('zhipu');
    expect(matchVendorIconId('glm')).toBe('zhipu');
    expect(matchVendorIconId('ChatGLM')).toBe('zhipu');
    expect(matchVendorIconId('https://longcat.chat')).toBe('longcat');
    expect(matchVendorIconId('antigravity')).toBe('antigravity');
    expect(matchVendorIconId('https://ark.cn-beijing.volces.com')).toBe(
      'volcengine',
    );
    // `zai` must not match inside unrelated words.
    expect(matchVendorIconId('mosaic-relay')).toBeNull();
    expect(matchVendorIconId('https://integrate.api.nvidia.com')).toBe(
      'nvidia',
    );
    expect(matchVendorIconId('https://generativelanguage.googleapis.com')).toBe(
      'gemini',
    );

    expect(matchVendorIconId('newapi')).toBe('newapi');
    expect(matchVendorIconId('new-api')).toBe('newapi');
    expect(matchVendorIconId('New API')).toBe('newapi');
    expect(matchVendorIconId('One API Relay')).toBe('newapi');

    expect(matchVendorIconId('https://generativelanguage.googleapis.com')).toBe(
      'gemini',
    );
    expect(matchVendorIconId('nvidia')).toBe('nvidia');
    expect(matchVendorIconId('dashscope.aliyuncs.com')).toBe('qwen');
    expect(matchVendorIconId('通义千问')).toBe('qwen');
    expect(matchVendorIconId('mistral')).toBe('mistral');
    expect(matchVendorIconId('kimi')).toBe('moonshot');
    expect(matchVendorIconId('bigmodel.cn')).toBe('zhipu');
    expect(matchVendorIconId('huggingface')).toBe('huggingface');
    expect(matchVendorIconId('openrouter.ai')).toBe('openrouter');
    expect(matchVendorIconId('api.deepseek.com')).toBe('deepseek');
  });

  it('returns null for generic unknown relays and avoids xai substring false positives', () => {
    expect(matchVendorIconId('https://relay.example.com')).toBeNull();
    expect(matchVendorIconId('my-company-relay')).toBeNull();
    expect(matchVendorIconId('https://maxai.example.com')).toBeNull();
    expect(matchVendorIconId('', null, undefined)).toBeNull();
  });
});

describe('BrandIcon', () => {
  it('renders @lobehub/icons SVG marks for previously monogrammed/fallback providers', () => {
    const ids: BrandIconId[] = [
      'zhipu',
      'zai',
      'cerebras',
      'opencode',
      'siliconflow',
      'newapi',
      'qwen',
      'minimax',
      'longcat',
      'antigravity',
    ];

    for (const id of ids) {
      const { container } = render(<BrandIcon icon={id} size={15} />);
      const wrapper = container.querySelector(`[data-brand-icon="${id}"]`);
      expect(wrapper, `expected wrapper for ${id}`).not.toBeNull();
      expect(
        wrapper?.querySelector('svg'),
        `expected SVG mark for ${id}`,
      ).not.toBeNull();
    }
  });
});

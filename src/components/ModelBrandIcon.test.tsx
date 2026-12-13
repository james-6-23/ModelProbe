import { render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { matchModelIcon, ModelBrandIcon } from './ModelBrandIcon';

describe('matchModelIcon', () => {
  it('preserves Lobe titles and priority for overlapping model names', () => {
    expect(matchModelIcon('glm-4v-plus')?.id).toBe('glm-v');
    expect(matchModelIcon('glm-4.7')?.id).toBe('z-ai');
    expect(matchModelIcon('gemini-3-pro-image-preview')?.id).toBe('nanobanana');
    expect(matchModelIcon('gemini-3-pro')?.id).toBe('gemini');
    expect(matchModelIcon('anthropic/claude-sonnet-4-5')?.id).toBe('claude');
  });

  it('matches GLM / Z.ai / ChatGLM / GLM-V model families', () => {
    expect(matchModelIcon('glm-4.7')).not.toBeNull();
    expect(matchModelIcon('glm-4.5-air')).not.toBeNull();
    expect(matchModelIcon('glm-5')).not.toBeNull();
    expect(matchModelIcon('glm-4v-plus')).not.toBeNull();
    expect(matchModelIcon('z-ai/glm-4.5')).not.toBeNull();
    expect(matchModelIcon('THUDM/glm-4-9b-chat')).not.toBeNull();
    expect(matchModelIcon('chatglm3-6b')).not.toBeNull();
    expect(matchModelIcon('glm4.5')).not.toBeNull();
    expect(matchModelIcon('glm')).not.toBeNull();
    expect(matchModelIcon('zhipu/glm-4-flash')).not.toBeNull();
  });

  it('matches all models from major AI families including LongCat, MiniMax, Seed, Antigravity, Gemini, Qwen, Llama, Kimi', () => {
    const knownModels = [
      'LongCat-2.0',
      'minimax-m1',
      'MiniMax-Text-01',
      'Seed-OSS-36B-Instruct',
      'antigravity-pro',
      'gemini-4-neon',
      'gemini-3.8-flash',
      'gemma-3-27b',
      'claude-sonnet-4-5',
      'gpt-6.2-astra',
      'gpt-4o',
      'o3-mini',
      'deepseek-r1',
      'qwen3-235b-a22b',
      'llama-4-maverick',
      'kimi-k2',
      'grok-4',
      'mistral-large',
      'doubao-1.5-pro',
      'hunyuan-t1',
      'step-2-16k',
      'yi-lightning',
      'mimo-v2-flash',
      'command-a',
      'sonar-pro',
    ];

    for (const id of knownModels) {
      expect(matchModelIcon(id), `expected icon for ${id}`).not.toBeNull();
    }
  });

  it('returns null for generic or unknown model IDs', () => {
    expect(matchModelIcon('aqa')).toBeNull();
    expect(matchModelIcon('chat-latest')).toBeNull();
    expect(matchModelIcon('my-internal-model')).toBeNull();
    expect(matchModelIcon('')).toBeNull();
    expect(matchModelIcon(null)).toBeNull();
  });
});

describe('ModelBrandIcon', () => {
  it('renders common marks immediately while a large SVG loads in place', async () => {
    const { container } = render(
      <>
        <ModelBrandIcon modelId="gpt-4o" size={16} />
        <ModelBrandIcon modelId="dolphin-2.9" size={16} />
      </>,
    );
    expect(
      container.querySelector('[data-model-icon="openai"] svg title'),
    ).toHaveTextContent('OpenAI');
    const large = container.querySelector('[data-model-icon="dolphin"]')!;
    expect(large.querySelector('svg.lucide-cpu')).toHaveAttribute(
      'width',
      '16',
    );
    await waitFor(() =>
      expect(large.querySelector('svg title')).toHaveTextContent('Dolphin'),
    );
    expect(large.querySelector('svg')).toHaveAttribute('width', '16');
  });

  it('renders an SVG brand icon for GLM models', () => {
    const { container } = render(
      <ModelBrandIcon modelId="glm-4.7" size={14} />,
    );
    const wrapper = container.querySelector('[data-model-icon]');
    expect(wrapper).not.toBeNull();
    expect(wrapper?.querySelector('svg')).not.toBeNull();
  });

  it('renders the Cpu fallback SVG for unknown models', () => {
    const { container } = render(
      <ModelBrandIcon modelId="custom-unrecognized-model" size={14} />,
    );
    expect(container.querySelector('[data-model-icon]')).toBeNull();
    expect(container.querySelector('svg')).not.toBeNull();
  });
});

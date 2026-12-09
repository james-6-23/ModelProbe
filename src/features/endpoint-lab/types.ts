import type {
  CapabilityKey,
  ProbeErrorCategory,
  ProtocolKind,
} from '@/lib/ipc/types';

export type ProtocolSelection = 'auto' | ProtocolKind;

export type ModelFilterChip =
  | 'all'
  | 'passed'
  | 'failed'
  | 'vision'
  | 'tools'
  | 'reasoning'
  | 'files'
  | 'imageGen'
  | 'tts'
  | 'untested';

export type DeepProbeCapability =
  'vision' | 'tools' | 'reasoning' | 'structuredOutput';

export const DEEP_PROBE_CAPABILITIES: readonly DeepProbeCapability[] = [
  'vision',
  'tools',
  'reasoning',
  'structuredOutput',
];

export const PROTOCOL_ORDER: readonly ProtocolKind[] = [
  'openaiChat',
  'openaiResponses',
  'anthropicMessages',
  'geminiNative',
];

export function protocolShortLabelKey(protocol: ProtocolKind): string {
  switch (protocol) {
    case 'openaiChat':
      return 'lab.protocol.openaiChat';
    case 'openaiResponses':
      return 'lab.protocol.openaiResponses';
    case 'anthropicMessages':
      return 'lab.protocol.anthropicMessages';
    case 'geminiNative':
      return 'lab.protocol.geminiNative';
  }
}

export function errorCategoryLabelKey(category: ProbeErrorCategory): string {
  return `lab.errors.${category}`;
}

export function capabilityLabelKey(capability: CapabilityKey): string {
  return `lab.capabilities.${capability}`;
}

export function formatLatencyMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

export function isImageGenModelId(modelId: string): boolean {
  const lower = modelId.trim().toLowerCase();
  const name = (lower.split('/').pop() ?? lower).split(':')[0] ?? lower;
  return (
    name.includes('dall-e') ||
    name.includes('gpt-image') ||
    name.startsWith('gpt-4o-image') ||
    name.startsWith('sora_image') ||
    name.startsWith('sora-image') ||
    name.startsWith('imagen') ||
    name.includes('flux') ||
    name.includes('midjourney') ||
    name.includes('stable-diffusion') ||
    name.startsWith('sdxl') ||
    name.startsWith('sd3') ||
    name.includes('ideogram') ||
    name.includes('recraft') ||
    name.includes('seedream') ||
    name.includes('cogview') ||
    name.includes('kolors') ||
    name.includes('wanx') ||
    name.includes('hunyuan-image') ||
    name.includes('qwen-image') ||
    name.includes('hidream') ||
    name.startsWith('janus-pro') ||
    name.includes('grok-2-image') ||
    name.includes('grok-image') ||
    (name.startsWith('gemini-') && name.includes('-image')) ||
    name.endsWith('-image') ||
    name.includes('-image-generation') ||
    name.includes('image-gen')
  );
}

export function isTtsModelId(modelId: string): boolean {
  const lower = modelId.trim().toLowerCase();
  const name = (lower.split('/').pop() ?? lower).split(':')[0] ?? lower;
  return (
    name.startsWith('tts-') ||
    name.endsWith('-tts') ||
    name.includes('-tts-') ||
    name.includes('cosyvoice') ||
    name.startsWith('kokoro') ||
    name.startsWith('chattts') ||
    name.includes('fish-speech') ||
    name.startsWith('f5-tts') ||
    name.startsWith('index-tts') ||
    name.startsWith('spark-tts') ||
    name.startsWith('orpheus-tts') ||
    name.startsWith('eleven_') ||
    name.includes('elevenlabs') ||
    name.startsWith('speech-01') ||
    name.startsWith('speech-02')
  );
}

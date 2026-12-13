import AiHubMix from '@lobehub/icons/es/AiHubMix/components/Color';
import Antigravity from '@lobehub/icons/es/Antigravity/components/Color';
import Azure from '@lobehub/icons/es/Azure/components/Color';
import Bedrock from '@lobehub/icons/es/Bedrock/components/Color';
import Cerebras from '@lobehub/icons/es/Cerebras/components/Color';
import Claude from '@lobehub/icons/es/Claude/components/Color';
import Cloudflare from '@lobehub/icons/es/Cloudflare/components/Color';
import Cohere from '@lobehub/icons/es/Cohere/components/Color';
import DeepSeek from '@lobehub/icons/es/DeepSeek/components/Color';
import Fireworks from '@lobehub/icons/es/Fireworks/components/Color';
import Gemini from '@lobehub/icons/es/Gemini/components/Color';
import Grok from '@lobehub/icons/es/Grok/components/Mono';
import Groq from '@lobehub/icons/es/Groq/components/Mono';
import HuggingFace from '@lobehub/icons/es/HuggingFace/components/Color';
import Hunyuan from '@lobehub/icons/es/Hunyuan/components/Color';
import LmStudio from '@lobehub/icons/es/LmStudio/components/Mono';
import LongCat from '@lobehub/icons/es/LongCat/components/Color';
import Minimax from '@lobehub/icons/es/Minimax/components/Color';
import Mistral from '@lobehub/icons/es/Mistral/components/Color';
import Moonshot from '@lobehub/icons/es/Moonshot/components/Mono';
import NewAPI from '@lobehub/icons/es/NewAPI/components/Color';
import Nvidia from '@lobehub/icons/es/Nvidia/components/Color';
import Ollama from '@lobehub/icons/es/Ollama/components/Mono';
import OpenAI from '@lobehub/icons/es/OpenAI/components/Mono';
import OpenCode from '@lobehub/icons/es/OpenCode/components/Mono';
import OpenRouter from '@lobehub/icons/es/OpenRouter/components/Mono';
import Perplexity from '@lobehub/icons/es/Perplexity/components/Color';
import PPIO from '@lobehub/icons/es/PPIO/components/Color';
import Qwen from '@lobehub/icons/es/Qwen/components/Color';
import SiliconCloud from '@lobehub/icons/es/SiliconCloud/components/Color';
import Stepfun from '@lobehub/icons/es/Stepfun/components/Mono';
import Together from '@lobehub/icons/es/Together/components/Color';
import VertexAI from '@lobehub/icons/es/VertexAI/components/Color';
import Vllm from '@lobehub/icons/es/Vllm/components/Color';
import Volcengine from '@lobehub/icons/es/Volcengine/components/Color';
import XiaomiMiMo from '@lobehub/icons/es/XiaomiMiMo/components/Mono';
import ZAI from '@lobehub/icons/es/ZAI/components/Mono';
import ZenMux from '@lobehub/icons/es/ZenMux/components/Mono';
import Zhipu from '@lobehub/icons/es/Zhipu/components/Color';
import type { ProviderIconId } from '@/lib/tester/providerCatalog';
import { cn } from '@/lib/utils';

export type BrandIconId =
  | ProviderIconId
  | 'newapi'
  | 'minimax'
  | 'cerebras'
  | 'zai'
  | 'opencode'
  | 'antigravity'
  | 'longcat'
  | 'volcengine'
  | 'together'
  | 'fireworks'
  | 'perplexity'
  | 'cohere'
  | 'vertex'
  | 'bedrock'
  | 'azure'
  | 'cloudflare'
  | 'lmstudio'
  | 'vllm'
  | 'zenmux'
  | 'aihubmix'
  | 'ppio'
  | 'hunyuan'
  | 'stepfun'
  | 'xiaomi';

/**
 * Matches a known AI provider/vendor brand from one or more hint strings
 * (endpoint base URL, preset label, or vendor hint).
 *
 * Ordering matters: specific providers (e.g. `groq`, whose base URL is
 * `https://api.groq.com/openai`, or `azure` with `*.openai.azure.com`)
 * are checked before `openai`.
 */
export function matchVendorIconId(
  ...hints: Array<string | null | undefined>
): BrandIconId | null {
  const hay = hints
    .filter((h): h is string => Boolean(h && h.trim()))
    .join(' ')
    .toLowerCase();
  if (!hay) return null;

  if (hay.includes('openrouter')) return 'openrouter';
  if (hay.includes('deepseek')) return 'deepseek';
  if (hay.includes('anthropic') || hay.includes('claude')) return 'claude';
  if (hay.includes('antigravity')) return 'antigravity';
  if (hay.includes('vertex') || hay.includes('aiplatform.googleapis.com')) {
    return 'vertex';
  }
  if (hay.includes('gemini') || hay.includes('googleapis')) return 'gemini';
  if (
    hay.includes('grok') ||
    hay.includes('api.x.ai') ||
    /(^|[^a-z0-9])x-?ai($|[^a-z0-9])/.test(hay)
  ) {
    return 'grok';
  }
  if (hay.includes('groq')) return 'groq';
  if (hay.includes('nvidia')) return 'nvidia';
  if (hay.includes('minimax') || hay.includes('hailuo')) return 'minimax';
  if (hay.includes('cerebras')) return 'cerebras';
  if (hay.includes('opencode')) return 'opencode';
  if (/(^|[^a-z0-9])z[.-]?ai($|[^a-z0-9])/.test(hay)) return 'zai';
  if (
    hay.includes('siliconflow') ||
    hay.includes('siliconcloud') ||
    hay.includes('硅基')
  ) {
    return 'siliconflow';
  }
  if (
    hay.includes('qwen') ||
    hay.includes('dashscope') ||
    hay.includes('tongyi') ||
    hay.includes('通义') ||
    hay.includes('千问')
  ) {
    return 'qwen';
  }
  if (hay.includes('mistral')) return 'mistral';
  if (hay.includes('huggingface') || hay.includes('hf.co')) {
    return 'huggingface';
  }
  if (hay.includes('moonshot') || hay.includes('kimi')) return 'moonshot';
  if (
    hay.includes('zhipu') ||
    hay.includes('bigmodel') ||
    hay.includes('chatglm') ||
    hay.includes('智谱') ||
    /(^|[^a-z0-9])glm($|[^a-z0-9])/.test(hay)
  ) {
    return 'zhipu';
  }
  if (hay.includes('longcat')) return 'longcat';
  if (
    hay.includes('volcengine') ||
    hay.includes('volces.com') ||
    hay.includes('doubao') ||
    hay.includes('bytedance') ||
    hay.includes('火山')
  ) {
    return 'volcengine';
  }
  if (hay.includes('together.xyz') || hay.includes('together.ai')) {
    return 'together';
  }
  if (hay.includes('fireworks.ai') || hay.includes('fireworks')) {
    return 'fireworks';
  }
  if (hay.includes('perplexity')) return 'perplexity';
  if (hay.includes('cohere')) return 'cohere';
  if (hay.includes('bedrock')) return 'bedrock';
  if (hay.includes('azure.com') || hay.includes('azure')) return 'azure';
  if (hay.includes('cloudflare') || hay.includes('workers.ai')) {
    return 'cloudflare';
  }
  if (hay.includes('lmstudio') || hay.includes('lm studio')) return 'lmstudio';
  if (hay.includes('vllm')) return 'vllm';
  if (hay.includes('zenmux')) return 'zenmux';
  if (hay.includes('aihubmix')) return 'aihubmix';
  if (hay.includes('ppinfra') || /(^|[^a-z0-9])ppio($|[^a-z0-9])/.test(hay)) {
    return 'ppio';
  }
  if (hay.includes('hunyuan') || hay.includes('混元')) return 'hunyuan';
  if (hay.includes('stepfun') || hay.includes('阶跃')) return 'stepfun';
  if (hay.includes('xiaomimimo') || hay.includes('mimo.xiaomi')) {
    return 'xiaomi';
  }
  if (hay.includes('ollama') || hay.includes(':11434')) return 'ollama';
  if (/new[\s_-]*api/.test(hay) || /one[\s_-]*api/.test(hay)) return 'newapi';
  if (hay.includes('openai')) return 'openai';
  return null;
}

const BRAND_MARKS = {
  openai: OpenAI,
  claude: Claude,
  gemini: Gemini,
  openrouter: OpenRouter,
  deepseek: DeepSeek,
  grok: Grok,
  groq: Groq,
  nvidia: Nvidia,
  minimax: Minimax,
  cerebras: Cerebras,
  zai: ZAI,
  opencode: OpenCode,
  siliconflow: SiliconCloud,
  newapi: NewAPI,
  qwen: Qwen,
  mistral: Mistral,
  huggingface: HuggingFace,
  moonshot: Moonshot,
  zhipu: Zhipu,
  ollama: Ollama,
  antigravity: Antigravity,
  longcat: LongCat,
  volcengine: Volcengine,
  together: Together,
  fireworks: Fireworks,
  perplexity: Perplexity,
  cohere: Cohere,
  vertex: VertexAI,
  bedrock: Bedrock,
  azure: Azure,
  cloudflare: Cloudflare,
  lmstudio: LmStudio,
  vllm: Vllm,
  zenmux: ZenMux,
  aihubmix: AiHubMix,
  ppio: PPIO,
  hunyuan: Hunyuan,
  stepfun: Stepfun,
  xiaomi: XiaomiMiMo,
} satisfies Record<
  BrandIconId,
  React.ComponentType<{ size?: number | string }>
>;

export function BrandIcon({
  icon,
  size = 15,
  className,
}: {
  icon: BrandIconId;
  size?: number;
  className?: string;
}) {
  const Mark = BRAND_MARKS[icon];
  return (
    <span
      aria-hidden="true"
      data-brand-icon={icon}
      className={cn(
        'inline-flex shrink-0 items-center justify-center leading-none',
        className,
      )}
    >
      <Mark size={size} />
    </span>
  );
}

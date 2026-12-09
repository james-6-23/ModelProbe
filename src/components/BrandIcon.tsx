import AiHubMix from '@lobehub/icons/es/AiHubMix';
import Antigravity from '@lobehub/icons/es/Antigravity';
import Azure from '@lobehub/icons/es/Azure';
import Bedrock from '@lobehub/icons/es/Bedrock';
import Cerebras from '@lobehub/icons/es/Cerebras';
import Claude from '@lobehub/icons/es/Claude';
import Cloudflare from '@lobehub/icons/es/Cloudflare';
import Cohere from '@lobehub/icons/es/Cohere';
import DeepSeek from '@lobehub/icons/es/DeepSeek';
import Fireworks from '@lobehub/icons/es/Fireworks';
import Gemini from '@lobehub/icons/es/Gemini';
import Grok from '@lobehub/icons/es/Grok';
import Groq from '@lobehub/icons/es/Groq';
import HuggingFace from '@lobehub/icons/es/HuggingFace';
import Hunyuan from '@lobehub/icons/es/Hunyuan';
import LmStudio from '@lobehub/icons/es/LmStudio';
import LongCat from '@lobehub/icons/es/LongCat';
import Minimax from '@lobehub/icons/es/Minimax';
import Mistral from '@lobehub/icons/es/Mistral';
import Moonshot from '@lobehub/icons/es/Moonshot';
import NewAPI from '@lobehub/icons/es/NewAPI';
import Nvidia from '@lobehub/icons/es/Nvidia';
import Ollama from '@lobehub/icons/es/Ollama';
import OpenAI from '@lobehub/icons/es/OpenAI';
import OpenCode from '@lobehub/icons/es/OpenCode';
import OpenRouter from '@lobehub/icons/es/OpenRouter';
import Perplexity from '@lobehub/icons/es/Perplexity';
import PPIO from '@lobehub/icons/es/PPIO';
import Qwen from '@lobehub/icons/es/Qwen';
import SiliconCloud from '@lobehub/icons/es/SiliconCloud';
import Stepfun from '@lobehub/icons/es/Stepfun';
import Together from '@lobehub/icons/es/Together';
import VertexAI from '@lobehub/icons/es/VertexAI';
import Vllm from '@lobehub/icons/es/Vllm';
import Volcengine from '@lobehub/icons/es/Volcengine';
import XiaomiMiMo from '@lobehub/icons/es/XiaomiMiMo';
import ZAI from '@lobehub/icons/es/ZAI';
import ZenMux from '@lobehub/icons/es/ZenMux';
import Zhipu from '@lobehub/icons/es/Zhipu';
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

export function BrandIcon({
  icon,
  size = 15,
  className,
}: {
  icon: BrandIconId;
  size?: number;
  className?: string;
}) {
  const wrap = (node: React.ReactNode) => (
    <span
      aria-hidden="true"
      data-brand-icon={icon}
      className={cn(
        'inline-flex shrink-0 items-center justify-center leading-none',
        className,
      )}
    >
      {node}
    </span>
  );

  switch (icon) {
    case 'openai':
      return wrap(<OpenAI size={size} />);
    case 'claude':
      return wrap(<Claude.Color size={size} />);
    case 'gemini':
      return wrap(<Gemini.Color size={size} />);
    case 'openrouter':
      return wrap(<OpenRouter size={size} />);
    case 'deepseek':
      return wrap(<DeepSeek.Color size={size} />);
    case 'grok':
      return wrap(<Grok size={size} />);
    case 'groq':
      return wrap(<Groq size={size} />);
    case 'nvidia':
      return wrap(<Nvidia.Color size={size} />);
    case 'minimax':
      return wrap(<Minimax.Color size={size} />);
    case 'cerebras':
      return wrap(<Cerebras.Color size={size} />);
    case 'zai':
      return wrap(<ZAI size={size} />);
    case 'opencode':
      return wrap(<OpenCode size={size} />);
    case 'siliconflow':
      return wrap(<SiliconCloud.Color size={size} />);
    case 'newapi':
      return wrap(<NewAPI.Color size={size} />);
    case 'qwen':
      return wrap(<Qwen.Color size={size} />);
    case 'mistral':
      return wrap(<Mistral.Color size={size} />);
    case 'huggingface':
      return wrap(<HuggingFace.Color size={size} />);
    case 'moonshot':
      return wrap(<Moonshot size={size} />);
    case 'zhipu':
      return wrap(<Zhipu.Color size={size} />);
    case 'ollama':
      return wrap(<Ollama size={size} />);
    case 'antigravity':
      return wrap(<Antigravity.Color size={size} />);
    case 'longcat':
      return wrap(<LongCat.Color size={size} />);
    case 'volcengine':
      return wrap(<Volcengine.Color size={size} />);
    case 'together':
      return wrap(<Together.Color size={size} />);
    case 'fireworks':
      return wrap(<Fireworks.Color size={size} />);
    case 'perplexity':
      return wrap(<Perplexity.Color size={size} />);
    case 'cohere':
      return wrap(<Cohere.Color size={size} />);
    case 'vertex':
      return wrap(<VertexAI.Color size={size} />);
    case 'bedrock':
      return wrap(<Bedrock.Color size={size} />);
    case 'azure':
      return wrap(<Azure.Color size={size} />);
    case 'cloudflare':
      return wrap(<Cloudflare.Color size={size} />);
    case 'lmstudio':
      return wrap(<LmStudio size={size} />);
    case 'vllm':
      return wrap(<Vllm.Color size={size} />);
    case 'zenmux':
      return wrap(<ZenMux size={size} />);
    case 'aihubmix':
      return wrap(<AiHubMix.Color size={size} />);
    case 'ppio':
      return wrap(<PPIO.Color size={size} />);
    case 'hunyuan':
      return wrap(<Hunyuan.Color size={size} />);
    case 'stepfun':
      return wrap(<Stepfun size={size} />);
    case 'xiaomi':
      return wrap(<XiaomiMiMo size={size} />);
  }
}

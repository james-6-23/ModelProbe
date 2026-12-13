import { memo, Suspense, type ComponentType, type CSSProperties } from 'react';
import Antigravity from '@lobehub/icons/es/Antigravity/components/Color';
import Grok from '@lobehub/icons/es/Grok/components/Mono';
import OpenAI from '@lobehub/icons/es/OpenAI/components/Mono';
import ZAI from '@lobehub/icons/es/ZAI/components/Mono';
import Zhipu from '@lobehub/icons/es/Zhipu/components/Color';
import { modelMappings } from '@lobehub/icons/es/features/modelConfig';
import { Cpu } from 'lucide-react';
import { cn } from '@/lib/utils';

type LobeIconComponent = ComponentType<{
  size?: number | string;
  className?: string;
  style?: CSSProperties;
}> & {
  Color?: ComponentType<{
    size?: number | string;
    className?: string;
    style?: CSSProperties;
  }>;
  title?: string;
};

interface CompiledModelRule {
  Icon: LobeIconComponent;
  id: string;
  patterns: RegExp[];
}

function normalizeIconId(Icon: LobeIconComponent): string {
  return (Icon.title ?? 'brand').toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

/**
 * Pre-compiled rules from `@lobehub/icons`'s official `modelMappings` so
 * matching inside virtualized model lists does not allocate `RegExp` objects
 * per render.
 */
const OFFICIAL_MODEL_RULES: readonly CompiledModelRule[] = modelMappings.map(
  (entry) => ({
    Icon: entry.Icon as LobeIconComponent,
    id: normalizeIconId(entry.Icon as LobeIconComponent),
    patterns: entry.keywords.map((keyword) => new RegExp(keyword, 'i')),
  }),
);

/**
 * Supplemental brand rules for model IDs that appear in probes/relays but are
 * outside `@lobehub/icons`'s built-in `modelMappings` (e.g. `antigravity-*`,
 * hyphen-less `glm4`/`glm5`, bare `glm`, `z-ai/*`, `chatgpt`, bare `grok`).
 */
const SUPPLEMENTAL_MODEL_RULES: readonly CompiledModelRule[] = [
  {
    Icon: Antigravity as LobeIconComponent,
    id: 'antigravity',
    patterns: [/antigravity/i],
  },
  {
    Icon: ZAI as LobeIconComponent,
    id: 'z-ai',
    patterns: [/(?:^|[/_-])glm[45](?:[._-]|$)/i, /(?:^|\/)z-?ai(?:\/|$)/i],
  },
  {
    Icon: Zhipu as LobeIconComponent,
    id: 'zhipu',
    patterns: [/(?:^|[/_-])glm(?:[._-]|$|\d)/i, /zhipu/i],
  },
  {
    Icon: OpenAI as LobeIconComponent,
    id: 'openai',
    patterns: [/chatgpt/i, /(?:^|[/_-])gpt\d/i],
  },
  {
    Icon: Grok as LobeIconComponent,
    id: 'grok',
    patterns: [/(?:^|[/_-])grok(?:[._-]|$|\d)/i],
  },
];

const ALL_MODEL_RULES: readonly CompiledModelRule[] = [
  ...OFFICIAL_MODEL_RULES,
  ...SUPPLEMENTAL_MODEL_RULES,
];

export interface MatchedModelIcon {
  Icon: LobeIconComponent;
  id: string;
}

/**
 * Resolves a model ID (e.g. `glm-4.7`, `LongCat-2.0`, `Seed-OSS-36B-Instruct`,
 * `antigravity-pro`, `anthropic/claude-sonnet-4-5`) to its `@lobehub/icons`
 * brand component, or `null` if no known brand matches.
 */
export function matchModelIcon(
  modelId: string | null | undefined,
): MatchedModelIcon | null {
  const normalized = modelId?.trim().toLowerCase();
  if (!normalized) return null;

  for (const rule of ALL_MODEL_RULES) {
    if (rule.patterns.some((pattern) => pattern.test(normalized))) {
      return { Icon: rule.Icon, id: rule.id };
    }
  }
  return null;
}

export interface ModelBrandIconProps {
  modelId: string;
  size?: number;
  className?: string;
}

export const ModelBrandIcon = memo(function ModelBrandIcon({
  modelId,
  size = 14,
  className,
}: ModelBrandIconProps) {
  const matched = matchModelIcon(modelId);

  if (!matched) {
    return (
      <Cpu
        style={{ width: size, height: size }}
        className={cn('shrink-0 text-muted-foreground', className)}
        aria-hidden
      />
    );
  }

  const RenderIcon = matched.Icon.Color ?? matched.Icon;

  return (
    <span
      aria-hidden="true"
      data-model-icon={matched.id}
      className={cn(
        'inline-flex shrink-0 items-center justify-center leading-none',
        className,
      )}
    >
      <Suspense fallback={<Cpu size={size} />}>
        <RenderIcon size={size} />
      </Suspense>
    </span>
  );
});

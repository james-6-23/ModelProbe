import ClaudeCode from '@lobehub/icons/es/ClaudeCode';
import Codex from '@lobehub/icons/es/Codex';
import DeepSeek from '@lobehub/icons/es/DeepSeek';
import Magpie from '@lobehub/icons/es/Magpie';
import OpenCode from '@lobehub/icons/es/OpenCode';
import Pi from '@lobehub/icons/es/Pi';
import ZAI from '@lobehub/icons/es/ZAI';
import { Option } from 'lucide-react';
import type { ComponentType } from 'react';
import { BrandLogo } from './BrandLogo';

/**
 * Logo for each wire-client identity preset (`CLIENT_IDENTITY_PRESETS`).
 *
 * - `default` renders the ModelProbe mark itself (it *is* the client here).
 * - `zcode` uses the Z.ai mark: ZCode is Z.ai's official agent harness
 *   (zai-org/ZCode).
 * - `ohMyPi` (Stencil Labs' Pi fork) has no `@lobehub/icons` entry, so it
 *   borrows lucide's `Option` — the ⌥ glyph from its own README.
 */
const LOBE_ICONS: Record<string, ComponentType<{ size?: number | string }>> = {
  claudeCode: ClaudeCode,
  codex: Codex,
  opencode: OpenCode,
  magpie: Magpie,
  deepseekHarness: DeepSeek,
  zcode: ZAI,
  pi: Pi,
};

export function ClientIdentityIcon({
  presetId,
  size = 14,
}: {
  presetId: string;
  size?: number;
}) {
  if (presetId === 'default') {
    // BrandLogo is an <img>; size it through a fixed-dimension wrapper
    // (dynamic h-/w- utilities would not be JIT-compiled).
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center"
        style={{ width: size, height: size }}
      >
        <BrandLogo className="h-full w-full rounded-[3px] drop-shadow-none" />
      </span>
    );
  }
  const Icon = LOBE_ICONS[presetId];
  if (Icon) return <Icon size={size} />;
  // ohMyPi and any future preset without a brand icon.
  return <Option size={size} aria-hidden />;
}

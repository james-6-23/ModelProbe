import ClaudeCode from '@lobehub/icons/es/ClaudeCode/components/Mono';
import Codex from '@lobehub/icons/es/Codex/components/Mono';
import DeepSeek from '@lobehub/icons/es/DeepSeek/components/Mono';
import Magpie from '@lobehub/icons/es/Magpie/components/Mono';
import OpenCode from '@lobehub/icons/es/OpenCode/components/Mono';
import Pi from '@lobehub/icons/es/Pi/components/Mono';
import ZAI from '@lobehub/icons/es/ZAI/components/Mono';
import { Option } from 'lucide-react';
import { useId, type ComponentType } from 'react';
import { BrandLogo } from './BrandLogo';

/**
 * The official Oh My Pi (omp) mark, inlined from the omp.sh site header: a
 * pink→purple→cyan gradient π-glyph (`pi-mark` in their markup). ⌥ is only
 * their tagline emoji; this is the actual logo.
 */
function OhMyPiMark({ size = 14 }: { size?: number }) {
  // useId keeps the gradient id unique when several instances mount.
  const gradientId = useId();
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      aria-hidden
      className="shrink-0"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="oklch(0.7 0.24 340)" />
          <stop offset=".5" stopColor="oklch(0.62 0.21 295)" />
          <stop offset="1" stopColor="oklch(0.81 0.14 200)" />
        </linearGradient>
      </defs>
      <path
        fill={`url(#${gradientId})`}
        d="M10 14h45v9h-9v33h-9V23h-9v22h-9V23h-9z"
      />
    </svg>
  );
}

/**
 * Logo for each wire-client identity preset (`CLIENT_IDENTITY_PRESETS`).
 *
 * - `default` renders the ModelProbe mark itself (it *is* the client here).
 * - `zcode` uses the Z.ai mark: ZCode is Z.ai's official agent harness
 *   (zai-org/ZCode).
 * - `ohMyPi` (Stencil Labs' Pi fork) has no `@lobehub/icons` entry, so it
 *   inlines the official gradient π-mark from the omp.sh site header.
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
  if (presetId === 'ohMyPi') return <OhMyPiMark size={size} />;
  // Any future preset without a brand icon yet.
  return <Option size={size} aria-hidden />;
}

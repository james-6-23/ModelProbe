/**
 * Wire-client identity presets for the "spoofed client" option.
 *
 * Relays that whitelist mainstream Coding CLIs by `User-Agent` (e.g. hiyo.top's
 * "本站仅限主流 Coding 客户端/CLI 使用，支持：Codex、Claude Code、OpenCode…")
 * reject the honest `ModelProbe/<version>` UA with a
 * `clientRestricted` verdict; picking a preset makes ModelProbe present that
 * client's identity on every request of the run (detect, probe, active probes,
 * chat). Versions were each client's current release as of 2026-12 — they only
 * need to be plausible, the whitelist matches the product token.
 */
import type { ProtocolKind } from '@/lib/ipc/types';

export interface ClientIdentityPreset {
  /** Stable id; `default` = the honest ModelProbe UA (no override). */
  id: string;
  /** Locale-neutral display label (product names). */
  label: string;
  /** The `User-Agent` value sent on the wire; `''` = ModelProbe default. */
  userAgent: string;
  /**
   * The wire path the client natively speaks (Codex CLI → Responses,
   * Claude Code → Messages). Picking the preset nudges the lab's protocol
   * switch so a run starts on the right endpoint family; `undefined`
   * leaves whatever protocol is currently selected untouched.
   */
  preferredProtocol?: ProtocolKind;
}

export const CLIENT_IDENTITY_PRESETS: readonly ClientIdentityPreset[] = [
  { id: 'default', label: 'ModelProbe', userAgent: '' },
  {
    id: 'claudeCode',
    label: 'Claude Code',
    userAgent: 'claude-cli/2.1.337',
    preferredProtocol: 'anthropicMessages',
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    userAgent: 'codex_cli_rs/0.175.0',
    preferredProtocol: 'openaiResponses',
  },
  { id: 'opencode', label: 'OpenCode', userAgent: 'opencode/2.5.0' },
  { id: 'magpie', label: 'Magpie', userAgent: 'magpie/0.1.6032' },
  {
    id: 'deepseekHarness',
    label: 'DeepSeek Harness',
    userAgent:
      'deepseek-harness/0.0.1-rc.1 (+https://github.com/deepseek-ai/deepseek-harness)',
  },
  { id: 'zcode', label: 'ZCode', userAgent: 'ZCode/3.12.3' },
  { id: 'pi', label: 'Pi', userAgent: 'pi/1.8.0' },
  { id: 'ohMyPi', label: 'Oh My Pi', userAgent: 'omp/19.4.9' },
];

/**
 * Resolve a stored UA string to a display label for history/badges: the
 * preset label when it matches, the raw UA otherwise, `null` when the run
 * used the honest ModelProbe default.
 */
export function clientIdentityLabel(userAgent: string | null): string | null {
  const trimmed = userAgent?.trim() ?? '';
  if (trimmed === '') return null;
  const preset = CLIENT_IDENTITY_PRESETS.find((p) => p.userAgent === trimmed);
  return preset?.label ?? trimmed;
}

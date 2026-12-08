import type { DiscoveredModel } from '@/lib/ipc/types';

export type ModelGroupMode = 'subPrefix' | 'majorPrefix' | 'flat';

export interface DerivedModelPrefix {
  key: string;
  label: string;
  rootFamily: string;
  genRank: number;
}

export interface ModelPrefixGroup {
  key: string;
  label: string;
  rootFamily: string;
  genRank: number;
  allSkippedByDefault: boolean;
  models: DiscoveredModel[];
  eligibleIds: string[];
}

function stripNamespace(modelId: string): string {
  return modelId
    .trim()
    .toLowerCase()
    .replace(/^[a-z0-9_.-]+\//, '');
}

/**
 * Extracts a prefix group (`gpt-6-*`, `gpt-5-*`, `gpt-4o-*`, `claude-5-*`, `gemini-2.5-*`
 * in `subPrefix` mode, or `gpt-*`, `claude-*`, `gemini-*`, `chat-*` in `majorPrefix` mode).
 */
export function deriveModelPrefix(
  modelId: string,
  mode: 'subPrefix' | 'majorPrefix',
): DerivedModelPrefix {
  const core = stripNamespace(modelId);
  if (!core) {
    return { key: 'other', label: 'other', rootFamily: 'other', genRank: 0 };
  }

  if (mode === 'majorPrefix') {
    if (/^gpt(?:[-_.]|$)/.test(core)) {
      return { key: 'gpt-*', label: 'gpt-*', rootFamily: 'gpt', genRank: 10 };
    }
    if (/^chatgpt(?:[-_.]|$)/.test(core)) {
      return {
        key: 'chatgpt-*',
        label: 'chatgpt-*',
        rootFamily: 'gpt',
        genRank: 9,
      };
    }
    if (/^o\d+(?:[-_.]|$)/.test(core)) {
      return { key: 'o-*', label: 'o-*', rootFamily: 'o', genRank: 9 };
    }
    const knownRoot = core.match(
      /^(claude|gemini|deepseek|qwen|glm|llama|grok|kimi|moonshot|yi|ernie|doubao|minimax|mistral|mixtral|pixtral|codestral|baichuan|hunyuan|step)/,
    );
    if (knownRoot?.[1]) {
      const fam = knownRoot[1];
      return {
        key: `${fam}-*`,
        label: `${fam}-*`,
        rootFamily: fam,
        genRank: 8,
      };
    }
    for (const multi of ['text-embedding', 'omni-moderation', 'dall-e']) {
      if (core === multi || core.startsWith(`${multi}-`)) {
        return {
          key: `${multi}-*`,
          label: `${multi}-*`,
          rootFamily: multi,
          genRank: 1,
        };
      }
    }
    const seg = core.split(/[-_]/)[0] ?? core;
    if (seg && seg !== core) {
      return {
        key: `${seg}-*`,
        label: `${seg}-*`,
        rootFamily: seg,
        genRank: 5,
      };
    }
    return { key: core, label: core, rootFamily: core, genRank: 4 };
  }

  // ── subPrefix mode (`gpt-6-*`, `gpt-5-*`, `gpt-4o-*`, `claude-5-*`, `gemini-2.5-*`) ──

  // 1. OpenAI GPT series
  const gptOmni = core.match(/^gpt-(\d+)o(?:[-_.]|$)/);
  if (gptOmni?.[1]) {
    const ver = gptOmni[1];
    return {
      key: `gpt-${ver}o-*`,
      label: `gpt-${ver}o-*`,
      rootFamily: 'gpt',
      genRank: Number(ver) + 0.5,
    };
  }
  if (/^gpt-3\.5(?:[-_.]|$)/.test(core)) {
    return {
      key: 'gpt-3.5-*',
      label: 'gpt-3.5-*',
      rootFamily: 'gpt',
      genRank: 3.5,
    };
  }
  const gptGen = core.match(/^gpt-(\d+)(?:[-_.]|$)/);
  if (gptGen?.[1]) {
    const major = gptGen[1];
    return {
      key: `gpt-${major}-*`,
      label: `gpt-${major}-*`,
      rootFamily: 'gpt',
      genRank: Number(major),
    };
  }
  const gptSpecial = core.match(
    /^gpt-(image|realtime|audio|transcribe|moderation)(?:[-_.]|$)/,
  );
  if (gptSpecial?.[1]) {
    const sub = gptSpecial[1];
    return {
      key: `gpt-${sub}-*`,
      label: `gpt-${sub}-*`,
      rootFamily: 'gpt',
      genRank: 1.5,
    };
  }
  if (/^chatgpt(?:[-_.]|$)/.test(core)) {
    return {
      key: 'chatgpt-*',
      label: 'chatgpt-*',
      rootFamily: 'gpt',
      genRank: 4.4,
    };
  }
  if (/^gpt(?:[-_.]|$)/.test(core)) {
    return { key: 'gpt-*', label: 'gpt-*', rootFamily: 'gpt', genRank: 2 };
  }

  // 2. OpenAI o-series reasoning (`o1-*`, `o3-*`, `o4-*`)
  const oSeries = core.match(/^o(\d+)(?:[-_.]|$)/);
  if (oSeries?.[1]) {
    const n = oSeries[1];
    return {
      key: `o${n}-*`,
      label: `o${n}-*`,
      rootFamily: 'o',
      genRank: Number(n),
    };
  }

  // 3. Anthropic Claude (`claude-sonnet-4-5`, `claude-opus-5-5`, `claude-fable-5-2`, `claude-3-7-sonnet`)
  const claudeTierFirst = core.match(/^claude-[a-z]+-(\d+)(?:[-_.]|$)/);
  if (claudeTierFirst?.[1]) {
    const major = claudeTierFirst[1];
    return {
      key: `claude-${major}-*`,
      label: `claude-${major}-*`,
      rootFamily: 'claude',
      genRank: Number(major),
    };
  }
  const claudeNumFirst = core.match(/^claude-(\d+)(?:[-_.]|$)/);
  if (claudeNumFirst?.[1]) {
    const major = claudeNumFirst[1];
    return {
      key: `claude-${major}-*`,
      label: `claude-${major}-*`,
      rootFamily: 'claude',
      genRank: Number(major),
    };
  }
  if (/^claude(?:[-_.]|$)/.test(core)) {
    return {
      key: 'claude-*',
      label: 'claude-*',
      rootFamily: 'claude',
      genRank: 2,
    };
  }

  // 4. Google Gemini (`gemini-3-*`, `gemini-2.5-*`, `gemini-2.0-*`, `gemini-1.5-*`)
  const geminiDec = core.match(/^gemini-(\d+\.\d+)(?:[-_.]|$)/);
  if (geminiDec?.[1]) {
    const ver = geminiDec[1];
    return {
      key: `gemini-${ver}-*`,
      label: `gemini-${ver}-*`,
      rootFamily: 'gemini',
      genRank: Number.parseFloat(ver),
    };
  }
  const geminiInt = core.match(/^gemini-(\d+)(?:[-_.]|$)/);
  if (geminiInt?.[1]) {
    const ver = geminiInt[1];
    return {
      key: `gemini-${ver}-*`,
      label: `gemini-${ver}-*`,
      rootFamily: 'gemini',
      genRank: Number(ver),
    };
  }
  if (/^gemini(?:[-_.]|$)/.test(core)) {
    return {
      key: 'gemini-*',
      label: 'gemini-*',
      rootFamily: 'gemini',
      genRank: 2,
    };
  }

  // 5. DeepSeek (`deepseek-r1-*`, `deepseek-v3-*`, `deepseek-*`)
  const dsSeries = core.match(/^deepseek-(r\d+|v\d+)(?:[-_.]|$)/);
  if (dsSeries?.[1]) {
    const sub = dsSeries[1];
    return {
      key: `deepseek-${sub}-*`,
      label: `deepseek-${sub}-*`,
      rootFamily: 'deepseek',
      genRank: 5,
    };
  }
  if (/^deepseek(?:[-_.]|$)/.test(core)) {
    return {
      key: 'deepseek-*',
      label: 'deepseek-*',
      rootFamily: 'deepseek',
      genRank: 4,
    };
  }

  // 6. Qwen (`qwen4-*`, `qwen3-*`, `qwen2.5-*`, `qwen-*`)
  const qwenVer = core.match(/^qwen-?(\d+(?:\.\d+)?)(?:[-_.]|$)/);
  if (qwenVer?.[1]) {
    const ver = qwenVer[1];
    return {
      key: `qwen${ver}-*`,
      label: `qwen${ver}-*`,
      rootFamily: 'qwen',
      genRank: Number.parseFloat(ver),
    };
  }
  if (/^qwen/.test(core)) {
    return { key: 'qwen-*', label: 'qwen-*', rootFamily: 'qwen', genRank: 2 };
  }

  // 7. GLM / Llama / Grok generation prefixes (`glm-4-*`, `llama-4-*`, `grok-4-*`)
  const numberedFam = core.match(
    /^(glm|llama|grok)-?(\d+)(?:\.\d+)?(?:[-_.]|$)/,
  );
  if (numberedFam?.[1] && numberedFam[2]) {
    const fam = numberedFam[1];
    const major = numberedFam[2];
    return {
      key: `${fam}-${major}-*`,
      label: `${fam}-${major}-*`,
      rootFamily: fam,
      genRank: Number(major),
    };
  }

  // 8. Multi-word utility prefixes
  for (const multi of ['text-embedding', 'omni-moderation', 'dall-e']) {
    if (core === multi || core.startsWith(`${multi}-`)) {
      return {
        key: `${multi}-*`,
        label: `${multi}-*`,
        rootFamily: multi,
        genRank: 1,
      };
    }
  }

  // 9. General first-token hyphen prefix (`codex-*`, `tts-*`, `whisper-*`, `chat-*`)
  const firstSeg = core.split(/[-_]/)[0] ?? core;
  if (firstSeg && firstSeg !== core) {
    return {
      key: `${firstSeg}-*`,
      label: `${firstSeg}-*`,
      rootFamily: firstSeg,
      genRank: 3,
    };
  }

  return { key: core, label: core, rootFamily: core, genRank: 2 };
}

function compareModelsNatural(a: DiscoveredModel, b: DiscoveredModel): number {
  if (a.skipBatchByDefault !== b.skipBatchByDefault) {
    return a.skipBatchByDefault ? 1 : -1;
  }
  return b.id.localeCompare(a.id, undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

export function buildModelPrefixGroups(
  models: DiscoveredModel[],
  mode: 'subPrefix' | 'majorPrefix',
  preserveExplicitSort: boolean,
): ModelPrefixGroup[] {
  const bucketMap = new Map<
    string,
    {
      meta: DerivedModelPrefix;
      firstSeenOrder: number;
      models: DiscoveredModel[];
    }
  >();
  const familyFirstSeen = new Map<string, number>();

  models.forEach((model, idx) => {
    const meta = deriveModelPrefix(model.id, mode);
    if (!familyFirstSeen.has(meta.rootFamily)) {
      familyFirstSeen.set(meta.rootFamily, idx);
    }
    const existing = bucketMap.get(meta.key);
    if (existing) {
      existing.models.push(model);
    } else {
      bucketMap.set(meta.key, {
        meta,
        firstSeenOrder: idx,
        models: [model],
      });
    }
  });

  const groups: Array<ModelPrefixGroup & { firstSeenOrder: number }> = [];
  for (const {
    meta,
    firstSeenOrder,
    models: bucketModels,
  } of bucketMap.values()) {
    const orderedModels = preserveExplicitSort
      ? bucketModels
      : [...bucketModels].sort(compareModelsNatural);
    const nonSkipped = orderedModels
      .filter((m) => !m.skipBatchByDefault)
      .map((m) => m.id);
    const allSkipped = nonSkipped.length === 0;
    groups.push({
      key: meta.key,
      label: meta.label,
      rootFamily: meta.rootFamily,
      genRank: meta.genRank,
      allSkippedByDefault: allSkipped,
      models: orderedModels,
      eligibleIds:
        nonSkipped.length > 0 ? nonSkipped : orderedModels.map((m) => m.id),
      firstSeenOrder,
    });
  }

  if (!preserveExplicitSort) {
    // Track whether an entire rootFamily is non-chat utility models
    const familyHasChat = new Set<string>();
    for (const g of groups) {
      if (!g.allSkippedByDefault) familyHasChat.add(g.rootFamily);
    }

    groups.sort((a, b) => {
      // 1. Groups with active chat models always come above all-skipped utility groups
      if (a.allSkippedByDefault !== b.allSkippedByDefault) {
        return a.allSkippedByDefault ? 1 : -1;
      }
      // 2. Keep sibling sub-prefixes of the same rootFamily contiguous, ordered newest gen first
      if (a.rootFamily === b.rootFamily) {
        if (b.genRank !== a.genRank) return b.genRank - a.genRank;
        return a.firstSeenOrder - b.firstSeenOrder;
      }
      const famChatA = familyHasChat.has(a.rootFamily);
      const famChatB = familyHasChat.has(b.rootFamily);
      if (famChatA !== famChatB) return famChatA ? -1 : 1;

      const famOrderA = familyFirstSeen.get(a.rootFamily) ?? a.firstSeenOrder;
      const famOrderB = familyFirstSeen.get(b.rootFamily) ?? b.firstSeenOrder;
      return famOrderA - famOrderB;
    });
  }

  return groups.map(({ firstSeenOrder: _unused, ...rest }) => rest);
}

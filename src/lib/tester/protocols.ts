import type {
  DetectedEndpoint,
  ProtocolKind,
  TesterProbeModelsArgs,
} from '@/lib/ipc/types';

/** Match DetectedEndpoint::model_protocol_overrides in the CLI. */
export function modelProtocolOverrides(endpoint: DetectedEndpoint) {
  const overrides = new Map<string, ProtocolKind>();
  for (const { id, supportedProtocols } of endpoint.models) {
    const first = supportedProtocols[0];
    if (first && !supportedProtocols.includes(endpoint.preferredProtocol)) {
      overrides.set(id, first);
    }
  }
  return overrides;
}

/** Keep one run, progress stream and concurrency budget for a mixed batch.
 * Homogeneous selections use their actual protocol in the run summary. */
export function batchProtocols(
  ids: string[],
  protocol: ProtocolKind,
  overrides?: ReadonlyMap<string, ProtocolKind>,
): Pick<TesterProbeModelsArgs, 'protocol' | 'modelProtocols'> {
  if (!overrides?.size || !ids.length) return { protocol };
  const first = overrides.get(ids[0]!) ?? protocol;
  if (ids.every((id) => (overrides.get(id) ?? protocol) === first)) {
    return { protocol: first };
  }
  const modelProtocols = Object.fromEntries(
    ids.filter((id) => overrides.has(id)).map((id) => [id, overrides.get(id)!]),
  );
  return { protocol, modelProtocols };
}

/** Older history documents can lack per-model protocol information. */
export function hasMixedProtocols(summaryJson: string): boolean {
  try {
    const doc = JSON.parse(summaryJson) as {
      results?: { protocol?: ProtocolKind }[];
    };
    return (
      new Set(doc.results?.map((r) => r.protocol).filter(Boolean)).size > 1
    );
  } catch {
    return false;
  }
}

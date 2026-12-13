/** Matches the backend's accepted client run-id shape: `[A-Za-z0-9-]{1,64}`. */
export function newProbeRunId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

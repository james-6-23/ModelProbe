import type { Channel } from '@tauri-apps/api/core';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRealIpc } from './real';
import type {
  BalanceSnapshot,
  DetectedEndpoint,
  TesterDetectEndpointArgs,
} from './types';

const input: TesterDetectEndpointArgs = {
  baseUrl: 'http://127.0.0.1/v1',
  rawUrlMode: false,
  auth: { kind: 'none' },
  protocolHint: null,
  vendorHint: null,
  candidateModels: [],
  clientIdentity: null,
};
const endpoint: DetectedEndpoint = {
  normalizedBaseUrl: input.baseUrl,
  rawUrlMode: false,
  vendorHint: null,
  preferredProtocol: 'openaiChat',
  protocols: [],
  models: [],
  balance: null,
  warnings: [],
};
const balance: BalanceSnapshot = {
  source: 'test',
  totalUsd: 5,
  usedUsd: 1,
  remainingUsd: 4,
  currency: 'USD',
  rawText: null,
};
type DiscoveryArgs = {
  input: TesterDetectEndpointArgs;
  onBalance: Channel<BalanceSnapshot | null>;
};

describe('discovery billing channel', () => {
  afterEach(() => clearMocks());

  it('includes a fast channel reply in the initial discovery', async () => {
    const onBalance = vi.fn();
    mockIPC((cmd, args) => {
      expect(cmd).toBe('tester_detect_endpoint');
      const wire = args as DiscoveryArgs;
      expect(wire.input).toEqual(input);
      wire.onBalance.onmessage(balance);
      return { ...endpoint };
    });
    const result = await createRealIpc().testerDetectEndpoint({
      ...input,
      onBalance,
    });
    expect(result.balance).toEqual(balance);
    expect(onBalance).not.toHaveBeenCalled();
  });

  it('delivers a later balance only to its own discovery', async () => {
    const onBalance = vi.fn();
    const channels: Channel<BalanceSnapshot | null>[] = [];
    mockIPC((_cmd, args) => {
      channels.push((args as DiscoveryArgs).onBalance);
      return { ...endpoint };
    });
    const ipc = createRealIpc();
    const first = await ipc.testerDetectEndpoint({ ...input, onBalance });
    const second = await ipc.testerDetectEndpoint({ ...input, onBalance });
    expect(first.balance).toBeNull();
    channels[1]!.onmessage(null);
    channels[0]!.onmessage(balance);
    expect(onBalance).toHaveBeenCalledTimes(1);
    expect(onBalance.mock.calls[0]![0]).toBe(first);
    expect(onBalance.mock.calls[0]![0]).not.toBe(second);
    expect(onBalance.mock.calls[0]![1]).toEqual(balance);
  });

  it('keeps the synchronous balance path for pool checks', async () => {
    mockIPC((_cmd, args) => {
      expect(args).toEqual({ input });
      return { ...endpoint, balance };
    });
    expect((await createRealIpc().testerDetectEndpoint(input)).balance).toEqual(
      balance,
    );
  });
});

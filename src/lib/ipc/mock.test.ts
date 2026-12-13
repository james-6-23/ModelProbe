import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockIpc } from './mock';
import type { IpcApi } from './types';

function freshIpc(): IpcApi {
  return createMockIpc({ liveEvents: false, latency: 0 });
}

describe('mock ipc', () => {
  let ipc: IpcApi;

  beforeEach(() => {
    ipc = freshIpc();
  });

  describe('settings', () => {
    const defaultProxy = { mode: 'system', url: '', bypassLocal: true };

    it('round-trips the language and emits settings:updated', async () => {
      const handler = vi.fn();
      const unlisten = await ipc.listen('settings:updated', handler);

      expect(await ipc.settingsGet()).toEqual({
        language: 'zh-CN',
        showInMenuBar: true,
        hideDockIconWhenClosed: false,
        proxy: defaultProxy,
      });
      const next = await ipc.settingsUpdate({ language: 'en' });

      expect(next).toEqual({
        language: 'en',
        showInMenuBar: true,
        hideDockIconWhenClosed: false,
        proxy: defaultProxy,
      });
      expect(await ipc.settingsGet()).toEqual({
        language: 'en',
        showInMenuBar: true,
        hideDockIconWhenClosed: false,
        proxy: defaultProxy,
      });
      expect(handler).toHaveBeenCalledWith({
        language: 'en',
        showInMenuBar: true,
        hideDockIconWhenClosed: false,
        proxy: defaultProxy,
      });

      unlisten();
      await ipc.settingsUpdate({ language: 'zh-CN' });
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('rejects an unknown language', async () => {
      await expect(
        ipc.settingsUpdate({ language: 'fr' as never }),
      ).rejects.toBeTruthy();
      expect(await ipc.settingsGet()).toEqual({
        language: 'zh-CN',
        showInMenuBar: true,
        hideDockIconWhenClosed: false,
        proxy: defaultProxy,
      });
    });
  });

  describe('endpoint parsing', () => {
    it('extracts a base URL and key from pasted text', async () => {
      const parsed = await ipc.testerParseInput({
        text: 'https://api.example.com/v1\nsk-test-1234567890abcdef',
      });
      expect(parsed.baseUrl).toContain('api.example.com');
      expect(parsed.apiKeys.length).toBeGreaterThan(0);
    });
  });

  describe('presets', () => {
    it('lists seeded presets, saves a new one and deletes it', async () => {
      const before = await ipc.testerPresetsList();
      expect(before.length).toBeGreaterThan(0);

      const saved = await ipc.testerPresetsSave({
        id: null,
        label: 'Local test',
        baseUrl: 'https://api.example.com/v1',
        rawUrlMode: false,
        protocolHint: null,
        vendorHint: null,
        auth: { kind: 'none' },
      });
      const afterSave = await ipc.testerPresetsList();
      expect(afterSave.map((p) => p.id)).toContain(saved.id);
      expect(JSON.stringify(afterSave)).not.toMatch(/sk-[A-Za-z0-9]{16,}/);

      await ipc.testerPresetsDelete({ id: saved.id });
      const afterDelete = await ipc.testerPresetsList();
      expect(afterDelete.map((p) => p.id)).not.toContain(saved.id);
    });
  });

  describe('history', () => {
    it('queries seeded runs with totals and stats', async () => {
      const page = await ipc.testerHistoryQuery({ limit: 50 });
      expect(page.items.length).toBeGreaterThan(0);
      expect(page.total).toBe(page.items.length);
    });

    it('filters the ledger by the actual protocol of each model in a mixed run', async () => {
      const sample = (await ipc.testerHistoryModelRecords({})).records[0]!
        .result;
      await ipc.testerRecordProbeRun({
        baseUrl: 'https://mixed.example/v1',
        rawUrlMode: false,
        auth: { kind: 'none' },
        protocol: 'openaiChat',
        presetId: null,
        vendorHint: null,
        profile: 'ping',
        language: 'en',
        clientIdentity: null,
        results: [
          { ...sample, modelId: 'chat', protocol: 'openaiChat' },
          { ...sample, modelId: 'alternate', protocol: 'anthropicMessages' },
        ],
      });
      const rows = await ipc.testerHistoryModelRecords({
        search: 'mixed.example',
        protocol: 'anthropicMessages',
      });
      expect(rows.total).toBe(1);
      expect(rows.records[0]).toMatchObject({
        protocol: 'anthropicMessages',
        result: { modelId: 'alternate' },
      });
    });

    it('pins a run and keeps it when clearing unpinned history', async () => {
      const { items } = await ipc.testerHistoryQuery({ limit: 50 });
      const target = items[0]!;
      expect(
        await ipc.testerHistorySetPinned({ id: target.id, pinned: true }),
      ).toEqual({ ok: true });

      const { deleted } = await ipc.testerHistoryClear({
        includePinned: false,
      });
      expect(deleted).toBe(
        items.filter((r) => r.id !== target.id && !r.pinned).length,
      );

      const remaining = await ipc.testerHistoryQuery({ limit: 50 });
      expect(remaining.items.map((r) => r.id)).toContain(target.id);

      await ipc.testerHistoryClear({ includePinned: true });
      expect((await ipc.testerHistoryQuery({ limit: 50 })).total).toBe(0);
    });

    it('reports ok: false when pinning a run that does not exist', async () => {
      expect(
        await ipc.testerHistorySetPinned({ id: 'missing', pinned: true }),
      ).toEqual({ ok: false });
    });

    it('deletes a single run', async () => {
      const { items } = await ipc.testerHistoryQuery({ limit: 50 });
      await ipc.testerHistoryDelete({ id: items[0]!.id });
      const after = await ipc.testerHistoryQuery({ limit: 50 });
      expect(after.items.map((r) => r.id)).not.toContain(items[0]!.id);
    });
  });

  describe('models catalog', () => {
    it('searches the catalog by query', async () => {
      const results = await ipc.testerModelsCatalogSearch({ query: 'gpt' });
      expect(Array.isArray(results)).toBe(true);
    });
  });
});

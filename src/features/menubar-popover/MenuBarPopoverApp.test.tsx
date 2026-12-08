import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { __setIpcForTests, type IpcApi } from '@/lib/ipc';
import { createMockIpc } from '@/lib/ipc/mock';
import { setLanguage } from '@/lib/i18n';
import { MenuBarPopoverApp } from './MenuBarPopoverApp';

function renderPopover() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MenuBarPopoverApp />
    </QueryClientProvider>,
  );
}

describe('MenuBarPopoverApp', () => {
  let ipc: IpcApi;

  beforeEach(async () => {
    setLanguage('en');
    ipc = createMockIpc({
      liveEvents: false,
      latency: 0,
      mockClipboardText:
        'API: https://jojocode.com/v1\nkey: sk-z8kGcmFwTESTmockKEY0000000000000000000000hmlc',
    });
    await ipc.settingsUpdate({ language: 'en' });
    __setIpcForTests(ipc);
  });

  afterEach(() => {
    __setIpcForTests(null);
  });

  it('renders saved presets, copies full API key via backend, and hands off to main workbench', async () => {
    const copySpy = vi.spyOn(ipc, 'testerCopyReport');
    const openMainSpy = vi.spyOn(ipc, 'appOpenMainWindow');
    const user = userEvent.setup();

    renderPopover();

    expect(await screen.findByText(/New API · Jojocode/i)).toBeInTheDocument();

    const copyBtn = await screen.findByRole('button', {
      name: /Copy Full Key/i,
    });
    await user.click(copyBtn);

    await waitFor(() => {
      expect(copySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          includeFullKey: true,
          auth: { kind: 'preset', presetId: 'preset-newapi-demo' },
        }),
      );
    });

    await user.click(screen.getByRole('button', { name: /Open Workbench/i }));
    expect(openMainSpy).toHaveBeenCalledWith({ screen: 'lab' });
  });

  it('detects clipboard endpoint and runs 1-click quick probe right inside the popover', async () => {
    const user = userEvent.setup();
    renderPopover();

    expect(
      await screen.findByText(/Clipboard: jojocode\.com/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Test Here/i }));

    // Shows detected balance and first probed model inside the mini session card
    expect(await screen.findByText(/\$42\.80/)).toBeInTheDocument();
    expect(await screen.findByText('gpt-6-astra')).toBeInTheDocument();
    expect(await screen.findByText(/codex-gpt-5/i)).toBeInTheDocument();

    // Clicking another model row probes it and renders latency + tok/s
    await user.click(screen.getByText('gpt-5.6-sol'));
    expect(await screen.findByText(/tok\/s/i)).toBeInTheDocument();
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';
import { __setIpcForTests, type IpcApi } from '@/lib/ipc';
import { createMockIpc } from '@/lib/ipc/mock';
import { setLanguage } from '@/lib/i18n';
import { getUiPreferences, resetUiPreferences } from '@/lib/preferences';
import { WorkbenchProvider } from '@/stores/workbenchStore';
import { SettingsScreen } from './SettingsScreen';

function renderSettings() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <WorkbenchProvider>
          <SettingsScreen />
        </WorkbenchProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('SettingsScreen', () => {
  let ipc: IpcApi;

  beforeEach(async () => {
    setLanguage('en');
    resetUiPreferences();
    ipc = createMockIpc({ liveEvents: false, latency: 0 });
    await ipc.settingsUpdate({ language: 'en' });
    __setIpcForTests(ipc);
  });

  afterEach(() => {
    __setIpcForTests(null);
    resetUiPreferences();
  });

  it('exposes Endpoint Lab defaults and applies them instantly', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(await screen.findByRole('tab', { name: /Endpoint Lab/i }));
    expect(
      await screen.findByRole('heading', { name: /Endpoint Lab Defaults/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '8' }));
    expect(getUiPreferences().defaultLabConcurrency).toBe(8);
  });

  it('clears unpinned history after confirmation', async () => {
    const user = userEvent.setup();
    const before = await ipc.testerHistoryQuery({ limit: 50 });
    const pinned = before.items.filter((r) => r.pinned).length;
    renderSettings();

    await user.click(await screen.findByRole('tab', { name: /Data/i }));
    const clear = await screen.findByRole('button', { name: /Clear history/i });
    await waitFor(() => expect(clear).toBeEnabled());
    await user.click(clear);

    const dialog = await screen.findByRole('dialog');
    const buttons = Array.from(dialog.querySelectorAll('button')).filter((b) =>
      /Clear history/i.test(b.textContent ?? ''),
    );
    await user.click(buttons[buttons.length - 1]!);

    await waitFor(async () => {
      expect((await ipc.testerHistoryQuery({ limit: 50 })).total).toBe(pinned);
    });
  });

  it('resets UI preferences from the data section', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(await screen.findByRole('tab', { name: /Endpoint Lab/i }));
    await user.click(await screen.findByRole('button', { name: '8' }));
    expect(getUiPreferences().defaultLabConcurrency).toBe(8);

    await user.click(screen.getByRole('tab', { name: /Data/i }));
    await user.click(await screen.findByRole('button', { name: /^Reset$/i }));
    expect(getUiPreferences().defaultLabConcurrency).not.toBe(8);
  });
});

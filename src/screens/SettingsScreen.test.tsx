import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';
import { __setIpcForTests, type IpcApi } from '@/lib/ipc';
import { createMockIpc } from '@/lib/ipc/mock';
import { setLanguage } from '@/lib/i18n';
import { getUiPreferences, resetUiPreferences } from '@/lib/preferences';
import { __setUpdaterDriverForTests, isNewerSemver } from '@/lib/updater';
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
    __setUpdaterDriverForTests(null);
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

  it('switches Appearance Studio materials, accent colors, glass intensity, and navigation layout live', async () => {
    const user = userEvent.setup();
    renderSettings();

    expect(
      await screen.findByRole('heading', { name: /Appearance Studio/i }),
    ).toBeInTheDocument();

    // Default material is Liquid Glass
    expect(getUiPreferences().visualStyle).toBe('liquidGlass');
    expect(document.documentElement.dataset.style).toBe('liquidGlass');

    // Switch material to Frosted Crystal
    await user.click(screen.getByRole('button', { name: /Frosted Crystal/i }));
    expect(getUiPreferences().visualStyle).toBe('frostedCrystal');
    expect(document.documentElement.dataset.style).toBe('frostedCrystal');

    // Switch Accent Color to Starlight Indigo
    await user.click(screen.getByRole('button', { name: /Starlight Indigo/i }));
    expect(getUiPreferences().accentColor).toBe('indigo');
    expect(document.documentElement.dataset.accent).toBe('indigo');

    // Switch Glass Intensity to Deep Frost
    await user.click(screen.getByRole('tab', { name: /Deep Frost/i }));
    expect(getUiPreferences().glassIntensity).toBe('deep');
    expect(document.documentElement.dataset.glassIntensity).toBe('deep');

    // Switch Navigation Layout to Classic Floating Glass Sidebar
    await user.click(
      screen.getByRole('button', {
        name: /Classic Floating Glass Sidebar/i,
      }),
    );
    expect(getUiPreferences().navLayout).toBe('floatingSidebar');
    expect(document.documentElement.dataset.navLayout).toBe('floatingSidebar');
  });

  it('switches silk gradient themes via both quick swatches and the searchable Raycast Theme dropdown', async () => {
    const user = userEvent.setup();
    renderSettings();

    expect(
      await screen.findByRole('heading', { name: /Appearance Studio/i }),
    ).toBeInTheDocument();

    // 1) Click the quick gradient swatch for Sunset (Dark Gradient)
    await user.click(screen.getByRole('button', { name: /^Sunset$/i }));
    expect(getUiPreferences().colorTheme).toBe('sunset');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.dataset.colorTheme).toBe('sunset');

    // 2) Click the quick gradient swatch for Sunrise Dawn (Light Gradient)
    await user.click(screen.getByRole('button', { name: /^Sunrise Dawn$/i }));
    expect(getUiPreferences().colorTheme).toBe('dawn');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.dataset.colorTheme).toBe('dawn');

    // 3) Open searchable Raycast Theme dropdown, filter to 'midnight', and pick Midnight
    await user.click(screen.getByRole('button', { name: /^Theme$/i }));
    const searchInput = await screen.findByPlaceholderText(/^Search\.\.\.$/i);
    await user.type(searchInput, 'midnight');
    await user.click(
      await screen.findByRole('menuitem', { name: /Midnight/i }),
    );
    expect(getUiPreferences().colorTheme).toBe('midnight');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.dataset.colorTheme).toBe('midnight');
  });

  it('checks, downloads, installs, and relaunches in-app software updates end-to-end', async () => {
    expect(isNewerSemver('0.2.0', '0.1.0')).toBe(true);
    expect(isNewerSemver('0.1.0', '0.1.0')).toBe(false);
    expect(isNewerSemver('0.2.0', '0.2.0-beta.1')).toBe(true);

    const relaunchSpy = vi.fn().mockResolvedValue(undefined);
    __setUpdaterDriverForTests({
      getVersion: () => '0.1.0',
      relaunch: relaunchSpy,
      check: async () => ({
        version: '0.2.0',
        body: '- Signed hot-update support\n- Faster probe concurrency',
        downloadAndInstall: async (onEvent) => {
          onEvent?.({ event: 'Started', data: { contentLength: 10_485_760 } });
          onEvent?.({ event: 'Progress', data: { chunkLength: 5_242_880 } });
          onEvent?.({ event: 'Finished' });
        },
        close: async () => {},
      }),
    });

    const user = userEvent.setup();
    renderSettings();

    await user.click(
      await screen.findByRole('tab', { name: /About & Updates/i }),
    );
    await user.click(
      await screen.findByRole('button', { name: /Check for Updates/i }),
    );

    expect(
      await screen.findByText(/Update v0\.2\.0 is available/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Signed hot-update support/i)).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Download & Install v0\.2\.0/i }),
    );
    expect(
      await screen.findByText(/v0\.2\.0 is installed — restart to finish/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Restart & Apply/i }));
    expect(relaunchSpy).toHaveBeenCalledTimes(1);
  });

  it('toggles Show in Menu Bar setting and persists via settingsUpdate IPC', async () => {
    const updateSpy = vi.spyOn(ipc, 'settingsUpdate');
    const user = userEvent.setup();
    renderSettings();

    const menuBarSwitch = await screen.findByRole('switch', {
      name: /Show in Menu Bar/i,
    });
    await waitFor(() => {
      expect(menuBarSwitch).toHaveAttribute('aria-checked', 'true');
    });

    await user.click(menuBarSwitch);
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith({ showInMenuBar: false });
      expect(menuBarSwitch).toHaveAttribute('aria-checked', 'false');
    });
  });

  it('toggles Hide Dock Icon on macOS and requires the menu bar icon', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    );
    const updateSpy = vi.spyOn(ipc, 'settingsUpdate');
    const user = userEvent.setup();
    renderSettings();

    const dockSwitch = await screen.findByRole('switch', {
      name: /Hide Dock Icon When Closed/i,
    });
    await waitFor(() => expect(dockSwitch).toBeEnabled());
    expect(dockSwitch).toHaveAttribute('aria-checked', 'false');

    await user.click(dockSwitch);
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith({ hideDockIconWhenClosed: true });
      expect(dockSwitch).toHaveAttribute('aria-checked', 'true');
    });

    await user.click(screen.getByRole('switch', { name: /Show in Menu Bar/i }));
    await waitFor(() => {
      expect(dockSwitch).toBeDisabled();
      expect(dockSwitch).toHaveAttribute('aria-checked', 'false');
    });
    vi.restoreAllMocks();
  });

  it('configures default test prompt inside Endpoint Lab settings and supports reset', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(await screen.findByRole('tab', { name: /Endpoint Lab/i }));
    const promptInput = await screen.findByLabelText(/Default test prompt/i);
    await user.type(promptInput, 'Respond with your exact model ID.');
    expect(getUiPreferences().defaultLabPrompt).toBe(
      'Respond with your exact model ID.',
    );

    await user.click(screen.getByRole('button', { name: /Reset default/i }));
    expect(getUiPreferences().defaultLabPrompt).toBe('');
  });

  it('configures custom proxy in its own Network Proxy tab, saves via settingsUpdate, and tests connectivity', async () => {
    const updateSpy = vi.spyOn(ipc, 'settingsUpdate');
    const testProxySpy = vi.spyOn(ipc, 'settingsTestProxy');
    const user = userEvent.setup();
    renderSettings();

    await user.click(
      await screen.findByRole('tab', { name: /Network Proxy/i }),
    );
    await user.click(await screen.findByRole('tab', { name: /^Custom$/i }));

    await user.click(screen.getByRole('button', { name: /Clash :7890/i }));
    const urlInput = screen.getByLabelText(/Proxy URL/i);
    expect(urlInput).toHaveValue('http://127.0.0.1:7890');

    await user.click(screen.getByRole('button', { name: /Save proxy/i }));
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith({
        proxy: {
          mode: 'custom',
          url: 'http://127.0.0.1:7890',
          bypassLocal: true,
        },
      });
    });

    await user.click(screen.getByRole('button', { name: /Test proxy/i }));
    await waitFor(() => {
      expect(testProxySpy).toHaveBeenCalledWith({
        proxy: {
          mode: 'custom',
          url: 'http://127.0.0.1:7890',
          bypassLocal: true,
        },
      });
    });
    expect(
      await screen.findByText(/Proxy reachable · api\.openai\.com/i),
    ).toBeInTheDocument();
  });
});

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

  it('switches macOS Appearance Studio materials, Apple accent colors, glass intensity, and navigation layout live', async () => {
    const user = userEvent.setup();
    renderSettings();

    expect(
      await screen.findByRole('heading', { name: /macOS Appearance Studio/i }),
    ).toBeInTheDocument();

    // Default material is macOS 27 Liquid Glass
    expect(getUiPreferences().visualStyle).toBe('liquidGlass');
    expect(document.documentElement.dataset.style).toBe('liquidGlass');

    // Switch material to Frosted Crystal
    await user.click(screen.getByRole('button', { name: /Frosted Crystal/i }));
    expect(getUiPreferences().visualStyle).toBe('frostedCrystal');
    expect(document.documentElement.dataset.style).toBe('frostedCrystal');

    // Switch Apple Accent Color to Starlight Indigo
    await user.click(screen.getByRole('button', { name: /Starlight Indigo/i }));
    expect(getUiPreferences().accentColor).toBe('indigo');
    expect(document.documentElement.dataset.accent).toBe('indigo');

    // Switch Glass Intensity to Deep Frost
    await user.click(screen.getByRole('tab', { name: /Deep Frost/i }));
    expect(getUiPreferences().glassIntensity).toBe('deep');
    expect(document.documentElement.dataset.glassIntensity).toBe('deep');

    // Switch Navigation Layout to Classic Apple Floating Glass Sidebar
    await user.click(
      screen.getByRole('button', {
        name: /Classic Apple Floating Glass Sidebar/i,
      }),
    );
    expect(getUiPreferences().navLayout).toBe('floatingSidebar');
    expect(document.documentElement.dataset.navLayout).toBe('floatingSidebar');
  });

  it('switches silk gradient themes via both quick swatches and the searchable Raycast Theme dropdown', async () => {
    const user = userEvent.setup();
    renderSettings();

    expect(
      await screen.findByRole('heading', { name: /macOS Appearance Studio/i }),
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
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App';
import { __setIpcForTests } from '@/lib/ipc';
import { createMockIpc } from '@/lib/ipc/mock';
import { setLanguage } from '@/lib/i18n';

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'modelprobe:sidebar-collapsed';

function renderApp() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>,
  );
}

describe('App workbench shell', () => {
  beforeEach(async () => {
    localStorage.removeItem(SIDEBAR_COLLAPSED_STORAGE_KEY);
    setLanguage('en');

    const ipc = createMockIpc({ latency: 0, liveEvents: false });
    await ipc.settingsUpdate({ language: 'en' });
    __setIpcForTests(ipc);
  });

  afterEach(() => {
    localStorage.removeItem(SIDEBAR_COLLAPSED_STORAGE_KEY);
    __setIpcForTests(null);
  });

  it('shows only the Lab, History and Settings screens in the sidebar', async () => {
    renderApp();

    const nav = await screen.findByRole('navigation');
    const labels = Array.from(nav.querySelectorAll('button')).map((b) =>
      b.textContent?.trim(),
    );
    expect(labels).toEqual(['Endpoint Lab', 'History', 'Settings']);
  });

  it('collapses and restores the sidebar with a persisted preference', async () => {
    const user = userEvent.setup();
    renderApp();

    await user.click(
      await screen.findByRole('button', { name: 'Collapse sidebar' }),
    );

    await waitFor(() => {
      expect(localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe('true');
    });
    expect(
      await screen.findByRole('button', { name: 'Expand sidebar' }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Expand sidebar' }));

    await waitFor(() => {
      expect(localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe('false');
    });
  });

  it('opens the Command Palette with ⌘K and navigates to Settings', async () => {
    const user = userEvent.setup();
    renderApp();

    await screen.findByRole('heading', { name: 'Endpoint Lab' });
    await user.keyboard('{Meta>}k{/Meta}');

    const input = await screen.findByPlaceholderText(
      /Type a command or paste/i,
    );
    await user.type(input, 'Settings');
    await user.keyboard('{Enter}');

    expect(
      await screen.findByRole('heading', { name: 'Settings' }),
    ).toBeInTheDocument();
  });

  it('navigates to Endpoint Lab via ⌘T and supports direct URL+Key paste in ⌘K', async () => {
    const user = userEvent.setup();
    renderApp();

    await user.click(
      within(await screen.findByRole('navigation')).getByRole('button', {
        name: /^History/,
      }),
    );
    await screen.findByRole('heading', { name: 'History' });
    await user.keyboard('{Meta>}t{/Meta}');
    expect(
      await screen.findByRole('heading', { name: 'Endpoint Lab' }),
    ).toBeInTheDocument();

    // Open Command Palette and paste URL + Key directly
    await user.keyboard('{Meta>}k{/Meta}');
    const input = await screen.findByPlaceholderText(
      /Type a command or paste/i,
    );
    await user.type(
      input,
      'https://jojocode.com/v1 sk-z8kGcmFwTESTmockKEY0000000000000000000000hmlc',
    );
    expect(
      await screen.findByText(/Test jojocode\.com now/i),
    ).toBeInTheDocument();
    await user.keyboard('{Enter}');

    expect(await screen.findByText('gpt-6-astra')).toBeInTheDocument();
  });

  it('preserves Endpoint Lab session when switching to History and back until explicitly closed', async () => {
    const user = userEvent.setup();
    renderApp();

    await user.click(
      within(await screen.findByRole('navigation')).getByRole('button', {
        name: /^History/,
      }),
    );
    await screen.findByRole('heading', { name: 'History' });
    await user.keyboard('{Meta>}t{/Meta}');
    expect(
      await screen.findByRole('heading', { name: 'Endpoint Lab' }),
    ).toBeInTheDocument();

    const textarea = await screen.findByPlaceholderText(
      /Paste chat snippet, URL \+ Key/i,
    );
    await user.type(
      textarea,
      'https://jojocode.com/v1\nsk-z8kGcmFwTESTmockKEY0000000000000000000000hmlc',
    );
    await user.click(screen.getByRole('button', { name: /Parse & Detect/i }));
    expect(await screen.findByText('gpt-6-astra')).toBeInTheDocument();

    // Switch away to History via sidebar navigation
    const nav = screen.getByRole('navigation');
    const historyBtn = Array.from(nav.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('History'),
    )!;
    await user.click(historyBtn);
    expect(
      await screen.findByRole('heading', { name: 'History' }),
    ).toBeInTheDocument();

    // Switch back to Endpoint Lab: detected models MUST still be preserved
    const labBtn = Array.from(nav.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Endpoint Lab'),
    )!;
    await user.click(labBtn);
    expect(
      await screen.findByRole('heading', { name: 'Endpoint Lab' }),
    ).toBeInTheDocument();
    expect(screen.getByText('gpt-6-astra')).toBeVisible();

    // Explicitly close session -> returns to fresh paste screen
    await user.click(screen.getByRole('button', { name: /Close Session/i }));
    expect(
      await screen.findByPlaceholderText(/Paste chat snippet, URL \+ Key/i),
    ).toBeInTheDocument();
  });
});

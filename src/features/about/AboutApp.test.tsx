import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { __setIpcForTests, type IpcApi } from '@/lib/ipc';
import { createMockIpc } from '@/lib/ipc/mock';
import { setLanguage } from '@/lib/i18n';
import { AboutApp } from './AboutApp';

function renderAbout() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <AboutApp />
    </QueryClientProvider>,
  );
}

describe('AboutApp', () => {
  let ipc: IpcApi;

  beforeEach(async () => {
    setLanguage('en');
    ipc = createMockIpc({ liveEvents: false, latency: 0 });
    __setIpcForTests(ipc);
  });

  afterEach(() => {
    __setIpcForTests(null);
  });

  it('renders the brand, a single version chip and the project links', async () => {
    renderAbout();

    expect(
      screen.getByRole('heading', { name: 'ModelProbe' }),
    ).toBeInTheDocument();
    expect(await screen.findByText(/^v\d+\.\d+/)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /GitHub Repository/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Release Notes/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Built with Tauri v2/i)).toBeInTheDocument();
  });

  it('hands off check-for-updates to the main window settings', async () => {
    const openMainSpy = vi.spyOn(ipc, 'appOpenMainWindow');
    const user = userEvent.setup();
    renderAbout();

    await user.click(
      await screen.findByRole('button', { name: /Check for Updates/i }),
    );

    expect(openMainSpy).toHaveBeenCalledWith({
      screen: 'settings',
      action: 'checkUpdates',
    });
  });
});

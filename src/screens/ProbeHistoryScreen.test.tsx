import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetHistoryViewMemory } from '@/features/probe-history/historyViewMemory';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';
import { __setIpcForTests, type IpcApi } from '@/lib/ipc';
import { createMockIpc } from '@/lib/ipc/mock';
import { setLanguage } from '@/lib/i18n';
import { getUiPreferences, resetUiPreferences } from '@/lib/preferences';
import {
  WorkbenchProvider,
  createWorkbenchStore,
  type WorkbenchStore,
} from '@/stores/workbenchStore';
import { ProbeHistoryScreen } from './ProbeHistoryScreen';

function renderScreen(store: WorkbenchStore) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <WorkbenchProvider store={store}>
          <ProbeHistoryScreen />
        </WorkbenchProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('ProbeHistoryScreen', () => {
  let ipc: IpcApi;

  beforeEach(async () => {
    setLanguage('en');
    resetUiPreferences();
    resetHistoryViewMemory();
    ipc = createMockIpc({ latency: 0, liveEvents: false });
    await ipc.settingsUpdate({ language: 'en' });
    __setIpcForTests(ipc);
  });

  afterEach(() => {
    __setIpcForTests(null);
    resetUiPreferences();
  });

  it('lists runs and shows the newest run in full', async () => {
    renderScreen(createWorkbenchStore({ screen: 'history' }));

    const list = await screen.findByRole('listbox', {
      name: 'Verification runs',
    });
    expect(within(list).getAllByRole('option')).toHaveLength(3);

    // Newest run auto-selected: parameters and per-model results.
    expect(await screen.findByText('Run parameters')).toBeInTheDocument();
    expect(
      screen.getByText('gpt-6-astra', { selector: 'code' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Returned: gpt-6-astra-mini')).toBeInTheDocument();
    expect(
      screen.getByText(/37\.60 USD left · 12\.40 used/),
    ).toBeInTheDocument();

    // Expanding a row reveals the stored reply.
    fireEvent.click(screen.getByText('gpt-5.6-sol', { selector: 'code' }));
    expect(
      await screen.findByText('I am gpt-5.6-sol, a large language model.'),
    ).toBeInTheDocument();
  });

  it('paginates runs and model records separately and only loads the ledger on demand', async () => {
    // Use a small simulated backend page cap so the test exercises the real
    // offset calculations without rendering hundreds of rows in jsdom.
    const getRuns = ipc.testerHistoryQuery.bind(ipc);
    const getRecords = ipc.testerHistoryModelRecords.bind(ipc);
    const runs = vi
      .spyOn(ipc, 'testerHistoryQuery')
      .mockImplementation((input) => getRuns({ ...input, limit: 2 }));
    const records = vi
      .spyOn(ipc, 'testerHistoryModelRecords')
      .mockImplementation((input) => getRecords({ ...input, limit: 2 }));
    renderScreen(createWorkbenchStore({ screen: 'history' }));
    const list = await screen.findByRole('listbox', {
      name: 'Verification runs',
    });
    expect(within(list).getAllByRole('option')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Load more (2/3)' }));
    await waitFor(() =>
      expect(within(list).getAllByRole('option')).toHaveLength(3),
    );
    expect(runs.mock.calls.map(([q]) => [q.offset, q.limit])).toEqual([
      [0, 50],
      [2, 50],
    ]);
    expect(records).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Model view' }));
    fireEvent.click(
      await screen.findByRole('button', { name: /Load more \(2\// }),
    );
    await screen.findByText('claude-sonnet-4-5', { selector: 'code' });
    expect(records.mock.calls.map(([q]) => [q.offset, q.limit])).toEqual([
      [0, 50],
      [2, 50],
    ]);
    expect(runs).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(records).toHaveBeenCalledTimes(4));
    expect(records.mock.calls.slice(2).map(([q]) => q.offset)).toEqual([0, 2]);
  });

  it('shows tested models and failure reasons right in the run list', async () => {
    renderScreen(createWorkbenchStore({ screen: 'history' }));
    const list = await screen.findByRole('listbox', {
      name: 'Verification runs',
    });
    expect(within(list).getAllByText('gpt-6-astra').length).toBeGreaterThan(0);
    expect(within(list).getByText('claude-sonnet-4-5')).toBeInTheDocument();
    expect(
      within(list).getAllByText(/\(429\)|HTTP 403|403/).length,
    ).toBeGreaterThan(0);
  });

  it('keeps search and selection when the screen is left and reopened', async () => {
    const store = createWorkbenchStore({ screen: 'history' });
    const first = renderScreen(store);
    const search = await screen.findByRole('textbox', { name: /Search host/i });
    fireEvent.change(search, { target: { value: 'anthropic' } });
    await waitFor(() => {
      const list = screen.getByRole('listbox', { name: 'Verification runs' });
      expect(within(list).getAllByRole('option')).toHaveLength(1);
    });
    first.unmount();

    renderScreen(store);
    expect(
      await screen.findByRole('textbox', { name: /Search host/i }),
    ).toHaveValue('anthropic');
    await waitFor(() => {
      const list = screen.getByRole('listbox', { name: 'Verification runs' });
      expect(within(list).getAllByRole('option')).toHaveLength(1);
    });
  });

  it('matches every search word, across fields and error codes', async () => {
    renderScreen(createWorkbenchStore({ screen: 'history' }));
    const search = await screen.findByRole('textbox', { name: /Search host/i });
    fireEvent.change(search, { target: { value: 'jojocode 429' } });
    await waitFor(() => {
      const list = screen.getByRole('listbox', { name: 'Verification runs' });
      expect(within(list).getAllByRole('option')).toHaveLength(1);
    });
    fireEvent.change(search, { target: { value: 'anthropic 429' } });
    expect(await screen.findByText('No runs match')).toBeInTheDocument();
  });

  it('moves the selection with the arrow keys and focuses search with /', async () => {
    renderScreen(createWorkbenchStore({ screen: 'history' }));
    const list = await screen.findByRole('listbox', {
      name: 'Verification runs',
    });
    await waitFor(() =>
      expect(within(list).getAllByRole('option')[0]).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    );
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await waitFor(() =>
      expect(within(list).getAllByRole('option')[1]).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    );
    fireEvent.keyDown(window, { key: 'k' });
    await waitFor(() =>
      expect(within(list).getAllByRole('option')[0]).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    );
    fireEvent.keyDown(window, { key: '/' });
    expect(screen.getByRole('textbox', { name: /Search host/i })).toHaveFocus();
  });

  it('opens legacy runs with a notice and focuses deep-linked runs', async () => {
    renderScreen(
      createWorkbenchStore({
        screen: 'history',
        historyFocusRunId: 'run-seed-1',
      }),
    );
    expect(
      await screen.findByText(/Recorded before detailed history existed/),
    ).toBeInTheDocument();
  });

  it('re-tests a run by handing it to the Lab', async () => {
    const store = createWorkbenchStore({ screen: 'history' });
    renderScreen(store);

    fireEvent.click(
      await screen.findByRole('button', { name: /Re-test in Lab/ }),
    );
    const state = store.getState();
    expect(state.screen).toBe('lab');
    expect(state.pendingLabAction).toMatchObject({
      kind: 'loadHistoryRun',
      models: ['gpt-6-astra', 'gpt-5.6-sol', 'codex-auto-review'],
    });
  });

  it('filters to pinned runs', async () => {
    renderScreen(createWorkbenchStore({ screen: 'history' }));
    const list = await screen.findByRole('listbox', {
      name: 'Verification runs',
    });
    expect(within(list).getAllByRole('option')).toHaveLength(3);

    fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));
    fireEvent.click(screen.getByRole('button', { name: /Pinned/ }));
    await screen.findByText('1 runs');
    expect(within(list).getAllByRole('option')).toHaveLength(1);

    // The active filter shows as a removable chip.
    fireEvent.click(
      screen.getByRole('button', { name: /Remove filter: Pinned/ }),
    );
    await waitFor(() =>
      expect(within(list).getAllByRole('option')).toHaveLength(3),
    );
  });

  it('filters by error type and keeps the open run when it is filtered out', async () => {
    renderScreen(createWorkbenchStore({ screen: 'history' }));
    const list = await screen.findByRole('listbox', {
      name: 'Verification runs',
    });
    const firstHost = within(list).getAllByRole('option')[0]!.textContent;
    await waitFor(() =>
      expect(within(list).getAllByRole('option')[0]).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));
    fireEvent.click(screen.getByRole('button', { name: /Rate limited/ }));
    await waitFor(() =>
      expect(within(list).getAllByRole('option')).toHaveLength(1),
    );
    const remaining = within(list).getAllByRole('option')[0]!;
    expect(remaining.textContent).not.toBe(firstHost);
    // The run that was open stays open; the list explains why it is missing.
    expect(remaining).toHaveAttribute('aria-selected', 'false');
    expect(
      screen.getByText('The open run is not in the current results'),
    ).toBeInTheDocument();
  });

  it('switches to By Host grouping, enters Compare mode, and supports batch selection', async () => {
    renderScreen(createWorkbenchStore({ screen: 'history' }));

    const list = await screen.findByRole('listbox', {
      name: 'Verification runs',
    });
    expect(within(list).getAllByRole('option')).toHaveLength(3);

    // Wait for the auto-selected run detail to finish loading so the detail
    // header actions are mounted before clicking its Compare button.
    await screen.findByText('Run parameters');

    // Switch to By Host grouping
    fireEvent.click(screen.getByRole('tab', { name: /By Host/ }));
    expect(within(list).getAllByRole('option')).toHaveLength(3);

    // Enter Compare mode from detail header (exclude row quick-compare buttons)
    const detailCompareButton = screen
      .getAllByRole('button', { name: /^Compare$/i })
      .find((btn) => !list.contains(btn));
    expect(detailCompareButton).toBeDefined();
    fireEvent.click(detailCompareButton!);
    expect(
      await screen.findByText(/Pick another run to compare/i),
    ).toBeInTheDocument();
    const options = within(list).getAllByRole('option');
    fireEvent.click(options[1]!);

    expect(await screen.findByText('Run Comparison')).toBeInTheDocument();

    // Exit compare and test batch multi-select mode
    fireEvent.click(screen.getByRole('button', { name: /Exit Compare/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Select$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^All$/i }));
    expect(screen.getByText('3 selected')).toBeInTheDocument();
  });

  it('switches across Split, Cards (with detail drawer), Table, and Stacked layouts and persists choice', async () => {
    renderScreen(createWorkbenchStore({ screen: 'history' }));
    await screen.findByText('Run parameters');

    // Collapse & expand sidebar in Split mode
    fireEvent.click(screen.getByRole('button', { name: /Collapse sidebar/i }));
    expect(
      screen.queryByRole('listbox', { name: 'Verification runs' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Expand sidebar/i }));
    expect(
      await screen.findByRole('listbox', { name: 'Verification runs' }),
    ).toBeInTheDocument();

    // Switch to Cards layout -> no card is highlighted while drawer is closed
    fireEvent.click(screen.getByRole('button', { name: /^Cards$/i }));
    expect(getUiPreferences().historyLayout).toBe('cards');
    const cardsList = await screen.findByRole('listbox', {
      name: 'Verification runs',
    });
    const cards = within(cardsList).getAllByRole('option');
    expect(cards).toHaveLength(3);
    expect(
      cards.every((c) => c.getAttribute('aria-selected') === 'false'),
    ).toBe(true);

    // Clicking a card opens the integrated slide-over detail drawer with prev/next stepping & close
    fireEvent.click(cards[0]!);
    const drawer = await screen.findByRole('dialog', {
      name: /Verification run detail drawer/i,
    });
    expect(within(drawer).getByText('1/3')).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: /Next run/i }));
    expect(await within(drawer).findByText('2/3')).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: /^Close$/i }));
    expect(
      screen.queryByRole('dialog', {
        name: /Verification run detail drawer/i,
      }),
    ).toBeNull();

    // Switch to Table layout -> pinned run floats first & full-row option is unselected until opened
    fireEvent.click(screen.getByRole('button', { name: /^Table$/i }));
    expect(getUiPreferences().historyLayout).toBe('table');
    expect(screen.getByText('Protocol / Profile')).toBeInTheDocument();
    const tableList = screen.getByRole('listbox', {
      name: 'Verification runs',
    });
    const tableRows = within(tableList).getAllByRole('option');
    expect(tableRows).toHaveLength(3);
    expect(
      tableRows.every((r) => r.getAttribute('aria-selected') === 'false'),
    ).toBe(true);

    // Switch to Stacked layout (table on top + detail below) + collapse/expand top table
    fireEvent.click(screen.getByRole('button', { name: /^Stacked$/i }));
    expect(getUiPreferences().historyLayout).toBe('stacked');
    expect(await screen.findByText('Run parameters')).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: /Collapse top table/i }),
    );
    expect(
      screen.queryByRole('listbox', { name: 'Verification runs' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Expand top table/i }));
    expect(
      await screen.findByRole('listbox', { name: 'Verification runs' }),
    ).toBeInTheDocument();
  });

  it('copies the full stored API key directly from the inline Copy Key button on the summary card', async () => {
    const copyReportSpy = vi.spyOn(ipc, 'testerCopyReport');
    renderScreen(createWorkbenchStore({ screen: 'history' }));

    const copyKeyBtn = await screen.findByRole('button', {
      name: /Copy Full Key/i,
    });
    fireEvent.click(copyKeyBtn);

    await waitFor(() => expect(copyReportSpy).toHaveBeenCalledTimes(1));
    expect(copyReportSpy.mock.calls[0]![0]).toMatchObject({
      includeFullKey: true,
      reportTemplateWithKeyPlaceholder: '{{API_KEY}}',
      auth: { kind: 'historyRun', runId: 'run-seed-2' },
    });
  });

  it('filters history runs by tested model and shows per-model results card on channel hover', async () => {
    renderScreen(createWorkbenchStore({ screen: 'history' }));

    const list = await screen.findByRole('listbox', {
      name: 'Verification runs',
    });
    const initialOptions = within(list).getAllByRole('option');
    expect(initialOptions).toHaveLength(3);

    // 1) Hover over a channel run item -> opens tested models & outcomes preview card
    fireEvent.pointerEnter(initialOptions[0]!);
    const previewCard = await screen.findByTestId(
      'history-channel-models-preview',
    );
    expect(previewCard).toHaveTextContent('jojocode.com');
    expect(previewCard).toHaveTextContent('2/3 passed');
    expect(previewCard).toHaveTextContent('gpt-6-astra');
    expect(previewCard).toHaveTextContent('Returned: gpt-6-astra-mini');
    expect(previewCard).toHaveTextContent('codex-auto-review');
    expect(previewCard).toHaveTextContent('403 · Quota exhausted or forbidden');
    fireEvent.pointerLeave(initialOptions[0]!);

    // 2) Filter runs by tested model via searchable Model Filter Picker
    const modelFilterBtn = screen.getByRole('button', {
      name: 'Filter by model',
    });
    fireEvent.click(modelFilterBtn);
    const modelListbox = await screen.findByRole('listbox', {
      name: 'Filter by model',
    });
    fireEvent.click(
      within(modelListbox).getByRole('option', { name: /claude-sonnet-4-5/i }),
    );

    await waitFor(() =>
      expect(within(list).getAllByRole('option')).toHaveLength(1),
    );
    expect(within(list).getByText('api.anthropic.com')).toBeInTheDocument();

    // Clear the model filter via inline clear button -> restores all 3 runs
    fireEvent.click(screen.getByRole('button', { name: /^Clear$/i }));
    await waitFor(() =>
      expect(within(list).getAllByRole('option')).toHaveLength(3),
    );
  });
});

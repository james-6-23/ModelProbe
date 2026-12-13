import type React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';
import {
  __setIpcForTests,
  type DetectedEndpoint,
  type IpcApi,
  type ProbeModelResult,
  type TesterDetectEndpointArgs,
  type TesterProbeModelsArgs,
  type TesterProbeModelsResult,
  type TesterProbeProgress,
} from '@/lib/ipc';
import { createMockIpc } from '@/lib/ipc/mock';
import { setLanguage } from '@/lib/i18n';
import { resetUiPreferences } from '@/lib/preferences';
import { EndpointLabScreen } from '@/screens/EndpointLabScreen';
import { WorkbenchProvider, useWorkbench } from '@/stores/workbenchStore';

function renderLab(options?: {
  openHistoryOnMount?: boolean;
  extra?: React.ReactNode;
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  function HistoryOpener() {
    const wb = useWorkbench();
    return (
      <button
        type="button"
        onClick={() => wb.setLabHistoryOpen(true)}
        data-testid="open-history-rail"
      >
        Open History
      </button>
    );
  }
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WorkbenchProvider>
          {options?.openHistoryOnMount && <HistoryOpener />}
          {options?.extra}
          <EndpointLabScreen />
        </WorkbenchProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('EndpointLabScreen', () => {
  let ipc: IpcApi;

  beforeEach(async () => {
    resetUiPreferences();
    setLanguage('en');
    ipc = createMockIpc({
      latency: 0,
      liveEvents: false,
      mockClipboardText:
        '供应商: New API\nAPI: https://jojocode.com/v1\nkey: sk-z8kGcmFwTESTmockKEY0000000000000000000000hmlc',
    });
    await ipc.settingsUpdate({ language: 'en' });
    __setIpcForTests(ipc);
  });

  afterEach(() => {
    __setIpcForTests(null);
    vi.restoreAllMocks();
  });

  it('shows smart clipboard banner and runs zero-cost detect on click', async () => {
    const user = userEvent.setup();
    const detectSpy = vi.spyOn(ipc, 'testerDetectEndpoint');
    const probeSpy = vi.spyOn(ipc, 'testerProbeModels');

    renderLab();

    const bannerBtn = await screen.findByRole('button', {
      name: /Clipboard endpoint detected · jojocode\.com/i,
    });
    await user.click(bannerBtn);

    await waitFor(() => expect(detectSpy).toHaveBeenCalledTimes(1));
    // Default zero token spend: auto-test top 3 is OFF
    expect(probeSpy).not.toHaveBeenCalled();

    // Singleton sub-prefixes unwrap automatically into direct model rows (no pointless `(1)` folders)
    expect(await screen.findByText('gpt-6-astra')).toBeInTheDocument();
    expect(screen.getByText('gpt-5.6-sol')).toBeInTheDocument();
    expect(screen.queryByText('gpt-6-*')).not.toBeInTheDocument();
    expect(screen.getByText('$42.80 / $50.00')).toBeInTheDocument();
  });

  it('parses pasted text, probes models, surfaces model mismatch, and copies report via IPC', async () => {
    const user = userEvent.setup();
    const copyReportSpy = vi.spyOn(ipc, 'testerCopyReport');

    renderLab();

    const textarea = await screen.findByPlaceholderText(
      /Paste chat snippet, URL \+ Key/i,
    );
    await user.type(
      textarea,
      'https://jojocode.com/v1\nsk-z8kGcmFwTESTmockKEY0000000000000000000000hmlc',
    );
    await user.click(screen.getByRole('button', { name: /Parse & Detect/i }));

    expect(await screen.findByText('gpt-6-astra')).toBeInTheDocument();

    // No models are pre-selected initially after detection
    expect(
      screen.getByRole('button', { name: /Test Selected \(0\)/i }),
    ).toBeDisabled();

    // Select gpt-6-astra and gpt-5.6-sol directly and run Test Selected
    await user.click(
      screen.getByRole('checkbox', { name: /Select model gpt-6-astra/i }),
    );
    await user.click(
      screen.getByRole('checkbox', { name: /Select model gpt-5\.6-sol/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Test Selected \(2\)/i }),
    );

    // Verify spoofed model mismatch badge appears for gpt-6-astra -> codex-gpt-5
    expect(
      await screen.findByText(/Returned: codex-gpt-5/i),
    ).toBeInTheDocument();

    // Copy report calls testerCopyReport with masked key by default
    await user.click(screen.getByRole('button', { name: /Copy Report/i }));
    await waitFor(() => expect(copyReportSpy).toHaveBeenCalledTimes(1));
    const callArg = copyReportSpy.mock.calls[0]![0];
    expect(callArg.includeFullKey).toBe(false);
    expect(callArg.reportMasked).toContain('gpt-6-astra');
    expect(callArg.reportMasked).not.toContain(
      'sk-z8kGcmFwTESTmockKEY0000000000000000000000hmlc',
    );
    expect(callArg.reportTemplateWithKeyPlaceholder).toContain('{{API_KEY}}');
  });

  it('re-opens a history run with its preset, protocol, profile and models, and records the next run in full', async () => {
    const user = userEvent.setup();
    const detectSpy = vi.spyOn(ipc, 'testerDetectEndpoint');
    const probeSpy = vi.spyOn(ipc, 'testerProbeModels');
    const page = await ipc.testerHistoryQuery({});
    const run = page.items.find((r) => r.id === 'run-seed-2')!;

    function LoadRun() {
      const wb = useWorkbench();
      return (
        <button
          type="button"
          onClick={() =>
            wb.setPendingLabAction({
              kind: 'loadHistoryRun',
              run,
              models: ['gpt-6-astra', 'gpt-5.6-sol'],
            })
          }
        >
          Load run
        </button>
      );
    }
    renderLab({ extra: <LoadRun /> });

    await user.click(screen.getByRole('button', { name: 'Load run' }));
    await waitFor(() => expect(detectSpy).toHaveBeenCalledTimes(1));
    expect(detectSpy.mock.calls[0]![0]).toMatchObject({
      baseUrl: 'https://jojocode.com/v1',
      auth: { kind: 'preset', presetId: 'preset-newapi-demo' },
      protocolHint: 'openaiChat',
    });

    await user.click(
      await screen.findByRole('button', { name: /Test Selected \(2\)/i }),
    );
    await waitFor(() => expect(probeSpy).toHaveBeenCalledTimes(1));
    const args = probeSpy.mock.calls[0]![0];
    expect(args.models).toEqual(['gpt-6-astra', 'gpt-5.6-sol']);
    expect(args.profile).toBe('deep');
    expect(args.activeCapabilities).toEqual(['vision', 'tools']);
    expect(args.saveHistory).toBe(true);

    const out = await probeSpy.mock.results[0]!.value;
    const detail = await ipc.testerHistoryGet({ id: out.historyId! });
    expect(detail!.run.hasDetails).toBe(true);
    expect(detail!.run.profile).toBe('deep');
    expect(detail!.results.map((r) => r.modelId)).toEqual([
      'gpt-6-astra',
      'gpt-5.6-sol',
    ]);
  });

  it('routes a mixed selection in one automatic batch and reports each actual protocol', async () => {
    const user = userEvent.setup();
    const probe = vi.spyOn(ipc, 'testerProbeModels');
    const report = vi.spyOn(ipc, 'testerCopyReport');
    renderLab();
    await user.click(
      await screen.findByRole('button', {
        name: /Clipboard endpoint detected/i,
      }),
    );
    await user.click(
      await screen.findByRole('checkbox', {
        name: /Select model gpt-6-astra/i,
      }),
    );
    await user.click(
      screen.getByRole('checkbox', { name: /Select model codex-auto-review/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Test Selected \(2\)/i }),
    );
    await screen.findByText(/responding normally over openaiResponses/i);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe.mock.calls[0]![0]).toMatchObject({
      protocol: 'openaiChat',
      modelProtocols: { 'codex-auto-review': 'openaiResponses' },
      models: ['gpt-6-astra', 'codex-auto-review'],
    });
    const { historyId } = await probe.mock.results[0]!.value;
    const detail = await ipc.testerHistoryGet({ id: historyId! });
    expect(detail?.results.map((r) => r.protocol)).toEqual([
      'openaiChat',
      'openaiResponses',
    ]);
    await user.click(screen.getByRole('button', { name: /Copy Report/i }));
    expect(report.mock.calls[0]![0].reportMasked).toContain(
      'OpenAI Chat / OpenAI Responses',
    );
  });

  it('shows protocol recovery button on Responses-only model and retries with Responses', async () => {
    const user = userEvent.setup();
    const probeSpy = vi.spyOn(ipc, 'testerProbeModels');

    renderLab();

    await user.click(
      await screen.findByRole('button', {
        name: /Clipboard endpoint detected · jojocode\.com/i,
      }),
    );

    expect(await screen.findByText('codex-auto-review')).toBeInTheDocument();

    // Filter to codex-auto-review (auto-expands matching prefix group) and test it under OpenAI Chat
    await user.click(screen.getByRole('tab', { name: /OpenAI Chat/i }));
    const searchInput = screen.getByPlaceholderText(/Filter models/i);
    await user.type(searchInput, 'codex-auto-review');
    expect(await screen.findByText('codex-auto-review')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Test$/i }));

    // Expect failure diagnosis + 1-click "Retry with Responses" button
    expect(probeSpy.mock.calls[0]![0].modelProtocols).toBeUndefined();
    const retryBtn = await screen.findByRole('button', {
      name: /Retry with Responses/i,
    });
    await user.click(retryBtn);

    await waitFor(() =>
      expect(probeSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          protocol: 'openaiResponses',
          models: ['codex-auto-review'],
        }),
      ),
    );
    expect(
      await screen.findByText(/responding normally over openaiResponses/i),
    ).toBeInTheDocument();
  });

  it('opens streaming Playground drawer and receives incremental chat response', async () => {
    const user = userEvent.setup();

    renderLab();

    await user.click(
      await screen.findByRole('button', {
        name: /Clipboard endpoint detected · jojocode\.com/i,
      }),
    );

    expect(await screen.findByText('gpt-6-astra')).toBeInTheDocument();

    const chatButtons = screen.getAllByRole('button', {
      name: /Chat \/ Inspect/i,
    });
    await user.click(chatButtons[0]!);

    const chatInput =
      await screen.findByPlaceholderText(/Send a test message/i);
    await user.type(chatInput, 'hello lab{Enter}');

    expect(
      await screen.findByText(/Echoing prompt: "hello lab"/i),
    ).toBeInTheDocument();
  });

  it('forwards selected reasoning effort level in Playground chat stream', async () => {
    const user = userEvent.setup();
    const streamSpy = vi.spyOn(ipc, 'testerChatStream');

    renderLab();

    await user.click(
      await screen.findByRole('button', {
        name: /Clipboard endpoint detected · jojocode\.com/i,
      }),
    );
    expect(await screen.findByText('gpt-6-astra')).toBeInTheDocument();

    const chatButtons = screen.getAllByRole('button', {
      name: /Chat \/ Inspect/i,
    });
    await user.click(chatButtons[0]!);

    const effortTrigger = await screen.findByRole('combobox', {
      name: /Reasoning effort/i,
    });
    await user.click(effortTrigger);
    await user.click(
      await screen.findByRole('option', { name: /Extra High \(xhigh\)/i }),
    );

    const chatInput =
      await screen.findByPlaceholderText(/Send a test message/i);
    await user.type(chatInput, 'solve this{Enter}');

    await waitFor(() =>
      expect(streamSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          enableReasoning: true,
          reasoningEffort: 'xhigh',
        }),
        expect.any(Function),
      ),
    );
    expect(await screen.findByText(/effort: xhigh/i)).toBeInTheDocument();
  });

  it('sends auth kind=none after clearing a loaded preset key on Detect and Save Preset', async () => {
    const user = userEvent.setup();
    const detectSpy = vi.spyOn(ipc, 'testerDetectEndpoint');
    const saveSpy = vi.spyOn(ipc, 'testerPresetsSave');

    renderLab({ openHistoryOnMount: true });

    await user.click(screen.getByTestId('open-history-rail'));
    const loadPresetBtn = await screen.findByRole('button', {
      name: /Load preset/i,
    });
    await user.click(loadPresetBtn);

    await waitFor(() =>
      expect(detectSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          auth: { kind: 'preset', presetId: 'preset-newapi-demo' },
        }),
      ),
    );

    // Clear the stored preset key and leave key input blank
    const overrideBtn = await screen.findByRole('button', {
      name: /Override/i,
    });
    await user.click(overrideBtn);

    // Re-detect should now send auth: { kind: 'none' }
    await user.click(screen.getByRole('button', { name: /^Detect$/i }));
    await waitFor(() =>
      expect(detectSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          auth: { kind: 'none' },
        }),
      ),
    );

    // Saving the preset should also pass auth: { kind: 'none' } so Rust clears stored key
    await user.click(screen.getByRole('button', { name: /Save Preset/i }));
    await user.click(screen.getByRole('button', { name: /^Save$/i }));
    await waitFor(() =>
      expect(saveSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'preset-newapi-demo',
          auth: { kind: 'none' },
        }),
      ),
    );
  });

  it('shows actionable manual model entry when /models returns empty and lets user add & probe models', async () => {
    const user = userEvent.setup();
    vi.spyOn(ipc, 'testerDetectEndpoint').mockResolvedValueOnce({
      normalizedBaseUrl: 'https://agentrouter.org',
      rawUrlMode: false,
      vendorHint: null,
      preferredProtocol: 'anthropicMessages',
      protocols: [
        {
          protocol: 'openaiChat',
          status: 'partial',
          endpointUrl: 'https://agentrouter.org/v1/models',
          detail: 'HTTP 401 unauthorized',
        },
        {
          protocol: 'anthropicMessages',
          status: 'partial',
          endpointUrl: 'https://agentrouter.org/v1/messages',
          detail: 'HTTP 401 unauthorized',
        },
      ],
      models: [],
      balance: null,
      warnings: [
        'No models discovered from /models endpoint; you can enter model IDs manually.',
      ],
    });
    const probeSpy = vi.spyOn(ipc, 'testerProbeModels');

    renderLab();

    const textarea = await screen.findByPlaceholderText(
      /Paste chat snippet, URL \+ Key/i,
    );
    await user.type(textarea, 'https://agentrouter.org');
    await user.click(screen.getByRole('button', { name: /Parse & Detect/i }));

    // Actionable empty state appears; noisy model filter search bar is hidden; Copy Report disabled
    expect(
      await screen.findByText(/Endpoint reachable — API Key required/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByPlaceholderText(/Filter models/i),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copy Report/i })).toBeDisabled();

    // Quick-add a latest Claude model chip from models.dev -> appears in model list and enables Copy Report
    await user.click(
      await screen.findByRole('button', { name: /claude-sonnet-5-5/i }),
    );
    expect(await screen.findByText('claude-sonnet-5-5')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copy Report/i })).toBeEnabled();

    // Add another model via inline manual adder and probe immediately
    await user.click(screen.getByRole('button', { name: /Add Model/i }));
    const manualInput = screen.getByPlaceholderText(/Enter model IDs/i);
    await user.type(manualInput, 'claude-opus-5-5');
    await user.click(screen.getByRole('button', { name: /Add & Test/i }));

    await waitFor(() =>
      expect(probeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          protocol: 'anthropicMessages',
          models: ['claude-opus-5-5'],
        }),
      ),
    );
  });

  it('auto-matches exclusive key prefixes (Gemini/Claude) and opens 1-click picker for generic sk- keys', async () => {
    const user = userEvent.setup();
    const detectSpy = vi.spyOn(ipc, 'testerDetectEndpoint');

    renderLab();

    // 1) Bare generic sk- key should NOT trigger blind outbound detect; shows 1-click provider picker
    const textarea = await screen.findByPlaceholderText(
      /Paste chat snippet, URL \+ Key/i,
    );
    await user.type(textarea, 'sk-ambiguousGenericKeyTest1234567890');
    await user.click(screen.getByRole('button', { name: /Parse & Detect/i }));

    expect(detectSpy).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/Generic API Key detected — pick a provider/i),
    ).toBeInTheDocument();

    // Clicking DeepSeek in the 1-click picker immediately detects DeepSeek with that key
    const deepSeekButtons = screen.getAllByRole('button', {
      name: /DeepSeek/i,
    });
    await user.click(deepSeekButtons[0]!);
    await waitFor(() =>
      expect(detectSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          baseUrl: 'https://api.deepseek.com/v1',
          auth: {
            kind: 'ephemeral',
            apiKey: 'sk-ambiguousGenericKeyTest1234567890',
          },
        }),
      ),
    );

    // 2) Exclusive Gemini AIza key pasted into Paste New auto-routes directly to Gemini
    await user.click(screen.getByRole('button', { name: /Paste new/i }));
    const nextTextarea = await screen.findByPlaceholderText(
      /Paste chat snippet, URL \+ Key/i,
    );
    await user.type(nextTextarea, 'AIzaSyExclusiveKeyOnlyTest1234567890ab');
    await user.click(screen.getByRole('button', { name: /Parse & Detect/i }));

    await waitFor(() =>
      expect(detectSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          baseUrl: 'https://generativelanguage.googleapis.com',
          protocolHint: 'geminiNative',
          auth: {
            kind: 'ephemeral',
            apiKey: 'AIzaSyExclusiveKeyOnlyTest1234567890ab',
          },
        }),
      ),
    );
  });

  it('expands all 15 built-in official providers and fills URL when clicked', async () => {
    const user = userEvent.setup();
    renderLab();

    // Featured providers shown initially
    expect(
      await screen.findByRole('button', { name: /Claude \(Anthropic\)/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /^Groq$/i }),
    ).not.toBeInTheDocument();

    // Expand all 15 providers
    await user.click(screen.getByRole('button', { name: /All \(15\)/i }));
    expect(screen.getByRole('button', { name: /Groq/i })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /NVIDIA NIM/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /SiliconFlow/i }),
    ).toBeInTheDocument();

    // Clicking Claude fills Anthropic base URL and focuses API key input
    await user.click(
      screen.getByRole('button', { name: /Claude \(Anthropic\)/i }),
    );
    expect(screen.getByLabelText(/Endpoint Base URL/i)).toHaveValue(
      'https://api.anthropic.com',
    );
  });

  describe('probe-run and detect races', () => {
    type ProgressHandler = (p: TesterProbeProgress) => void;

    function controllable(base: IpcApi) {
      const progressHandlers = new Set<ProgressHandler>();
      const probeCalls: Array<{
        input: TesterProbeModelsArgs;
        resolve: (r: TesterProbeModelsResult) => void;
      }> = [];
      const detectCalls: Array<{
        input: TesterDetectEndpointArgs;
        resolve: (r: DetectedEndpoint) => void;
        reject: (e: Error) => void;
      }> = [];
      let holdDetect = false;
      const wrapped: IpcApi = {
        ...base,
        listen: (async (event: string, handler: unknown) => {
          if (event === 'tester:probe-progress') {
            progressHandlers.add(handler as ProgressHandler);
            return () => progressHandlers.delete(handler as ProgressHandler);
          }
          return base.listen(event as never, handler as never);
        }) as IpcApi['listen'],
        testerProbeModels: (input) =>
          new Promise((resolve) => probeCalls.push({ input, resolve })),
        testerDetectEndpoint: (input) =>
          holdDetect
            ? new Promise((resolve, reject) =>
                detectCalls.push({ input, resolve, reject }),
              )
            : base.testerDetectEndpoint(input),
      };
      const emitProgress = (p: TesterProbeProgress) => {
        for (const h of progressHandlers) h(p);
      };
      return {
        wrapped,
        probeCalls,
        detectCalls,
        emitProgress,
        setHoldDetect: (v: boolean) => {
          holdDetect = v;
        },
      };
    }

    function passedResult(
      modelId: string,
      replyPreview: string,
    ): ProbeModelResult {
      return {
        modelId,
        protocol: 'openaiChat',
        status: 'passed',
        ttftMs: 100,
        totalMs: 200,
        outputTokens: 5,
        inputTokens: 5,
        tokensPerSec: 25,
        replyPreview,
        fullReply: replyPreview,
        returnedModel: modelId,
        modelMismatch: false,
        repetitionWarning: false,
        httpStatus: 200,
        errorCategory: null,
        errorDetail: null,
        suggestedProtocol: null,
        activeProbes: [],
        responseHeaders: {},
      };
    }

    async function detectFromClipboard(
      user: ReturnType<typeof userEvent.setup>,
    ) {
      await user.click(
        await screen.findByRole('button', {
          name: /Clipboard endpoint detected · jojocode\.com/i,
        }),
      );
      expect(await screen.findByText('gpt-6-astra')).toBeInTheDocument();
    }

    it('discards late billing replies after switching discoveries', async () => {
      const user = userEvent.setup();
      const original = ipc.testerDetectEndpoint.bind(ipc);
      const detect = vi
        .spyOn(ipc, 'testerDetectEndpoint')
        .mockImplementation(async (input) => ({
          ...(await original(input)),
          balance: null,
        }));
      renderLab();
      await detectFromClipboard(user);
      await user.click(screen.getByRole('button', { name: /^Detect$/i }));
      await waitFor(() => expect(detect).toHaveBeenCalledTimes(2));
      const balance = {
        source: 'fixture',
        currency: 'USD',
        totalUsd: 42,
        usedUsd: 0,
        remainingUsd: 42,
        rawText: '$42.00',
      };
      const old = await detect.mock.results[0]!.value;
      const current = await detect.mock.results[1]!.value;
      act(() => detect.mock.calls[0]![0].onBalance!(old, balance));
      expect(screen.queryByText('$42.00 / $42.00')).toBeNull();
      act(() => detect.mock.calls[1]![0].onBalance!(current, balance));
      expect(await screen.findByText('$42.00 / $42.00')).toBeInTheDocument();
    });

    it('stops pool discovery before ping and cancels only the replacement batch already in flight', async () => {
      const user = userEvent.setup();
      const ctl = controllable(ipc);
      const cancel = vi.spyOn(ctl.wrapped, 'testerCancelProbe');
      __setIpcForTests(ctl.wrapped);
      renderLab();
      const input = await screen.findByPlaceholderText(
        /Paste chat snippet, URL \+ Key/i,
      );
      await user.type(
        input,
        'https://example.test/v1\nsk-testFixtureA00000000000000000001111\nsk-testFixtureB00000000000000000002222',
      );
      await user.click(screen.getByRole('button', { name: /Parse & Detect/i }));
      await screen.findByRole('button', { name: 'gpt-6-astra' });
      ctl.setHoldDetect(true);
      const start = () =>
        user.click(
          screen.getByRole('button', { name: /Test All Keys \(2\)/i }),
        );
      const stop = () =>
        user.click(screen.getByRole('button', { name: /Stop \(0\/2\)/i }));
      await start();
      expect(ctl.detectCalls).toHaveLength(2);
      await stop();
      await start();
      expect(ctl.detectCalls).toHaveLength(4);
      const det = await ipc.testerDetectEndpoint(ctl.detectCalls[0]!.input);
      await act(async () => {
        for (const call of ctl.detectCalls.slice(0, 2)) call.resolve(det);
      });
      expect(ctl.probeCalls).toHaveLength(0);
      await act(async () => {
        for (const call of ctl.detectCalls.slice(2)) call.resolve(det);
      });
      expect(ctl.probeCalls).toHaveLength(2);
      await stop();
      expect(cancel).toHaveBeenCalledTimes(2);
      await act(async () => {
        for (const call of ctl.probeCalls) {
          expect(cancel).toHaveBeenCalledWith({ runId: call.input.runId });
          call.resolve({
            runId: call.input.runId!,
            results: [],
            historyId: null,
          });
        }
      });
      expect(
        screen.getByRole('button', { name: /Test All Keys \(2\)/i }),
      ).toBeEnabled();
    });

    it('generates a runId up front and ignores progress events from any other run', async () => {
      const user = userEvent.setup();
      const ctl = controllable(ipc);
      __setIpcForTests(ctl.wrapped);
      renderLab();
      await detectFromClipboard(user);

      await user.click(screen.getByRole('button', { name: /^Top 5$/i }));
      await user.click(
        screen.getByRole('button', { name: /Test Selected \(5\)/i }),
      );
      await waitFor(() => expect(ctl.probeCalls).toHaveLength(1));
      const runId = ctl.probeCalls[0]!.input.runId;
      expect(runId).toMatch(/^[A-Za-z0-9-]{1,64}$/);

      // A stray event from another run (e.g. a cancelled earlier one).
      act(() =>
        ctl.emitProgress({
          runId: 'some-other-run',
          modelId: 'gpt-6-astra',
          phase: 'done',
          completed: 1,
          total: 3,
          result: passedResult('gpt-6-astra', 'FOREIGN-REPLY'),
        }),
      );
      expect(screen.queryByText('FOREIGN-REPLY')).not.toBeInTheDocument();

      // The very first event of OUR run is accepted.
      act(() =>
        ctl.emitProgress({
          runId: runId!,
          modelId: 'gpt-6-astra',
          phase: 'done',
          completed: 1,
          total: 3,
          result: passedResult('gpt-6-astra', 'OUR-REPLY'),
        }),
      );
      expect(await screen.findByText('OUR-REPLY')).toBeInTheDocument();

      // While probing, single-model test buttons are disabled.
      const testOneButtons = screen.getAllByRole('button', { name: /^Test$/i });
      expect(testOneButtons.length).toBeGreaterThan(0);
      for (const b of testOneButtons) expect(b).toBeDisabled();

      await act(async () => {
        ctl.probeCalls[0]!.resolve({
          runId: runId!,
          results: [],
          historyId: null,
        });
      });
    });

    it('cancels the active run when a new endpoint is detected and drops its late results', async () => {
      const user = userEvent.setup();
      const ctl = controllable(ipc);
      const cancelSpy = vi.spyOn(ctl.wrapped, 'testerCancelProbe');
      __setIpcForTests(ctl.wrapped);
      renderLab();
      await detectFromClipboard(user);

      await user.click(screen.getByRole('button', { name: /^Top 5$/i }));
      await user.click(
        screen.getByRole('button', { name: /Test Selected \(5\)/i }),
      );
      await waitFor(() => expect(ctl.probeCalls).toHaveLength(1));
      const runId = ctl.probeCalls[0]!.input.runId!;

      // Re-detect (new endpoint) while the probe is still running.
      await user.click(screen.getByRole('button', { name: /^Detect$/i }));
      await waitFor(() => expect(cancelSpy).toHaveBeenCalledWith({ runId }));

      // Late progress + final results of the abandoned run are ignored.
      act(() =>
        ctl.emitProgress({
          runId,
          modelId: 'gpt-6-astra',
          phase: 'done',
          completed: 1,
          total: 3,
          result: passedResult('gpt-6-astra', 'STALE-PROGRESS'),
        }),
      );
      await act(async () => {
        ctl.probeCalls[0]!.resolve({
          runId,
          results: [passedResult('gpt-5.6-sol', 'STALE-FINAL')],
          historyId: null,
        });
      });
      expect(screen.queryByText('STALE-PROGRESS')).not.toBeInTheDocument();
      expect(screen.queryByText('STALE-FINAL')).not.toBeInTheDocument();
    });

    it('ignores a stale detect response and keeps detecting until the latest one settles', async () => {
      const user = userEvent.setup();
      const ctl = controllable(ipc);
      __setIpcForTests(ctl.wrapped);
      function PasteTrigger() {
        const wb = useWorkbench();
        return (
          <button
            type="button"
            data-testid="paste-trigger"
            onClick={() =>
              wb.openLabWithAction({
                kind: 'pasteText',
                text: 'https://jojocode.com/v1\nsk-z8kGcmFwTESTmockKEY0000000000000000000000hmlc',
              })
            }
          >
            paste
          </button>
        );
      }
      renderLab({ extra: <PasteTrigger /> });
      await detectFromClipboard(user);
      const real = await ipc.testerDetectEndpoint({
        baseUrl: 'https://jojocode.com/v1',
        rawUrlMode: false,
        auth: { kind: 'none' },
        protocolHint: null,
        vendorHint: null,
        candidateModels: [],
        clientIdentity: null,
      });

      ctl.setHoldDetect(true);
      const detectBtn = screen.getByRole('button', { name: /^Detect$/i });
      await user.click(detectBtn);
      await waitFor(() => expect(ctl.detectCalls).toHaveLength(1));
      // A second detect (pasted endpoint) overtakes the first.
      await user.click(screen.getByTestId('paste-trigger'));
      await waitFor(() => expect(ctl.detectCalls).toHaveLength(2));

      // The OLDER request settles last-but-first: it must neither apply its
      // models nor clear the in-flight `detecting` state.
      await act(async () => {
        ctl.detectCalls[0]!.resolve({
          ...real,
          models: [
            {
              id: 'stale-model-from-old-detect',
              ownedBy: null,
              supportedProtocols: ['openaiChat'],
              capabilities: [],
              skipBatchByDefault: false,
            },
          ],
        });
      });
      expect(
        screen.queryByText('stale-model-from-old-detect'),
      ).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^Detect$/i })).toBeDisabled();

      await act(async () => {
        ctl.detectCalls[1]!.resolve(real);
      });
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: /^Detect$/i }),
        ).not.toBeDisabled(),
      );
      expect(screen.getByText('gpt-6-astra')).toBeInTheDocument();
    });
  });

  it('supports models.dev autocomplete, catalog refresh, and inspector reference specs', async () => {
    const user = userEvent.setup();
    vi.spyOn(ipc, 'testerDetectEndpoint').mockResolvedValueOnce({
      normalizedBaseUrl: 'https://api.deepseek.com/v1',
      rawUrlMode: false,
      vendorHint: 'DeepSeek',
      preferredProtocol: 'openaiChat',
      protocols: [
        {
          protocol: 'openaiChat',
          status: 'partial',
          endpointUrl: 'https://api.deepseek.com/v1/models',
          detail: 'HTTP 401 unauthorized',
        },
      ],
      models: [],
      balance: null,
      warnings: [],
    });
    const refreshSpy = vi.spyOn(ipc, 'testerModelsCatalogRefresh');

    renderLab();

    const textarea = await screen.findByPlaceholderText(
      /Paste chat snippet, URL \+ Key/i,
    );
    await user.type(textarea, 'https://api.deepseek.com/v1');
    await user.click(screen.getByRole('button', { name: /Parse & Detect/i }));

    // Provider-aware DeepSeek latest recommendation appears
    expect(
      await screen.findByText(/Latest DeepSeek models:/i),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: /deepseek-flash/i }),
    ).toBeInTheDocument();

    // Refresh button triggers live models.dev sync
    await user.click(
      screen.getByRole('button', {
        name: /Sync latest catalog from models\.dev/i,
      }),
    );
    await waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(1));

    // Typing into manual input surfaces models.dev autocomplete listbox
    const manualInput = screen.getByPlaceholderText(/Enter model IDs/i);
    await user.type(manualInput, 'gpt-6.2-a');
    const option = await screen.findByRole('option', {
      name: /gpt-6\.2-astra/i,
    });
    await user.click(option);
    expect(manualInput).toHaveValue('gpt-6.2-astra');

    // Submit and open inspector drawer -> shows models.dev Reference Specs card
    await user.click(screen.getByRole('button', { name: /^Add$/i }));
    expect(await screen.findByText('gpt-6.2-astra')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Chat \/ Inspect/i }));
    await user.click(screen.getByRole('tab', { name: /Inspect/i }));

    expect(
      await screen.findByText(/Reference Specs \(models\.dev\)/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/GPT-6\.2 Astra/i)).toBeInTheDocument();
  });

  it('selecting a built-in provider (Google Gemini) goes directly to API key entry instead of paste box', async () => {
    const user = userEvent.setup();
    const detectSpy = vi.spyOn(ipc, 'testerDetectEndpoint');

    renderLab();

    // Click the built-in Google Gemini quick-launch chip on the landing screen
    await user.click(
      await screen.findByRole('button', { name: /Google Gemini/i }),
    );

    // Must NOT keep the multi-line paste textarea open
    expect(
      screen.queryByPlaceholderText(/Paste chat snippet, URL \+ Key/i),
    ).not.toBeInTheDocument();

    // Must show the direct Google Gemini API Key entry prompt & input
    expect(
      await screen.findByText(
        /Google Gemini selected — enter API Key to detect/i,
      ),
    ).toBeInTheDocument();

    const keyInput = screen.getByPlaceholderText(
      /Paste or enter your Google Gemini API Key/i,
    );
    await user.type(keyInput, 'AIzaSyTestGeminiKey1234567890{Enter}');

    await waitFor(() =>
      expect(detectSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          baseUrl: 'https://generativelanguage.googleapis.com',
          protocolHint: 'geminiNative',
          auth: { kind: 'ephemeral', apiKey: 'AIzaSyTestGeminiKey1234567890' },
        }),
      ),
    );
  });

  it('re-opens a non-preset history run with its stored key via historyRun auth without asking to re-paste', async () => {
    const user = userEvent.setup();
    const detectSpy = vi.spyOn(ipc, 'testerDetectEndpoint');
    const probeSpy = vi.spyOn(ipc, 'testerProbeModels');
    const page = await ipc.testerHistoryQuery({});
    const run = page.items.find((r) => r.id === 'run-seed-3')!;
    expect(run.presetId).toBeNull();
    expect(run.hasKey).toBe(true);

    function LoadHistoryWithKey() {
      const wb = useWorkbench();
      return (
        <button
          type="button"
          onClick={() =>
            wb.setPendingLabAction({
              kind: 'loadHistoryRun',
              run,
              models: ['claude-sonnet-4-5'],
            })
          }
        >
          Load non-preset run
        </button>
      );
    }
    renderLab({ extra: <LoadHistoryWithKey /> });

    await user.click(
      screen.getByRole('button', { name: 'Load non-preset run' }),
    );
    await waitFor(() => expect(detectSpy).toHaveBeenCalledTimes(1));
    expect(detectSpy.mock.calls[0]![0]).toMatchObject({
      baseUrl: 'https://api.anthropic.com',
      auth: { kind: 'historyRun', runId: 'run-seed-3' },
      protocolHint: 'anthropicMessages',
    });

    // Shows the locked masked key badge + Override button (plaintext stays in Rust)
    expect(await screen.findByText('sk-ant-…9012')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /^Override$/i }),
    ).toBeInTheDocument();

    // Probing passes historyRun auth and records a new run that also retains the key
    await user.click(
      await screen.findByRole('button', { name: /Test Selected \(1\)/i }),
    );
    await waitFor(() => expect(probeSpy).toHaveBeenCalledTimes(1));
    expect(probeSpy.mock.calls[0]![0]).toMatchObject({
      auth: { kind: 'historyRun', runId: 'run-seed-3' },
      models: ['claude-sonnet-4-5'],
    });
    const out = await probeSpy.mock.results[0]!.value;
    const detail = await ipc.testerHistoryGet({ id: out.historyId! });
    expect(detail!.run.hasKey).toBe(true);
  });

  it('falls back to keyless detect when re-opening a legacy history run without a saved key', async () => {
    const user = userEvent.setup();
    const detectSpy = vi.spyOn(ipc, 'testerDetectEndpoint');
    const page = await ipc.testerHistoryQuery({});
    const seed = page.items.find((r) => r.id === 'run-seed-3')!;
    const legacyRun = {
      ...seed,
      id: 'run-legacy-no-key',
      host: 'legacy-tunnel.trycloudflare.com',
      baseUrl: 'https://legacy-tunnel.trycloudflare.com/v1',
      keyMasked: 'sk-f009...b6bb',
      hasKey: false,
    };

    function LoadLegacyRun() {
      const wb = useWorkbench();
      return (
        <button
          type="button"
          onClick={() =>
            wb.setPendingLabAction({
              kind: 'loadHistoryRun',
              run: legacyRun,
              models: ['qwen4-35b-a3b-uncensored'],
            })
          }
        >
          Load legacy run
        </button>
      );
    }
    renderLab({ extra: <LoadLegacyRun /> });

    await user.click(screen.getByRole('button', { name: 'Load legacy run' }));
    await waitFor(() => expect(detectSpy).toHaveBeenCalledTimes(1));
    expect(detectSpy.mock.calls[0]![0]).toMatchObject({
      baseUrl: 'https://legacy-tunnel.trycloudflare.com/v1',
      auth: { kind: 'none' },
    });
  });

  it('copies client config (Claude Code .env) and Copy Full Key with real unmasked key via testerCopyReport', async () => {
    const user = userEvent.setup();
    const copyReportSpy = vi.spyOn(ipc, 'testerCopyReport');

    renderLab({ openHistoryOnMount: true });
    await user.click(screen.getByTestId('open-history-rail'));

    // Load saved preset whose plaintext key lives in backend SQLite
    const loadPresetBtn = await screen.findByRole('button', {
      name: /Load preset/i,
    });
    await user.click(loadPresetBtn);
    expect(await screen.findByText('gpt-6-astra')).toBeInTheDocument();

    // 1) Open Copy Config menu -> click Claude Code (.env)
    await user.click(screen.getByRole('button', { name: /Copy Config/i }));
    await user.click(
      await screen.findByRole('menuitem', { name: /Claude Code \(\.env\)/i }),
    );

    await waitFor(() => expect(copyReportSpy).toHaveBeenCalledTimes(1));
    const snippetCall = copyReportSpy.mock.calls[0]![0];
    expect(snippetCall.includeFullKey).toBe(true);
    expect(snippetCall.auth).toEqual({
      kind: 'preset',
      presetId: 'preset-newapi-demo',
    });
    expect(snippetCall.reportTemplateWithKeyPlaceholder).toContain(
      'export ANTHROPIC_AUTH_TOKEN="{{API_KEY}}"',
    );

    // 2) Click inline Copy Full Key button inside the locked preset key field
    const copyFullKeyButtons = screen.getAllByRole('button', {
      name: /Copy Full Key/i,
    });
    await user.click(copyFullKeyButtons[0]!);
    await waitFor(() => expect(copyReportSpy).toHaveBeenCalledTimes(2));
    expect(copyReportSpy.mock.calls[1]![0]).toMatchObject({
      includeFullKey: true,
      reportTemplateWithKeyPlaceholder: '{{API_KEY}}',
      auth: { kind: 'preset', presetId: 'preset-newapi-demo' },
    });
  });

  it('warns immediately when pasting a masked / truncated API key snippet', async () => {
    const user = userEvent.setup();
    renderLab();

    const textarea = await screen.findByPlaceholderText(
      /Paste chat snippet, URL \+ Key/i,
    );
    await user.type(
      textarea,
      'export ANTHROPIC_BASE_URL="https://api.anthropic.com"\nexport ANTHROPIC_AUTH_TOKEN="sk-ant-api0…TwAA"\nexport ANTHROPIC_API_KEY=""',
    );
    await user.click(screen.getByRole('button', { name: /Parse & Detect/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      /Masked \/ truncated API key detected \(cannot authenticate\)/i,
    );
    expect(alert).toHaveTextContent('sk-ant-api0…TwAA');
  });

  it('auto-opens Batch Key Pool when pasting multiple keys and runs live concurrent key testing', async () => {
    const user = userEvent.setup();
    const keyGood = 'sk-batchGoodKey00000000000000000000001111';
    const keyBad = 'sk-batchDeadKey00000000000000000000002222';

    const baseDetect = ipc.testerDetectEndpoint.bind(ipc);
    vi.spyOn(ipc, 'testerDetectEndpoint').mockImplementation(async (args) => {
      if (args.auth.kind === 'ephemeral' && args.auth.apiKey === keyBad) {
        throw new Error('HTTP 401 unauthorized: invalid api key');
      }
      return baseDetect(args);
    });
    const probeSpy = vi.spyOn(ipc, 'testerProbeModels');
    const recordSpy = vi.spyOn(ipc, 'testerRecordProbeRun');

    renderLab();

    const textarea = await screen.findByPlaceholderText(
      /Paste chat snippet, URL \+ Key/i,
    );
    await user.type(textarea, `https://jojocode.com/v1\n${keyGood}\n${keyBad}`);
    await user.click(screen.getByRole('button', { name: /Parse & Detect/i }));

    // Batch Key Pool auto-opens with 2 keys
    expect(await screen.findByText(/Batch Key Pool/i)).toBeInTheDocument();
    const runAllBtn = await screen.findByRole('button', {
      name: /Test All Keys \(2\)/i,
    });
    await user.click(runAllBtn);

    // Good key receives 1-token live ping probe and persists history; bad key records its failure too
    await waitFor(() =>
      expect(probeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          auth: { kind: 'ephemeral', apiKey: keyGood },
          profile: 'ping',
          saveHistory: true,
        }),
      ),
    );
    await waitFor(() =>
      expect(recordSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          auth: { kind: 'ephemeral', apiKey: keyBad },
          results: [
            expect.objectContaining({
              status: 'failed',
              errorCategory: 'authInvalid',
            }),
          ],
        }),
      ),
    );
    expect(await screen.findByText(/Verified Live/i)).toBeInTheDocument();
    expect(await screen.findByText(/401 Invalid/i)).toBeInTheDocument();

    // Both keys appear in persisted probe history
    const historyAfter = await ipc.testerHistoryList({ limit: 20 });
    expect(historyAfter.some((r) => r.modelsPassed === 1)).toBe(true);
    expect(historyAfter.some((r) => r.modelsFailed === 1)).toBe(true);

    // Remove invalid keys prunes keyBad and keeps keyGood
    const pruneBtn = await screen.findByRole('button', {
      name: /Remove Invalid \(1\)/i,
    });
    await user.click(pruneBtn);
    await waitFor(() =>
      expect(screen.queryByText(/401 Invalid/i)).not.toBeInTheDocument(),
    );
  });

  it('persists probe history for Batch Key Pool in zero-cost mode', async () => {
    const user = userEvent.setup();
    const key1 = 'sk-zeroCostKey0000000000000000000000001111';
    const key2 = 'sk-zeroCostKey0000000000000000000000002222';
    const recordSpy = vi.spyOn(ipc, 'testerRecordProbeRun');

    renderLab();

    const textarea = await screen.findByPlaceholderText(
      /Paste chat snippet, URL \+ Key/i,
    );
    await user.type(textarea, `https://jojocode.com/v1\n${key1}\n${key2}`);
    await user.click(screen.getByRole('button', { name: /Parse & Detect/i }));

    expect(await screen.findByText(/Batch Key Pool/i)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /List & Balance Only/i }));
    await user.click(
      await screen.findByRole('button', { name: /Test All Keys \(2\)/i }),
    );

    await waitFor(() => expect(recordSpy).toHaveBeenCalledTimes(2));
    expect(recordSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: { kind: 'ephemeral', apiKey: key1 },
        results: [expect.objectContaining({ status: 'passed' })],
      }),
    );
    expect(recordSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: { kind: 'ephemeral', apiKey: key2 },
        results: [expect.objectContaining({ status: 'passed' })],
      }),
    );
  });

  it('allows selecting a custom probe profile (identity / deep / custom) in Batch Key Pool', async () => {
    const user = userEvent.setup();
    const key1 = 'sk-profileKey0000000000000000000000001111';
    const key2 = 'sk-profileKey0000000000000000000000002222';
    const probeSpy = vi.spyOn(ipc, 'testerProbeModels');

    renderLab();

    const textarea = await screen.findByPlaceholderText(
      /Paste chat snippet, URL \+ Key/i,
    );
    await user.type(textarea, `https://jojocode.com/v1\n${key1}\n${key2}`);
    await user.click(screen.getByRole('button', { name: /Parse & Detect/i }));

    expect(await screen.findByText(/Batch Key Pool/i)).toBeInTheDocument();

    const profileSelect = screen.getByLabelText(/Batch Test Mode/i);
    await user.selectOptions(profileSelect, 'deep');

    await user.click(
      await screen.findByRole('button', { name: /Test All Keys \(2\)/i }),
    );

    await waitFor(() =>
      expect(probeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          auth: { kind: 'ephemeral', apiKey: key1 },
          profile: 'deep',
          activeCapabilities: ['tools', 'reasoning', 'structuredOutput'],
          saveHistory: true,
        }),
      ),
    );
    await waitFor(() =>
      expect(probeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          auth: { kind: 'ephemeral', apiKey: key2 },
          profile: 'deep',
          activeCapabilities: ['tools', 'reasoning', 'structuredOutput'],
          saveHistory: true,
        }),
      ),
    );
  });

  it('unwraps singleton prefixes into flat rows, groups multi-model prefixes collapsed-by-default, and supports full Select All / Deselect All including skipped models', async () => {
    const user = userEvent.setup();
    renderLab();

    const bannerBtn = await screen.findByRole('button', {
      name: /Clipboard endpoint detected · jojocode\.com/i,
    });
    await user.click(bannerBtn);

    // In default subPrefix mode, all 6 mock models have unique sub-prefixes (size 1),
    // so they render directly as flat rows without pointless `(1)` folder headers.
    expect(await screen.findByText('gpt-6-astra')).toBeInTheDocument();
    expect(screen.getByText('gpt-5.6-sol')).toBeInTheDocument();
    expect(screen.getByText('claude-sonnet-4-5')).toBeInTheDocument();
    expect(screen.queryByText('gpt-6-*')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Expand All/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Test Selected \(0\)/i }),
    ).toBeDisabled();

    // "Select Chat" picks the 5 chat models (skipping gpt-image-1) -> master checkbox is indeterminate ("mixed")
    await user.click(screen.getByRole('button', { name: /^Select Chat$/i }));
    expect(
      screen.getByRole('button', { name: /Test Selected \(5\)/i }),
    ).toBeEnabled();
    const masterCheckbox = screen.getByRole('checkbox', {
      name: /^Select All$/i,
    });
    expect(masterCheckbox).toHaveAttribute('aria-checked', 'mixed');

    // Clicking "Select All" selects ALL 6 models (including skipped gpt-image-1) -> master checkbox is "true"
    await user.click(screen.getByRole('button', { name: /^Select All$/i }));
    expect(
      screen.getByRole('button', { name: /Test Selected \(6\)/i }),
    ).toBeEnabled();
    const checkedMaster = screen.getByRole('checkbox', {
      name: /^Deselect All$/i,
    });
    expect(checkedMaster).toHaveAttribute('aria-checked', 'true');

    // Clicking "Deselect All" clears all 6 models cleanly back to 0
    await user.click(screen.getByRole('button', { name: /^Deselect All$/i }));
    expect(
      screen.getByRole('button', { name: /Test Selected \(0\)/i }),
    ).toBeDisabled();

    // Switch to Family (gpt-*) grouping mode via the grouping dropdown:
    // - gpt-* has 3 models -> renders as a collapsed group header
    // - claude-sonnet-4-5 / gemini-2.5-pro / codex-auto-review each have 1 model -> stay unwrapped
    await user.selectOptions(
      screen.getByRole('combobox', { name: /model grouping mode/i }),
      'majorPrefix',
    );
    const gptGroupCheckbox = await screen.findByRole('checkbox', {
      name: /Select group gpt-\*/i,
    });
    expect(screen.queryByText('gpt-6-astra')).not.toBeInTheDocument();
    expect(screen.getByText('claude-sonnet-4-5')).toBeInTheDocument();
    expect(screen.queryByText('claude-*')).not.toBeInTheDocument();

    // Expand All reveals gpt-* child model rows; Collapse All hides them again
    await user.click(screen.getByRole('button', { name: /Expand All/i }));
    expect(await screen.findByText('gpt-6-astra')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Collapse All/i }));
    expect(screen.queryByText('gpt-6-astra')).not.toBeInTheDocument();

    // Progressive 3-step selection on mixed group (2 chat + 1 skipped)
    // 1st click -> 2 chat models (mixed)
    await user.click(gptGroupCheckbox);
    expect(gptGroupCheckbox).toHaveAttribute('aria-checked', 'mixed');
    expect(
      screen.getByRole('button', { name: /Test Selected \(2\)/i }),
    ).toBeEnabled();
    // 2nd click -> all 3 GPT models including gpt-image-1 (checked)
    await user.click(gptGroupCheckbox);
    expect(gptGroupCheckbox).toHaveAttribute('aria-checked', 'true');
    expect(
      screen.getByRole('button', { name: /Test Selected \(3\)/i }),
    ).toBeEnabled();
    // 3rd click -> deselects all 3 back to 0
    await user.click(gptGroupCheckbox);
    expect(gptGroupCheckbox).toHaveAttribute('aria-checked', 'false');
    expect(
      screen.getByRole('button', { name: /Test Selected \(0\)/i }),
    ).toBeDisabled();
  });

  it('nudges the protocol switch to the path a wire-client preset natively speaks', async () => {
    const user = userEvent.setup();
    renderLab();

    await user.click(
      await screen.findByRole('button', {
        name: /Clipboard endpoint detected · jojocode\.com/i,
      }),
    );
    await screen.findByText('gpt-6-astra');

    const identityPicker = screen.getByRole('combobox', {
      name: /Client identity/i,
    });

    // Codex CLI speaks the OpenAI Responses API…
    await user.click(identityPicker);
    await user.click(await screen.findByRole('option', { name: /Codex CLI/i }));
    expect(screen.getByRole('tab', { name: /Responses/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    // …and Claude Code the Anthropic Messages API.
    await user.click(identityPicker);
    await user.click(
      await screen.findByRole('option', { name: /Claude Code/i }),
    );
    expect(screen.getByRole('tab', { name: /Messages/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('infers and labels OpenAI Tier from response headers for sk-proj- keys via Check Tier and includes it in reports', async () => {
    const user = userEvent.setup();
    const probeSpy = vi.spyOn(ipc, 'testerProbeModels');
    const copyReportSpy = vi.spyOn(ipc, 'testerCopyReport');

    renderLab();

    const textarea = await screen.findByPlaceholderText(
      /Paste chat snippet, URL \+ Key/i,
    );
    await user.type(
      textarea,
      'sk-proj-fakeTESTkey0000000000000000000000000000000000000000',
    );
    await user.click(screen.getByRole('button', { name: /Parse & Detect/i }));

    expect(await screen.findByText('gpt-6-astra')).toBeInTheDocument();

    const checkTierBtn = await screen.findByRole('button', {
      name: /Check Tier/i,
    });
    await user.click(checkTierBtn);

    await waitFor(() =>
      expect(probeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          models: ['gpt-6-astra'],
          profile: 'ping',
          saveHistory: false,
        }),
      ),
    );

    const tierBadge = await screen.findByTestId('provider-tier-badge');
    expect(tierBadge).toHaveTextContent('Launch · T3–4');

    await user.click(screen.getByRole('button', { name: /Copy Report/i }));
    await waitFor(() => expect(copyReportSpy).toHaveBeenCalledTimes(1));
    expect(copyReportSpy.mock.calls[0]![0].reportMasked).toContain(
      'OpenAI Tier: Launch (Tier 3–4) (10,000 RPM / 4,000,000 TPM · gpt-6-astra)',
    );
  });

  it('infers and labels Anthropic Tier from anthropic-ratelimit-* headers for sk-ant- keys', async () => {
    const user = userEvent.setup();
    const probeSpy = vi.spyOn(ipc, 'testerProbeModels');
    const copyReportSpy = vi.spyOn(ipc, 'testerCopyReport');

    renderLab();

    const textarea = await screen.findByPlaceholderText(
      /Paste chat snippet, URL \+ Key/i,
    );
    await user.type(
      textarea,
      'sk-ant-api03-fakeTESTkey000000000000000000000000000000000000',
    );
    await user.click(screen.getByRole('button', { name: /Parse & Detect/i }));

    const checkTierBtn = await screen.findByRole('button', {
      name: /Check Tier/i,
    });
    await user.click(checkTierBtn);

    await waitFor(() =>
      expect(probeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          protocol: 'anthropicMessages',
          models: ['claude-sonnet-4-5'],
          profile: 'ping',
          saveHistory: false,
        }),
      ),
    );

    const tierBadge = await screen.findByTestId('provider-tier-badge');
    expect(tierBadge).toHaveTextContent('Custom');

    await user.click(screen.getByRole('button', { name: /Copy Report/i }));
    await waitFor(() => expect(copyReportSpy).toHaveBeenCalledTimes(1));
    expect(copyReportSpy.mock.calls[0]![0].reportMasked).toContain(
      'Anthropic Tier: Custom (Enterprise) (13,000 RPM / 10,000,000 ITPM / 2,000,000 OTPM · claude-sonnet-4-5)',
    );
  });

  it('filters Image Gen models, probes gpt-image-1, and previews generated image in Playground', async () => {
    const user = userEvent.setup();
    const genImgSpy = vi.spyOn(ipc, 'testerGenerateImage');

    renderLab();

    await user.click(
      await screen.findByRole('button', {
        name: /Clipboard endpoint detected · jojocode\.com/i,
      }),
    );
    expect(await screen.findByText('gpt-6-astra')).toBeInTheDocument();

    // Filter down to Image Gen models using the new Image filter chip
    await user.click(screen.getByRole('button', { name: /^Image$/i }));
    expect(await screen.findByText('gpt-image-1')).toBeInTheDocument();
    expect(screen.queryByText('gpt-6-astra')).not.toBeInTheDocument();

    // Probe gpt-image-1 directly
    await user.click(screen.getByRole('button', { name: /^Test$/i }));
    expect(
      await screen.findByText(/PNG 1024×1024 · 384\.2 KB/i),
    ).toBeInTheDocument();

    // Open drawer on tested gpt-image-1 (opens Inspect first), then switch to Playground tab -> auto-selects Image mode
    await user.click(screen.getByRole('button', { name: /Chat \/ Inspect/i }));
    await user.click(await screen.findByRole('tab', { name: /Playground/i }));
    const imgInput = await screen.findByPlaceholderText(
      /Describe an image to generate/i,
    );
    await user.type(imgInput, 'A neon astronaut cat{Enter}');

    await waitFor(() =>
      expect(genImgSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'gpt-image-1',
          prompt: 'A neon astronaut cat',
        }),
      ),
    );
    const previewImg = await screen.findByRole('img', {
      name: 'A neon astronaut cat',
    });
    expect(previewImg).toHaveAttribute(
      'src',
      expect.stringContaining('data:image/png;base64,'),
    );
  });

  it('adds and probes a TTS model and synthesizes playable audio in Playground', async () => {
    const user = userEvent.setup();
    const genSpeechSpy = vi.spyOn(ipc, 'testerGenerateSpeech');

    renderLab();

    await user.click(
      await screen.findByRole('button', {
        name: /Clipboard endpoint detected · jojocode\.com/i,
      }),
    );
    expect(await screen.findByText('gpt-6-astra')).toBeInTheDocument();

    // Manually add and probe `tts-1`
    await user.click(screen.getByRole('button', { name: /Add Model/i }));
    const manualInput = await screen.findByPlaceholderText(/Enter model IDs/i);
    await user.type(manualInput, 'tts-1');
    await user.click(screen.getByRole('button', { name: /Add & Test/i }));

    expect(
      await screen.findByText(/MP3 · 8\.4 KB \(voice: alloy\)/i),
    ).toBeInTheDocument();

    // Filter to TTS chip, open drawer (opens Inspect first), then switch to Playground tab -> auto-selects TTS mode
    await user.click(screen.getByRole('button', { name: /^TTS$/i }));
    await user.click(screen.getByRole('button', { name: /Chat \/ Inspect/i }));
    await user.click(await screen.findByRole('tab', { name: /Playground/i }));

    const ttsInput = await screen.findByPlaceholderText(
      /Enter text to synthesize/i,
    );
    await user.type(ttsInput, 'Hello voice test{Enter}');

    await waitFor(() =>
      expect(genSpeechSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'tts-1',
          input: 'Hello voice test',
          voice: 'alloy',
        }),
      ),
    );
    const audioEl = await screen.findByLabelText('Hello voice test');
    expect(audioEl.tagName).toBe('AUDIO');
    expect(audioEl).toHaveAttribute(
      'src',
      expect.stringContaining('data:audio/wav;base64,'),
    );
  });
});

/**
 * Tauri command and channel transport. Keep application logic in the hooks
 * and screens that consume the results.
 *
 * It must stay in sync with `IpcApi`.
 */

import { Channel, invoke } from '@tauri-apps/api/core';
import { listen as tauriListen } from '@tauri-apps/api/event';
import type {
  BalanceSnapshot,
  CatalogModel,
  ChatStreamEvent,
  DetectedEndpoint,
  EndpointPresetSummary,
  IpcApi,
  IpcEventMap,
  IpcEventName,
  ModelsCatalogMeta,
  ModelsCatalogRecommendations,
  OpenMainWindowArgs,
  ParsedEndpointInput,
  ProbeRunSummary,
  ProxyTestOutcome,
  Settings,
  TestProxyInput,
  TesterCancelProbeArgs,
  TesterChatStreamArgs,
  TesterClipboardPeek,
  TesterCopyReportArgs,
  TesterDetectEndpointArgs,
  TesterGenerateImageArgs,
  TesterGenerateImageResult,
  TesterGenerateSpeechArgs,
  TesterGenerateSpeechResult,
  ProbeHistoryPage,
  ProbeHistoryQuery,
  ModelRecordPage,
  ProbeRunDetail,
  TesterHistoryClearArgs,
  TesterHistoryDeleteArgs,
  TesterHistoryGetArgs,
  TesterHistoryListArgs,
  TesterHistorySetPinnedArgs,
  TesterModelsCatalogLookupArgs,
  TesterModelsCatalogRecommendArgs,
  TesterModelsCatalogRefreshArgs,
  TesterModelsCatalogSearchArgs,
  TesterParseInputArgs,
  TesterPresetDeleteArgs,
  TesterPresetSaveArgs,
  TesterProbeModelsArgs,
  TesterProbeModelsResult,
  TesterRecordProbeRunArgs,
  TesterRecordProbeRunResult,
  UnlistenFn,
} from './types';

export function createRealIpc(): IpcApi {
  return {
    settingsGet: () => invoke<Settings>('settings_get'),
    // Wrapped in `{ patch }`: an invoke payload's keys map to a command's
    // parameter names, so a bare partial would need one Rust parameter per
    // setting.
    settingsUpdate: (patch: Partial<Settings>) =>
      invoke<Settings>('settings_update', { patch }),
    settingsTestProxy: (input: TestProxyInput) =>
      invoke<ProxyTestOutcome>('settings_test_proxy', { input }),
    appOpenMainWindow: (input?: OpenMainWindowArgs) =>
      invoke<{ ok: true }>('app_open_main_window', { input: input ?? {} }),
    appHideTrayPopover: () => invoke<{ ok: true }>('app_hide_tray_popover'),
    appToggleTrayPopover: () => invoke<{ ok: true }>('app_toggle_tray_popover'),

    // Endpoint Lab — CONTRACT.md §3.4.2 (all parameterized commands wrap `{ input }`)
    testerParseInput: (input: TesterParseInputArgs) =>
      invoke<ParsedEndpointInput>('tester_parse_input', { input }),
    testerDetectEndpoint: async ({
      onBalance,
      ...input
    }: TesterDetectEndpointArgs) => {
      if (!onBalance)
        return invoke<DetectedEndpoint>('tester_detect_endpoint', { input });
      const channel = new Channel<BalanceSnapshot | null>();
      let endpoint: DetectedEndpoint | undefined;
      let early: BalanceSnapshot | null = null;
      channel.onmessage = (balance) => {
        if (!balance) return;
        // A fast local billing response can beat the command result over IPC.
        if (endpoint) onBalance(endpoint, balance);
        else early = balance;
      };
      endpoint = await invoke<DetectedEndpoint>('tester_detect_endpoint', {
        input,
        onBalance: channel,
      });
      if (early) endpoint.balance = early;
      return endpoint;
    },
    testerProbeModels: (input: TesterProbeModelsArgs) =>
      invoke<TesterProbeModelsResult>('tester_probe_models', { input }),
    testerCancelProbe: (input: TesterCancelProbeArgs) =>
      invoke<{ cancelled: boolean }>('tester_cancel_probe', { input }),
    testerRecordProbeRun: (input: TesterRecordProbeRunArgs) =>
      invoke<TesterRecordProbeRunResult>('tester_record_probe_run', { input }),
    testerChatStream: (
      input: TesterChatStreamArgs,
      onEvent: (event: ChatStreamEvent) => void,
    ) => {
      const channel = new Channel<ChatStreamEvent>();
      channel.onmessage = onEvent;
      return invoke<{ runId: string }>('tester_chat_stream', {
        input,
        onEvent: channel,
      });
    },
    testerGenerateImage: (input: TesterGenerateImageArgs) =>
      invoke<TesterGenerateImageResult>('tester_generate_image', { input }),
    testerGenerateSpeech: (input: TesterGenerateSpeechArgs) =>
      invoke<TesterGenerateSpeechResult>('tester_generate_speech', { input }),
    testerPeekClipboard: () =>
      invoke<TesterClipboardPeek>('tester_peek_clipboard'),
    testerConsumeClipboard: () =>
      invoke<ParsedEndpointInput | null>('tester_consume_clipboard'),
    testerCopyReport: (input: TesterCopyReportArgs) =>
      invoke<{ ok: true }>('tester_copy_report', { input }),
    testerPresetsList: () =>
      invoke<EndpointPresetSummary[]>('tester_presets_list'),
    testerPresetsSave: (input: TesterPresetSaveArgs) =>
      invoke<EndpointPresetSummary>('tester_presets_save', { input }),
    testerPresetsDelete: (input: TesterPresetDeleteArgs) =>
      invoke<{ ok: true }>('tester_presets_delete', { input }),
    testerHistoryList: (input: TesterHistoryListArgs) =>
      invoke<ProbeRunSummary[]>('tester_history_list', { input }),
    testerHistoryDelete: (input: TesterHistoryDeleteArgs) =>
      invoke<{ ok: true }>('tester_history_delete', { input }),
    testerHistoryQuery: (input: ProbeHistoryQuery) =>
      invoke<ProbeHistoryPage>('tester_history_query', { input }),
    testerHistoryModelRecords: (input: ProbeHistoryQuery) =>
      invoke<ModelRecordPage>('tester_history_model_records', { input }),
    testerHistoryGet: (input: TesterHistoryGetArgs) =>
      invoke<ProbeRunDetail | null>('tester_history_get', { input }),
    testerHistorySetPinned: (input: TesterHistorySetPinnedArgs) =>
      invoke<{ ok: boolean }>('tester_history_set_pinned', { input }),
    testerHistoryClear: (input: TesterHistoryClearArgs) =>
      invoke<{ deleted: number }>('tester_history_clear', { input }),
    testerModelsCatalogRecommend: (input: TesterModelsCatalogRecommendArgs) =>
      invoke<ModelsCatalogRecommendations>('tester_models_catalog_recommend', {
        input,
      }),
    testerModelsCatalogSearch: (input: TesterModelsCatalogSearchArgs) =>
      invoke<CatalogModel[]>('tester_models_catalog_search', { input }),
    testerModelsCatalogLookup: (input: TesterModelsCatalogLookupArgs) =>
      invoke<CatalogModel | null>('tester_models_catalog_lookup', { input }),
    testerModelsCatalogRefresh: (input?: TesterModelsCatalogRefreshArgs) =>
      invoke<ModelsCatalogMeta>('tester_models_catalog_refresh', {
        input: input ?? { force: true },
      }),

    listen: async <E extends IpcEventName>(
      event: E,
      handler: (payload: IpcEventMap[E]) => void,
    ): Promise<UnlistenFn> => {
      const unlisten = await tauriListen<IpcEventMap[E]>(event, (e) => {
        handler(e.payload);
      });
      return unlisten;
    },
  };
}

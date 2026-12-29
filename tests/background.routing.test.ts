import { jest, mock } from "bun:test";
import {
  CMD_BACKGROUND_PAGE_PREDICT_RESP,
  CMD_BACKGROUND_PAGE_SET_CONFIG,
  CMD_BACKGROUND_PAGE_UPDATE_LANG_CONFIG,
  CMD_CONTENT_SCRIPT_GET_CONFIG,
  CMD_CONTENT_SCRIPT_PREDICT_REQ,
  CMD_CONTENT_SCRIPT_REPORT_RUNTIME_STATUS,
  CMD_CONTENT_SCRIPT_USAGE_EVENT,
  CMD_CONTENT_SCRIPT_PERSONALIZATION_EVENT,
  CMD_GET_AUTO_LANGUAGE_STATUS,
  CMD_OPTIONS_PAGE_CONFIG_CHANGE,
  CMD_OPTIONS_RESET_PRODUCTIVITY_STATS,
  CMD_OPTIONS_CLEAR_PERSONALIZATION,
  CMD_OPTIONS_GET_PERSONALIZATION_WORDS,
  CMD_OPTIONS_REMOVE_PERSONALIZATION_WORD,
  CMD_POPUP_ACK_DONATION_MILESTONE,
  CMD_POPUP_ACK_WEEKLY_RECAP,
  CMD_POPUP_GET_PRODUCTIVITY_STATS,
  CMD_TOGGLE_FT_ACTIVE_LANG,
  CMD_TOGGLE_FT_ACTIVE_TAB,
  CMD_TRIGGER_FT_ACTIVE_TAB,
  CMD_REVIEW_FT_ACTIVE_TAB,
  CMD_CONTENT_SCRIPT_ADD_TO_DICTIONARY,
  CMD_CONTENT_SCRIPT_DISABLE_REVIEW_RULE,
  CMD_CONTENT_SCRIPT_REVIEW_SPELLING,
  CMD_CONTENT_SCRIPT_REVIEW_ENGINE,
  CMD_CONTENT_SCRIPT_RESOLVE_EMOJI_SHORTCODE,
  DEFAULT_DEBUG_PRESAGE_PREDICTOR_ENABLED,
  KEY_EMOJI_SUGGESTIONS,
  KEY_LANGUAGE,
  KEY_SITE_PROFILES,
  KEY_DEBUG_PRESAGE_PREDICTOR_ENABLED,
} from "../src/core/domain/constants";
import { REVIEW_SPELLING_BUDGET_MS } from "../src/adapters/chrome/background/PresageEngine";
import { urlHostname } from "../src/core/domain/siteProfiles";
import type { LanguageDetector } from "../src/adapters/chrome/background/LanguageDetector";

type SessionStatus = Awaited<ReturnType<LanguageDetector["getRecentSessionStatusForScope"]>>;
type TabContext = { tabId: number; hostname: string } | undefined;

function flushPromises() {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

const realDomainUtils = await import("../src/core/application/domain-utils");
const realError = await import("../src/core/domain/error");

function createHarnessMocks(state: Record<string, unknown>) {
  return {
    settingsGet: jest.fn(async (key: string) => state[key]),
    settingsSet: jest.fn(async (key: string, value: unknown) => {
      state[key] = value;
    }),
    resolveAutoLanguage: jest.fn(async (_request: unknown) => ({
      language: "fr_FR",
      changed: true,
      source: "detection",
      isLocked: false,
      switched: false,
      tabId: 111,
      frameId: 0,
    })),
    cycleManualLockForScope: jest.fn(async (_scope: unknown): Promise<SessionStatus> => null),
    reportRuntimeActivity: jest.fn((_scope: unknown) => undefined),
    getRecentSessionStatusForScope: jest.fn(
      async (_scope: unknown): Promise<SessionStatus> => null,
    ),
    predictionRun: jest.fn(
      async (..._args: [string, string, string, unknown?, unknown?, string?]) => ({
        predictions: ["hello"],
      }),
    ),
    predictionInitialize: jest.fn(async () => undefined),
    predictionSetConfig: jest.fn(),
    predictionEnsureTraceId: jest.fn((traceId?: string) => traceId || "generated-trace-id"),
    predictionRecordTraceTimelineEvent: jest.fn(
      (meta?: { traceId?: string }) => meta?.traceId || "generated-trace-id",
    ),
    tabSendToAll: jest.fn(),
    tabSendToActive: jest.fn(),
    tabSendToTab: jest.fn(),
    getActiveTabContext: jest.fn(async (): Promise<TabContext> => ({
      tabId: 1,
      hostname: "example.com",
    })),
    getLastActiveWebsiteTabContext: jest.fn(async (): Promise<TabContext> => ({
      tabId: 9,
      hostname: "docs.example",
    })),
    getDomain: jest.fn((_url: string) => "example.com"),
    isEnabledForDomain: jest.fn(async (_settings: unknown, _domain: string) => true),
    logError: jest.fn(),
    migrateToLocalStore: jest.fn(async (_version: string | undefined) => undefined),
    personalizationInitialize: jest.fn(async () => undefined),
    personalizationHandleEvent: jest.fn(async (_event: unknown) => true),
    personalizationClear: jest.fn(async () => undefined),
    personalizationListWords: jest.fn(async (): Promise<unknown[]> => []),
    personalizationRemoveWord: jest.fn(async (_lang: string, _word: string) => true),
  };
}

const backgroundHarnessMocks = {
  ...createHarnessMocks({}),
  predictionLookupSpelling: jest.fn(
    async (
      _lang: string,
      words: Array<{ word: string; before: string }>,
      _options?: unknown,
    ): Promise<Array<string[] | null> | null> =>
      words.map(({ word }) => (word === "wa" ? ["was", "way"] : null)),
  ),
};

function installBackgroundHarnessModuleMocks(): void {
  mock.module("../src/core/application/settingsManager", () => ({
    SettingsManager: jest.fn().mockImplementation(() => ({
      get: (...args: [string]) => backgroundHarnessMocks.settingsGet(...args),
      getRaw: (...args: [string]) => backgroundHarnessMocks.settingsGet(...args),
      set: (...args: [string, unknown]) => backgroundHarnessMocks.settingsSet(...args),
      setRaw: (...args: [string, unknown]) => backgroundHarnessMocks.settingsSet(...args),
      removeRaw: jest.fn(async () => undefined),
    })),
  }));

  mock.module("../src/adapters/chrome/background/LanguageDetector", () => ({
    LanguageDetector: jest.fn().mockImplementation(() => ({
      resolveLanguage: (...args: [unknown]) => backgroundHarnessMocks.resolveAutoLanguage(...args),
      reportRuntimeActivity: (...args: [unknown]) =>
        backgroundHarnessMocks.reportRuntimeActivity(...args),
      getLiveRuntimeStatus: jest.fn(async () => null),
      cycleManualLockForScope: (...args: [unknown]) =>
        backgroundHarnessMocks.cycleManualLockForScope(...args),
      getRecentSessionStatusForScope: (...args: [unknown]) =>
        backgroundHarnessMocks.getRecentSessionStatusForScope(...args),
    })),
  }));

  mock.module("../src/adapters/chrome/background/PredictionManager", () => ({
    PredictionManager: jest.fn().mockImplementation(() => ({
      runPrediction: (...args: [string, string, string, unknown?, unknown?, string?]) =>
        backgroundHarnessMocks.predictionRun(...args),
      initialize: () => backgroundHarnessMocks.predictionInitialize(),
      lookupSpelling: (...args: [string, Array<{ word: string; before: string }>, unknown?]) =>
        backgroundHarnessMocks.predictionLookupSpelling(...args),
      setConfig: (...args: [unknown]) => backgroundHarnessMocks.predictionSetConfig(...args),
      ensureTraceId: (...args: [string?]) =>
        backgroundHarnessMocks.predictionEnsureTraceId(...args),
      recordTraceTimelineEvent: (...args: [{ traceId?: string }?]) =>
        backgroundHarnessMocks.predictionRecordTraceTimelineEvent(...args),
    })),
  }));

  mock.module("../src/core/application/personalization/PersonalizationService", () => ({
    PersonalizationService: jest.fn().mockImplementation(() => ({
      initialize: () => backgroundHarnessMocks.personalizationInitialize(),
      handleEvent: (...args: [unknown]) =>
        backgroundHarnessMocks.personalizationHandleEvent(...args),
      clear: () => backgroundHarnessMocks.personalizationClear(),
      listWords: () => backgroundHarnessMocks.personalizationListWords(),
      removeWord: (...args: [string, string]) =>
        backgroundHarnessMocks.personalizationRemoveWord(...args),
      getRankingSnapshot: () => ({}),
      getBigramSnapshot: () => ({}),
    })),
  }));

  mock.module("../src/adapters/chrome/background/TabMessenger", () => ({
    TabMessenger: jest.fn().mockImplementation(() => ({
      sendToAllTabs: (...args: [unknown, unknown?, unknown?]) =>
        backgroundHarnessMocks.tabSendToAll(...args),
      sendToActiveTab: (...args: [unknown, unknown?]) =>
        backgroundHarnessMocks.tabSendToActive(...args),
      sendToTab: (...args: [number, number, unknown]) =>
        backgroundHarnessMocks.tabSendToTab(...args),
      getActiveTabContext: (...args: []) => backgroundHarnessMocks.getActiveTabContext(...args),
      getLastActiveWebsiteTabContext: (...args: []) =>
        backgroundHarnessMocks.getLastActiveWebsiteTabContext(...args),
    })),
  }));

  mock.module("../src/core/application/domain-utils", () => ({
    ...realDomainUtils,
    getDomain: (...args: [string]) => backgroundHarnessMocks.getDomain(...args),
    isEnabledForDomain: (...args: [unknown, string]) =>
      backgroundHarnessMocks.isEnabledForDomain(...args),
  }));

  mock.module("../src/core/domain/error", () => ({
    ...realError,
    logError: (...args: [string, unknown]) => backgroundHarnessMocks.logError(...args),
  }));

  mock.module("../src/adapters/chrome/background/Migration", () => ({
    migrateToLocalStore: (...args: [string | undefined]) =>
      backgroundHarnessMocks.migrateToLocalStore(...args),
  }));
}

let importNonce = 0;

function freshModulePath(path: string): string {
  importNonce += 1;
  return `${path}?bun_test_nonce_background_routing=${importNonce}`;
}

async function loadBackgroundHarness(
  stateOverrides: Record<string, unknown> = {},
  deferStartup = false,
) {
  mock.restore();
  installBackgroundHarnessModuleMocks();
  jest.clearAllMocks();

  const state: Record<string, unknown> = {
    language: "en_US",
    enabled_languages: ["en_US", "fr_FR"],
    enabled: true,
    autocomplete: true,
    autocompleteOnEnter: true,
    autocompleteOnTab: true,
    selectByDigit: true,
    minWordLengthToPredict: 1,
    showSuggestionFooter: true,
    inline_suggestion: false,
    preferNativeAutocomplete: true,
    suggestionBgLight: "#fff",
    suggestionTextLight: "#111",
    suggestionHighlightBgLight: "#eee",
    suggestionHighlightTextLight: "#000",
    suggestionBorderLight: "#ccc",
    suggestionBgDark: "#111",
    suggestionTextDark: "#eee",
    suggestionHighlightBgDark: "#333",
    suggestionHighlightTextDark: "#fff",
    suggestionBorderDark: "#666",
    suggestionFontSize: "14px",
    suggestionPaddingVertical: "8px",
    suggestionPaddingHorizontal: "12px",
    numSuggestions: 5,
    insertSpaceAfterAutocomplete: true,
    autoCapitalize: true,
    textExpansions: [],

    timeFormat: "HH:mm",
    dateFormat: "yyyy-MM-dd",
    userDictionaryList: [],
    ...stateOverrides,
  };

  const onInstalledAddListener = jest.fn();
  const onCommandAddListener = jest.fn();
  const onMessageAddListener = jest.fn();
  const storageLocalGet = jest.fn();

  const chromeMock = {
    runtime: {
      onInstalled: { addListener: onInstalledAddListener },
      onMessage: { addListener: onMessageAddListener },
      getManifest: jest.fn(() => ({ version: "2026.2.1" })),
    },
    commands: {
      onCommand: { addListener: onCommandAddListener },
    },
    tabs: {
      create: jest.fn(),
      get: jest.fn((tabId: number, callback: (tab: chrome.tabs.Tab) => void) =>
        callback({ id: tabId } as chrome.tabs.Tab),
      ),
      sendMessage: jest.fn(),
      query: jest.fn((_queryInfo: unknown, callback?: (tabs: chrome.tabs.Tab[]) => void) => {
        const tabs = [{ id: 1, url: "https://example.com/path" } as chrome.tabs.Tab];
        if (callback) {
          callback(tabs);
        }
        return Promise.resolve(tabs);
      }),
    },
    storage: {
      local: {
        get: storageLocalGet,
        set: jest.fn(),
      },
      sync: {
        get: jest.fn(),
        set: jest.fn(),
      },
    },
  };
  (globalThis as unknown as { chrome: unknown }).chrome = chromeMock;

  Object.assign(backgroundHarnessMocks, createHarnessMocks(state));

  const module = await import(freshModulePath("../src/adapters/chrome/background/background"));
  module.startBackground();

  const onInstalled = onInstalledAddListener.mock.calls[0][0] as (
    details: chrome.runtime.InstalledDetails,
  ) => void;
  const onCommand = onCommandAddListener.mock.calls[0][0] as (command: string) => void;
  const onMessage = onMessageAddListener.mock.calls[0][0] as (
    request: { command: string; context?: unknown },
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ) => boolean;
  const resolveStartup = storageLocalGet.mock.calls[0][1] as (
    result: Record<string, unknown>,
  ) => void;
  const startupHandler = async (result: Record<string, unknown>) => {
    resolveStartup(result);
    await flushPromises();
  };
  if (!deferStartup) {
    await startupHandler({ lastVersion: "2026.2.1" });
    for (const fn of Object.values(backgroundHarnessMocks)) fn.mockClear();
  }

  return {
    module,
    state,
    ...backgroundHarnessMocks,
    onInstalled,
    onCommand,
    onMessage,
    onMessageAddListener,
    startupHandler,
    chromeMock: { tabs: chromeMock.tabs },
  };
}

type BackgroundHarness = Awaited<ReturnType<typeof loadBackgroundHarness>>;

async function predict(
  harness: BackgroundHarness,
  context: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
) {
  const result = harness.onMessage(
    { command: CMD_CONTENT_SCRIPT_PREDICT_REQ, context },
    sender,
    jest.fn(),
  );
  await flushPromises();
  return result;
}

describe("background routing and lifecycle", () => {
  afterEach(() => {
    mock.restore();
  });

  test("registers listeners and runs startup initialization pipeline", async () => {
    const harness = await loadBackgroundHarness({}, true);

    await harness.startupHandler({ lastVersion: "2025.12.0" });

    expect(harness.migrateToLocalStore).toHaveBeenCalledWith("2025.12.0");
    expect(harness.predictionInitialize).toHaveBeenCalled();
    expect(harness.personalizationInitialize).toHaveBeenCalled();
    expect(harness.predictionSetConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        debugPresagePredictorEnabled: DEFAULT_DEBUG_PRESAGE_PREDICTOR_ENABLED,
      }),
    );
    expect(harness.tabSendToAll).toHaveBeenCalled();
  });

  test("overlapping config refreshes cannot restore an old automatic spacing value", async () => {
    const harness = await loadBackgroundHarness({ insertSpaceAfterAutocomplete: false });
    const worker = new harness.module.BackgroundServiceWorker();
    const assemble = worker.configAssembler.assemblePredictionRuntimeConfig.bind(
      worker.configAssembler,
    );
    const captured = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    jest
      .spyOn(worker.configAssembler, "assemblePredictionRuntimeConfig")
      .mockImplementationOnce(async () => {
        const config = await assemble();
        captured.resolve();
        await release.promise;
        return config;
      });

    const older = worker.updatePresageConfig();
    await captured.promise;
    harness.state.insertSpaceAfterAutocomplete = true;
    const readsBeforeNewer = harness.settingsGet.mock.calls.length;
    const newer = worker.updatePresageConfig();
    try {
      expect(harness.settingsGet).toHaveBeenCalledTimes(readsBeforeNewer);
    } finally {
      release.resolve();
      await Promise.all([older, newer]);
    }

    expect(harness.predictionSetConfig).toHaveBeenLastCalledWith(
      expect.objectContaining({ insertSpaceAfterAutocomplete: true }),
    );
    expect(harness.tabSendToAll.mock.calls.at(-1)?.[0]).toMatchObject({
      context: { insertSpaceAfterAutocomplete: true },
    });
  });

  test.each(["assembly", "broadcast"])(
    "a prediction waits for a newer refresh queued during %s",
    async (stage) => {
      const harness = await loadBackgroundHarness({ insertSpaceAfterAutocomplete: false });
      const worker = new harness.module.BackgroundServiceWorker();
      await worker.updatePresageConfig();
      const assemble = worker.configAssembler.assemblePredictionRuntimeConfig.bind(
        worker.configAssembler,
      );
      const captured = Promise.withResolvers<void>();
      const releaseAssembly = Promise.withResolvers<void>();
      const broadcasting = Promise.withResolvers<void>();
      const releaseBroadcast = Promise.withResolvers<void>();
      jest
        .spyOn(worker.configAssembler, "assemblePredictionRuntimeConfig")
        .mockImplementationOnce(async () => {
          const config = await assemble();
          captured.resolve();
          await releaseAssembly.promise;
          return config;
        });
      harness.tabSendToAll.mockImplementationOnce(async () => {
        broadcasting.resolve();
        await releaseBroadcast.promise;
      });

      const older = worker.updatePresageConfig();
      await captured.promise;
      if (stage === "broadcast") {
        releaseAssembly.resolve();
        await broadcasting.promise;
      }
      harness.state.insertSpaceAfterAutocomplete = true;
      const newer = worker.updatePresageConfig();
      releaseAssembly.resolve();
      await broadcasting.promise;
      const prediction = worker.runPrediction({
        text: "h",
        nextChar: "",
        lang: "en_US",
        suggestionId: 1,
        requestId: 1,
        tabId: 1,
        frameId: 0,
      });
      try {
        await flushPromises();
        expect(harness.predictionRun).not.toHaveBeenCalled();
      } finally {
        releaseBroadcast.resolve();
        await Promise.all([older, newer, prediction]);
      }
      expect(harness.predictionSetConfig).toHaveBeenLastCalledWith(
        expect.objectContaining({ insertSpaceAfterAutocomplete: true }),
      );
      expect(harness.predictionRun).toHaveBeenCalledTimes(1);
    },
  );

  test("a failed config refresh does not block the next automatic spacing update", async () => {
    const harness = await loadBackgroundHarness({ insertSpaceAfterAutocomplete: true });
    const worker = new harness.module.BackgroundServiceWorker();
    jest
      .spyOn(worker.configAssembler, "assemblePredictionRuntimeConfig")
      .mockRejectedValueOnce(new Error("storage read failed"));

    const failed = worker.updatePresageConfig();
    const retry = worker.updatePresageConfig();
    await expect(failed).rejects.toThrow("storage read failed");
    await retry;
    expect(harness.predictionSetConfig).toHaveBeenLastCalledWith(
      expect.objectContaining({ insertSpaceAfterAutocomplete: true }),
    );
    expect(harness.tabSendToAll).toHaveBeenCalledTimes(1);
  });

  test("GET_CONFIG waits for a pending runtime refresh before reading Enter selection", async () => {
    const harness = await loadBackgroundHarness({ autocompleteOnEnter: true });
    const worker = new harness.module.BackgroundServiceWorker();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    harness.predictionInitialize.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
    });
    const pageConfig = jest.spyOn(worker.configAssembler, "assembleBackgroundPageSetConfig");
    const refresh = worker.updatePresageConfig();
    await started.promise;
    const read = worker.getBackgroundPageSetConfigMsg("example.com");
    try {
      await flushPromises();
      expect(pageConfig).not.toHaveBeenCalled();
    } finally {
      harness.state.autocompleteOnEnter = false;
      release.resolve();
      await refresh;
    }
    expect((await read).context.autocompleteOnEnter).toBe(false);
  });

  test("GET_CONFIG cannot publish new settings after the predictor refresh fails", async () => {
    const harness = await loadBackgroundHarness({ insertSpaceAfterAutocomplete: true });
    const worker = new harness.module.BackgroundServiceWorker();
    await worker.updatePresageConfig();
    harness.state.insertSpaceAfterAutocomplete = false;
    jest
      .spyOn(worker.configAssembler, "assemblePredictionRuntimeConfig")
      .mockRejectedValue(new Error("storage read failed"));
    await expect(worker.updatePresageConfig()).rejects.toThrow("storage read failed");
    await expect(worker.getBackgroundPageSetConfigMsg("example.com")).rejects.toThrow(
      "storage read failed",
    );
    jest.spyOn(worker.configAssembler, "assemblePredictionRuntimeConfig").mockRestore();
    const recovered = await worker.getBackgroundPageSetConfigMsg("example.com");
    expect(recovered.context.insertSpaceAfterAutocomplete).toBe(false);
    expect(harness.predictionSetConfig).toHaveBeenLastCalledWith(
      expect.objectContaining({ insertSpaceAfterAutocomplete: false }),
    );
  });

  test("GET_CONFIG waits for startup migration before it enables the page", async () => {
    const harness = await loadBackgroundHarness({}, true);
    const response = jest.fn();
    harness.onMessage(
      { command: CMD_CONTENT_SCRIPT_GET_CONFIG, context: {} },
      { tab: { id: 1, url: "https://example.com" } as chrome.tabs.Tab },
      response,
    );
    await flushPromises();
    expect(response).not.toHaveBeenCalled();
    harness.migrateToLocalStore.mockImplementationOnce(async () => {
      harness.state.autocompleteOnEnter = false;
    });
    await harness.startupHandler({ lastVersion: "2025.12.0" });
    await flushPromises();
    expect(response).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({ enabled: true, autocompleteOnEnter: false }),
      }),
    );
  });

  test("a prediction cannot resolve its language before startup migration", async () => {
    const harness = await loadBackgroundHarness({ language: "en_US" }, true);
    const sender = { tab: { id: 1, url: "https://example.com" } as chrome.tabs.Tab, frameId: 0 };
    await predict(
      harness,
      { text: "h", nextChar: "", lang: "en_US", suggestionId: 1, requestId: 1 },
      sender,
    );
    expect(harness.predictionRun).not.toHaveBeenCalled();
    harness.migrateToLocalStore.mockImplementationOnce(async () => {
      harness.state.language = "fr_FR";
    });
    await harness.startupHandler({ lastVersion: "2025.12.0" });
    await flushPromises();
    expect(harness.predictionRun.mock.calls.at(-1)?.[2]).toBe("fr_FR");
  });

  test("startup normalizes the stored site profiles after the migrations", async () => {
    const harness = await loadBackgroundHarness(
      {
        [KEY_SITE_PROFILES]: { "https://example.com": { language: "fr_FR", numSuggestions: 2 } },
      },
      true,
    );

    await harness.startupHandler({ lastVersion: "2025.12.0" });

    expect(harness.settingsSet).toHaveBeenCalledWith(KEY_SITE_PROFILES, {
      "example.com": { language: "fr_FR", numSuggestions: 2 },
    });
  });

  test("startup logs failure when migration rejects", async () => {
    const harness = await loadBackgroundHarness({}, true);
    harness.migrateToLocalStore.mockRejectedValueOnce(new Error("boom"));

    await harness.startupHandler({ lastVersion: "2025.12.0" });

    expect(harness.logError).toHaveBeenCalledWith("lastVersion handler", expect.any(Error));
    const response = jest.fn();
    harness.onMessage(
      { command: CMD_CONTENT_SCRIPT_GET_CONFIG, context: {} },
      { tab: { id: 1, url: "https://example.com" } as chrome.tabs.Tab },
      response,
    );
    await flushPromises();
    expect(response).toHaveBeenCalledWith({ ok: false });
    expect(harness.predictionSetConfig).not.toHaveBeenCalled();
    response.mockClear();
    harness.onMessage({ command: CMD_OPTIONS_PAGE_CONFIG_CHANGE, context: {} }, {}, response);
    await flushPromises();
    expect(response).toHaveBeenCalledWith({ ok: false });
    expect(harness.tabSendToAll).not.toHaveBeenCalled();
  });

  test("registers no test-only runtime message hook in non-dev builds", async () => {
    const harness = await loadBackgroundHarness();

    expect(harness.onMessageAddListener).toHaveBeenCalledTimes(1);
  });

  test("startup ignores debug predictor routing toggles outside dev builds", async () => {
    const harness = await loadBackgroundHarness(
      {
        [KEY_DEBUG_PRESAGE_PREDICTOR_ENABLED]: false,
      },
      true,
    );

    await harness.startupHandler({ lastVersion: "2025.12.0" });

    expect(harness.predictionSetConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        debugPresagePredictorEnabled: DEFAULT_DEBUG_PRESAGE_PREDICTOR_ENABLED,
      }),
    );
  });

  test("onInstalled handles install and update flows", async () => {
    const harness = await loadBackgroundHarness();

    harness.onInstalled({
      reason: "install",
    } as chrome.runtime.InstalledDetails);
    expect(harness.chromeMock.tabs.create).toHaveBeenCalledWith({
      url: "new_installation/index.html",
    });

    // The startup run migrates from the stored version; an update starts no second run.
    harness.onInstalled({
      reason: "update",
      previousVersion: "2025.1.0",
    } as chrome.runtime.InstalledDetails);
    await flushPromises();
    expect(harness.migrateToLocalStore).not.toHaveBeenCalled();
  });

  test("onCommand toggles active tab, triggers active tab and rotates language", async () => {
    const harness = await loadBackgroundHarness();

    harness.onCommand(CMD_TOGGLE_FT_ACTIVE_TAB);
    harness.onCommand(CMD_TRIGGER_FT_ACTIVE_TAB);
    harness.onCommand(CMD_TOGGLE_FT_ACTIVE_LANG);
    await flushPromises();

    expect(harness.tabSendToActive).toHaveBeenCalledWith(
      expect.objectContaining({ command: CMD_TOGGLE_FT_ACTIVE_TAB }),
    );
    expect(harness.tabSendToActive).toHaveBeenCalledWith(
      expect.objectContaining({ command: CMD_TRIGGER_FT_ACTIVE_TAB }),
    );
    expect(harness.settingsSet).toHaveBeenCalledWith(KEY_LANGUAGE, "fr_FR");
    expect(harness.tabSendToTab).toHaveBeenCalledWith(1, 0, {
      command: CMD_BACKGROUND_PAGE_UPDATE_LANG_CONFIG,
      context: { lang: "fr_FR" },
    });
  });

  test("onCommand review asks every frame of the active tab; only the focused one acts", async () => {
    const harness = await loadBackgroundHarness();

    harness.onCommand(CMD_REVIEW_FT_ACTIVE_TAB);
    await flushPromises();

    // An empty option object sends to every frame, not only the top one.
    expect(harness.tabSendToActive).toHaveBeenCalledWith(
      { command: CMD_REVIEW_FT_ACTIVE_TAB, context: { source: "command" } },
      {},
    );
    // Starting a review changes no setting.
    expect(harness.settingsSet).not.toHaveBeenCalled();
  });

  test("Review disable messages validate IDs and broadcast only native preferences", async () => {
    const harness = await loadBackgroundHarness({
      reviewRuleOverrides: { englishThenThan: false },
    });
    const update = jest.spyOn(
      harness.module.BackgroundServiceWorker.prototype,
      "updatePresageConfig",
    );
    const sendResponse = jest.fn();
    for (const [ruleId, ok] of [
      ["englishRepeatedWords", true],
      ["reviewLocalAi", false],
      ["reviewSpelling", false],
      ["private sentence", false],
      [42, false],
    ] as const) {
      sendResponse.mockClear();
      harness.onMessage(
        { command: CMD_CONTENT_SCRIPT_DISABLE_REVIEW_RULE, context: { ruleId } },
        { tab: { id: 1 } } as chrome.runtime.MessageSender,
        sendResponse,
      );
      await flushPromises();
      await flushPromises();
      expect(sendResponse).toHaveBeenCalledWith({ ok });
    }
    expect(harness.settingsSet).toHaveBeenCalledWith("reviewRuleOverrides", {
      englishThenThan: false,
      englishRepeatedWords: false,
    });
    expect(update).toHaveBeenCalledTimes(1);
  });

  test("onMessage add to dictionary appends once and broadcasts the updated config", async () => {
    const harness = await loadBackgroundHarness({ userDictionaryList: ["Existing"] });
    const updateSpy = jest.spyOn(
      harness.module.BackgroundServiceWorker.prototype,
      "updatePresageConfig",
    );
    const sendResponse = jest.fn();
    const send = async (word: unknown) => {
      sendResponse.mockClear();
      harness.onMessage(
        { command: CMD_CONTENT_SCRIPT_ADD_TO_DICTIONARY, context: { word } },
        { tab: { id: 1 } } as chrome.runtime.MessageSender,
        sendResponse,
      );
      await flushPromises();
      await flushPromises();
    };

    await send("teh");
    expect(sendResponse).toHaveBeenCalledWith({ ok: true });
    expect(harness.settingsSet).toHaveBeenCalledWith("userDictionaryList", ["Existing", "teh"]);
    expect(updateSpy).toHaveBeenCalledTimes(1);

    // Already present (case-insensitively): nothing is written twice.
    harness.settingsSet.mockClear();
    await send("EXISTING");
    expect(sendResponse).toHaveBeenCalledWith({ ok: true });
    expect(harness.settingsSet).not.toHaveBeenCalled();

    // Not a single word: refused, nothing stored.
    await send("two words");
    expect(sendResponse).toHaveBeenCalledWith({ ok: false });
    await send(42);
    expect(sendResponse).toHaveBeenCalledWith({ ok: false });
    expect(harness.settingsSet).not.toHaveBeenCalled();
  });

  test("onMessage review spelling looks words up locally and refuses malformed requests", async () => {
    const harness = await loadBackgroundHarness();
    const sendResponse = jest.fn();
    const send = async (context: unknown) => {
      sendResponse.mockClear();
      harness.onMessage(
        { command: CMD_CONTENT_SCRIPT_REVIEW_SPELLING, context },
        { tab: { id: 1 } } as chrome.runtime.MessageSender,
        sendResponse,
      );
      await flushPromises();
      await flushPromises();
    };
    backgroundHarnessMocks.predictionLookupSpelling.mockClear();

    await send({
      lang: "en_US",
      words: [
        { word: "wa", before: "Where " },
        { word: "it", before: "" },
      ],
    });
    expect(sendResponse).toHaveBeenCalledWith({ ok: true, results: [["was", "way"], null] });
    // Time-bounded, so typing predictions never wait long behind a review.
    expect(backgroundHarnessMocks.predictionLookupSpelling).toHaveBeenCalledWith(
      "en_US",
      [
        { word: "wa", before: "Where " },
        { word: "it", before: "" },
      ],
      { budgetMs: REVIEW_SPELLING_BUDGET_MS },
    );
    // Nothing is stored or predicted for typing along the way.
    expect(harness.settingsSet).not.toHaveBeenCalled();
    expect(backgroundHarnessMocks.predictionRun).not.toHaveBeenCalled();

    backgroundHarnessMocks.predictionLookupSpelling.mockRejectedValueOnce(
      new Error("resource failed"),
    );
    await send({ lang: "en_US", words: [{ word: "wa", before: "" }] });
    expect(sendResponse).toHaveBeenCalledWith({ ok: false, error: "resource-failed" });

    // Not plain words, too many, or no language: refused without a lookup.
    backgroundHarnessMocks.predictionLookupSpelling.mockClear();
    for (const context of [
      { lang: "en_US", words: [{ word: "two words", before: "" }] },
      { lang: "en_US", words: Array.from({ length: 101 }, () => ({ word: "a", before: "" })) },
      { lang: "../x", words: [{ word: "wa", before: "" }] },
      { lang: "en_US", words: [] },
      null,
    ]) {
      await send(context);
      expect(sendResponse).toHaveBeenCalledWith({ ok: false });
    }
    expect(backgroundHarnessMocks.predictionLookupSpelling).not.toHaveBeenCalled();

    // A language without a dictionary engine.
    backgroundHarnessMocks.predictionLookupSpelling.mockImplementationOnce(async () => null);
    await send({ lang: "xx_XX", words: [{ word: "wa", before: "" }] });
    expect(sendResponse).toHaveBeenCalledWith({ ok: false });
  });

  test("onMessage review engine runs Review detection for the sender and refuses malformed requests", async () => {
    const harness = await loadBackgroundHarness();
    const sendResponse = jest.fn();
    const send = async (context: unknown, sender = { tab: { id: 1 } }) => {
      sendResponse.mockClear();
      // Answered asynchronously: the channel stays open.
      expect(
        harness.onMessage(
          { command: CMD_CONTENT_SCRIPT_REVIEW_ENGINE, context },
          sender as chrome.runtime.MessageSender,
          sendResponse,
        ),
      ).toBe(true);
      await flushPromises();
      await flushPromises();
      return sendResponse.mock.calls[0]?.[0] as { ok: boolean; value?: unknown; error?: string };
    };
    const text = "teh cat";
    const response = await send({
      op: "scan",
      session: "s1",
      id: 1,
      request: {
        snapshot: { id: "g1", text, scope: { start: 0, end: text.length }, protectedRanges: [] },
        options: {
          lang: "en_US",
          enabledRules: ["englishTypoWhitelistCorrection"],
          userDictionary: [],
          insertSpaceAfterAutocomplete: true,
        },
        cache: false,
        gaps: {},
        uiLanguage: "en",
      },
    });
    expect(response.ok).toBe(true);
    const { result, explanations } = response.value as {
      result: { diagnostics: Array<{ original: string; messageKey: string }> };
      explanations: Record<string, string>;
    };
    expect(result.diagnostics.map((d) => d.original)).toEqual(["teh"]);
    // The finding's explanation travels with it.
    expect(Object.keys(explanations)).toEqual([result.diagnostics[0].messageKey]);

    expect(await send({ op: "scan", session: "s1", id: 2, request: { snapshot: null } })).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await send(null)).toEqual({ ok: false, error: "invalid" });
    // Not from a tab: no session can be bound to it.
    expect((await send({ op: "release", session: "s1" }, {} as never)).ok).not.toBe(true);
    // Nothing is stored or predicted along the way.
    expect(harness.settingsSet).not.toHaveBeenCalled();
    expect(backgroundHarnessMocks.predictionRun).not.toHaveBeenCalled();
  });

  test("onCommand rotates active language for current site profile if it exists", async () => {
    const harness = await loadBackgroundHarness({
      [KEY_SITE_PROFILES]: {
        "example.com": {
          language: "en_US",
        },
      },
    });

    harness.onCommand(CMD_TOGGLE_FT_ACTIVE_LANG);
    await flushPromises();

    expect(harness.settingsSet).toHaveBeenCalledWith(
      KEY_SITE_PROFILES,
      expect.objectContaining({
        "example.com": expect.objectContaining({
          language: "fr_FR",
        }),
      }),
    );
    expect(harness.tabSendToTab).toHaveBeenCalledWith(1, 0, {
      command: CMD_BACKGROUND_PAGE_UPDATE_LANG_CONFIG,
      context: { lang: "fr_FR" },
    });
  });

  test("onCommand toggles global language if current site profile does not exist", async () => {
    const harness = await loadBackgroundHarness({
      [KEY_SITE_PROFILES]: {
        "other.com": {
          language: "en_US",
        },
      },
      language: "en_US",
    });

    harness.onCommand(CMD_TOGGLE_FT_ACTIVE_LANG);
    await flushPromises();

    expect(harness.settingsSet).toHaveBeenCalledWith(KEY_LANGUAGE, "fr_FR");
    expect(harness.tabSendToTab).toHaveBeenCalledWith(1, 0, {
      command: CMD_BACKGROUND_PAGE_UPDATE_LANG_CONFIG,
      context: { lang: "fr_FR" },
    });
  });

  test("onCommand uses a session-only lock for active auto-detect sessions", async () => {
    const harness = await loadBackgroundHarness({
      language: "auto_detect",
    });
    harness.cycleManualLockForScope.mockResolvedValueOnce({
      language: "fr_FR",
      source: "manual_lock",
      locked: true,
      tabId: 1,
      frameId: 0,
      domain: "example.com",
      updatedAt: Date.now(),
    });

    harness.onCommand(CMD_TOGGLE_FT_ACTIVE_LANG);
    await flushPromises();

    expect(harness.cycleManualLockForScope).toHaveBeenCalledWith({
      tabId: 1,
      frameId: undefined,
      runtimeGeneration: undefined,
      domainURL: "example.com",
    });
    expect(harness.settingsSet).not.toHaveBeenCalledWith(KEY_LANGUAGE, expect.anything());
    expect(harness.tabSendToTab).toHaveBeenCalledWith(1, 0, {
      command: CMD_BACKGROUND_PAGE_UPDATE_LANG_CONFIG,
      context: { lang: "fr_FR" },
    });
  });

  test("onCommand logs unsupported command", async () => {
    const harness = await loadBackgroundHarness();

    harness.onCommand("CMD_UNKNOWN");

    expect(harness.logError).toHaveBeenCalledWith("onCommand", "Unknown command: CMD_UNKNOWN");
  });

  test("onMessage handles content-script predict request with same language", async () => {
    const harness = await loadBackgroundHarness();
    const runPredictionSpy = jest
      .spyOn(harness.module.BackgroundServiceWorker.prototype, "runPrediction")
      .mockResolvedValue(undefined);

    const result = await predict(
      harness,
      {
        text: "hello",
        nextChar: "",
        afterCursorTokenSuffix: "",
        inputAction: "delete",
        lang: "en_US",
        suggestionId: 1,
        requestId: 9,
        runtimeGeneration: 2,
      },
      { tab: { id: 321 } as chrome.tabs.Tab, frameId: 7 },
    );

    expect(result).toBe(false);
    expect(runPredictionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "hello",
        nextChar: "",
        afterCursorTokenSuffix: "",
        inputAction: "delete",
        lang: "en_US",
        tabId: 321,
        frameId: 7,
      }),
      undefined,
    );
  });

  test("onMessage combines code casing suppression with site suggestion-count overrides", async () => {
    const harness = await loadBackgroundHarness({
      language: "en_US",
      [KEY_SITE_PROFILES]: { "example.com": { language: "en_US", numSuggestions: 4 } },
    });
    const runPrediction = jest
      .spyOn(harness.module.BackgroundServiceWorker.prototype, "runPrediction")
      .mockResolvedValue(undefined);
    const cases = [
      ["plain.example", undefined, undefined],
      ["example.com", undefined, { numSuggestions: 4 }],
      ["plain.example", true, { suppressAutoCapitalize: true }],
      ["example.com", true, { numSuggestions: 4, suppressAutoCapitalize: true }],
      ["plain.example", false, undefined],
      ["example.com", false, { numSuggestions: 4 }],
      ["plain.example", "true", undefined],
      ["example.com", 1, { numSuggestions: 4 }],
    ] as const;
    try {
      for (const [domain, suppressAutoCapitalize, expected] of cases) {
        runPrediction.mockClear();
        harness.getDomain.mockReturnValue(domain);
        const reply = await new Promise<unknown>((resolve) => {
          harness.onMessage(
            {
              command: CMD_CONTENT_SCRIPT_PREDICT_REQ,
              context: {
                text: "what . wa",
                nextChar: "",
                afterCursorTokenSuffix: "s",
                lang: "en_US",
                suggestionId: 1,
                requestId: 2,
                suppressAutoCapitalize,
              },
            },
            { tab: { id: 77, url: `https://${domain}` } as chrome.tabs.Tab, frameId: 3 },
            resolve,
          );
        });
        expect(reply).toEqual({ ok: true });
        expect(runPrediction).toHaveBeenCalledTimes(1);
        expect(runPrediction).toHaveBeenCalledWith(
          expect.objectContaining({
            text: "what . wa",
            afterCursorTokenSuffix: "s",
            tabId: 77,
            frameId: 3,
          }),
          expected,
        );
      }
    } finally {
      runPrediction.mockRestore();
    }
  });

  test("onMessage suppresses emoji shortcodes in code mode or per-request code context (#536)", async () => {
    const harness = await loadBackgroundHarness({
      language: "en_US",
      [KEY_SITE_PROFILES]: { "code.example": { language: "en_US", codeMode: true } },
    });
    const runPrediction = jest
      .spyOn(harness.module.BackgroundServiceWorker.prototype, "runPrediction")
      .mockResolvedValue(undefined);
    const cases = [
      ["plain.example", undefined, undefined],
      ["plain.example", true, { suppressEmojiShortcode: true }],
      ["code.example", undefined, { suppressEmojiShortcode: true }],
    ] as const;
    try {
      for (const [domain, suppressEmojiShortcode, expected] of cases) {
        runPrediction.mockClear();
        harness.getDomain.mockReturnValue(domain);
        const reply = await new Promise<unknown>((resolve) => {
          harness.onMessage(
            {
              command: CMD_CONTENT_SCRIPT_PREDICT_REQ,
              context: {
                text: ":ok",
                nextChar: "",
                lang: "en_US",
                suggestionId: 1,
                requestId: 2,
                suppressEmojiShortcode,
              },
            },
            { tab: { id: 77, url: `https://${domain}` } as chrome.tabs.Tab, frameId: 3 },
            resolve,
          );
        });
        expect(reply).toEqual({ ok: true });
        expect(runPrediction).toHaveBeenCalledWith(
          expect.objectContaining({ text: ":ok", tabId: 77, frameId: 3 }),
          expected,
        );
      }
    } finally {
      runPrediction.mockRestore();
    }
  });

  test("onMessage applies site profile language and suggestion count override", async () => {
    const harness = await loadBackgroundHarness({
      [KEY_SITE_PROFILES]: {
        "example.com": {
          language: "fr_FR",
          numSuggestions: 2,
          inline_suggestion: true,
        },
      },
    });
    const runPredictionSpy = jest.spyOn(
      harness.module.BackgroundServiceWorker.prototype,
      "runPrediction",
    );

    await predict(
      harness,
      {
        text: "bonjour",
        nextChar: "",
        lang: "fr_FR",
        suggestionId: 4,
        requestId: 5,
        runtimeGeneration: 3,
        traceId: "trace-fr-5",
      },
      {
        tab: { id: 77, url: "https://example.com/path" } as chrome.tabs.Tab,
        frameId: 3,
      },
    );

    expect(runPredictionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "bonjour",
        nextChar: "",
        lang: "fr_FR",
        tabId: 77,
        frameId: 3,
        suggestionId: 4,
        requestId: 5,
        runtimeGeneration: 3,
        traceId: "trace-fr-5",
      }),
      {
        numSuggestions: 2,
      },
    );
  });

  test("onMessage requests language update and still predicts when resolved language differs", async () => {
    const harness = await loadBackgroundHarness();
    harness.state[KEY_LANGUAGE] = "en_US";

    const runPredictionSpy = jest
      .spyOn(harness.module.BackgroundServiceWorker.prototype, "runPrediction")
      .mockResolvedValue(undefined);

    await predict(
      harness,
      {
        text: "hello",
        nextChar: "",
        lang: "fr_FR",
        suggestionId: 1,
        requestId: 1,
        runtimeGeneration: 5,
      },
      { tab: { id: 2 } as chrome.tabs.Tab, frameId: 0 },
    );

    expect(harness.tabSendToTab).toHaveBeenCalledWith(2, 0, {
      command: CMD_BACKGROUND_PAGE_UPDATE_LANG_CONFIG,
      context: { lang: "en_US" },
    });
    expect(runPredictionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "hello",
        nextChar: "",
        lang: "en_US",
        tabId: 2,
        frameId: 0,
        suggestionId: 1,
        requestId: 1,
        runtimeGeneration: 5,
      }),
      undefined,
    );
  });

  test("onMessage auto-detect branch updates language and predicts on first request", async () => {
    const harness = await loadBackgroundHarness({
      language: "auto_detect",
      enabled_languages: ["en_US", "fr_FR"],
    });
    const runPredictionSpy = jest
      .spyOn(harness.module.BackgroundServiceWorker.prototype, "runPrediction")
      .mockResolvedValue(undefined);

    await predict(
      harness,
      {
        text: "bonjour",
        nextChar: "",
        lang: "auto_detect",
        suggestionId: 1,
        requestId: 3,
        runtimeGeneration: 6,
      },
      { tab: { id: 111 } as chrome.tabs.Tab, frameId: 0 },
    );

    expect(harness.resolveAutoLanguage).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "bonjour",
        tabId: 111,
        frameId: 0,
        enabledLanguages: ["en_US", "fr_FR"],
      }),
    );
    expect(harness.tabSendToTab).toHaveBeenCalledWith(111, 0, {
      command: CMD_BACKGROUND_PAGE_UPDATE_LANG_CONFIG,
      context: { lang: "fr_FR" },
    });
    expect(runPredictionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "bonjour",
        nextChar: "",
        lang: "fr_FR",
        tabId: 111,
        frameId: 0,
        suggestionId: 1,
        requestId: 3,
        runtimeGeneration: 6,
      }),
      undefined,
    );
  });

  test("onMessage handles options page config change success and failure", async () => {
    const harness = await loadBackgroundHarness();
    const sendResponse = jest.fn();

    const ok = harness.onMessage(
      { command: CMD_OPTIONS_PAGE_CONFIG_CHANGE, context: {} },
      {} as chrome.runtime.MessageSender,
      sendResponse,
    );
    await flushPromises();
    expect(ok).toBe(true);
    expect(sendResponse).toHaveBeenCalledWith({ ok: true });

    const updateSpy = jest
      .spyOn(harness.module.BackgroundServiceWorker.prototype, "updatePresageConfig")
      .mockRejectedValueOnce(new Error("failed update"));
    sendResponse.mockClear();

    harness.onMessage(
      { command: CMD_OPTIONS_PAGE_CONFIG_CHANGE, context: {} },
      {} as chrome.runtime.MessageSender,
      sendResponse,
    );
    await flushPromises();

    expect(updateSpy).toHaveBeenCalled();
    expect(sendResponse).toHaveBeenCalledWith({ ok: false });
    expect(harness.logError).toHaveBeenCalledWith(
      "MessageRouter.CMD_OPTIONS_PAGE_CONFIG_CHANGE.config.message_update_runtime_config_failed",
      expect.any(Error),
    );
  });

  test("onMessage get config applies site profile language and inline overrides", async () => {
    const harness = await loadBackgroundHarness({
      [KEY_SITE_PROFILES]: {
        "example.com": {
          language: "fr_FR",
          inline_suggestion: true,
          preferNativeAutocomplete: false,
          codeMode: true,
        },
      },
      language: "en_US",
      inline_suggestion: false,
      preferNativeAutocomplete: true,
    });
    const sendResponse = jest.fn();

    harness.onMessage(
      { command: CMD_CONTENT_SCRIPT_GET_CONFIG, context: {} },
      { tab: { url: "https://example.com" } as chrome.tabs.Tab },
      sendResponse,
    );
    await flushPromises();

    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          lang: "fr_FR",
          inline_suggestion: true,
          preferNativeAutocomplete: false,
          codeMode: true,
          insertSpaceAfterAutocomplete: true,
          enabled: true,
        }),
      }),
    );
  });

  test("onMessage get config falls back to global profile for unmatched domain", async () => {
    const harness = await loadBackgroundHarness({
      [KEY_SITE_PROFILES]: {
        "example.com": {
          language: "fr_FR",
          inline_suggestion: true,
        },
      },
      language: "en_US",
      inline_suggestion: false,
      preferNativeAutocomplete: false,
    });
    const sendResponse = jest.fn();
    harness.getDomain.mockReturnValueOnce("other.example");

    harness.onMessage(
      { command: CMD_CONTENT_SCRIPT_GET_CONFIG, context: {} },
      { tab: { url: "https://other.example" } as chrome.tabs.Tab },
      sendResponse,
    );
    await flushPromises();

    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          lang: "en_US",
          inline_suggestion: false,
          preferNativeAutocomplete: false,
          codeMode: false,
          enabled: true,
        }),
      }),
    );
  });

  test("onMessage get config keeps domain enablement false even when profile exists", async () => {
    const harness = await loadBackgroundHarness({
      [KEY_SITE_PROFILES]: {
        "example.com": {
          language: "fr_FR",
          inline_suggestion: true,
        },
      },
    });
    const sendResponse = jest.fn();
    harness.isEnabledForDomain.mockResolvedValueOnce(false);

    harness.onMessage(
      { command: CMD_CONTENT_SCRIPT_GET_CONFIG, context: {} },
      { tab: { url: "https://example.com" } as chrome.tabs.Tab },
      sendResponse,
    );
    await flushPromises();

    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          lang: "fr_FR",
          enabled: false,
        }),
      }),
    );
  });

  test("onMessage resolves inherited origin domain for about:blank and blob pop-out windows", async () => {
    const harness = await loadBackgroundHarness({
      [KEY_SITE_PROFILES]: {
        "outlook.office.com": {
          language: "fr_FR",
          inline_suggestion: true,
        },
      },
    });
    harness.getDomain.mockImplementation((url: string) => urlHostname(url) ?? "");
    harness.isEnabledForDomain.mockImplementation(
      async (_settings: unknown, domain: string) => domain === "outlook.office.com",
    );

    const aboutBlankResponse = jest.fn();
    harness.onMessage(
      { command: CMD_CONTENT_SCRIPT_GET_CONFIG, context: {} },
      {
        tab: { id: 2, url: "about:blank" } as chrome.tabs.Tab,
        origin: "https://outlook.office.com",
        frameId: 0,
      },
      aboutBlankResponse,
    );
    await flushPromises();
    expect(aboutBlankResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          enabled: true,
          lang: "fr_FR",
          inline_suggestion: true,
        }),
      }),
    );

    const blobResponse = jest.fn();
    harness.onMessage(
      { command: CMD_CONTENT_SCRIPT_GET_CONFIG, context: {} },
      {
        tab: { id: 3, url: "blob:https://outlook.office.com/1234-5678" } as chrome.tabs.Tab,
        frameId: 0,
      },
      blobResponse,
    );
    await flushPromises();
    expect(blobResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          enabled: true,
          lang: "fr_FR",
        }),
      }),
    );

    // Predictions from an about:blank pop-out also apply the inherited site profile.
    await predict(
      harness,
      { text: "bon", nextChar: "", lang: "en_US", suggestionId: 1, requestId: 1 },
      {
        tab: { id: 2, url: "about:blank" } as chrome.tabs.Tab,
        origin: "https://outlook.office.com",
        frameId: 0,
      },
    );
    expect(harness.predictionRun.mock.calls.at(-1)?.[2]).toBe("fr_FR");

    // Opaque about:blank windows do not inherit a domain; normal pages still prefer tab URL.
    const opaqueResponse = jest.fn();
    harness.onMessage(
      { command: CMD_CONTENT_SCRIPT_GET_CONFIG, context: {} },
      {
        tab: { id: 4, url: "about:blank" } as chrome.tabs.Tab,
        origin: "null",
        frameId: 0,
      },
      opaqueResponse,
    );
    await flushPromises();
    expect(opaqueResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          enabled: false,
          lang: "en_US",
        }),
      }),
    );

    const crossOriginFrameResponse = jest.fn();
    harness.onMessage(
      { command: CMD_CONTENT_SCRIPT_GET_CONFIG, context: {} },
      {
        tab: { id: 5, url: "https://other.example/page" } as chrome.tabs.Tab,
        origin: "https://outlook.office.com",
        frameId: 1,
      },
      crossOriginFrameResponse,
    );
    await flushPromises();
    expect(crossOriginFrameResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          enabled: false,
          lang: "en_US",
        }),
      }),
    );
  });

  test("onMessage handles get config request and unsupported commands", async () => {
    const harness = await loadBackgroundHarness();
    const sendResponse = jest.fn();
    const getConfigSpy = jest
      .spyOn(harness.module.BackgroundServiceWorker.prototype, "getBackgroundPageSetConfigMsg")
      .mockResolvedValue({
        command: CMD_BACKGROUND_PAGE_SET_CONFIG,
        context: { enabled: false, lang: "en_US" },
      } as never);
    harness.isEnabledForDomain.mockResolvedValueOnce(false);

    const handled = harness.onMessage(
      { command: CMD_CONTENT_SCRIPT_GET_CONFIG, context: {} },
      { tab: { url: "https://example.com" } as chrome.tabs.Tab },
      sendResponse,
    );
    await flushPromises();

    expect(handled).toBe(true);
    expect(harness.getDomain).toHaveBeenCalledWith("https://example.com");
    expect(getConfigSpy).toHaveBeenCalledWith("example.com");
    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({ enabled: false }),
      }),
    );

    const unknown = harness.onMessage(
      { command: "UNKNOWN", context: {} },
      {} as chrome.runtime.MessageSender,
      jest.fn(),
    );
    expect(unknown).toBe(false);
    expect(harness.logError).toHaveBeenCalledWith("onMessage", "Unknown command: UNKNOWN");

    const unrouted = harness.onMessage(
      { command: "CMD_POPUP_PAGE_ENABLE", context: {} },
      {} as chrome.runtime.MessageSender,
      jest.fn(),
    );
    expect(unrouted).toBe(false);
    expect(harness.logError).toHaveBeenCalledWith(
      "onMessage",
      "Unknown command: CMD_POPUP_PAGE_ENABLE",
    );
  });

  test("onMessage returns active auto language session status", async () => {
    const harness = await loadBackgroundHarness();
    harness.getRecentSessionStatusForScope.mockResolvedValueOnce({
      language: "de_DE",
      source: "manual_lock",
      locked: true,
      tabId: 9,
      frameId: 0,
      domain: "docs.example",
      updatedAt: Date.now(),
    });
    const sendResponse = jest.fn();

    harness.onMessage(
      { command: CMD_GET_AUTO_LANGUAGE_STATUS, context: {} },
      {} as chrome.runtime.MessageSender,
      sendResponse,
    );
    await flushPromises();

    expect(harness.getLastActiveWebsiteTabContext).toHaveBeenCalled();
    expect(harness.getRecentSessionStatusForScope).toHaveBeenCalledWith({
      tabId: 9,
      frameId: undefined,
      runtimeGeneration: undefined,
      domainURL: "docs.example",
    });
    expect(sendResponse).toHaveBeenCalledWith({
      status: expect.objectContaining({
        language: "de_DE",
        locked: true,
      }),
    });
  });

  test("onMessage returns null auto language status when no website tab context exists", async () => {
    const harness = await loadBackgroundHarness();
    harness.getLastActiveWebsiteTabContext.mockResolvedValueOnce(undefined);
    const sendResponse = jest.fn();

    harness.onMessage(
      { command: CMD_GET_AUTO_LANGUAGE_STATUS, context: {} },
      {} as chrome.runtime.MessageSender,
      sendResponse,
    );
    await flushPromises();

    expect(sendResponse).toHaveBeenCalledWith({ status: null });
    expect(harness.getRecentSessionStatusForScope).not.toHaveBeenCalled();
  });

  test("onMessage records live runtime status for the sender frame", async () => {
    const harness = await loadBackgroundHarness();
    const sendResponse = jest.fn();

    harness.onMessage(
      {
        command: CMD_CONTENT_SCRIPT_REPORT_RUNTIME_STATUS,
        context: {
          runtimeGeneration: 4,
          domainURL: "iframe.example",
        },
      },
      { tab: { id: 42 } as chrome.tabs.Tab, frameId: 7 },
      sendResponse,
    );
    await flushPromises();

    expect(harness.reportRuntimeActivity).toHaveBeenCalledWith({
      tabId: 42,
      frameId: 7,
      runtimeGeneration: 4,
      domainURL: "iframe.example",
    });
    expect(sendResponse).toHaveBeenCalledWith({ ok: true });
  });

  test("onMessage handles productivity usage + popup stats commands", async () => {
    const harness = await loadBackgroundHarness();
    const statsModule =
      await import("../src/core/application/productivityStats/ProductivityStatsService");
    const recordSpy = jest
      .spyOn(statsModule.ProductivityStatsService.prototype, "recordUsageEvent")
      .mockResolvedValue(undefined);
    const getSpy = jest
      .spyOn(statsModule.ProductivityStatsService.prototype, "getDashboardStats")
      .mockResolvedValue({
        today: {
          acceptedSuggestions: 1,
          charactersSaved: 4,
          estimatedMinutesSaved: 0.1,
        },
        last7Days: {
          acceptedSuggestions: 1,
          charactersSaved: 4,
          estimatedMinutesSaved: 0.1,
        },
        lifetime: {
          acceptedSuggestions: 1,
          charactersSaved: 4,
          estimatedMinutesSaved: 0.1,
        },
        lifetimeEvents: {
          suggestionsShown: 1,
          snippetsExpanded: 1,
          charsInsertedFromSnippet: 9,
          charsTypedForTrigger: 3,
        },
        last7DaysEvents: {
          suggestionsShown: 1,
          snippetsExpanded: 1,
          charsInsertedFromSnippet: 9,
          charsTypedForTrigger: 3,
        },
        last7DaysTrend: [
          {
            dateKey: "2026-02-09",
            acceptedSuggestions: 0,
            charactersSaved: 0,
            estimatedMinutesSaved: 0,
          },
          {
            dateKey: "2026-02-10",
            acceptedSuggestions: 1,
            charactersSaved: 4,
            estimatedMinutesSaved: 0.1,
          },
        ],
        perLanguageLifetime: [],
        perLanguageLast7Days: [],
        topSnippets: [],
        weekOverWeekDeltaPct: null,
        milestoneProgress: {
          previousMilestoneHours: 0,
          nextMilestoneHours: 1,
          progressPct: 10,
          lifetimeHoursSaved: 0.1,
        },
        weeklyRecap: {
          weekKey: "2026-02-02",
          acceptedSuggestions: 1,
          charactersSaved: 4,
          estimatedMinutesSaved: 0.1,
          topSnippet: null,
          milestonesCrossedHours: [],
          equivalentTasks: 0,
        },
        shouldShowWeeklyRecap: false,
        donationPrompt: null,
      });
    const ackWeekSpy = jest
      .spyOn(statsModule.ProductivityStatsService.prototype, "acknowledgeWeeklyRecap")
      .mockResolvedValue(undefined);
    const ackMilestoneSpy = jest
      .spyOn(statsModule.ProductivityStatsService.prototype, "handleDonationPromptAction")
      .mockResolvedValue(undefined);
    const resetSpy = jest
      .spyOn(statsModule.ProductivityStatsService.prototype, "resetStats")
      .mockResolvedValue(undefined);

    const usageResponse = jest.fn();
    const usageHandled = harness.onMessage(
      {
        command: CMD_CONTENT_SCRIPT_USAGE_EVENT,
        context: {
          eventType: "suggestion_accepted",
          triggerText: "brb",
          typedTextLength: 3,
          insertedTextLength: 9,
          language: "en_US",
        },
      },
      {} as chrome.runtime.MessageSender,
      usageResponse,
    );
    await flushPromises();
    expect(usageHandled).toBe(true);
    expect(recordSpy).toHaveBeenCalled();
    expect(usageResponse).toHaveBeenCalledWith({ ok: true });

    const popupResponse = jest.fn();
    const popupHandled = harness.onMessage(
      {
        command: CMD_POPUP_GET_PRODUCTIVITY_STATS,
        context: {},
      },
      {} as chrome.runtime.MessageSender,
      popupResponse,
    );
    await flushPromises();
    expect(popupHandled).toBe(true);
    expect(getSpy).toHaveBeenCalled();
    expect(popupResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        lifetime: expect.objectContaining({
          acceptedSuggestions: 1,
        }),
      }),
    );

    const ackWeekResponse = jest.fn();
    harness.onMessage(
      {
        command: CMD_POPUP_ACK_WEEKLY_RECAP,
        context: { weekKey: "2026-02-02" },
      },
      {} as chrome.runtime.MessageSender,
      ackWeekResponse,
    );
    await flushPromises();
    expect(ackWeekSpy).toHaveBeenCalledWith("2026-02-02");
    expect(ackWeekResponse).toHaveBeenCalledWith({ ok: true });

    const ackMilestoneResponse = jest.fn();
    harness.onMessage(
      {
        command: CMD_POPUP_ACK_DONATION_MILESTONE,
        context: {
          promptId: "milestone_1",
          action: "support_clicked",
          milestoneHours: 1,
        },
      },
      {} as chrome.runtime.MessageSender,
      ackMilestoneResponse,
    );
    await flushPromises();
    expect(ackMilestoneSpy).toHaveBeenCalledWith("milestone_1", "support_clicked", 1);
    expect(ackMilestoneResponse).toHaveBeenCalledWith({ ok: true });

    const resetResponse = jest.fn();
    harness.onMessage(
      {
        command: CMD_OPTIONS_RESET_PRODUCTIVITY_STATS,
        context: {},
      },
      {} as chrome.runtime.MessageSender,
      resetResponse,
    );
    await flushPromises();
    expect(resetSpy).toHaveBeenCalled();
    expect(resetResponse).toHaveBeenCalledWith({ ok: true });
  });

  test("routes personalization acceptance, reversal, and clear commands", async () => {
    const harness = await loadBackgroundHarness();
    const sendResponse = jest.fn();
    const acceptance = {
      eventType: "suggestion_accepted",
      eventId: "accept-1",
      suggestion: "hello",
      triggerText: "hel",
      language: "en_US",
    };

    harness.onMessage(
      { command: CMD_CONTENT_SCRIPT_PERSONALIZATION_EVENT, context: acceptance },
      { tab: { id: 1 } as chrome.tabs.Tab, frameId: 0 },
      sendResponse,
    );
    await flushPromises();
    expect(harness.personalizationHandleEvent).toHaveBeenCalledWith(acceptance);
    expect(sendResponse).toHaveBeenCalledWith({ ok: true });

    const reversal = { eventType: "suggestion_reverted", eventId: "accept-1" };
    harness.onMessage(
      { command: CMD_CONTENT_SCRIPT_PERSONALIZATION_EVENT, context: reversal },
      { tab: { id: 1 } as chrome.tabs.Tab, frameId: 0 },
      sendResponse,
    );
    await flushPromises();
    expect(harness.personalizationHandleEvent).toHaveBeenCalledWith(reversal);

    harness.onMessage(
      { command: CMD_OPTIONS_CLEAR_PERSONALIZATION, context: {} },
      {} as chrome.runtime.MessageSender,
      sendResponse,
    );
    await flushPromises();
    expect(harness.personalizationClear).toHaveBeenCalledTimes(1);

    harness.personalizationListWords.mockResolvedValueOnce([
      {
        language: "en_US",
        normalizedWord: "hello",
        display: "hello",
        effectiveScore: 2,
        updatedAtMs: 1_000,
        promoted: true,
      },
    ]);
    sendResponse.mockClear();
    harness.onMessage(
      { command: CMD_OPTIONS_GET_PERSONALIZATION_WORDS, context: {} },
      {} as chrome.runtime.MessageSender,
      sendResponse,
    );
    await flushPromises();
    expect(harness.personalizationListWords).toHaveBeenCalledTimes(1);
    expect(sendResponse).toHaveBeenCalledWith({
      ok: true,
      words: [
        expect.objectContaining({
          language: "en_US",
          normalizedWord: "hello",
          promoted: true,
        }),
      ],
    });

    sendResponse.mockClear();
    harness.onMessage(
      {
        command: CMD_OPTIONS_REMOVE_PERSONALIZATION_WORD,
        context: { language: "en_US", normalizedWord: "hello" },
      },
      {} as chrome.runtime.MessageSender,
      sendResponse,
    );
    await flushPromises();
    expect(harness.personalizationRemoveWord).toHaveBeenCalledWith("en_US", "hello");
    expect(sendResponse).toHaveBeenCalledWith({ ok: true, removed: true });
  });

  // ---------------------------------------------------------------------------
  // Performance regression tests
  // ---------------------------------------------------------------------------

  test.each([
    [["hello"], 1],
    [[], 7],
  ])(
    "prediction response %p is sent via sendMessage directly without a chrome.tabs.get pre-flight",
    async (predictions, runtimeGeneration) => {
      // Regression guard: before this fix, BackgroundServiceWorker.runPrediction
      // called chrome.tabs.get before every sendMessage, adding ~5–10 ms IPC
      // latency.  The method must now call sendMessage directly.
      const harness = await loadBackgroundHarness();
      harness.predictionRun.mockResolvedValueOnce({ predictions });

      const tabsGetSpy = jest.spyOn(harness.chromeMock.tabs, "get");
      jest.spyOn(harness.chromeMock.tabs, "sendMessage").mockResolvedValue(undefined);

      // Mock updatePresageConfig so ensureRuntimeConfigReady resolves immediately
      // without needing the full settings / Presage initialisation path.
      jest
        .spyOn(harness.module.BackgroundServiceWorker.prototype, "updatePresageConfig")
        .mockResolvedValue(undefined);

      // Route through onMessage (same path as a real content-script keystroke).
      // We deliberately do NOT mock runPrediction so the real dispatch code runs.
      await predict(
        harness,
        {
          text: "hello",
          nextChar: "",
          lang: "en_US",
          suggestionId: 1,
          requestId: 1,
          runtimeGeneration,
        },
        { tab: { id: 42 } as chrome.tabs.Tab, frameId: 0 },
      );

      // Response dispatched directly via sendMessage.
      expect(harness.chromeMock.tabs.sendMessage).toHaveBeenCalledWith(
        42,
        expect.objectContaining({
          command: CMD_BACKGROUND_PAGE_PREDICT_RESP,
          context: expect.objectContaining({ predictions, runtimeGeneration }),
        }),
        { frameId: 0 },
      );
      // No pre-flight tab existence check.
      expect(tabsGetSpy).not.toHaveBeenCalled();
    },
  );

  test("domain settings cache is invalidated after CMD_OPTIONS_PAGE_CONFIG_CHANGE so next prediction sees fresh settings", async () => {
    // Regression guard: MessageRouter must call domainSettingsCache.invalidate()
    // after a settings change so the very next prediction request reads fresh
    // values instead of returning a stale cache hit.
    const harness = await loadBackgroundHarness({ language: "en_US" });

    const runPredictionSpy = jest
      .spyOn(harness.module.BackgroundServiceWorker.prototype, "runPrediction")
      .mockResolvedValue(undefined);

    const sender = {
      tab: { id: 1, url: "https://example.com/path" } as chrome.tabs.Tab,
      frameId: 0,
    };
    const predictCtx = {
      text: "hello",
      nextChar: "",
      lang: "en_US",
      suggestionId: 1,
      requestId: 1,
      runtimeGeneration: 1,
    };

    // First prediction — populates the cache with en_US.
    await predict(harness, predictCtx, sender);

    // Language changes in settings while the cache still holds en_US.
    harness.state.language = "fr_FR";

    // A prediction while the new config is broadcast must also read fr_FR.
    let langDuringBroadcast: unknown;
    harness.tabSendToAll.mockImplementation(async () => {
      await predict(harness, { ...predictCtx, requestId: 3 }, sender);
      langDuringBroadcast = (runPredictionSpy.mock.lastCall?.[0] as { lang: string } | undefined)
        ?.lang;
    });

    // Trigger config change — this must flush the domain settings cache.
    harness.onMessage(
      { command: CMD_OPTIONS_PAGE_CONFIG_CHANGE, context: {} },
      {} as chrome.runtime.MessageSender,
      jest.fn(),
    );
    await flushPromises();

    // Second prediction after the cache was invalidated.
    await predict(harness, { ...predictCtx, requestId: 2 }, sender);

    // The language forwarded to runPrediction must reflect the updated state.
    expect(runPredictionSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ lang: "fr_FR" }),
      undefined,
    );
    expect(langDuringBroadcast).toBe("fr_FR");
  });

  test("the language toggle reaches the next prediction inside the cache TTL", async () => {
    const harness = await loadBackgroundHarness({ language: "en_US" });
    const runPredictionSpy = jest
      .spyOn(harness.module.BackgroundServiceWorker.prototype, "runPrediction")
      .mockResolvedValue(undefined);
    const sender = {
      tab: { id: 1, url: "https://example.com/path" } as chrome.tabs.Tab,
      frameId: 0,
    };
    const predictCtx = {
      text: "hello",
      nextChar: "",
      lang: "en_US",
      suggestionId: 1,
      requestId: 1,
      runtimeGeneration: 1,
    };

    await predict(harness, predictCtx, sender);
    harness.onCommand(CMD_TOGGLE_FT_ACTIVE_LANG);
    await flushPromises();
    await predict(harness, { ...predictCtx, lang: "fr_FR", requestId: 2 }, sender);

    expect(runPredictionSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ lang: "fr_FR" }),
      undefined,
    );
  });

  test("onMessage resolves closed :shortcode: emoji only when enabled and outside code mode (#541)", async () => {
    const harness = await loadBackgroundHarness({
      [KEY_EMOJI_SUGGESTIONS]: true,
      [KEY_SITE_PROFILES]: {
        "code.example": { language: "en_US", codeMode: true },
      },
    });
    const send = async (query: string, domain = "plain.example") => {
      harness.getDomain.mockReturnValue(domain);
      const sendResponse = jest.fn();
      expect(
        harness.onMessage(
          { command: CMD_CONTENT_SCRIPT_RESOLVE_EMOJI_SHORTCODE, context: { query } },
          {
            tab: { id: 1, url: `https://${domain}/post` },
            frameId: 0,
          } as chrome.runtime.MessageSender,
          sendResponse,
        ),
      ).toBe(true);
      await flushPromises();
      await flushPromises();
      return sendResponse.mock.calls[0]?.[0] as { emoji: string | null };
    };

    expect(await send("joy")).toEqual({ emoji: "😂" });
    expect(await send("fi")).toEqual({ emoji: null });
    expect(await send("joy", "code.example")).toEqual({ emoji: null });

    harness.state[KEY_EMOJI_SUGGESTIONS] = false;
    expect(await send("joy")).toEqual({ emoji: null });
  });
});

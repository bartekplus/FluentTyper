import { jest, mock } from "bun:test";
import {
  CMD_CONTENT_SCRIPT_GET_CONFIG,
  CMD_CONTENT_SCRIPT_REPORT_RUNTIME_STATUS,
  CMD_BACKGROUND_PAGE_PREDICT_RESP,
  CMD_BACKGROUND_PAGE_SET_CONFIG,
  CMD_BACKGROUND_PAGE_UPDATE_LANG_CONFIG,
  CMD_POPUP_PAGE_DISABLE,
  CMD_POPUP_PAGE_ENABLE,
  CMD_STATUS_COMMAND,
  CMD_REVIEW_FT_ACTIVE_TAB,
  CMD_TOGGLE_FT_ACTIVE_TAB,
  CMD_TRIGGER_FT_ACTIVE_TAB,
} from "../src/core/domain/constants";
import { ContentRuntimeController } from "../src/adapters/chrome/content-script/ContentRuntimeController";
import { reviewRuleIds } from "../src/core/domain/grammar/review/reviewCatalog";
import {
  EARLY_TAB_ACCEPT_MESSAGE_TYPE,
  EARLY_TAB_ACCEPT_REQUEST_EVENT,
} from "../src/adapters/chrome/content-script/suggestions/EarlyTabAcceptBridgeProtocol";
import {
  HOST_EDITOR_ENABLED_ATTR,
  HOST_EDITOR_ENABLED_EVENT,
} from "../src/adapters/chrome/content-script/suggestions/HostEditorBridgeProtocol";

type SuggestionLike = {
  queryAndAttachHelper: jest.Mock;
  detachAllHelpers: jest.Mock;
  removeHelpersNotInDocument: jest.Mock;
  updateLangConfig: jest.Mock;
  triggerActiveSuggestion: jest.Mock;
  fulfillPrediction: jest.Mock;
  handleEarlyTabAcceptRequest: jest.Mock;
  autocompleteSeparator?: RegExp;
  options?: {
    autocompleteOnEnter?: boolean;
    emojiSuggestions?: boolean;
    enabledGrammarRules?: string[];
    grammarProposalRules?: string[];
    getPrediction?: (context: Record<string, unknown>) => void;
  };
};

type DomObserverLike = {
  attach: jest.Mock;
  disconnect: jest.Mock;
  setNode: jest.Mock;
  getNode: jest.Mock;
};

type LoadedContentScript = {
  fluentTyper: {
    enabled: boolean;
    config: Record<string, unknown>;
    suggestionManager: SuggestionLike | null;
    handleGetPrediction: (context: Record<string, unknown>) => void;
    messageHandler: (
      message: { command: string; context?: Record<string, unknown> } | null,
      sendResponse?: (response: unknown) => void,
    ) => void;
    watchDog: () => void;
    setConfig: (config: Record<string, unknown>) => void;
    getConfig: () => void;
    enable: () => void;
    disable: () => void;
    restart: () => void;
    destroy: () => void;
  };
  suggestionInstances: SuggestionLike[];
  domObserverInstances: DomObserverLike[];
  checkLastError: jest.Mock;
  sendMessage: jest.Mock;
};

let importNonce = 0;

function freshModulePath(path: string): string {
  importNonce += 1;
  return `${path}?bun_test_nonce_content_behavior=${importNonce}`;
}

function defaultConfig(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    autocomplete: true,
    autocompleteOnEnter: true,
    autocompleteOnTab: true,
    horizontalSuggestions: false,
    insertSpaceAfterAutocomplete: true,
    lang: "en_US",
    selectByDigit: true,
    minWordLengthToPredict: 1,
    showSuggestionFooter: true,
    inline_suggestion: false,
    preferNativeAutocomplete: true,
    codeMode: false,
    enabledGrammarRules: [],
    userDictionaryList: [],
    themeConfig: undefined,
    ...overrides,
  };
}

const behaviorHarness = {
  fluentTyperInstances: [] as LoadedContentScript["fluentTyper"][],
  suggestionInstances: [] as SuggestionLike[],
  domObserverInstances: [] as DomObserverLike[],
  checkLastError: jest.fn(),
  sendMessage: jest.fn(),
};

mock.module("../src/core/application/transport-utils", () => ({
  checkLastError: (...args: []) => behaviorHarness.checkLastError(...args),
}));

mock.module("../src/core/application/dom-utils", () => ({
  isInDocument: (element: Element) => {
    let root = element.getRootNode();
    while (root !== document && "host" in root) {
      root = (root as ShadowRoot).host.getRootNode();
    }
    return root === document;
  },
  getDeepActiveElement: (doc: Document) => doc.activeElement,
}));

mock.module("../src/adapters/chrome/content-script/suggestions/SuggestionManagerRuntime", () => ({
  SuggestionManagerRuntime: jest.fn().mockImplementation((options: SuggestionLike["options"]) => {
    const instance: SuggestionLike = {
      options,
      queryAndAttachHelper: jest.fn(() => false),
      detachAllHelpers: jest.fn(),
      removeHelpersNotInDocument: jest.fn(),
      updateLangConfig: jest.fn(),
      triggerActiveSuggestion: jest.fn(),
      fulfillPrediction: jest.fn(),
      handleEarlyTabAcceptRequest: jest.fn(() => false),
    };
    behaviorHarness.suggestionInstances.push(instance);
    return instance;
  }),
}));

mock.module("../src/adapters/chrome/content-script/DomObserver", () => ({
  DomObserver: jest.fn().mockImplementation((initialNode: unknown) => {
    let currentNode = initialNode as Node;
    const instance: DomObserverLike = {
      attach: jest.fn(),
      disconnect: jest.fn(),
      setNode: jest.fn((nextNode: unknown) => {
        currentNode = nextNode as Node;
      }),
      getNode: jest.fn(() => currentNode),
    };
    behaviorHarness.domObserverInstances.push(instance);
    return instance;
  }),
}));

// The runtime and host watcher behind the facade; only these tests reach them.
function processMutations(fluentTyper: object, mutations: MutationRecord[]): void {
  (
    fluentTyper as { runtimeController: { processMutations(mutations: MutationRecord[]): void } }
  ).runtimeController.processMutations(mutations);
}

function hostWatcher(fluentTyper: object): { hostName: string; checkHostName(): boolean } {
  return (fluentTyper as { hostChangeWatcher: { hostName: string; checkHostName(): boolean } })
    .hostChangeWatcher;
}

/** A prediction request as the coordinator sends it, through the runtime's callback. */
function requestPrediction(manager: SuggestionLike, context: Record<string, unknown>): void {
  manager.options!.getPrediction!({ traceId: "trace-1", traceStartedAtMs: Date.now(), ...context });
}

async function loadContentScript(configured = true): Promise<LoadedContentScript> {
  jest.clearAllMocks();
  behaviorHarness.suggestionInstances.length = 0;
  behaviorHarness.domObserverInstances.length = 0;
  behaviorHarness.checkLastError = jest.fn();
  behaviorHarness.sendMessage = jest.fn();

  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      onMessage: {
        addListener: jest.fn(),
        removeListener: jest.fn(),
      },
      sendMessage: behaviorHarness.sendMessage,
    },
  };
  (window as Window & { FluentTyper?: unknown }).FluentTyper = undefined;

  await import(freshModulePath("../src/adapters/chrome/content-script/content_script"));
  const fluentTyper = (window as Window & { FluentTyper?: LoadedContentScript["fluentTyper"] })
    .FluentTyper!;

  behaviorHarness.fluentTyperInstances.push(fluentTyper);
  if (configured) fluentTyper.setConfig(defaultConfig({ enabled: false }));

  return {
    fluentTyper,
    suggestionInstances: behaviorHarness.suggestionInstances,
    domObserverInstances: behaviorHarness.domObserverInstances,
    checkLastError: behaviorHarness.checkLastError,
    sendMessage: behaviorHarness.sendMessage,
  };
}

describe("content_script behavior", () => {
  afterEach(() => {
    for (const fluentTyper of behaviorHarness.fluentTyperInstances) {
      fluentTyper.destroy();
    }
    behaviorHarness.fluentTyperInstances.length = 0;
  });

  afterAll(() => {
    mock.restore();
  });

  test("enables and disables managers through state transitions", async () => {
    const { fluentTyper, suggestionInstances, domObserverInstances } = await loadContentScript();
    const domObserver = domObserverInstances[0];

    fluentTyper.enabled = true;
    expect(suggestionInstances).toHaveLength(1);
    expect(suggestionInstances[0].queryAndAttachHelper).toHaveBeenCalled();
    expect(domObserver.attach).toHaveBeenCalled();

    fluentTyper.enabled = false;
    expect(domObserver.disconnect).toHaveBeenCalled();
    expect(suggestionInstances[0].detachAllHelpers).toHaveBeenCalled();
  });

  test("reports live runtime status when the active content runtime starts", async () => {
    const { fluentTyper, sendMessage } = await loadContentScript();

    fluentTyper.enable();

    expect(sendMessage.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({
        command: CMD_CONTENT_SCRIPT_REPORT_RUNTIME_STATUS,
        context: expect.objectContaining({
          runtimeGeneration: 1,
          domainURL: window.location.hostname || undefined,
        }),
      }),
    );
  });

  test("consumes early Tab bridge requests when suggestion acceptance succeeds", async () => {
    const { fluentTyper, suggestionInstances } = await loadContentScript();

    fluentTyper.enabled = true;
    const suggestionManager = suggestionInstances[0];
    suggestionManager.handleEarlyTabAcceptRequest.mockReturnValue(true);

    const event = new window.MessageEvent("message", {
      source: window,
      data: {
        source: EARLY_TAB_ACCEPT_REQUEST_EVENT,
        type: EARLY_TAB_ACCEPT_MESSAGE_TYPE,
        entryId: "17",
      },
    });
    window.dispatchEvent(event);

    expect(suggestionManager.handleEarlyTabAcceptRequest).toHaveBeenCalledWith("17");
  });

  test("consumes early Tab bridge requests even when message source is not the page window", async () => {
    const { fluentTyper, suggestionInstances } = await loadContentScript();

    fluentTyper.enabled = true;
    const suggestionManager = suggestionInstances[0];
    suggestionManager.handleEarlyTabAcceptRequest.mockReturnValue(true);

    const channel = new MessageChannel();
    const event = new window.MessageEvent("message", {
      source: channel.port1,
      data: {
        source: EARLY_TAB_ACCEPT_REQUEST_EVENT,
        type: EARLY_TAB_ACCEPT_MESSAGE_TYPE,
        entryId: "23",
      },
    });
    window.dispatchEvent(event);

    expect(suggestionManager.handleEarlyTabAcceptRequest).toHaveBeenCalledWith("23");
  });

  test("handleGetPrediction sends request and matching response fulfills prediction", async () => {
    const { fluentTyper, suggestionInstances, sendMessage } = await loadContentScript();

    fluentTyper.enable();
    document.documentElement.lang = "fr-FR";
    const suggestionManager = suggestionInstances[0];

    requestPrediction(suggestionManager, {
      text: "hel",
      nextChar: "",
      suggestionId: 3,
      requestId: 10,
    });

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "CMD_CONTENT_SCRIPT_PREDICT_REQ",
        context: expect.objectContaining({
          suggestionId: 3,
          requestId: 10,
          lang: "en_US",
          documentLang: "fr-FR",
          traceId: expect.any(String),
          traceStartedAtMs: expect.any(Number),
        }),
      }),
    );
    const firstRequest = sendMessage.mock.calls.at(-1)?.[0] as
      { context?: { runtimeGeneration?: number } } | undefined;
    const runtimeGeneration = firstRequest?.context?.runtimeGeneration;
    expect(typeof runtimeGeneration).toBe("number");

    fluentTyper.messageHandler({
      command: CMD_BACKGROUND_PAGE_PREDICT_RESP,
      context: { suggestionId: 3, requestId: 10, runtimeGeneration, predictions: ["hello"] },
    });
    expect(suggestionManager.fulfillPrediction).toHaveBeenCalledWith(
      expect.objectContaining({ predictions: ["hello"] }),
    );

    suggestionManager.fulfillPrediction.mockClear();
    fluentTyper.messageHandler({
      command: CMD_BACKGROUND_PAGE_PREDICT_RESP,
      context: { suggestionId: 3, requestId: 11, runtimeGeneration, predictions: ["ignored"] },
    });
    expect(suggestionManager.fulfillPrediction).toHaveBeenCalledWith(
      expect.objectContaining({ suggestionId: 3, requestId: 11, predictions: ["ignored"] }),
    );
  });

  test("handleGetPrediction forwards inputAction metadata", async () => {
    const { fluentTyper, suggestionInstances, sendMessage } = await loadContentScript();
    fluentTyper.enable();
    document.documentElement.lang = "de";

    requestPrediction(suggestionInstances[0], {
      text: "Hello.",
      nextChar: "",
      afterCursorTokenSuffix: "world",
      inputAction: "delete",
      suggestionId: 3,
      requestId: 10,
    });

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "CMD_CONTENT_SCRIPT_PREDICT_REQ",
        context: expect.objectContaining({
          text: "Hello.",
          afterCursorTokenSuffix: "world",
          inputAction: "delete",
          suggestionId: 3,
          requestId: 10,
          documentLang: "de",
        }),
      }),
    );
  });

  test("matching response preserves reentrant prediction request created during fulfillPrediction", async () => {
    const { fluentTyper, suggestionInstances, sendMessage } = await loadContentScript();

    fluentTyper.enable();
    const suggestionManager = suggestionInstances[0];

    requestPrediction(suggestionManager, {
      text: "h",
      nextChar: "",
      suggestionId: 3,
      requestId: 1,
    });
    const firstRequest = sendMessage.mock.calls.at(-1)?.[0] as
      { context?: { runtimeGeneration?: number } } | undefined;
    const runtimeGeneration = firstRequest?.context?.runtimeGeneration;
    expect(typeof runtimeGeneration).toBe("number");

    sendMessage.mockClear();
    suggestionManager.fulfillPrediction.mockImplementationOnce(() => {
      requestPrediction(suggestionManager, {
        text: "H",
        nextChar: "",
        suggestionId: 3,
        requestId: 2,
      });
    });

    fluentTyper.messageHandler({
      command: CMD_BACKGROUND_PAGE_PREDICT_RESP,
      context: {
        suggestionId: 3,
        requestId: 1,
        runtimeGeneration,
        predictions: [],
      },
    });

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "CMD_CONTENT_SCRIPT_PREDICT_REQ",
        context: expect.objectContaining({
          suggestionId: 3,
          requestId: 2,
        }),
      }),
    );

    fluentTyper.messageHandler({
      command: CMD_BACKGROUND_PAGE_PREDICT_RESP,
      context: { suggestionId: 3, requestId: 2, runtimeGeneration, predictions: ["hello"] },
    });

    expect(suggestionManager.fulfillPrediction).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ suggestionId: 3, requestId: 2, predictions: ["hello"] }),
    );
  });

  test("drops stale prediction responses after runtime restart when generation changes", async () => {
    const { fluentTyper, suggestionInstances, sendMessage } = await loadContentScript();
    fluentTyper.enabled = true;

    const firstManager = suggestionInstances[0];
    requestPrediction(firstManager, {
      text: "old",
      nextChar: "",
      suggestionId: 1,
      requestId: 1,
    });
    const firstGeneration = (
      sendMessage.mock.calls.at(-1)?.[0] as { context?: { runtimeGeneration?: number } } | undefined
    )?.context?.runtimeGeneration;
    expect(typeof firstGeneration).toBe("number");

    fluentTyper.restart();
    await Bun.sleep(1);

    expect(suggestionInstances.length).toBeGreaterThanOrEqual(2);
    const restartedManager = suggestionInstances[suggestionInstances.length - 1];
    expect(restartedManager).not.toBe(firstManager);

    sendMessage.mockClear();
    requestPrediction(restartedManager, {
      text: "new",
      nextChar: "",
      suggestionId: 1,
      requestId: 1,
    });
    const currentGeneration = (
      sendMessage.mock.calls.at(-1)?.[0] as { context?: { runtimeGeneration?: number } } | undefined
    )?.context?.runtimeGeneration;
    expect(typeof currentGeneration).toBe("number");
    expect(currentGeneration).not.toBe(firstGeneration);

    restartedManager.fulfillPrediction.mockClear();
    fluentTyper.messageHandler({
      command: CMD_BACKGROUND_PAGE_PREDICT_RESP,
      context: {
        suggestionId: 1,
        requestId: 1,
        runtimeGeneration: firstGeneration,
        predictions: [],
      },
    });
    expect(restartedManager.fulfillPrediction).not.toHaveBeenCalled();

    fluentTyper.messageHandler({
      command: CMD_BACKGROUND_PAGE_PREDICT_RESP,
      context: {
        suggestionId: 1,
        requestId: 1,
        runtimeGeneration: currentGeneration,
        predictions: ["correct"],
      },
    });
    expect(restartedManager.fulfillPrediction).toHaveBeenCalledWith(
      expect.objectContaining({
        suggestionId: 1,
        requestId: 1,
        runtimeGeneration: currentGeneration,
        predictions: ["correct"],
      }),
    );
  });

  test("deduplicates rapid restart calls into a single disable-enable cycle", async () => {
    const { fluentTyper, suggestionInstances, domObserverInstances } = await loadContentScript();
    fluentTyper.enabled = true;

    const initialManager = suggestionInstances[0];
    const domObserver = domObserverInstances[0];
    initialManager.detachAllHelpers.mockClear();
    domObserver.disconnect.mockClear();
    domObserver.attach.mockClear();

    fluentTyper.restart();
    fluentTyper.restart();
    fluentTyper.restart();

    expect(initialManager.detachAllHelpers).toHaveBeenCalledTimes(1);
    expect(domObserver.disconnect).toHaveBeenCalledTimes(1);

    await Bun.sleep(1);

    expect(suggestionInstances).toHaveLength(2);
    const restartedManager = suggestionInstances[1];
    expect(restartedManager.queryAndAttachHelper).toHaveBeenCalledTimes(1);
    expect(restartedManager.triggerActiveSuggestion).toHaveBeenCalledTimes(1);
    expect(domObserver.attach).toHaveBeenCalledTimes(1);
  });

  test("setConfig applies theme and restarts when already enabled", async () => {
    const { fluentTyper, suggestionInstances } = await loadContentScript();

    fluentTyper.enabled = true;
    const initialManager = suggestionInstances[0];
    fluentTyper.setConfig(
      defaultConfig({
        enabled: true,
        themeConfig: {
          suggestionBgLight: "#ffffff",
          suggestionTextLight: "#000000",
          suggestionHighlightBgLight: "#dddddd",
          suggestionHighlightTextLight: "#111111",
          suggestionBorderLight: "#cccccc",
          suggestionBgDark: "#121212",
          suggestionTextDark: "#f4f4f4",
          suggestionHighlightBgDark: "#333333",
          suggestionHighlightTextDark: "#fafafa",
          suggestionBorderDark: "#555555",
          suggestionFontSize: "13px",
          suggestionPaddingVertical: "6px",
          suggestionPaddingHorizontal: "9px",
        },
      }),
    );

    const style = document.getElementById("fluent-typer-theme-overrides");
    expect(style).not.toBeNull();
    expect(style!.textContent).toContain("--suggestion-bg-light: #ffffff");
    expect(style!.textContent).toContain("--ft-theme-suggestion-text-dark: #f4f4f4");
    expect(initialManager.detachAllHelpers).toHaveBeenCalled();
  });

  test("code mode passes only code-safe grammar rules to the suggestion manager", async () => {
    const { fluentTyper, suggestionInstances } = await loadContentScript();
    const enabledGrammarRules = [
      "capitalizeSentenceStart",
      "commaPeriodSpacing",
      "autoBracketClose",
    ];

    fluentTyper.setConfig(defaultConfig({ enabledGrammarRules }));
    expect(suggestionInstances.at(-1)?.options?.enabledGrammarRules).toEqual(enabledGrammarRules);

    fluentTyper.setConfig(defaultConfig({ enabledGrammarRules, codeMode: true }));
    // The runtime restarts on a timer once it is already enabled.
    await Bun.sleep(1);
    expect(suggestionInstances.at(-1)?.options?.enabledGrammarRules).toEqual(["autoBracketClose"]);
  });

  test("emojiSuggestions reaches the suggestion manager only outside code mode (#536)", async () => {
    const { fluentTyper, suggestionInstances } = await loadContentScript();

    fluentTyper.setConfig(defaultConfig({ emojiSuggestions: true, codeMode: false }));
    expect(suggestionInstances.at(-1)?.options?.emojiSuggestions).toBe(true);

    fluentTyper.setConfig(defaultConfig({ emojiSuggestions: true, codeMode: true }));
    await Bun.sleep(1);
    expect(suggestionInstances.at(-1)?.options?.emojiSuggestions).toBe(false);
  });

  test("typing-time grammar proposals follow the Review switches and stay off in code mode", async () => {
    const { fluentTyper, suggestionInstances } = await loadContentScript();
    const proposalRules = () => suggestionInstances.at(-1)?.options?.grammarProposalRules;

    fluentTyper.setConfig(defaultConfig({ enabledGrammarRules: [] }));
    expect(proposalRules()).toEqual(reviewRuleIds({ codeMode: false }));

    const overrides = { englishCountability: false };
    fluentTyper.setConfig(defaultConfig({ reviewRuleOverrides: overrides }));
    await Bun.sleep(1);
    expect(proposalRules()).toEqual(reviewRuleIds({ codeMode: false, overrides }));
    expect(proposalRules()).not.toContain("englishCountability");

    fluentTyper.setConfig(defaultConfig({ liveGrammarProposals: false }));
    await Bun.sleep(1);
    expect(proposalRules()).toEqual([]);

    fluentTyper.setConfig(defaultConfig({ enabledGrammarRules: [], codeMode: true }));
    await Bun.sleep(1);
    expect(proposalRules()).toEqual([]);
  });

  test("review defaults stay independent of typing and leave optional style off", async () => {
    const { fluentTyper, suggestionInstances } = await loadContentScript();
    // The options the review controller reads when a review starts or rechecks.
    const reviewRules = () =>
      (
        fluentTyper as unknown as {
          runtimeController: {
            createReviewController(): { deps: { getOptions(): { enabledRules: string[] } } };
          };
        }
      ).runtimeController
        .createReviewController()
        .deps.getOptions().enabledRules;

    // Every rule off for typing ("Disable all"): typing gets none, Review keeps its own defaults.
    fluentTyper.setConfig(defaultConfig({ enabledGrammarRules: [] }));
    expect(suggestionInstances.at(-1)?.options?.enabledGrammarRules).toEqual([]);
    expect(reviewRules()).toEqual(reviewRuleIds({ codeMode: false }));
    expect(reviewRules()).toContain("styleRedundancy");
    expect(reviewRules()).not.toContain("styleLongSentence");
    expect(reviewRules()).toContain("duplicatePunctuationCollapse");

    fluentTyper.setConfig(
      defaultConfig({ enabledGrammarRules: ["capitalizeSentenceStart"], codeMode: true }),
    );
    expect(reviewRules()).toEqual([]);
  });

  test("messageHandler handles config/lang/toggle/trigger commands and status replies", async () => {
    const { fluentTyper } = await loadContentScript();
    fluentTyper.enable();
    const statusResponses: unknown[] = [];

    fluentTyper.messageHandler(
      {
        command: CMD_BACKGROUND_PAGE_SET_CONFIG,
        context: defaultConfig({ enabled: true }),
      },
      (response) => statusResponses.push(response),
    );
    expect(statusResponses[0]).toEqual({
      command: CMD_STATUS_COMMAND,
      context: { enabled: true },
    });
    const suggestionManager = fluentTyper.suggestionManager as SuggestionLike;

    fluentTyper.messageHandler(
      {
        command: CMD_BACKGROUND_PAGE_UPDATE_LANG_CONFIG,
        context: { lang: "fr_FR" },
      },
      (response) => statusResponses.push(response),
    );
    expect(suggestionManager.updateLangConfig).toHaveBeenCalledWith("fr_FR");

    fluentTyper.messageHandler({ command: CMD_POPUP_PAGE_DISABLE, context: {} }, (response) =>
      statusResponses.push(response),
    );
    fluentTyper.messageHandler({ command: CMD_POPUP_PAGE_ENABLE, context: {} }, (response) =>
      statusResponses.push(response),
    );
    fluentTyper.messageHandler({ command: CMD_TOGGLE_FT_ACTIVE_TAB, context: {} }, (response) =>
      statusResponses.push(response),
    );
    fluentTyper.messageHandler({ command: CMD_TRIGGER_FT_ACTIVE_TAB, context: {} }, (response) =>
      statusResponses.push(response),
    );

    expect(suggestionManager.triggerActiveSuggestion).toHaveBeenCalled();
    expect(
      statusResponses.every(
        (response) => (response as { command?: string }).command === CMD_STATUS_COMMAND,
      ),
    ).toBe(true);
  });

  test("messageHandler routes Review text with its source and replies with status", async () => {
    const review = jest
      .spyOn(ContentRuntimeController.prototype, "reviewActiveEditor")
      .mockImplementation(() => undefined);
    try {
      const { fluentTyper } = await loadContentScript();
      fluentTyper.enable();
      const responses: unknown[] = [];
      fluentTyper.messageHandler(
        { command: CMD_REVIEW_FT_ACTIVE_TAB, context: { source: "popup" } },
        (response) => responses.push(response),
      );
      fluentTyper.messageHandler(
        { command: CMD_REVIEW_FT_ACTIVE_TAB, context: { source: "command" } },
        (response) => responses.push(response),
      );
      // Anything but the popup is treated as the keyboard command.
      fluentTyper.messageHandler({ command: CMD_REVIEW_FT_ACTIVE_TAB, context: {} }, (response) =>
        responses.push(response),
      );
      expect(review.mock.calls).toEqual([["popup"], ["command"], ["command"]]);
      expect(
        responses.every(
          (response) => (response as { command?: string }).command === CMD_STATUS_COMMAND,
        ),
      ).toBe(true);
    } finally {
      review.mockRestore();
    }
  });

  test("Review text sent before the page's settings arrive runs once they enable it", async () => {
    const hasFocus = jest.spyOn(document, "hasFocus").mockReturnValue(true);
    try {
      const notice = () =>
        document.querySelector("[data-fluenttyper-review]")?.shadowRoot?.querySelector(".status")
          ?.textContent ?? null;
      const input = document.createElement("input");
      input.type = "password";
      document.body.append(input);
      input.focus();
      const review = { command: CMD_REVIEW_FT_ACTIVE_TAB, context: { source: "popup" } } as const;

      // The request lands while GET_CONFIG is still in flight.
      const { fluentTyper } = await loadContentScript(false);
      fluentTyper.messageHandler(review);
      expect(notice()).toBeNull();
      fluentTyper.setConfig(defaultConfig());
      expect(notice()).toContain("excluded from review");

      // Settings that leave FluentTyper off drop the request.
      fluentTyper.destroy();
      document.querySelector("[data-fluenttyper-review]")?.remove();
      const off = (await loadContentScript(false)).fluentTyper;
      off.messageHandler(review);
      off.messageHandler({
        command: CMD_BACKGROUND_PAGE_SET_CONFIG,
        context: defaultConfig({ enabled: false }),
      });
      off.enabled = true;
      expect(notice()).toBeNull();
    } finally {
      hasFocus.mockRestore();
    }
  });

  test("turning FluentTyper off dismisses a review notice; a settings restart keeps it", async () => {
    const { fluentTyper } = await loadContentScript();
    fluentTyper.enabled = true;
    const hasFocus = jest.spyOn(document, "hasFocus").mockReturnValue(true);
    try {
      const input = document.createElement("input");
      input.type = "password";
      document.body.append(input);
      input.focus();
      const notice = () =>
        document.querySelector("[data-fluenttyper-review]")?.shadowRoot?.querySelector(".status")
          ?.textContent ?? null;
      fluentTyper.messageHandler({
        command: CMD_REVIEW_FT_ACTIVE_TAB,
        context: { source: "command" },
      });
      expect(notice()).toContain("excluded from review");

      // A restart for a settings change leaves what the user is reading alone.
      fluentTyper.restart();
      expect(notice()).toContain("excluded from review");

      fluentTyper.enabled = false;
      expect(document.querySelector("[data-fluenttyper-review]")).toBeNull();
    } finally {
      hasFocus.mockRestore();
    }
  });

  test("same-language runtime update does not thrash suggestion manager", async () => {
    const { fluentTyper } = await loadContentScript();
    fluentTyper.enable();
    const suggestionManager = fluentTyper.suggestionManager as SuggestionLike;

    fluentTyper.messageHandler({
      command: CMD_BACKGROUND_PAGE_UPDATE_LANG_CONFIG,
      context: { lang: "en_US" },
    });

    expect(suggestionManager.updateLangConfig).not.toHaveBeenCalled();
  });

  test("processMutations reattaches helpers for added and attribute-target elements", async () => {
    const { fluentTyper, suggestionInstances, domObserverInstances } = await loadContentScript();
    fluentTyper.enable();
    const domObserver = domObserverInstances[0];

    const addedElement = document.createElement("div");
    const attrTarget = document.createElement("span");
    document.body.appendChild(addedElement);
    document.body.appendChild(attrTarget);

    processMutations(fluentTyper, [
      {
        type: "childList",
        addedNodes: [addedElement] as unknown as NodeList,
        target: document.body,
      } as unknown as MutationRecord,
      {
        type: "attributes",
        addedNodes: [] as unknown as NodeList,
        target: attrTarget,
      } as unknown as MutationRecord,
    ]);

    expect(domObserver.disconnect).toHaveBeenCalled();
    expect(
      suggestionInstances.some(
        (instance) => instance.removeHelpersNotInDocument.mock.calls.length > 0,
      ),
    ).toBe(true);

    const attachedTargets = suggestionInstances.flatMap((instance) =>
      instance.queryAndAttachHelper.mock.calls.map((call) => call[0]),
    );
    expect(attachedTargets).toContain(addedElement);
    expect(attachedTargets).toContain(attrTarget);
    expect(domObserver.attach).toHaveBeenCalled();
  });

  test("processMutations scans only top-level mutation roots when nodes are nested", async () => {
    const { fluentTyper, suggestionInstances } = await loadContentScript();
    fluentTyper.enable();
    const suggestionManager = suggestionInstances[0];
    suggestionManager.queryAndAttachHelper.mockClear();

    const parent = document.createElement("div");
    const child = document.createElement("span");
    parent.appendChild(child);
    document.body.appendChild(parent);

    processMutations(fluentTyper, [
      {
        type: "childList",
        addedNodes: [parent] as unknown as NodeList,
        target: document.body,
      } as unknown as MutationRecord,
      {
        type: "childList",
        addedNodes: [child] as unknown as NodeList,
        target: parent,
      } as unknown as MutationRecord,
      {
        type: "attributes",
        addedNodes: [] as unknown as NodeList,
        target: child,
      } as unknown as MutationRecord,
    ]);

    expect(suggestionManager.queryAndAttachHelper).toHaveBeenCalledTimes(1);
    expect(suggestionManager.queryAndAttachHelper).toHaveBeenCalledWith(parent);
  });

  test("processMutations falls back to full scan for very large mutation batches", async () => {
    const { fluentTyper, suggestionInstances } = await loadContentScript();
    fluentTyper.enable();
    const suggestionManager = suggestionInstances[0];
    suggestionManager.queryAndAttachHelper.mockClear();

    const largeBatch = Array.from({ length: 200 }, () => {
      const element = document.createElement("div");
      document.body.appendChild(element);
      return {
        type: "childList",
        addedNodes: [element] as unknown as NodeList,
        target: document.body,
      } as unknown as MutationRecord;
    });

    processMutations(fluentTyper, largeBatch);

    expect(suggestionManager.queryAndAttachHelper).toHaveBeenCalledTimes(1);
    expect(suggestionManager.queryAndAttachHelper).toHaveBeenCalledWith();
  });

  test("watchdog checks host/domain changes and restarts on node replacement", async () => {
    const { fluentTyper, domObserverInstances, sendMessage } = await loadContentScript();
    const domObserver = domObserverInstances[0];
    const restartSpy = jest.spyOn(fluentTyper, "restart");
    const getConfigSpy = jest.spyOn(fluentTyper, "getConfig");

    hostWatcher(fluentTyper).hostName = "example.com";
    expect(hostWatcher(fluentTyper).checkHostName()).toBe(true);
    expect(getConfigSpy).toHaveBeenCalled();

    hostWatcher(fluentTyper).hostName = window.location.hostname;
    domObserver.getNode.mockReturnValue(document.createElement("div"));
    fluentTyper.setConfig(defaultConfig());
    fluentTyper.watchDog();

    expect(restartSpy).toHaveBeenCalled();
    expect(domObserver.setNode).toHaveBeenCalledWith(document.body || document.documentElement);
    expect(sendMessage).toHaveBeenCalled();
  });

  test("watchdog observes a body that appeared under the observed root without a restart", async () => {
    const { fluentTyper, domObserverInstances } = await loadContentScript();
    const domObserver = domObserverInstances[0];
    const restartSpy = jest.spyOn(fluentTyper, "restart");
    fluentTyper.enabled = true;
    // The script started while the page was loading: there was no body, so it observes the root.
    domObserver.getNode.mockReturnValue(document.documentElement);

    fluentTyper.watchDog();

    expect(restartSpy).not.toHaveBeenCalled();
    expect(domObserver.setNode).toHaveBeenCalledWith(document.body);
  });

  test("watchdog prefers a host change over a node change and skips the DOM restart", async () => {
    const { fluentTyper, domObserverInstances } = await loadContentScript();
    const domObserver = domObserverInstances[0];
    const getConfigSpy = jest.spyOn(fluentTyper, "getConfig");

    hostWatcher(fluentTyper).hostName = "example.com";
    domObserver.getNode.mockReturnValue(document.createElement("div"));
    fluentTyper.enabled = true;
    domObserver.setNode.mockClear();

    fluentTyper.watchDog();

    expect(getConfigSpy).toHaveBeenCalled();
    expect(domObserver.setNode).not.toHaveBeenCalled();
  });

  test("a rewritten document (document.open) starts a new instance that enables the host bridge again", async () => {
    const { fluentTyper, sendMessage } = await loadContentScript();
    const lateConfig = sendMessage.mock.calls[0][1] as (response: unknown) => void;
    fluentTyper.setConfig(defaultConfig());
    expect(fluentTyper.enabled).toBe(true);

    // document.open() erases every listener and replaces the root element.
    const oldRoot = document.documentElement;
    const newRoot = document.createElement("html");
    newRoot.append(document.createElement("head"), document.createElement("body"));
    document.replaceChild(newRoot, oldRoot);
    try {
      await Promise.resolve();
      const restarted = (window as Window & { FluentTyper?: LoadedContentScript["fluentTyper"] })
        .FluentTyper!;
      behaviorHarness.fluentTyperInstances.push(restarted);
      expect(restarted).not.toBe(fluentTyper);
      expect(sendMessage.mock.calls.at(-1)?.[0]).toEqual(
        expect.objectContaining({ command: CMD_CONTENT_SCRIPT_GET_CONFIG }),
      );

      // A late config answer to the old instance does not enable it again.
      const handled = jest.spyOn(fluentTyper, "messageHandler");
      lateConfig({ command: CMD_BACKGROUND_PAGE_SET_CONFIG, context: defaultConfig() });
      expect(handled).not.toHaveBeenCalled();

      // The main-world bridge lost its state: the new instance sends "enabled" again.
      const bridgeStates: (string | null)[] = [];
      const record = () =>
        bridgeStates.push(document.documentElement.getAttribute(HOST_EDITOR_ENABLED_ATTR));
      document.addEventListener(HOST_EDITOR_ENABLED_EVENT, record);
      restarted.setConfig(defaultConfig());
      document.removeEventListener(HOST_EDITOR_ENABLED_EVENT, record);
      expect(bridgeStates).toEqual(["true"]);
    } finally {
      for (const instance of behaviorHarness.fluentTyperInstances) instance.destroy();
      document.replaceChild(oldRoot, newRoot);
    }
  });

  test("watchdog does nothing when host and observed node are unchanged", async () => {
    const { fluentTyper, domObserverInstances } = await loadContentScript();
    const domObserver = domObserverInstances[0];
    const getConfigSpy = jest.spyOn(fluentTyper, "getConfig");

    domObserver.getNode.mockReturnValue(document.body || document.documentElement);
    domObserver.setNode.mockClear();

    fluentTyper.watchDog();

    expect(getConfigSpy).not.toHaveBeenCalled();
    expect(domObserver.setNode).not.toHaveBeenCalled();
  });

  test("getConfig requests config and passes callback response to messageHandler", async () => {
    const { fluentTyper, sendMessage, checkLastError } = await loadContentScript();
    const messageHandlerSpy = jest.spyOn(fluentTyper, "messageHandler");

    sendMessage.mockImplementation((_message: unknown, callback?: unknown) => {
      if (typeof callback === "function") {
        callback({
          command: CMD_BACKGROUND_PAGE_SET_CONFIG,
          context: defaultConfig({ enabled: false }),
        });
      }
    });

    fluentTyper.getConfig();

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: CMD_CONTENT_SCRIPT_GET_CONFIG }),
      expect.any(Function),
    );
    expect(messageHandlerSpy).toHaveBeenCalledWith(
      expect.objectContaining({ command: CMD_BACKGROUND_PAGE_SET_CONFIG }),
    );
    expect(checkLastError).toHaveBeenCalled();
  });

  test("a late GET_CONFIG reply cannot restore Enter selection after a newer broadcast", async () => {
    const { fluentTyper, sendMessage, suggestionInstances } = await loadContentScript(false);
    const olderReply = sendMessage.mock.calls[0][1] as (response: unknown) => void;
    fluentTyper.messageHandler({
      command: CMD_BACKGROUND_PAGE_SET_CONFIG,
      context: defaultConfig({ autocompleteOnEnter: false }),
    });
    const freshReply = sendMessage.mock.calls.at(-1)?.[1] as (response: unknown) => void;
    olderReply({ command: CMD_BACKGROUND_PAGE_SET_CONFIG, context: defaultConfig() });
    expect(fluentTyper.enabled).toBe(false);
    freshReply({
      command: CMD_BACKGROUND_PAGE_SET_CONFIG,
      context: defaultConfig({ autocompleteOnEnter: false }),
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(suggestionInstances.at(-1)?.options?.autocompleteOnEnter).toBe(false);
  });

  test("enable commands and direct startup wait for the first configuration", async () => {
    const { fluentTyper, suggestionInstances } = await loadContentScript(false);
    for (const command of [CMD_POPUP_PAGE_ENABLE, CMD_TOGGLE_FT_ACTIVE_TAB]) {
      fluentTyper.messageHandler({ command, context: {} });
      expect(fluentTyper.enabled).toBe(false);
      expect(suggestionInstances).toHaveLength(0);
    }
    fluentTyper.enable();
    expect(suggestionInstances).toHaveLength(0);
    fluentTyper.setConfig(defaultConfig({ autocompleteOnEnter: false }));
    expect(fluentTyper.enabled).toBe(true);
    expect(suggestionInstances.at(-1)?.options?.autocompleteOnEnter).toBe(false);
  });

  test("configuration refresh stops the runtime until valid settings arrive", async () => {
    const { fluentTyper, sendMessage } = await loadContentScript();
    fluentTyper.setConfig(defaultConfig());
    const manager = fluentTyper.suggestionManager!;
    fluentTyper.getConfig();
    const reply = sendMessage.mock.calls.at(-1)?.[1] as (response: unknown) => void;
    expect(fluentTyper.enabled).toBe(false);
    expect(manager.detachAllHelpers).toHaveBeenCalled();
    expect(fluentTyper.suggestionManager).toBeNull();
    reply({ ok: false });
    fluentTyper.messageHandler({ command: CMD_POPUP_PAGE_ENABLE, context: {} });
    expect(fluentTyper.enabled).toBe(false);
    fluentTyper.setConfig(defaultConfig({ autocompleteOnEnter: false }));
    expect(fluentTyper.enabled).toBe(true);
  });

  test.each([
    undefined,
    {},
    { enabled: true },
    { ...defaultConfig(), autocompleteOnEnter: "false" },
  ])("invalid configuration cannot start or retain the runtime: %j", async (config) => {
    const { fluentTyper, suggestionInstances } = await loadContentScript(false);
    const apply = () =>
      fluentTyper.messageHandler({ command: CMD_BACKGROUND_PAGE_SET_CONFIG, context: config });
    expect(apply).not.toThrow();
    expect(fluentTyper.enabled).toBe(false);
    expect(suggestionInstances).toHaveLength(0);
    fluentTyper.setConfig(defaultConfig());
    expect(apply).not.toThrow();
    expect(fluentTyper.enabled).toBe(false);
    expect(fluentTyper.suggestionManager).toBeNull();
  });

  test("only the latest GET_CONFIG request can apply its reply", async () => {
    const { fluentTyper, sendMessage, suggestionInstances } = await loadContentScript(false);
    const olderReply = sendMessage.mock.calls[0][1] as (response: unknown) => void;
    fluentTyper.getConfig();
    const newerReply = sendMessage.mock.calls[1][1] as (response: unknown) => void;
    newerReply({
      command: CMD_BACKGROUND_PAGE_SET_CONFIG,
      context: defaultConfig({ autocompleteOnEnter: false }),
    });
    olderReply({ command: CMD_BACKGROUND_PAGE_SET_CONFIG, context: defaultConfig() });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(suggestionInstances.at(-1)?.options?.autocompleteOnEnter).toBe(false);
  });

  test("a broadcast during GET_CONFIG keeps the runtime stopped until a fresh reply", async () => {
    const { fluentTyper, sendMessage, suggestionInstances } = await loadContentScript(false);
    const olderReply = sendMessage.mock.calls[0][1] as (response: unknown) => void;
    fluentTyper.messageHandler({
      command: CMD_BACKGROUND_PAGE_SET_CONFIG,
      context: defaultConfig(),
    });
    expect(fluentTyper.enabled).toBe(false);
    expect(suggestionInstances).toHaveLength(0);
    const latestRequest = sendMessage.mock.calls.at(-1);
    expect(latestRequest?.[0]).toEqual(
      expect.objectContaining({ command: CMD_CONTENT_SCRIPT_GET_CONFIG }),
    );
    const freshReply = latestRequest?.[1] as (response: unknown) => void;
    olderReply({ command: CMD_BACKGROUND_PAGE_SET_CONFIG, context: defaultConfig() });
    expect(fluentTyper.enabled).toBe(false);
    freshReply({
      command: CMD_BACKGROUND_PAGE_SET_CONFIG,
      context: defaultConfig({ autocompleteOnEnter: false }),
    });
    expect(fluentTyper.enabled).toBe(true);
    expect(suggestionInstances.at(-1)?.options?.autocompleteOnEnter).toBe(false);
  });

  test("messageHandler handles empty and unknown messages safely", async () => {
    const { fluentTyper } = await loadContentScript();
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    fluentTyper.messageHandler(null);
    fluentTyper.messageHandler({ command: "UNKNOWN_COMMAND", context: {} });

    expect(errorSpy).toHaveBeenCalled();
  });

  describe("watchdog scheduling", () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.clearAllTimers();
      jest.useRealTimers();
    });

    test("does not start a 1-second polling interval", async () => {
      const setIntervalSpy = jest.spyOn(global, "setInterval");

      await loadContentScript();

      expect(setIntervalSpy).not.toHaveBeenCalled();
    });

    test("debounces watchdog checks when multiple lifecycle events fire", async () => {
      const { fluentTyper } = await loadContentScript();
      fluentTyper.enabled = true;
      const watchDogSpy = jest.spyOn(fluentTyper, "watchDog");
      const clearTimeoutSpy = jest.spyOn(global, "clearTimeout");

      // Consume initial startup scheduling.
      jest.advanceTimersByTime(250);
      watchDogSpy.mockClear();

      window.dispatchEvent(new Event("pageshow"));
      window.dispatchEvent(new Event("popstate"));
      window.dispatchEvent(new Event("hashchange"));

      expect(clearTimeoutSpy).toHaveBeenCalled();
      jest.advanceTimersByTime(249);
      expect(watchDogSpy).not.toHaveBeenCalled();

      jest.advanceTimersByTime(1);
      expect(watchDogSpy).toHaveBeenCalledTimes(1);
    });

    test("runs watchdog after document visibility change", async () => {
      const { fluentTyper } = await loadContentScript();
      fluentTyper.enabled = true;
      const watchDogSpy = jest.spyOn(fluentTyper, "watchDog");

      // Consume initial startup scheduling.
      jest.advanceTimersByTime(250);
      watchDogSpy.mockClear();

      document.dispatchEvent(new Event("visibilitychange"));
      jest.advanceTimersByTime(250);

      expect(watchDogSpy).toHaveBeenCalledTimes(1);
    });

    test("FT-INV-3 disabled runtime schedules no watchdog work", async () => {
      const { fluentTyper } = await loadContentScript();
      const watchDog = jest.spyOn(fluentTyper, "watchDog");
      for (const type of ["focus", "pageshow", "popstate"]) window.dispatchEvent(new Event(type));
      jest.advanceTimersByTime(1000);
      expect(watchDog).not.toHaveBeenCalled();
      fluentTyper.enabled = true;
      jest.advanceTimersByTime(250);
      watchDog.mockClear();
      fluentTyper.enabled = false;
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      jest.advanceTimersByTime(1000);
      expect(watchDog).not.toHaveBeenCalled();
    });
  });
});

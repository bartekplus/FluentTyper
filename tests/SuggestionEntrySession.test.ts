import { createEditor, setCaret } from "./codeContextTestUtils";
import { TextTargetAdapter } from "../src/adapters/chrome/content-script/suggestions/TextTargetAdapter";
import { afterEach, expect, jest, test } from "bun:test";
import { ContentEditableAdapter } from "../src/adapters/chrome/content-script/suggestions/ContentEditableAdapter";
import { InlineSuggestionPresenter } from "../src/adapters/chrome/content-script/suggestions/InlineSuggestionPresenter";
import { InlineSuggestionView } from "../src/adapters/chrome/content-script/suggestions/InlineSuggestionView";
import { SuggestionEntrySession } from "../src/adapters/chrome/content-script/suggestions/SuggestionEntrySession";
import type { CapabilityReason } from "../src/adapters/chrome/content-script/suggestions/EditorCapabilities";
import type { SuggestionGrammarCoordinator } from "../src/adapters/chrome/content-script/suggestions/SuggestionGrammarCoordinator";
import { SuggestionPredictionCoordinator } from "../src/adapters/chrome/content-script/suggestions/SuggestionPredictionCoordinator";
import type { SuggestionPositioningService } from "../src/adapters/chrome/content-script/suggestions/SuggestionPositioningService";
import type {
  PendingKeyFallback,
  PredictionResponse,
  SuggestionEntry,
} from "../src/adapters/chrome/content-script/suggestions/types";
import {
  createCodeMirrorInput,
  createHandler,
  createPendingEdit,
  createRect,
  createSuggestionEntry,
  partialResponse,
} from "./suggestionTestUtils";

afterEach(() => {
  jest.restoreAllMocks();
});

/** Reads the request id from the entry that the session gives. */
function fakePredictionCoordinator(token = "hel", start = 0) {
  return {
    shouldProcessResponse: (entry: SuggestionEntry, context: PredictionResponse) =>
      context.requestId === entry.requestId,
    schedule: jest.fn(),
    reconcile: jest.fn(),
    cancelPending: jest.fn(),
    findMentionToken: () => ({ token, start }),
  };
}

function makeSession({
  entry = createSuggestionEntry({ requestId: 2 }),
  editableContextResolver = {
    resolve: () => ({
      kind: "text-value" as const,
      beforeCursor: "",
      afterCursor: "",
      fullText: "",
      cursorOffset: 0,
      selectionStable: true,
    }),
  },
  clearPendingFallback = () => undefined,
  isFocused = true,
  canInteract = () => ({ displaySuggestions: true, reason: "available" as const }),
  showSuggestionFooter = true,
  inlineSuggestionEnabled = false,
  hideMenu = jest.fn(),
  clearInlinePresenter = jest.fn(),
  renderMenu = jest.fn(),
  renderInline = jest.fn(),
  recordSuggestionShown = jest.fn(),
  predictionCoordinator = fakePredictionCoordinator(),
  grammarCoordinator = {
    hasEnabledRules: () => false,
    run: () => null,
    runVirtualWordBoundary: () => null,
  },
  textEditService = {
    acceptSuggestion: jest.fn(() => null),
    applyGrammarEdit: jest.fn(() => ({ applied: false, didDispatchInput: false })),
    syncManualAutoFixSuppression: jest.fn(),
    wrapSelectedText: jest.fn(() => false),
  },
  contentEditableAdapter = new ContentEditableAdapter(),
  getPendingFallback = () => undefined,
  recordSuggestionAccepted = jest.fn(),
  recordPersonalizationAccepted = jest.fn(() => "accept-fixed"),
  getLang = () => "en_US",
  insertSpaceAfterAutocomplete = true,
  findGrammarProposals,
}: {
  entry?: SuggestionEntry;
  editableContextResolver?: {
    resolve: (elem: SuggestionEntry["elem"]) => {
      kind: "text-value" | "contenteditable";
      beforeCursor: string;
      afterCursor: string;
      fullText: string;
      cursorOffset: number;
      selectionStable: boolean;
      blockContext?: { beforeCursor: string; afterCursor: string } | null;
    } | null;
  };
  clearPendingFallback?: () => void;
  isFocused?: boolean;
  canInteract?: (yielding: boolean) => {
    displaySuggestions: boolean;
    reason: CapabilityReason;
  };
  showSuggestionFooter?: boolean;
  inlineSuggestionEnabled?: boolean;
  hideMenu?: () => void;
  clearInlinePresenter?: () => void;
  renderMenu?: (context: {
    suggestions: string[];
    selectedIndex: number;
    menuHeader: string | null;
    mentionText: string;
  }) => void;
  renderInline?: () => void;
  recordSuggestionShown?: (context: { suggestionCount: number; language?: string }) => void;
  predictionCoordinator?: {
    shouldProcessResponse: (_entry: SuggestionEntry, context: PredictionResponse) => boolean;
    schedule: ReturnType<typeof jest.fn>;
    reconcile: ReturnType<typeof jest.fn>;
    cancelPending: ReturnType<typeof jest.fn>;
    findMentionToken: (beforeCursor: string) => { token: string; start: number };
  };
  grammarCoordinator?: Pick<
    SuggestionGrammarCoordinator,
    "hasEnabledRules" | "run" | "runVirtualWordBoundary"
  >;
  findGrammarProposals?: (beforeCursor: string) => Promise<never[]>;
  textEditService?: {
    acceptSuggestion: ReturnType<typeof jest.fn>;
    applyGrammarEdit: ReturnType<typeof jest.fn>;
    syncManualAutoFixSuppression: ReturnType<typeof jest.fn>;
    wrapSelectedText?: ReturnType<typeof jest.fn>;
  };
  contentEditableAdapter?: ContentEditableAdapter;
  getPendingFallback?: () => PendingKeyFallback | undefined;
  recordSuggestionAccepted?: ReturnType<typeof jest.fn>;
  recordPersonalizationAccepted?: ReturnType<typeof jest.fn>;
  getLang?: () => string;
  insertSpaceAfterAutocomplete?: boolean;
} = {}): SuggestionEntrySession {
  return new SuggestionEntrySession({
    canInteract,
    onPauseChange: () => undefined,
    entry,
    editableContextResolver,
    clearPendingFallback,
    hideMenu,
    clearInlinePresenter,
    isFocused: () => isFocused,
    showSuggestionFooter,
    inlineSuggestionEnabled,
    predictionCoordinator,
    grammarCoordinator,
    textEditService: {
      wrapSelectedText: jest.fn(() => false),
      ...textEditService,
    },
    contentEditableAdapter,
    getPendingFallback,
    renderMenu,
    renderInline,
    recordSuggestionShown,
    recordSuggestionAccepted,
    recordPersonalizationAccepted,
    getLang,
    insertSpaceAfterAutocomplete,
    findGrammarProposals,
  });
}

test("session closes unverified acceptance without learning or running follow-up grammar", () => {
  const entry = createSuggestionEntry({ suggestions: ["the"], latestMentionText: "teh" });
  const recordSuggestionAccepted = jest.fn();
  const recordPersonalizationAccepted = jest.fn(() => "event");
  const applyGrammarEdit = jest.fn(() => ({ applied: false, didDispatchInput: false }));
  const session = makeSession({
    entry,
    recordSuggestionAccepted,
    recordPersonalizationAccepted,
    textEditService: {
      acceptSuggestion: jest.fn(() => ({
        triggerText: "teh",
        insertedText: "the",
        cursorAfter: 3,
        cursorAfterIsBlockLocal: true,
        unverified: true,
      })),
      applyGrammarEdit,
      syncManualAutoFixSuppression: jest.fn(),
    },
  });
  expect(session.acceptSuggestion("the")).toBe(true);
  expect(entry.suggestions).toEqual([]);
  expect(entry.missingTrailingSpace).toBe(false);
  expect(recordSuggestionAccepted).not.toHaveBeenCalled();
  expect(recordPersonalizationAccepted).not.toHaveBeenCalled();
  expect(applyGrammarEdit).not.toHaveBeenCalled();
});

test("session resolves one edit context and suppresses processing for unstable selection", () => {
  const editableContextResolver = {
    resolve: jest.fn(() => ({
      kind: "text-value" as const,
      beforeCursor: "",
      afterCursor: "",
      fullText: "",
      cursorOffset: 0,
      selectionStable: false,
    })),
  };
  const predictionCoordinator = fakePredictionCoordinator();
  const session = makeSession({ editableContextResolver, predictionCoordinator });

  session.handleInput(new Event("input"));

  expect(editableContextResolver.resolve).toHaveBeenCalledTimes(1);
  expect(predictionCoordinator.schedule).not.toHaveBeenCalled();
});

test("session suppresses processing when the entry is already composing", () => {
  const entry = createSuggestionEntry({
    isComposing: true,
    suggestions: ["stale"],
    inlineSuggestion: "stale",
  });
  entry.pendingIdleTimer = setTimeout(() => undefined, 1000);
  const predictionCoordinator = fakePredictionCoordinator();
  const session = makeSession({ entry, predictionCoordinator });

  session.handleInput(new Event("input"));

  expect(entry.pendingIdleTimer).toBeNull();
  expect(predictionCoordinator.schedule).not.toHaveBeenCalled();
  expect(entry.suggestions).toEqual([]);
  expect(entry.inlineSuggestion).toBeNull();
});

test("session marks event-level composition as unstable input", () => {
  const entry = createSuggestionEntry({
    elem: document.createElement("input") as SuggestionEntry["elem"],
  });
  const session = makeSession({ entry });
  const inputEvent = new window.InputEvent("input", { bubbles: true, isComposing: true });

  const reason = (
    session as unknown as {
      resolveUnstableInputSkipReason: (event?: Event) => string | null;
    }
  ).resolveUnstableInputSkipReason(inputEvent);

  expect(reason).toBe("event_composing");
});

test("session marks non-collapsed selection as unstable input", () => {
  const input = document.createElement("input");
  input.value = "alpha";
  input.selectionStart = 1;
  input.selectionEnd = 4;
  const entry = createSuggestionEntry({ elem: input as SuggestionEntry["elem"] });
  const session = makeSession({ entry });

  const reason = (
    session as unknown as {
      resolveUnstableInputSkipReason: (event?: Event) => string | null;
    }
  ).resolveUnstableInputSkipReason();

  expect(reason).toBe("selection_not_collapsed");
});

test("session short-circuits deferred fallback input without clearing the pending fallback", () => {
  const clearPendingFallback = jest.fn();
  const entry = createSuggestionEntry({
    elem: createEditor(""),
  });
  const predictionCoordinator = fakePredictionCoordinator();
  const session = makeSession({
    entry,
    clearPendingFallback,
    predictionCoordinator,
    editableContextResolver: {
      resolve: () => ({
        kind: "contenteditable",
        beforeCursor: "raw-block-before-cursor",
        afterCursor: "",
        fullText: "old-full-text",
        cursorOffset: 22,
        selectionStable: true,
      }),
    },
    getPendingFallback: () => ({
      timer: setTimeout(() => undefined, 1000),
      observer: null,
      reconcileScheduled: false,
      inputAction: "insert",
      expectedBeforeCursor: "predicted-before-cursor",
      expectedFullText: "old-full-text",
      typedKey: "a",
      waitForTextChangeUntilMs: Date.now() + 1000,
    }),
  });

  session.handleInput(new Event("input"));

  expect(clearPendingFallback).not.toHaveBeenCalled();
  expect(predictionCoordinator.schedule).not.toHaveBeenCalled();
});

test("session clears the pending fallback before processing input", () => {
  const clearPendingFallback = jest.fn();
  const predictionCoordinator = fakePredictionCoordinator();
  const session = makeSession({
    clearPendingFallback,
    predictionCoordinator,
  });

  const inputEvent = new window.InputEvent("input", { inputType: "insertText" });
  session.handleInput(inputEvent);

  expect(clearPendingFallback).toHaveBeenCalledTimes(1);
  expect(predictionCoordinator.schedule).toHaveBeenCalledTimes(1);
});

test("session reads a CodeMirror 5 input after the editor's own input handler", async () => {
  const predictionCoordinator = fakePredictionCoordinator();
  const { input } = createCodeMirrorInput("fox jum", 7, "jum");
  const session = makeSession({
    entry: createSuggestionEntry({ elem: input }),
    predictionCoordinator,
  });

  session.handleInput(new window.InputEvent("input", { inputType: "insertText" }));
  // A microtask still runs before the editor's handler; a task runs after it.
  await Promise.resolve();
  expect(predictionCoordinator.schedule).not.toHaveBeenCalled();
  await new Promise((resolve) => setTimeout(resolve));

  expect(predictionCoordinator.schedule).toHaveBeenCalledTimes(1);
});

test("session does not predict after a browser spellcheck replacement", () => {
  const predictionCoordinator = fakePredictionCoordinator();
  const renderMenu = jest.fn();
  const session = makeSession({ predictionCoordinator, renderMenu });

  session.handleInput(new window.InputEvent("input", { inputType: "insertReplacementText" }));

  expect(predictionCoordinator.schedule).not.toHaveBeenCalled();
  expect(predictionCoordinator.cancelPending).toHaveBeenCalledTimes(1);
  expect(renderMenu).not.toHaveBeenCalled();
});

test("session click and blur cleanup clear accepted transient state", () => {
  const entry = createSuggestionEntry({ requestId: 2 });
  const block = document.createElement("p");
  entry.pendingExtensionEdit = createPendingEdit({
    replaceStart: 2,
    originalText: "a",
    replacementText: "ab",
    cursorBefore: 2,
    cursorAfter: 3,
    postEditFingerprint: { fullText: "ab", cursorOffset: 3, selectionCollapsed: true },
    blockScoped: true,
    blockElement: block,
    postEditBlockText: "ab",
  });
  entry.missingTrailingSpace = true;
  entry.expectedCursorPos = 3;
  entry.expectedCursorPosIsBlockLocal = true;
  entry.expectedCursorPosBlockElement = block;
  entry.expectedCursorPosBlockText = "ab";
  const session = makeSession({ entry });

  session.handleClick({ dismissEntry: jest.fn() });

  expect(entry.pendingExtensionEdit).toBeNull();
  expect(entry.missingTrailingSpace).toBe(false);
  expect(entry.expectedCursorPos).toBe(0);

  entry.pendingExtensionEdit = createPendingEdit({
    replaceStart: 2,
    originalText: "a",
    replacementText: "ab",
    cursorBefore: 2,
    cursorAfter: 3,
    postEditFingerprint: { fullText: "ab", cursorOffset: 3, selectionCollapsed: true },
  });
  entry.missingTrailingSpace = true;
  entry.expectedCursorPos = 3;
  entry.isComposing = true;
  entry.pendingGrammarPaste = true;
  entry.pendingIdleTimer = setTimeout(() => undefined, 1000);

  session.handleBlur({ dismissEntry: jest.fn() });

  expect(entry.pendingExtensionEdit).toBeNull();
  expect(entry.missingTrailingSpace).toBe(false);
  expect(entry.isComposing).toBe(false);
  expect(entry.pendingGrammarPaste).toBe(false);
  expect(entry.pendingIdleTimer).toBeNull();
});

test("session focus renders inline suggestions for the active entry", () => {
  const renderInline = jest.fn();
  const entry = createSuggestionEntry({ inlineSuggestion: "beta" });
  const session = makeSession({
    entry,
    inlineSuggestionEnabled: true,
    renderInline,
  });

  session.handleFocus();

  expect(renderInline).toHaveBeenCalledTimes(1);
});

test("session paste marks grammar-paste state", () => {
  const entry = createSuggestionEntry({ pendingGrammarPaste: false });
  const session = makeSession({ entry });

  session.handlePaste();

  expect(entry.pendingGrammarPaste).toBe(true);
});

test("session acceptance lifecycle applies accepted suggestion state", () => {
  const entry = createSuggestionEntry({
    requestId: 2,
    suggestions: ["beta"],
    latestMentionText: "bet",
    latestMentionStart: 0,
  });
  entry.pendingRequestTimer = setTimeout(() => undefined, 1000);
  entry.pendingIdleTimer = setTimeout(() => undefined, 1000);
  const textEditService = {
    acceptSuggestion: jest.fn(() => ({
      triggerText: "bet",
      insertedText: "beta",
      cursorAfter: 4,
      cursorAfterIsBlockLocal: false,
    })),
    applyGrammarEdit: jest.fn(() => ({ applied: false, didDispatchInput: false })),
    syncManualAutoFixSuppression: jest.fn(),
  };
  const recordSuggestionAccepted = jest.fn();
  const recordPersonalizationAccepted = jest.fn(() => "accept-fixed");
  const clearPendingFallback = jest.fn();
  const predictionCoordinator = {
    ...fakePredictionCoordinator(),
    cancelPending: jest.fn(() => {
      if (entry.pendingRequestTimer) {
        clearTimeout(entry.pendingRequestTimer);
        entry.pendingRequestTimer = null;
      }
    }),
  };
  const session = makeSession({
    entry,
    clearPendingFallback,
    predictionCoordinator,
    textEditService,
    recordSuggestionAccepted,
    recordPersonalizationAccepted,
    insertSpaceAfterAutocomplete: true,
    getLang: () => "en_US",
  });

  session.acceptSuggestionAtIndex(0);

  expect(textEditService.acceptSuggestion).toHaveBeenCalledWith(entry, "beta");
  expect(entry.suggestions).toEqual([]);
  expect(entry.requestId).toBe(3);
  expect(entry.pendingRequestTimer).toBeNull();
  expect(entry.pendingIdleTimer).toBeNull();
  expect(entry.lastBeforeCursorText).toBeNull();
  expect(entry.latestMentionText).toBe("");
  expect(entry.latestMentionStart).toBe(0);
  expect(entry.suppressNextSuggestionInputPrediction).toBe(true);
  expect(entry.missingTrailingSpace).toBe(true);
  expect(entry.expectedCursorPos).toBe(4);
  expect(clearPendingFallback).toHaveBeenCalledTimes(1);
  expect(predictionCoordinator.cancelPending).toHaveBeenCalledWith(entry);
  expect(recordSuggestionAccepted).toHaveBeenCalledWith({
    triggerText: "bet",
    insertedText: "beta",
    language: "en_US",
  });
  expect(recordPersonalizationAccepted).toHaveBeenCalledWith({
    suggestion: "beta",
    triggerText: "bet",
    language: "en_US",
  });
});

test("session never learns an accepted snippet expansion, but still learns words and exact shortcuts", () => {
  const entry = createSuggestionEntry({ requestId: 2, latestMentionText: "em" });
  const textEditService = {
    acceptSuggestion: jest.fn((_entry: SuggestionEntry, suggestion: string) => ({
      triggerText: "em",
      insertedText: suggestion,
      cursorAfter: suggestion.length,
      cursorAfterIsBlockLocal: false,
    })),
    applyGrammarEdit: jest.fn(() => ({ applied: false, didDispatchInput: false })),
    syncManualAutoFixSuppression: jest.fn(),
  };
  const recordSuggestionAccepted = jest.fn();
  const recordPersonalizationAccepted = jest.fn(() => "accept-fixed");
  const predictionCoordinator = fakePredictionCoordinator("em");
  const session = makeSession({
    entry,
    predictionCoordinator,
    textEditService,
    recordSuggestionAccepted,
    recordPersonalizationAccepted,
  });
  const respond = (predictions: string[], snippetShortcuts?: Array<string | null>) =>
    session.handlePredictionResponse(
      partialResponse({
        requestId: entry.requestId,
        suggestionId: entry.id,
        predictions,
        snippetShortcuts,
        lang: "en_US",
      }),
    );

  // Partial shortcut "em" -> "email": a labelled snippet.
  respond(["emit", "private@example.com"], [null, "email"]);
  session.acceptSuggestionAtIndex(1);
  expect(recordSuggestionAccepted).toHaveBeenCalledTimes(1);
  expect(recordPersonalizationAccepted).not.toHaveBeenCalled();

  // A word from the same response shape stays learnable.
  respond(["emit", "private@example.com"], [null, "email"]);
  session.acceptSuggestionAtIndex(0);
  expect(recordPersonalizationAccepted).toHaveBeenCalledWith(
    expect.objectContaining({ suggestion: "emit" }),
  );

  // Exact shortcut: unlabelled, so the background's exact-trigger check decides.
  respond(["private@example.com"]);
  session.acceptSuggestionAtIndex(0);
  expect(recordPersonalizationAccepted).toHaveBeenCalledTimes(2);
});

test("session skips delayed spacing when a block-scoped accepted word already has a following space", () => {
  const editable = createEditor("<pre>dm medbae on discreetness for any mistakes</pre>");
  const block = editable.firstElementChild as HTMLElement;

  const entry = createSuggestionEntry({
    elem: editable,
    requestId: 2,
    suggestions: ["discreetness "],
    latestMentionText: "discsds",
  });
  const textEditService = {
    acceptSuggestion: jest.fn(() => {
      entry.pendingExtensionEdit = createPendingEdit({
        replaceStart: 13,
        originalText: "discsdsreetness",
        replacementText: "discreetness",
        cursorBefore: 20,
        cursorAfter: 25,
        postEditFingerprint: { fullText: "", cursorOffset: 25, selectionCollapsed: true },
        blockScoped: true,
        blockElement: block,
        postEditBlockText: "dm medbae on discreetness for any mistakes",
      });
      return {
        triggerText: "discsds",
        insertedText: "discreetness",
        cursorAfter: 25,
        cursorAfterIsBlockLocal: true,
      };
    }),
    applyGrammarEdit: jest.fn(() => ({ applied: false, didDispatchInput: false })),
    syncManualAutoFixSuppression: jest.fn(),
  };
  const predictionCoordinator = fakePredictionCoordinator("discsds", 13);
  const session = makeSession({
    entry,
    textEditService,
    predictionCoordinator,
    insertSpaceAfterAutocomplete: true,
  });

  session.acceptSuggestionAtIndex(0);

  expect(entry.missingTrailingSpace).toBe(false);
  expect(entry.expectedCursorPos).toBe(0);
  expect(entry.expectedCursorPosIsBlockLocal).toBe(false);
});

test("session ignores stale prediction responses after suggestion acceptance", () => {
  const entry = createSuggestionEntry({
    requestId: 2,
    suggestions: ["beta"],
    latestMentionText: "bet",
  });
  const renderMenu = jest.fn();
  const textEditService = {
    acceptSuggestion: jest.fn(() => ({
      triggerText: "bet",
      insertedText: "beta",
      cursorAfter: 4,
      cursorAfterIsBlockLocal: false,
    })),
    applyGrammarEdit: jest.fn(() => ({ applied: false, didDispatchInput: false })),
    syncManualAutoFixSuppression: jest.fn(),
  };
  const predictionCoordinator = fakePredictionCoordinator();
  const session = makeSession({
    entry,
    renderMenu,
    predictionCoordinator,
    textEditService,
  });

  session.acceptSuggestionAtIndex(0);
  session.handlePredictionResponse(
    partialResponse({
      requestId: 2,
      suggestionId: entry.id,
      predictions: ["beta again"],
      lang: "en_US",
    }),
  );

  expect(entry.requestId).toBe(3);
  expect(entry.suggestions).toEqual([]);
  expect(renderMenu).not.toHaveBeenCalled();
});

test("session ignores an immediate duplicate suggestion accept while the first accepted edit is still pending", () => {
  const editable = createEditor("");

  const entry = createSuggestionEntry({
    elem: editable,
    requestId: 2,
    suggestions: ["beta"],
    latestMentionText: "bet",
  });
  const textEditService = {
    acceptSuggestion: jest.fn(() => {
      entry.pendingExtensionEdit = createPendingEdit({
        originalText: "bet",
        replacementText: "beta",
        cursorBefore: 3,
        cursorAfter: 4,
        postEditFingerprint: { fullText: "beta", cursorOffset: 4, selectionCollapsed: true },
      });
      return {
        triggerText: "bet",
        insertedText: "beta",
        cursorAfter: 4,
        cursorAfterIsBlockLocal: false,
      };
    }),
    applyGrammarEdit: jest.fn(() => ({ applied: false, didDispatchInput: false })),
    syncManualAutoFixSuppression: jest.fn(),
  };
  const session = makeSession({ entry, textEditService });

  expect(session.acceptSuggestionAtIndex(0)).toBe(true);
  expect(session.acceptSuggestionAtIndex(0)).toBe(false);
  expect(textEditService.acceptSuggestion).toHaveBeenCalledTimes(1);
});

test("session suppresses the synthetic input emitted by accepted suggestions", () => {
  const clearPendingFallback = jest.fn();
  const predictionCoordinator = fakePredictionCoordinator("what");
  const input = document.createElement("input");
  input.value = "what";
  input.selectionStart = input.value.length;
  input.selectionEnd = input.value.length;
  const entry = createSuggestionEntry({
    elem: input as SuggestionEntry["elem"],
    requestId: 2,
    suggestions: ["stale"],
    inlineSuggestion: "stale",
    visibleSuggestionBeforeCursorText: "wha",
    visibleSuggestionFullText: "wha",
    pendingExtensionEdit: createPendingEdit({
      originalText: "wha",
      replacementText: "what",
      cursorBefore: 3,
      cursorAfter: 4,
      postEditFingerprint: { fullText: "what", cursorOffset: 4, selectionCollapsed: true },
    }),
    suppressNextSuggestionInputPrediction: true,
  });
  const session = makeSession({
    entry,
    clearPendingFallback,
    predictionCoordinator,
    editableContextResolver: {
      resolve: () => ({
        kind: "text-value",
        beforeCursor: "what",
        afterCursor: "",
        fullText: "what",
        cursorOffset: 4,
        selectionStable: true,
      }),
    },
  });
  const inputEvent = new window.InputEvent("input", { inputType: "insertText" });

  session.handleInput(inputEvent);

  expect(clearPendingFallback).toHaveBeenCalledTimes(1);
  expect(predictionCoordinator.schedule).not.toHaveBeenCalled();
  expect(predictionCoordinator.reconcile).not.toHaveBeenCalled();
  expect(entry.suggestions).toEqual([]);
  expect(entry.inlineSuggestion).toBeNull();
  expect(entry.visibleSuggestionBeforeCursorText).toBeNull();
  expect(entry.visibleSuggestionFullText).toBeNull();
  expect(entry.suppressNextSuggestionInputPrediction).toBe(true);
});

test("session resumes prediction after the first real user edit following acceptance", () => {
  const predictionCoordinator = fakePredictionCoordinator("whats");
  const input = document.createElement("input");
  input.value = "whats";
  input.selectionStart = input.value.length;
  input.selectionEnd = input.value.length;
  const entry = createSuggestionEntry({
    elem: input as SuggestionEntry["elem"],
    requestId: 2,
    pendingExtensionEdit: createPendingEdit({
      originalText: "wha",
      replacementText: "what",
      cursorBefore: 3,
      cursorAfter: 4,
      postEditFingerprint: { fullText: "what", cursorOffset: 4, selectionCollapsed: true },
    }),
    suppressNextSuggestionInputPrediction: true,
    lastKeydownKey: "s",
  });
  const session = makeSession({
    entry,
    predictionCoordinator,
    editableContextResolver: {
      resolve: () => ({
        kind: "text-value",
        beforeCursor: "whats",
        afterCursor: "",
        fullText: "whats",
        cursorOffset: 5,
        selectionStable: true,
      }),
    },
  });
  const inputEvent = new window.InputEvent("input", { inputType: "insertText" });

  session.handleInput(inputEvent);

  expect(entry.suppressNextSuggestionInputPrediction).toBe(false);
  expect(predictionCoordinator.schedule).toHaveBeenCalledTimes(1);
});

test("session preserves a pending host-owned contenteditable accept through its immediate input echo", () => {
  const editable = createEditor(
    '<pre class="CodeMirror-line">dm medbae on disxcord for any mistakes/feedback or typos in translation</pre>',
  );
  const block = editable.firstElementChild as HTMLElement;

  const entry = createSuggestionEntry({
    elem: editable,
    requestId: 2,
    suppressNextSuggestionInputPrediction: true,
    suggestions: ["discord "],
    pendingExtensionEdit: createPendingEdit({
      replaceStart: 13,
      originalText: "disxcord",
      replacementText: "discord",
      cursorBefore: 17,
      cursorAfter: 20,
      postEditFingerprint: { fullText: "", cursorOffset: 20, selectionCollapsed: true },
      awaitingHostInputEcho: true,
      blockScoped: true,
      blockElement: block,
      postEditBlockText: "dm medbae on discord for any mistakes/feedback or typos in translation",
    }),
  });

  const predictionCoordinator = fakePredictionCoordinator("discord");
  const contentEditableAdapter = Object.assign(new ContentEditableAdapter(), {
    getActiveBlockElement: () => block,
    hasMultipleBlockDescendants: () => false,
    getBlockContext: () => ({
      beforeCursor: "dm medbae on discord",
      afterCursor: " for any mistakes/feedback or typos in translation",
    }),
  }) as ContentEditableAdapter;

  const session = makeSession({
    entry,
    predictionCoordinator,
    contentEditableAdapter,
    editableContextResolver: {
      resolve: () => ({
        kind: "contenteditable",
        beforeCursor: "#->Elysian Realm recommended builds 8.7<-\ndm medbae on discord",
        afterCursor: " for any mistakes/feedback or typos in translation",
        fullText:
          "#->Elysian Realm recommended builds 8.7<-\ndm medbae on discord for any mistakes/feedback or typos in translation",
        cursorOffset: 62,
        selectionStable: true,
        blockContext: {
          beforeCursor: "dm medbae on discord",
          afterCursor: " for any mistakes/feedback or typos in translation",
        },
      }),
    },
  });

  session.handleInput(new Event("input"));

  expect(entry.pendingExtensionEdit).not.toBeNull();
  expect(entry.pendingExtensionEdit?.awaitingHostInputEcho).toBe(false);
  expect(entry.suppressNextSuggestionInputPrediction).toBe(true);
  expect(predictionCoordinator.schedule).not.toHaveBeenCalled();
});

test("session does not suppress a real user edit while awaiting a host echo once the snapshot has advanced past the accepted state", () => {
  const editable = createEditor("<p>Was w</p>");
  const block = editable.firstElementChild as HTMLElement;

  const entry = createSuggestionEntry({
    elem: editable,
    requestId: 5,
    suppressNextSuggestionInputPrediction: true,
    lastKeydownKey: "w",
    pendingExtensionEdit: createPendingEdit({
      originalText: "Wa",
      replacementText: "Was",
      cursorBefore: 2,
      cursorAfter: 3,
      postEditFingerprint: { fullText: "", cursorOffset: 3, selectionCollapsed: true },
      awaitingHostInputEcho: true,
      blockScoped: true,
      blockElement: block,
      postEditBlockText: "Was",
    }),
  });

  const predictionCoordinator = fakePredictionCoordinator("w", 4);
  const contentEditableAdapter = Object.assign(new ContentEditableAdapter(), {
    getActiveBlockElement: () => block,
    hasMultipleBlockDescendants: () => false,
    getBlockContext: () => ({
      beforeCursor: "Was w",
      afterCursor: "",
    }),
  }) as ContentEditableAdapter;

  const session = makeSession({
    entry,
    predictionCoordinator,
    contentEditableAdapter,
    editableContextResolver: {
      resolve: () => ({
        kind: "contenteditable",
        beforeCursor: "Was w",
        afterCursor: "",
        fullText: "Was w",
        cursorOffset: 5,
        selectionStable: true,
        blockContext: {
          beforeCursor: "Was w",
          afterCursor: "",
        },
      }),
    },
  });
  const inputEvent = new window.InputEvent("input", { inputType: "insertText" });

  session.handleInput(inputEvent);

  expect(entry.pendingExtensionEdit?.awaitingHostInputEcho ?? false).toBe(false);
  expect(entry.suppressNextSuggestionInputPrediction).toBe(false);
  expect(predictionCoordinator.schedule).toHaveBeenCalledTimes(1);
});

test("session does not suppress the first real user edit after host-owned accept when no echo is pending", () => {
  const editable = createEditor(
    '<pre class="CodeMirror-line">dm medbae on discordx for any mistakes/feedback or typos in translation</pre>',
  );
  const block = editable.firstElementChild as HTMLElement;

  const entry = createSuggestionEntry({
    elem: editable,
    requestId: 2,
    suppressNextSuggestionInputPrediction: true,
    suggestions: ["discord "],
    lastKeydownKey: "x",
    pendingExtensionEdit: createPendingEdit({
      replaceStart: 13,
      originalText: "disxcord",
      replacementText: "discord",
      cursorBefore: 17,
      cursorAfter: 20,
      postEditFingerprint: { fullText: "", cursorOffset: 20, selectionCollapsed: true },
      awaitingHostInputEcho: false,
      blockScoped: true,
      blockElement: block,
      postEditBlockText: "dm medbae on discord for any mistakes/feedback or typos in translation",
    }),
  });

  const predictionCoordinator = fakePredictionCoordinator("discordx", 13);
  const contentEditableAdapter = Object.assign(new ContentEditableAdapter(), {
    getActiveBlockElement: () => block,
    hasMultipleBlockDescendants: () => false,
    getBlockContext: () => ({
      beforeCursor: "dm medbae on discordx",
      afterCursor: " for any mistakes/feedback or typos in translation",
    }),
  }) as ContentEditableAdapter;

  const session = makeSession({
    entry,
    predictionCoordinator,
    contentEditableAdapter,
    editableContextResolver: {
      resolve: () => ({
        kind: "contenteditable",
        beforeCursor: "#->Elysian Realm recommended builds 8.7<-\ndm medbae on discordx",
        afterCursor: " for any mistakes/feedback or typos in translation",
        fullText:
          "#->Elysian Realm recommended builds 8.7<-\ndm medbae on discordx for any mistakes/feedback or typos in translation",
        cursorOffset: 63,
        selectionStable: true,
        blockContext: {
          beforeCursor: "dm medbae on discordx",
          afterCursor: " for any mistakes/feedback or typos in translation",
        },
      }),
    },
  });

  session.handleInput(new Event("input"));

  expect(entry.suppressNextSuggestionInputPrediction).toBe(false);
  expect(predictionCoordinator.schedule).toHaveBeenCalledTimes(1);
});

test("session releases post-accept suppression on a literal space keydown when no host echo is pending", () => {
  const entry = createSuggestionEntry({
    requestId: 2,
    suppressNextSuggestionInputPrediction: true,
    missingTrailingSpace: true,
    expectedCursorPos: 3,
    pendingExtensionEdit: createPendingEdit({
      originalText: "Wa",
      replacementText: "Was",
      cursorBefore: 2,
      cursorAfter: 3,
      postEditFingerprint: { fullText: "Was", cursorOffset: 3, selectionCollapsed: true },
      awaitingHostInputEcho: false,
    }),
  });
  const session = makeSession({ entry });
  const dispatchKeyboard = jest.fn();
  const dismissEntry = jest.fn();
  const storePendingFallback = jest.fn();
  const runReconcile = jest.fn();
  const keyboardEvent = new window.KeyboardEvent("keydown", {
    key: " ",
    bubbles: true,
    cancelable: true,
  });

  session.handleKeyDown(keyboardEvent, {
    dispatchKeyboard,
    dismissEntry,
    storePendingFallback,
    runReconcile,
  });

  expect(dispatchKeyboard).toHaveBeenCalledTimes(1);
  expect(entry.suppressNextSuggestionInputPrediction).toBe(false);
  expect(entry.missingTrailingSpace).toBe(false);
  expect(entry.expectedCursorPos).toBe(0);
  expect(entry.pendingExtensionEdit).toBeNull();
});

test("session keeps post-accept suppression on space keydown while a host echo is still pending", () => {
  const entry = createSuggestionEntry({
    requestId: 2,
    suppressNextSuggestionInputPrediction: true,
    missingTrailingSpace: true,
    expectedCursorPos: 3,
    pendingExtensionEdit: createPendingEdit({
      originalText: "Wa",
      replacementText: "Was",
      cursorBefore: 2,
      cursorAfter: 3,
      postEditFingerprint: { fullText: "Was", cursorOffset: 3, selectionCollapsed: true },
      awaitingHostInputEcho: true,
    }),
  });
  const session = makeSession({ entry });
  const dispatchKeyboard = jest.fn();
  const keyboardEvent = new window.KeyboardEvent("keydown", {
    key: " ",
    bubbles: true,
    cancelable: true,
  });

  session.handleKeyDown(keyboardEvent, {
    dispatchKeyboard,
    dismissEntry: jest.fn(),
    storePendingFallback: jest.fn(),
    runReconcile: jest.fn(),
  });

  expect(dispatchKeyboard).toHaveBeenCalledTimes(1);
  expect(entry.suppressNextSuggestionInputPrediction).toBe(true);
  expect(entry.missingTrailingSpace).toBe(true);
  expect(entry.pendingExtensionEdit?.awaitingHostInputEcho).toBe(true);
});

test("session does not request inline suggestion while post-accept suppression is active", () => {
  const predictionCoordinator = fakePredictionCoordinator("what");
  const entry = createSuggestionEntry({
    requestId: 2,
    latestMentionText: "what",
    suppressNextSuggestionInputPrediction: true,
  });
  const session = makeSession({
    entry,
    predictionCoordinator,
  });

  session.requestInlineSuggestion();

  expect(entry.pendingInlineAccept).toBe(false);
  expect(predictionCoordinator.schedule).not.toHaveBeenCalled();
});

test("session clears idle and resets prediction bookkeeping when input is suppressed", () => {
  const entry = createSuggestionEntry({
    requestId: 2,
    suggestions: ["stale"],
    inlineSuggestion: "stale",
    pendingInlineAccept: true,
    lastInputAction: "insert",
    lastKeydownKey: "a",
    lastBeforeCursorText: "alpha",
    visibleSuggestionBeforeCursorText: "alpha",
    visibleSuggestionFullText: "alpha beta",
    pendingGrammarPaste: true,
  });
  const session = makeSession({
    entry,
    editableContextResolver: {
      resolve: () => ({
        kind: "text-value",
        beforeCursor: "",
        afterCursor: "",
        fullText: "",
        cursorOffset: 0,
        selectionStable: false,
      }),
    },
  });

  session.handleInput(new Event("input"));

  expect(entry.pendingIdleTimer).toBeNull();
  expect(entry.requestId).toBe(3);
  expect(entry.lastInputAction).toBeNull();
  expect(entry.lastKeydownKey).toBeNull();
  expect(entry.pendingGrammarPaste).toBe(false);
  expect(entry.lastBeforeCursorText).toBeNull();
  expect(entry.visibleSuggestionBeforeCursorText).toBeNull();
  expect(entry.visibleSuggestionFullText).toBeNull();
  expect(entry.suggestions).toEqual([]);
  expect(entry.inlineSuggestion).toBeNull();
  expect(entry.pendingInlineAccept).toBe(false);
});

test("dispose clears timers and UI state for one entry", () => {
  const entry = createSuggestionEntry({
    suggestions: ["hello"],
    selectedIndex: 2,
    visibleSuggestionBeforeCursorText: "hel",
    visibleSuggestionFullText: "hello world",
    inlineSuggestion: "hello",
    pendingInlineAccept: true,
  });
  entry.pendingRequestTimer = setTimeout(() => undefined, 1000);
  entry.pendingIdleTimer = setTimeout(() => undefined, 1000);
  const hideMenu = jest.fn();
  const clearInlinePresenter = jest.fn();

  // The real coordinator: its cancelPending clears the request timer.
  const predictionCoordinator = new SuggestionPredictionCoordinator({
    lang: "en_US",
    minWordLengthToPredict: 1,
    getPrediction: () => undefined,
  }) as unknown as ReturnType<typeof fakePredictionCoordinator>;
  const session = makeSession({ entry, hideMenu, clearInlinePresenter, predictionCoordinator });

  session.dispose();

  expect(entry.pendingRequestTimer).toBeNull();
  expect(entry.pendingIdleTimer).toBeNull();
  expect(entry.suggestions).toEqual([]);
  expect(entry.selectedIndex).toBe(0);
  expect(entry.visibleSuggestionBeforeCursorText).toBeNull();
  expect(entry.visibleSuggestionFullText).toBeNull();
  expect(entry.inlineSuggestion).toBeNull();
  expect(entry.pendingInlineAccept).toBe(false);
  expect(hideMenu.mock.calls.length).toBeGreaterThan(0);
  expect(clearInlinePresenter).toHaveBeenCalledTimes(1);
});

test("composition lifecycle is handled by the session", () => {
  const entry = createSuggestionEntry({
    suggestions: ["hello"],
    inlineSuggestion: "hello",
    isComposing: false,
  });
  entry.pendingIdleTimer = setTimeout(() => undefined, 1000);
  const predictionCoordinator = fakePredictionCoordinator();
  const session = makeSession({
    entry,
    predictionCoordinator,
    findGrammarProposals: async () => [],
  });

  session.handleCompositionStart();

  expect(entry.isComposing).toBe(true);
  expect(entry.pendingIdleTimer).toBeNull();
  expect(predictionCoordinator.cancelPending).toHaveBeenCalledTimes(1);
  expect(entry.suggestions).toEqual([]);
  expect(entry.inlineSuggestion).toBeNull();

  session.handleCompositionEnd();

  expect(entry.isComposing).toBe(false);
  expect(entry.pendingIdleTimer).not.toBeNull();
  if (entry.pendingIdleTimer) {
    clearTimeout(entry.pendingIdleTimer);
    entry.pendingIdleTimer = null;
  }
});

test("dispose cancels pending prediction work", () => {
  const predictionCoordinator = fakePredictionCoordinator();
  const session = makeSession({ predictionCoordinator });

  session.dispose();

  expect(predictionCoordinator.cancelPending).toHaveBeenCalledTimes(1);
});

test("session ignores stale responses and renders fresh menu responses", () => {
  const renderMenu = jest.fn();
  const clearInlinePresenter = jest.fn();
  const recordSuggestionShown = jest.fn();
  const entry = createSuggestionEntry({ requestId: 2, latestMentionText: "bet" });
  const input = entry.elem as HTMLInputElement;
  input.value = "hello world";
  input.selectionStart = 3;
  input.selectionEnd = 3;
  const session = makeSession({
    entry,
    renderMenu,
    clearInlinePresenter,
    recordSuggestionShown,
  });

  session.handlePredictionResponse(
    partialResponse({ requestId: 1, suggestionId: 1, predictions: ["alpha"] }),
  );
  session.handlePredictionResponse(
    partialResponse({
      requestId: 2,
      suggestionId: 1,
      predictions: ["beta"],
      lang: "en_US",
    }),
  );

  expect(renderMenu).toHaveBeenCalledTimes(1);
  expect(renderMenu).toHaveBeenCalledWith(
    expect.objectContaining({
      suggestions: ["beta"],
      selectedIndex: 0,
      menuHeader: "Lang: English (US)",
      mentionText: "bet",
    }),
  );
  expect(clearInlinePresenter).toHaveBeenCalledTimes(1);
  expect(entry.visibleSuggestionBeforeCursorText).toBe("hel");
  expect(entry.visibleSuggestionFullText).toBe("hello world");
  expect(entry.suggestions).toEqual(["beta"]);
  expect(recordSuggestionShown).toHaveBeenCalledWith({ suggestionCount: 1, language: "en_US" });
});

test("a late answer keeps the suggestion that the user chose with an arrow key", () => {
  const renderMenu = jest.fn();
  const entry = createSuggestionEntry({ requestId: 2, latestMentionText: "th" });
  const input = entry.elem as HTMLInputElement;
  input.value = "th";
  input.selectionStart = 2;
  input.selectionEnd = 2;
  const session = makeSession({ entry, renderMenu });
  const answer = (predictions: string[]) =>
    session.handlePredictionResponse(
      partialResponse({ requestId: 2, suggestionId: 1, predictions }),
    );

  answer(["the", "that", "this"]);
  // ArrowDown: the keyboard handler records the choice.
  entry.selectedIndex = 1;
  entry.chosenSuggestion = "that";
  // The answer for the typed text comes after the arrow key, in another order.
  answer(["this", "the", "that"]);
  expect(entry.selectedIndex).toBe(2);
  expect(renderMenu).toHaveBeenLastCalledWith(expect.objectContaining({ selectedIndex: 2 }));

  // An answer without the chosen suggestion highlights the first row again.
  answer(["they", "them"]);
  expect(entry.selectedIndex).toBe(0);
  expect(entry.chosenSuggestion).toBeNull();

  // Typing makes a new choice necessary.
  entry.chosenSuggestion = "them";
  input.value = "the";
  input.selectionStart = input.selectionEnd = 3;
  session.handleInput(new Event("input"));
  expect(entry.chosenSuggestion).toBeNull();
});

test("session does not fulfill pending inline accept when the ghost render is vetoed", () => {
  const textEditService = {
    acceptSuggestion: jest.fn(() => null),
    applyGrammarEdit: jest.fn(() => ({ applied: false, didDispatchInput: false })),
    syncManualAutoFixSuppression: jest.fn(),
  };
  const entry = createSuggestionEntry({ requestId: 2, pendingInlineAccept: true });
  // Mirrors InlineSuggestionPresenter.dropForEntry when the caret cannot be measured.
  const renderInline = jest.fn(() => {
    entry.inlineSuggestion = null;
    entry.inlineRenderRejected = true;
  });
  const session = makeSession({
    entry,
    renderInline,
    textEditService,
    inlineSuggestionEnabled: true,
  });

  session.handlePredictionResponse(
    partialResponse({ requestId: 2, suggestionId: 1, predictions: ["beta"] }),
  );

  expect(renderInline).toHaveBeenCalledTimes(1);
  expect(entry.pendingInlineAccept).toBe(false);
  expect(entry.suggestions).toEqual(["beta"]);
  expect(textEditService.acceptSuggestion).not.toHaveBeenCalled();
});

// Real keyboard handler + session + presenter; only caret measurement, ghost
// DOM, prediction transport and the text edit are stubbed.
function makeInlineTabHarness({
  value,
  caretMeasurable,
}: {
  value: string;
  caretMeasurable: boolean;
}) {
  const input = document.createElement("input");
  input.value = value;
  input.setSelectionRange(value.length, value.length);
  const entry = createSuggestionEntry({ elem: input, requestId: 1, latestMentionText: value });
  jest
    .spyOn(InlineSuggestionView, "render")
    .mockImplementation(() => document.createElement("div"));
  jest.spyOn(InlineSuggestionView, "runOpposesParagraph").mockImplementation(() => false);
  const presenter = new InlineSuggestionPresenter({
    positioningService: {
      getCaretRect: () => (caretMeasurable ? createRect() : null),
    } as unknown as SuggestionPositioningService,
  });
  const findMentionToken = (beforeCursor: string) => ({ token: beforeCursor, start: 0 });
  const textEditService = {
    acceptSuggestion: jest.fn(() => ({
      triggerText: value,
      insertedText: value,
      cursorAfter: value.length,
      cursorAfterIsBlockLocal: false,
    })),
    applyGrammarEdit: jest.fn(() => ({ applied: false, didDispatchInput: false })),
    syncManualAutoFixSuppression: jest.fn(),
  };
  const session = makeSession({
    entry,
    inlineSuggestionEnabled: true,
    textEditService,
    editableContextResolver: {
      resolve: () => ({
        kind: "text-value" as const,
        beforeCursor: input.value,
        afterCursor: "",
        fullText: input.value,
        cursorOffset: input.value.length,
        selectionStable: true,
      }),
    },
    predictionCoordinator: {
      ...fakePredictionCoordinator(),
      schedule: jest.fn(() => {
        entry.requestId += 1;
      }),
      findMentionToken,
    },
    renderInline: () =>
      presenter.renderForEntry({ enabled: true, entry, resolveMentionToken: findMentionToken }),
  });
  const handler = createHandler({
    autocompleteOnSpace: false,
    autocompleteOnEnter: false,
    autocompleteOnTab: false,
    selectByDigit: false,
    consumeKeyboardEvent: (event) => event.preventDefault(),
    clearSuggestions: () => session.clearSuggestions(),
    acceptSuggestion: (_entry, suggestion) => session.acceptSuggestion(suggestion),
    acceptSuggestionAtIndex: (_entry, index) => session.acceptSuggestionAtIndex(index),
    requestInlineSuggestion: () => session.requestInlineSuggestion(),
  });
  const pressTab = () => {
    const event = new window.KeyboardEvent("keydown", { key: "Tab", cancelable: true });
    handler.handle(entry, event);
    return event.defaultPrevented;
  };
  const respond = (predictions: string[]) =>
    session.handlePredictionResponse(
      partialResponse({ requestId: entry.requestId, suggestionId: 1, predictions }),
    );
  // Types more text; the next prediction is held back until `respond`.
  const type = (text: string) => {
    input.value += text;
    input.setSelectionRange(input.value.length, input.value.length);
    session.handleInput(new Event("input"));
  };
  return { entry, session, textEditService, pressTab, respond, type };
}

test("inline Tab never accepts or traps focus when the renderer rejects the suggestion", () => {
  const { entry, textEditService, pressTab, respond } = makeInlineTabHarness({
    value: "fun",
    caretMeasurable: false,
  });
  // Tab arrives before the first prediction lands.
  entry.suggestions = ["function"];
  expect(pressTab()).toBe(false);
  expect(entry.pendingInlineAccept).toBe(false);

  respond(["function"]);

  expect(entry.pendingInlineAccept).toBe(false);
  expect(entry.inlineSuggestion).toBeNull();
  expect(textEditService.acceptSuggestion).not.toHaveBeenCalled();

  // The rejected suggestion must let Tab move focus natively.
  expect(pressTab()).toBe(false);
  expect(entry.pendingInlineAccept).toBe(false);
  expect(textEditService.acceptSuggestion).not.toHaveBeenCalled();
});

test("typing after a rejected render preserves Tab before a fresh prediction", () => {
  const { entry, session, pressTab, respond } = makeInlineTabHarness({
    value: "fun",
    caretMeasurable: false,
  });
  respond(["function"]);
  expect(entry.inlineRenderRejected).toBe(true);

  // The stale suggestion is dropped again during input; that must not veto Tab.
  entry.inlineSuggestion = "function";
  session.handleInput(new Event("input"));

  expect(entry.inlineRenderRejected).toBe(false);
  expect(pressTab()).toBe(false);
  expect(entry.pendingInlineAccept).toBe(false);
});

test("inline Tab before arrival never queues a later acceptance", () => {
  const { entry, textEditService, pressTab, respond } = makeInlineTabHarness({
    value: "fun",
    caretMeasurable: true,
  });
  entry.suggestions = ["function"];
  expect(pressTab()).toBe(false);

  respond(["function"]);

  expect(textEditService.acceptSuggestion).not.toHaveBeenCalled();
  expect(pressTab()).toBe(true);
  expect(textEditService.acceptSuggestion).toHaveBeenCalledWith(entry, "function");
});

test("inline Tab accepts an exact-match suggestion with no ghost suffix", () => {
  const { entry, textEditService, pressTab, respond } = makeInlineTabHarness({
    value: "function",
    caretMeasurable: true,
  });
  respond(["function"]);

  expect(entry.inlineSuggestion).toBe("function");
  expect(pressTab()).toBe(true);
  expect(textEditService.acceptSuggestion).toHaveBeenCalledWith(entry, "function");
});

// Regression for #397: a snippet expansion replaces its shortcut, so it never
// starts with the typed word.
test("inline Tab accepts a text expansion that replaces the typed shortcut", () => {
  const { entry, textEditService, pressTab, respond } = makeInlineTabHarness({
    value: "brb",
    caretMeasurable: true,
  });
  respond(["be right back "]);

  expect(entry.inlineSuggestion).toBe("be right back ");
  expect(pressTab()).toBe(true);
  expect(textEditService.acceptSuggestion).toHaveBeenCalledWith(entry, "be right back ");
});

test("inline Tab does not accept a stale prediction after diverging typing", () => {
  const { entry, textEditService, pressTab, respond, type } = makeInlineTabHarness({
    value: "fun",
    caretMeasurable: true,
  });
  respond(["function"]);
  // The next response is delayed; "fund" no longer extends "function".
  type("d");

  expect(entry.inlineSuggestion).toBeNull();
  pressTab();
  expect(textEditService.acceptSuggestion).not.toHaveBeenCalled();
});

test("inline Tab does not accept a stale expansion after the shortcut is edited", () => {
  const { entry, textEditService, pressTab, respond, type } = makeInlineTabHarness({
    value: "brb",
    caretMeasurable: true,
  });
  respond(["be right back "]);
  type("x");

  expect(entry.inlineSuggestion).toBeNull();
  pressTab();
  expect(textEditService.acceptSuggestion).not.toHaveBeenCalled();
});

// A response still in flight when more text is typed carries the text it was
// predicted for; it must not be armed against the newer token.
test("inline Tab does not accept a stale in-flight response after further typing", async () => {
  const input = document.createElement("input");
  input.value = "fun";
  input.setSelectionRange(3, 3);
  const entry = createSuggestionEntry({ elem: input, requestId: 0, latestMentionText: "" });
  jest
    .spyOn(InlineSuggestionView, "render")
    .mockImplementation(() => document.createElement("div"));
  jest
    .spyOn(InlineSuggestionView, "renderMirrorPreview")
    .mockImplementation(() => document.createElement("div"));
  jest.spyOn(InlineSuggestionView, "runOpposesParagraph").mockImplementation(() => false);
  const presenter = new InlineSuggestionPresenter({
    positioningService: {
      getCaretRect: () => createRect(),
    } as unknown as SuggestionPositioningService,
  });
  const coordinator = new SuggestionPredictionCoordinator({
    debounceByAction: { insert: 60, delete: 60, other: 60 },
    getPrediction: () => undefined,
    lang: "en_US",
    minWordLengthToPredict: 1,
  });
  const findMentionToken = (beforeCursor: string) => coordinator.findMentionToken(beforeCursor);
  const session = makeSession({
    entry,
    inlineSuggestionEnabled: true,
    editableContextResolver: {
      resolve: () => ({
        kind: "text-value" as const,
        beforeCursor: input.value,
        afterCursor: "",
        fullText: input.value,
        cursorOffset: input.value.length,
        selectionStable: true,
      }),
    },
    predictionCoordinator: coordinator as never,
    renderInline: () =>
      presenter.renderForEntry({ enabled: true, entry, resolveMentionToken: findMentionToken }),
  });

  session.requestPrediction();
  const inFlightRequestId = entry.requestId;
  // "d" is typed; its prediction is still debounced when the "fun" reply lands.
  input.value = "fund";
  input.setSelectionRange(4, 4);
  session.handleInput(new Event("input"));
  session.handlePredictionResponse(
    partialResponse({
      requestId: inFlightRequestId,
      suggestionId: 1,
      text: "fun",
      predictions: ["function"],
    }),
  );
  coordinator.cancelPending(entry);

  expect(entry.inlineSuggestion).toBeNull();
});

test("session falls back to empty suggestions for invalid prediction payloads", () => {
  const renderMenu = jest.fn();
  const entry = createSuggestionEntry({ requestId: 2, suggestions: ["stale"] });
  const session = makeSession({ entry, renderMenu });

  session.handlePredictionResponse(
    partialResponse({
      requestId: 2,
      suggestionId: 1,
      predictions: undefined as unknown as string[],
    }),
  );

  expect(renderMenu).toHaveBeenCalledTimes(1);
  expect(entry.suggestions).toEqual([]);
});

test("session renders inline suggestions and fulfills pending inline accept", () => {
  const hideMenu = jest.fn();
  const renderInline = jest.fn();
  const textEditService = {
    acceptSuggestion: jest.fn(() => ({
      triggerText: "bet",
      insertedText: "beta",
      cursorAfter: 4,
      cursorAfterIsBlockLocal: false,
    })),
    applyGrammarEdit: jest.fn(() => ({ applied: false, didDispatchInput: false })),
    syncManualAutoFixSuppression: jest.fn(),
  };
  const entry = createSuggestionEntry({ requestId: 2, pendingInlineAccept: true });
  const session = makeSession({
    entry,
    hideMenu,
    renderInline,
    textEditService,
    inlineSuggestionEnabled: true,
  });

  session.handlePredictionResponse(
    partialResponse({ requestId: 2, suggestionId: 1, predictions: ["beta"] }),
  );

  expect(entry.inlineSuggestion).toBeNull();
  expect(hideMenu.mock.calls.length).toBeGreaterThan(0);
  expect(renderInline).toHaveBeenCalledTimes(1);
  expect(entry.pendingInlineAccept).toBe(false);
  expect(textEditService.acceptSuggestion).toHaveBeenCalledWith(entry, "beta");
});

test("session seeds merged typed key at a contenteditable block boundary", () => {
  const entry = createSuggestionEntry({
    elem: createEditor(""),
  });
  const session = makeSession({
    entry,
    contentEditableAdapter: {
      getBlockContext: () => ({ beforeCursor: "AlphaP", afterCursor: "" }),
      getBlockContextBySelection: () => null,
      isCollapsedSelectionBeforeBlockBoundary: () => true,
      getPreviousBlockTextBySelection: () => null,
      getActiveBlockElement: () => null,
      hasMultipleBlockDescendants: () => true,
    } as unknown as ContentEditableAdapter,
  });

  const context = (
    session as unknown as {
      resolveEditableCursorContext: (
        snapshot: { beforeCursor: string; afterCursor: string; cursorOffset: number },
        options: { inputAction: "insert"; hasMultipleBlockDescendants: true; typedKey: string },
      ) => { beforeCursor: string; afterCursor: string; safeForGrammar: boolean };
    }
  ).resolveEditableCursorContext(
    { beforeCursor: "AlphaP", afterCursor: "", cursorOffset: 6 },
    { inputAction: "insert", hasMultipleBlockDescendants: true, typedKey: "p" },
  );

  expect(context.beforeCursor).toBe("P");
  expect(context.afterCursor).toBe("");
  expect(context.safeForGrammar).toBe(false);
});

test("session seeds pending grammar edits from merged snapshots", () => {
  const entry = createSuggestionEntry({
    elem: createEditor(""),
    pendingExtensionEdit: createPendingEdit({
      replaceStart: 5,
      replacementText: "P",
      cursorBefore: 5,
      cursorAfter: 6,
      postEditFingerprint: { fullText: "AlphaP", cursorOffset: 6, selectionCollapsed: true },
      source: "grammar",
    }),
  });
  const session = makeSession({
    entry,
    contentEditableAdapter: {
      getBlockContext: () => ({ beforeCursor: "AlphaP", afterCursor: "" }),
      getBlockContextBySelection: () => null,
      isCollapsedSelectionBeforeBlockBoundary: () => true,
      getPreviousBlockTextBySelection: () => null,
      getActiveBlockElement: () => null,
      hasMultipleBlockDescendants: () => true,
    } as unknown as ContentEditableAdapter,
  });

  const context = (
    session as unknown as {
      resolveEditableCursorContext: (
        snapshot: { beforeCursor: string; afterCursor: string; cursorOffset: number },
        options: { inputAction: "insert"; hasMultipleBlockDescendants: true },
      ) => { beforeCursor: string; afterCursor: string; safeForGrammar: boolean };
    }
  ).resolveEditableCursorContext(
    { beforeCursor: "AlphaP", afterCursor: "", cursorOffset: 6 },
    { inputAction: "insert", hasMultipleBlockDescendants: true },
  );

  expect(context.beforeCursor).toBe("P");
  expect(context.afterCursor).toBe("");
  expect(context.safeForGrammar).toBe(true);
});

test("session preserves resolved afterCursor when merged grammar snapshot does not start with replacement", () => {
  const entry = createSuggestionEntry({
    elem: createEditor(""),
    pendingExtensionEdit: createPendingEdit({
      replaceStart: 5,
      replacementText: "P",
      cursorBefore: 5,
      cursorAfter: 6,
      postEditFingerprint: { fullText: "AlphaPz", cursorOffset: 6, selectionCollapsed: true },
      source: "grammar",
    }),
  });
  const session = makeSession({
    entry,
    contentEditableAdapter: {
      getBlockContext: () => ({ beforeCursor: "AlphaP", afterCursor: "z" }),
      getBlockContextBySelection: () => null,
      isCollapsedSelectionBeforeBlockBoundary: () => true,
      getPreviousBlockTextBySelection: () => null,
      getActiveBlockElement: () => null,
      hasMultipleBlockDescendants: () => true,
    } as unknown as ContentEditableAdapter,
  });

  const context = (
    session as unknown as {
      resolveEditableCursorContext: (
        snapshot: { beforeCursor: string; afterCursor: string; cursorOffset: number },
        options: { inputAction: "insert"; hasMultipleBlockDescendants: true },
      ) => { beforeCursor: string; afterCursor: string; safeForGrammar: boolean };
    }
  ).resolveEditableCursorContext(
    { beforeCursor: "AlphaP", afterCursor: "z", cursorOffset: 6 },
    { inputAction: "insert", hasMultipleBlockDescendants: true },
  );

  expect(context.beforeCursor).toBe("P");
  expect(context.afterCursor).toBe("z");
  expect(context.safeForGrammar).toBe(true);
});

test("session fallback reconcile dispatches adjusted prediction after grammar apply dispatches input", () => {
  const entry = createSuggestionEntry({
    elem: createEditor(""),
  });
  const predictionCoordinator = fakePredictionCoordinator("P");
  const session = makeSession({
    entry,
    predictionCoordinator,
    grammarCoordinator: {
      hasEnabledRules: () => true,
      run: () => ({ replacement: "P", deleteBackwards: 1, deleteForwards: 0 }),
      runVirtualWordBoundary: () => null,
    },
    textEditService: {
      acceptSuggestion: jest.fn(() => null),
      applyGrammarEdit: jest.fn(() => ({ applied: true, didDispatchInput: true })),
      syncManualAutoFixSuppression: jest.fn(),
    },
    contentEditableAdapter: {
      getBlockContext: () => ({ beforeCursor: "p", afterCursor: "" }),
      getBlockContextBySelection: () => null,
      isCollapsedSelectionBeforeBlockBoundary: () => false,
      getPreviousBlockTextBySelection: () => null,
      getActiveBlockElement: () => null,
      hasMultipleBlockDescendants: () => false,
    } as unknown as ContentEditableAdapter,
  });

  const handled = (
    session as unknown as {
      tryDispatchResolvedContentEditableFallbackReconcile: (
        pending: {
          inputAction: "insert";
          typedKey: string;
          expectedBeforeCursor: string | null;
          expectedFullText: string | null;
          waitForTextChangeUntilMs: number | null;
          timer: ReturnType<typeof setTimeout>;
          observer: null;
          reconcileScheduled: boolean;
        },
        snapshot: { beforeCursor: string; afterCursor: string; cursorOffset: number },
        hasMultipleBlockDescendants: boolean,
      ) => boolean;
    }
  ).tryDispatchResolvedContentEditableFallbackReconcile(
    {
      timer: setTimeout(() => undefined, 1000),
      observer: null,
      reconcileScheduled: false,
      inputAction: "insert",
      expectedBeforeCursor: null,
      expectedFullText: null,
      typedKey: "p",
      waitForTextChangeUntilMs: null,
    },
    { beforeCursor: "p", afterCursor: "", cursorOffset: 1 },
    false,
  );

  expect(handled).toBe(true);
  expect(predictionCoordinator.reconcile).toHaveBeenCalledTimes(1);
});

test("FT-INV-2 1000 contenteditable keydowns keep fallback snapshots inside the active block", () => {
  const root = createEditor(`<p>${"A correct sentence. ".repeat(2500)}</p><p>Typing</p>`);
  const block = root.lastElementChild as HTMLElement;
  setCaret(block);
  let pending: PendingKeyFallback | undefined;
  const clear = () => {
    if (pending) {
      clearTimeout(pending.timer);
      pending.observer?.disconnect();
      pending = undefined;
    }
  };
  const session = makeSession({
    entry: createSuggestionEntry({ elem: root }),
    clearPendingFallback: clear,
  });
  const snapshot = jest.spyOn(TextTargetAdapter, "snapshot");
  try {
    for (let i = 0; i < 1000; i++) {
      session.handleKeyDown(new window.KeyboardEvent("keydown", { key: "a" }), {
        dispatchKeyboard: () => undefined,
        dismissEntry: () => undefined,
        storePendingFallback: (value) => {
          pending = value;
        },
        runReconcile: () => undefined,
      });
      expect(pending?.scopeElement).toBe(block);
      expect(pending?.expectedFullText).toBe("Typing");
    }
    expect(snapshot).toHaveBeenCalledTimes(0);
    expect(root.textContent).toBe("A correct sentence. ".repeat(2500) + "Typing");
  } finally {
    clear();
    snapshot.mockRestore();
    session.dispose();
  }
});

// Regression for #518: CodeMirror 5 inserts a typed key itself, fires no input event
// and renders the edited line as a new <pre>.
test("key fallback reconciles an insert that the host renders as a new caret block", () => {
  const root = createEditor('<pre class="CodeMirror-line">fox ju</pre>');
  setCaret(root.firstElementChild!.firstChild!);
  let pending: PendingKeyFallback | undefined;
  const clear = () => {
    if (pending) {
      clearTimeout(pending.timer);
      pending.observer?.disconnect();
      pending = undefined;
    }
  };
  const predictionCoordinator = fakePredictionCoordinator("jum", 4);
  const session = makeSession({
    entry: createSuggestionEntry({ elem: root }),
    clearPendingFallback: clear,
    predictionCoordinator,
  });
  const rescheduleFallback = jest.fn();
  try {
    session.handleKeyDown(new window.KeyboardEvent("keydown", { key: "m" }), {
      dispatchKeyboard: () => undefined,
      dismissEntry: () => undefined,
      storePendingFallback: (value) => {
        pending = value;
      },
      runReconcile: () => undefined,
    });
    const line = document.createElement("pre");
    line.className = "CodeMirror-line";
    line.textContent = "fox jum";
    root.replaceChildren(line);
    setCaret(line.firstChild!);

    session.handleKeyFallbackReconcile(pending!, {
      dismissEntry: () => undefined,
      rescheduleFallback,
    });

    expect(rescheduleFallback).not.toHaveBeenCalled();
    expect(predictionCoordinator.reconcile).toHaveBeenCalledTimes(1);
  } finally {
    clear();
    session.dispose();
  }
});

test("a late prose prediction cannot capitalize code after a same-text context change", () => {
  const root = createEditor("<p>hel</p><code>hel</code>");
  const entry = createSuggestionEntry({ elem: root, requestId: 2 });
  const accept = jest.fn(() => null);
  const session = makeSession({
    entry,
    textEditService: {
      acceptSuggestion: accept,
      applyGrammarEdit: jest.fn(),
      syncManualAutoFixSuppression: jest.fn(),
    },
  });
  setCaret(root.firstElementChild!.firstChild!);
  session.refreshInteraction();
  const requestId = entry.requestId;
  entry.suggestions = ["Hello"];
  setCaret(root.lastElementChild!.firstChild!);
  expect(session.acceptSuggestion("Hello")).toBe(false);
  session.handlePredictionResponse({
    suggestionId: entry.id,
    requestId,
    predictions: ["Hello"],
    text: "hel",
    nextChar: "",
    lang: "en_US",
    tabId: 1,
    frameId: 0,
  });
  expect(entry.suggestions).toEqual([]);
  expect(accept).not.toHaveBeenCalled();
  expect(root.textContent).toBe("helhel");
  setCaret(root.firstElementChild!.firstChild!);
  expect(session.refreshInteraction()).toBe(true);
});

test("a caret move without a text change dismisses a contenteditable menu", () => {
  // Focus puts the caret at the start: the menu is for an empty before-cursor text.
  const root = createEditor("<p>We saw teh cat.</p><p>Second line.</p>");
  const fullText = () => {
    const snapshot = TextTargetAdapter.snapshot(root);
    return `${snapshot.beforeCursor}${snapshot.afterCursor}`;
  };
  setCaret(root.firstElementChild!.firstChild!, 0);
  const entry = createSuggestionEntry({
    elem: root,
    suggestions: ["We"],
    visibleSuggestionBeforeCursorText: "",
    visibleSuggestionFullText: fullText(),
  });
  const dismissEntry = jest.fn();
  const session = makeSession({ entry });

  // The page moves the caret after "We saw": a Space must not accept "We" there.
  setCaret(root.firstElementChild!.firstChild!, "We saw".length);
  session.reconcileSelection({ dismissEntry });
  expect(dismissEntry).toHaveBeenCalledTimes(1);

  // Typing that reaches the selection before its keydown keeps the menu.
  root.firstElementChild!.firstChild!.textContent = "We saw teh cat.";
  entry.visibleSuggestionBeforeCursorText = "We s";
  entry.visibleSuggestionFullText = "We s";
  setCaret(root.firstElementChild!.firstChild!, "We sa".length);
  session.reconcileSelection({ dismissEntry });
  expect(dismissEntry).toHaveBeenCalledTimes(1);
});

test("a response for a caret place that the page moved away from is not shown", () => {
  // Focus asks for predictions at the start; the page then puts the caret after "We saw".
  const root = createEditor("<p>We saw teh cat.</p>");
  const text = root.firstElementChild!.firstChild!;
  const renderMenu = jest.fn();
  const entry = createSuggestionEntry({ elem: root, requestId: 2 });
  const session = makeSession({ entry, renderMenu });
  const response = (requestId: number, before: string, nextChar: string) =>
    partialResponse({
      requestId,
      suggestionId: entry.id,
      predictions: ["We"],
      text: before,
      nextChar,
    });

  setCaret(text, "We saw".length);
  session.handlePredictionResponse(response(2, "", "W"));
  expect(entry.suggestions).toEqual([]);
  expect(renderMenu).not.toHaveBeenCalled();

  // Typing after the request changes only the text before the caret: still shown.
  entry.requestId = 3;
  session.handlePredictionResponse(response(3, "We sa", " "));
  expect(entry.suggestions).toEqual(["We"]);
  expect(renderMenu).toHaveBeenCalledTimes(1);
});

test("only a pause for a site list starts the site list grace", () => {
  const input = document.createElement("input");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "true");
  document.body.append(input);
  // A visible site list while the caret is in code: the pause comes from the code context.
  const canInteract = jest.fn((_yielding: boolean) => ({
    displaySuggestions: false,
    reason: "code" as const,
  }));
  const session = makeSession({
    entry: createSuggestionEntry({ elem: input as SuggestionEntry["elem"] }),
    canInteract,
  });
  session.refreshInteraction();
  session.refreshInteraction();
  expect(canInteract.mock.calls).toEqual([[false], [false]]);
  input.remove();
});

test("clears suggestions and warns when editor target refuses suggestion acceptance", () => {
  const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  const hideMenu = jest.fn();
  const root = createEditor("<p>fun</p>");
  setCaret(root.firstElementChild!.firstChild!, 3);
  const entry = createSuggestionEntry({
    elem: root,
    suggestions: ["function "],
    selectedIndex: 0,
  });
  const session = makeSession({
    entry,
    hideMenu,
    textEditService: {
      acceptSuggestion: jest.fn(() => null),
      applyGrammarEdit: jest.fn(),
      syncManualAutoFixSuppression: jest.fn(),
    },
  });
  try {
    expect(session.acceptSuggestion("function ")).toBe(false);
    expect(entry.suggestions).toEqual([]);
    expect(hideMenu).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      "[SuggestionEntrySession] Suggestion acceptance refused by editor target",
      expect.objectContaining({ suggestionId: entry.id, tagName: "DIV" }),
    );
  } finally {
    warnSpy.mockRestore();
  }
});

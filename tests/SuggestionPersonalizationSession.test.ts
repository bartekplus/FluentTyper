import { afterEach, describe, expect, jest, test } from "bun:test";
import type { ContentScriptPredictRequestContext } from "../src/core/domain/messageTypes";
import { SuggestionManagerRuntime } from "../src/adapters/chrome/content-script/suggestions/SuggestionManagerRuntime";
import type { SuggestionPersonalization } from "../src/adapters/chrome/content-script/suggestions/types";
import { createRuntimeOptions, querySuggestionMenuItemByIndex } from "./suggestionTestUtils";

const activeManagers: SuggestionManagerRuntime[] = [];

afterEach(() => {
  while (activeManagers.length > 0) {
    activeManagers.pop()?.detachAllHelpers();
  }
  document.body.innerHTML = "";
});

async function waitForNextPredictionRequest(
  mock: jest.Mock<(context: ContentScriptPredictRequestContext) => void>,
): Promise<ContentScriptPredictRequestContext> {
  const baseline = mock.mock.calls.length;
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (mock.mock.calls.length > baseline) {
      const last = mock.mock.calls.at(-1)?.[0];
      if (last) {
        return last;
      }
    }
    await Bun.sleep(5);
  }
  throw new Error("Expected getPrediction call");
}

describe("SuggestionEntrySession personalization events", () => {
  test("sends resolved prediction language, previous word, and skipped top candidate on acceptance", async () => {
    const input = document.createElement("input");
    input.type = "text";
    document.body.appendChild(input);
    input.focus();

    const getPrediction = jest.fn<(context: ContentScriptPredictRequestContext) => void>();
    const acceptedCalls: Parameters<SuggestionPersonalization["recordSuggestionAccepted"]>[0][] =
      [];
    const revertedCalls: string[] = [];
    const personalization: SuggestionPersonalization = {
      recordSuggestionAccepted: (args) => {
        acceptedCalls.push(args);
        return `evt-${acceptedCalls.length}`;
      },
      recordSuggestionReverted: (eventId) => {
        revertedCalls.push(eventId);
      },
    };

    const manager = new SuggestionManagerRuntime(
      createRuntimeOptions({
        lang: "auto_detect",
        getPrediction,
        personalization,
        insertSpaceAfterAutocomplete: true,
      }),
    );
    activeManagers.push(manager);
    manager.queryAndAttachHelper();

    const pending = waitForNextPredictionRequest(getPrediction);
    input.value = "best r";
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
    const req = await pending;

    // The background resolves auto_detect -> en_US on the prediction response before updateLangConfig.
    manager.fulfillPrediction({
      suggestionId: req.suggestionId,
      requestId: req.requestId,
      tabId: 1,
      frameId: 0,
      text: req.text,
      nextChar: req.nextChar,
      lang: "en_US",
      predictions: ["results ", "regards "],
    });

    const secondItem = querySuggestionMenuItemByIndex(1);
    expect(secondItem).not.toBeNull();
    secondItem!.click();

    expect(acceptedCalls).toEqual([
      {
        suggestion: "regards ",
        triggerText: "r",
        language: "en_US",
        previousWord: "best",
        rejectedTopSuggestion: "results ",
      },
    ]);
    expect(revertedCalls).toEqual([]);
  });

  test("reverts personalization when Backspace deletes into the accepted word, but not on trailing space only", async () => {
    const input = document.createElement("input");
    input.type = "text";
    document.body.appendChild(input);
    input.focus();

    const getPrediction = jest.fn<(context: ContentScriptPredictRequestContext) => void>();
    const revertedCalls: string[] = [];
    const personalization: SuggestionPersonalization = {
      recordSuggestionAccepted: () => "evt-backspace",
      recordSuggestionReverted: (eventId) => {
        revertedCalls.push(eventId);
      },
    };

    const manager = new SuggestionManagerRuntime(
      createRuntimeOptions({
        lang: "en_US",
        getPrediction,
        personalization,
        insertSpaceAfterAutocomplete: true,
      }),
    );
    activeManagers.push(manager);
    manager.queryAndAttachHelper();

    const pending = waitForNextPredictionRequest(getPrediction);
    input.value = "the th";
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
    const req = await pending;

    manager.fulfillPrediction({
      suggestionId: req.suggestionId,
      requestId: req.requestId,
      tabId: 1,
      frameId: 0,
      text: req.text,
      nextChar: req.nextChar,
      lang: "en_US",
      predictions: ["these "],
    });

    const firstItem = querySuggestionMenuItemByIndex(0);
    expect(firstItem).not.toBeNull();
    firstItem!.click();
    expect(input.value).toBe("the these ");

    // First Backspace removes only the trailing space: keep the learned acceptance.
    input.value = "the these";
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(
      new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }),
    );
    expect(revertedCalls).toEqual([]);

    // Second Backspace deletes into the accepted word: revert the acceptance.
    input.value = "the thes";
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(
      new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }),
    );
    expect(revertedCalls).toEqual(["evt-backspace"]);
  });

  test("does not learn a prefix-matched snippet when the editor fires input synchronously", async () => {
    const input = document.createElement("input");
    input.type = "text";
    document.body.appendChild(input);
    input.focus();

    const getPrediction = jest.fn<(context: ContentScriptPredictRequestContext) => void>();
    const acceptedCalls: Parameters<SuggestionPersonalization["recordSuggestionAccepted"]>[0][] =
      [];
    const personalization: SuggestionPersonalization = {
      recordSuggestionAccepted: (args) => {
        acceptedCalls.push(args);
        return `evt-${acceptedCalls.length}`;
      },
      recordSuggestionReverted: () => undefined,
    };

    const manager = new SuggestionManagerRuntime(
      createRuntimeOptions({
        lang: "en_US",
        getPrediction,
        personalization,
        insertSpaceAfterAutocomplete: true,
      }),
    );
    activeManagers.push(manager);
    manager.queryAndAttachHelper();

    const pending = waitForNextPredictionRequest(getPrediction);
    input.value = "best em";
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
    const req = await pending;

    // Prefix-matched snippet: triggerText is "em", shortcut is "email".
    manager.fulfillPrediction({
      suggestionId: req.suggestionId,
      requestId: req.requestId,
      tabId: 1,
      frameId: 0,
      text: req.text,
      nextChar: req.nextChar,
      lang: "en_US",
      predictions: ["email ", "zebrakite@example.com "],
      snippetShortcuts: [null, "email"],
    });

    const snippetItem = querySuggestionMenuItemByIndex(1);
    expect(snippetItem).not.toBeNull();
    snippetItem!.click();

    expect(input.value).toBe("best zebrakite@example.com ");
    expect(acceptedCalls).toEqual([]);
  });

  test("does not revert personalization when typing continues before a later Backspace", async () => {
    const input = document.createElement("input");
    input.type = "text";
    document.body.appendChild(input);
    input.focus();

    const getPrediction = jest.fn<(context: ContentScriptPredictRequestContext) => void>();
    const revertedCalls: string[] = [];
    const personalization: SuggestionPersonalization = {
      recordSuggestionAccepted: () => "evt-keep",
      recordSuggestionReverted: (eventId) => {
        revertedCalls.push(eventId);
      },
    };

    const manager = new SuggestionManagerRuntime(
      createRuntimeOptions({
        lang: "en_US",
        getPrediction,
        personalization,
        insertSpaceAfterAutocomplete: true,
      }),
    );
    activeManagers.push(manager);
    manager.queryAndAttachHelper();

    const pending = waitForNextPredictionRequest(getPrediction);
    input.value = "th";
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
    const req = await pending;

    manager.fulfillPrediction({
      suggestionId: req.suggestionId,
      requestId: req.requestId,
      tabId: 1,
      frameId: 0,
      text: req.text,
      nextChar: req.nextChar,
      lang: "en_US",
      predictions: ["these "],
    });

    querySuggestionMenuItemByIndex(0)!.click();
    expect(input.value).toBe("these ");

    // Continue typing a new word, then press Backspace: should not revert "these".
    input.value = "these a";
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
    input.value = "these ";
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(
      new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }),
    );
    expect(revertedCalls).toEqual([]);
  });
});

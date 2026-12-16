import { afterEach, describe, expect, test } from "bun:test";
import { mod } from "./fakeLibPresage.js";
import { PresageHandler } from "../src/adapters/chrome/background/PresageHandler";
import { predictionConfig, runPrediction } from "./support/predictionConfig";

function predict(
  text: string,
  overrides: Parameters<typeof predictionConfig>[0] = {},
  lang = "en_US",
) {
  const handler = new PresageHandler(mod);
  handler.setConfig(predictionConfig({ emojiSuggestions: true, ...overrides }));
  return runPrediction(handler, text, "", lang);
}

afterEach(() => {
  mod.PresageCallback.predictions = [];
});

describe("PresageHandler emoji suggestions (#504)", () => {
  test("shows no emoji when the setting is off", async () => {
    mod.PresageCallback.predictions = ["fire", "fireplace"];
    await expect(predict("fire", { emojiSuggestions: false })).resolves.toEqual({
      predictions: ["fire", "fireplace"],
    });
  });

  test("puts emoji after the words and keeps them inside the suggestion count", async () => {
    mod.PresageCallback.predictions = ["fire", "fireplace", "firewall"];
    const { predictions, snippetShortcuts } = await predict("fire", { numSuggestions: 3 });
    expect(predictions).toHaveLength(3);
    expect(predictions.slice(0, 1)).toEqual(["fire"]);
    expect(predictions.at(-2)).toBe("🔥");
    expect(snippetShortcuts?.slice(0, 1)).toEqual([null]);
    expect(snippetShortcuts?.at(-2)).toBe("fire");
  });

  test("emoji last never take the only slot from the top word", async () => {
    mod.PresageCallback.predictions = ["fire", "fireplace"];
    await expect(predict("fire", { numSuggestions: 1 })).resolves.toEqual({
      predictions: ["fire"],
    });
    mod.PresageCallback.predictions = [];
    const { predictions } = await predict("fire", { numSuggestions: 1 });
    expect(predictions).toEqual(["🔥"]);
  });

  test("a typed snippet shortcut keeps its expansion first, with no emoji", async () => {
    mod.PresageCallback.predictions = ["Best, Bart", "sign", "signal"];
    const { predictions } = await predict("sig", {
      emojiFirst: true,
      textExpansions: [["sig", "Best, Bart"]] as unknown as Array<[string, object]>,
    });
    expect(predictions).toEqual(["Best, Bart", "sign", "signal"]);
  });

  test("emoji never push the user's snippets out of the list", async () => {
    mod.PresageCallback.predictions = ["fire", "fireplace", "firewall"];
    const { predictions } = await predict("fire", {
      numSuggestions: 3,
      textExpansions: [["firealarm", "Call 112"]] as unknown as Array<[string, object]>,
    });
    expect(predictions).toEqual(["fire", "Call 112", "🔥"]);
  });

  test("emoji first keeps the top word when the list is short", async () => {
    mod.PresageCallback.predictions = ["fire", "fireplace"];
    const { predictions } = await predict("fire", { emojiFirst: true, numSuggestions: 2 });
    expect(predictions).toEqual(["🔥", "fire"]);
  });

  test("puts emoji first when asked, above an exact dictionary word", async () => {
    mod.PresageCallback.predictions = ["fire", "fireplace"];
    const { predictions } = await predict("fire", { emojiFirst: true });
    expect(predictions[0]).toBe("🔥");
    expect(predictions).toContain("fire");
  });

  test("emoji first keeps the exact word ahead of longer words", async () => {
    mod.PresageCallback.predictions = ["fireplace", "fire", "firewall"];
    const { predictions } = await predict("fire", { emojiFirst: true, numSuggestions: 4 });
    expect(predictions[0]).toBe("🔥");
    expect(predictions.filter((text) => /\p{L}/u.test(text))).toEqual(["fire", "fireplace"]);
  });

  test("a finished word gets no prefix matches: the -> no thermometer", async () => {
    mod.PresageCallback.predictions = ["the", "then", "there"];
    await expect(predict("the")).resolves.toEqual({ predictions: ["the", "then", "there"] });
    mod.PresageCallback.predictions = ["pizza"];
    const { predictions } = await predict("piz");
    expect(predictions).toContain("🍕");
  });

  test("works in every language, not only English", async () => {
    mod.PresageCallback.predictions = ["fire"];
    const { predictions } = await predict("fire", {}, "pl_PL");
    expect(predictions).toContain("🔥");
  });
});

describe("PresageHandler :shortcode emoji-only suggestions (#536)", () => {
  test("returns emoji-only suggestions up to numSuggestions when token starts with :", async () => {
    mod.PresageCallback.predictions = ["fire", "fireplace", "firewall"];
    const { predictions, snippetShortcuts } = await predict("hello :fire", {
      numSuggestions: 5,
      textExpansions: [["fire", "Do not expand"]] as unknown as Array<[string, object]>,
    });
    expect(predictions).toHaveLength(5);
    expect(predictions[0]).toBe("🔥");
    expect(predictions).not.toContain("fire");
    expect(predictions).not.toContain("Do not expand");
    expect(snippetShortcuts?.[0]).toBe("fire");
  });

  test("returns nothing when emojiSuggestions is off or shortcode mode is suppressed", async () => {
    mod.PresageCallback.predictions = ["fire"];
    await expect(predict("hello :fire", { emojiSuggestions: false })).resolves.toEqual({
      predictions: [],
    });

    const handler = new PresageHandler(mod);
    handler.setConfig(predictionConfig({ emojiSuggestions: true }));
    await expect(
      runPrediction(handler, "hello :fire", "", "en_US", { suppressEmojiShortcode: true }),
    ).resolves.toEqual({ predictions: [] });
  });

  test("supports underscores, +1/-1 aliases, and mid-token suffixes", async () => {
    const thumbsPrefix = await predict(":thumbs_", { numSuggestions: 2 });
    expect(thumbsPrefix.predictions).toEqual(["👍", "👎"]);

    const plusOne = await predict(":+1", { numSuggestions: 2 });
    expect(plusOne.predictions).toEqual(["👍"]);

    const handler = new PresageHandler(mod);
    handler.setConfig(predictionConfig({ emojiSuggestions: true }));
    const midToken = await runPrediction(handler, ":thu", "m", "en_US", undefined, "mbs_up");
    expect(midToken.predictions).toEqual(["👍"]);
  });

  test("respects insertSpaceAfterAutocomplete and ignores autoCapitalize", async () => {
    const { predictions } = await predict(":fire", {
      numSuggestions: 2,
      insertSpaceAfterAutocomplete: true,
      autoCapitalize: true,
    });
    expect(predictions[0]).toBe("🔥 ");
  });

  test("does not trigger for bare :, 1-char tokens, or mid-word colons", async () => {
    for (const input of [":", "hello :", "hello :f", "hello :D", "Note:fire", "12:30", "std::ok"]) {
      await expect(predict(input)).resolves.toEqual({ predictions: [] });
    }
  });

  test("works in non-English and textExpander languages", async () => {
    const pl = await predict(":fire", { numSuggestions: 3 }, "pl_PL");
    expect(pl.predictions[0]).toBe("🔥");
    const te = await predict(":fire", { numSuggestions: 3 }, "textExpander");
    expect(te.predictions[0]).toBe("🔥");
  });
});

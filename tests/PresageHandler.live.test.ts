import { createLiveConfig, createLiveHandler, runPrediction } from "./support/presageLive";

describe("PresageHandler live user dictionary", () => {
  test("custom words appear in suggestions when userDictionaryList is set", async () => {
    // Regression: DefaultDictionaryPredictor was accidentally removed from presage.xml
    // causing custom words to be silently ignored (issue #341).
    const handler = await createLiveHandler();

    handler.setConfig({
      ...createLiveConfig([]),
      userDictionaryList: ["fluenttypertest"],
    });

    const result = await runPrediction(handler, "fluenttypert", "", "en_US");
    expect(result.predictions.map((p) => p.trim())).toContain("fluenttypertest");
  });

  test("a custom word shows from its first letters, not only when almost typed", async () => {
    const handler = await createLiveHandler();
    handler.setConfig({ ...createLiveConfig([]), userDictionaryList: ["fluenttyper"] });

    const result = await runPrediction(handler, "flue", "", "en_US");
    expect(result.predictions.map((p) => p.trim())).toContain("fluenttyper");
  });

  test("an unrelated custom word does not fill empty slots, a typo of one still finds it", async () => {
    const handler = await createLiveHandler();
    handler.setConfig({
      ...createLiveConfig([]),
      userDictionaryList: ["fluenttyper", "kubernetes"],
    });

    const fluent = await runPrediction(handler, "fluent", "", "en_US");
    expect(fluent.predictions.map((p) => p.trim())).not.toContain("kubernetes");
    const typo = await runPrediction(handler, "fluentyper", "", "en_US");
    expect(typo.predictions[0].trim()).toBe("fluenttyper");
  });
});

describe("PresageHandler live spelling corrections", () => {
  test("ranks a correction by how common it is after the context", async () => {
    const handler = await createLiveHandler();
    handler.setConfig(createLiveConfig([]));

    const result = await runPrediction(handler, "i went to teh", "", "en_US");
    expect(result.predictions[0].trim()).toBe("the");
  });
});

describe("PresageHandler live text expansion config refresh", () => {
  test("refreshes duplicate text expansions after runtime config changes", async () => {
    const handler = await createLiveHandler();

    handler.setConfig(createLiveConfig([["asap", "as soon as possible"]]));
    await expect(runPrediction(handler, "asap", "", "textExpander")).resolves.toEqual({
      predictions: ["as soon as possible "],
    });

    handler.setConfig(
      createLiveConfig([
        ["asap", "as soon as possible"],
        ["asap", "at some available point"],
      ]),
    );

    const refreshed = await runPrediction(handler, "asap", "", "textExpander");

    expect(refreshed.predictions).toHaveLength(2);
    expect(refreshed.predictions).toEqual(
      expect.arrayContaining(["as soon as possible ", "at some available point "]),
    );
  });
});

// Regression: a shortcut like "FF" or "abc" can make auto-detect settle on an unsupported
// language ("und"). That language has no engine, so the snippet for the typed shortcut
// was dropped and came back only after Backspace changed the word.
describe("PresageHandler live snippets in an undetermined language", () => {
  test("offers the snippets of the shortcut being typed", async () => {
    const handler = await createLiveHandler();
    handler.setConfig(createLiveConfig([["abc", "abcdef"]]));

    const exact = await runPrediction(handler, "Hello there abc", "", "und");
    expect(exact.predictions[0]).toBe("abcdef ");
    const prefix = await runPrediction(handler, "Hello there ab", "", "und");
    expect(prefix.predictions).toContain("abcdef ");
  });
});

describe("PresageHandler live personalized ranking", () => {
  test("promotes an existing tenth Presage candidate before the visible cutoff", async () => {
    const handler = await createLiveHandler({
      getPersonalizationSnapshot: () => ({
        en_US: {
          then: { display: "then", score: 3, updatedAtMs: 1_000 },
        },
      }),
      now: () => 1_000,
    });
    handler.setConfig({
      ...createLiveConfig([]),
      numSuggestions: 3,
      insertSpaceAfterAutocomplete: false,
      personalizationEnabled: true,
    });

    const result = await runPrediction(handler, "th", "", "en_US");

    expect(result.predictions).toEqual(["then", "the", "that"]);
  });

  test("keeps strong grammatical and typo context intact even for heavily learned words", async () => {
    const handler = await createLiveHandler({
      getPersonalizationSnapshot: () => ({
        en_US: {
          these: { display: "these", score: 100, updatedAtMs: 1_000 },
          tech: { display: "tech", score: 100, updatedAtMs: 1_000 },
        },
      }),
      now: () => 1_000,
    });
    handler.setConfig({
      ...createLiveConfig([]),
      numSuggestions: 3,
      insertSpaceAfterAutocomplete: false,
      personalizationEnabled: true,
    });

    const grammatical = await runPrediction(handler, "went to th", "", "en_US");
    expect(grammatical.predictions[0]).toBe("the");

    const typo = await runPrediction(handler, "i went to teh", "", "en_US");
    expect(typo.predictions[0]).toBe("the");
  });

  test("injects learned uncommon words outside Presage's top 10 and promotes learned bigrams", async () => {
    const handler = await createLiveHandler({
      getPersonalizationSnapshot: () => ({
        en_US: {
          kubernetes: { display: "kubernetes", score: 3, updatedAtMs: 1_000 },
          regards: { display: "regards", score: 2, updatedAtMs: 1_000 },
        },
      }),
      getPersonalizationBigramSnapshot: () => ({
        en_US: {
          "best regards": { score: 2, updatedAtMs: 1_000 },
        },
      }),
      now: () => 1_000,
    });
    handler.setConfig({
      ...createLiveConfig([]),
      numSuggestions: 3,
      insertSpaceAfterAutocomplete: false,
      personalizationEnabled: true,
    });

    const uncommon = await runPrediction(handler, "ku", "", "en_US");
    expect(uncommon.predictions[0]).toBe("kubernetes");

    const bigramInContext = await runPrediction(handler, "best r", "", "en_US");
    expect(bigramInContext.predictions[0]).toBe("regards");

    const bigramOutOfContext = await runPrediction(handler, "went to r", "", "en_US");
    expect(bigramOutOfContext.predictions[0]).not.toBe("regards");
  });

  test("does not inject a frequent word on 0-1 char prefixes when its pair score is below threshold", async () => {
    const handler = await createLiveHandler({
      getPersonalizationSnapshot: () => ({
        en_US: {
          kubernetes: { display: "kubernetes", score: 4, updatedAtMs: 1_000 },
        },
      }),
      getPersonalizationBigramSnapshot: () => ({
        en_US: {
          "use kubernetes": { score: 1, updatedAtMs: 1_000 },
        },
      }),
      now: () => 1_000,
    });
    handler.setConfig({
      ...createLiveConfig([]),
      numSuggestions: 3,
      minWordLengthToPredict: 0,
      insertSpaceAfterAutocomplete: false,
      personalizationEnabled: true,
    });

    const afterSpace = await runPrediction(handler, "use ", "", "en_US");
    expect(afterSpace.predictions).not.toContain("kubernetes");

    const oneChar = await runPrediction(handler, "use k", "", "en_US");
    expect(oneChar.predictions).not.toContain("kubernetes");
  });
});

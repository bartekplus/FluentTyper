import { rankPersonalizedCandidates } from "../src/core/domain/personalization/PersonalizationRanker";

describe("PersonalizationRanker", () => {
  const snapshot = {
    en_US: {
      beta: { display: "Beta", score: 2, updatedAtMs: 1_000 },
      gamma: { display: "gamma", score: 3, updatedAtMs: 1_000 },
      tied: { display: "tied", score: 2, updatedAtMs: 1_000 },
    },
    de_DE: {
      alpha: { display: "Alpha", score: 8, updatedAtMs: 1_000 },
    },
  };

  test("promotes eligible candidates by score without mutating input", () => {
    const candidates = ["alpha", "beta", "gamma", "delta"];
    expect(
      rankPersonalizedCandidates({
        candidates,
        language: "en_US",
        snapshot,
        nowMs: 1_000,
      }),
    ).toEqual(["gamma", "beta", "alpha", "delta"]);
    expect(candidates).toEqual(["alpha", "beta", "gamma", "delta"]);
  });

  test("does not promote after only one acceptance", () => {
    expect(
      rankPersonalizedCandidates({
        candidates: ["alpha", "once", "delta"],
        language: "en_US",
        snapshot: {
          en_US: { once: { display: "once", score: 1, updatedAtMs: 1_000 } },
        },
        nowMs: 1_000,
      }),
    ).toEqual(["alpha", "once", "delta"]);
  });

  test("promotes after two acceptances even after realistic decay below 2.0", () => {
    expect(
      rankPersonalizedCandidates({
        candidates: ["alpha", "beta", "twice"],
        language: "en_US",
        snapshot: {
          // Two acceptances separated by a few days decay slightly below 2.0.
          en_US: { twice: { display: "twice", score: 1.92, updatedAtMs: 1_000 } },
        },
        nowMs: 2_000,
      }),
    ).toEqual(["twice", "alpha", "beta"]);
  });

  test("preserves stable ties and unpersonalized order", () => {
    expect(
      rankPersonalizedCandidates({
        candidates: ["alpha", "tied", "beta", "delta"],
        language: "en_US",
        snapshot,
        nowMs: 1_000,
      }),
    ).toEqual(["tied", "beta", "alpha", "delta"]);
  });

  test("keeps pinned exact matches and expansions ahead of personalization", () => {
    expect(
      rankPersonalizedCandidates({
        candidates: ["exact", "gamma", "expansion", "alpha"],
        language: "en_US",
        snapshot,
        nowMs: 1_000,
        pinnedCandidates: new Set(["exact", "expansion"]),
      }),
    ).toEqual(["exact", "expansion", "gamma", "alpha"]);
  });

  test("isolates learned ranking by language", () => {
    expect(
      rankPersonalizedCandidates({
        candidates: ["beta", "alpha"],
        language: "de_DE",
        snapshot,
        nowMs: 1_000,
      }),
    ).toEqual(["alpha", "beta"]);
  });

  test("blends with Presage probabilities so strong context is not hijacked", () => {
    // "went to th": Presage strongly prefers "the" (8.45e-2) over "these" (1.26e-4).
    const ranked = rankPersonalizedCandidates({
      candidates: ["the", "their", "this", "these"],
      candidateProbabilities: [8.45e-2, 2.13e-3, 5.15e-4, 1.26e-4],
      language: "en_US",
      snapshot: {
        en_US: {
          these: { display: "these", score: 100, updatedAtMs: 1_000 },
        },
      },
      nowMs: 1_000,
      prefix: "th",
      previousWord: "to",
    });

    expect(ranked[0]).toBe("the");
    expect(ranked[1]).toBe("these");
  });

  test("applies bigram boost only after the matching preceding word", () => {
    const bigramSnapshot = {
      en_US: {
        "best regards": { score: 2, updatedAtMs: 1_000 },
      },
    };
    const unigramSnapshot = {
      en_US: {
        regards: { display: "regards", score: 2, updatedAtMs: 1_000 },
      },
    };

    const inContext = rankPersonalizedCandidates({
      candidates: ["results", "rates", "regards"],
      candidateProbabilities: [4.22e-4, 7.6e-5, 2.5e-6],
      language: "en_US",
      snapshot: unigramSnapshot,
      bigramSnapshot,
      nowMs: 1_000,
      prefix: "r",
      previousWord: "best",
    });
    const outOfContext = rankPersonalizedCandidates({
      candidates: ["results", "rates", "regards"],
      candidateProbabilities: [4.22e-4, 7.6e-5, 2.5e-6],
      language: "en_US",
      snapshot: unigramSnapshot,
      bigramSnapshot,
      nowMs: 1_000,
      prefix: "r",
      previousWord: "great",
    });

    expect(inContext[0]).toBe("regards");
    expect(outOfContext[0]).toBe("results");
  });

  test("injects eligible learned words missing from Presage's top-N pool on 2+ char prefix", () => {
    const ranked = rankPersonalizedCandidates({
      candidates: ["kurdish", "kuwait", "kudos"],
      candidateProbabilities: [8.99e-8, 3.68e-8, 3.39e-8],
      language: "en_US",
      snapshot: {
        en_US: {
          kubernetes: { display: "kubernetes", score: 3, updatedAtMs: 1_000 },
          github: { display: "GitHub", score: 3, updatedAtMs: 1_000 },
          kuberonce: { display: "kuberonce", score: 1, updatedAtMs: 1_000 },
        },
      },
      nowMs: 1_000,
      prefix: "ku",
    });

    expect(ranked).toContain("kubernetes");
    expect(ranked[0]).toBe("kubernetes");
    expect(ranked).not.toContain("kuberonce");
    expect(ranked).not.toContain("GitHub");
  });

  test("preserves intentional internal casing on injection and lowercases sentence-start display", () => {
    const rankedGitHub = rankPersonalizedCandidates({
      candidates: ["give", "girl"],
      candidateProbabilities: [1e-4, 5e-5],
      language: "en_US",
      snapshot: {
        en_US: {
          github: { display: "GitHub", score: 3, updatedAtMs: 1_000 },
        },
      },
      nowMs: 1_000,
      prefix: "gi",
    });
    const rankedHello = rankPersonalizedCandidates({
      candidates: ["help", "held"],
      candidateProbabilities: [1e-4, 5e-5],
      language: "en_US",
      snapshot: {
        en_US: {
          hello: { display: "Hello", score: 3, updatedAtMs: 1_000 },
        },
      },
      nowMs: 1_000,
      prefix: "he",
    });

    expect(rankedGitHub).toContain("GitHub");
    expect(rankedHello).toContain("hello");
    expect(rankedHello).not.toContain("Hello");
  });

  test("injects learned bigram continuation on next-word prediction after space", () => {
    const ranked = rankPersonalizedCandidates({
      candidates: ["you", "god"],
      candidateProbabilities: [1e-3, 5e-4],
      language: "en_US",
      snapshot: {
        en_US: {
          regards: { display: "regards", score: 3, updatedAtMs: 1_000 },
        },
      },
      bigramSnapshot: {
        en_US: {
          "best regards": { score: 3, updatedAtMs: 1_000 },
        },
      },
      nowMs: 1_000,
      prefix: "",
      previousWord: "best",
    });

    expect(ranked).toContain("regards");
    expect(ranked[0]).toBe("regards");
  });

  test("does not bypass the 2-char injection minimum when the matching pair score is below threshold", () => {
    const snapshotWithFrequentWord = {
      en_US: {
        kubernetes: { display: "kubernetes", score: 4, updatedAtMs: 1_000 },
      },
    };
    const singlePair = {
      en_US: {
        "use kubernetes": { score: 1, updatedAtMs: 1_000 },
      },
    };

    const nextWord = rankPersonalizedCandidates({
      candidates: ["the", "a", "it"],
      candidateProbabilities: [1e-2, 5e-3, 1e-3],
      language: "en_US",
      snapshot: snapshotWithFrequentWord,
      bigramSnapshot: singlePair,
      nowMs: 1_000,
      prefix: "",
      previousWord: "use",
    });
    const oneChar = rankPersonalizedCandidates({
      candidates: ["keep", "know", "kind"],
      candidateProbabilities: [1e-3, 5e-4, 1e-4],
      language: "en_US",
      snapshot: snapshotWithFrequentWord,
      bigramSnapshot: singlePair,
      nowMs: 1_000,
      prefix: "k",
      previousWord: "use",
    });

    expect(nextWord).not.toContain("kubernetes");
    expect(oneChar).not.toContain("kubernetes");
  });
});

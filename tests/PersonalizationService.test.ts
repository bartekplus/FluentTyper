import { jest } from "bun:test";
import { PersonalizationRepository } from "../src/core/application/personalization/PersonalizationRepository";
import { PersonalizationService } from "../src/core/application/personalization/PersonalizationService";
import type { StorageBackend } from "../src/core/application/storage/StorageBackend";
import { PERSONALIZATION_DECAY_WINDOW_MS } from "../src/core/domain/personalization/PersonalizationPolicy";

class CountingMemoryStorageBackend implements StorageBackend {
  values = new Map<string, string>();
  reads = 0;
  writes = 0;
  removes = 0;
  removeError: Error | null = null;
  saveError: Error | null = null;

  async get(key: string) {
    this.reads += 1;
    return this.values.get(key);
  }

  async set(key: string, value: string) {
    this.writes += 1;
    if (this.saveError) {
      throw this.saveError;
    }
    this.values.set(key, value);
  }

  async remove(key: string) {
    this.removes += 1;
    if (this.removeError) {
      throw this.removeError;
    }
    this.values.delete(key);
  }

  async getAll(prefix: string) {
    this.reads += 1;
    return Object.fromEntries(
      [...this.values.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => [key.slice(prefix.length), value]),
    );
  }
}

function accepted(eventId: string, suggestion = "hello", language = "en_US") {
  return {
    eventType: "suggestion_accepted" as const,
    eventId,
    suggestion,
    triggerText: "hel",
    language,
  };
}

describe("PersonalizationService", () => {
  test("loads, mutates, persists, restarts, and serves storage-free snapshots", async () => {
    const backend = new CountingMemoryStorageBackend();
    const repository = new PersonalizationRepository(backend);
    const service = new PersonalizationService({
      repository,
      isEnabled: () => true,
      now: () => 1_000,
    });

    await service.initialize();
    expect(await service.handleEvent(accepted("one"))).toBe(true);
    expect(await service.handleEvent(accepted("two"))).toBe(true);
    expect(service.getRankingSnapshot().en_US.hello.score).toBe(2);

    const readsBeforeSnapshot = backend.reads;
    service.getRankingSnapshot();
    service.getRankingSnapshot();
    expect(backend.reads).toBe(readsBeforeSnapshot);

    const restarted = new PersonalizationService({
      repository,
      isEnabled: () => true,
      now: () => 1_000,
    });
    await restarted.initialize();
    expect(restarted.getRankingSnapshot().en_US.hello.score).toBe(2);
  });

  test("serializes concurrent acceptances without losing updates", async () => {
    const backend = new CountingMemoryStorageBackend();
    const service = new PersonalizationService({
      repository: new PersonalizationRepository(backend),
      isEnabled: () => true,
      now: () => 1_000,
    });

    await Promise.all(
      Array.from({ length: 20 }, (_, index) => service.accept(accepted(`event-${index}`))),
    );
    expect(service.getRankingSnapshot().en_US.hello.score).toBe(20);
  });

  test("makes duplicate acceptance and reversal idempotent", async () => {
    const service = new PersonalizationService({
      repository: new PersonalizationRepository(new CountingMemoryStorageBackend()),
      isEnabled: () => true,
      now: () => 1_000,
    });

    expect(await service.accept(accepted("same"))).toBe(true);
    expect(await service.accept(accepted("same"))).toBe(false);
    expect(await service.revert("same")).toBe(true);
    expect(await service.revert("same")).toBe(false);
    expect(await service.revert("unknown")).toBe(false);
    expect(service.getRankingSnapshot()).toEqual({});
  });

  test("keeps newer acceptance evidence when reverting one event", async () => {
    let nowMs = 1_000;
    const service = new PersonalizationService({
      repository: new PersonalizationRepository(new CountingMemoryStorageBackend()),
      isEnabled: () => true,
      now: () => nowMs,
    });
    await service.accept(accepted("first"));
    nowMs += PERSONALIZATION_DECAY_WINDOW_MS;
    await service.accept(accepted("second"));

    expect(await service.revert("first")).toBe(true);
    expect(service.getRankingSnapshot().en_US.hello.score).toBeCloseTo(1, 5);
  });

  test("learns prototype-named words as own persisted entries", async () => {
    const backend = new CountingMemoryStorageBackend();
    const repository = new PersonalizationRepository(backend);
    const service = new PersonalizationService({
      repository,
      isEnabled: () => true,
      now: () => 1_000,
    });

    expect(await service.accept(accepted("constructor", "constructor"))).toBe(true);
    expect(await service.accept(accepted("__proto__", "__proto__"))).toBe(true);

    const restarted = new PersonalizationService({
      repository,
      isEnabled: () => true,
      now: () => 1_000,
    });
    await restarted.initialize();
    const words = restarted.getRankingSnapshot().en_US;
    expect(Object.hasOwn(words, "constructor")).toBe(true);
    // A plain string key reads the stored entry, not Object.prototype.constructor.
    const constructorKey: string = "constructor";
    expect(words[constructorKey].score).toBe(1);
    expect(Object.hasOwn(words, "__proto__")).toBe(true);
    expect(words.__proto__.score).toBe(1);
  });

  test("disabled mode and text expansions do not learn or persist events", async () => {
    const backend = new CountingMemoryStorageBackend();
    const isEnabled = jest.fn(() => false);
    const service = new PersonalizationService({
      repository: new PersonalizationRepository(backend),
      isEnabled,
      isTextExpansionTrigger: (trigger) => trigger.toLowerCase() === "asap",
      now: () => 1_000,
    });
    await service.initialize();
    const writesAfterRepair = backend.writes;

    expect(await service.accept(accepted("disabled"))).toBe(false);
    isEnabled.mockReturnValue(true);
    expect(
      await service.accept({
        ...accepted("expansion", "output"),
        triggerText: "ASAP",
      }),
    ).toBe(false);
    expect(service.getRankingSnapshot()).toEqual({});
    expect(backend.writes).toBe(writesAfterRepair);
  });

  test("clears persisted data and in-memory ranking immediately", async () => {
    const backend = new CountingMemoryStorageBackend();
    const service = new PersonalizationService({
      repository: new PersonalizationRepository(backend),
      isEnabled: () => true,
      now: () => 1_000,
    });
    await service.accept(accepted("one"));

    await service.clear();
    expect(service.getRankingSnapshot()).toEqual({});
    expect(backend.removes).toBe(1);
  });

  test("preserves in-memory ranking when persisted data cannot be cleared", async () => {
    const backend = new CountingMemoryStorageBackend();
    const service = new PersonalizationService({
      repository: new PersonalizationRepository(backend),
      isEnabled: () => true,
      now: () => 1_000,
    });
    await service.accept(accepted("one"));
    backend.removeError = new Error("remove denied");

    await expect(service.clear()).rejects.toThrow("remove denied");
    expect(service.getRankingSnapshot().en_US.hello.score).toBe(1);
  });

  test("repairs malformed persisted data without breaking initialization", async () => {
    const backend = new CountingMemoryStorageBackend();
    backend.values.set(
      "fluenttyper.personalization",
      JSON.stringify({
        version: 1,
        languages: {
          en_US: {
            valid: { display: "Valid", score: 2, updatedAtMs: 100 },
            bad: { display: "Bad", score: "no", updatedAtMs: 100 },
          },
        },
        recentEvents: {},
      }),
    );
    const service = new PersonalizationService({
      repository: new PersonalizationRepository(backend),
      isEnabled: () => true,
      now: () => 1_000,
    });

    await expect(service.initialize()).resolves.toBeUndefined();
    expect(service.getRankingSnapshot()).toEqual({
      en_US: { valid: { display: "Valid", score: 2, updatedAtMs: 100 } },
    });
    expect(backend.writes).toBe(1);
  });

  test("two acceptances separated by realistic time qualify for promotion", async () => {
    let nowMs = 1_000;
    const service = new PersonalizationService({
      repository: new PersonalizationRepository(new CountingMemoryStorageBackend()),
      isEnabled: () => true,
      now: () => nowMs,
    });

    await service.accept(accepted("first", "kubernetes"));
    nowMs += 7 * 24 * 60 * 60 * 1000; // 7 days later
    await service.accept(accepted("second", "kubernetes"));

    const words = await service.listWords(nowMs + 5_000);
    expect(words).toHaveLength(1);
    expect(words[0].normalizedWord).toBe("kubernetes");
    expect(words[0].promoted).toBe(true);
  });

  test("tracks bigrams, persists them across restart, and reverses them on undo", async () => {
    const backend = new CountingMemoryStorageBackend();
    const repository = new PersonalizationRepository(backend);
    const service = new PersonalizationService({
      repository,
      isEnabled: () => true,
      now: () => 1_000,
    });

    await service.accept({ ...accepted("b1", "regards"), previousWord: "Best" });
    await service.accept({ ...accepted("b2", "regards"), previousWord: "best" });
    expect(service.getBigramSnapshot().en_US["best regards"].score).toBe(2);

    const restarted = new PersonalizationService({
      repository,
      isEnabled: () => true,
      now: () => 1_000,
    });
    await restarted.initialize();
    expect(restarted.getBigramSnapshot().en_US["best regards"].score).toBe(2);

    expect(await restarted.revert("b2")).toBe(true);
    expect(restarted.getBigramSnapshot().en_US["best regards"].score).toBeCloseTo(1, 5);
    expect(await restarted.revert("b1")).toBe(true);
    expect(restarted.getBigramSnapshot()).toEqual({});
  });

  test("gently penalizes a skipped promoted top suggestion without touching unpromoted words", async () => {
    const service = new PersonalizationService({
      repository: new PersonalizationRepository(new CountingMemoryStorageBackend()),
      isEnabled: () => true,
      now: () => 1_000,
    });

    // Promote "these" (score 2) and leave "once" unpromoted (score 1).
    await service.accept({ ...accepted("t1", "these"), previousWord: "in" });
    await service.accept({ ...accepted("t2", "these"), previousWord: "in" });
    await service.accept(accepted("o1", "once"));

    await service.accept({
      ...accepted("pick-the", "the"),
      previousWord: "in",
      rejectedTopSuggestion: "these",
    });
    expect(service.getRankingSnapshot().en_US.these.score).toBeCloseTo(1.5, 5);
    expect(service.getBigramSnapshot().en_US["in these"].score).toBeCloseTo(1.5, 5);

    // Skipping an unpromoted word does not penalize it.
    await service.accept({
      ...accepted("pick-other", "other"),
      rejectedTopSuggestion: "once",
    });
    expect(service.getRankingSnapshot().en_US.once.score).toBe(1);
  });

  test("lists and removes individual learned words along with matching target bigrams", async () => {
    const backend = new CountingMemoryStorageBackend();
    const repository = new PersonalizationRepository(backend);
    const service = new PersonalizationService({
      repository,
      isEnabled: () => true,
      now: () => 1_000,
    });

    await service.accept({ ...accepted("e1", "regards"), previousWord: "best" });
    await service.accept({ ...accepted("e2", "regards"), previousWord: "best" });
    await service.accept(accepted("e3", "hello"));

    const before = await service.listWords(1_000);
    expect(before.map((item) => item.normalizedWord)).toEqual(["regards", "hello"]);
    expect(before[0].promoted).toBe(true);
    expect(before[1].promoted).toBe(false);

    expect(await service.removeWord("en_US", "regards")).toBe(true);
    expect(await service.removeWord("en_US", "missing")).toBe(false);
    expect(service.getRankingSnapshot().en_US.regards).toBeUndefined();
    expect(service.getBigramSnapshot()).toEqual({});
    expect((await service.listWords(1_000)).map((item) => item.normalizedWord)).toEqual(["hello"]);
  });

  test("preserves lowercase display against sentence-start capitalization and keeps internal caps", async () => {
    const service = new PersonalizationService({
      repository: new PersonalizationRepository(new CountingMemoryStorageBackend()),
      isEnabled: () => true,
      now: () => 1_000,
    });

    await service.accept(accepted("h1", "hello"));
    await service.accept(accepted("h2", "Hello"));
    expect(service.getRankingSnapshot().en_US.hello.display).toBe("hello");

    await service.accept(accepted("g1", "github"));
    await service.accept(accepted("g2", "GitHub"));
    expect(service.getRankingSnapshot().en_US.github.display).toBe("GitHub");
  });

  test("removeWord scrubs stored history, both bigram positions, and blocks late undo", async () => {
    const backend = new CountingMemoryStorageBackend();
    const repository = new PersonalizationRepository(backend);
    const service = new PersonalizationService({
      repository,
      isEnabled: () => true,
      now: () => 1_000,
    });

    await service.accept({ ...accepted("old-1", "zebrakite"), previousWord: "best" });
    await service.accept({ ...accepted("old-2", "zebrakite"), previousWord: "best" });
    await service.accept({ ...accepted("next-1", "next"), previousWord: "zebrakite" });

    expect(await service.removeWord("en_US", "zebrakite")).toBe(true);

    // Zero trace of the removed word remains in serialized storage or bigram snapshots.
    const serialized = backend.values.get("fluenttyper.personalization") ?? "";
    expect(serialized).not.toContain("zebrakite");
    expect(service.getBigramSnapshot()).toEqual({});
    expect(service.getRankingSnapshot().en_US.next.score).toBe(1);

    // Re-learning the word and replaying an undo for the deleted old event must not subtract.
    await service.accept({ ...accepted("new-1", "zebrakite"), previousWord: "best" });
    expect(await service.revert("old-1")).toBe(false);
    expect(service.getRankingSnapshot().en_US.zebrakite.score).toBe(1);
    expect(service.getBigramSnapshot().en_US["best zebrakite"].score).toBe(1);
  });

  test("keeps removal retryable when storage save fails", async () => {
    const backend = new CountingMemoryStorageBackend();
    const repository = new PersonalizationRepository(backend);
    const service = new PersonalizationService({
      repository,
      isEnabled: () => true,
      now: () => 1_000,
    });

    await service.accept(accepted("w1", "kubernetes"));
    backend.saveError = new Error("quota exceeded");
    await expect(service.removeWord("en_US", "kubernetes")).rejects.toThrow("quota exceeded");

    // In-memory state stays intact so a retry actually writes and removes the word.
    expect(service.getRankingSnapshot().en_US.kubernetes.score).toBe(1);

    backend.saveError = null;
    expect(await service.removeWord("en_US", "kubernetes")).toBe(true);
    expect(service.getRankingSnapshot()).toEqual({});

    const restarted = new PersonalizationService({
      repository,
      isEnabled: () => true,
      now: () => 1_000,
    });
    await restarted.initialize();
    expect(restarted.getRankingSnapshot()).toEqual({});
  });

  test("reverses skipped-suggestion penalties once on undo so redo applies them only once", async () => {
    const service = new PersonalizationService({
      repository: new PersonalizationRepository(new CountingMemoryStorageBackend()),
      isEnabled: () => true,
      now: () => 1_000,
    });

    await service.accept({ ...accepted("r1", "regards"), previousWord: "best" });
    await service.accept({ ...accepted("r2", "regards"), previousWord: "best" });
    await service.accept({ ...accepted("r3", "regards"), previousWord: "best" });
    expect(service.getRankingSnapshot().en_US.regards.score).toBe(3);
    expect(service.getBigramSnapshot().en_US["best regards"].score).toBe(3);

    // Choose "results" while skipping "regards" -> both drop from 3.0 to 2.5.
    await service.accept({
      ...accepted("pick-1", "results"),
      previousWord: "best",
      rejectedTopSuggestion: "regards",
    });
    expect(service.getRankingSnapshot().en_US.regards.score).toBeCloseTo(2.5, 5);
    expect(service.getBigramSnapshot().en_US["best regards"].score).toBeCloseTo(2.5, 5);

    // Undo restores both back to 3.0 (and a second undo is a no-op).
    expect(await service.revert("pick-1")).toBe(true);
    expect(await service.revert("pick-1")).toBe(false);
    expect(service.getRankingSnapshot().en_US.regards.score).toBeCloseTo(3, 5);
    expect(service.getBigramSnapshot().en_US["best regards"].score).toBeCloseTo(3, 5);

    // Redo (new eventId, as Google Docs does) applies the penalty once -> 2.5, not 2.0.
    await service.accept({
      ...accepted("pick-2", "results"),
      previousWord: "best",
      rejectedTopSuggestion: "regards",
    });
    expect(service.getRankingSnapshot().en_US.regards.score).toBeCloseTo(2.5, 5);
    expect(service.getBigramSnapshot().en_US["best regards"].score).toBeCloseTo(2.5, 5);
  });
});

describe("PersonalizationRepository", () => {
  test("loads, saves, and clears the dedicated record", async () => {
    const backend = new CountingMemoryStorageBackend();
    const repository = new PersonalizationRepository(backend);
    const store = {
      version: 1 as const,
      languages: {
        en_US: {
          hello: { display: "Hello", score: 2, updatedAtMs: 100 },
        },
      },
      recentEvents: {},
    };

    await repository.save(store);
    await expect(repository.load()).resolves.toEqual(store);
    await repository.clear();
    await expect(repository.load()).resolves.toBeUndefined();
  });

  test("treats unreadable data as empty", async () => {
    const backend = new CountingMemoryStorageBackend();
    backend.values.set("fluenttyper.personalization", "{invalid");
    const repository = new PersonalizationRepository(backend);
    await expect(repository.load()).resolves.toBeUndefined();
  });
});

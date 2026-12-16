import {
  calculateEffectivePersonalizationScore,
  choosePersonalizationDisplay,
  createEmptyPersonalizationStore,
  formatPersonalizationBigramKey,
  isPersonalizationLanguage,
  isValidEventId,
  normalizePersonalizationWord,
  parsePersonalizationBigramKey,
  PERSONALIZATION_OVERRIDE_PENALTY,
  PERSONALIZATION_PROMOTION_THRESHOLD,
  prunePersonalizationBigrams,
  prunePersonalizationLanguage,
  sanitizePersonalizationStore,
  trimRecentEvents,
} from "@core/domain/personalization/PersonalizationPolicy";
import { defineOwnProperty, getOwnProperty } from "@core/domain/guards";
import { serialQueue } from "@core/domain/serialQueue";
import type {
  PersonalizationBigram,
  PersonalizationBigramSnapshot,
  PersonalizationEvent,
  PersonalizationRankingSnapshot,
  PersonalizationStoreV1,
  PersonalizationWordSummary,
} from "@core/domain/personalization/types";
import type { PersonalizationRepository } from "./PersonalizationRepository";

interface PersonalizationServiceOptions {
  repository: PersonalizationRepository;
  isEnabled: () => boolean | Promise<boolean>;
  isTextExpansionTrigger?: (triggerText: string) => boolean | Promise<boolean>;
  now?: () => number;
}

export class PersonalizationService {
  private readonly repository: PersonalizationRepository;
  private readonly isEnabled: PersonalizationServiceOptions["isEnabled"];
  private readonly isTextExpansionTrigger: NonNullable<
    PersonalizationServiceOptions["isTextExpansionTrigger"]
  >;
  private readonly now: NonNullable<PersonalizationServiceOptions["now"]>;
  private store = createEmptyPersonalizationStore();
  private snapshot: PersonalizationRankingSnapshot = Object.freeze({});
  private bigramSnapshot: PersonalizationBigramSnapshot = Object.freeze({});
  private initializationPromise: Promise<void> | null = null;
  private readonly mutationQueue = serialQueue();

  constructor(options: PersonalizationServiceOptions) {
    this.repository = options.repository;
    this.isEnabled = options.isEnabled;
    this.isTextExpansionTrigger = options.isTextExpansionTrigger ?? (() => false);
    this.now = options.now ?? Date.now;
  }

  async initialize(): Promise<void> {
    if (!this.initializationPromise) {
      this.initializationPromise = this.loadInitialStore();
    }
    await this.initializationPromise;
  }

  getRankingSnapshot(): PersonalizationRankingSnapshot {
    return this.snapshot;
  }

  getBigramSnapshot(): PersonalizationBigramSnapshot {
    return this.bigramSnapshot;
  }

  async listWords(nowMs: number = this.now()): Promise<PersonalizationWordSummary[]> {
    await this.initialize();
    const items: PersonalizationWordSummary[] = [];
    for (const [language, words] of Object.entries(this.snapshot)) {
      for (const [normalizedWord, word] of Object.entries(words)) {
        const effectiveScore = calculateEffectivePersonalizationScore(word, nowMs);
        items.push({
          language,
          normalizedWord,
          display: word.display,
          effectiveScore,
          updatedAtMs: word.updatedAtMs,
          promoted: effectiveScore >= PERSONALIZATION_PROMOTION_THRESHOLD,
        });
      }
    }
    items.sort(
      (left, right) =>
        right.effectiveScore - left.effectiveScore ||
        right.updatedAtMs - left.updatedAtMs ||
        left.display.localeCompare(right.display),
    );
    return items;
  }

  async removeWord(language: string, normalizedWord: string): Promise<boolean> {
    return this.serializeMutation(async () => {
      if (!isPersonalizationLanguage(language)) {
        return false;
      }
      const normalized = normalizePersonalizationWord(normalizedWord, language);
      if (!normalized) {
        return false;
      }
      const key = normalized.normalizedWord;
      const existingLanguageWords = getOwnProperty(this.store.languages, language);
      const existingLanguageBigrams = this.store.bigrams
        ? getOwnProperty(this.store.bigrams, language)
        : undefined;
      const hasWord = Boolean(existingLanguageWords && getOwnProperty(existingLanguageWords, key));
      const matchingBigramKeys = existingLanguageBigrams
        ? Object.keys(existingLanguageBigrams).filter((bigramKey) => {
            const parsed = parsePersonalizationBigramKey(bigramKey);
            return parsed?.[1] === key;
          })
        : [];

      if (!hasWord && matchingBigramKeys.length === 0) {
        return false;
      }

      const next = structuredClone(this.store);
      const languageWords = getOwnProperty(next.languages, language);
      if (languageWords && getOwnProperty(languageWords, key)) {
        delete languageWords[key];
        if (Object.keys(languageWords).length === 0) {
          delete next.languages[language];
        }
      }
      if (next.bigrams && matchingBigramKeys.length > 0) {
        const languageBigrams = getOwnProperty(next.bigrams, language);
        if (languageBigrams) {
          for (const bigramKey of matchingBigramKeys) {
            delete languageBigrams[bigramKey];
          }
          if (Object.keys(languageBigrams).length === 0) {
            delete next.bigrams[language];
          }
        }
        if (Object.keys(next.bigrams).length === 0) {
          delete next.bigrams;
        }
      }
      await this.commit(next);
      return true;
    });
  }

  async handleEvent(event: PersonalizationEvent): Promise<boolean> {
    if (event.eventType === "suggestion_accepted") {
      return this.accept(event);
    }
    return this.revert(event.eventId);
  }

  async accept(event: Extract<PersonalizationEvent, { eventType: "suggestion_accepted" }>) {
    return this.serializeMutation(async () => {
      if (
        !isValidEventId(event.eventId) ||
        !(await this.safeIsEnabled()) ||
        getOwnProperty(this.store.recentEvents, event.eventId)
      ) {
        return false;
      }

      const normalized = normalizePersonalizationWord(event.suggestion, event.language);
      if (!normalized || (await this.safeIsTextExpansionTrigger(event.triggerText))) {
        return false;
      }

      const nowMs = this.now();
      const next = structuredClone(this.store);
      const languageWords = getOwnProperty(next.languages, event.language) ?? {};
      const current = getOwnProperty(languageWords, normalized.normalizedWord);
      defineOwnProperty(languageWords, normalized.normalizedWord, {
        display: choosePersonalizationDisplay(
          current?.display,
          normalized.display,
          normalized.normalizedWord,
        ),
        score: (current ? calculateEffectivePersonalizationScore(current, nowMs) : 0) + 1,
        updatedAtMs: nowMs,
      });

      const normalizedPrev = event.previousWord
        ? normalizePersonalizationWord(event.previousWord, event.language)
        : null;
      let bigramKey: string | undefined;
      if (normalizedPrev) {
        bigramKey = formatPersonalizationBigramKey(
          normalizedPrev.normalizedWord,
          normalized.normalizedWord,
        );
        next.bigrams ??= {};
        const languageBigrams = getOwnProperty(next.bigrams, event.language) ?? {};
        const currentBigram = getOwnProperty(languageBigrams, bigramKey);
        defineOwnProperty(languageBigrams, bigramKey, {
          score:
            (currentBigram ? calculateEffectivePersonalizationScore(currentBigram, nowMs) : 0) + 1,
          updatedAtMs: nowMs,
        });
        defineOwnProperty(
          next.bigrams,
          event.language,
          prunePersonalizationBigrams(languageBigrams, nowMs),
        );
      }

      // Gentle demotion when the user explicitly skips a promoted top candidate for another word.
      const normalizedRejected = event.rejectedTopSuggestion
        ? normalizePersonalizationWord(event.rejectedTopSuggestion, event.language)
        : null;
      if (normalizedRejected && normalizedRejected.normalizedWord !== normalized.normalizedWord) {
        const rejectedWord = getOwnProperty(languageWords, normalizedRejected.normalizedWord);
        if (rejectedWord) {
          const effectiveRejected = calculateEffectivePersonalizationScore(rejectedWord, nowMs);
          if (effectiveRejected >= PERSONALIZATION_PROMOTION_THRESHOLD) {
            const penalizedScore = effectiveRejected - PERSONALIZATION_OVERRIDE_PENALTY;
            if (penalizedScore <= Number.EPSILON) {
              delete languageWords[normalizedRejected.normalizedWord];
            } else {
              defineOwnProperty(languageWords, normalizedRejected.normalizedWord, {
                ...rejectedWord,
                score: penalizedScore,
                updatedAtMs: nowMs,
              });
            }
          }
        }
        if (normalizedPrev && next.bigrams) {
          const languageBigrams = getOwnProperty(next.bigrams, event.language);
          if (languageBigrams) {
            const rejectedBigramKey = formatPersonalizationBigramKey(
              normalizedPrev.normalizedWord,
              normalizedRejected.normalizedWord,
            );
            const rejectedBigram = getOwnProperty(languageBigrams, rejectedBigramKey);
            if (rejectedBigram) {
              const effectiveBigram = calculateEffectivePersonalizationScore(rejectedBigram, nowMs);
              if (effectiveBigram >= PERSONALIZATION_PROMOTION_THRESHOLD) {
                const penalizedBigram = effectiveBigram - PERSONALIZATION_OVERRIDE_PENALTY;
                if (penalizedBigram <= Number.EPSILON) {
                  delete languageBigrams[rejectedBigramKey];
                } else {
                  defineOwnProperty(languageBigrams, rejectedBigramKey, {
                    score: penalizedBigram,
                    updatedAtMs: nowMs,
                  });
                }
              }
            }
            if (Object.keys(languageBigrams).length === 0) {
              delete next.bigrams[event.language];
              if (Object.keys(next.bigrams).length === 0) {
                delete next.bigrams;
              }
            }
          }
        }
      }

      defineOwnProperty(
        next.languages,
        event.language,
        prunePersonalizationLanguage(languageWords, nowMs),
      );
      defineOwnProperty(next.recentEvents, event.eventId, {
        language: event.language,
        normalizedWord: normalized.normalizedWord,
        ...(bigramKey ? { bigramKey } : {}),
        acceptedAtMs: nowMs,
        applied: true,
      });
      next.recentEvents = trimRecentEvents(next.recentEvents);
      await this.commit(next);
      return true;
    });
  }

  async revert(eventId: string): Promise<boolean> {
    return this.serializeMutation(async () => {
      if (!isValidEventId(eventId)) {
        return false;
      }
      const recentEvent = getOwnProperty(this.store.recentEvents, eventId);
      if (!recentEvent?.applied) {
        return false;
      }

      const nowMs = this.now();
      const next = structuredClone(this.store);
      const nextEvent = next.recentEvents[eventId];
      const acceptedContribution = calculateEffectivePersonalizationScore(
        { score: 1, updatedAtMs: nextEvent.acceptedAtMs },
        nowMs,
      );

      const languageWords = getOwnProperty(next.languages, nextEvent.language);
      const word = languageWords
        ? getOwnProperty(languageWords, nextEvent.normalizedWord)
        : undefined;
      if (word && languageWords) {
        const reversedScore =
          calculateEffectivePersonalizationScore(word, nowMs) - acceptedContribution;
        if (reversedScore <= Number.EPSILON) {
          delete languageWords[nextEvent.normalizedWord];
        } else {
          defineOwnProperty(languageWords, nextEvent.normalizedWord, {
            ...word,
            score: reversedScore,
            updatedAtMs: nowMs,
          });
        }
        if (Object.keys(languageWords).length === 0) {
          delete next.languages[nextEvent.language];
        }
      }

      if (nextEvent.bigramKey && next.bigrams) {
        const languageBigrams = getOwnProperty(next.bigrams, nextEvent.language);
        const bigram = languageBigrams
          ? getOwnProperty(languageBigrams, nextEvent.bigramKey)
          : undefined;
        if (bigram && languageBigrams) {
          const reversedBigram =
            calculateEffectivePersonalizationScore(bigram, nowMs) - acceptedContribution;
          if (reversedBigram <= Number.EPSILON) {
            delete languageBigrams[nextEvent.bigramKey];
          } else {
            defineOwnProperty(languageBigrams, nextEvent.bigramKey, {
              score: reversedBigram,
              updatedAtMs: nowMs,
            });
          }
          if (Object.keys(languageBigrams).length === 0) {
            delete next.bigrams[nextEvent.language];
            if (Object.keys(next.bigrams).length === 0) {
              delete next.bigrams;
            }
          }
        }
      }

      nextEvent.applied = false;
      await this.commit(next);
      return true;
    });
  }

  async clear(): Promise<void> {
    await this.serializeMutation(async () => {
      const empty = createEmptyPersonalizationStore();
      await this.repository.clear();
      this.replaceInMemoryStore(empty);
    });
  }

  private async loadInitialStore(): Promise<void> {
    let raw: unknown;
    try {
      raw = await this.repository.load();
    } catch {
      this.replaceInMemoryStore(createEmptyPersonalizationStore());
      return;
    }

    const repaired = sanitizePersonalizationStore(raw, this.now());
    this.replaceInMemoryStore(repaired);
    if (JSON.stringify(raw) !== JSON.stringify(repaired)) {
      try {
        await this.repository.save(repaired);
      } catch {
        // Ranking can safely continue from the repaired in-memory snapshot.
      }
    }
  }

  private async commit(next: PersonalizationStoreV1): Promise<void> {
    this.replaceInMemoryStore(next);
    await this.repository.save(next);
  }

  private replaceInMemoryStore(store: PersonalizationStoreV1): void {
    this.store = structuredClone(store);
    this.snapshot = createImmutableSnapshot(this.store);
    this.bigramSnapshot = createImmutableBigramSnapshot(this.store);
  }

  private serializeMutation<T>(mutation: () => Promise<T>): Promise<T> {
    return this.mutationQueue(async () => {
      await this.initialize();
      return mutation();
    });
  }

  private async safeIsEnabled(): Promise<boolean> {
    try {
      return await this.isEnabled();
    } catch {
      return false;
    }
  }

  private async safeIsTextExpansionTrigger(triggerText: string): Promise<boolean> {
    try {
      return await this.isTextExpansionTrigger(triggerText);
    } catch {
      return true;
    }
  }
}

function createImmutableSnapshot(store: PersonalizationStoreV1): PersonalizationRankingSnapshot {
  const languages: Record<string, Readonly<Record<string, Readonly<object>>>> = {};
  for (const [language, words] of Object.entries(store.languages)) {
    const immutableWords = Object.fromEntries(
      Object.entries(words).map(([key, word]) => [key, Object.freeze({ ...word })]),
    );
    languages[language] = Object.freeze(immutableWords);
  }
  return Object.freeze(languages) as PersonalizationRankingSnapshot;
}

function createImmutableBigramSnapshot(
  store: PersonalizationStoreV1,
): PersonalizationBigramSnapshot {
  if (!store.bigrams) {
    return Object.freeze({});
  }
  const languages: Record<string, Readonly<Record<string, Readonly<PersonalizationBigram>>>> = {};
  for (const [language, bigrams] of Object.entries(store.bigrams)) {
    const immutableBigrams = Object.fromEntries(
      Object.entries(bigrams).map(([key, bigram]) => [key, Object.freeze({ ...bigram })]),
    );
    languages[language] = Object.freeze(immutableBigrams);
  }
  return Object.freeze(languages);
}

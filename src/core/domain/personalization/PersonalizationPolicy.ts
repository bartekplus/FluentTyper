import { defineOwnProperty, hasControlCharacter, isFiniteNumber, isObjectRecord } from "../guards";
import { SUPPORTED_LANGUAGES } from "../lang";
import type {
  PersonalizationBigram,
  PersonalizationRecentEvent,
  PersonalizationStoreV1,
  PersonalizationWord,
} from "./types";

const PERSONALIZATION_STORE_VERSION = 1 as const;
export const PERSONALIZATION_DECAY_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
export const PERSONALIZATION_MAX_WORDS_PER_LANGUAGE = 500;
export const PERSONALIZATION_MAX_BIGRAMS_PER_LANGUAGE = 500;
// Two recent acceptances sum to slightly below 2 because decay applies to every elapsed ms.
// A 1.5 threshold keeps a single acceptance (<= 1.0) ineligible while letting 2 recent
// acceptances qualify reliably.
export const PERSONALIZATION_PROMOTION_THRESHOLD = 1.5;
export const PERSONALIZATION_OVERRIDE_PENALTY = 0.5;
const PERSONALIZATION_MAX_RECENT_EVENTS = 100;
const STANDALONE_WORD_REGEX = /^[\p{L}\p{M}]+(?:['\u2019-][\p{L}\p{M}]+)*$/u;
const PRECEDING_WORD_REGEX =
  /(?:^|[\s\u00a0])([\p{L}\p{M}]+(?:['\u2019-][\p{L}\p{M}]+)*)[\s\u00a0]+$/u;

export function createEmptyPersonalizationStore(): PersonalizationStoreV1 {
  return {
    version: PERSONALIZATION_STORE_VERSION,
    languages: {},
    recentEvents: {},
  };
}

export function isPersonalizationLanguage(language: unknown): language is string {
  return (
    typeof language === "string" &&
    language !== "auto_detect" &&
    language !== "textExpander" &&
    Object.hasOwn(SUPPORTED_LANGUAGES, language)
  );
}

export function normalizePersonalizationWord(
  value: unknown,
  language: string,
): { normalizedWord: string; display: string } | null {
  if (typeof value !== "string" || !isPersonalizationLanguage(language)) {
    return null;
  }

  const display = value.replace(/^[\s\u00a0]+|[\s\u00a0]+$/gu, "").normalize("NFC");
  if (
    display.length === 0 ||
    hasControlCharacter(display) ||
    display.includes("\\b") ||
    /\s|\u00a0/u.test(display) ||
    display.includes("${") ||
    !/\p{L}/u.test(display)
  ) {
    return null;
  }

  return {
    normalizedWord: display.toLocaleLowerCase(resolveLocale(language)).normalize("NFC"),
    display,
  };
}

export function normalizePersonalizationPrefix(prefix: unknown, language: string): string {
  if (typeof prefix !== "string" || !isPersonalizationLanguage(language)) {
    return "";
  }
  const trimmed = prefix.replace(/^[\s\u00a0]+|[\s\u00a0]+$/gu, "").normalize("NFC");
  if (trimmed.length === 0 || /\s|\u00a0/u.test(trimmed)) {
    return "";
  }
  return trimmed.toLocaleLowerCase(resolveLocale(language)).normalize("NFC");
}

function hasInternalUppercase(value: string): boolean {
  return /\p{Lu}/u.test(value.slice(1));
}

/**
 * Picks the display form to persist: keeps intentional internal/all-caps casing ("GitHub", "API")
 * and prevents a sentence-start capitalized acceptance ("Hello") from overwriting lowercase "hello".
 */
export function choosePersonalizationDisplay(
  existingDisplay: string | undefined,
  incomingDisplay: string,
  normalizedWord: string,
): string {
  if (!existingDisplay) {
    return incomingDisplay;
  }
  if (hasInternalUppercase(incomingDisplay) || incomingDisplay === normalizedWord) {
    return incomingDisplay;
  }
  if (existingDisplay === normalizedWord || hasInternalUppercase(existingDisplay)) {
    return existingDisplay;
  }
  return incomingDisplay;
}

/**
 * Resolves the surface form for a learned word injected outside Presage's top-10 pool.
 * Keeps intentional casing ("GitHub", "API") and uses lowercase otherwise so sentence-start
 * capitalization does not leak mid-sentence.
 */
export function resolveInjectedCandidateText(
  normalizedWord: string,
  display: string | undefined,
): string {
  return display && hasInternalUppercase(display) ? display : normalizedWord;
}

export function formatPersonalizationBigramKey(previousWord: string, word: string): string {
  return `${previousWord} ${word}`;
}

export function parsePersonalizationBigramKey(key: string): [string, string] | null {
  const parts = key.split(" ");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null;
  }
  return [parts[0], parts[1]];
}

export function extractPreviousWordFromBeforeCursor(
  beforeCursor: string,
  triggerText: string,
): string | undefined {
  if (typeof beforeCursor !== "string" || beforeCursor.length === 0) {
    return undefined;
  }
  const prefix =
    triggerText.length > 0 && beforeCursor.endsWith(triggerText)
      ? beforeCursor.slice(0, -triggerText.length)
      : beforeCursor;
  const match = PRECEDING_WORD_REGEX.exec(prefix);
  return match?.[1];
}

export function extractPreviousWordFromPredictionInput(
  predictionInput: string,
  hasCurrentToken: boolean,
): string | undefined {
  if (typeof predictionInput !== "string") {
    return undefined;
  }
  const trimmed = predictionInput.trim();
  if (!trimmed) {
    return undefined;
  }
  const tokens = trimmed.split(/\s+/u);
  const candidate = hasCurrentToken ? tokens.at(-2) : tokens.at(-1);
  if (!candidate || !STANDALONE_WORD_REGEX.test(candidate)) {
    return undefined;
  }
  return candidate;
}

export function calculateEffectivePersonalizationScore(
  word: Pick<PersonalizationWord, "score" | "updatedAtMs">,
  nowMs: number,
): number {
  const elapsedMs = Math.max(0, nowMs - word.updatedAtMs);
  return word.score * Math.exp(-elapsedMs / PERSONALIZATION_DECAY_WINDOW_MS);
}

export function prunePersonalizationEntries<T extends { score: number; updatedAtMs: number }>(
  entriesMap: Record<string, T>,
  maxEntries: number,
  nowMs: number,
): Record<string, T> {
  const entries = Object.entries(entriesMap);
  if (entries.length <= maxEntries) {
    return { ...entriesMap };
  }

  entries.sort((left, right) => {
    const scoreDelta =
      calculateEffectivePersonalizationScore(right[1], nowMs) -
      calculateEffectivePersonalizationScore(left[1], nowMs);
    return scoreDelta !== 0 ? scoreDelta : right[1].updatedAtMs - left[1].updatedAtMs;
  });
  return Object.fromEntries(entries.slice(0, maxEntries));
}

export function prunePersonalizationLanguage(
  words: Record<string, PersonalizationWord>,
  nowMs: number,
): Record<string, PersonalizationWord> {
  return prunePersonalizationEntries(words, PERSONALIZATION_MAX_WORDS_PER_LANGUAGE, nowMs);
}

export function prunePersonalizationBigrams(
  bigrams: Record<string, PersonalizationBigram>,
  nowMs: number,
): Record<string, PersonalizationBigram> {
  return prunePersonalizationEntries(bigrams, PERSONALIZATION_MAX_BIGRAMS_PER_LANGUAGE, nowMs);
}

export function sanitizePersonalizationStore(
  value: unknown,
  nowMs: number,
): PersonalizationStoreV1 {
  if (!isObjectRecord(value) || value.version !== PERSONALIZATION_STORE_VERSION) {
    return createEmptyPersonalizationStore();
  }

  const languages: PersonalizationStoreV1["languages"] = {};
  if (isObjectRecord(value.languages)) {
    for (const [language, rawWords] of Object.entries(value.languages)) {
      if (!isPersonalizationLanguage(language) || !isObjectRecord(rawWords)) {
        continue;
      }
      const words: Record<string, PersonalizationWord> = {};
      for (const [rawKey, rawWord] of Object.entries(rawWords)) {
        if (!isObjectRecord(rawWord)) {
          continue;
        }
        const normalized = normalizePersonalizationWord(rawKey, language);
        const display = normalizePersonalizationWord(rawWord.display, language);
        if (
          !normalized ||
          !display ||
          normalized.normalizedWord !== display.normalizedWord ||
          !isPositiveFiniteNumber(rawWord.score) ||
          !isValidTimestamp(rawWord.updatedAtMs)
        ) {
          continue;
        }
        defineOwnProperty(words, normalized.normalizedWord, {
          display: display.display,
          score: rawWord.score,
          updatedAtMs: rawWord.updatedAtMs,
        });
      }
      const pruned = prunePersonalizationLanguage(words, nowMs);
      if (Object.keys(pruned).length > 0) {
        languages[language] = pruned;
      }
    }
  }

  const bigrams: NonNullable<PersonalizationStoreV1["bigrams"]> = {};
  if (isObjectRecord(value.bigrams)) {
    for (const [language, rawBigrams] of Object.entries(value.bigrams)) {
      if (!isPersonalizationLanguage(language) || !isObjectRecord(rawBigrams)) {
        continue;
      }
      const languageBigrams: Record<string, PersonalizationBigram> = {};
      for (const [rawKey, rawBigram] of Object.entries(rawBigrams)) {
        if (!isObjectRecord(rawBigram)) {
          continue;
        }
        const parsed = parsePersonalizationBigramKey(rawKey);
        if (!parsed) {
          continue;
        }
        const prev = normalizePersonalizationWord(parsed[0], language);
        const target = normalizePersonalizationWord(parsed[1], language);
        if (
          !prev ||
          !target ||
          prev.normalizedWord !== parsed[0] ||
          target.normalizedWord !== parsed[1] ||
          !isPositiveFiniteNumber(rawBigram.score) ||
          !isValidTimestamp(rawBigram.updatedAtMs)
        ) {
          continue;
        }
        defineOwnProperty(
          languageBigrams,
          formatPersonalizationBigramKey(prev.normalizedWord, target.normalizedWord),
          {
            score: rawBigram.score,
            updatedAtMs: rawBigram.updatedAtMs,
          },
        );
      }
      const pruned = prunePersonalizationBigrams(languageBigrams, nowMs);
      if (Object.keys(pruned).length > 0) {
        bigrams[language] = pruned;
      }
    }
  }

  const recentEvents: Record<string, PersonalizationRecentEvent> = {};
  if (isObjectRecord(value.recentEvents)) {
    for (const [eventId, rawEvent] of Object.entries(value.recentEvents)) {
      if (!isValidEventId(eventId) || !isObjectRecord(rawEvent)) {
        continue;
      }
      const language = rawEvent.language;
      if (
        !isPersonalizationLanguage(language) ||
        !isValidTimestamp(rawEvent.acceptedAtMs) ||
        typeof rawEvent.applied !== "boolean"
      ) {
        continue;
      }
      const normalized = normalizePersonalizationWord(rawEvent.normalizedWord, language);
      if (!normalized || normalized.normalizedWord !== rawEvent.normalizedWord) {
        continue;
      }
      let validBigramKey: string | undefined;
      if (typeof rawEvent.bigramKey === "string") {
        const parsed = parsePersonalizationBigramKey(rawEvent.bigramKey);
        const prev = parsed ? normalizePersonalizationWord(parsed[0], language) : null;
        if (
          parsed &&
          prev &&
          prev.normalizedWord === parsed[0] &&
          parsed[1] === normalized.normalizedWord
        ) {
          validBigramKey = formatPersonalizationBigramKey(
            prev.normalizedWord,
            normalized.normalizedWord,
          );
        }
      }
      let validPenalizedWord: string | undefined;
      let validPenalizedWordDisplay: string | undefined;
      let validPenalizedWordDelta: number | undefined;
      if (
        typeof rawEvent.penalizedWord === "string" &&
        isPositiveFiniteNumber(rawEvent.penalizedWordDelta)
      ) {
        const penalized = normalizePersonalizationWord(rawEvent.penalizedWord, language);
        if (penalized && penalized.normalizedWord === rawEvent.penalizedWord) {
          const penalizedDisplay = normalizePersonalizationWord(
            rawEvent.penalizedWordDisplay,
            language,
          );
          validPenalizedWord = penalized.normalizedWord;
          validPenalizedWordDisplay =
            penalizedDisplay && penalizedDisplay.normalizedWord === penalized.normalizedWord
              ? penalizedDisplay.display
              : penalized.display;
          validPenalizedWordDelta = rawEvent.penalizedWordDelta;
        }
      }
      let validPenalizedBigramKey: string | undefined;
      let validPenalizedBigramDelta: number | undefined;
      if (
        typeof rawEvent.penalizedBigramKey === "string" &&
        isPositiveFiniteNumber(rawEvent.penalizedBigramDelta)
      ) {
        const parsed = parsePersonalizationBigramKey(rawEvent.penalizedBigramKey);
        const prev = parsed ? normalizePersonalizationWord(parsed[0], language) : null;
        const target = parsed ? normalizePersonalizationWord(parsed[1], language) : null;
        if (
          parsed &&
          prev &&
          target &&
          prev.normalizedWord === parsed[0] &&
          target.normalizedWord === parsed[1]
        ) {
          validPenalizedBigramKey = formatPersonalizationBigramKey(
            prev.normalizedWord,
            target.normalizedWord,
          );
          validPenalizedBigramDelta = rawEvent.penalizedBigramDelta;
        }
      }
      const sanitizedEvent: PersonalizationRecentEvent = {
        language,
        normalizedWord: normalized.normalizedWord,
        ...(validBigramKey ? { bigramKey: validBigramKey } : {}),
        ...(validPenalizedWord && validPenalizedWordDelta
          ? {
              penalizedWord: validPenalizedWord,
              penalizedWordDisplay: validPenalizedWordDisplay,
              penalizedWordDelta: validPenalizedWordDelta,
            }
          : {}),
        ...(validPenalizedBigramKey && validPenalizedBigramDelta
          ? {
              penalizedBigramKey: validPenalizedBigramKey,
              penalizedBigramDelta: validPenalizedBigramDelta,
            }
          : {}),
        acceptedAtMs: rawEvent.acceptedAtMs,
        applied: rawEvent.applied,
      };
      defineOwnProperty(recentEvents, eventId, sanitizedEvent);
    }
  }

  return {
    version: PERSONALIZATION_STORE_VERSION,
    languages,
    ...(Object.keys(bigrams).length > 0 ? { bigrams } : {}),
    recentEvents: trimRecentEvents(recentEvents),
  };
}

export function trimRecentEvents(
  events: Record<string, PersonalizationRecentEvent>,
): Record<string, PersonalizationRecentEvent> {
  return Object.fromEntries(Object.entries(events).slice(-PERSONALIZATION_MAX_RECENT_EVENTS));
}

export function isValidEventId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 160;
}

function resolveLocale(language: string): string {
  return language.replace("_", "-");
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

function isValidTimestamp(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

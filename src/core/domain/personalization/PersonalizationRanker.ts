import { getOwnProperty } from "../guards";
import {
  calculateEffectivePersonalizationScore,
  formatPersonalizationBigramKey,
  normalizePersonalizationPrefix,
  normalizePersonalizationWord,
  parsePersonalizationBigramKey,
  PERSONALIZATION_PROMOTION_THRESHOLD,
  resolveInjectedCandidateText,
} from "./PersonalizationPolicy";
import type { PersonalizationBigram, PersonalizationWord, RankedCandidateOptions } from "./types";

// Log-space blending parameters calibrated against Presage's smoothed n-gram probabilities:
// - Uncontextualized top-10 spreads are ~2.0-3.8 log-units (so 2-3 acceptances promote cleanly).
// - Strong sentence context ("went to th") and typo-in-context ("i went to teh") separate the
//   top candidate by 5.5-6.5+ log-units, so capping unigram boost at 4.8 prevents context hijacks.
const UNIGRAM_BOOST_WEIGHT = 3.3;
const MAX_UNIGRAM_BOOST = 4.8;
const BIGRAM_BOOST_WEIGHT = 2.2;
const MAX_BIGRAM_BOOST = 3.2;
// Smooth rank prior used when Presage probabilities are unavailable.
const RANK_PRIOR_STEP = 0.35;
// Injected learned candidates start slightly below the weakest returned Presage candidate.
const INJECTED_FLOOR_PENALTY = 0.7;
const DEFAULT_MAX_INJECTED = 3;
const MIN_PREFIX_LENGTH_FOR_UNIGRAM_INJECTION = 2;

interface ScoredCandidate {
  candidate: string;
  index: number;
  pinned: boolean;
  finalScore: number;
  totalBoost: number;
}

function computeBoost(
  normalizedWord: string,
  normalizedPreviousWord: string | undefined,
  languageSnapshot: Readonly<Record<string, Readonly<PersonalizationWord>>> | undefined,
  languageBigrams: Readonly<Record<string, Readonly<PersonalizationBigram>>> | undefined,
  nowMs: number,
): { totalBoost: number; unigramBoost: number; bigramBoost: number; updatedAtMs: number } {
  const learned = languageSnapshot ? getOwnProperty(languageSnapshot, normalizedWord) : undefined;
  const unigramScore = learned ? calculateEffectivePersonalizationScore(learned, nowMs) : 0;
  const unigramBoost =
    unigramScore >= PERSONALIZATION_PROMOTION_THRESHOLD
      ? Math.min(MAX_UNIGRAM_BOOST, UNIGRAM_BOOST_WEIGHT * Math.log1p(unigramScore))
      : 0;

  let bigramBoost = 0;
  let bigramUpdatedAtMs = 0;
  if (normalizedPreviousWord && languageBigrams) {
    const bigram = getOwnProperty(
      languageBigrams,
      formatPersonalizationBigramKey(normalizedPreviousWord, normalizedWord),
    );
    if (bigram) {
      const bigramScore = calculateEffectivePersonalizationScore(bigram, nowMs);
      if (bigramScore >= PERSONALIZATION_PROMOTION_THRESHOLD) {
        bigramBoost = Math.min(MAX_BIGRAM_BOOST, BIGRAM_BOOST_WEIGHT * Math.log1p(bigramScore));
        bigramUpdatedAtMs = bigram.updatedAtMs;
      }
    }
  }

  return {
    totalBoost: unigramBoost + bigramBoost,
    unigramBoost,
    bigramBoost,
    updatedAtMs: Math.max(learned?.updatedAtMs ?? 0, bigramUpdatedAtMs),
  };
}

function isUsableProbability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function rankPersonalizedCandidates(options: RankedCandidateOptions): string[] {
  const candidates = options.candidates.slice();
  const languageSnapshot = getOwnProperty(options.snapshot, options.language);
  const languageBigrams = options.bigramSnapshot
    ? getOwnProperty(options.bigramSnapshot, options.language)
    : undefined;
  if (!languageSnapshot && !languageBigrams) {
    return candidates;
  }

  const normalizedPrefix = normalizePersonalizationPrefix(options.prefix, options.language);
  const normalizedPreviousWord = options.previousWord
    ? normalizePersonalizationWord(options.previousWord, options.language)?.normalizedWord
    : undefined;
  const maxInjected = options.maxInjected ?? DEFAULT_MAX_INJECTED;
  const pinnedCandidates = options.pinnedCandidates ?? new Set<string>();

  const existingNormalized = new Set<string>();
  const normalizedExistingCandidates = candidates.map((candidate) => {
    const normalized = normalizePersonalizationWord(candidate, options.language)?.normalizedWord;
    if (normalized) {
      existingNormalized.add(normalized);
    }
    return normalized;
  });

  // Collect eligible learned words missing from Presage's top-N pool.
  const injectedEntries: Array<{ text: string; totalBoost: number; updatedAtMs: number }> = [];
  if (maxInjected > 0) {
    const seenInjected = new Set<string>();
    const considerInjected = (normalizedWord: string, requireBigramBoost = false) => {
      if (existingNormalized.has(normalizedWord) || seenInjected.has(normalizedWord)) {
        return;
      }
      const { totalBoost, bigramBoost, updatedAtMs } = computeBoost(
        normalizedWord,
        normalizedPreviousWord,
        languageSnapshot,
        languageBigrams,
        options.nowMs,
      );
      if (requireBigramBoost ? bigramBoost <= 0 : totalBoost <= 0) {
        return;
      }
      seenInjected.add(normalizedWord);
      const learned = languageSnapshot
        ? getOwnProperty(languageSnapshot, normalizedWord)
        : undefined;
      injectedEntries.push({
        text: resolveInjectedCandidateText(normalizedWord, learned?.display),
        totalBoost,
        updatedAtMs,
      });
    };

    if (normalizedPrefix.length >= MIN_PREFIX_LENGTH_FOR_UNIGRAM_INJECTION && languageSnapshot) {
      for (const normalizedWord of Object.keys(languageSnapshot)) {
        if (normalizedWord.startsWith(normalizedPrefix)) {
          considerInjected(normalizedWord);
        }
      }
    }
    if (normalizedPreviousWord && languageBigrams) {
      const bigramPrefix = `${normalizedPreviousWord} `;
      for (const key of Object.keys(languageBigrams)) {
        if (!key.startsWith(bigramPrefix)) {
          continue;
        }
        const parsed = parsePersonalizationBigramKey(key);
        const targetWord = parsed?.[1];
        if (!targetWord) {
          continue;
        }
        if (normalizedPrefix.length === 0 || targetWord.startsWith(normalizedPrefix)) {
          // Only an eligible pair may bypass the 2-character unigram injection minimum.
          considerInjected(targetWord, true);
        }
      }
    }

    injectedEntries.sort(
      (left, right) => right.totalBoost - left.totalBoost || right.updatedAtMs - left.updatedAtMs,
    );
  }
  const pickedInjected = injectedEntries.slice(0, Math.max(0, maxInjected));

  if (candidates.length + pickedInjected.length < 2 && pickedInjected.length === 0) {
    return candidates;
  }

  const probabilities = options.candidateProbabilities;
  let minLogProb = Infinity;
  const hasValidProbabilities =
    Boolean(probabilities) &&
    candidates.length > 0 &&
    candidates.every((_, index) => isUsableProbability(probabilities?.[index]));
  if (hasValidProbabilities && probabilities) {
    for (let index = 0; index < candidates.length; index++) {
      const logProb = Math.log(probabilities[index] as number);
      if (logProb < minLogProb) {
        minLogProb = logProb;
      }
    }
  }

  let anyBoost = pickedInjected.length > 0;
  const scored: ScoredCandidate[] = candidates.map((candidate, index) => {
    const normalizedWord = normalizedExistingCandidates[index];
    const { totalBoost } = normalizedWord
      ? computeBoost(
          normalizedWord,
          normalizedPreviousWord,
          languageSnapshot,
          languageBigrams,
          options.nowMs,
        )
      : { totalBoost: 0 };
    if (totalBoost > 0) {
      anyBoost = true;
    }

    let baseScore: number;
    if (hasValidProbabilities) {
      const prob = probabilities?.[index];
      baseScore = isUsableProbability(prob) ? Math.log(prob) : minLogProb - 0.1 * (index + 1);
    } else {
      baseScore = -RANK_PRIOR_STEP * index;
    }

    return {
      candidate,
      index,
      pinned: pinnedCandidates.has(candidate),
      finalScore: baseScore + totalBoost,
      totalBoost,
    };
  });

  if (!anyBoost) {
    return candidates;
  }

  const injectedBaseScore = hasValidProbabilities
    ? minLogProb - INJECTED_FLOOR_PENALTY
    : candidates.length > 0
      ? -RANK_PRIOR_STEP * candidates.length - INJECTED_FLOOR_PENALTY
      : 0;

  for (let i = 0; i < pickedInjected.length; i++) {
    const item = pickedInjected[i];
    scored.push({
      candidate: item.text,
      index: candidates.length + i,
      pinned: false,
      finalScore: injectedBaseScore + item.totalBoost,
      totalBoost: item.totalBoost,
    });
  }

  scored.sort((left, right) => {
    if (left.pinned !== right.pinned) {
      return left.pinned ? -1 : 1;
    }
    if (left.pinned && right.pinned) {
      return left.index - right.index;
    }
    if (left.finalScore !== right.finalScore) {
      return right.finalScore - left.finalScore;
    }
    return left.index - right.index;
  });

  return scored.map(({ candidate }) => candidate);
}

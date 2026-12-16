export interface PersonalizationWord {
  display: string;
  score: number;
  updatedAtMs: number;
}

export interface PersonalizationBigram {
  score: number;
  updatedAtMs: number;
}

export interface PersonalizationRecentEvent {
  language: string;
  normalizedWord: string;
  bigramKey?: string;
  penalizedWord?: string;
  penalizedWordDisplay?: string;
  penalizedWordDelta?: number;
  penalizedBigramKey?: string;
  penalizedBigramDelta?: number;
  acceptedAtMs: number;
  applied: boolean;
}

export interface PersonalizationStoreV1 {
  version: 1;
  languages: Record<string, Record<string, PersonalizationWord>>;
  bigrams?: Record<string, Record<string, PersonalizationBigram>>;
  recentEvents: Record<string, PersonalizationRecentEvent>;
}

export type PersonalizationRankingSnapshot = Readonly<
  Record<string, Readonly<Record<string, Readonly<PersonalizationWord>>>>
>;

export type PersonalizationBigramSnapshot = Readonly<
  Record<string, Readonly<Record<string, Readonly<PersonalizationBigram>>>>
>;

export interface PersonalizationWordSummary {
  language: string;
  normalizedWord: string;
  display: string;
  effectiveScore: number;
  updatedAtMs: number;
  promoted: boolean;
}

export type PersonalizationEvent =
  | {
      eventType: "suggestion_accepted";
      eventId: string;
      suggestion: string;
      triggerText: string;
      language: string;
      previousWord?: string;
      rejectedTopSuggestion?: string;
    }
  | {
      eventType: "suggestion_reverted";
      eventId: string;
    };

export interface RankedCandidateOptions {
  candidates: readonly string[];
  candidateProbabilities?: readonly (number | undefined)[];
  language: string;
  snapshot: PersonalizationRankingSnapshot;
  bigramSnapshot?: PersonalizationBigramSnapshot;
  nowMs: number;
  pinnedCandidates?: ReadonlySet<string>;
  prefix?: string;
  previousWord?: string;
  maxInjected?: number;
}

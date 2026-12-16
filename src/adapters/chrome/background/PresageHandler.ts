import { correctWhitelistedTypo } from "@core/domain/grammar/review/rules/common.generated";
import { reviewDictionaryLanguage } from "@core/domain/lang";
import { isAcceptedEnglishDialectWord } from "@core/domain/grammar/review/english/dialects";
import { SUPPORTED_LANGUAGES, TEXT_EXPANDER_LANG } from "@core/domain/lang";
import { isWhiteSpace } from "@core/application/domain-utils";
import { createLogger } from "@core/application/logging/Logger";
import { getErrorMessage } from "@core/domain/error";
import { damerauLevenshteinDistance } from "@core/domain/editDistance";
import { Capitalization } from "./CapitalizationHelper";
import { MIN_WORD_LENGTH_TO_PREDICT, PredictionInputProcessor } from "./PredictionInputProcessor";
import { TemplateExpander } from "./TemplateExpander";
import type { PresageModule } from "./PresageTypes";
import { setTextExpansions, setUserDictionaryList } from "./PresageFiles";
import {
  PresageEngine,
  type PresageEngineConfig,
  type SpellingLookupOptions,
} from "./PresageEngine";
import { MAX_NUM_SUGGESTIONS } from "@core/domain/constants";
import type { PredictionCandidate, PredictionResult } from "./PredictionTypes";
import { normalizeNumSuggestions } from "@core/domain/siteProfiles";
import { SPACING_RULES, Spacing } from "@core/domain/spacingRules";
import { rankPersonalizedCandidates } from "@core/domain/personalization/PersonalizationRanker";
import { extractPreviousWordFromPredictionInput } from "@core/domain/personalization/PersonalizationPolicy";
import type {
  PersonalizationBigramSnapshot,
  PersonalizationRankingSnapshot,
} from "@core/domain/personalization/types";
import {
  extractEmojiShortcode,
  extractEmojiShortcodeSuffix,
  matchEmoji,
  matchEmojiShortcode,
} from "@core/domain/emojiSuggestions";
const SUGGESTION_COUNT = 5;
// Common words match many emoji ("love" -> 39); a short list keeps words visible.
const MAX_EMOJI_SUGGESTIONS = 2;
const NBSP_REGEX = /\xA0/g;
const NO_DICTIONARY_WORDS: ReadonlySet<string> = new Set();
const logger = createLogger("PresageHandler");

// Shorter tokens are often real words one edit from a shortcut ("the" -> "thx").
const MIN_TYPO_TOKEN_LENGTH = 4;

function normalizePrediction(prediction: string): string {
  return prediction.replace(NBSP_REGEX, " ").trim().toLowerCase();
}

function isSubsequence(token: string, text: string): boolean {
  let pos = 0;
  for (const char of token) {
    pos = text.indexOf(char, pos) + 1;
    if (pos === 0) {
      return false;
    }
  }
  return true;
}

/**
 * How well `token` matches a snippet `shortcut`, lower is better:
 * 0 = prefix ("ad" -> "address"),
 * 1 = abbreviation: token chars in order, first char anchored ("adr" -> "address"),
 * 2 = typo: one edit away from the shortcut's start ("adre" -> "address"),
 * null = no match. Exact matches are left to Presage.
 *
 * Fuzzy tiers only run when `fuzzy` is set (Text Expander, not prefix-only mode):
 * in a word language they turn ordinary words into snippet hits against
 * marker-prefixed shortcuts ("date" -> "ddate", "title" -> "ptitle").
 */
function snippetMatchRank(shortcut: string, token: string, fuzzy: boolean): number | null {
  if (shortcut === token) {
    return null;
  }
  if (shortcut.startsWith(token)) {
    return 0;
  }
  if (!fuzzy) {
    return null;
  }
  if (shortcut[0] === token[0] && isSubsequence(token, shortcut)) {
    return 1;
  }
  // Compare against starts one shorter/longer too, so a missing or extra letter counts as one edit.
  const isTypo =
    token.length >= MIN_TYPO_TOKEN_LENGTH &&
    [-1, 0, 1].some(
      (delta) => damerauLevenshteinDistance(token, shortcut.slice(0, token.length + delta), 1) <= 1,
    );
  return isTypo ? 2 : null;
}

// A word, or a run of them, with each ${...} template kept whole: "${random:hi there}".
const EXPANSION_WORD_REGEX = /(?:\$\{[^}]*\}|\S)+/gu;

/**
 * Where the rest of `expansion` starts when the user is typing its start (#517):
 * "send it to my em" -> "my email address" continues at "email", so accepting it
 * replaces only the current word, as every editor does. At least one full word of
 * the snippet must come before the current word, so common words stay free of
 * snippets. `typedWords` is the lowercased sentence so far, the current word last;
 * `token` is the end of the current word that acceptance replaces.
 * Returns the number of full words matched and the offset, or null.
 */
function snippetContinuation(
  expansion: string,
  typedWords: string[],
  token: string,
): { context: number; offset: number } | null {
  const current = typedWords.at(-1) ?? "";
  if (!current.endsWith(token)) {
    return null;
  }
  const words: Array<{ text: string; index: number }> = [];
  for (const match of expansion.matchAll(EXPANSION_WORD_REGEX)) {
    words.push({ text: match[0].toLowerCase(), index: match.index });
    if (words.length === typedWords.length) {
      break;
    }
  }
  // The longest typed run that is the snippet's start wins.
  for (let context = Math.min(typedWords.length, words.length) - 1; context >= 1; context--) {
    const previous = typedWords.slice(-1 - context, -1);
    const next = words[context];
    if (
      previous.every((word, index) => word === words[index].text) &&
      next.text.startsWith(current)
    ) {
      const offset = next.index + current.length - token.length;
      const typedPart = current.slice(0, current.length - token.length);
      // Lowercase can change the length ("İ"), so a lowercased offset may not fit the saved text.
      // An open "${" before the cut means it falls inside a template variable.
      const fits =
        expansion.slice(next.index, offset).toLowerCase() === typedPart &&
        !/\$\{[^}]*$/u.test(typedPart);
      // Nothing to add when the rest is only the typed word.
      const rest = expansion.slice(offset).trim().toLowerCase();
      return fits && rest !== token ? { context, offset } : null;
    }
  }
  return null;
}

export interface PresageConfig {
  numSuggestions: number;
  minWordLengthToPredict: number;
  insertSpaceAfterAutocomplete: boolean;
  autoCapitalize: boolean;
  textExpansions: Array<[string, object]>;
  prefixOnlyMode: boolean;
  personalizationEnabled?: boolean;
  emojiSuggestions?: boolean;
  emojiFirst?: boolean;

  timeFormat?: string;
  dateFormat?: string;
  userDictionaryList?: string[];
}

interface PresageHandlerOptions {
  getPersonalizationSnapshot?: () => PersonalizationRankingSnapshot;
  getPersonalizationBigramSnapshot?: () => PersonalizationBigramSnapshot;
  now?: () => number;
}

export interface PresagePredictionContext {
  text: string;
  nextChar: string;
  afterCursorTokenSuffix?: string;
  lang: string;
  predictionInput: string;
  doPrediction: boolean;
  doCapitalize: Capitalization;
  effectiveNumSuggestions: number;
  tabId?: number;
  /**
   * The word being typed, lowercased, as prediction and the content script's
   * replacement both see it: "(ad" -> "ad". Empty after a space.
   */
  snippetToken: string;
  /** Lowercased query after a leading ":" when explicit emoji-only mode applies (#536). */
  emojiShortcodeQuery?: string;
}

type TemplateResolver = (fullVarName: string) => Promise<string | undefined>;

export class PresageHandler {
  private readonly module: PresageModule;
  private readonly presageEngines: Record<string, PresageEngine> = {};
  private numSuggestions = SUGGESTION_COUNT;
  private minWordLengthToPredict = MIN_WORD_LENGTH_TO_PREDICT;
  private predictNextWordAfterSeparatorChar = false;
  private insertSpaceAfterAutocomplete = true;
  private autoCapitalize = true;
  private prefixOnlyMode = false;
  private predictionInputProcessor = new PredictionInputProcessor(
    this.minWordLengthToPredict,
    this.autoCapitalize,
  );

  private timeFormat?: string;
  private dateFormat?: string;
  private textExpansionsSignature = "";
  private textExpansionsByShortcut = new Map<string, string>();
  /** Every [shortcut, expansion] pair as JSON; a shortcut can have more than one expansion. */
  private textExpansionPairs = new Set<string>();
  /** Shortcuts as the user saved them, case kept: "FF". */
  private savedShortcuts: string[] = [];
  private userDictionarySignature = "";
  private personalizationEnabled = false;
  private emojiSuggestions = false;
  private emojiFirst = false;
  private readonly getPersonalizationSnapshot: () => PersonalizationRankingSnapshot;
  private readonly getPersonalizationBigramSnapshot: () => PersonalizationBigramSnapshot;
  private readonly now: () => number;

  constructor(Module: PresageModule, options: PresageHandlerOptions = {}) {
    const engineConfig: PresageEngineConfig = {
      numSuggestions: SUGGESTION_COUNT,
      prefixOnlyMode: false,
    };
    this.module = Module;
    this.getPersonalizationSnapshot = options.getPersonalizationSnapshot ?? (() => ({}));
    this.getPersonalizationBigramSnapshot =
      options.getPersonalizationBigramSnapshot ?? (() => ({}));
    this.now = options.now ?? Date.now;

    for (const lang of Object.keys(SUPPORTED_LANGUAGES)) {
      if (lang === "auto_detect") {
        continue;
      }
      try {
        this.presageEngines[lang] = new PresageEngine(Module, engineConfig, lang);
      } catch (error) {
        logger.warn("Failed to create Presage engine instance", {
          lang,
          error: getErrorMessage(error),
        });
      }
    }
  }

  setConfig(config: PresageConfig): void {
    const textExpansionsSignature = JSON.stringify(config.textExpansions ?? []);
    const userDictionarySignature = JSON.stringify(config.userDictionaryList ?? []);
    const shouldRefreshEngines =
      textExpansionsSignature !== this.textExpansionsSignature ||
      userDictionarySignature !== this.userDictionarySignature;

    this.numSuggestions = config.numSuggestions;
    this.minWordLengthToPredict = Math.max(0, config.minWordLengthToPredict);
    this.predictNextWordAfterSeparatorChar = this.minWordLengthToPredict === 0;
    this.insertSpaceAfterAutocomplete = config.insertSpaceAfterAutocomplete;
    this.autoCapitalize = config.autoCapitalize;
    this.prefixOnlyMode = config.prefixOnlyMode;
    this.personalizationEnabled = config.personalizationEnabled ?? false;
    this.emojiSuggestions = config.emojiSuggestions ?? false;
    this.emojiFirst = config.emojiFirst ?? false;
    const textExpansions = (config.textExpansions ?? []).flatMap(([shortcut, expansion]) =>
      // Presage drops non-string expansions too (PresageEngine.parsePrediction).
      typeof expansion === "string"
        ? [[shortcut.trim().toLocaleLowerCase(), expansion] as [string, string]]
        : [],
    );
    this.textExpansionsByShortcut = new Map(textExpansions);
    this.textExpansionPairs = new Set(textExpansions.map((pair) => JSON.stringify(pair)));
    this.savedShortcuts = (config.textExpansions ?? []).map(([shortcut]) => shortcut.trim());

    this.timeFormat = config.timeFormat;
    this.dateFormat = config.dateFormat;

    if (shouldRefreshEngines) {
      this.refreshPresageEngines();
      this.textExpansionsSignature = textExpansionsSignature;
      this.userDictionarySignature = userDictionarySignature;
    }

    setTextExpansions(this.module, this.presageEngines, config.textExpansions);
    setUserDictionaryList(this.module, this.presageEngines, config.userDictionaryList || []);

    this.predictionInputProcessor = new PredictionInputProcessor(
      this.minWordLengthToPredict,
      this.autoCapitalize,
    );
    for (const presageEngine of Object.values(this.presageEngines)) {
      presageEngine.setConfig({
        numSuggestions: MAX_NUM_SUGGESTIONS,
        prefixOnlyMode: this.prefixOnlyMode,
      });
    }
  }

  get languageEngineCount(): number {
    return Object.keys(this.presageEngines).length;
  }

  /**
   * Review spelling: per word, null when the language's dictionary knows it,
   * otherwise Presage's candidates for it. Null when the language has no engine.
   * With a time budget the answer may cover only the first words (see
   * PresageEngine.lookupWords).
   */
  lookupSpelling(
    lang: string,
    words: ReadonlyArray<{ word: string; before: string }>,
    options?: SpellingLookupOptions,
  ): Array<string[] | null> | null {
    const resource = reviewDictionaryLanguage(lang);
    if (!resource || !this.hasLanguageEngine(resource)) return null;
    const results = this.presageEngines[resource].lookupWords(words, options);
    // A fallback dictionary cannot prove that an unlisted dialect form is wrong.
    return resource === "en_US"
      ? results.map((result, index) => {
          const word = words[index].word;
          if (isAcceptedEnglishDialectWord(word)) return null;
          if (resource !== lang && result !== null) {
            const typo = correctWhitelistedTypo(word, NO_DICTIONARY_WORDS);
            return typo ? [typo] : [];
          }
          return result;
        })
      : results;
  }

  hasLanguageEngine(lang: string): boolean {
    return lang in this.presageEngines;
  }

  /** One resolver per request; page variables (a chrome.tabs.get each) are fetched once. */
  private createResolver(lang: string, tabId?: number): TemplateResolver {
    const resolve = TemplateExpander.createResolver(
      lang,
      this.timeFormat ?? "",
      this.dateFormat ?? "",
      tabId,
    );
    const pageVariables = new Map<string, Promise<string | undefined>>();
    return (name) => {
      if (!name.startsWith("page_")) {
        return resolve(name);
      }
      let value = pageVariables.get(name);
      if (!value) {
        value = resolve(name);
        pageVariables.set(name, value);
      }
      return value;
    };
  }

  preparePredictionContext(
    text: string,
    nextChar: string,
    lang: string,
    numSuggestionsOverride?: number,
    tabId?: number,
    afterCursorTokenSuffix?: string,
    suppressAutoCapitalize = false,
    suppressEmojiShortcode = false,
  ): PresagePredictionContext {
    const effectiveNumSuggestions =
      normalizeNumSuggestions(numSuggestionsOverride) ?? this.numSuggestions;
    if (this.emojiSuggestions && !suppressEmojiShortcode) {
      const shortcode = extractEmojiShortcode(text);
      if (shortcode) {
        const suffix = afterCursorTokenSuffix
          ? extractEmojiShortcodeSuffix(afterCursorTokenSuffix)
          : "";
        const query = `${shortcode.query}${suffix.toLocaleLowerCase()}`;
        return {
          text,
          nextChar,
          afterCursorTokenSuffix,
          lang,
          predictionInput: "",
          doPrediction: effectiveNumSuggestions > 0,
          doCapitalize: Capitalization.None,
          effectiveNumSuggestions,
          tabId,
          snippetToken: query,
          emojiShortcodeQuery: query,
        };
      }
    }
    const { predictionInput, lastWord, doPrediction, doCapitalize } =
      this.predictionInputProcessor.processInput(
        text,
        lang,
        effectiveNumSuggestions,
        this.predictNextWordAfterSeparatorChar,
        afterCursorTokenSuffix,
        suppressAutoCapitalize,
      );

    return {
      text,
      nextChar,
      afterCursorTokenSuffix,
      lang,
      predictionInput,
      doPrediction,
      doCapitalize,
      effectiveNumSuggestions,
      tabId,
      snippetToken: /\s$/u.test(predictionInput) ? "" : lastWord.toLocaleLowerCase(),
    };
  }

  /** Emoji-only candidates for an explicit ":query" shortcode (#536). */
  predictEmojiShortcode(context: PresagePredictionContext): PredictionCandidate[] {
    if (!this.emojiSuggestions || !context.emojiShortcodeQuery) {
      return [];
    }
    return matchEmojiShortcode(context.emojiShortcodeQuery, context.effectiveNumSuggestions).map(
      ({ emoji, name }) => ({
        text: emoji,
        snippetShortcut: name,
      }),
    );
  }

  /** The caller (PredictionOrchestrator) checks first that the context can predict. */
  async predictPresage(context: PresagePredictionContext): Promise<PredictionCandidate[]> {
    if (context.emojiShortcodeQuery) {
      return this.predictEmojiShortcode(context);
    }
    const resolver = this.createResolver(context.lang, context.tabId);
    const rawPredictions = this.presageEngines[context.lang].predictScored(context.predictionInput);
    const resolved = await Promise.all(
      rawPredictions.map(async ({ text, probability }) => ({
        rawText: text,
        text: await TemplateExpander.parseStringTemplateAsync(text, resolver),
        probability,
      })),
    );
    const exactSnippetTexts = new Set(
      resolved
        .filter(({ rawText }) =>
          this.textExpansionPairs.has(JSON.stringify([context.snippetToken, rawText])),
        )
        .map(({ text }) => text),
    );
    // A snippet or template can be blank (an empty page title); never show a blank suggestion.
    const nonBlank = resolved.filter(({ text }) => text.trim());
    const predictions = nonBlank.map(({ text }) => text);
    const probabilities = nonBlank.map(({ probability }) => probability);
    const ranked =
      !this.personalizationEnabled || this.isTextExpansionRequest(context.snippetToken)
        ? predictions
        : this.rankPersonalized(predictions, probabilities, context);
    const words = ranked.map((text): PredictionCandidate =>
      exactSnippetTexts.has(text) ? { text, exactSnippet: true } : { text },
    );
    const snippets = await this.predictSnippets(context, ranked, resolver);
    // Keep the top word prediction first so snippets never displace plain autocomplete.
    const candidates = [...words.slice(0, 1), ...snippets, ...words.slice(1)];
    // Emoji get only the slots left after the top word and the user's snippets, and the
    // words after them make room, so finalizePrediction's slice does not drop the emoji.
    const numSuggestions = context.effectiveNumSuggestions;
    const reserved = Math.min(candidates.length, 1 + snippets.length);
    const emoji = this.predictEmoji(context, candidates).slice(
      0,
      Math.max(0, numSuggestions - reserved),
    );
    if (this.emojiFirst) {
      return [...emoji, ...candidates];
    }
    return [...candidates.slice(0, numSuggestions - emoji.length), ...emoji];
  }

  /** Emoji named like the word being typed (#504), minus any already in the list. */
  private predictEmoji(
    context: PresagePredictionContext,
    candidates: PredictionCandidate[],
  ): PredictionCandidate[] {
    // A typed snippet shortcut keeps its expansion first (#489), so Tab expands it.
    if (!this.emojiSuggestions || candidates.some(({ exactSnippet }) => exactSnippet)) {
      return [];
    }
    const token = context.snippetToken;
    const seen = new Set(candidates.map(({ text }) => normalizePrediction(text)));
    // A finished word ("the") is what the user means: only exact names, no "thermometer".
    return matchEmoji(token, MAX_EMOJI_SUGGESTIONS, !seen.has(token))
      .filter(({ emoji }) => !seen.has(emoji))
      .map(({ emoji, name }) => ({
        text: emoji,
        snippetShortcut: name,
        ...(this.emojiFirst && { pinned: true }),
      }));
  }

  /**
   * Snippet expansions matching the word being typed (#366) or continuing the
   * typed phrase (#517), best match first, minus any whose text is blank, already
   * a word prediction or an earlier snippet.
   * The token length is already gated by minWordLengthToPredict via doPrediction.
   */
  private async predictSnippets(
    context: PresagePredictionContext,
    words: string[],
    resolver: TemplateResolver,
  ): Promise<PredictionCandidate[]> {
    const fuzzy = context.lang === TEXT_EXPANDER_LANG && !this.prefixOnlyMode;
    const token = context.snippetToken;
    if (!token) {
      return [];
    }
    const typedWords = context.predictionInput.split(" ");
    const matches = [...this.textExpansionsByShortcut]
      .flatMap(([shortcut, expansion]) => {
        // A continuation beats a shortcut match of the same snippet, which would
        // repeat the typed words; longer typed runs rank first, before shortcut matches.
        // A typed exact shortcut is left to Presage, as before.
        const continuation =
          shortcut !== token && snippetContinuation(expansion, typedWords, token);
        if (continuation) {
          const rest = expansion.slice(continuation.offset);
          return [{ rank: -continuation.context, shortcut, expansion: rest }];
        }
        const rank = snippetMatchRank(shortcut, token, fuzzy);
        return rank === null ? [] : [{ rank, shortcut, expansion }];
      })
      .sort((a, b) => a.rank - b.rank || a.shortcut.length - b.shortcut.length);
    // Cap at half the list so snippets never crowd out words, but let them fill
    // slots words leave empty. Text Expander has no words to protect.
    const numSuggestions = context.effectiveNumSuggestions;
    const budget =
      context.lang === TEXT_EXPANDER_LANG
        ? numSuggestions
        : Math.max(Math.floor(numSuggestions / 2), numSuggestions - words.length);
    const seen = new Set(words.map(normalizePrediction));
    const picked: PredictionCandidate[] = [];
    // Resolve one at a time: templates can hit chrome.tabs, so only pay for what is
    // shown, and refill from lower-ranked matches when one collides.
    for (const { shortcut, expansion } of matches) {
      if (picked.length >= budget) {
        break;
      }
      const text = await TemplateExpander.parseStringTemplateAsync(expansion, resolver);
      const key = normalizePrediction(text);
      if (key && !seen.has(key)) {
        seen.add(key);
        picked.push({ text, snippetShortcut: shortcut });
      }
    }
    return picked;
  }

  private rankPersonalized(
    predictions: string[],
    probabilities: Array<number | undefined>,
    context: PresagePredictionContext,
  ): string[] {
    const pinnedCandidates = new Set(
      predictions.filter((candidate) => candidate.toLocaleLowerCase() === context.snippetToken),
    );
    const previousWord = extractPreviousWordFromPredictionInput(
      context.predictionInput,
      context.snippetToken.length > 0,
    );
    return rankPersonalizedCandidates({
      candidates: predictions,
      candidateProbabilities: probabilities,
      language: context.lang,
      snapshot: this.getPersonalizationSnapshot(),
      bigramSnapshot: this.getPersonalizationBigramSnapshot(),
      nowMs: this.now(),
      pinnedCandidates,
      prefix: context.snippetToken,
      previousWord,
    });
  }

  finalizePrediction(
    predictionCandidates: PredictionCandidate[],
    context: PresagePredictionContext,
  ): PredictionResult {
    const { snippetToken, nextChar, doCapitalize, effectiveNumSuggestions } = context;
    const candidates = predictionCandidates.slice(0, effectiveNumSuggestions);
    let predictions = candidates.map(({ text }) => text);
    // Sort prediction so that the most relevant ones are at the top
    // eg. if input is "the act", then "act" will be first and "action" will be second
    // A typed snippet shortcut keeps its expansion first, not the same dictionary word (#489).
    if (candidates.length > 1 && snippetToken && !candidates.some((c) => c.exactSnippet)) {
      const rank = ({ text, pinned }: PredictionCandidate) =>
        pinned ? 2 : Number(text.toLocaleLowerCase() === snippetToken);
      // Stable sort: pinned rows, then the exact match, otherwise keep Presage order.
      candidates.sort((a, b) => rank(b) - rank(a));
      predictions = candidates.map(({ text }) => text);
    }
    if (this.insertSpaceAfterAutocomplete) {
      if (
        nextChar !== undefined &&
        nextChar !== null &&
        (nextChar === "" ||
          nextChar === "\n" ||
          (!isWhiteSpace(nextChar) &&
            (!(nextChar in SPACING_RULES) ||
              SPACING_RULES[nextChar].spaceBefore === Spacing.INSERT_SPACE)))
      ) {
        predictions = predictions.map((pred) => `${pred} `);
      }
    }
    switch (doCapitalize) {
      case Capitalization.FirstLetter:
        predictions = predictions.map((pred) => pred.charAt(0).toUpperCase() + pred.slice(1));
        break;
      case Capitalization.WholeWord: {
        // WholeWord means the typed token is all caps. Typing a shortcut saved in
        // that case ("FF") is not a request for an all-caps expansion.
        const typed = snippetToken.toLocaleUpperCase();
        predictions = predictions.map((pred, index) => {
          const { snippetShortcut, exactSnippet } = candidates[index];
          const shortcut = snippetShortcut ?? (exactSnippet ? snippetToken : undefined);
          const savedInTypedCase = this.savedShortcuts.some(
            (saved) => saved.toLocaleLowerCase() === shortcut && saved.startsWith(typed),
          );
          return savedInTypedCase ? pred : pred.toUpperCase();
        });
        break;
      }
      case Capitalization.None:
      default:
    }
    if (!candidates.some(({ snippetShortcut }) => snippetShortcut)) {
      return { predictions };
    }
    return {
      predictions,
      snippetShortcuts: candidates.map(({ snippetShortcut }) => snippetShortcut ?? null),
    };
  }

  private refreshPresageEngines(): void {
    for (const presageEngine of Object.values(this.presageEngines)) {
      presageEngine.reinitialize();
    }
  }

  private isTextExpansionRequest(snippetToken: string): boolean {
    return snippetToken.length > 0 && this.textExpansionsByShortcut.has(snippetToken);
  }
}

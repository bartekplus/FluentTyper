import { isSearchField } from "./NativeAutocompleteConflictDetector";
import { TextTargetAdapter } from "./TextTargetAdapter";
import { resolveCodeContext } from "./CodeContextResolver";
import type { PredictionRequest, PredictionResponse, SuggestionEntry } from "./types";
import type { PredictionInputAction } from "@core/domain/messageTypes";
import { LANG_SEPARATOR_CHARS_REGEX, stripIgnoredWordChars } from "@core/domain/lang";
import { extractEmojiShortcode, extractEmojiShortcodeSuffix } from "@core/domain/emojiShortcode";
import { extractPredictionTokenSuffix } from "@core/domain/predictionToken";
import { createLogger } from "@core/application/logging/Logger";
import {
  createPredictionTraceContext,
  resolveTraceAgeMs,
  type PredictionTraceContext,
} from "../predictionTrace";

const FIRST_CHAR_DEBOUNCE_CAP_MS = 12;
const DEFAULT_DEBOUNCE_BY_ACTION = { insert: 20, delete: 12, other: 20 };
const logger = createLogger("SuggestionPredictionCoordinator");

function separatorRegexFor(lang: string): RegExp {
  return LANG_SEPARATOR_CHARS_REGEX[lang] ?? /\s+/;
}

export type PredictionSessionState = Pick<
  SuggestionEntry,
  "id" | "requestId" | "latestMentionText" | "latestMentionStart" | "pendingRequestTimer"
> &
  Partial<Pick<SuggestionEntry, "elem">>;

interface SuggestionPredictionCoordinatorOptions {
  canPredict?: (entry: PredictionSessionState) => boolean;
  debounceByAction?: {
    insert: number;
    delete: number;
    other: number;
  };
  getPrediction: (context: PredictionRequest) => void;
  lang: string;
  minWordLengthToPredict: number;
  emojiSuggestions?: boolean;
}

export class SuggestionPredictionCoordinator {
  private readonly debounceByAction: NonNullable<
    SuggestionPredictionCoordinatorOptions["debounceByAction"]
  >;
  private readonly getPrediction: (context: PredictionRequest) => void;

  private readonly canPredict: (entry: PredictionSessionState) => boolean;
  private readonly emojiSuggestions: boolean;
  private lang: string;
  private minWordLengthToPredict: number;
  private separatorRegex: RegExp;

  constructor(options: SuggestionPredictionCoordinatorOptions) {
    this.canPredict = options.canPredict ?? (() => true);
    this.debounceByAction = options.debounceByAction ?? DEFAULT_DEBOUNCE_BY_ACTION;
    this.getPrediction = options.getPrediction;
    this.emojiSuggestions = options.emojiSuggestions ?? false;
    this.lang = options.lang;
    this.minWordLengthToPredict = options.minWordLengthToPredict;
    this.separatorRegex = separatorRegexFor(options.lang);
  }

  public updateLang(lang: string): void {
    this.lang = lang;
    this.separatorRegex = separatorRegexFor(lang);
  }

  public schedule(
    entry: PredictionSessionState,
    {
      force,
      clearSuggestions,
      inputAction,
      beforeCursorOverride,
      afterCursorOverride,
    }: {
      force: boolean;
      clearSuggestions: () => void;
      inputAction?: PredictionInputAction;
      beforeCursorOverride?: string;
      afterCursorOverride?: string;
    },
  ): void {
    this.cancelPending(entry);

    const beforeCursor =
      beforeCursorOverride ??
      (entry.elem ? TextTargetAdapter.snapshot(entry.elem).beforeCursor : "");
    const traceContext = createPredictionTraceContext();

    if (force) {
      this.requestPrediction(
        entry,
        true,
        clearSuggestions,
        inputAction,
        beforeCursor,
        afterCursorOverride,
        traceContext,
      );
      return;
    }

    const debounceMs = this.resolveDebounceMs(inputAction, beforeCursor);
    logger.debug("Scheduled prediction request", {
      traceId: traceContext.traceId,
      requestId: entry.requestId + 1,
      suggestionId: entry.id,
      inputAction: inputAction || "other",
      debounceMs,
      tokenLength: this.findMentionToken(beforeCursor).token.length,
    });

    entry.pendingRequestTimer = setTimeout(() => {
      entry.pendingRequestTimer = null;
      this.requestPrediction(
        entry,
        false,
        clearSuggestions,
        inputAction,
        beforeCursor,
        afterCursorOverride,
        traceContext,
      );
    }, debounceMs);
  }

  public reconcile(
    entry: PredictionSessionState,
    {
      clearSuggestions,
      inputAction,
      beforeCursorOverride,
      afterCursorOverride,
    }: {
      clearSuggestions: () => void;
      inputAction?: PredictionInputAction;
      beforeCursorOverride?: string;
      afterCursorOverride?: string;
    },
  ): void {
    this.cancelPending(entry);
    this.requestPrediction(
      entry,
      false,
      clearSuggestions,
      inputAction,
      beforeCursorOverride,
      afterCursorOverride,
    );
  }

  public cancelPending(entry: PredictionSessionState): void {
    if (entry.pendingRequestTimer === null) {
      return;
    }
    clearTimeout(entry.pendingRequestTimer);
    entry.pendingRequestTimer = null;
  }

  public shouldProcessResponse(
    entry: PredictionSessionState,
    response: PredictionResponse,
    {
      isEntryFocused,
      clearSuggestions,
    }: {
      isEntryFocused: boolean;
      clearSuggestions: () => void;
    },
  ): boolean {
    if (entry.requestId !== response.requestId) {
      return false;
    }

    if (!isEntryFocused) {
      clearSuggestions();
      return false;
    }

    return true;
  }

  private requestPrediction(
    entry: PredictionSessionState,
    force: boolean,
    clearSuggestions: () => void,
    inputAction?: PredictionInputAction,
    beforeCursorOverride?: string,
    afterCursorOverride?: string,
    traceContext: PredictionTraceContext = createPredictionTraceContext(),
  ): void {
    if (!this.canPredict(entry)) return;
    const snapshot =
      beforeCursorOverride === undefined || afterCursorOverride === undefined
        ? entry.elem
          ? TextTargetAdapter.snapshot(entry.elem)
          : null
        : null;
    const beforeCursor = beforeCursorOverride ?? snapshot?.beforeCursor ?? "";
    const afterCursor = afterCursorOverride ?? snapshot?.afterCursor ?? "";

    const codeContext = entry.elem ? resolveCodeContext(entry.elem) : "prose";
    const isCodeContext = codeContext === "code";
    const shouldPredict = this.shouldPredict(beforeCursor, isCodeContext);
    if (!force && !shouldPredict) {
      // No new request will be sent, so bump the request id to invalidate
      // any in-flight responses from previous input states.
      entry.requestId += 1;
      logger.debug("Suppressing prediction request for non-predictable input", {
        traceId: traceContext.traceId,
        requestId: entry.requestId,
        suggestionId: entry.id,
        inputAction: inputAction || "other",
        beforeCursorLength: beforeCursor.length,
        afterCursorLength: afterCursor.length,
        tokenLength: this.findMentionToken(beforeCursor).token.length,
      });
      clearSuggestions();
      return;
    }
    if (!shouldPredict) {
      clearSuggestions();
    }

    const shortcode =
      this.emojiSuggestions && !isCodeContext ? extractEmojiShortcode(beforeCursor) : null;
    const tokenInfo = shortcode
      ? { token: shortcode.token, start: shortcode.start }
      : this.findPlainMentionToken(beforeCursor);
    entry.latestMentionText = tokenInfo.token;
    entry.latestMentionStart = tokenInfo.start;
    entry.requestId += 1;
    logger.debug("Dispatching prediction request", {
      traceId: traceContext.traceId,
      requestId: entry.requestId,
      suggestionId: entry.id,
      inputAction: inputAction || "other",
      requestAgeMs: resolveTraceAgeMs(traceContext.traceStartedAtMs),
      tokenLength: tokenInfo.token.length,
    });

    this.getPrediction({
      ...(entry.elem && (isSearchField(entry.elem) || codeContext !== "prose")
        ? { suppressAutoCapitalize: true }
        : {}),
      ...(isCodeContext ? { suppressEmojiShortcode: true } : {}),
      text: beforeCursor,
      nextChar: afterCursor.charAt(0),
      afterCursorTokenSuffix: shortcode
        ? extractEmojiShortcodeSuffix(afterCursor)
        : extractPredictionTokenSuffix(afterCursor, (char) => this.isSeparator(char)),
      suggestionId: entry.id,
      requestId: entry.requestId,
      lang: this.lang,
      traceId: traceContext.traceId,
      traceStartedAtMs: traceContext.traceStartedAtMs,
      ...(inputAction ? { inputAction } : {}),
    });
  }

  private resolveDebounceMs(
    inputAction: PredictionInputAction | undefined,
    beforeCursor: string,
  ): number {
    if (inputAction === "delete") {
      return this.debounceByAction.delete;
    }
    const debounceMs =
      inputAction === "insert" ? this.debounceByAction.insert : this.debounceByAction.other;
    return this.findMentionToken(beforeCursor).token.length <= 1
      ? Math.min(debounceMs, FIRST_CHAR_DEBOUNCE_CAP_MS)
      : debounceMs;
  }

  private shouldPredict(rawBeforeCursor: string, isCodeContext = false): boolean {
    if (this.minWordLengthToPredict === -1) {
      return false;
    }
    if (this.emojiSuggestions) {
      const shortcode = extractEmojiShortcode(rawBeforeCursor);
      if (shortcode) {
        return !isCodeContext;
      }
    }
    // An editor filler ("\u200B") is not a typed letter.
    const beforeCursor = stripIgnoredWordChars(rawBeforeCursor);

    const lastChar = beforeCursor.charAt(beforeCursor.length - 1);
    if (lastChar && this.isSeparator(lastChar)) {
      return this.minWordLengthToPredict === 0;
    }

    const token = this.findPlainMentionToken(beforeCursor).token;
    return token.length >= this.minWordLengthToPredict;
  }

  public isSeparator(value: string): boolean {
    return this.separatorRegex.test(value);
  }

  public findMentionToken(beforeCursor: string): { token: string; start: number } {
    if (this.emojiSuggestions) {
      const shortcode = extractEmojiShortcode(beforeCursor);
      if (shortcode) {
        return { token: shortcode.token, start: shortcode.start };
      }
    }
    return this.findPlainMentionToken(beforeCursor);
  }

  private findPlainMentionToken(beforeCursor: string): { token: string; start: number } {
    let start = beforeCursor.length;
    while (start > 0) {
      const current = beforeCursor.charAt(start - 1);
      if (this.isSeparator(current)) {
        break;
      }
      start -= 1;
    }
    return { token: beforeCursor.slice(start), start };
  }
}

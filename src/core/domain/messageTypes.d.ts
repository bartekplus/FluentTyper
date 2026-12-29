import type { PreferredTerminology } from "./grammar/review/preferredTerminology";
import type {
  ObservabilityConfig,
  ObservabilityEvent,
  ObservabilitySnapshot,
} from "./observability";
import type { PersonalizationEvent } from "./personalization/types";
import type { SuggestionThemeSettings } from "./themeDefaults";

// Context for CMD_BACKGROUND_PAGE_SET_CONFIG
export interface SetConfigContext {
  autocomplete: boolean;
  autocompleteOnEnter: boolean;
  autocompleteOnTab: boolean;
  insertSpaceAfterAutocomplete: boolean;
  selectByDigit: boolean;
  /** "Extension UI Language" for FluentTyper's own text on pages; "auto_detect" follows the browser. */
  extensionLanguage?: string;
  /** Show suggestions in one row instead of a list. */
  horizontalSuggestions: boolean;
  lang: string;
  /** With lang "auto_detect": the enabled languages and the one to use when unsure. */
  enabledLanguages?: string[];
  fallbackLanguage?: string;
  minWordLengthToPredict: number;
  inline_suggestion: boolean;
  preferNativeAutocomplete: boolean;
  codeMode: boolean;
  /** Suggest emoji by word and after a leading ":" (#504, #536). */
  emojiSuggestions?: boolean;
  enabled: boolean;
  showSuggestionFooter: boolean;
  /** Show the "Review text" button on the focused multi-line field. */
  showReviewButton?: boolean;
  /** Offer single-apply Review fixes in the suggestion popup while typing. */
  liveGrammarProposals?: boolean;
  /** Underline Review findings in the focused field while typing. */
  reviewWhileTyping?: boolean;
  /** "Local AI corrections in Review" preference (setup/consent is checked separately). */
  localAiReviewEnabled?: boolean;
  enabledGrammarRules: string[];
  reviewRuleOverrides?: Record<string, boolean>;
  preferredTerminology?: PreferredTerminology;
  reviewLongSentenceWords?: number;
  userDictionaryList: string[];
  // Theme configuration is reused by settings and options payloads.
  themeConfig?: SuggestionThemeSettings;
  observability?: ObservabilityConfig;
}

export type PredictionInputAction = "insert" | "delete" | "other";

// A prediction request after the background resolved its language and sender
export interface PredictRequestContext {
  text: string;
  nextChar: string;
  afterCursorTokenSuffix?: string;
  inputAction?: PredictionInputAction;
  lang: string;
  tabId: number;
  frameId: number;
  suggestionId: number;
  requestId: number;
  runtimeGeneration?: number;
  traceId?: string;
  traceStartedAtMs?: number;
}

// Context for CMD_BACKGROUND_PAGE_PREDICT_RESP
export interface PredictResponseContext extends Omit<
  PredictRequestContext,
  "afterCursorTokenSuffix" | "inputAction"
> {
  predictions: string[];
  snippetShortcuts?: Array<string | null>;
}

// Context for CMD_CONTENT_SCRIPT_PREDICT_REQ
export interface ContentScriptPredictRequestContext {
  /** Per-request code/literal context; suppress sentence casing, not authored capitals. */
  suppressAutoCapitalize?: boolean;
  /** Per-request code context; do not treat ":token" as an emoji shortcode. */
  suppressEmojiShortcode?: boolean;
  text: string;
  nextChar: string;
  afterCursorTokenSuffix?: string;
  inputAction?: PredictionInputAction;
  suggestionId: number;
  requestId: number;
  lang: string;
  documentLang?: string;
  runtimeGeneration?: number;
  traceId?: string;
  traceStartedAtMs?: number;
}

export interface ContentScriptRuntimeStatusContext {
  runtimeGeneration: number;
  domainURL?: string;
}

export interface GetAutoLanguageStatusContext {
  tabId?: number;
  frameId?: number;
  runtimeGeneration?: number;
  domainURL?: string;
}

export type ContentScriptUsageEventContext =
  | {
      eventType: "suggestion_accepted" | "snippet_expanded";
      triggerText: string;
      typedTextLength: number;
      insertedTextLength: number;
      language: string;
    }
  | { eventType: "suggestion_shown"; suggestionCount: number; language: string }
  | {
      eventType: "chars_inserted_from_snippet" | "chars_typed_for_trigger";
      amount: number;
      triggerText: string;
      language: string;
    };

export type DonationPromptAction = "shown" | "support_clicked" | "snooze" | "dismiss";

export interface PopupAckDonationMilestoneContext {
  promptId: string;
  action: DonationPromptAction;
  milestoneHours: number | null;
}

export interface ProductivityEventSummary {
  suggestionsShown: number;
  snippetsExpanded: number;
  charsInsertedFromSnippet: number;
  charsTypedForTrigger: number;
}

export interface ProductivityMetricSummary {
  acceptedSuggestions: number;
  charactersSaved: number;
  estimatedMinutesSaved: number;
}

export interface TopSnippetUsage {
  snippet: string;
  count: number;
  charactersSaved: number;
  estimatedMinutesSaved: number;
}

export interface LanguageUsageSummary {
  language: string;
  acceptedSuggestions: number;
  charactersSaved: number;
  estimatedMinutesSaved: number;
}

export interface WeeklyRecapSummary {
  weekKey: string;
  acceptedSuggestions: number;
  charactersSaved: number;
  estimatedMinutesSaved: number;
  topSnippet: TopSnippetUsage | null;
  milestonesCrossedHours: number[];
  equivalentTasks: number;
}

export interface MilestoneProgressSummary {
  previousMilestoneHours: number;
  nextMilestoneHours: number;
  progressPct: number;
  lifetimeHoursSaved: number;
}

export interface DailyTrendPoint {
  dateKey: string;
  acceptedSuggestions: number;
  charactersSaved: number;
  estimatedMinutesSaved: number;
}

export interface DonationPromptSummary {
  promptId: string;
  kind: "first_value" | "milestone" | "weekly_recap";
  milestoneHours: number | null;
}

export interface ProductivityDashboardStats {
  today: ProductivityMetricSummary;
  last7Days: ProductivityMetricSummary;
  lifetime: ProductivityMetricSummary;
  lifetimeEvents: ProductivityEventSummary;
  last7DaysEvents: ProductivityEventSummary;
  last7DaysTrend: DailyTrendPoint[];
  perLanguageLifetime: LanguageUsageSummary[];
  perLanguageLast7Days: LanguageUsageSummary[];
  topSnippets: TopSnippetUsage[];
  weekOverWeekDeltaPct: number | null;
  milestoneProgress: MilestoneProgressSummary;
  weeklyRecap: WeeklyRecapSummary;
  shouldShowWeeklyRecap: boolean;
  donationPrompt: DonationPromptSummary | null;
}

// Discriminated union for Message
export type Message =
  | {
      command: "CMD_FIELD_PREFERENCES";
      context: import("./fieldPreferences").FieldPreferenceRequest;
    }
  | { command: "CMD_BACKGROUND_PAGE_SET_CONFIG"; context: SetConfigContext }
  | {
      command: "CMD_BACKGROUND_PAGE_PREDICT_RESP";
      context: PredictResponseContext;
    }
  | { command: "CMD_TOGGLE_FT_ACTIVE_TAB" }
  | { command: "CMD_TRIGGER_FT_ACTIVE_TAB" }
  | { command: "CMD_REVIEW_FT_ACTIVE_TAB"; context?: { source?: "command" | "popup" } }
  | { command: "CMD_CONTENT_SCRIPT_DISABLE_REVIEW_RULE"; context: { ruleId: string } }
  | {
      command: "CMD_CONTENT_SCRIPT_ADD_TO_DICTIONARY";
      context: { word: string };
    }
  | {
      command: "CMD_CONTENT_SCRIPT_REVIEW_SPELLING";
      context: ReviewSpellingRequestContext;
    }
  | {
      command: "CMD_CONTENT_SCRIPT_REVIEW_ENGINE";
      context: import("./contracts/reviewEngine").ReviewEngineRequest;
    }
  | {
      command: "CMD_CONTENT_SCRIPT_RESOLVE_EMOJI_SHORTCODE";
      context: { query: string };
    }
  | { command: "CMD_GET_HOSTNAME" }
  | {
      command: "CMD_BACKGROUND_PAGE_UPDATE_LANG_CONFIG";
      context: { lang: string };
    }
  | {
      command: "CMD_CONTENT_SCRIPT_PREDICT_REQ";
      context: ContentScriptPredictRequestContext;
    }
  | {
      command: "CMD_OPTIONS_PAGE_CONFIG_CHANGE";
      context: Record<string, never>;
    }
  | {
      command: "CMD_CONTENT_SCRIPT_GET_CONFIG";
      context: Record<string, never>;
    }
  | { command: "CMD_POPUP_PAGE_ENABLE"; context: Record<string, never> }
  | { command: "CMD_POPUP_PAGE_DISABLE"; context: Record<string, never> }
  | { command: "CMD_STATUS_COMMAND"; context: { enabled: boolean } }
  | {
      command: "CMD_CONTENT_SCRIPT_USAGE_EVENT";
      context: ContentScriptUsageEventContext;
    }
  | {
      command: "CMD_CONTENT_SCRIPT_PERSONALIZATION_EVENT";
      context: PersonalizationEvent;
    }
  | {
      command: "CMD_CONTENT_SCRIPT_REPORT_RUNTIME_STATUS";
      context: ContentScriptRuntimeStatusContext;
    }
  | {
      command: "CMD_POPUP_GET_PRODUCTIVITY_STATS";
      context: Record<string, never>;
    }
  | {
      command: "CMD_POPUP_ACK_WEEKLY_RECAP";
      context: { weekKey: string };
    }
  | {
      command: "CMD_POPUP_ACK_DONATION_MILESTONE";
      context: PopupAckDonationMilestoneContext;
    }
  | {
      command: "CMD_OPTIONS_RESET_PRODUCTIVITY_STATS";
      context: Record<string, never>;
    }
  | {
      command: "CMD_OPTIONS_CLEAR_PERSONALIZATION";
      context: Record<string, never>;
    }
  | {
      command: "CMD_OPTIONS_GET_PERSONALIZATION_WORDS";
      context: Record<string, never>;
    }
  | {
      command: "CMD_OPTIONS_REMOVE_PERSONALIZATION_WORD";
      context: { language: string; normalizedWord: string };
    }
  | {
      command: "CMD_OPTIONS_GET_PREDICTOR_DEBUG_SNAPSHOT";
      context: Record<string, never>;
    }
  | {
      command: "CMD_OPTIONS_GET_OBSERVABILITY_SNAPSHOT";
      context: Record<string, never>;
    }
  | {
      command: "CMD_OPTIONS_CLEAR_OBSERVABILITY_EVENTS";
      context: Record<string, never>;
    }
  | {
      command: "CMD_CONTENT_SCRIPT_REPORT_OBSERVABILITY_EVENT";
      context: { event: ObservabilityEvent };
    }
  | {
      command: "CMD_CONTENT_SCRIPT_REPORT_OBSERVABILITY_MODULES";
      context: { modules: string[] };
    }
  | {
      command: "CMD_OPTIONS_REPORT_OBSERVABILITY_EVENT";
      context: { event: ObservabilityEvent };
    }
  | {
      command: "CMD_OPTIONS_REPORT_OBSERVABILITY_MODULES";
      context: { modules: string[] };
    }
  | {
      command: "CMD_GET_AUTO_LANGUAGE_STATUS";
      context: GetAutoLanguageStatusContext;
    }
  | {
      command: "CMD_LOCAL_AI_GET_STATUS";
      /** `probe` (options page only) re-checks hardware support through the runtime host. */
      context?: { probe?: boolean };
    }
  | { command: "CMD_LOCAL_AI_ENSURE_HOST"; context?: Record<string, never> }
  | { command: "CMD_LOCAL_AI_INSTALL"; context: { tier: "standard" | "compact" } }
  | { command: "CMD_LOCAL_AI_CANCEL_INSTALL"; context?: Record<string, never> }
  | { command: "CMD_LOCAL_AI_DELETE_MODEL"; context: { modelId: string } }
  | { command: "CMD_LOCAL_AI_OPEN_SETUP"; context?: Record<string, never> }
  | { command: "CMD_LOCAL_AI_DISMISS_SETUP_OFFER"; context?: Record<string, never> };
export type ConfigMessage = Extract<Message, { command: "CMD_BACKGROUND_PAGE_SET_CONFIG" }>;
export type PredictResponseMessage = Extract<
  Message,
  { command: "CMD_BACKGROUND_PAGE_PREDICT_RESP" }
>;
export type ReviewActiveTabMessage = Extract<Message, { command: "CMD_REVIEW_FT_ACTIVE_TAB" }>;
export type ContentScriptAddToDictionaryMessage = Extract<
  Message,
  { command: "CMD_CONTENT_SCRIPT_ADD_TO_DICTIONARY" }
>;
export type ContentScriptReviewSpellingMessage = Extract<
  Message,
  { command: "CMD_CONTENT_SCRIPT_REVIEW_SPELLING" }
>;
export type ContentScriptReviewEngineMessage = Extract<
  Message,
  { command: "CMD_CONTENT_SCRIPT_REVIEW_ENGINE" }
>;
export type ContentScriptResolveEmojiShortcodeMessage = Extract<
  Message,
  { command: "CMD_CONTENT_SCRIPT_RESOLVE_EMOJI_SHORTCODE" }
>;
export interface ResolveEmojiShortcodeResponse {
  emoji: string | null;
}
/** Words to look up for review; `before` is up to two preceding words, for ranking. */
export interface ReviewSpellingRequestContext {
  lang: string;
  words: Array<{ word: string; before: string }>;
}
/**
 * Per word, for the first words asked (the background bounds each lookup's time, so the
 * answer may be shorter; the rest were not looked up yet): null when known, else
 * Presage's candidates. `ok: false`: no dictionary for the language.
 */
export type ReviewSpellingResponse =
  { ok: true; results: Array<string[] | null> } | { ok: false; error?: "resource-failed" };
/** Background -> extension pages broadcast (runtime.sendMessage); not routed. */
export interface LocalAiStatusChangedMessage {
  command: "CMD_LOCAL_AI_STATUS_CHANGED";
  context: { status: import("./contracts/localAi").LocalAiStatus };
}
/** Response to every CMD_LOCAL_AI_* request. */
export type LocalAiCommandResponse =
  | { ok: true; status: import("./contracts/localAi").LocalAiStatus }
  | { ok: false; error: "forbidden" | "invalid" | "unavailable" };
export type UpdateLangConfigMessage = Extract<
  Message,
  { command: "CMD_BACKGROUND_PAGE_UPDATE_LANG_CONFIG" }
>;
export type ContentScriptPredictRequestMessage = Extract<
  Message,
  { command: "CMD_CONTENT_SCRIPT_PREDICT_REQ" }
>;
export type OptionsPageConfigChangeMessage = Extract<
  Message,
  { command: "CMD_OPTIONS_PAGE_CONFIG_CHANGE" }
>;
export type ContentScriptGetConfigMessage = Extract<
  Message,
  { command: "CMD_CONTENT_SCRIPT_GET_CONFIG" }
>;
export type PopupPageEnableMessage = Extract<Message, { command: "CMD_POPUP_PAGE_ENABLE" }>;
export type PopupPageDisableMessage = Extract<Message, { command: "CMD_POPUP_PAGE_DISABLE" }>;
export type PopupPageStatusMessage = Extract<Message, { command: "CMD_STATUS_COMMAND" }>;
export type ContentScriptUsageEventMessage = Extract<
  Message,
  { command: "CMD_CONTENT_SCRIPT_USAGE_EVENT" }
>;
export type ContentScriptPersonalizationEventMessage = Extract<
  Message,
  { command: "CMD_CONTENT_SCRIPT_PERSONALIZATION_EVENT" }
>;
export type ContentScriptRuntimeStatusMessage = Extract<
  Message,
  { command: "CMD_CONTENT_SCRIPT_REPORT_RUNTIME_STATUS" }
>;
export type PopupGetProductivityStatsMessage = Extract<
  Message,
  { command: "CMD_POPUP_GET_PRODUCTIVITY_STATS" }
>;
export type PopupAckWeeklyRecapMessage = Extract<
  Message,
  { command: "CMD_POPUP_ACK_WEEKLY_RECAP" }
>;
export type PopupAckDonationMilestoneMessage = Extract<
  Message,
  { command: "CMD_POPUP_ACK_DONATION_MILESTONE" }
>;

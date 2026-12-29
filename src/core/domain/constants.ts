// Centralized constants for command strings and config keys

/**
 * Returns true in a development build. Use the bare identifier: the build `define`
 * replaces it, but not `globalThis.__FT_DEV_BUILD__`.
 */
export function isDevBuild(): boolean {
  return typeof __FT_DEV_BUILD__ !== "undefined" && Boolean(__FT_DEV_BUILD__);
}

// Command Strings
export const CMD_CONTENT_SCRIPT_PREDICT_REQ = "CMD_CONTENT_SCRIPT_PREDICT_REQ";
export const CMD_BACKGROUND_PAGE_PREDICT_RESP = "CMD_BACKGROUND_PAGE_PREDICT_RESP";
export const CMD_BACKGROUND_PAGE_SET_CONFIG = "CMD_BACKGROUND_PAGE_SET_CONFIG";
export const CMD_BACKGROUND_PAGE_UPDATE_LANG_CONFIG = "CMD_BACKGROUND_PAGE_UPDATE_LANG_CONFIG";
export const CMD_OPTIONS_PAGE_CONFIG_CHANGE = "CMD_OPTIONS_PAGE_CONFIG_CHANGE";
export const CMD_CONTENT_SCRIPT_GET_CONFIG = "CMD_CONTENT_SCRIPT_GET_CONFIG";
export const CMD_TOGGLE_FT_ACTIVE_TAB = "CMD_TOGGLE_FT_ACTIVE_TAB";
export const CMD_TRIGGER_FT_ACTIVE_TAB = "CMD_TRIGGER_FT_ACTIVE_TAB";
export const CMD_TOGGLE_FT_ACTIVE_LANG = "CMD_TOGGLE_FT_ACTIVE_LANG";
export const CMD_REVIEW_FT_ACTIVE_TAB = "CMD_REVIEW_FT_ACTIVE_TAB";
export const CMD_CONTENT_SCRIPT_DISABLE_REVIEW_RULE = "CMD_CONTENT_SCRIPT_DISABLE_REVIEW_RULE";
export const CMD_CONTENT_SCRIPT_ADD_TO_DICTIONARY = "CMD_CONTENT_SCRIPT_ADD_TO_DICTIONARY";
export const CMD_CONTENT_SCRIPT_REVIEW_SPELLING = "CMD_CONTENT_SCRIPT_REVIEW_SPELLING";
export const CMD_CONTENT_SCRIPT_REVIEW_ENGINE = "CMD_CONTENT_SCRIPT_REVIEW_ENGINE";
export const CMD_CONTENT_SCRIPT_RESOLVE_EMOJI_SHORTCODE =
  "CMD_CONTENT_SCRIPT_RESOLVE_EMOJI_SHORTCODE";
export const CMD_GET_HOSTNAME = "CMD_GET_HOSTNAME";
export const CMD_CONTENT_SCRIPT_USAGE_EVENT = "CMD_CONTENT_SCRIPT_USAGE_EVENT";
export const CMD_CONTENT_SCRIPT_PERSONALIZATION_EVENT = "CMD_CONTENT_SCRIPT_PERSONALIZATION_EVENT";
export const CMD_CONTENT_SCRIPT_REPORT_RUNTIME_STATUS = "CMD_CONTENT_SCRIPT_REPORT_RUNTIME_STATUS";
export const CMD_POPUP_GET_PRODUCTIVITY_STATS = "CMD_POPUP_GET_PRODUCTIVITY_STATS";
export const CMD_POPUP_ACK_WEEKLY_RECAP = "CMD_POPUP_ACK_WEEKLY_RECAP";
export const CMD_POPUP_ACK_DONATION_MILESTONE = "CMD_POPUP_ACK_DONATION_MILESTONE";
export const CMD_OPTIONS_RESET_PRODUCTIVITY_STATS = "CMD_OPTIONS_RESET_PRODUCTIVITY_STATS";
export const CMD_OPTIONS_CLEAR_PERSONALIZATION = "CMD_OPTIONS_CLEAR_PERSONALIZATION";
export const CMD_OPTIONS_GET_PERSONALIZATION_WORDS = "CMD_OPTIONS_GET_PERSONALIZATION_WORDS";
export const CMD_OPTIONS_REMOVE_PERSONALIZATION_WORD = "CMD_OPTIONS_REMOVE_PERSONALIZATION_WORD";
export const CMD_OPTIONS_GET_PREDICTOR_DEBUG_SNAPSHOT = "CMD_OPTIONS_GET_PREDICTOR_DEBUG_SNAPSHOT";
export const CMD_OPTIONS_GET_OBSERVABILITY_SNAPSHOT = "CMD_OPTIONS_GET_OBSERVABILITY_SNAPSHOT";
export const CMD_OPTIONS_CLEAR_OBSERVABILITY_EVENTS = "CMD_OPTIONS_CLEAR_OBSERVABILITY_EVENTS";
export const CMD_GET_AUTO_LANGUAGE_STATUS = "CMD_GET_AUTO_LANGUAGE_STATUS";
export const CMD_CONTENT_SCRIPT_REPORT_OBSERVABILITY_EVENT =
  "CMD_CONTENT_SCRIPT_REPORT_OBSERVABILITY_EVENT";
export const CMD_OPTIONS_REPORT_OBSERVABILITY_EVENT = "CMD_OPTIONS_REPORT_OBSERVABILITY_EVENT";
export const CMD_CONTENT_SCRIPT_REPORT_OBSERVABILITY_MODULES =
  "CMD_CONTENT_SCRIPT_REPORT_OBSERVABILITY_MODULES";
export const CMD_OPTIONS_REPORT_OBSERVABILITY_MODULES = "CMD_OPTIONS_REPORT_OBSERVABILITY_MODULES";
// Local AI Review (optional on-device model; see src/core/domain/contracts/localAi.ts)
/** Any extension context or content script: current LocalAiStatus (no side effects). */
export const CMD_LOCAL_AI_GET_STATUS = "CMD_LOCAL_AI_GET_STATUS";
/** Content script, when a Review opens and setup is complete: make sure the runtime host exists. */
export const CMD_LOCAL_AI_ENSURE_HOST = "CMD_LOCAL_AI_ENSURE_HOST";
/** Options page only (explicit consent): download and install the selected model. */
export const CMD_LOCAL_AI_INSTALL = "CMD_LOCAL_AI_INSTALL";
/** Options page only. */
export const CMD_LOCAL_AI_CANCEL_INSTALL = "CMD_LOCAL_AI_CANCEL_INSTALL";
/** Options page only: delete FluentTyper-owned artifacts of one model. */
export const CMD_LOCAL_AI_DELETE_MODEL = "CMD_LOCAL_AI_DELETE_MODEL";
/** Content script: open the options page at the Local AI setup section. */
export const CMD_LOCAL_AI_OPEN_SETUP = "CMD_LOCAL_AI_OPEN_SETUP";
/** Content script: the user declined the Review panel's one-time setup offer. */
export const CMD_LOCAL_AI_DISMISS_SETUP_OFFER = "CMD_LOCAL_AI_DISMISS_SETUP_OFFER";
/** Background -> extension pages broadcast; not routed by the background. */
export const CMD_LOCAL_AI_STATUS_CHANGED = "CMD_LOCAL_AI_STATUS_CHANGED";

// Config Keys
export const KEY_AUTOCOMPLETE = "autocomplete";
export const KEY_AUTOCOMPLETE_ON_ENTER = "autocompleteOnEnter";
export const KEY_AUTOCOMPLETE_ON_TAB = "autocompleteOnTab";
export const KEY_SELECT_BY_DIGIT = "selectByDigit";
export const KEY_HORIZONTAL_SUGGESTIONS = "horizontalSuggestions";
export const KEY_MIN_WORD_LENGTH_TO_PREDICT = "minWordLengthToPredict";
export const KEY_NUM_SUGGESTIONS = "numSuggestions";
export const KEY_INSERT_SPACE_AFTER_AUTOCOMPLETE = "insertSpaceAfterAutocomplete";
export const KEY_AUTO_CAPITALIZE = "autoCapitalize";
export const KEY_TEXT_EXPANSIONS = "textExpansions";
/** The snippets a user has until they save their own list (the background reads these too). */
export const DEFAULT_TEXT_EXPANSIONS: Array<[string, string]> = [
  [
    "FF",
    "Check out FluentTyper, a phenomenal productivity app that autocompletes words as you type, saving loads of time. It's free, and I think you'll love it!",
  ],
  ["callMe", "Call me back once you get free."],
  ["asap", "as soon as possible"],
  ["afaik", "as far as I know"],
  ["eur", "€"],
  ["ddate", "Today is ${date}"],
  ["ttime", "The current time is ${time}"],
  ["ddatetime", "It is exactly ${datetime}"],
  ["dnextwk", "Let's touch base next week on ${date:+1w}"],
  ["rsales", "${random:Hi|Hello|Hey there} ${random:friend|mate|colleague}!"],
  ["purl", "Here is the link we discussed: ${page_url}"],
  ["ptitle", "Page Title: ${page_title}"],
  ["pdomain", "Domain: ${page_domain}"],
  ["rruuid", "Reference ID: ${uuid}"],
];

export const KEY_TIME_FORMAT = "timeFormat";
export const KEY_DATE_FORMAT = "dateFormat";
export const KEY_USER_DICTIONARY_LIST = "userDictionaryList";
export const KEY_LANGUAGE = "language";
export const KEY_FALLBACK_LANGUAGE = "fallbackLanguage";
export const KEY_ENABLED_LANGUAGES = "enabled_languages";
export const KEY_AUTO_LANGUAGE_SITE_PRIORS = "autoLanguageSitePriors";
export const KEY_REVIEW_RULE_OVERRIDES = "reviewRuleOverrides";
export const KEY_REVIEW_LONG_SENTENCE_WORDS = "reviewLongSentenceWords";
export const KEY_PREFERRED_TERMINOLOGY = "preferredTerminology";
export const KEY_ENABLED_GRAMMAR_RULES = "enabledGrammarRules";
/** @deprecated Legacy key – kept only for one-time migration in SettingsMigrationV3. */
export const KEY_LEGACY_APPLY_SPACING_RULES = "applySpacingRules";
export const KEY_GRAMMAR_RULES_V1_MIGRATED = "grammarRulesV1Migrated";
export const KEY_GRAMMAR_RULES_V1_BACKUP = "grammarRulesV1Backup";
export const KEY_GRAMMAR_RULES_V2_MIGRATED = "grammarRulesV2Migrated";
export const KEY_GRAMMAR_RULES_V2_BACKUP = "grammarRulesV2Backup";
export const KEY_GRAMMAR_RULES_V3_MIGRATED = "grammarRulesV3Migrated";
export const KEY_GRAMMAR_RULES_V3_BACKUP = "grammarRulesV3Backup";
export const KEY_SUGGESTION_THEME_V1_MIGRATED = "suggestionThemeV1Migrated";
export const KEY_SUGGESTION_THEME_V2_MIGRATED = "suggestionThemeV2Migrated";
export const KEY_DOMAIN_LIST_MODE = "domainListMode";
export const KEY_DEBUG_PRESAGE_PREDICTOR_ENABLED = "debugPresagePredictorEnabled";
export const KEY_OBSERVABILITY_ENABLED = "observabilityEnabled";
export const KEY_OBSERVABILITY_DEFAULT_LEVEL = "observabilityDefaultLevel";
export const KEY_OBSERVABILITY_MODULE_OVERRIDES = "observabilityModuleOverrides";
export const KEY_SHOW_SUGGESTION_FOOTER = "showSuggestionFooter";
/** @deprecated Legacy "Show language of prediction" key – kept only for migration in SettingsMigrationV10. */
export const KEY_LEGACY_DISPLAY_LANG_HEADER = "displayLangHeader";
export const KEY_SHOW_REVIEW_BUTTON = "showReviewButton";
/** Offer single-apply Review fixes in the suggestion popup while typing; never applied unasked. */
export const KEY_LIVE_GRAMMAR_PROPOSALS = "liveGrammarProposals";
/** Underline Review findings in the focused field while typing, without the Review panel; off unless turned on. */
export const KEY_REVIEW_WHILE_TYPING = "reviewWhileTyping";
/** "Local AI corrections in Review" preference; on for new users, blocked until setup. */
export const KEY_LOCAL_AI_REVIEW_ENABLED = "localAiReviewEnabled";
/** Selected model tier: "standard" | "compact". */
export const KEY_LOCAL_AI_REVIEW_TIER = "localAiReviewTier";
/** Explicit download consent record `{ modelId, tier, at }`, or absent. Never inferred. */
export const KEY_LOCAL_AI_REVIEW_CONSENT = "localAiReviewConsent";
/** The Review panel's one-time setup offer was declined. */
export const KEY_LOCAL_AI_SETUP_OFFER_DISMISSED = "localAiSetupOfferDismissed";
export const KEY_INLINE_SUGGESTION = "inline_suggestion";
export const KEY_PREFIX_ONLY_MODE = "prefixOnlyMode";
export const KEY_PERSONALIZATION_ENABLED = "personalizationEnabled";
export const KEY_EMOJI_SUGGESTIONS = "emojiSuggestions";
export const KEY_EMOJI_FIRST = "emojiFirst";
export const KEY_PREFER_NATIVE_AUTOCOMPLETE = "preferNativeAutocomplete";
export const KEY_CODE_MODE = "codeMode";
export const KEY_EXTENSION_LANGUAGE = "extensionLanguage";
export const KEY_SITE_PROFILES = "siteProfiles";
export const KEY_PRODUCTIVITY_STATS = "productivityStats";
// Theming Config Keys
export const KEY_SUGGESTION_BG_LIGHT = "suggestionBgLight";
export const KEY_SUGGESTION_TEXT_LIGHT = "suggestionTextLight";
export const KEY_SUGGESTION_HIGHLIGHT_BG_LIGHT = "suggestionHighlightBgLight";
export const KEY_SUGGESTION_HIGHLIGHT_TEXT_LIGHT = "suggestionHighlightTextLight";
export const KEY_SUGGESTION_BORDER_LIGHT = "suggestionBorderLight";
export const KEY_SUGGESTION_BG_DARK = "suggestionBgDark";
export const KEY_SUGGESTION_TEXT_DARK = "suggestionTextDark";
export const KEY_SUGGESTION_HIGHLIGHT_BG_DARK = "suggestionHighlightBgDark";
export const KEY_SUGGESTION_HIGHLIGHT_TEXT_DARK = "suggestionHighlightTextDark";
export const KEY_SUGGESTION_BORDER_DARK = "suggestionBorderDark";
export const KEY_SUGGESTION_FONT_SIZE = "suggestionFontSize";
export const KEY_SUGGESTION_PADDING_VERTICAL = "suggestionPaddingVertical";
export const KEY_SUGGESTION_PADDING_HORIZONTAL = "suggestionPaddingHorizontal";

// Popup Commands
export const CMD_POPUP_PAGE_ENABLE = "CMD_POPUP_PAGE_ENABLE";
export const CMD_POPUP_PAGE_DISABLE = "CMD_POPUP_PAGE_DISABLE";
export const CMD_STATUS_COMMAND = "CMD_STATUS_COMMAND";

export const DEFAULT_NUM_SUGGESTIONS = 5;
export const MAX_NUM_SUGGESTIONS = 10;
export const DEFAULT_DEBUG_PRESAGE_PREDICTOR_ENABLED = true;
export const DEFAULT_LOCAL_AI_REVIEW_ENABLED = true;
export const DEFAULT_PERSONALIZATION_ENABLED = true;

export const KEY_FIELD_PREFERENCES = "fieldPreferences";
export const CMD_FIELD_PREFERENCES = "CMD_FIELD_PREFERENCES";

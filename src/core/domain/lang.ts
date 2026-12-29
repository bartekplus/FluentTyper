import { PUNCTUATION_EQUIVALENTS } from "./spacingRules";

export const TEXT_EXPANDER_LANG = "textExpander";

// Strong RTL letters (digits, marks and U+FEFF are neutral).  Any other letter
// is a strong LTR character.  The containing element's computed `direction`
// only describes the paragraph — a Latin run inside an RTL paragraph still
// continues rightward — so anchoring must follow the run.
export const RTL_LETTER_REGEX =
  /(?=\p{L})[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

// Characters that are never part of a word in any language. U+0640 ARABIC
// TATWEEL is an intra-word joining filler rather than a letter, so "كتـــاب"
// has to reach Presage as "كتاب" — not split into fragments. Editors put
// U+200B, U+2060 and U+FEFF fillers in the DOM (CodeMirror 5 renders an empty
// line as U+200B). ZWNJ and ZWJ are part of words, so they stay.
const IGNORED_WORD_CHARS_REGEX = /[\u0640\u200B\u2060\uFEFF]/g;

export function stripIgnoredWordChars(text: string): string {
  return text.replace(IGNORED_WORD_CHARS_REGEX, "");
}

// Combining marks (Arabic tashkeel, Indic vowel signs) and ZWNJ are part of a
// word; splitting on them inflated the token evidence count.
export const LANGUAGE_TOKEN_REGEX = /\p{L}[\p{L}\p{M}\u200C]*/gu;

/** Enough text to trust a detected language: 20 letters or 3 words. */
export function hasQualifiedLanguageEvidence(text: string): boolean {
  return (
    (text.match(/\p{L}/gu)?.length ?? 0) >= 20 ||
    (text.match(LANGUAGE_TOKEN_REGEX)?.length ?? 0) >= 3
  );
}

export const SUPPORTED_LANGUAGES: Record<string, string> = {
  auto_detect: "Auto detect",
  en_US: "English (US)",
  fr_FR: "French",
  hr_HR: "Croatian",
  es_ES: "Spanish",
  el_GR: "Greek",
  sv_SE: "Swedish",
  de_DE: "German",
  pl_PL: "Polish",
  pt_BR: "Brazilian Portuguese",
  pt_PT: "European Portuguese",
  ar_SA: "Arabic",
  [TEXT_EXPANDER_LANG]: "Text Expander",
};

const SUPPORTED_LANGUAGE_KEYS = Object.keys(SUPPORTED_LANGUAGES);
export const SUPPORTED_PREDICTION_LANGUAGE_KEYS = SUPPORTED_LANGUAGE_KEYS.filter(
  (lang) => lang !== "auto_detect",
);

export function resolveEnabledLanguages(enabledLanguages: unknown): string[] {
  if (!Array.isArray(enabledLanguages)) {
    return SUPPORTED_PREDICTION_LANGUAGE_KEYS.slice();
  }
  const enabledSet = new Set(enabledLanguages);
  const filtered = SUPPORTED_PREDICTION_LANGUAGE_KEYS.filter((lang) => enabledSet.has(lang));
  return filtered.length > 0 ? filtered : SUPPORTED_PREDICTION_LANGUAGE_KEYS.slice();
}

/** Returns "auto_detect" if it is requested and more than one language is enabled. Else returns resolveFallbackLanguage. */
export function resolvePrimaryLanguage(language: string, enabledLanguages: string[]): string {
  if (language === "auto_detect" && enabledLanguages.length > 1) {
    return "auto_detect";
  }
  return resolveFallbackLanguage(language, enabledLanguages);
}

/** Returns the language if it is enabled. Else returns the first enabled language. */
export function resolveFallbackLanguage(language: string, enabledLanguages: string[]): string {
  return enabledLanguages.includes(language) ? language : enabledLanguages[0];
}

export const SUPPORTED_LANGUAGES_SHORT_CODE: Record<string, string> = {
  ar: "ar_SA",
  en: "en_US",
  fr: "fr_FR",
  hr: "hr_HR",
  es: "es_ES",
  el: "el_GR",
  sv: "sv_SE",
  de: "de_DE",
  pl: "pl_PL",
  pt: "pt_BR",
};

/** The lowercase base code of a language tag, for example "en" for "en_US" or "pt-BR". */
export function baseLanguage(tag: string): string {
  return tag.toLowerCase().split(/[_-]/)[0];
}

/** Reject detector answers whose writing system is absent. This does not identify a language. */
export function languageMatchesScript(language: string, text: string): boolean {
  const base = baseLanguage(language);
  const scripts: Record<string, RegExp> = {
    ja: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
    zh: /\p{Script=Han}/u,
    ko: /[\p{Script=Hangul}\p{Script=Han}]/u,
    ru: /\p{Script=Cyrillic}/u,
    uk: /\p{Script=Cyrillic}/u,
    he: /\p{Script=Hebrew}/u,
    hi: /\p{Script=Devanagari}/u,
    ar: /\p{Script=Arabic}/u,
    el: /\p{Script=Greek}/u,
  };
  const script =
    scripts[base] ??
    (Object.hasOwn(SUPPORTED_LANGUAGES_SHORT_CODE, base) ? /\p{Script=Latin}/u : null);
  return !script || script.test(text);
}

export interface ReviewLanguageChoice {
  language: string;
  source: "explicit" | "detected" | "fallback" | "unresolved";
  resource: string | null;
  failure?: "detection-failed";
}

export function normalizeLanguageTag(language: string): string {
  return language
    .trim()
    .replace(/-/g, "_")
    .replace(/^[a-z]{2,3}(?=_|$)/i, (base) => base.toLowerCase())
    .replace(/_([a-z]{2})$/i, (_, region: string) => `_${region.toUpperCase()}`);
}

/**
 * Resolves a two-letter language code (e.g. "pt") to a shipped locale,
 * respecting enabled languages and an optional preferred variant when
 * multiple variants share the same base language (pt_BR, pt_PT).
 */
export function resolveShortLanguageCode(
  base: string,
  enabled?: readonly string[],
  preferred?: string | null,
): string | null {
  const lowerBase = base.toLowerCase();
  const defaultLocale = Object.hasOwn(SUPPORTED_LANGUAGES_SHORT_CODE, lowerBase)
    ? SUPPORTED_LANGUAGES_SHORT_CODE[lowerBase]
    : null;
  if (!enabled) {
    if (preferred) {
      const normalizedPreferred = normalizeLanguageTag(preferred);
      if (
        normalizedPreferred !== TEXT_EXPANDER_LANG &&
        SUPPORTED_PREDICTION_LANGUAGE_KEYS.includes(normalizedPreferred) &&
        baseLanguage(normalizedPreferred) === lowerBase
      ) {
        return normalizedPreferred;
      }
    }
    return defaultLocale;
  }
  const matching = enabled.filter(
    (lang) => lang !== TEXT_EXPANDER_LANG && baseLanguage(lang) === lowerBase,
  );
  if (matching.length === 0) {
    return null;
  }
  if (matching.length === 1) {
    return matching[0];
  }
  if (preferred) {
    const normalizedPreferred = normalizeLanguageTag(preferred);
    if (matching.includes(normalizedPreferred)) {
      return normalizedPreferred;
    }
  }
  if (defaultLocale && matching.includes(defaultLocale)) {
    return defaultLocale;
  }
  return matching[0];
}

/** Only shipped dictionaries are eligible. Regional fallbacks require an explicit compatibility policy. */
export function reviewDictionaryLanguage(language: string): string | null {
  const normalized = normalizeLanguageTag(language);
  if (normalized !== TEXT_EXPANDER_LANG && SUPPORTED_PREDICTION_LANGUAGE_KEYS.includes(normalized))
    return normalized;
  const base = normalized.toLowerCase();
  if (Object.hasOwn(SUPPORTED_LANGUAGES_SHORT_CODE, base))
    return SUPPORTED_LANGUAGES_SHORT_CODE[base];
  // These variants permit limited typo checks, with authored dialect forms preserved.
  if (["en_GB", "en_AU", "en_CA"].includes(normalized)) return "en_US";
  return null;
}

/** Explicit choices win. A reliable unsupported detection never becomes another language. */
export function resolveReviewLanguage(
  requested: string,
  detected: string | null = null,
  enabled: readonly string[] = [],
  fallback = "und",
  sampleText?: string,
): ReviewLanguageChoice {
  if (requested !== "auto_detect") {
    const language = normalizeLanguageTag(requested);
    return { language, source: "explicit", resource: reviewDictionaryLanguage(language) };
  }
  if (detected && sampleText !== undefined && !languageMatchesScript(detected, sampleText))
    detected = null;
  const qualified =
    sampleText === undefined ||
    hasQualifiedLanguageEvidence(sampleText) ||
    /[\p{Script=Greek}\p{Script=Arabic}]/u.test(sampleText);
  if (detected && detected !== "und" && (qualified || !reviewDictionaryLanguage(detected))) {
    const language = normalizeLanguageTag(detected);
    if (language.length === 2) {
      const resolved = resolveShortLanguageCode(language, enabled, fallback);
      if (resolved) {
        return { language: resolved, source: "detected", resource: resolved };
      }
      const defaultResource = reviewDictionaryLanguage(language);
      return {
        language: defaultResource ?? language,
        source: "detected",
        resource: null,
      };
    }
    const resource = reviewDictionaryLanguage(language);
    return {
      language,
      source: "detected",
      resource: resource && enabled.includes(resource) ? resource : null,
    };
  }
  const resource = enabled.includes(fallback) ? reviewDictionaryLanguage(fallback) : null;
  return resource
    ? { language: fallback, source: "fallback", resource }
    : { language: "und", source: "unresolved", resource: null };
}

const BASE_SEPARATOR_CHARS_REGEX_SOURCE =
  '\\s+|!|"|#|\\$|%|&|\\(|\\)|\\*|\\+|,|-|\\.|\\/|:|;|<|=|>|\\?|@|\\[|\\\\|\\]|\\^|_|`|{|\\||}|~';
const TYPOGRAPHIC_SEPARATOR_CHARS_REGEX_SOURCE = [
  "\\u201C|\\u201D|\\u2018|\\u2014|\\u2013|\\u2026|\\u201E|\\u00AB|\\u00BB|\\u2039|\\u203A",
  ...Object.keys(PUNCTUATION_EQUIVALENTS),
].join("|");
const DEFAULT_SEPARATOR_CHARS_REGEX_SOURCE = `${BASE_SEPARATOR_CHARS_REGEX_SOURCE}|${TYPOGRAPHIC_SEPARATOR_CHARS_REGEX_SOURCE}`;

export const DEFAULT_SEPARATOR_CHARS_REGEX: RegExp = RegExp(DEFAULT_SEPARATOR_CHARS_REGEX_SOURCE);
// U+0640 (ARABIC TATWEEL) is deliberately NOT a separator: it is an
// intra-word joining filler, so "كتـــاب" is a single word. Splitting on it
// would hand Presage a fragment ("اب"). It is stripped instead, see
// stripIgnoredWordChars.
export const LANG_SEPARATOR_CHARS_REGEX: Record<string, RegExp> = {
  ...Object.fromEntries(
    SUPPORTED_LANGUAGE_KEYS.map((lang) => [lang, DEFAULT_SEPARATOR_CHARS_REGEX]),
  ),
  fr_FR: RegExp(`${DEFAULT_SEPARATOR_CHARS_REGEX_SOURCE}|'|\\u2019`),
};
export const LANG_ADDITIONAL_SEPARATOR_REGEX: Record<string, RegExp | undefined> = {
  fr_FR: /['\u2019]/g,
};

/**
 * The locale FluentTyper's own UI text uses: the "Extension UI Language"
 * setting, or the browser's language when it is unset or "auto_detect".
 */
export function resolveUiLanguage(
  extensionLanguage: string | undefined,
  browserLanguage: string,
): string {
  return extensionLanguage && extensionLanguage !== "auto_detect"
    ? extensionLanguage
    : browserLanguage || "en";
}

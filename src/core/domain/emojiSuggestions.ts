import emojiKeywords from "emojilib";
import { MIN_SHORTCODE_QUERY_LENGTH } from "./emojiShortcode";

export {
  extractClosedEmojiShortcode,
  extractEmojiShortcode,
  extractEmojiShortcodeSuffix,
  type EmojiShortcode,
} from "./emojiShortcode";

/** Shortest typed word that also matches emoji names and keywords by prefix. */
const MIN_EMOJI_PREFIX_LENGTH = 3;
// Shorter keywords are flag country codes and letters: "is" -> 🇮🇸, "to" -> 🇹🇴.
const MIN_KEYWORD_LENGTH = 3;
// Standard 2-char shortcode aliases that have no prose ambiguity after ":".
const SHORT_ALIASES = new Set(["+1", "-1"]);
// emojilib keywords that are everyday filler words: "not" -> 🙈, "for" -> ⏹️.
const FILLER_KEYWORDS = new Set([
  "can",
  "for",
  "have",
  "here",
  "its",
  "not",
  "off",
  "out",
  "over",
  "then",
  "this",
  "what",
  "when",
  "you",
]);

export interface EmojiMatch {
  emoji: string;
  /** Canonical emojilib name, e.g. "face_with_tears_of_joy" or "man in tuxedo". */
  name: string;
}

interface EmojiEntry extends EmojiMatch {
  /** Lowercased underscore-joined name, e.g. "man_in_tuxedo". */
  shortcode: string;
  nameWords: string[];
  allNameWords: string[];
  keywords: string[];
  shortAliases: string[];
}

// emojilib lists the canonical name first, then the search keywords.
const EMOJI_ENTRIES: EmojiEntry[] = Object.entries(emojiKeywords).map(
  ([emoji, [name = "", ...keywords]]) => {
    const shortcode = name.toLocaleLowerCase().replace(/ /g, "_");
    const words = name.split(/[_ ]/u);
    const lowerKeywords = keywords.map((keyword) => keyword.toLocaleLowerCase());
    return {
      emoji,
      name,
      shortcode,
      // Only the first and last word: middle words are "with", "of", "the" ("the" -> 🤣).
      nameWords: [words[0] ?? "", words.at(-1) ?? ""],
      allNameWords: shortcode.split("_"),
      keywords: lowerKeywords.filter(
        (keyword) => keyword.length >= MIN_KEYWORD_LENGTH && !FILLER_KEYWORDS.has(keyword),
      ),
      shortAliases: lowerKeywords.filter((keyword) => SHORT_ALIASES.has(keyword)),
    };
  },
);

// Tiers step by 1000 so the position inside a tier only breaks ties.
const TIER_STEP = 1000;

function matchScore(entry: EmojiEntry, token: string, allowPrefix: boolean): number | null {
  if (entry.name === token) {
    return 0;
  }
  const nameWord = entry.nameWords.indexOf(token);
  if (nameWord !== -1) {
    return TIER_STEP + nameWord;
  }
  const keyword = entry.keywords.indexOf(token);
  if (keyword !== -1) {
    return 2 * TIER_STEP + keyword;
  }
  if (!allowPrefix) {
    return null;
  }
  const namePrefix = entry.nameWords.findIndex((word) => word.startsWith(token));
  if (namePrefix !== -1) {
    return 3 * TIER_STEP + namePrefix;
  }
  const keywordPrefix = entry.keywords.findIndex((word) => word.startsWith(token));
  return keywordPrefix === -1 ? null : 4 * TIER_STEP + keywordPrefix;
}

function shortcodeScore(entry: EmojiEntry, query: string): number | null {
  if (entry.shortcode === query || entry.shortAliases.includes(query)) {
    return 0;
  }
  const nameWord = entry.nameWords.indexOf(query);
  if (nameWord !== -1) {
    return TIER_STEP + nameWord;
  }
  const keyword = entry.keywords.indexOf(query);
  if (keyword !== -1) {
    return 2 * TIER_STEP + keyword;
  }
  if (entry.shortcode.startsWith(query)) {
    return 3 * TIER_STEP + entry.shortcode.length;
  }
  const middleWord = entry.allNameWords.indexOf(query);
  if (middleWord !== -1) {
    return 4 * TIER_STEP + middleWord;
  }
  const namePrefix = entry.nameWords.findIndex((word) => word.startsWith(query));
  if (namePrefix !== -1) {
    return 5 * TIER_STEP + namePrefix;
  }
  const keywordPrefix = entry.keywords.findIndex((word) => word.startsWith(query));
  return keywordPrefix === -1 ? null : 6 * TIER_STEP + keywordPrefix;
}

/**
 * Emoji whose name or keyword matches the lowercased word being typed, best first:
 * full name, first or last name word, keyword, then name and keyword prefixes.
 * Prefixes only with `prefix` set and from MIN_EMOJI_PREFIX_LENGTH letters.
 * shortcut: linear scan per keystroke, build a prefix index if profiling shows cost.
 */
export function matchEmoji(token: string, limit: number, prefix = true): EmojiMatch[] {
  // One letter ("a", "i") is never meant as an emoji.
  if (limit <= 0 || token.length < 2) {
    return [];
  }
  const allowPrefix = prefix && token.length >= MIN_EMOJI_PREFIX_LENGTH;
  return EMOJI_ENTRIES.flatMap((entry) => {
    const score = matchScore(entry, token, allowPrefix);
    return score === null ? [] : [{ score, entry }];
  })
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map(({ entry: { emoji, name } }) => ({ emoji, name }));
}

// Standard Slack/GitHub/Discord shortcodes whose emojilib canonical name differs
// from the common alias (e.g. "red_heart" vs "heart", "hundred_points" vs "100").
const STANDARD_SHORTCODE_OVERRIDES: Readonly<Record<string, string>> = {
  heart: "❤️",
  smile: "😄",
  "100": "💯",
  sob: "😭",
  cry: "😢",
  tada: "🎉",
  wave: "👋",
  thumbsup: "👍",
  thumbsdown: "👎",
};

const EMOJI_BY_GLYPH = new Map(EMOJI_ENTRIES.map((entry) => [entry.emoji, entry]));

function exactShortcodeScore(entry: EmojiEntry, query: string): number | null {
  if (entry.shortcode === query || entry.shortAliases.includes(query)) {
    return 0;
  }
  const nameWord = entry.nameWords.indexOf(query);
  if (nameWord !== -1) {
    return TIER_STEP + nameWord;
  }
  const keyword = entry.keywords.indexOf(query);
  return keyword === -1 ? null : 2 * TIER_STEP + keyword;
}

/**
 * Resolves a closed ":query:" shortcode to a single emoji without prefix matching
 * (#541), so incomplete prefixes like ":fi:" or unknown tokens like ":foo:" stay
 * untouched while exact shortcodes and aliases like ":joy:" expand directly.
 */
export function resolveClosedEmojiShortcode(query: string): EmojiMatch | null {
  const normalized = query.toLocaleLowerCase();
  if (normalized.length < MIN_SHORTCODE_QUERY_LENGTH) {
    return null;
  }
  if (Object.hasOwn(STANDARD_SHORTCODE_OVERRIDES, normalized)) {
    const emoji = STANDARD_SHORTCODE_OVERRIDES[normalized];
    const entry = EMOJI_BY_GLYPH.get(emoji);
    return { emoji, name: entry?.name ?? normalized };
  }
  let best: { score: number; entry: EmojiEntry } | null = null;
  for (const entry of EMOJI_ENTRIES) {
    const score = exactShortcodeScore(entry, normalized);
    if (score !== null && (best === null || score < best.score)) {
      best = { score, entry };
      if (score === 0) {
        break;
      }
    }
  }
  return best ? { emoji: best.entry.emoji, name: best.entry.name } : null;
}

/**
 * Emoji matching an explicit ":query" shortcode (#536): always allows prefixes
 * (from 2 characters), full-name prefixes with underscores (":thumbs_up",
 * ":face_with"), and "+1"/"-1" aliases.
 */
export function matchEmojiShortcode(query: string, limit: number): EmojiMatch[] {
  const normalized = query.toLocaleLowerCase();
  if (limit <= 0 || normalized.length < MIN_SHORTCODE_QUERY_LENGTH) {
    return [];
  }
  return EMOJI_ENTRIES.flatMap((entry) => {
    const score = shortcodeScore(entry, normalized);
    return score === null ? [] : [{ score, entry }];
  })
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map(({ entry: { emoji, name } }) => ({ emoji, name }));
}

/** Shortest query after ":" in explicit emoji-only mode (e.g. ":ok", ":fi"). */
export const MIN_SHORTCODE_QUERY_LENGTH = 2;

// Leading ":" at text start or after whitespace/fillers, followed by >= 2 shortcode chars.
const EMOJI_SHORTCODE_REGEX = /(?:^|[\s\u00A0\u200B\u2060\uFEFF])(:([a-z0-9+-][a-z0-9_+-]+))$/iu;
// Closed ":shortcode:" at text start or after whitespace/fillers, ending with ":".
const CLOSED_EMOJI_SHORTCODE_REGEX =
  /(?:^|[\s\u00A0\u200B\u2060\uFEFF])(:([a-z0-9+-][a-z0-9_+-]+):)$/iu;
const EMOJI_SHORTCODE_SUFFIX_REGEX = /^[a-z0-9_+-]*/iu;

export interface EmojiShortcode {
  /** Full token including leading colon, e.g. ":thumbs_up". */
  token: string;
  /** Lowercased search query after ":", e.g. "thumbs_up". */
  query: string;
  /** UTF-16 start offset of ":" in the source string. */
  start: number;
}

/**
 * Extracts a trailing ":query" emoji shortcode token when ":" begins the token
 * (at start of text or after whitespace). Returns null for bare ":", 1-char
 * emoticons (":D", ":)"), and mid-word colons ("http://", "Note:fire", "12:30").
 */
export function extractEmojiShortcode(beforeCursor: string): EmojiShortcode | null {
  const match = EMOJI_SHORTCODE_REGEX.exec(beforeCursor);
  if (!match) {
    return null;
  }
  const token = match[1];
  const query = match[2].toLocaleLowerCase();
  if (query.length < MIN_SHORTCODE_QUERY_LENGTH) {
    return null;
  }
  return {
    token,
    query,
    start: beforeCursor.length - token.length,
  };
}

/** Trailing shortcode characters immediately after the caret (for mid-token edits). */
export function extractEmojiShortcodeSuffix(afterCursor: string): string {
  return EMOJI_SHORTCODE_SUFFIX_REGEX.exec(afterCursor)?.[0] ?? "";
}

/**
 * Extracts a closed ":query:" emoji shortcode token when ":" begins the token
 * (at start of text or after whitespace) and a closing ":" ends it.
 */
export function extractClosedEmojiShortcode(beforeCursor: string): EmojiShortcode | null {
  const match = CLOSED_EMOJI_SHORTCODE_REGEX.exec(beforeCursor);
  if (!match) {
    return null;
  }
  const token = match[1];
  const query = match[2].toLocaleLowerCase();
  if (query.length < MIN_SHORTCODE_QUERY_LENGTH) {
    return null;
  }
  return {
    token,
    query,
    start: beforeCursor.length - token.length,
  };
}

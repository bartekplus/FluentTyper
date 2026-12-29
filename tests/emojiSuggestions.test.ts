import { describe, expect, test } from "bun:test";
import {
  extractClosedEmojiShortcode,
  extractEmojiShortcode,
  extractEmojiShortcodeSuffix,
  matchEmoji,
  matchEmojiShortcode,
  resolveClosedEmojiShortcode,
} from "../src/core/domain/emojiSuggestions";

const emojiFor = (token: string, limit = 2, prefix = true) =>
  matchEmoji(token, limit, prefix).map(({ emoji }) => emoji);

const shortcodeEmojiFor = (query: string, limit = 5) =>
  matchEmojiShortcode(query, limit).map(({ emoji }) => emoji);

describe("matchEmoji (#504)", () => {
  test("a word of the emoji name matches: joy -> face with tears of joy", () => {
    expect(emojiFor("joy")).toContain("😂");
  });

  test("an exact name ranks first and returns the name", () => {
    expect(matchEmoji("fire", 1)).toEqual([{ emoji: "🔥", name: "fire" }]);
  });

  test("an exact keyword matches", () => {
    expect(emojiFor("victory", 1)).toEqual(["✌️"]);
  });

  test("short words, country codes and filler keywords find nothing", () => {
    for (const word of ["a", "v", "is", "to", "be", "in", "for", "not", "you", "this"]) {
      expect(emojiFor(word, 2, false)).toEqual([]);
    }
    expect(emojiFor("ok", 1, false)).toEqual(["👌"]);
  });

  test("prefix matches start at three letters", () => {
    expect(emojiFor("pi", 10)).not.toContain("🍕");
    expect(emojiFor("piz", 1)).toEqual(["🍕"]);
  });

  test("prefix matches can be turned off for a finished word", () => {
    expect(emojiFor("the", 2, false)).toEqual([]);
    expect(emojiFor("cat", 1, false)).toEqual(["🐈"]);
  });

  test("middle words of a name do not match, so stop words find nothing", () => {
    for (const word of ["the", "of", "and", "with", "in"]) {
      expect(emojiFor(word, 2, false)).toEqual([]);
    }
  });

  test("names with spaces split into words too", () => {
    expect(emojiFor("tuxedo", 3, false)).toContain("🤵\u200d♀️");
  });

  test("returns nothing for no match or an empty token", () => {
    expect(emojiFor("xyzq")).toEqual([]);
    expect(emojiFor("")).toEqual([]);
  });

  test("never returns more than the limit", () => {
    expect(emojiFor("face", 2)).toHaveLength(2);
  });
});

describe("extractEmojiShortcode (#536)", () => {
  test.each([
    [":fire", { token: ":fire", query: "fire", start: 0 }],
    ["hello :fire", { token: ":fire", query: "fire", start: 6 }],
    ["hello\n:fire", { token: ":fire", query: "fire", start: 6 }],
    ["\u200B:fire", { token: ":fire", query: "fire", start: 1 }],
    ["hello :thumbs_up", { token: ":thumbs_up", query: "thumbs_up", start: 6 }],
    ["hello :thumbs_", { token: ":thumbs_", query: "thumbs_", start: 6 }],
    ["hello :+1", { token: ":+1", query: "+1", start: 6 }],
    ["hello :-1", { token: ":-1", query: "-1", start: 6 }],
    ["hello :x-ray", { token: ":x-ray", query: "x-ray", start: 6 }],
    ["hello :FIRE", { token: ":FIRE", query: "fire", start: 6 }],
  ])("extracts %p as %o", (input, expected) => {
    expect(extractEmojiShortcode(input)).toEqual(expected);
  });

  test.each([
    ":",
    "hello :",
    "hello :f",
    "hello :D",
    "hello :)",
    "hello :-)",
    "Note:fire",
    "http://example.com",
    "localhost:3000",
    "12:30",
    "std::vector",
    "a:hover",
    ":fire:",
    "hello :fire ",
  ])("ignores non-shortcode input %p", (input) => {
    expect(extractEmojiShortcode(input)).toBeNull();
  });

  test("extracts trailing shortcode characters after the caret", () => {
    expect(extractEmojiShortcodeSuffix("mbs_up rest")).toBe("mbs_up");
    expect(extractEmojiShortcodeSuffix(" rest")).toBe("");
    expect(extractEmojiShortcodeSuffix("up!")).toBe("up");
  });
});

describe("matchEmojiShortcode (#536)", () => {
  test("returns exact shortcode first and fills up to the limit", () => {
    const matches = shortcodeEmojiFor("fire", 5);
    expect(matches).toHaveLength(5);
    expect(matches[0]).toBe("🔥");
  });

  test("matches underscore shortcodes and prefixes", () => {
    expect(shortcodeEmojiFor("thumbs_up", 1)).toEqual(["👍"]);
    expect(shortcodeEmojiFor("thumbs_", 2)).toEqual(["👍", "👎"]);
    expect(shortcodeEmojiFor("face_with", 3)).toHaveLength(3);
  });

  test("matches +1, -1, and hyphenated names", () => {
    expect(shortcodeEmojiFor("+1", 1)).toEqual(["👍"]);
    expect(shortcodeEmojiFor("-1", 1)).toEqual(["👎"]);
    expect(shortcodeEmojiFor("x-ray", 1)).toEqual(["🩻"]);
  });

  test("matches 2-character prefixes without country-code flags or :XD emoticons", () => {
    const thMatches = shortcodeEmojiFor("th", 5);
    expect(thMatches).toContain("👍");
    expect(thMatches).not.toContain("🇹🇭");
    expect(shortcodeEmojiFor("xd", 5)).toEqual([]);
  });

  test("returns nothing for empty, 1-char, or zero-limit queries", () => {
    expect(shortcodeEmojiFor("", 5)).toEqual([]);
    expect(shortcodeEmojiFor("f", 5)).toEqual([]);
    expect(shortcodeEmojiFor("fire", 0)).toEqual([]);
  });
});

describe("closed :shortcode: auto-expansion (#541)", () => {
  test.each([
    [":joy:", { token: ":joy:", query: "joy", start: 0 }],
    ["hello :joy:", { token: ":joy:", query: "joy", start: 6 }],
    ["hello\n:thumbs_up:", { token: ":thumbs_up:", query: "thumbs_up", start: 6 }],
    ["hello :+1:", { token: ":+1:", query: "+1", start: 6 }],
    ["hello :FIRE:", { token: ":FIRE:", query: "fire", start: 6 }],
  ])("extractClosedEmojiShortcode(%p) -> %o", (input, expected) => {
    expect(extractClosedEmojiShortcode(input)).toEqual(expected);
  });

  test.each([
    ":",
    "::",
    ":a:",
    ":joy",
    "Note:joy:",
    "http://example.com:",
    "12:30:",
    "std::vector:",
    "hello :joy: ",
  ])("extractClosedEmojiShortcode ignores %p", (input) => {
    expect(extractClosedEmojiShortcode(input)).toBeNull();
  });

  test.each([
    ["joy", "😂"],
    ["fire", "🔥"],
    ["thumbs_up", "👍"],
    ["+1", "👍"],
    ["-1", "👎"],
    ["heart", "❤️"],
    ["smile", "😄"],
    ["100", "💯"],
    ["rocket", "🚀"],
    ["ok", "👌"],
  ])("resolveClosedEmojiShortcode(%p) -> %s", (query, expectedEmoji) => {
    expect(resolveClosedEmojiShortcode(query)?.emoji).toBe(expectedEmoji);
  });

  test.each(["", "f", "fi", "th", "foo", "nonexistent_emoji"])(
    "resolveClosedEmojiShortcode ignores prefix/unknown %p",
    (query) => {
      expect(resolveClosedEmojiShortcode(query)).toBeNull();
    },
  );
});

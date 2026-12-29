import { describe, expect, test } from "bun:test";
import { resolveSelectionWrapper } from "../../src/core/domain/grammar/wrapSelection";

describe("resolveSelectionWrapper (#541)", () => {
  test.each([
    ["(", { open: "(", close: ")" }],
    ["[", { open: "[", close: "]" }],
    ["{", { open: "{", close: "}" }],
    ['"', { open: '"', close: '"' }],
    ["'", { open: "'", close: "'" }],
    ["`", { open: "`", close: "`" }],
    ["«", { open: "«", close: "»" }],
  ])("maps %p when autoBracketClose is enabled", (key, expected) => {
    expect(
      resolveSelectionWrapper({
        key,
        enabledGrammarRules: ["autoBracketClose"],
        lang: "en_US",
        isCodeContext: false,
      }),
    ).toEqual(expected);
  });

  test("returns null when autoBracketClose is disabled or key is not a wrapper", () => {
    expect(
      resolveSelectionWrapper({
        key: '"',
        enabledGrammarRules: ["smartQuoteNormalization"],
        lang: "en_US",
        isCodeContext: false,
      }),
    ).toBeNull();
    expect(
      resolveSelectionWrapper({
        key: "<",
        enabledGrammarRules: ["autoBracketClose"],
        lang: "en_US",
        isCodeContext: false,
      }),
    ).toBeNull();
    expect(
      resolveSelectionWrapper({
        key: "a",
        enabledGrammarRules: ["autoBracketClose"],
        lang: "en_US",
        isCodeContext: false,
      }),
    ).toBeNull();
  });

  test("uses localized smart quotes when smartQuoteNormalization is enabled outside code", () => {
    expect(
      resolveSelectionWrapper({
        key: '"',
        enabledGrammarRules: ["autoBracketClose", "smartQuoteNormalization"],
        lang: "en_US",
        isCodeContext: false,
      }),
    ).toEqual({ open: "“", close: "”" });

    expect(
      resolveSelectionWrapper({
        key: "'",
        enabledGrammarRules: ["autoBracketClose", "smartQuoteNormalization"],
        lang: "en_US",
        isCodeContext: false,
      }),
    ).toEqual({ open: "‘", close: "’" });

    expect(
      resolveSelectionWrapper({
        key: '"',
        enabledGrammarRules: ["autoBracketClose", "smartQuoteNormalization"],
        lang: "fr_FR",
        isCodeContext: false,
      }),
    ).toEqual({ open: "«\u00A0", close: "\u00A0»" });

    expect(
      resolveSelectionWrapper({
        key: '"',
        enabledGrammarRules: ["autoBracketClose", "smartQuoteNormalization"],
        lang: "pl_PL",
        isCodeContext: false,
      }),
    ).toEqual({ open: "„", close: "”" });
  });

  test("keeps straight quotes in code context even with smartQuoteNormalization enabled", () => {
    expect(
      resolveSelectionWrapper({
        key: '"',
        enabledGrammarRules: ["autoBracketClose", "smartQuoteNormalization"],
        lang: "en_US",
        isCodeContext: true,
      }),
    ).toEqual({ open: '"', close: '"' });
    expect(
      resolveSelectionWrapper({
        key: "'",
        enabledGrammarRules: ["autoBracketClose", "smartQuoteNormalization"],
        lang: "en_US",
        isCodeContext: true,
      }),
    ).toEqual({ open: "'", close: "'" });
  });
});

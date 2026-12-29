import { resolveTypographyProfile } from "./typographyProfiles";

export interface SelectionWrapperPair {
  open: string;
  close: string;
}

const STATIC_SELECTION_WRAPPERS: Readonly<Record<string, SelectionWrapperPair>> = {
  "(": { open: "(", close: ")" },
  "[": { open: "[", close: "]" },
  "{": { open: "{", close: "}" },
  "`": { open: "`", close: "`" },
  "«": { open: "«", close: "»" },
};

/**
 * Resolves the opening and closing wrapper pair when typing `key` over a
 * non-collapsed selection. Gated on `autoBracketClose`; respects
 * `smartQuoteNormalization` outside code contexts.
 */
export function resolveSelectionWrapper(args: {
  key: string;
  enabledGrammarRules: readonly string[];
  lang: string;
  isCodeContext: boolean;
}): SelectionWrapperPair | null {
  if (!args.enabledGrammarRules.includes("autoBracketClose")) {
    return null;
  }

  if (Object.hasOwn(STATIC_SELECTION_WRAPPERS, args.key)) {
    return STATIC_SELECTION_WRAPPERS[args.key];
  }

  if (args.key !== '"' && args.key !== "'") {
    return null;
  }

  if (!args.isCodeContext && args.enabledGrammarRules.includes("smartQuoteNormalization")) {
    const profile = resolveTypographyProfile(args.lang);
    if (args.key === '"') {
      return {
        open: `${profile.double[0]}${profile.quoteSpace}`,
        close: `${profile.quoteSpace}${profile.double[1]}`,
      };
    }
    return {
      open: profile.single[0],
      close: profile.single[1],
    };
  }

  return { open: args.key, close: args.key };
}

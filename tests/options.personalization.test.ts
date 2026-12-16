import fs from "node:fs";
import path from "node:path";
import { jest } from "bun:test";
import {
  CMD_OPTIONS_GET_PERSONALIZATION_WORDS,
  CMD_OPTIONS_REMOVE_PERSONALIZATION_WORD,
} from "../src/core/domain/constants";
import type { PersonalizationWordSummary } from "../src/core/domain/personalization/types";
import {
  createSettingsExportSnapshot,
  sanitizeSettingsImportSnapshot,
} from "../src/ui/options/settings";
import { renderPersonalizationWordsPanel } from "../src/ui/options/PersonalizationWordsPanel";
import { PERSONALIZATION_STORAGE_KEY } from "../src/core/application/personalization/PersonalizationRepository";

describe("options personalization privacy", () => {
  test("excludes learned words from settings export and import", () => {
    const source = {
      "store.settings.language": JSON.stringify("en_US"),
      [PERSONALIZATION_STORAGE_KEY]: JSON.stringify({
        version: 1,
        languages: { en_US: { private: { display: "private", score: 2 } } },
      }),
    };

    expect(createSettingsExportSnapshot(source)).toEqual({
      "store.settings.language": JSON.stringify("en_US"),
    });
    expect(sanitizeSettingsImportSnapshot(source)).toEqual({
      "store.settings.language": JSON.stringify("en_US"),
    });
    expect(Object.hasOwn(source, PERSONALIZATION_STORAGE_KEY)).toBe(true);
  });

  test.each([[[1, 2]], [null], [42], ["text"]])(
    "import rejects %p, which is not an object",
    (value) => {
      expect(() => sanitizeSettingsImportSnapshot(value)).toThrow(TypeError);
    },
  );
});

describe("PersonalizationWordsPanel", () => {
  test("shows an empty state when no learned words exist", async () => {
    const root = document.createElement("div");
    await renderPersonalizationWordsPanel(root, {
      sendMessage: async <T>() => ({ ok: true, words: [] }) as T,
    });

    expect(root.textContent).toContain("Learned words (0)");
    expect(root.textContent).toContain("No learned words yet.");
  });

  test("filters learned words by query and language and removes an individual word", async () => {
    let words: PersonalizationWordSummary[] = [
      {
        language: "en_US",
        normalizedWord: "kubernetes",
        display: "kubernetes",
        effectiveScore: 3,
        updatedAtMs: 2_000,
        promoted: true,
      },
      {
        language: "de_DE",
        normalizedWord: "beispiel",
        display: "beispiel",
        effectiveScore: 1,
        updatedAtMs: 1_000,
        promoted: false,
      },
    ];
    const onWordRemoved = jest.fn();
    const sendMessage = jest.fn(async (raw: unknown) => {
      const msg = raw as {
        command: string;
        context?: { language?: string; normalizedWord?: string };
      };
      if (msg.command === CMD_OPTIONS_GET_PERSONALIZATION_WORDS) {
        return { ok: true, words: words.slice() };
      }
      if (msg.command === CMD_OPTIONS_REMOVE_PERSONALIZATION_WORD) {
        words = words.filter(
          (item) =>
            !(
              item.language === msg.context?.language &&
              item.normalizedWord === msg.context?.normalizedWord
            ),
        );
        return { ok: true, removed: true };
      }
      return { ok: false };
    });

    const root = document.createElement("div");
    await renderPersonalizationWordsPanel(root, {
      sendMessage: sendMessage as <T>(message: unknown) => Promise<T>,
      onWordRemoved,
    });

    expect(root.textContent).toContain("Learned words (2)");
    expect(root.textContent).toContain("kubernetes");
    expect(root.textContent).toContain("Promoted");
    expect(root.textContent).toContain("beispiel");
    expect(root.textContent).toContain("Learning");

    const search = root.querySelector<HTMLInputElement>('input[type="search"]');
    expect(search).not.toBeNull();
    search!.value = "kube";
    search!.dispatchEvent(new Event("input"));
    expect(root.querySelectorAll(".domain-table-row")).toHaveLength(1);
    expect(root.textContent).toContain("kubernetes");

    const removeButton = root.querySelector<HTMLButtonElement>(".domain-table-row button");
    expect(removeButton).not.toBeNull();
    removeButton!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(sendMessage).toHaveBeenCalledWith({
      command: CMD_OPTIONS_REMOVE_PERSONALIZATION_WORD,
      context: { language: "en_US", normalizedWord: "kubernetes" },
    });
    expect(onWordRemoved).toHaveBeenCalledTimes(1);
    expect(words).toHaveLength(1);
    expect(root.textContent).toContain("Learned words (1)");
  });

  test("wraps long words and stacks status below the word on narrow viewports", () => {
    const cssPath = path.resolve(process.cwd(), "public/css/settings-engine.css");
    const css = fs.readFileSync(cssPath, "utf8");

    expect(css).toMatch(
      /\.domain-table-name\s*\{[^}]*min-width:\s*0;[^}]*overflow-wrap:\s*anywhere;/s,
    );
    expect(css).toMatch(
      /@media\s*\(max-width:\s*720px\)\s*\{[\s\S]*?\.domain-table-row\s*>\s*\.domain-table-hint\s*\{[^}]*grid-row:\s*2;/s,
    );
  });
});

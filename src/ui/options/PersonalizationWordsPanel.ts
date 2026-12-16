import {
  CMD_OPTIONS_GET_PERSONALIZATION_WORDS,
  CMD_OPTIONS_REMOVE_PERSONALIZATION_WORD,
} from "@core/domain/constants";
import { SUPPORTED_LANGUAGES } from "@core/domain/lang";
import type { PersonalizationWordSummary } from "@core/domain/personalization/types";
import { createElement } from "@ui/settings-engine/dom/createElement.js";
import { i18n } from "./fluenttyperI18n.js";
import { createButton, createSearchInput } from "./workspacePanelUtils.js";

type PersonalizationWordsListResponse = {
  ok?: boolean;
  words?: PersonalizationWordSummary[];
};

type PersonalizationWordRemoveResponse = {
  ok?: boolean;
  removed?: boolean;
};

type RuntimeMessageSender = <TResponse>(message: unknown) => Promise<TResponse | null | undefined>;

export interface PersonalizationWordsPanelOptions {
  sendMessage?: RuntimeMessageSender;
  onWordRemoved?: () => void;
}

const panelSeqs = new WeakMap<HTMLElement, number>();
const panelFilterState = new WeakMap<HTMLElement, { query: string; language: string }>();

function defaultSendMessage<TResponse>(message: unknown): Promise<TResponse> {
  return chrome.runtime.sendMessage<unknown, TResponse>(message);
}

function resolveLanguageName(language: string): string {
  return SUPPORTED_LANGUAGES[language] ?? language;
}

export async function renderPersonalizationWordsPanel(
  root: HTMLElement,
  options: PersonalizationWordsPanelOptions = {},
): Promise<void> {
  const sendMessage = options.sendMessage ?? defaultSendMessage;
  const seq = (panelSeqs.get(root) ?? 0) + 1;
  panelSeqs.set(root, seq);
  const state = panelFilterState.get(root) ?? { query: "", language: "all" };
  panelFilterState.set(root, state);

  const heading = createElement("h4", { textContent: i18n.get("personalization_words_title") });
  const status = createElement("p", {
    className: "settings-inline-help",
    attributes: { role: "status" },
  });

  let words: PersonalizationWordSummary[] = [];
  try {
    const response = await sendMessage<PersonalizationWordsListResponse>({
      command: CMD_OPTIONS_GET_PERSONALIZATION_WORDS,
      context: {},
    });
    if (panelSeqs.get(root) !== seq) {
      return;
    }
    if (!response?.ok || !Array.isArray(response.words)) {
      status.textContent = i18n.get("personalization_words_unavailable");
      root.replaceChildren(heading, status);
      return;
    }
    words = response.words;
  } catch {
    if (panelSeqs.get(root) !== seq) {
      return;
    }
    status.textContent = i18n.get("personalization_words_unavailable");
    root.replaceChildren(heading, status);
    return;
  }

  heading.textContent = `${i18n.get("personalization_words_title")} (${words.length})`;

  if (words.length === 0) {
    status.textContent = i18n.get("personalization_words_empty");
    root.replaceChildren(heading, status);
    return;
  }

  const languages = Array.from(new Set(words.map((item) => item.language))).sort();
  if (state.language !== "all" && !languages.includes(state.language)) {
    state.language = "all";
  }

  const list = createElement("div", { className: "domain-table" });
  list.style.maxHeight = "260px";
  list.style.overflowY = "auto";

  const fillList = () => {
    const filtered = words.filter((entry) => {
      if (state.language !== "all" && entry.language !== state.language) {
        return false;
      }
      if (!state.query) {
        return true;
      }
      return (
        entry.display.toLowerCase().includes(state.query) ||
        entry.normalizedWord.toLowerCase().includes(state.query) ||
        resolveLanguageName(entry.language).toLowerCase().includes(state.query)
      );
    });

    if (filtered.length === 0) {
      list.replaceChildren(
        createElement("p", {
          className: "settings-inline-help",
          textContent: i18n.get("personalization_words_no_matches"),
        }),
      );
      return;
    }

    const rows = filtered.map((entry) => {
      const row = createElement("div", { className: "domain-table-row" });
      row.appendChild(
        createElement("div", { className: "domain-table-name", textContent: entry.display }),
      );
      const statusLabel = entry.promoted
        ? i18n.get("personalization_words_status_active")
        : i18n.get("personalization_words_status_learning");
      row.appendChild(
        createElement("div", {
          className: "domain-table-hint",
          textContent: `${resolveLanguageName(entry.language)} · ${statusLabel}`,
        }),
      );
      row.appendChild(
        createButton(i18n.get("remove"), "button is-light", () => {
          void (async () => {
            try {
              const removeResponse = await sendMessage<PersonalizationWordRemoveResponse>({
                command: CMD_OPTIONS_REMOVE_PERSONALIZATION_WORD,
                context: {
                  language: entry.language,
                  normalizedWord: entry.normalizedWord,
                },
              });
              if (!removeResponse?.ok) {
                status.textContent = i18n.get("personalization_words_remove_failed");
                return;
              }
              options.onWordRemoved?.();
              await renderPersonalizationWordsPanel(root, options);
            } catch {
              status.textContent = i18n.get("personalization_words_remove_failed");
            }
          })();
        }),
      );
      return row;
    });
    list.replaceChildren(...rows);
  };

  const toolbar = createElement("div", { className: "text-assets-toolbar" });
  toolbar.appendChild(
    createSearchInput(i18n.get("personalization_words_search_placeholder"), state.query, (q) => {
      state.query = q;
      fillList();
    }),
  );

  if (languages.length > 1) {
    const selectWrap = createElement("div", { className: "select" });
    const select = document.createElement("select");
    select.setAttribute("aria-label", i18n.get("personalization_words_all_languages"));
    const allOpt = document.createElement("option");
    allOpt.value = "all";
    allOpt.textContent = i18n.get("personalization_words_all_languages");
    select.appendChild(allOpt);
    for (const lang of languages) {
      const opt = document.createElement("option");
      opt.value = lang;
      opt.textContent = resolveLanguageName(lang);
      select.appendChild(opt);
    }
    select.value = state.language;
    select.addEventListener("change", () => {
      state.language = select.value;
      fillList();
    });
    selectWrap.appendChild(select);
    toolbar.appendChild(selectWrap);
  }

  fillList();
  root.replaceChildren(heading, toolbar, list, status);
}

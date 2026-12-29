import { RTL_LETTER_REGEX, SUPPORTED_LANGUAGES } from "@core/domain/lang";
import {
  isSuggestionMenuHorizontal,
  isSuggestionMenuHostVisible,
  isSuggestionMenuReversed,
} from "../suggestions/SuggestionMenuHost";
import { SuggestionMenuView } from "../suggestions/SuggestionMenuView";
import { resolveSuggestionMenuHostId } from "../suggestions/SuggestionMenuHost";
import { SuggestionMenuPresenter } from "../suggestions/SuggestionMenuPresenter";
import { SuggestionPositioningService } from "../suggestions/SuggestionPositioningService";
import { InlineSuggestionView } from "../suggestions/InlineSuggestionView";
import {
  DOCS_SESSION_ID,
  snapshotContext,
  type DocsSnapshot,
  type DocsStatus,
} from "./GoogleDocsModel";
import { getDocsCaret } from "./GoogleDocsEnvironment";

// Content runtime has no dependency on the options page's i18n engine.
const LABELS: Record<string, readonly [string, string, string, string]> = {
  en: [
    "FluentTyper suggestions",
    "Suggestion",
    "Google Docs integration is unavailable.",
    "The edit could not be verified. Check the document before reloading. It will not be retried.",
  ],
  pl: [
    "Podpowiedzi FluentTyper",
    "Podpowiedź",
    "Integracja z Dokumentami Google jest niedostępna.",
    "Nie można potwierdzić zmiany. Sprawdź dokument przed odświeżeniem. Zmiana nie zostanie ponowiona.",
  ],
  de: [
    "FluentTyper-Vorschläge",
    "Vorschlag",
    "Die Google-Docs-Integration ist nicht verfügbar.",
    "Die Änderung konnte nicht bestätigt werden. Prüfen Sie das Dokument vor dem Neuladen. Sie wird nicht wiederholt.",
  ],
  fr: [
    "Suggestions FluentTyper",
    "Suggestion",
    "L’intégration Google Docs est indisponible.",
    "La modification n’a pas pu être vérifiée. Vérifiez le document avant de recharger. Elle ne sera pas répétée.",
  ],
  es: [
    "Sugerencias de FluentTyper",
    "Sugerencia",
    "La integración con Google Docs no está disponible.",
    "No se pudo verificar el cambio. Revise el documento antes de recargar. No se repetirá.",
  ],
  pt: [
    "Sugestões do FluentTyper",
    "Sugestão",
    "A integração com o Google Docs está indisponível.",
    "Não foi possível verificar a alteração. Confira o documento antes de recarregar. Ela não será repetida.",
  ],
  hr: [
    "Prijedlozi FluentTypera",
    "Prijedlog",
    "Integracija s Google dokumentima nije dostupna.",
    "Izmjena nije potvrđena. Provjerite dokument prije ponovnog učitavanja. Izmjena se neće ponoviti.",
  ],
  el: [
    "Προτάσεις FluentTyper",
    "Πρόταση",
    "Η ενσωμάτωση στα Έγγραφα Google δεν είναι διαθέσιμη.",
    "Η αλλαγή δεν επαληθεύτηκε. Ελέγξτε το έγγραφο πριν από την επαναφόρτωση. Δεν θα επαναληφθεί.",
  ],
  sv: [
    "FluentTyper-förslag",
    "Förslag",
    "Integrationen med Google Dokument är inte tillgänglig.",
    "Ändringen kunde inte verifieras. Kontrollera dokumentet innan du laddar om. Ändringen upprepas inte.",
  ],
};
const HIDDEN_LIVE_CSS =
  "position:fixed;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);pointer-events:none";
/** Where suggestions dock when the caret geometry is missing or ambiguous. */
const fallbackCaretRect = () => new DOMRect(16, Math.max(16, window.innerHeight - 80), 0, 20);
class DocsPositioning extends SuggestionPositioningService {
  override getCaretRect(): DOMRect | null {
    return getDocsCaret()?.rect ?? fallbackCaretRect();
  }
}
export class GoogleDocsView {
  private readonly elements = SuggestionMenuView.ensureMenu();
  private readonly presenter = new SuggestionMenuPresenter(new DocsPositioning());
  private readonly live = document.createElement("div");
  private readonly font = document.createElement("div");
  /** In the "Extension UI Language" (the browser's when not set), like the key hints. */
  private get labels(): (typeof LABELS)[string] {
    const language = this.options.uiLanguage || navigator.language || "en";
    return LABELS[language.split(/[-_]/)[0].toLowerCase()] ?? LABELS.en;
  }
  private target: HTMLElement | null = null;
  constructor(
    private readonly options: {
      inline: boolean;
      digits: boolean;
      horizontal: boolean;
      /** Key hints, undefined without a footer. */
      acceptKeys: string[] | undefined;
      /** The popup's bottom line: key hints and the prediction language. */
      showFooter: boolean;
      /** Locale for the key hints; the browser's when not given. */
      uiLanguage?: string;
      findToken: (text: string) => { token: string };
      accept: (index: number) => void;
    },
  ) {
    this.elements.menu.id = resolveSuggestionMenuHostId(DOCS_SESSION_ID);
    this.live.setAttribute("role", "status");
    this.live.setAttribute("aria-live", "polite");
    this.live.setAttribute("aria-atomic", "true");
    this.live.setAttribute("data-ft-suggestion-owned", "true");
    this.live.style.cssText = HIDDEN_LIVE_CSS;
    document.body.appendChild(this.live);
    this.font.setAttribute("data-ft-suggestion-owned", "true");
    this.font.setAttribute("aria-hidden", "true");
    this.font.style.cssText = "position:fixed;left:-9999px;top:0;visibility:hidden";
    document.body.appendChild(this.font);
    // Keep the focus in Docs.
    this.elements.list.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const item = (event.target as Element).closest<HTMLElement>("li[data-index]");
      if (!item) return;
      event.preventDefault();
      event.stopPropagation();
      options.accept(Number(item.dataset.index));
    });
    this.elements.list.addEventListener("mousedown", (event) => event.preventDefault());
  }
  render(
    suggestions: string[],
    index: number,
    snapshot: DocsSnapshot,
    language: string,
    snippetShortcuts?: Array<string | null>,
  ): boolean {
    this.clear(true);
    const measuredCaret = getDocsCaret();
    if (!suggestions.length) return false;
    // Ambiguous collaborator/bidi geometry uses a fixed palette instead of guessing a caret.
    const caret = measuredCaret ?? { element: document.body, rect: fallbackCaretRect() };
    this.target = caret.element;
    const context = snapshotContext(snapshot);
    const token = this.options.findToken(context.beforeCursor).token;
    const candidate = suggestions[index];
    // Canvas cannot be DOM-mirrored. Never cover existing text with a guessed replacement.
    // A text expansion keeps the typed shortcut visible (acceptance replaces the whole
    // token; the response was already matched to this snapshot). Other edits retain the
    // same menu/acceptance.
    const preview = InlineSuggestionView.previewText(candidate, token);
    const canGhost =
      measuredCaret !== null &&
      this.options.inline &&
      snapshot.anchor === snapshot.focus &&
      preview.text.length > 0 &&
      !/[^\n\r]/.test(context.afterCursor.split("\n")[0]) &&
      !candidate.includes("\n") &&
      // The caret element's direction follows the Docs UI language, not the
      // canvas paragraph, so also reject any RTL text in the completion.
      !RTL_LETTER_REGEX.test(candidate) &&
      getComputedStyle(caret.element).direction !== "rtl";
    let visible = false;
    if (canGhost) {
      this.syncFont(caret.rect);
      const ghost = InlineSuggestionView.render({
        target: this.font,
        text: preview.text,
        caretRect: caret.rect,
        entryId: DOCS_SESSION_ID,
      });
      if (ghost) {
        ghost.setAttribute("aria-hidden", "true");
        // The anchor is a thin caret, not the text area's right edge. The generic
        // presenter otherwise clamps this canvas ghost to the caret's 1px width.
        // Grows RIGHT of the caret: canGhost rejects RTL text and an RTL Docs UI.
        ghost.style.maxWidth = `${Math.max(0, window.innerWidth - caret.rect.left - 8)}px`;
        // Docs paints canvas glyphs ~1px lower per 17px line than a CSS line box does.
        ghost.style.top = `${caret.rect.top + caret.rect.height * 0.06}px`;
        ghost.style.whiteSpace = "pre";
        ghost.style.overflow = "hidden";
        ghost.style.textOverflow = "ellipsis";
        visible = true;
      }
    }
    if (!visible)
      visible = this.presenter.render({
        menuId: DOCS_SESSION_ID,
        ...this.elements,
        target: caret.element,
        suggestions,
        snippetShortcuts,
        selectedIndex: index,
        showShortcutDigits: this.options.digits,
        horizontal: this.options.horizontal,
        acceptKeys: this.options.acceptKeys,
        uiLanguage: this.options.uiLanguage,
        menuHeader: this.options.showFooter ? (SUPPORTED_LANGUAGES[language] ?? language) : null,
        mentionText: context.selectedText || token,
      });
    const panel = SuggestionMenuView.resolvePanel(this.elements.menu);
    panel.setAttribute("aria-label", this.labels[0]);
    panel.setAttribute("dir", "auto");
    this.announce(suggestions, index);
    return visible;
  }
  /** True while the open popup menu is rendered in a single horizontal row. */
  isHorizontal(): boolean {
    return (
      isSuggestionMenuHostVisible(this.elements.menu) &&
      isSuggestionMenuHorizontal(this.elements.menu)
    );
  }
  /** True when the open horizontal menu flows right-to-left. */
  isRtl(): boolean {
    return (
      this.elements.menu.ownerDocument?.defaultView?.getComputedStyle(this.elements.menu)
        .direction === "rtl"
    );
  }
  /**
   * The open menu lists suggestions bottom-up (opened above the caret). A hidden
   * menu keeps its last placement, which must not flip arrows for an inline ghost.
   */
  isReversed(): boolean {
    return (
      isSuggestionMenuHostVisible(this.elements.menu) &&
      isSuggestionMenuReversed(this.elements.menu)
    );
  }
  /**
   * Move the selection of a menu that is already showing. A full render hides it first,
   * and showing it again replays the panel's pop-in animation: the popup blinks on every
   * arrow press. False when there is no open menu to move within (the inline ghost).
   */
  highlight(suggestions: string[], index: number): boolean {
    if (!this.presenter.isVisible(this.elements.menu, suggestions.length)) return false;
    this.presenter.updateHighlight(this.elements.list, index);
    this.announce(suggestions, index);
    return true;
  }
  private announce(suggestions: string[], index: number): void {
    const announcement = `${this.labels[1]} ${index + 1}/${suggestions.length}: ${suggestions[index]}`;
    if (this.live.textContent !== announcement) this.live.textContent = announcement;
  }
  /** Canvas text has no DOM style; mirror the toolbar's font, size and zoom onto a style host. */
  private syncFont(caretRect: DOMRect): void {
    const family = document
      .querySelector("#docs-font-family .goog-toolbar-menu-button-caption")
      ?.textContent?.trim();
    const points = parseFloat(
      document.querySelector<HTMLInputElement>("#fontSizeSelect input")?.value ?? "",
    );
    const zoom = parseFloat(
      document.querySelector<HTMLInputElement>("#zoomSelect input")?.value ?? "",
    );
    const px =
      points > 0 ? (points * 96 * (zoom > 0 ? zoom / 100 : 1)) / 72 : caretRect.height / 1.15;
    this.font.style.fontFamily = family ? `${family}, Arial, sans-serif` : "Arial, sans-serif";
    this.font.style.fontSize = `${px}px`;
    this.font.style.lineHeight = caretRect.height > 0 ? `${caretRect.height}px` : "normal";
    const pressed = (id: string) =>
      document.getElementById(id)?.getAttribute("aria-pressed") === "true";
    this.font.style.fontWeight = pressed("boldButton") ? "bold" : "normal";
    this.font.style.fontStyle = pressed("italicButton") ? "italic" : "normal";
    this.font.style.textDecoration = pressed("underlineButton") ? "underline" : "none";
    // ponytail: strikethrough and super/subscript are only in the Format menu; not mirrored.
    const swatch = document.querySelector<HTMLElement>(
      "#textColorButton [style*='border-bottom-color']",
    );
    this.font.style.color = swatch?.style.borderBottomColor || "rgb(0, 0, 0)";
  }
  clear(keepAnnouncement = false): void {
    this.presenter.hide(this.elements.menu, this.elements.list, this.target ?? undefined);
    InlineSuggestionView.removeForEntry(DOCS_SESSION_ID);
    if (!keepAnnouncement) this.live.textContent = "";
    this.live.style.cssText = HIDDEN_LIVE_CSS;
  }
  status(status: DocsStatus): void {
    if (status !== "unverified" && status !== "unavailable") return;
    this.live.textContent = status === "unverified" ? this.labels[3] : this.labels[2];
    // Visible diagnostic without modifying Google's editable DOM or moving focus.
    this.live.style.cssText =
      "position:fixed;bottom:12px;right:12px;max-width:360px;padding:12px;z-index:2147483647;background:Canvas;color:CanvasText;border:1px solid GrayText;font:14px/1.4 system-ui;pointer-events:none";
  }
  dispose(): void {
    this.clear();
    this.elements.menu.remove();
    this.live.remove();
    this.font.remove();
  }
}

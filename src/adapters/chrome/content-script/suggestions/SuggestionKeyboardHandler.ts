import { isSearchField } from "./NativeAutocompleteConflictDetector";
import { isNativeUndoChord, isQuickFixChord } from "./keyboardShortcuts";
import { isSuggestionMenuHorizontal, isSuggestionMenuReversed } from "./SuggestionMenuHost";
import type { SuggestionEntry } from "./types";

interface SuggestionKeyboardHandlerOptions {
  canAccept?: (entry: SuggestionEntry) => boolean;
  autocompleteOnSpace: boolean;
  autocompleteOnEnter: boolean;
  autocompleteOnTab: boolean;
  selectByDigit: boolean;
  inlineSuggestionEnabled: boolean;
  handleMissingSpaceAfterAccept: (entry: SuggestionEntry, event: KeyboardEvent) => void;
  tryUndoLastExtensionEdit: (entry: SuggestionEntry, event: KeyboardEvent) => boolean;
  consumeKeyboardEvent: (event: KeyboardEvent) => void;
  /** Hides the suggestions and drops the prediction requests that have no answer yet. */
  clearSuggestions: (entry: SuggestionEntry) => void;
  isMenuVisible: (entry: SuggestionEntry) => boolean;
  /** An inline ghost for this entry is in the page (an armed suggestion can show none). */
  isInlineVisible: (entry: SuggestionEntry) => boolean;
  updateSelectionHighlight: (entry: SuggestionEntry) => void;
  acceptSuggestion: (entry: SuggestionEntry, suggestion: string) => boolean;
  acceptSuggestionAtIndex: (entry: SuggestionEntry, index: number) => boolean;
  acceptGrammarProposal: (entry: SuggestionEntry) => boolean;
  requestInlineSuggestion: (entry: SuggestionEntry) => void;
}

/** Suggestion rows in the menu: none when suggestions show inline instead. */
export function menuSuggestionRows(entry: SuggestionEntry, inline: boolean): number {
  return inline ? 0 : entry.suggestions.length;
}

/**
 * The highlighted menu row: suggestions come first, the grammar proposal is the
 * row after them, and -1 means none (a proposal alone is never preselected).
 */
export function highlightedMenuRow(entry: SuggestionEntry, rows: number): number {
  if (entry.grammarProposal && entry.grammarProposalSelected) {
    return rows;
  }
  return rows > 0 ? entry.selectedIndex : -1;
}

export class SuggestionKeyboardHandler {
  constructor(private readonly options: SuggestionKeyboardHandlerOptions) {}

  public handle(entry: SuggestionEntry, keyboardEvent: KeyboardEvent): void {
    if (!isSearchField(entry.elem))
      this.options.handleMissingSpaceAfterAccept(entry, keyboardEvent);

    if (keyboardEvent.defaultPrevented) {
      return;
    }

    const key = keyboardEvent.key;
    if (
      isNativeUndoChord(keyboardEvent) &&
      this.options.tryUndoLastExtensionEdit(entry, keyboardEvent)
    ) {
      return;
    }

    // Alt+Enter applies a shown proposal without moving onto it; else the key is the page's.
    if (isQuickFixChord(keyboardEvent)) {
      if (
        entry.grammarProposal &&
        this.options.isMenuVisible(entry) &&
        this.options.canAccept?.(entry) !== false &&
        this.options.acceptGrammarProposal(entry)
      )
        this.options.consumeKeyboardEvent(keyboardEvent);
      return;
    }

    if (
      keyboardEvent.shiftKey ||
      keyboardEvent.altKey ||
      keyboardEvent.ctrlKey ||
      keyboardEvent.metaKey
    )
      return;

    const digitIndex = this.options.selectByDigit ? this.mapDigitToIndex(key) : null;
    const isInlineTab = this.options.inlineSuggestionEnabled && key === "Tab";
    const isAcceptKey =
      (key === "Tab" && this.options.autocompleteOnTab) ||
      (key === "Enter" && this.options.autocompleteOnEnter) ||
      (key === " " && this.options.autocompleteOnSpace && !isSearchField(entry.elem));
    const horizontal = isSuggestionMenuHorizontal(entry.menu);
    const isNavKey = horizontal
      ? key === "ArrowLeft" || key === "ArrowRight"
      : key === "ArrowUp" || key === "ArrowDown";
    const isActiveKey = key === "Escape" || isNavKey || key === " " || isAcceptKey;

    if (!isActiveKey && !isInlineTab && digitIndex === null) {
      return;
    }

    if (
      (isAcceptKey || isInlineTab || digitIndex !== null) &&
      this.options.canAccept?.(entry) === false
    )
      return;

    // A grammar proposal is applied only once the user has moved onto it.
    if (
      entry.grammarProposal &&
      entry.grammarProposalSelected &&
      (isAcceptKey || isInlineTab) &&
      this.options.isMenuVisible(entry)
    ) {
      if (this.options.acceptGrammarProposal(entry))
        this.options.consumeKeyboardEvent(keyboardEvent);
      return;
    }

    if (isInlineTab) {
      if (entry.inlineSuggestion) {
        if (this.options.acceptSuggestion(entry, entry.inlineSuggestion))
          this.options.consumeKeyboardEvent(keyboardEvent);
        return;
      }
    }

    if (key === "Escape") {
      // Escape that closes our popup is ours: the page must not also act on it
      // (Notion would select the block, and the next keys would type nothing).
      const showing = this.options.isMenuVisible(entry) || this.options.isInlineVisible(entry);
      this.options.clearSuggestions(entry);
      if (showing && this.options.canAccept?.(entry) !== false)
        this.options.consumeKeyboardEvent(keyboardEvent);
      return;
    }

    if (!this.options.isMenuVisible(entry)) {
      return;
    }

    const rows = menuSuggestionRows(entry, this.options.inlineSuggestionEnabled);
    if (isNavKey) {
      this.options.consumeKeyboardEvent(keyboardEvent);
      if (horizontal) {
        const rtl =
          entry.menu.ownerDocument?.defaultView?.getComputedStyle(entry.menu).direction === "rtl";
        this.moveSelection(entry, rows, (key === "ArrowRight") !== rtl ? 1 : -1);
      } else {
        // Arrows follow the screen: a reversed menu lists the next item above.
        const reversed = isSuggestionMenuReversed(entry.menu);
        this.moveSelection(entry, rows, (key === "ArrowDown") !== reversed ? 1 : -1);
      }
      return;
    }

    if (digitIndex !== null && digitIndex < rows) {
      if (this.options.acceptSuggestionAtIndex(entry, digitIndex))
        this.options.consumeKeyboardEvent(keyboardEvent);
      return;
    }

    // With only an unselected proposal showing, the key stays the host's.
    if (isAcceptKey && rows > 0) {
      if (this.options.acceptSuggestionAtIndex(entry, entry.selectedIndex))
        this.options.consumeKeyboardEvent(keyboardEvent);
    }
  }

  private moveSelection(entry: SuggestionEntry, rows: number, direction: number): void {
    const count = rows + (entry.grammarProposal ? 1 : 0);
    if (count === 0) {
      return;
    }

    const next = (highlightedMenuRow(entry, rows) + direction + count) % count;
    entry.grammarProposalSelected = next === rows;
    if (next < rows) {
      entry.selectedIndex = next;
    }
    entry.chosenSuggestion = next < rows ? entry.suggestions[next] : null;
    this.options.updateSelectionHighlight(entry);
  }

  private mapDigitToIndex(key: string): number | null {
    if (!/^\d$/.test(key)) {
      return null;
    }
    return key === "0" ? 9 : Number(key) - 1;
  }
}

import { stripIgnoredWordChars } from "@core/domain/lang";
import { ContentEditableAdapter } from "./ContentEditableAdapter";
import { InlineSuggestionView } from "./InlineSuggestionView";
import { SuggestionPositioningService } from "./SuggestionPositioningService";
import { TextTargetAdapter } from "./TextTargetAdapter";
import type { SuggestionEntry } from "./types";

interface InlineSuggestionPresenterOptions {
  positioningService?: SuggestionPositioningService;
}

export class InlineSuggestionPresenter {
  private readonly positioningService: SuggestionPositioningService;
  private readonly contentEditableAdapter = new ContentEditableAdapter();
  private activeEntryId: number | null = null;
  private removalObserver: MutationObserver | null = null;
  private pendingRerender: (() => void) | null = null;

  constructor(options: InlineSuggestionPresenterOptions = {}) {
    this.positioningService = options.positioningService ?? new SuggestionPositioningService();
  }

  public clearForEntry(entryId: number): void {
    if (this.activeEntryId === entryId) {
      this.stopObservingRemoval();
      this.activeEntryId = null;
      this.pendingRerender = null;
    }
    InlineSuggestionView.removeForEntry(entryId, document);
  }

  // An unrendered suggestion must not stay armed for Tab acceptance.
  private dropForEntry(entry: SuggestionEntry): void {
    entry.inlineSuggestion = null;
    entry.inlineRenderRejected = true;
    this.clearForEntry(entry.id);
  }

  public renderForEntry({
    enabled,
    entry,
    resolveMentionToken,
    resolveTrailingToken,
  }: {
    enabled: boolean;
    entry: SuggestionEntry;
    resolveMentionToken: (beforeCursor: string) => { token: string; start: number };
    resolveTrailingToken?: (afterCursor: string, mentionText?: string) => string;
  }): void {
    const suggestion = enabled ? entry.inlineSuggestion : null;
    if (!suggestion) {
      this.clearForEntry(entry.id);
      return;
    }

    // Judge the caret's block like acceptance does: the whole-editor text joins
    // blocks without separators and counts later blocks (e.g. a signature).
    const snapshot =
      (!TextTargetAdapter.isTextValue(entry.elem) &&
        this.contentEditableAdapter.getBlockContext(entry.elem)) ||
      TextTargetAdapter.snapshot(entry.elem);
    const mentionText = resolveMentionToken(snapshot.beforeCursor).token || entry.latestMentionText;
    if (!mentionText) {
      this.dropForEntry(entry);
      return;
    }

    const { isReplacement, text: suffix } = InlineSuggestionView.previewText(
      suggestion,
      mentionText,
    );
    // A text expansion is only valid for the token it was predicted for: after
    // further typing the suggestion is stale and must not stay armed.
    if (
      isReplacement &&
      (entry.inlineSuggestionToken === null ||
        stripIgnoredWordChars(entry.inlineSuggestionToken) !== stripIgnoredWordChars(mentionText) ||
        !snapshot.beforeCursor.endsWith(mentionText))
    ) {
      this.dropForEntry(entry);
      return;
    }

    if (!suffix.trim()) {
      // Nothing visible to preview, but Tab may still accept (a no-op completion).
      this.clearForEntry(entry.id);
      return;
    }

    const caretRect = this.positioningService.getCaretRect(entry.elem);
    if (!caretRect) {
      this.dropForEntry(entry);
      return;
    }

    const isMidText = snapshot.afterCursor.length > 0;
    // A floating ghost can't be placed when the run opposes the paragraph
    // direction (e.g. Arabic in an LTR input): let the mirror lay out bidi.
    const useMirror =
      isReplacement ||
      isMidText ||
      InlineSuggestionView.runOpposesParagraph({
        target: entry.elem,
        token: mentionText,
        suffix,
      });
    // Acceptance consumes the trailing word chars under the caret, so hide
    // them in the preview to match the post-acceptance rendering.
    const trailingTokenText = isMidText
      ? (resolveTrailingToken?.(snapshot.afterCursor, mentionText) ?? "")
      : "";

    let ghost: HTMLDivElement | null;
    if (useMirror && TextTargetAdapter.isCodeMirrorInput(entry.elem)) {
      // A mirror of CodeMirror's hidden input can't show the editor line.
      ghost = null;
    } else if (useMirror && TextTargetAdapter.isTextValue(entry.elem)) {
      ghost = InlineSuggestionView.renderMirrorPreview({
        target: entry.elem,
        suffix,
        cursorOffset: snapshot.beforeCursor.length,
        trailingTokenText,
        entryId: entry.id,
      });
    } else if (useMirror && !isReplacement) {
      ghost = InlineSuggestionView.renderContentEditableMirrorPreview({
        target: entry.elem,
        suffix,
        trailingTokenText,
        entryId: entry.id,
      });
    } else if (isReplacement && isMidText) {
      // ponytail: no mid-text contenteditable replacement preview (the clone
      // can't show that acceptance also consumes the trailing token), so Tab
      // isn't armed there.
      ghost = null;
    } else {
      ghost = InlineSuggestionView.render({
        target: entry.elem,
        text: suffix,
        caretRect,
        entryId: entry.id,
      });
    }
    if (ghost === null) {
      this.dropForEntry(entry);
      return;
    }

    this.activeEntryId = entry.id;
    this.pendingRerender = () =>
      this.renderForEntry({ enabled, entry, resolveMentionToken, resolveTrailingToken });
    this.observeGhostRemoval(ghost);
  }

  private observeGhostRemoval(ghost: HTMLDivElement | null): void {
    this.stopObservingRemoval();
    const root = ghost?.parentNode;
    if (!ghost || !root) {
      return;
    }
    this.removalObserver = new MutationObserver(() => {
      if (ghost.isConnected) {
        return;
      }
      this.stopObservingRemoval();
      // Ghost was removed externally (e.g. by Google Translate DOM rebuild).
      // Re-render on next microtask so the DOM has settled.
      const rerender = this.pendingRerender;
      if (rerender) {
        void Promise.resolve().then(() => rerender());
      }
    });
    this.removalObserver.observe(root, { childList: true });
  }

  private stopObservingRemoval(): void {
    this.removalObserver?.disconnect();
    this.removalObserver = null;
  }
}

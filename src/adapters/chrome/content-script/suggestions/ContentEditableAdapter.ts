import { InjectedHostEditorPageBridge } from "./HostEditorPageBridge";
import { rangeInsideTarget } from "./TextTargetAdapter";
import { NON_PROSEMIRROR_MODEL_EDITOR_SELECTOR } from "./EditorCapabilities";
import { DOM_EDITOR_SELECTOR } from "./ReviewDomEditors";
import { isGutenbergField, isGutenbergContainer } from "./GutenbergEnvironment";
import { notionRootOf, notionSelectionSettledIn, notionWriteKept } from "./NotionEnvironment";
import { isComposingIn } from "./HostEditorControllerUtils";
import { isGraphemeBoundary } from "@core/domain/grammar/review/textRanges";
import { getDeepActiveElement } from "@core/application/dom-utils";
import { createLogger } from "@core/application/logging/Logger";

export const BLOCK_TAGS = new Set([
  "P",
  "DIV",
  "LI",
  "BLOCKQUOTE",
  "PRE",
  "TD",
  "TH",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
]);

const BLOCK_SELECTOR = [...BLOCK_TAGS].join();

export function isBlockNode(node: Node | null | undefined): node is HTMLElement {
  return node?.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((node as Element).tagName);
}

/** The nearest BLOCK_TAGS element that holds `node` inside `root`, else `root`. */
export function closestBlock(node: Node, root: HTMLElement): HTMLElement {
  let current: HTMLElement | null =
    node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as HTMLElement | null);

  while (current && current !== root) {
    if (BLOCK_TAGS.has(current.tagName)) {
      return current;
    }
    current = current.parentElement;
  }

  return root;
}

const logger = createLogger("ContentEditableAdapter");

interface ContentEditableDomPosition {
  container: Node;
  offset: number;
}

interface SelectionOffsetAnchors {
  startOffset: number;
  endOffset: number;
  startPosition: ContentEditableDomPosition;
  endPosition: ContentEditableDomPosition;
}

interface BoundaryCandidate {
  container: Node;
  offset: number;
  textOffset: number;
}

export interface ContentEditableEditResult {
  nativeUndo?: boolean;
  unverified?: boolean;
  appliedBy: "host-beforeinput" | "fallback-dom" | "refused";
  didMutateDom: boolean;
  didDispatchInput: boolean;
}

export class ContentEditableAdapter {
  public replaceTextByOffsets(
    elem: HTMLElement,
    replaceStart: number,
    replaceEnd: number,
    replacementText: string,
    cursorAfter: number,
    { scopeRoot = null }: { scopeRoot?: HTMLElement | null } = {},
  ): ContentEditableEditResult {
    const bridge = new InjectedHostEditorPageBridge(elem.ownerDocument);
    // ProseMirror, Slate and Gutenberg own their model and history. The host bridge is their
    // only writer; a refused or unavailable host transaction must never fall through to DOM edits.
    if (
      elem.matches("[data-slate-editor]") ||
      (elem.matches(".ProseMirror") && bridge.isProseMirror(elem)) ||
      isGutenbergField(elem) ||
      isGutenbergContainer(elem)
    ) {
      return { appliedBy: "refused", didMutateDom: false, didDispatchInput: false };
    }
    const editScope = scopeRoot ?? elem;
    const beforeScopeText = editScope.textContent ?? "";
    const beforeEditorText = elem.textContent ?? "";
    const refused: ContentEditableEditResult = {
      appliedBy: "refused",
      didMutateDom: false,
      didDispatchInput: false,
    };
    if (
      !editScope.isConnected ||
      (editScope !== elem && !elem.contains(editScope)) ||
      !Number.isSafeInteger(replaceStart) ||
      !Number.isSafeInteger(replaceEnd) ||
      replaceStart < 0 ||
      replaceEnd < replaceStart ||
      replaceEnd > beforeScopeText.length
    )
      return refused;
    // Scoped offsets count from the start of the caret line, as getBlockContext
    // gives it. Its text offset is also the end of the line above, so the line
    // start is the DOM point after the <br> of the caret line.
    const lineBreak = scopeRoot ? this.caretLineBreak(elem, editScope) : null;
    const lineStartPosition = (): ContentEditableDomPosition | null =>
      lineBreak?.parentNode
        ? {
            container: lineBreak.parentNode,
            offset: Array.prototype.indexOf.call(lineBreak.parentNode.childNodes, lineBreak) + 1,
          }
        : null;
    const startOfLine = lineStartPosition();
    const lineStart = startOfLine
      ? (this.measureBoundaryTextOffset(
          editScope,
          startOfLine.container,
          startOfLine.offset,
          document.createRange(),
        ) ?? -1)
      : 0;
    if (lineStart < 0) return refused;
    replaceStart += lineStart;
    replaceEnd += lineStart;
    cursorAfter += lineStart;
    if (replaceEnd > beforeScopeText.length) return refused;
    // A Notion block leaf: the root keeps focus, and Notion reverts a write that
    // comes before its selection is in the leaf. Thus never focus or move there.
    const notion = !!notionRootOf(elem);
    if (notion && (!notionSelectionSettledIn(elem) || isComposingIn(elem))) return refused;
    const focused = () =>
      notion ? notionSelectionSettledIn(elem) : getDeepActiveElement(elem.ownerDocument) === elem;
    const expectedScopeText =
      beforeScopeText.slice(0, replaceStart) + replacementText + beforeScopeText.slice(replaceEnd);
    const verified = () =>
      (editScope.textContent ?? "").replace(/\u00a0/g, " ") ===
      expectedScopeText.replace(/\u00a0/g, " ");
    const selectionAnchors = this.captureSelectionOffsetAnchors(editScope);
    const resolvePosition = (offset: number, endpoint: "start" | "end") =>
      startOfLine && offset === lineStart
        ? startOfLine
        : this.resolveContentEditablePosition(editScope, offset, selectionAnchors, endpoint);
    const startPosition = resolvePosition(
      replaceStart,
      replaceStart === replaceEnd ? "end" : "start",
    );
    const endPosition = resolvePosition(replaceEnd, "end");

    if (
      [startPosition, endPosition].some(
        (point) =>
          point.container.nodeType === 3 &&
          !isGraphemeBoundary(point.container.textContent ?? "", point.offset),
      )
    )
      return refused;

    // Node identity and full text can survive redistribution between text nodes.
    // FT-INV-1: validate each immutable endpoint's absolute prefix after page code.
    const endpointsMatch = () => {
      try {
        return [
          [startPosition, replaceStart],
          [endPosition, replaceEnd],
        ].every(([point, offset]) => {
          const endpoint = point as ContentEditableDomPosition;
          if (!editScope.contains(endpoint.container)) return false;
          const prefix = elem.ownerDocument.createRange();
          prefix.selectNodeContents(editScope);
          prefix.setEnd(endpoint.container, endpoint.offset);
          return prefix.toString() === beforeScopeText.slice(0, offset as number);
        });
      } catch {
        return false;
      }
    };

    // Quill merges the changes of the last second into one undo step. A boundary
    // before and after the write keeps the write apart from typed text.
    // It runs page code, so it comes before focus and the checks after focus.
    const quillHistoryBoundary = () => {
      if (elem.matches(".ql-editor")) bridge.quillHistoryBoundary(elem);
    };
    quillHistoryBoundary();
    if (!notion) elem.focus({ preventScroll: true });
    // Focus runs arbitrary page code. Never use nodes/offsets captured before it.
    if (
      !focused() ||
      !editScope.isConnected ||
      !editScope.contains(startPosition.container) ||
      !editScope.contains(endPosition.container) ||
      editScope.textContent !== beforeScopeText ||
      elem.textContent !== beforeEditorText ||
      !endpointsMatch()
    )
      return refused;

    const range = document.createRange();
    range.setStart(startPosition.container, startPosition.offset);
    range.setEnd(endPosition.container, endPosition.offset);

    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(range);
    }

    const selectsReplacementRange = () => {
      const selected = selection?.rangeCount ? selection.getRangeAt(0) : null;
      return (
        !!selected &&
        selected.startContainer === startPosition.container &&
        selected.startOffset === startPosition.offset &&
        selected.endContainer === endPosition.container &&
        selected.endOffset === endPosition.offset
      );
    };

    const restoreSelection = () => {
      if (
        !selection ||
        !selectionAnchors ||
        elem.textContent !== beforeEditorText ||
        !selectsReplacementRange()
      )
        return;
      try {
        const restored = document.createRange();
        restored.setStart(
          selectionAnchors.startPosition.container,
          selectionAnchors.startPosition.offset,
        );
        restored.setEnd(
          selectionAnchors.endPosition.container,
          selectionAnchors.endPosition.offset,
        );
        selection.removeAllRanges();
        selection.addRange(restored);
      } catch {
        /* A host rerender owns the new selection. */
      }
    };

    // The live selection is validated inside this scope; native editing keeps
    // the host/browser history even for a single paragraph in a large editor.
    const beforeText = elem.textContent ?? "";
    logger.debug("Dispatching contenteditable replacement beforeinput", {
      replaceStart,
      replaceEnd,
      cursorAfter,
      replacementLength: replacementText.length,
      editScopeTextLength: (editScope.textContent ?? "").length,
      editorTextLength: beforeText.length,
    });
    const beforeInputEvent = this.dispatchReplacementEvent(elem, range, replacementText);
    const textAfterBeforeInput = elem.textContent ?? "";
    const didMutateDom = textAfterBeforeInput !== beforeText;

    if (beforeInputEvent.defaultPrevented || didMutateDom) {
      quillHistoryBoundary();
      logger.debug("Contenteditable replacement handled by host", {
        defaultPrevented: beforeInputEvent.defaultPrevented,
        didMutateDom,
        textLengthDelta: textAfterBeforeInput.length - beforeText.length,
      });
      if (!didMutateDom) restoreSelection();
      return {
        appliedBy: "host-beforeinput",
        didMutateDom,
        didDispatchInput: false,
        nativeUndo: true,
        ...(didMutateDom && !verified() ? { unverified: true } : {}),
      };
    }

    if (
      !focused() ||
      !editScope.contains(startPosition.container) ||
      !editScope.contains(endPosition.container) ||
      editScope.textContent !== beforeScopeText ||
      !endpointsMatch() ||
      !selectsReplacementRange()
    )
      return refused;
    // Unknown model-backed editors may handle beforeinput; never fall through
    // to a foreign DOM edit when they decline it (FT-INV-5).
    if (
      elem.closest(
        "[data-lexical-editor], [data-slate-editor], .DraftEditor-root, [data-contents], .ck-editor__editable, trix-editor",
      ) ||
      bridge.isProseMirror(elem)
    ) {
      restoreSelection();
      return refused;
    }
    if (elem.matches(DOM_EDITOR_SELECTOR)) {
      const prefix = range.cloneRange();
      prefix.selectNodeContents(elem);
      prefix.setEnd(startPosition.container, startPosition.offset);
      // The user's caret before this write; without it, the end of the replaced range.
      const userCaret = selectionAnchors?.endPosition;
      const caretPoint = userCaret && elem.contains(userCaret.container) ? userCaret : endPosition;
      const caret = prefix.cloneRange();
      caret.setEnd(caretPoint.container, caretPoint.offset);
      const caretPath = [caretPoint.offset];
      for (let node = caretPoint.container; node !== elem; node = node.parentNode!)
        caretPath.unshift(Array.prototype.indexOf.call(node.parentNode!.childNodes, node));
      const result = bridge.applyDomEditor(elem, {
        before: beforeEditorText,
        prefix: prefix.toString(),
        selected: range.toString(),
        replacement: replacementText,
        caret: caret.toString().length,
        caretPath,
      });
      if (result.applied)
        return {
          appliedBy: "host-beforeinput",
          didMutateDom: true,
          didDispatchInput: result.didDispatchInput,
          nativeUndo: true,
          ...(result.unverified || !verified() ? { unverified: true } : {}),
        };
      // A field that only shares the RoosterJS markup keeps the generic path.
      if (
        elem.closest(NON_PROSEMIRROR_MODEL_EDITOR_SELECTOR) ||
        bridge.isProseMirror(elem) ||
        bridge.reviewTransaction(elem, "identify")
      ) {
        restoreSelection();
        return refused;
      }
    }
    if (this.tryNativeReplacement(elem, replacementText)) {
      // Quill 1 reads this DOM change later; the boundary records it now.
      quillHistoryBoundary();
      // execCommand leaves the caret at the end of the inserted text. Plain
      // contenteditable has no async host reconciliation to override us, so
      // place the caret at the final offset synchronously. This prevents a
      // race where a fast follow-up keystroke (e.g. auto-close "()" then an
      // immediate "x") lands before a deferred caret correction runs.
      if (verified()) {
        const caretAtLineStart = cursorAfter === lineStart ? lineStartPosition() : null;
        if (caretAtLineStart)
          window.getSelection()?.collapse(caretAtLineStart.container, caretAtLineStart.offset);
        else this.setCaret(editScope, cursorAfter);
      }
      // Notion reads the DOM into its model on input, but can revert it later.
      // A revert is reported, never repaired: the user saw and chose the word.
      if (notion && verified())
        void notionWriteKept(elem, beforeEditorText).then(
          (kept) => kept || logger.warn("Notion reverted a typing write"),
        );
      logger.debug("Contenteditable replacement handled by execCommand fallback", {
        didDispatchInput: false,
        editorTextLength: (elem.textContent ?? "").length,
      });
      return {
        appliedBy: "fallback-dom",
        didMutateDom: true,
        didDispatchInput: false,
        nativeUndo: true,
        ...(verified() ? {} : { unverified: true }),
      };
    }

    // A missing native writer is unsupported. Direct DOM edits lose host history.
    restoreSelection();
    return refused;
  }

  public getBlockContext(elem: HTMLElement): { beforeCursor: string; afterCursor: string } | null {
    if (isGutenbergField(elem)) {
      return new InjectedHostEditorPageBridge(elem.ownerDocument).getBlockContextAtSelection(elem);
    }
    const range = this.resolveSelectionRangeWithinElement(elem);
    if (!range) {
      return null;
    }

    // Always use innermost block so we never use a wrapper's full content (e.g. Lexical root -> div -> p, p).
    const block = this.resolveActiveBlockForRange(elem, range);
    const startPoint = this.resolvePointWithinBlock(range.startContainer, range.startOffset, block);
    const endPoint = this.resolvePointWithinBlock(range.endContainer, range.endOffset, block);
    if (startPoint && endPoint) {
      const lineContext = this.getBrSeparatedLineContext(block, startPoint, endPoint);
      if (lineContext) {
        return lineContext;
      }

      const context = this.textAroundPositions(block, startPoint, endPoint);
      let afterCursor = context.afterCursor;
      // When block is root and cursor is at end of a direct text child whose next sibling is a block
      // (e.g. "asap" then signature div), treat as end-of-block so nextChar is "".
      if (
        block === elem &&
        afterCursor.length > 0 &&
        range.startContainer.nodeType === Node.TEXT_NODE
      ) {
        const textNode = range.startContainer as Text;
        if (
          range.startOffset === (textNode.textContent?.length ?? 0) &&
          elem === textNode.parentNode
        ) {
          if (isBlockNode(textNode.nextSibling)) {
            afterCursor = "";
          }
        }
      }

      return { beforeCursor: context.beforeCursor, afterCursor };
    }

    // Fallback when resolvePointWithinBlock fails (e.g. some Lexical/Reddit DOM): find block
    // by walking up from selection and compute text within that block only.
    return this.getBlockContextByWalking(elem, range);
  }

  public getActiveBlockElement(elem: HTMLElement): HTMLElement | null {
    const range = this.resolveSelectionRangeWithinElement(elem);
    return range ? this.resolveActiveBlockForRange(elem, range) : null;
  }

  public hasUnstableSelection(elem: HTMLElement): boolean {
    const range = this.resolveSelectionRangeWithinElement(elem);
    if (!range) {
      return true;
    }

    if (range.collapsed) {
      return false;
    }

    const startBlock = this.resolveBlockFromPoint(
      range.startContainer,
      range.startOffset,
      elem,
      true,
    );
    const endBlock = this.resolveBlockFromPoint(range.endContainer, range.endOffset, elem, false);

    return startBlock !== endBlock;
  }

  /**
   * Get block-local context using only selection + DOM walk (no resolvePointWithinBlock).
   * Use when getBlockContext returns null so we never fall back to full-root snapshot for prediction.
   */
  public getBlockContextBySelection(
    elem: HTMLElement,
  ): { beforeCursor: string; afterCursor: string } | null {
    const range = this.resolveSelectionRangeWithinElement(elem);
    return range ? this.getBlockContextByWalking(elem, range) : null;
  }

  public getPreviousBlockTextBySelection(elem: HTMLElement): string | null {
    const range = this.resolveSelectionRangeWithinElement(elem);
    if (!range) {
      return null;
    }

    const currentBlock = this.resolveActiveBlockForRange(elem, range);
    if (currentBlock === elem) {
      return null;
    }

    const blockElements = this.collectLeafBlockElements(elem);
    const currentBlockIndex = blockElements.indexOf(currentBlock);
    if (currentBlockIndex <= 0) {
      return null;
    }

    for (let index = currentBlockIndex - 1; index >= 0; index -= 1) {
      const previousBlockText = this.extractTrailingLineText(blockElements[index]);
      if (previousBlockText.length > 0) {
        return previousBlockText;
      }
    }

    return null;
  }

  public hasMultipleBlockDescendants(elem: HTMLElement): boolean {
    return elem.querySelectorAll(BLOCK_SELECTOR).length > 1;
  }

  /**
   * Fallback: find the innermost block element containing the selection by walking up from
   * startContainer, then return before/after cursor text within that block only.
   * Used when the normal path returns null (e.g. Reddit/Lexical DOM).
   * Must use innermost block: when selection is at (wrapperDiv, 1) we use the child <p>, not the wrapper.
   */
  private getBlockContextByWalking(
    root: HTMLElement,
    range: Range,
  ): { beforeCursor: string; afterCursor: string } | null {
    const block = this.resolveActiveBlockForRange(root, range);
    try {
      const startPosition = this.mapRangeEndpointIntoBlock(
        range.startContainer,
        range.startOffset,
        block,
      );
      const endPosition = this.mapRangeEndpointIntoBlock(
        range.endContainer,
        range.endOffset,
        block,
      );
      return (
        this.getBrSeparatedLineContext(block, startPosition, endPosition) ??
        this.textAroundPositions(block, startPosition, endPosition)
      );
    } catch {
      return null;
    }
  }

  /** The text of `block` before `startPosition` and after `endPosition`. */
  private textAroundPositions(
    block: HTMLElement,
    startPosition: ContentEditableDomPosition,
    endPosition: ContentEditableDomPosition,
  ): { beforeCursor: string; afterCursor: string } {
    const beforeRange = document.createRange();
    beforeRange.selectNodeContents(block);
    beforeRange.setEnd(startPosition.container, startPosition.offset);
    const afterRange = document.createRange();
    afterRange.selectNodeContents(block);
    afterRange.setStart(endPosition.container, endPosition.offset);
    return { beforeCursor: beforeRange.toString(), afterCursor: afterRange.toString() };
  }

  private resolveActiveBlockForRange(root: HTMLElement, range: Range): HTMLElement {
    const resolvedBlock = this.resolveBlockFromPoint(
      range.startContainer,
      range.startOffset,
      root,
      true,
    );
    const innermost = this.findInnermostBlockContainingRange(root, range);
    if (innermost && (root === resolvedBlock || resolvedBlock.contains(innermost))) {
      return innermost;
    }
    return resolvedBlock;
  }

  private collectLeafBlockElements(root: HTMLElement): HTMLElement[] {
    const blocks: HTMLElement[] = [];
    let lastBlock: HTMLElement | null = null;
    for (const current of root.querySelectorAll<HTMLElement>(BLOCK_SELECTOR)) {
      if (lastBlock && !lastBlock.contains(current)) {
        blocks.push(lastBlock);
      }
      lastBlock = current;
    }
    if (lastBlock) {
      blocks.push(lastBlock);
    }
    return blocks;
  }

  private extractTrailingLineText(block: HTMLElement): string {
    const blockRange = document.createRange();
    blockRange.selectNodeContents(block);
    const blockText = blockRange.toString();
    const trailingLine = blockText.split(/\r?\n/).at(-1) ?? "";
    return trailingLine.trim();
  }

  private mapRangeEndpointIntoBlock(
    container: Node,
    offset: number,
    block: HTMLElement,
  ): ContentEditableDomPosition {
    if (container === block || block.contains(container)) {
      return { container, offset };
    }
    return this.resolveAncestorEndpointWithinBlock(container, offset, block);
  }

  private resolveAncestorEndpointWithinBlock(
    container: Node,
    offset: number,
    block: HTMLElement,
  ): ContentEditableDomPosition {
    if (!(container instanceof Element) || !container.contains(block)) {
      return { container: block, offset: 0 };
    }

    const blockIndex = this.getBlockChildIndex(container, block);
    return blockIndex < 0 || offset <= blockIndex
      ? { container: block, offset: 0 }
      : { container: block, offset: block.childNodes.length };
  }

  private getBrSeparatedLineContext(
    block: HTMLElement,
    startPosition: ContentEditableDomPosition,
    endPosition: ContentEditableDomPosition,
  ): { beforeCursor: string; afterCursor: string } | null {
    const lineBreaks = this.lineBreaksIn(block);
    if (lineBreaks.length === 0) {
      return null;
    }

    const startBreak = this.lineBreakBefore(lineBreaks, startPosition);
    const endBreak = lineBreaks.find(
      (lineBreak) =>
        this.comparePositions({ container: lineBreak, offset: 0 }, startPosition) > 0 &&
        this.comparePositions(endPosition, { container: lineBreak, offset: 0 }) <= 0,
    );
    const lineStart: ContentEditableDomPosition = startBreak
      ? { container: startBreak, offset: 0 }
      : { container: block, offset: 0 };
    const lineEnd: ContentEditableDomPosition = endBreak
      ? { container: endBreak, offset: 0 }
      : { container: block, offset: block.childNodes.length };

    const beforeRange = document.createRange();
    beforeRange.setStart(lineStart.container, lineStart.offset);
    beforeRange.setEnd(startPosition.container, startPosition.offset);

    const afterRange = document.createRange();
    afterRange.setStart(endPosition.container, endPosition.offset);
    afterRange.setEnd(lineEnd.container, lineEnd.offset);

    return {
      beforeCursor: beforeRange.toString(),
      afterCursor: afterRange.toString(),
    };
  }

  /** The <br> elements of `block` itself, not of its child blocks. */
  private lineBreaksIn(block: HTMLElement): HTMLBRElement[] {
    return Array.from(block.querySelectorAll("br")).filter(
      (lineBreak) => closestBlock(lineBreak, block) === block,
    );
  }

  /** The last of `lineBreaks` at or before `position`: the start of its line. Null on the first line. */
  private lineBreakBefore(
    lineBreaks: HTMLBRElement[],
    position: ContentEditableDomPosition,
  ): HTMLBRElement | null {
    // A <br> has no children, so its start and end are both {br, 0};
    // comparePositions still works because it follows DOM tree order.
    return (
      lineBreaks
        .filter(
          (lineBreak) => this.comparePositions({ container: lineBreak, offset: 0 }, position) <= 0,
        )
        .at(-1) ?? null
    );
  }

  /** The <br> that starts the caret line in `block`, or null on its first line. */
  private caretLineBreak(elem: HTMLElement, block: HTMLElement): HTMLBRElement | null {
    const range = this.resolveSelectionRangeWithinElement(elem);
    return range
      ? this.lineBreakBefore(
          this.lineBreaksIn(block),
          this.mapRangeEndpointIntoBlock(range.startContainer, range.startOffset, block),
        )
      : null;
  }

  /**
   * Find the innermost block (P, DIV, etc.) that contains the start of the range.
   * When the cursor is at (wrapperDiv, 1) we return the child block at that offset, not the wrapper.
   */
  private findInnermostBlockContainingRange(root: HTMLElement, range: Range): HTMLElement | null {
    const found = closestBlock(range.startContainer, root);
    let block: HTMLElement | null = found === root ? null : found;
    if (!block && range.startContainer === root) {
      const child = this.pickAdjacentChildAtOffset(root, range.startOffset, true);
      if (isBlockNode(child)) {
        block = child;
      }
    }
    if (!block) {
      return null;
    }
    // Descend to the deepest block that still contains the live range start.
    // This handles nested wrappers like root > div > div > p, and also the
    // boundary case where the selection is at (block, offset) pointing at a
    // block child.
    for (;;) {
      const startPosition = this.mapRangeEndpointIntoBlock(
        range.startContainer,
        range.startOffset,
        block,
      );
      let descended = false;
      for (let i = 0; i < block.childNodes.length; i += 1) {
        const child: Node = block.childNodes[i];
        if (isBlockNode(child) && child.contains(startPosition.container)) {
          block = child;
          descended = true;
          break;
        }
      }
      if (!descended && startPosition.container === block) {
        const child = this.pickAdjacentChildAtOffset(block, startPosition.offset, true);
        if (isBlockNode(child)) {
          block = child;
          descended = true;
        }
      }
      if (!descended) {
        break;
      }
    }
    return block;
  }

  public isCollapsedSelectionBeforeBlockBoundary(elem: HTMLElement): boolean {
    const range = this.resolveSelectionRangeWithinElement(elem);
    if (!range?.collapsed) {
      return false;
    }

    if (range.startContainer.nodeType === Node.TEXT_NODE) {
      const textNode = range.startContainer as Text;
      if (range.startOffset < (textNode.textContent?.length ?? 0)) {
        return false;
      }
      return isBlockNode(this.findNextSiblingAcrossAncestors(textNode, elem));
    }

    if (range.startContainer.nodeType !== Node.ELEMENT_NODE) {
      return false;
    }

    return isBlockNode(
      this.pickAdjacentChildAtOffset(range.startContainer as Element, range.startOffset, true),
    );
  }

  private resolveBlockFromPoint(
    node: Node,
    offset: number,
    root: HTMLElement,
    preferForward: boolean,
  ): HTMLElement {
    if (node === root) {
      const adjacent = this.pickAdjacentChildAtOffset(root, offset, preferForward);
      if (adjacent) {
        const block = closestBlock(adjacent, root);
        if (block !== root) {
          return block;
        }
      }
    }

    const block = closestBlock(node, root);
    // When the block is a container with block children at this offset, use the
    // innermost block (e.g. Lexical/Reddit: root -> div -> p, p; cursor at (div, 1) must use second p,
    // not the wrapper div, so prediction uses "S" only, not "Wa" + "S").
    if (block !== root) {
      const childOffset =
        node === block ? offset : Math.max(0, this.getBlockChildIndex(block, node));
      const adjacent = this.pickAdjacentChildAtOffset(block, childOffset, preferForward);
      if (isBlockNode(adjacent)) {
        const innerOffset = preferForward ? 0 : adjacent.childNodes.length;
        return this.resolveBlockFromPoint(adjacent, innerOffset, root, preferForward);
      }
    }
    return block;
  }

  private pickAdjacentChildAtOffset(
    container: Element,
    offset: number,
    preferForward: boolean,
  ): Node | null {
    const childCount = container.childNodes.length;
    if (childCount === 0) {
      return null;
    }

    if (preferForward && offset >= 0 && offset < childCount) {
      return container.childNodes[offset];
    }
    if (offset > 0 && offset <= childCount) {
      return container.childNodes[offset - 1];
    }
    if (offset >= 0 && offset < childCount) {
      return container.childNodes[offset];
    }
    return null;
  }

  private resolvePointWithinBlock(
    container: Node,
    offset: number,
    block: HTMLElement,
  ): ContentEditableDomPosition | null {
    if (container === block || block.contains(container)) {
      return { container, offset };
    }

    // Container is an ancestor of block (e.g. root, or a Lexical wrapper div with block = child <p>).
    if (container.nodeType === Node.ELEMENT_NODE && (container as Element).contains(block)) {
      const blockIndex = this.getBlockChildIndex(container as Element, block);
      if (blockIndex < 0) {
        return null;
      }
      return offset <= blockIndex
        ? { container: block, offset: 0 }
        : { container: block, offset: block.childNodes.length };
    }

    return null;
  }

  /** Index of the direct child of container that contains or is `node`. */
  private getBlockChildIndex(container: Element, node: Node): number {
    for (let i = 0; i < container.childNodes.length; i++) {
      const child = container.childNodes[i];
      if (
        child === node ||
        (child.nodeType === Node.ELEMENT_NODE && (child as Element).contains(node))
      ) {
        return i;
      }
    }
    return -1;
  }

  private findNextSiblingAcrossAncestors(node: Node, root: HTMLElement): Node | null {
    let current: Node | null = node;
    while (current && current !== root) {
      if (current.nextSibling) {
        return current.nextSibling;
      }
      current = current.parentNode;
    }
    return null;
  }

  /** Returns whether execCommand mutated the DOM. */
  private tryNativeReplacement(elem: HTMLElement, replacementText: string): boolean {
    const beforeText = elem.textContent ?? "";
    const commandResult = this.runExecCommand(() =>
      document.execCommand("insertText", false, replacementText),
    );
    return (
      (elem.textContent ?? "") !== beforeText ||
      (!commandResult &&
        replacementText.length === 0 &&
        this.runExecCommand(() => document.execCommand("delete", false)) &&
        (elem.textContent ?? "") !== beforeText)
    );
  }

  private runExecCommand(command: () => boolean): boolean {
    // A missing execCommand throws here too.
    try {
      return command();
    } catch {
      return false;
    }
  }

  private dispatchReplacementEvent(elem: HTMLElement, targetRange: Range, data: string): Event {
    const inputType = "insertReplacementText";
    const event = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType,
      data: data || undefined,
      targetRanges: [new StaticRange(targetRange)],
    });
    elem.dispatchEvent(event);
    return event;
  }

  public setCaret(elem: HTMLElement, cursorOffset: number): void {
    const selection = window.getSelection();
    if (!selection) {
      return;
    }

    const position = this.resolveContentEditablePosition(elem, cursorOffset);
    const range = document.createRange();
    range.setStart(position.container, position.offset);
    range.collapse(true);

    selection.removeAllRanges();
    selection.addRange(range);
  }

  private resolveContentEditablePosition(
    elem: HTMLElement,
    targetOffset: number,
    selectionAnchors?: SelectionOffsetAnchors | null,
    endpoint?: "start" | "end",
  ): ContentEditableDomPosition {
    const probeRange = document.createRange();
    probeRange.selectNodeContents(elem);
    const totalTextLength = probeRange.toString().length;
    const clampedTarget = Math.max(0, Math.min(totalTextLength, targetOffset));

    const anchoredPosition = this.resolveAnchoredSelectionPosition(
      clampedTarget,
      selectionAnchors,
      endpoint,
    );
    if (anchoredPosition) {
      return anchoredPosition;
    }

    const textPosition = this.resolveWithinTextNodes(elem, clampedTarget, probeRange, endpoint);
    if (textPosition) {
      return textPosition;
    }

    return this.resolveBoundaryPosition(
      elem,
      clampedTarget,
      totalTextLength,
      probeRange,
      selectionAnchors,
      endpoint,
    );
  }

  private captureSelectionOffsetAnchors(root: HTMLElement): SelectionOffsetAnchors | null {
    const range = this.resolveSelectionRangeWithinElement(root);
    if (!range) {
      return null;
    }

    const probeRange = document.createRange();
    const startOffset = this.measureBoundaryTextOffset(
      root,
      range.startContainer,
      range.startOffset,
      probeRange,
    );
    const endOffset = this.measureBoundaryTextOffset(
      root,
      range.endContainer,
      range.endOffset,
      probeRange,
    );
    if (startOffset === null || endOffset === null) {
      return null;
    }
    return {
      startOffset,
      endOffset,
      startPosition: { container: range.startContainer, offset: range.startOffset },
      endPosition: { container: range.endContainer, offset: range.endOffset },
    };
  }

  private resolveAnchoredSelectionPosition(
    clampedTarget: number,
    selectionAnchors?: SelectionOffsetAnchors | null,
    endpoint?: "start" | "end",
  ): ContentEditableDomPosition | null {
    if (!selectionAnchors || !endpoint) {
      return null;
    }
    if (endpoint === "start" && clampedTarget === selectionAnchors.startOffset) {
      return selectionAnchors.startPosition;
    }
    if (endpoint === "end" && clampedTarget === selectionAnchors.endOffset) {
      return selectionAnchors.endPosition;
    }
    return null;
  }

  private resolveSelectionRangeWithinElement(elem: HTMLElement): Range | null {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
      return null;
    }

    const range = selection.getRangeAt(0);
    return rangeInsideTarget(range, elem) ? range : null;
  }

  private resolveWithinTextNodes(
    elem: HTMLElement,
    clampedTarget: number,
    probeRange: Range,
    endpoint?: "start" | "end",
  ): ContentEditableDomPosition | null {
    const walker = document.createTreeWalker(elem, NodeFilter.SHOW_TEXT);
    const entries: Array<{ node: Text; start: number; end: number; length: number }> = [];
    let current = walker.nextNode() as Text | null;
    while (current) {
      const length = current.textContent?.length ?? 0;
      probeRange.setEnd(current, 0);
      const start = probeRange.toString().length;
      probeRange.setEnd(current, length);
      const end = probeRange.toString().length;
      entries.push({ node: current, start, end, length });
      current = walker.nextNode() as Text | null;
    }

    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (clampedTarget < entry.start || clampedTarget > entry.end) {
        continue;
      }

      const offsetInNode = Math.max(0, Math.min(entry.length, clampedTarget - entry.start));
      // When the target is at absolute offset zero, rich editors can have
      // leading empty structural nodes that share the same text offset.
      // In that case, using the first text node would skip those blocks.
      if (
        clampedTarget === 0 &&
        offsetInNode === 0 &&
        this.hasPreviousDomSiblingInAncestry(elem, entry.node)
      ) {
        continue;
      }

      if (
        endpoint === "start" &&
        clampedTarget === entry.end &&
        offsetInNode === entry.length &&
        index + 1 < entries.length &&
        entries[index + 1].start === clampedTarget
      ) {
        return {
          container: entries[index + 1].node,
          offset: 0,
        };
      }

      if (
        endpoint === "end" &&
        clampedTarget === entry.start &&
        offsetInNode === 0 &&
        index > 0 &&
        entries[index - 1].end === clampedTarget
      ) {
        return {
          container: entries[index - 1].node,
          offset: entries[index - 1].length,
        };
      }

      return { container: entry.node, offset: offsetInNode };
    }

    return null;
  }

  private hasPreviousDomSiblingInAncestry(root: HTMLElement, node: Node): boolean {
    let current: Node | null = node;
    while (current && current !== root) {
      if (current.previousSibling) {
        return true;
      }
      current = current.parentNode;
    }
    return false;
  }

  private resolveBoundaryPosition(
    elem: HTMLElement,
    clampedTarget: number,
    totalTextLength: number,
    probeRange: Range,
    selectionAnchors?: SelectionOffsetAnchors | null,
    endpoint?: "start" | "end",
  ): ContentEditableDomPosition {
    if (clampedTarget === 0) {
      return { container: elem, offset: 0 };
    }
    if (clampedTarget === totalTextLength) {
      return { container: elem, offset: elem.childNodes.length };
    }

    const localCandidate = this.resolveBoundaryPositionNearSelection(
      elem,
      clampedTarget,
      probeRange,
      selectionAnchors,
      endpoint,
    );
    if (localCandidate) {
      return localCandidate;
    }

    const candidates: BoundaryCandidate[] = [];
    for (const container of [elem, ...elem.querySelectorAll("*")]) {
      for (let offset = 0; offset <= container.childNodes.length; offset += 1) {
        const textOffset = this.measureBoundaryTextOffset(elem, container, offset, probeRange);
        if (textOffset === null) {
          continue;
        }
        candidates.push({ container, offset, textOffset });
      }
    }

    // (elem, 0) is always a candidate.
    const best = this.findBestBoundaryCandidate(candidates, clampedTarget)!;
    return { container: best.container, offset: best.offset };
  }

  private resolveBoundaryPositionNearSelection(
    root: HTMLElement,
    clampedTarget: number,
    probeRange: Range,
    selectionAnchors?: SelectionOffsetAnchors | null,
    endpoint?: "start" | "end",
  ): ContentEditableDomPosition | null {
    if (!selectionAnchors || !endpoint) {
      return null;
    }

    const anchorPosition =
      endpoint === "end" ? selectionAnchors.endPosition : selectionAnchors.startPosition;
    const candidates: BoundaryCandidate[] = [];
    const addCandidateOffsets = (container: Element, offsets: number[]): void => {
      // An offset outside the container makes setEnd throw: no text offset.
      for (const candidateOffset of offsets) {
        const textOffset = this.measureBoundaryTextOffset(
          root,
          container,
          candidateOffset,
          probeRange,
        );
        if (textOffset === null) {
          continue;
        }
        candidates.push({ container, offset: candidateOffset, textOffset });
      }
    };

    if (anchorPosition.container instanceof Element) {
      addCandidateOffsets(anchorPosition.container, [
        anchorPosition.offset - 1,
        anchorPosition.offset,
        anchorPosition.offset + 1,
      ]);
    }

    let current: Node | null = anchorPosition.container;
    while (current && current !== root) {
      const parent: Node | null = current.parentNode;
      if (!(parent instanceof Element) || !(parent === root || root.contains(parent))) {
        break;
      }
      const childIndex = Array.prototype.indexOf.call(parent.childNodes, current);
      if (childIndex >= 0) {
        addCandidateOffsets(parent, [childIndex, childIndex + 1]);
      }
      current = parent;
    }

    const best = this.findBestBoundaryCandidate(candidates, clampedTarget);
    if (!best || best.textOffset !== clampedTarget) {
      return null;
    }

    return { container: best.container, offset: best.offset };
  }

  private findBestBoundaryCandidate(
    candidates: BoundaryCandidate[],
    clampedTarget: number,
  ): BoundaryCandidate | null {
    return candidates.length === 0
      ? null
      : candidates.reduce((best, candidate) =>
          this.isPreferredBoundaryCandidate(candidate, best, clampedTarget) ? candidate : best,
        );
  }

  private comparePositions(
    left: ContentEditableDomPosition,
    right: ContentEditableDomPosition,
  ): number {
    const range = document.createRange();
    range.setStart(left.container, left.offset);
    return -range.comparePoint(right.container, right.offset);
  }

  private isPreferredBoundaryCandidate(
    candidate: BoundaryCandidate,
    best: BoundaryCandidate,
    clampedTarget: number,
  ): boolean {
    const bestDistance = Math.abs(best.textOffset - clampedTarget);
    const candidateDistance = Math.abs(candidate.textOffset - clampedTarget);
    if (candidateDistance !== bestDistance) {
      return candidateDistance < bestDistance;
    }
    // Equal distance on the same side means equal textOffset: the earlier candidate wins.
    // Across sides, prefer the one on or after the target.
    return candidate.textOffset >= clampedTarget && best.textOffset < clampedTarget;
  }

  private measureBoundaryTextOffset(
    root: HTMLElement,
    container: Node,
    offset: number,
    probeRange: Range,
  ): number | null {
    try {
      probeRange.selectNodeContents(root);
      probeRange.setEnd(container, offset);
      return probeRange.toString().length;
    } catch {
      return null;
    }
  }
}

export type SelectionRangeLike = Pick<
  Range,
  "startContainer" | "startOffset" | "endContainer" | "endOffset"
>;

type ScopedSelectionRoot = ShadowRoot & { getSelection?: () => Selection | null };

/** Collect open shadow roots wrapping `node`, innermost first. */
export function shadowRootsOf(node: Node): ShadowRoot[] {
  const roots: ShadowRoot[] = [];
  let root = node.getRootNode();
  while (root.nodeType === 11 && "host" in root) {
    const shadowRoot = root as ShadowRoot;
    roots.push(shadowRoot);
    root = shadowRoot.host.getRootNode();
  }
  return roots;
}

export function rangeEndpointsInsideTarget(
  range: Pick<Range, "startContainer" | "endContainer">,
  target: Node,
): boolean {
  const inside = (node: Node) => node === target || target.contains(node);
  return inside(range.startContainer) && inside(range.endContainer);
}

/**
 * Reads the live selection range for `element`, piercing open shadow roots via
 * `Selection.getComposedRanges()` (falling back to `shadowRoot.getSelection()`
 * when `getComposedRanges` is absent). Exceptions from selection APIs propagate
 * so callers such as `CodeContextResolver` can fail closed.
 */
export function readSelectionRangeLike(
  element: HTMLElement,
  options: { singleRangeOnly?: boolean } = {},
): SelectionRangeLike | null {
  const docSelection = element.ownerDocument.getSelection();
  if (!docSelection) return null;

  const roots = shadowRootsOf(element);
  if (roots.length > 0 && typeof docSelection.getComposedRanges === "function") {
    const ranges = docSelection.getComposedRanges({ shadowRoots: roots });
    if (options.singleRangeOnly ? ranges.length !== 1 : ranges.length === 0) {
      return null;
    }
    return ranges[0] ?? null;
  }

  const selection = (roots[0] as ScopedSelectionRoot | undefined)?.getSelection?.() ?? docSelection;
  if (options.singleRangeOnly ? selection.rangeCount !== 1 : selection.rangeCount === 0) {
    return null;
  }
  return selection.getRangeAt(0);
}

/**
 * Resolves the live selection as a `Range` contained inside `element`, piercing
 * open shadow roots. Returns `null` when unavailable, outside `element`, or if
 * selection APIs throw.
 */
export function resolveSelectionRange(element: HTMLElement): Range | null {
  try {
    const raw = readSelectionRangeLike(element);
    if (!raw || !rangeEndpointsInsideTarget(raw, element)) {
      return null;
    }
    const RangeCtor = element.ownerDocument.defaultView?.Range ?? Range;
    if (raw instanceof RangeCtor) {
      return raw;
    }
    const range = element.ownerDocument.createRange();
    range.setStart(raw.startContainer, raw.startOffset);
    range.setEnd(raw.endContainer, raw.endOffset);
    return range;
  } catch {
    return null;
  }
}

/**
 * Selects `[startContainer:startOffset, endContainer:endOffset]` inside
 * `element`. Uses `setBaseAndExtent` inside open shadow roots so Chrome and
 * Firefox select shadow-tree endpoints directly.
 */
export function setSelectionEndpoints(
  element: HTMLElement,
  startContainer: Node,
  startOffset: number,
  endContainer: Node,
  endOffset: number,
): boolean {
  const doc = element.ownerDocument;
  const docSelection = doc.getSelection();
  const roots = shadowRootsOf(element);
  if (roots.length > 0) {
    if (docSelection && typeof docSelection.setBaseAndExtent === "function") {
      docSelection.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset);
      return true;
    }
    const scopedSelection =
      (roots[0] as ScopedSelectionRoot | undefined)?.getSelection?.() ?? docSelection;
    if (!scopedSelection) return false;
    const range = doc.createRange();
    range.setStart(startContainer, startOffset);
    range.setEnd(endContainer, endOffset);
    scopedSelection.removeAllRanges();
    scopedSelection.addRange(range);
    return true;
  }

  if (!docSelection) return false;
  const range = doc.createRange();
  range.setStart(startContainer, startOffset);
  range.setEnd(endContainer, endOffset);
  docSelection.removeAllRanges();
  docSelection.addRange(range);
  return true;
}

export function setCollapsedSelection(
  element: HTMLElement,
  container: Node,
  offset: number,
): boolean {
  return setSelectionEndpoints(element, container, offset, container, offset);
}

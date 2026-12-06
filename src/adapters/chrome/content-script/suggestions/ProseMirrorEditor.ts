import { formattingPreservingEdits } from "../review/RichTextFormatting";
import type { Transaction } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import type { Node as ModelNode } from "prosemirror-model";
import type { ReviewApplyResult, ReviewTargetText } from "@core/application/review/ReviewSession";
import {
  NOT_APPLIED,
  type HostEditorBlockReplacement,
  type HostEditorReviewApplyRequest,
} from "./HostEditorBridgeProtocol";
import {
  applyEdits,
  editTouches,
  isGraphemeBoundary,
} from "@core/domain/grammar/review/textRanges";
import {
  buildContentEditableTextMap,
  offsetRangeToDomRange,
} from "../review/ContentEditableTextMap";
import { isLockedField, isSensitiveField } from "./FieldEligibility";
import {
  isComposingIn,
  isValidBlockReplacement,
  type LineEditorBlockContext,
} from "./HostEditorControllerUtils";
import type { HostEditorApplyResult } from "./HostEditorAdapterResolver";

type HostView = EditorView & { docView: Descriptor; domObserver: { flush(): void } };

interface Descriptor {
  dom: HTMLElement;
  node: ModelNode;
  damage: number;
  setSelection?: (
    this: Descriptor,
    anchor: number,
    head: number,
    view: HostView,
    force?: boolean,
  ) => void;
  update: (
    this: Descriptor,
    node: ModelNode,
    outerDeco: unknown,
    innerDeco: unknown,
    view: HostView,
    position: number,
  ) => boolean;
  updateChildren: (this: Descriptor, view: HostView, position: number) => void;
  posFromDOM: (this: Descriptor, dom: Node, offset: number, bias: number) => number;
}
const views = new WeakMap<HTMLElement, HostView>();
let observationEnabled = false;
let probing = false;
let savedDamage = 0;
const hooks = new WeakMap<
  Descriptor,
  {
    active: boolean;
    root: WeakRef<HTMLElement>;
    select?: Descriptor["setSelection"];
    wrappedSelect?: Descriptor["setSelection"];
    updateNode: Descriptor["update"];
    wrappedUpdateNode: Descriptor["update"];
    update: Descriptor["updateChildren"];
    wrappedUpdate: Descriptor["updateChildren"];
  }
>();
const descriptors = new Set<WeakRef<Descriptor>>();

export function setProseMirrorObservationEnabled(enabled: boolean): void {
  observationEnabled = enabled;
  if (enabled) return;
  for (const reference of descriptors) {
    const desc = reference.deref();
    const hook = desc && hooks.get(desc);
    if (!desc || !hook) continue;
    hook.active = false;
    if (hook.wrappedSelect && desc.setSelection === hook.wrappedSelect)
      desc.setSelection = hook.select;
    if (desc.update === hook.wrappedUpdateNode) desc.update = hook.updateNode;
    if (desc.updateChildren === hook.wrappedUpdate) desc.updateChildren = hook.update;
    const root = hook.root.deref();
    if (root) views.delete(root);
    hooks.delete(desc);
  }
  descriptors.clear();
}

function descriptor(root: HTMLElement): Descriptor | null {
  const value = (root as HTMLElement & { pmViewDesc?: Descriptor }).pmViewDesc;
  return value?.dom === root &&
    value.node?.type?.name === "doc" &&
    typeof value.update === "function" &&
    typeof value.updateChildren === "function" &&
    typeof value.posFromDOM === "function"
    ? value
    : null;
}

/**
 * True when `elem` or a `.ProseMirror` ancestor actually belongs to a ProseMirror
 * editor (`pmViewDesc`, a live observed view, or a Tiptap-style `editor.view`
 * with `state` and `dispatch`). Class-only `.ProseMirror` elements return false.
 */
export function isProseMirror(elem: HTMLElement): boolean {
  try {
    for (
      let root = elem.closest<HTMLElement>(".ProseMirror");
      root;
      root = root.parentElement?.closest<HTMLElement>(".ProseMirror") ?? null
    ) {
      const view = views.get(root);
      if (view && !view.isDestroyed && view.dom === root) return true;
      if ((root as HTMLElement & { pmViewDesc?: unknown }).pmViewDesc != null) return true;
      const editorView = (
        root as HTMLElement & { editor?: { view?: { state?: unknown; dispatch?: unknown } } }
      ).editor?.view;
      if (editorView?.state != null && typeof editorView.dispatch === "function") return true;
    }
  } catch {
    // Property access may throw on exotic host objects.
  }
  return false;
}

/**
 * ProseMirror 1.44+ removed ViewDesc.setSelection, so focus alone no longer
 * passes `view` into docView. When a focused ProseMirror root has no cached
 * view yet, nudge its selectionchange listener while posFromDOM returns -1
 * (so readDOMChange dispatches nothing) and damage is non-zero (so flush calls
 * view.updateState(view.state) -> docView.update(..., view, -1)).
 */
function probeFocusedView(root: HTMLElement, desc: Descriptor): void {
  if (probing || views.has(root) || !root.isConnected || isComposingIn(root)) return;
  const tree = root.getRootNode() as Document | ShadowRoot;
  if (tree.activeElement !== root) return;
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const sel =
    (tree as ShadowRoot & { getSelection?: () => Selection | null }).getSelection?.() ??
    doc.getSelection();
  if (!win || !sel) return;
  const anchorNode = sel.anchorNode;
  const anchorOffset = sel.anchorOffset;
  const focusNode = sel.focusNode;
  const focusOffset = sel.focusOffset;
  const savedRanges: Range[] = [];
  for (let i = 0; i < sel.rangeCount; i++) savedRanges.push(sel.getRangeAt(i).cloneRange());
  let restored = false;
  const restoreSelection = () => {
    if (restored) return;
    restored = true;
    if (
      savedRanges.length === 1 &&
      anchorNode &&
      focusNode &&
      typeof sel.setBaseAndExtent === "function"
    ) {
      sel.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
      return;
    }
    sel.removeAllRanges();
    for (const range of savedRanges) sel.addRange(range);
  };
  const origPosFromDOM = desc.posFromDOM;
  probing = true;
  savedDamage = desc.damage;
  desc.damage = savedDamage | 1;
  desc.posFromDOM = function () {
    restoreSelection();
    return -1;
  };
  try {
    const probeOffset =
      sel.anchorNode === root && sel.anchorOffset === 0 ? root.childNodes.length : 0;
    sel.collapse(root, probeOffset);
    doc.dispatchEvent(new win.Event("selectionchange"));
  } finally {
    desc.posFromDOM = origPosFromDOM;
    desc.damage = savedDamage;
    probing = false;
    restoreSelection();
  }
}

/** ProseMirror passes its owning view to these methods during normal updates.
 * No global/test handle, editor creation interception, or document mutation is needed.
 * This private descriptor is capability-checked on every access; unsupported versions
 * remain read-only until their owning view can be verified.
 */
export function observeProseMirror(root: HTMLElement): void {
  if (!observationEnabled || probing) return;
  const desc = descriptor(root);
  if (!desc) return;
  if (!hooks.has(desc)) {
    const hook: {
      active: boolean;
      root: WeakRef<HTMLElement>;
      select?: Descriptor["setSelection"];
      wrappedSelect?: Descriptor["setSelection"];
      updateNode: Descriptor["update"];
      wrappedUpdateNode: Descriptor["update"];
      update: Descriptor["updateChildren"];
      wrappedUpdate: Descriptor["updateChildren"];
    } = {
      active: true,
      root: new WeakRef(root),
      select: desc.setSelection,
      updateNode: desc.update,
      wrappedUpdateNode: desc.update,
      update: desc.updateChildren,
      wrappedUpdate: desc.updateChildren,
    };
    const remember = (view: HostView) => {
      if (hook.active && view.dom === root && !view.isDestroyed && view.docView === desc)
        views.set(root, view);
    };
    if (typeof desc.setSelection === "function") {
      const select = desc.setSelection;
      desc.setSelection = function (anchor, head, view, force) {
        remember(view);
        return select.call(this, anchor, head, view, force);
      };
      hook.wrappedSelect = desc.setSelection;
    }
    const updateNode = desc.update;
    desc.update = function (node, outerDeco, innerDeco, view, position) {
      remember(view);
      if (probing && this === desc) {
        this.damage = savedDamage;
        return true;
      }
      return updateNode.call(this, node, outerDeco, innerDeco, view, position);
    };
    const update = desc.updateChildren;
    desc.updateChildren = function (view, position) {
      remember(view);
      return update.call(this, view, position);
    };
    hook.wrappedUpdateNode = desc.update;
    hook.wrappedUpdate = desc.updateChildren;
    hooks.set(desc, hook);
    // Weak references let removed editors be collected between enable cycles.
    for (const reference of descriptors) if (!reference.deref()) descriptors.delete(reference);
    descriptors.add(new WeakRef(desc));
  }
  if (!views.has(root) && typeof desc.setSelection !== "function") {
    probeFocusedView(root, desc);
  }
}

function owningView(root: HTMLElement): HostView | null {
  observeProseMirror(root);
  const view = views.get(root);
  return view && view.dom === root && !view.isDestroyed && view.docView === descriptor(root)
    ? view
    : null;
}

export function readProseMirror(root: HTMLElement): ReviewTargetText | null {
  const view = owningView(root);
  if (
    !view ||
    !view.editable ||
    view.composing ||
    !root.isConnected ||
    isLockedField(root) ||
    isSensitiveField(root)
  )
    return null;
  view.domObserver.flush();
  const map = buildContentEditableTextMap(root);
  return {
    text: map.text,
    protectedRanges: map.protectedRanges,
    signature: JSON.stringify([map.signature, view.state.doc.toJSON()]),
  };
}

/** Different ProseMirror bundles allocate different PluginKey suffixes. Let the
 * host history plugin supply its own closeHistory key rather than guessing it.
 */
function closeHostHistory(tr: Transaction): Transaction {
  const readMeta = tr.getMeta.bind(tr);
  tr.getMeta = (key): unknown => {
    const name = typeof key === "string" ? key : (key as unknown as { key: string }).key;
    if (name?.startsWith("closeHistory$")) return true;
    return readMeta(key);
  };
  return tr;
}

/** A host transaction is prepared completely before it is dispatched. */
export function applyProseMirror(
  root: HTMLElement,
  request: HostEditorReviewApplyRequest,
): ReviewApplyResult {
  const snapshot = readProseMirror(root);
  const view = owningView(root);
  if (!view || !snapshot) return { status: "rejected", reason: "unsupported" };
  if (snapshot.text !== request.before || snapshot.signature !== request.signature)
    return { status: "stale" };
  if (!Array.isArray(request.edits) || applyEdits(snapshot.text, request.edits) !== request.after)
    return { status: "rejected", reason: "host-refused" };
  const map = buildContentEditableTextMap(root);
  const state = view.state;
  const tr = state.tr;
  const planned = formattingPreservingEdits(map, request.edits);
  if (!planned) return { status: "rejected", reason: "host-refused" };
  const edits = planned.sort((a, b) => b.start - a.start);
  for (const edit of edits) {
    if (
      !isGraphemeBoundary(snapshot.text, edit.start) ||
      !isGraphemeBoundary(snapshot.text, edit.end) ||
      map.protectedRanges.some((range) => editTouches(edit, range))
    )
      return { status: "rejected", reason: "host-refused" };
    const range = offsetRangeToDomRange(map, edit, root.ownerDocument);
    if (!range || range.toString() !== edit.original) return { status: "stale" };
    const from = view.posAtDOM(range.startContainer, range.startOffset, 1);
    const to = view.posAtDOM(range.endContainer, range.endOffset, -1);
    const $from = state.doc.resolve(from),
      $to = state.doc.resolve(to);
    if (
      !$from.sameParent($to) ||
      !$from.parent.isTextblock ||
      $from.parent.type.spec.code ||
      state.doc.textBetween(from, to, "\n", "\uFFFC") !== edit.original
    )
      return { status: "rejected", reason: "host-refused" };
    // The collapsed DOM range identifies the planned text segment. Its marks
    // include non-inclusive links that marks() omits at their boundaries.
    let marks =
      from === to
        ? ((range.startOffset > 0 ? $from.nodeBefore : $from.nodeAfter)?.marks ?? $from.marks())
        : $from.marks();
    let markKey: string | null = null;
    let valid = true;
    state.doc.nodesBetween(from, to, (node) => {
      if (node.isText) {
        const key = JSON.stringify(node.marks);
        if (markKey !== null && key !== markKey && edit.replacement) valid = false;
        markKey = key;
        marks = node.marks;
      } else if (node.isInline && node.isAtom) valid = false;
    });
    if (!valid) return { status: "rejected", reason: "host-refused" };
    tr.replaceWith(from, to, edit.replacement ? state.schema.text(edit.replacement, marks) : []);
  }
  // One transaction, one independent history event, with the host selection mapped.
  closeHostHistory(tr);
  view.dispatch(tr);
  const expected = tr.doc;
  const observed = readProseMirror(root);
  if (view.state.doc.eq(state.doc) && !expected.eq(state.doc))
    return { status: "rejected", reason: "host-refused" };
  if (!observed || observed.text !== request.after || !view.state.doc.eq(expected))
    return { status: "unverified" };
  // Keep subsequent typing out of the correction's history event as well.
  view.dispatch(closeHostHistory(view.state.tr));
  const verified = readProseMirror(root);
  return verified?.text === request.after && view.state.doc.eq(expected)
    ? { status: "applied", signature: verified.signature }
    : { status: "unverified" };
}

export function proseMirrorBlockContext(root: HTMLElement): LineEditorBlockContext | null {
  const view = owningView(root);
  if (!readProseMirror(root) || !view || !view.state.selection.empty) return null;
  const $head = view.state.selection.$head;
  if (!$head.parent.isTextblock || $head.parent.type.spec.code) return null;
  const blockText = $head.parent.textBetween(0, $head.parent.content.size, "\n", "\uFFFC");
  const beforeCursor = $head.parent.textBetween(0, $head.parentOffset, "\n", "\uFFFC");
  return { beforeCursor, afterCursor: blockText.slice(beforeCursor.length), blockText };
}

export function replaceProseMirrorBlock(
  root: HTMLElement,
  request: HostEditorBlockReplacement,
): HostEditorApplyResult {
  const context = proseMirrorBlockContext(root);
  const view = owningView(root);
  const snapshot = readProseMirror(root);
  if (
    !context ||
    !view ||
    !snapshot ||
    context.blockText !== request.expectedBlockText ||
    !isValidBlockReplacement(context.blockText, request)
  )
    return NOT_APPLIED;
  const $head = view.state.selection.$head;
  const map = buildContentEditableTextMap(root);
  const dom = view.domAtPos($head.start());
  const blockOffset = map.nodeStarts.get(dom.node);
  if (blockOffset === undefined) return NOT_APPLIED;
  const start = blockOffset + request.replaceStart,
    end = blockOffset + request.replaceEnd;
  const original = snapshot.text.slice(start, end);
  if (original !== context.blockText.slice(request.replaceStart, request.replaceEnd))
    return NOT_APPLIED;
  const edit = { start, end, original, replacement: request.replacementText };
  const after = applyEdits(snapshot.text, [edit]);
  if (after === null) return NOT_APPLIED;
  const result = applyProseMirror(root, {
    edits: [edit],
    before: snapshot.text,
    after,
    signature: snapshot.signature,
  });
  if (result.status === "unverified")
    return { applied: false, didDispatchInput: false, unverified: true };
  if (result.status !== "applied") return NOT_APPLIED;
  const position = $head.start() + request.cursorAfter;
  const Selection = view.state.selection
    .constructor as typeof import("prosemirror-state").TextSelection;
  view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, position)));
  view.focus();
  return { applied: true, didDispatchInput: false };
}

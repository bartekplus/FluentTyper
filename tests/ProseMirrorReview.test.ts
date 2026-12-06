import {
  HOST_EDITOR_ENABLED_ATTR,
  HOST_EDITOR_ENABLED_EVENT,
} from "../src/adapters/chrome/content-script/suggestions/HostEditorBridgeProtocol";
import { afterEach, describe, expect, test } from "bun:test";
import { Schema } from "prosemirror-model";
import { schema as basic } from "prosemirror-schema-basic";
import { EditorState, TextSelection, Plugin } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { history, undo, redo } from "prosemirror-history";
import { ContentEditableReviewTarget } from "../src/adapters/chrome/content-script/review/ReviewTargets";
import { HostEditorAdapterResolver } from "../src/adapters/chrome/content-script/suggestions/HostEditorAdapterResolver";
import { createSuggestionEntry, createTextEditService } from "./suggestionTestUtils";
import { ContentEditableAdapter } from "../src/adapters/chrome/content-script/suggestions/ContentEditableAdapter";
import { applyEdits } from "../src/core/domain/grammar/review/textRanges";
import type { ReviewEdit } from "../src/core/domain/grammar/review/types";
import type { GrammarEdit } from "../src/core/domain/grammar/types";
import "../src/adapters/chrome/content-script/suggestions/HostEditorMainWorldBridge";

const schema = new Schema({
  nodes: basic.spec.nodes.append({
    mention: {
      inline: true,
      group: "inline",
      atom: true,
      attrs: { id: {} },
      toDOM: (node) => [
        "span",
        { "data-mention": node.attrs.id, contenteditable: "false" },
        "@person",
      ],
    },
    table: { group: "block", content: "row+", toDOM: () => ["table", ["tbody", 0]] },
    row: { content: "cell+", toDOM: () => ["tr", 0] },
    cell: {
      content: "paragraph+",
      attrs: { colspan: { default: 1 } },
      toDOM: (node) => ["td", { colspan: node.attrs.colspan }, 0],
    },
    bullet_list: { group: "block", content: "list_item+", toDOM: () => ["ul", 0] },
    list_item: { content: "paragraph+", toDOM: () => ["li", 0] },
  }),
  marks: basic.spec.marks.append({
    color: {
      attrs: { color: {} },
      toDOM: (mark) => ["span", { style: `color:${mark.attrs.color}` }, 0],
    },
  }),
});
let view: EditorView | undefined;
afterEach(() => {
  view?.destroy();
  view = undefined;
  document.documentElement.setAttribute(HOST_EDITOR_ENABLED_ATTR, "false");
  document.dispatchEvent(new Event(HOST_EDITOR_ENABLED_EVENT));
  document.documentElement.removeAttribute(HOST_EDITOR_ENABLED_ATTR);
});

function editor(content: unknown[], plugins: Plugin[] = []) {
  const doc = schema.nodeFromJSON({ type: "doc", content });
  view = new EditorView(document.body.appendChild(document.createElement("div")), {
    handleScrollToSelection: () => true,
    state: EditorState.create({
      doc,
      selection: TextSelection.atEnd(doc),
      plugins: [history(), ...plugins],
    }),
  });
  Object.defineProperty(view.dom, "isContentEditable", { configurable: true, value: true });
  view.focus(); // Normal editor focus captures its view, without a test/global handle.
  return new ContentEditableReviewTarget(view.dom);
}
function paragraph(text: string, marks?: unknown[]) {
  return { type: "paragraph", content: [{ type: "text", text, ...(marks ? { marks } : {}) }] };
}
async function apply(target: ContentEditableReviewTarget, edits: ReviewEdit[]) {
  const before = target.read();
  if (!before.ok) throw new Error("unreadable");
  return target.apply({
    edits,
    before: before.text,
    after: applyEdits(before.text, edits)!,
    signature: before.signature,
  });
}
const edit = (start: number, original: string, replacement: string): ReviewEdit => ({
  start,
  end: start + original.length,
  original,
  replacement,
});

describe("real ProseMirror corrections", () => {
  test("Review batch preserves marks, links, tables, lists, protected atoms and one-step undo/redo", async () => {
    const marks = [
      { type: "strong" },
      { type: "link", attrs: { href: "https://example.com/", title: "keep" } },
      { type: "color", attrs: { color: "red" } },
    ];
    const target = editor([
      paragraph("teh cat", marks),
      {
        type: "table",
        content: [
          {
            type: "row",
            content: [
              {
                type: "cell",
                attrs: { colspan: 2 },
                content: [paragraph("teh dog", [{ type: "em" }])],
              },
            ],
          },
        ],
      },
      { type: "bullet_list", content: [{ type: "list_item", content: [paragraph("teh bird")] }] },
      {
        type: "paragraph",
        content: [
          { type: "mention", attrs: { id: "123" } },
          { type: "text", text: " untouched" },
        ],
      },
      { type: "code_block", content: [{ type: "text", text: "teh code" }] },
    ]);
    expect(target.kind).toBe("prosemirror");
    expect(target.capabilities).toEqual({ apply: true, bulk: true });
    const original = view!.state.doc;
    const read = target.read();
    if (!read.ok) throw new Error("unreadable");
    const edits = [...read.text.matchAll(/teh (?=cat|dog|bird)/g)].map((match) =>
      edit(match.index!, "teh", "the"),
    );
    expect(await apply(target, edits)).toEqual({
      status: "applied",
      signature: expect.any(String),
    });
    const expected = JSON.parse(
      JSON.stringify(original.toJSON())
        .replaceAll('"teh cat"', '"the cat"')
        .replaceAll('"teh dog"', '"the dog"')
        .replaceAll('"teh bird"', '"the bird"'),
    );
    expect(view!.state.doc.toJSON()).toEqual(expected);
    view!.updateState(view!.state.reconfigure({ plugins: view!.state.plugins }));
    expect(view!.state.doc.toJSON()).toEqual(expected);
    expect(undo(view!.state, view!.dispatch)).toBe(true);
    expect(view!.state.doc.eq(original)).toBe(true);
    expect(redo(view!.state, view!.dispatch)).toBe(true);
    expect(view!.state.doc.toJSON()).toEqual(expected);
  });

  test("split marks retain each character's formatting; ambiguous expansion refuses the entire batch", async () => {
    const target = editor([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "te", marks: [{ type: "strong" }] },
          { type: "text", text: "h", marks: [{ type: "em" }] },
        ],
      },
    ]);
    expect(await apply(target, [edit(0, "teh", "the")])).toEqual({
      status: "applied",
      signature: expect.any(String),
    });
    expect(view!.state.doc.toJSON().content[0].content).toEqual([
      { type: "text", text: "th", marks: [{ type: "strong" }] },
      { type: "text", text: "e", marks: [{ type: "em" }] },
    ]);
    const original = view!.state.doc;
    expect(await apply(target, [edit(0, "the", "wonderful")])).toEqual({
      status: "rejected",
      reason: "host-refused",
    });
    expect(view!.state.doc.eq(original)).toBe(true);
  });

  test("zero-width insertions preserve inclusive and non-inclusive marks at start, end and a mark boundary", async () => {
    const target = editor([
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "cat",
            marks: [
              { type: "strong" },
              { type: "link", attrs: { href: "https://example.com/cat", title: "cat" } },
            ],
          },
          {
            type: "text",
            text: "dog",
            marks: [
              { type: "em" },
              { type: "link", attrs: { href: "https://example.com/dog", title: "dog" } },
            ],
          },
        ],
      },
    ]);
    const original = view!.state.doc;
    for (const offset of [0, 3, 6]) {
      expect(await apply(target, [edit(offset, "", ".")])).toEqual({
        status: "applied",
        signature: expect.any(String),
      });
      const expected = original.toJSON();
      expected.content[0].content[offset === 6 ? 1 : 0].text =
        offset === 0 ? ".cat" : offset === 3 ? "cat." : "dog.";
      expect(view!.state.doc.toJSON()).toEqual(expected);
      expect(undo(view!.state, view!.dispatch)).toBe(true);
      expect(view!.state.doc.eq(original)).toBe(true);
    }
  });

  test("same-text mark changes invalidate pending fixes", async () => {
    const target = editor([paragraph("teh")]);
    const before = target.read();
    if (!before.ok) throw new Error("unreadable");
    view!.dispatch(
      view!.state.tr.addMark(1, 4, schema.marks.link.create({ href: "https://example.com/new" })),
    );
    expect(
      await target.apply({
        edits: [edit(0, "teh", "the")],
        before: before.text,
        after: "the",
        signature: before.signature,
      }),
    ).toEqual({ status: "stale" });
    expect(view!.state.doc.textContent).toBe("teh");
  });

  test("host filters, composition, protected code, structural ranges and malformed edits never fall through", async () => {
    const target = editor(
      [paragraph("teh"), { type: "code_block", content: [{ type: "text", text: "teh" }] }],
      [new Plugin({ filterTransaction: (tr) => !tr.docChanged })],
    );
    const original = view!.state.doc;
    expect(await apply(target, [edit(0, "teh", "the")])).toEqual({
      status: "rejected",
      reason: "host-refused",
    });
    expect(await apply(target, [edit(4, "teh", "the")])).toEqual({
      status: "rejected",
      reason: "host-refused",
    });
    expect(await apply(target, [edit(0, "teh\nteh", "the")])).toEqual({
      status: "rejected",
      reason: "host-refused",
    });
    const before = target.read();
    if (!before.ok) throw new Error("unreadable");
    target.composing = true;
    expect(
      await target.apply({
        edits: [edit(0, "teh", "the")],
        before: before.text,
        after: "the\nteh",
        signature: before.signature,
      }),
    ).toEqual({ status: "rejected", reason: "composing" });
    expect(view!.state.doc.eq(original)).toBe(true);
    expect(
      new ContentEditableAdapter().replaceTextByOffsets(view!.dom, 0, 3, "the", 3).didMutateDom,
    ).toBe(false);
  });

  test("a Review opened during an IME composition gets the ProseMirror writer after it", () => {
    editor([paragraph("teh")]);
    const dom = view!.dom as HTMLElement;
    dom.dispatchEvent(new Event("compositionstart", { bubbles: true, composed: true }));
    const target = new ContentEditableReviewTarget(dom);
    expect(target.kind).toBe("model-editor");
    expect(target.resolveModelWriter()).toBe(false);

    dom.dispatchEvent(new Event("compositionend", { bubbles: true, composed: true }));
    expect(target.resolveModelWriter()).toBe(true);
    expect(target.kind).toBe("prosemirror");
    expect(target.capabilities).toEqual({ apply: true, bulk: true });
  });

  test.each(["grammar", "suggestion", "spacing"])(
    "host normalization is unverified without losing mutation state: %s",
    (mode) => {
      editor(
        [paragraph("teh", [{ type: "strong" }])],
        [
          new Plugin({
            appendTransaction(transactions, previous, state) {
              if (
                !transactions.some((tr) => tr.docChanged) ||
                previous.doc.rangeHasMark(1, previous.doc.content.size - 1, schema.marks.color)
              )
                return null;
              const tr = state.tr.insertText("!", state.doc.content.size - 1);
              return tr.addMark(
                1,
                tr.doc.content.size - 1,
                schema.marks.color.create({ color: "blue" }),
              );
            },
          }),
        ],
      );
      let writes = 0;
      const dispatch = view!.dispatch.bind(view);
      view!.dispatch = (tr) => {
        if (tr.docChanged) writes++;
        dispatch(tr);
      };
      const service = createTextEditService();
      const entry = createSuggestionEntry({ elem: view!.dom, latestMentionText: "teh" });
      if (mode === "grammar") {
        expect(
          service.applyGrammarEdit(entry, {
            replacement: "the",
            deleteBackwards: 3,
            deleteForwards: 0,
          }),
        ).toMatchObject({
          applied: false,
          unverified: true,
        });
      } else if (mode === "suggestion") {
        expect(service.acceptSuggestion(entry, "the")).toMatchObject({ unverified: true });
      } else {
        Object.assign(entry, {
          missingTrailingSpace: true,
          expectedCursorPos: 3,
          expectedCursorPosIsBlockLocal: true,
          expectedCursorPosBlockElement: view!.dom.querySelector("p"),
          expectedCursorPosBlockText: "teh",
        });
        const keyboard = new window.KeyboardEvent("keydown", { key: "x", cancelable: true });
        service.handleMissingSpaceAfterAccept(entry, keyboard, (event) => event.preventDefault());
        expect(keyboard.defaultPrevented).toBe(true);
      }
      expect(writes).toBe(1);
      expect(view!.state.doc.textContent).toBe(mode === "spacing" ? "teh x!" : "the!");
      expect(
        view!.state.doc.rangeHasMark(1, view!.state.doc.content.size - 1, schema.marks.color),
      ).toBe(true);
      expect(entry.pendingExtensionEdit).toBeNull();
      const normalized = view!.state.doc;
      view!.dispatch(view!.state.tr.insertText("y", view!.state.doc.content.size - 1));
      expect(undo(view!.state, view!.dispatch)).toBe(true);
      expect(view!.state.doc.eq(normalized)).toBe(true);
    },
  );

  test("UTF-16 offsets preserve emoji and refuse edits inside a grapheme", async () => {
    const target = editor([paragraph("😀teh", [{ type: "strong" }])]);
    expect(await apply(target, [edit(2, "teh", "the")])).toEqual({
      status: "applied",
      signature: expect.any(String),
    });
    expect(view!.state.doc.textContent).toBe("😀the");
    const original = view!.state.doc;
    expect(await apply(target, [edit(1, "\ude00", "x")])).toEqual({
      status: "rejected",
      reason: "host-refused",
    });
    expect(view!.state.doc.eq(original)).toBe(true);
  });

  test("Undo reaches host history and suppresses reapplying the same correction", async () => {
    editor([paragraph("teh ", [{ type: "strong" }])]);
    const service = createTextEditService({
      findMentionToken: (before) => ({
        token: before.trimEnd().split(/\s+/).at(-1) ?? "",
        start: 0,
      }),
    });
    const entry = createSuggestionEntry({ elem: view!.dom });
    const correction: GrammarEdit = {
      replacement: "the ",
      deleteBackwards: 4,
      deleteForwards: 0,
      sourceRuleId: "englishTypoWhitelistCorrection",
    };
    expect(service.applyGrammarEdit(entry, correction).applied).toBe(true);
    const keyboard = new window.KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      cancelable: true,
    });
    expect(
      service.tryUndoLastExtensionEdit(entry, keyboard, {
        consumeEvent: (event) => event.preventDefault(),
        clearSuggestions: () => undefined,
      }),
    ).toBe(false);
    expect(keyboard.defaultPrevented).toBe(false);
    expect(undo(view!.state, view!.dispatch)).toBe(true);
    expect(view!.state.doc.textContent).toBe("teh ");
    expect(service.applyGrammarEdit(entry, correction)).toMatchObject({
      applied: false,
      suppressedByManualRevert: true,
    });
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
  });

  test("typing uses the same host transaction in a later paragraph and preserves styled prefix and undo", () => {
    editor([paragraph("keep"), paragraph("teh", [{ type: "strong" }])]);
    const original = view!.state.doc;
    const session = new HostEditorAdapterResolver().resolve(view!.dom)!;
    expect(session.getBlockContextAtSelection()?.blockText).toBe("teh");
    expect(
      session.applyBlockReplacement({
        replaceStart: 0,
        replaceEnd: 3,
        replacementText: "the",
        cursorAfter: 3,
      }),
    ).toEqual({ applied: true, didDispatchInput: false });
    expect(view!.state.doc.child(1).toJSON()).toEqual(paragraph("the", [{ type: "strong" }]));
    expect(view!.state.selection.$head.parentOffset).toBe(3);
    expect(undo(view!.state, view!.dispatch)).toBe(true);
    expect(view!.state.doc.eq(original)).toBe(true);
  });

  test("enabling on an already-focused editor preserves a backward selection", () => {
    document.documentElement.setAttribute(HOST_EDITOR_ENABLED_ATTR, "false");
    document.dispatchEvent(new Event(HOST_EDITOR_ENABLED_EVENT));
    document.documentElement.removeAttribute(HOST_EDITOR_ENABLED_ATTR);

    const doc = schema.nodeFromJSON({ type: "doc", content: [paragraph("teh cat")] });
    view = new EditorView(document.body.appendChild(document.createElement("div")), {
      handleScrollToSelection: () => true,
      state: EditorState.create({
        doc,
        selection: TextSelection.create(doc, 8, 4),
        plugins: [history()],
      }),
    });
    Object.defineProperty(view.dom, "isContentEditable", { configurable: true, value: true });
    view.focus();
    const textNode = view.dom.querySelector("p")!.firstChild!;
    const sel = document.getSelection()!;
    sel.setBaseAndExtent(textNode, 7, textNode, 3);

    document.documentElement.setAttribute(HOST_EDITOR_ENABLED_ATTR, "true");
    document.dispatchEvent(new Event(HOST_EDITOR_ENABLED_EVENT));
    document.documentElement.removeAttribute(HOST_EDITOR_ENABLED_ATTR);

    const target = new ContentEditableReviewTarget(view.dom);
    expect(target.kind).toBe("prosemirror");
    expect(sel.anchorNode).toBe(textNode);
    expect(sel.anchorOffset).toBe(7);
    expect(sel.focusNode).toBe(textNode);
    expect(sel.focusOffset).toBe(3);
  });
});

beforeEach(() => {
  document.documentElement.setAttribute(HOST_EDITOR_ENABLED_ATTR, "true");
  document.dispatchEvent(new Event(HOST_EDITOR_ENABLED_EVENT));
  document.documentElement.removeAttribute(HOST_EDITOR_ENABLED_ATTR);
});

test("FT-INV-3 disable restores ProseMirror descriptor hooks and refuses MAIN-world writes", () => {
  const target = editor([paragraph("teh cat")]);
  const root = target.element as HTMLElement & {
    pmViewDesc: { update: unknown; updateChildren: unknown };
  };
  const wrappedUpdate = root.pmViewDesc.update;
  const wrappedUpdateChildren = root.pmViewDesc.updateChildren;
  document.documentElement.setAttribute(HOST_EDITOR_ENABLED_ATTR, "false");
  document.dispatchEvent(new Event(HOST_EDITOR_ENABLED_EVENT));
  document.documentElement.removeAttribute(HOST_EDITOR_ENABLED_ATTR);
  expect(root.pmViewDesc.update).not.toBe(wrappedUpdate);
  expect(root.pmViewDesc.updateChildren).not.toBe(wrappedUpdateChildren);
  const session = new HostEditorAdapterResolver().resolve(root);
  expect(session).toBeNull();
  expect(view!.state.doc.textContent).toBe("teh cat");
  document.documentElement.setAttribute(HOST_EDITOR_ENABLED_ATTR, "true");
  document.dispatchEvent(new Event(HOST_EDITOR_ENABLED_EVENT));
  document.documentElement.removeAttribute(HOST_EDITOR_ENABLED_ATTR);
});

test("class-only .ProseMirror without pmViewDesc uses generic contenteditable while ProseMirror expandos stay gated", () => {
  const createNode = () => {
    const el = document.body.appendChild(document.createElement("div"));
    el.setAttribute("contenteditable", "true");
    Object.defineProperty(el, "isContentEditable", { configurable: true, value: true });
    el.className = "tiptap ProseMirror";
    el.textContent = "teh cat";
    return el;
  };

  // claude.ai-shaped custom editor: .ProseMirror class and stub el.editor.view without state/dispatch or pmViewDesc.
  const claudeLike = createNode();
  claudeLike.setAttribute("data-cds", "Editor");
  Object.assign(claudeLike, {
    editor: {
      view: {
        dom: claudeLike,
        composing: false,
        editable: true,
        isDestroyed: false,
        hasFocus: () => true,
        focus: () => undefined,
      },
    },
  });
  const claudeTarget = new ContentEditableReviewTarget(claudeLike);
  expect(claudeTarget.kind).toBe("contenteditable");
  expect(claudeTarget.capabilities).toEqual({ apply: true, bulk: true });

  // Unverified ProseMirror (pmViewDesc present, view unverified): stays Review-only and refuses generic writes.
  const unverifiedPm = createNode();
  Object.assign(unverifiedPm, { pmViewDesc: {} });
  const unverifiedTarget = new ContentEditableReviewTarget(unverifiedPm);
  expect(unverifiedTarget.kind).toBe("model-editor");
  expect(unverifiedTarget.capabilities).toEqual({ apply: false, bulk: false });
  expect(new ContentEditableAdapter().replaceTextByOffsets(unverifiedPm, 0, 3, "the", 3)).toEqual({
    appliedBy: "refused",
    didMutateDom: false,
    didDispatchInput: false,
  });

  // Tiptap-like editor.view exposing state and dispatch (even without pmViewDesc): identified as ProseMirror.
  const tiptapLike = createNode();
  Object.assign(tiptapLike, {
    editor: { view: { state: {}, dispatch: () => undefined } },
  });
  const tiptapTarget = new ContentEditableReviewTarget(tiptapLike);
  expect(tiptapTarget.kind).toBe("model-editor");
  expect(tiptapTarget.capabilities).toEqual({ apply: false, bulk: false });
  expect(new ContentEditableAdapter().replaceTextByOffsets(tiptapLike, 0, 3, "the", 3)).toEqual({
    appliedBy: "refused",
    didMutateDom: false,
    didDispatchInput: false,
  });

  claudeLike.remove();
  unverifiedPm.remove();
  tiptapLike.remove();
});

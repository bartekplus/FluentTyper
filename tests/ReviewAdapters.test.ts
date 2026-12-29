import { detectReviewDiagnostics } from "../src/core/domain/grammar/review/reviewDiagnostics";
import { afterEach, describe, expect, jest, test } from "bun:test";
import { createEditor, setCaret, withProperty } from "./codeContextTestUtils";
import { createReviewController, until } from "./reviewTestUtils";
import {
  buildContentEditableTextMap,
  domPositionToOffset,
  offsetRangeToDomRange,
} from "../src/adapters/chrome/content-script/review/ContentEditableTextMap";
import {
  ContentEditableReviewTarget,
  TextControlReviewTarget,
  resolveReviewTarget,
} from "../src/adapters/chrome/content-script/review/ReviewTargets";
import { InjectedHostEditorPageBridge } from "../src/adapters/chrome/content-script/suggestions/HostEditorPageBridge";
import { recordComposition } from "../src/adapters/chrome/content-script/suggestions/HostEditorControllerUtils";
import { LocalReviewEngine } from "../src/core/application/review/LocalReviewEngine";
import {
  explanationTable,
  reviewExplanation,
} from "../src/core/domain/grammar/review/reviewExplanations";
import {
  ReviewLauncher,
  launcherFieldFor,
  reviewLauncherSlot,
} from "../src/adapters/chrome/content-script/review/ReviewLauncher";
import {
  GoogleDocsReviewTarget,
  windowReviewable,
} from "../src/adapters/chrome/content-script/review/GoogleDocsReviewTarget";
import {
  readModel,
  snapshotFor,
  snapshotFrom,
  type DocsEdit,
} from "../src/adapters/chrome/content-script/google-docs/GoogleDocsModel";
import { REVIEW_HIGHLIGHT_NAMES } from "../src/adapters/chrome/content-script/review/reviewStyles";
import { ManualAttachUiManager } from "../src/adapters/chrome/content-script/suggestions/ManualAttachUiManager";
import {
  styleFieldActionButton,
  trackFieldActionLayout,
  FIELD_ACTION_SIZE_PX,
  fieldActionSlot,
} from "../src/adapters/chrome/content-script/FieldActionUi";
import {
  reviewRuleIds,
  runsInReviewLanguage,
} from "../src/core/domain/grammar/review/reviewCatalog";
import { AI_PROMPT_VERSION } from "../src/core/domain/grammar/review/ai/prompts";
import type { ReviewEdit } from "../src/core/domain/grammar/review/types";
import type { ReviewAiProvider } from "../src/core/application/review/reviewAi";
import { readyStatus } from "./support/localAiFakes";
import * as fs from "fs";
import path from "path";

type ExecCommand = (command: string, showUi?: boolean, value?: string) => boolean;

function setExecCommand(implementation: ExecCommand | null): void {
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    writable: true,
    value: implementation ?? (() => false),
  });
}

/** Browser-like insertText for text controls: replaces the selection, fires input. */
const textControlInsert: ExecCommand = (command, _ui, value = "") => {
  const field = document.activeElement as HTMLTextAreaElement;
  field.setRangeText(
    command === "delete" ? "" : value,
    field.selectionStart!,
    field.selectionEnd!,
    "end",
  );
  field.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
};

/** Browser-like insertText for contenteditable: replaces the selected range in place. */
const contentEditableInsert: ExecCommand = (command, _ui, value = "") => {
  const range = document.getSelection()!.getRangeAt(0);
  const start = range.startContainer;
  if (start.nodeType === 3 && range.startContainer === range.endContainer) {
    const text = start as Text;
    text.data =
      text.data.slice(0, range.startOffset) +
      (command === "delete" ? "" : value) +
      text.data.slice(range.endOffset);
    return true;
  }
  range.deleteContents();
  if (command !== "delete") range.insertNode(document.createTextNode(value));
  return true;
};

function textarea(value: string): HTMLTextAreaElement {
  const field = document.createElement("textarea");
  field.value = value;
  document.body.append(field);
  field.focus();
  return field;
}

function edit(start: number, end: number, original: string, replacement: string): ReviewEdit {
  return { start, end, original, replacement };
}

afterEach(() => {
  jest.restoreAllMocks();
  document.querySelectorAll("[data-fluenttyper-review]").forEach((node) => node.remove());
  delete (document as unknown as { execCommand?: ExecCommand }).execCommand;
});

describe("contenteditable text map", () => {
  test("formatting and page wrappers do not establish sentence starts", () => {
    for (const html of [
      "<span>We carry the text </span><b>across</b><span> the page.</span>",
      "<div>We carry the text</div><div>across the page.</div>",
    ]) {
      const root = createEditor(html);
      const map = buildContentEditableTextMap(root);
      const { diagnostics } = detectReviewDiagnostics(
        {
          id: "boundary",
          text: map.text,
          scope: { start: 0, end: map.text.length },
          protectedRanges: map.protectedRanges,
        },
        {
          lang: "en_US",
          enabledRules: ["capitalizeSentenceStart", "capitalizeAfterLineBreak"],
          userDictionary: [],
          insertSpaceAfterAutocomplete: true,
        },
      );
      expect(diagnostics).toEqual([]);
      expect(root.innerHTML).toBe(html);
      root.remove();
    }
  });

  test("blocks and <br> become virtual line breaks; islands become objects", () => {
    const root = createEditor(
      '<p>One <b>two</b></p><p>three<br>four</p><p>see <span contenteditable="false">@Ann</span> now</p>',
    );
    const map = buildContentEditableTextMap(root);
    expect(map.text).toBe("One two\nthree\nfour\nsee \uFFFC now");
    expect(map.protectedRanges).toEqual([
      { start: 7, end: 8, reason: "structure" },
      { start: 13, end: 14, reason: "structure" },
      { start: 18, end: 19, reason: "structure" },
      { start: 23, end: 24, reason: "structure" },
    ]);
  });

  test("code, pre, kbd and Quill code blocks are code ranges, read in place", () => {
    const root = createEditor(
      '<p>run <code>teh x</code> now</p><div class="ql-code-block">teh</div><p>press <kbd>Ctrl</kbd></p>',
    );
    const map = buildContentEditableTextMap(root);
    expect(map.text).toBe("run teh x now\nteh\npress Ctrl");
    const code = map.protectedRanges.filter((range) => range.reason === "code");
    expect(code.map((range) => map.text.slice(range.start, range.end))).toEqual([
      "teh x",
      "teh",
      "Ctrl",
    ]);
  });

  test("collapsed whitespace reads as one protected space; preserved whitespace maps 1:1", () => {
    const collapsed = createEditor('<p style="white-space: normal">a \n   b c</p>');
    const map = buildContentEditableTextMap(collapsed);
    expect(map.text).toBe("a b c");
    // The "\n   " run is one visible space, never an edit target; "b c" maps 1:1.
    expect(map.protectedRanges).toContainEqual({ start: 1, end: 2, reason: "structure" });
    const preserved = createEditor('<p style="white-space: pre-wrap">a  b</p>');
    expect(buildContentEditableTextMap(preserved).text).toBe("a  b");
  });

  test("offsets round-trip, and a range never spills into a neighboring node", () => {
    const root = createEditor("<p>We saw <b>teh</b> cat</p>");
    const map = buildContentEditableTextMap(root);
    const range = offsetRangeToDomRange(map, { start: 7, end: 10 }, document)!;
    expect(range.toString()).toBe("teh");
    expect(range.startContainer.parentElement?.tagName).toBe("B");
    expect(range.endContainer.parentElement?.tagName).toBe("B");
    expect(domPositionToOffset(map, range.startContainer, range.startOffset)).toBe(7);
    expect(domPositionToOffset(map, root.firstChild!, 1)).toBe(7);
    // A virtual separator cannot be addressed as editable text.
    const multi = createEditor("<p>a</p><p>b</p>");
    expect(
      offsetRangeToDomRange(buildContentEditableTextMap(multi), { start: 1, end: 2 }, document),
    ).toBeNull();
  });

  test("the signature changes when text becomes code without changing characters", () => {
    const root = createEditor("<p>see teh cat</p>");
    const before = buildContentEditableTextMap(root);
    root.innerHTML = "<p>see <code>teh</code> cat</p>";
    const after = buildContentEditableTextMap(root);
    expect(after.text).toBe(before.text);
    expect(after.signature).not.toBe(before.signature);
  });
});

describe("resolving the review target before any UI opens", () => {
  test("a textarea selection becomes the scope; a caret means the whole field", () => {
    const field = textarea("one teh two");
    field.setSelectionRange(4, 7);
    const selected = resolveReviewTarget(document);
    expect(selected.ok && selected.scope).toEqual({ start: 4, end: 7 });
    field.setSelectionRange(2, 2);
    const whole = resolveReviewTarget(document);
    expect(whole.ok && whole.scope).toBeNull();
    expect(whole.ok && whole.target).toBeInstanceOf(TextControlReviewTarget);
  });

  test("sensitive, locked and non-text fields are excluded", () => {
    const cases: Array<(input: HTMLInputElement) => void> = [
      (input) => (input.type = "password"),
      (input) => (input.type = "email"),
      (input) => input.setAttribute("autocomplete", "one-time-code"),
      (input) => input.setAttribute("autocomplete", "cc-number"),
      (input) => (input.name = "cvv"),
      (input) => input.setAttribute("inputmode", "numeric"),
      (input) => (input.readOnly = true),
      (input) => input.setAttribute("role", "spinbutton"),
      (input) => {
        const picker = document.createElement("div");
        picker.setAttribute("data-qa", "emoji-picker");
        document.body.append(picker);
        picker.append(input);
      },
      (input) => {
        const toolbar = document.createElement("div");
        toolbar.setAttribute("role", "toolbar");
        document.body.append(toolbar);
        toolbar.append(input);
      },
    ];
    for (const configure of cases) {
      document.body.replaceChildren();
      const input = document.createElement("input");
      input.type = "text";
      document.body.append(input);
      configure(input);
      input.focus();
      expect(resolveReviewTarget(document)).toEqual({ ok: false, reason: "sensitive" });
    }
  });

  test("code editors and code hosts are not prose", () => {
    const wrapper = document.createElement("div");
    wrapper.className = "CodeMirror";
    const field = document.createElement("textarea");
    wrapper.append(field);
    document.body.append(wrapper);
    field.focus();
    expect(resolveReviewTarget(document)).toEqual({ ok: false, reason: "sensitive" });
  });

  test("a Gutenberg canvas without a selected field is no editor, not a sensitive one", () => {
    const canvas = createEditor('<p class="block-editor-rich-text__editable">Hello</p>');
    canvas.className = "block-editor-block-list__layout";
    canvas.tabIndex = 0;
    canvas.focus();
    window.getSelection()?.removeAllRanges();
    expect(document.activeElement).toBe(canvas);
    expect(resolveReviewTarget(document)).toEqual({ ok: false, reason: "no-editor" });
  });

  test("nothing focused means no editor, never the page", () => {
    expect(resolveReviewTarget(document)).toEqual({ ok: false, reason: "no-editor" });
  });

  test("a contenteditable selection inside the editor is the scope; crossing out fails safely", () => {
    const root = createEditor("<p>Hello teh world</p>");
    root.tabIndex = 0;
    root.focus();
    const text = root.querySelector("p")!.firstChild as Text;
    const range = document.createRange();
    range.setStart(text, 6);
    range.setEnd(text, 9);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    const inside = resolveReviewTarget(document);
    expect(inside.ok && inside.scope).toEqual({ start: 6, end: 9 });

    const outside = document.createElement("p");
    outside.textContent = "page text";
    document.body.append(outside);
    const crossing = document.createRange();
    crossing.setStart(text, 2);
    crossing.setEnd(outside.firstChild!, 4);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(crossing);
    expect(resolveReviewTarget(document)).toEqual({ ok: false, reason: "cross-selection" });
  });
});

describe("Google Docs review window", () => {
  const cut = (text: string, windowStart: number, documentLength: number) =>
    windowReviewable({
      token: "t",
      scope: "doc",
      text,
      windowStart,
      documentLength,
      anchor: windowStart,
      focus: windowStart,
    });

  test("a window cut from a longer document starts at a sentence and ends at a word", () => {
    const text = "rds here. Next one\nPara two. Final wo";
    const reviewable = cut(text, 100, 100 + text.length + 50);
    expect(text.slice(reviewable.start, reviewable.end)).toBe("Next one\nPara two. Final ");
    // A paragraph break is a start too; with neither, the first word start.
    expect(cut("rds\nNext", 5, 100).start).toBe(4);
    expect(cut("rds next", 5, 100).start).toBe(4);
  });

  test("a document read whole, or an edge at the document boundary, is not cut", () => {
    expect(cut("whole doc", 0, 9)).toEqual({ start: 0, end: 9 });
    expect(cut("start of doc wo", 0, 100)).toEqual({ start: 0, end: 13 });
    expect(cut("ail. end", 50, 58)).toEqual({ start: 5, end: 8 });
  });
});

describe("Google Docs review writes", () => {
  /** A Docs surface over `text` with the selection [anchor, focus), through the real page-message check. */
  function docsSurface(text: string, anchor: number, focus: number) {
    const edits: DocsEdit[] = [];
    const read = () => {
      const model = readModel(`\u0003${text}\n`, [{ anchor: anchor + 1, focus: focus + 1 }])!;
      const snapshot = snapshotFrom(
        JSON.parse(JSON.stringify(snapshotFor(model, "doc", "t", true))),
        { review: true },
      )!;
      return Promise.resolve({ status: "ready" as const, snapshot });
    };
    return {
      edits,
      surface: {
        reviewRead: read,
        reviewApply: (_token: string, edit: DocsEdit) => {
          edits.push(edit);
          return Promise.resolve({ status: "applied" as const });
        },
        setReviewActive: () => {},
        reviewFocusEditor: () => {},
        onReviewSourceChange: () => () => {},
      },
    };
  }

  async function fixAfterSelecting(
    text: string,
    anchor: number,
    focus: number,
    fix: { start: number; end: number; replacement: string },
  ): Promise<DocsEdit> {
    const { surface, edits } = docsSurface(text, anchor, focus);
    const target = new GoogleDocsReviewTarget(surface, document.body);
    await target.start();
    const before = await target.read();
    if (!before.ok) throw new Error("read failed");
    const edit: ReviewEdit = {
      ...fix,
      original: before.text.slice(fix.start, fix.end),
    };
    const after = before.text.slice(0, fix.start) + fix.replacement + before.text.slice(fix.end);
    const result = await target.apply({
      edits: [edit],
      before: before.text,
      after,
      signature: before.signature,
    });
    expect(result).toEqual({ status: "applied" });
    return edits[0];
  }

  test("a selection longer than the review window keeps its real caret after a fix", async () => {
    const text = "We saw teh cat. " + "Plenty of fine prose. ".repeat(4000); // ~88,000
    // Forward [0, 80000): the caret is at 80000, far past the 50,000-character window.
    let edit = await fixAfterSelecting(text, 0, 80_000, { start: 7, end: 10, replacement: "the" });
    expect(edit).toMatchObject({ start: 7, end: 10, replacement: "the", cursorAfter: 80_000 });
    // A length-changing fix before the caret moves it by the change.
    edit = await fixAfterSelecting(text, 0, 80_000, { start: 7, end: 10, replacement: "these" });
    expect(edit.cursorAfter).toBe(80_002);
    // Reversed (80000 -> 0): the caret is at 0, before the fix.
    edit = await fixAfterSelecting(text, 80_000, 0, { start: 7, end: 10, replacement: "the" });
    expect(edit.cursorAfter).toBe(0);
    // Control: a selection inside the window was never clipped.
    edit = await fixAfterSelecting(text, 0, 30_000, { start: 7, end: 10, replacement: "these" });
    expect(edit.cursorAfter).toBe(30_002);
  });
});

describe("text control measuring", () => {
  test.each(["horizontal-tb", "vertical-rl", "vertical-lr", "sideways-lr"])(
    "input mirror line height follows the %s block axis",
    (writingMode) => {
      const field = document.createElement("input");
      field.value = "We saw teh cat.";
      field.style.cssText = `writing-mode:${writingMode};padding:8px 4px;`;
      document.body.append(field);
      Object.defineProperties(field, {
        clientWidth: { value: 38 },
        clientHeight: { value: 298 },
      });
      const host = document.createElement("div");
      document.body.append(host);
      const root = host.attachShadow({ mode: "open" });
      const target = new TextControlReviewTarget(field);
      target.setMeasurementRoot(root);
      target.rangeRects({ start: 7, end: 10 });
      expect(
        root.querySelector<HTMLElement>("[data-fluenttyper-review-mirror]")!.style.lineHeight,
      ).toBe(writingMode === "horizontal-tb" ? "282px" : "30px");
    },
  );

  test("a new measurement root (a rebuilt panel) moves the mirror into it", () => {
    const field = textarea("We saw teh cat.");
    const target = new TextControlReviewTarget(field);
    const first = document.createElement("div").attachShadow({ mode: "open" });
    const second = document.createElement("div").attachShadow({ mode: "open" });
    const mirrorIn = (root: ShadowRoot) =>
      root.querySelector("[data-fluenttyper-review-mirror]") !== null;

    target.setMeasurementRoot(first);
    target.rangeRects({ start: 7, end: 10 });
    expect(mirrorIn(first)).toBe(true);

    target.setMeasurementRoot(second);
    target.rangeRects({ start: 7, end: 10 });
    expect(mirrorIn(first)).toBe(false);
    expect(mirrorIn(second)).toBe(true);
    target.dispose();
  });
});

describe("text control writes", () => {
  test("one verified native edit for several fixes; selection is carried through", async () => {
    setExecCommand(textControlInsert);
    const field = textarea("teh cat , teh dog");
    field.setSelectionRange(17, 17);
    const target = new TextControlReviewTarget(field);
    let inserts = 0;
    setExecCommand((...args) => {
      inserts += 1;
      return textControlInsert(...args);
    });
    const result = await target.apply({
      edits: [edit(10, 13, "teh", "the"), edit(7, 8, " ", ""), edit(0, 3, "teh", "the")],
      before: "teh cat , teh dog",
      after: "the cat, the dog",
    });
    expect(result).toEqual({ status: "applied" });
    expect(field.value).toBe("the cat, the dog");
    expect(inserts).toBe(1);
    expect(field.selectionStart).toBe(16);
  });

  test("a caret or selection between separate fixes keeps its place", async () => {
    setExecCommand(textControlInsert);
    const request = {
      edits: [edit(1, 3, "eh", "he"), edit(13, 15, "eh", "he")],
      before: "teh cat and teh dog",
      after: "the cat and the dog",
    };
    const caret = textarea(request.before);
    caret.setSelectionRange(5, 5);
    expect(await new TextControlReviewTarget(caret).apply(request)).toEqual({
      status: "applied",
    });
    expect([caret.selectionStart, caret.selectionEnd]).toEqual([5, 5]);
    caret.remove();

    const selected = textarea(request.before);
    selected.setSelectionRange(4, 11, "backward");
    expect(await new TextControlReviewTarget(selected).apply(request)).toEqual({
      status: "applied",
    });
    expect(selected.value.slice(selected.selectionStart!, selected.selectionEnd!)).toBe("cat and");
    expect(selected.selectionDirection).toBe("backward");
  });

  test("a focus handler that changes the field makes the write fail without mutation", async () => {
    setExecCommand(textControlInsert);
    const request = { edits: [edit(1, 3, "eh", "he")], before: "teh cat", after: "the cat" };
    const field = textarea(request.before);
    field.blur();
    field.addEventListener("focus", () => (field.value = `PREFIX: ${field.value}`), {
      once: true,
    });
    expect(await new TextControlReviewTarget(field).apply(request)).toEqual({ status: "stale" });
    expect(field.value).toBe("PREFIX: teh cat");

    const locked = textarea(request.before);
    locked.blur();
    locked.addEventListener("focus", () => (locked.readOnly = true), { once: true });
    expect(await new TextControlReviewTarget(locked).apply(request)).toEqual({
      status: "rejected",
      reason: "ineligible",
    });
    expect(locked.value).toBe("teh cat");
  });

  test("a control without a native edit is refused, never written outside undo", async () => {
    setExecCommand(() => false);
    const field = textarea("teh cat");
    field.setSelectionRange(7, 7);
    expect(
      await new TextControlReviewTarget(field).apply({
        edits: [edit(1, 3, "eh", "he")],
        before: "teh cat",
        after: "the cat",
      }),
    ).toEqual({ status: "rejected", reason: "host-refused" });
    expect(field.value).toBe("teh cat");
    expect([field.selectionStart, field.selectionEnd]).toEqual([7, 7]);
  });

  test("stale text, composition and a host that rewrites the value are refused", async () => {
    setExecCommand(textControlInsert);
    const field = textarea("teh cat");
    const target = new TextControlReviewTarget(field);
    const request = { edits: [edit(0, 3, "teh", "the")], before: "teh", after: "the" };
    expect(await target.apply(request)).toEqual({ status: "stale" });
    target.composing = true;
    expect(await target.apply({ ...request, before: "teh cat", after: "the cat" })).toEqual({
      status: "rejected",
      reason: "composing",
    });
    target.composing = false;
    // A host that normalizes the value differently: reported, not trusted.
    setExecCommand(() => {
      field.value = "THE cat";
      return true;
    });
    expect(await target.apply({ ...request, before: "teh cat", after: "the cat" })).toEqual({
      status: "unverified",
    });
    field.disabled = true;
    expect(target.read()).toEqual({ ok: false, reason: "ineligible" });
  });

  test("a fix longer than the field's maxlength is refused, never written truncated", async () => {
    let inserts = 0;
    setExecCommand((...args) => {
      inserts += 1;
      return textControlInsert(...args);
    });
    // A full field: the browser would cut "I don't know it at al" to "I don' know it at al".
    const full = "I dont know it at al";
    const field = textarea(full);
    field.maxLength = 20;
    const target = new TextControlReviewTarget(field);
    const dont = (before: string) => ({
      edits: [edit(4, 5, "n", "n'")],
      before,
      after: `${before.slice(0, 5)}'${before.slice(5)}`,
    });
    expect(await target.apply(dont(full))).toEqual({
      status: "rejected",
      reason: "host-refused",
    });
    expect(field.value).toBe(full);
    expect(inserts).toBe(0);

    // A fix that still fits is written as usual.
    field.value = "I dont know";
    expect(await target.apply(dont("I dont know"))).toEqual({ status: "applied" });
    expect(field.value).toBe("I don't know");
    expect(inserts).toBe(1);
  });
});

describe("contenteditable writes", () => {
  test("a focus handler that only changes protection makes the write fail untouched", async () => {
    setExecCommand(contentEditableInsert);
    const root = createEditor("<p>We saw teh cat.</p>");
    root.tabIndex = 0;
    const target = new ContentEditableReviewTarget(root);
    const read = target.read();
    if (!read.ok) throw new Error("unreadable");
    // Same text, same Text node, now inside <code>: code is never corrected.
    root.addEventListener(
      "focus",
      () => {
        const paragraph = root.querySelector("p")!;
        const code = document.createElement("code");
        code.append(...paragraph.childNodes);
        paragraph.append(code);
      },
      { once: true },
    );
    root.blur();
    expect(
      await target.apply({
        edits: [edit(8, 10, "eh", "he")],
        before: read.text,
        after: "We saw the cat.",
        signature: read.signature,
      }),
    ).toEqual({ status: "stale" });
    expect(root.innerHTML).toBe("<p><code>We saw teh cat.</code></p>");
  });

  test("native rich-text batches use one command and preserve marks", async () => {
    const writes = jest.fn(contentEditableInsert);
    setExecCommand(writes);
    const root = createEditor("<p><b>teh and teh</b></p>");
    const target = new ContentEditableReviewTarget(root);
    const read = target.read();
    if (!read.ok) throw new Error("Expected readable editor");
    expect(target.capabilities.bulk).toBe(true);
    expect(
      await target.apply({
        before: read.text,
        after: "the and the",
        signature: read.signature,
        edits: [edit(0, 3, "teh", "the"), edit(8, 11, "teh", "the")],
      }),
    ).toEqual({ status: "applied" });
    expect(writes).toHaveBeenCalledTimes(1);
    expect(root.innerHTML).toBe("<p><b>the and the</b></p>");
  });

  test("minimal edits inside text nodes keep formatting and are verified", async () => {
    setExecCommand(contentEditableInsert);
    const root = createEditor("<p>We saw <b>teh</b> cat , ok</p>");
    const target = new ContentEditableReviewTarget(root);
    const read = target.read();
    if (!read.ok) throw new Error("Expected readable editor");
    expect(
      await target.apply({
        before: read.text,
        after: "We saw the cat , ok",
        signature: read.signature,
        edits: [edit(8, 10, "eh", "he")],
      }),
    ).toEqual({ status: "applied" });
    expect(root.innerHTML).toBe("<p>We saw <b>the</b> cat , ok</p>");
  });

  test.each([
    ["<p>cat</p>", 3, "<p>cat.</p>"],
    ["<p><b>cat</b></p>", 3, "<p><b>cat.</b></p>"],
    ["<p><i>cat</i></p>", 0, "<p><i>.cat</i></p>"],
    ["<p><b>cat</b>dog</p>", 3, "<p><b>cat.</b>dog</p>"],
    ["<p>cat<i>dog</i></p>", 3, "<p>cat.<i>dog</i></p>"],
  ])("zero-width insertions use the caret-side formatting: %s", async (html, offset, expected) => {
    setExecCommand(contentEditableInsert);
    const root = createEditor(html);
    const target = new ContentEditableReviewTarget(root);
    const read = target.read();
    if (!read.ok) throw new Error("unreadable");
    expect(
      await target.apply({
        edits: [edit(offset, offset, "", ".")],
        before: read.text,
        after: read.text.slice(0, offset) + "." + read.text.slice(offset),
        signature: read.signature,
      }),
    ).toEqual({ status: "applied" });
    expect(root.innerHTML).toBe(expected);
  });

  test("formatting-only changes make a pending fix stale", async () => {
    setExecCommand(contentEditableInsert);
    const root = createEditor("<p>see teh cat</p>");
    const target = new ContentEditableReviewTarget(root);
    const read = target.read();
    if (!read.ok) throw new Error("unreadable");
    root.innerHTML = "<p>see <code>teh</code> cat</p>";
    expect(
      await target.apply({
        edits: [edit(5, 7, "eh", "he")],
        before: read.text,
        after: "see the cat",
        signature: read.signature,
      }),
    ).toEqual({ status: "stale" });
    expect(root.textContent).toBe("see teh cat");
  });

  test("a host that ignores the edit is reported as refused, never as success", async () => {
    setExecCommand(() => true);
    const root = createEditor("<p>teh</p>");
    const target = new ContentEditableReviewTarget(root);
    const read = target.read();
    if (!read.ok) throw new Error("unreadable");
    expect(
      await target.apply({
        edits: [edit(1, 3, "eh", "he")],
        before: "teh",
        after: "the",
        signature: read.signature,
      }),
    ).toEqual({ status: "rejected", reason: "host-refused" });
  });

  /** One edit applied to a fresh editor holding `html`, with the commands it used. */
  async function applyOne(html: string, one: ReviewEdit) {
    const commands: string[] = [];
    const insert = currentInsert;
    setExecCommand((command, ui, value) => {
      commands.push(command);
      return insert(command, ui, value);
    });
    const root = createEditor(html);
    root.focus();
    const target = new ContentEditableReviewTarget(root);
    const read = target.read();
    if (!read.ok) throw new Error("unreadable");
    expect(read.text.slice(one.start, one.end)).toBe(one.original);
    const result = await target.apply({
      edits: [one],
      before: read.text,
      after: read.text.slice(0, one.start) + one.replacement + read.text.slice(one.end),
      signature: read.signature,
    });
    return { result, html: root.innerHTML, commands };
  }
  let currentInsert: ExecCommand = contentEditableInsert;

  test("Gecko: unsafe whole-node replacement is refused without a two-step Undo", async () => {
    // Gecko empties a text node whose whole text is replaced, and then drops the
    // space next to it: "Well, <em>i</em> agree" became "Well, <em>I</em>agree".
    currentInsert = (command, ui, value) => {
      const range = document.getSelection()!.getRangeAt(0);
      const node = range.startContainer as Text;
      if (
        command === "insertText" &&
        !range.collapsed &&
        range.startOffset === 0 &&
        range.endOffset === node.data.length
      ) {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        walker.currentNode = node;
        const next = walker.nextNode() as Text | null;
        if (next?.data.startsWith(" ")) next.data = next.data.slice(1);
      }
      // Text typed at a link's very start lands before the link.
      const link = node.parentElement?.closest("a");
      if (command === "insertText" && range.collapsed && range.startOffset === 0 && link) {
        link.before(document.createTextNode(value ?? ""));
        return true;
      }
      return contentEditableInsert(command, ui, value);
    };
    const agent = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");
    Object.defineProperty(window.navigator, "userAgent", {
      configurable: true,
      get: () => "Mozilla/5.0 (X11; Linux x86_64; rv:156.0) Gecko/20100101 Firefox/156.0",
    });
    try {
      let outcome = await applyOne("<p>Well, <em>i</em> agree.</p>", edit(6, 7, "i", "I"));
      expect(outcome.result).toEqual({ status: "rejected", reason: "host-refused" });
      expect(outcome.html).toBe("<p>Well, <em>i</em> agree.</p>");
      expect(outcome.commands).toEqual([]);

      outcome = await applyOne(
        "<p>We need <b>f</b><i>ix</i> this bug.</p>",
        edit(8, 9, "f", "to f"),
      );
      expect(outcome.result).toEqual({ status: "applied" });
      expect(outcome.html).toBe("<p>We need <b>to f</b><i>ix</i> this bug.</p>");
      expect(outcome.commands).toEqual(["insertText"]);

      outcome = await applyOne("<p>We <i>realy</i> like it</p>", edit(3, 8, "realy", "really"));
      expect(outcome.result).toEqual({ status: "applied" });
      expect(outcome.html).toBe("<p>We <i>really</i> like it</p>");

      // Part of a node is one ordinary native edit, as before.
      outcome = await applyOne("<p>We saw <b>teh</b> cat</p>", edit(8, 10, "eh", "he"));
      expect(outcome.html).toBe("<p>We saw <b>the</b> cat</p>");
      expect(outcome.commands).toEqual(["insertText"]);

      // A one-character link: nothing can stay before the tail, and text typed at
      // a link's start lands outside it ("Ii"). Refused, with nothing written.
      outcome = await applyOne('<p>Yes <a href="#x">i</a> think.</p>', edit(4, 5, "i", "I"));
      expect(outcome.result).toEqual({ status: "rejected", reason: "host-refused" });
      expect(outcome.html).toBe('<p>Yes <a href="#x">i</a> think.</p>');
      expect(outcome.commands).toEqual([]);
    } finally {
      if (agent) Object.defineProperty(window.navigator, "userAgent", agent);
      else delete (window.navigator as { userAgent?: string }).userAgent;
      currentInsert = contentEditableInsert;
    }
  });

  test("a link keeps its text; text a browser moves out of it is reported, not applied", async () => {
    // Like Chrome: text inserted at the very edge of a link lands outside the link.
    currentInsert = (command, ui, value = "") => {
      const range = document.getSelection()!.getRangeAt(0);
      const node = range.startContainer as Text;
      const link = node.parentElement?.closest("a");
      if (command !== "insertText" || !link) return contentEditableInsert(command, ui, value);
      const atStart = range.startOffset === 0;
      const atEnd = range.endOffset === node.data.length;
      if (!atStart && !atEnd) return contentEditableInsert(command, ui, value);
      range.deleteContents();
      const text = document.createTextNode(value);
      if (atStart) link.before(text);
      else link.after(text);
      if (!link.textContent) link.remove();
      return true;
    };
    try {
      // "alot" -> "a lot" arrives as "a" -> "a ": written as a space inside the word.
      let outcome = await applyOne(
        '<p>He said <a href="#x">alot</a> of things.</p>',
        edit(8, 9, "a", "a "),
      );
      expect(outcome.result).toEqual({ status: "applied" });
      expect(outcome.html).toBe('<p>He said <a href="#x">a lot</a> of things.</p>');

      // A link's whole text replaced, and the browser drops the link: the text is
      // right, but where it went is not, so the write is not reported as applied.
      outcome = await applyOne('<p>Yes <a href="#x">i</a> think.</p>', edit(4, 5, "i", "I"));
      expect(outcome.html).toBe("<p>Yes I think.</p>");
      expect(outcome.result).toEqual({ status: "unverified" });
    } finally {
      currentInsert = contentEditableInsert;
    }
  });

  test("bold, link destinations and styles invalidate same-text pending fixes", async () => {
    for (const [beforeHtml, afterHtml] of [
      ["<p>teh</p>", "<p><b>teh</b></p>"],
      ['<p><a href="#old">teh</a></p>', '<p><a href="#new">teh</a></p>'],
      ['<p><span style="color:red">teh</span></p>', '<p><span style="color:blue">teh</span></p>'],
    ]) {
      const root = createEditor(beforeHtml);
      const target = new ContentEditableReviewTarget(root);
      const read = target.read();
      if (!read.ok) throw new Error("unreadable");
      root.innerHTML = afterHtml;
      expect(
        await target.apply({
          edits: [edit(0, 3, "teh", "the")],
          before: "teh",
          after: "the",
          signature: read.signature,
        }),
      ).toEqual({ status: "stale" });
      expect(root.innerHTML).toBe(afterHtml);
    }
  });

  test("split formatting rejects node replacement and ambiguous length changes", async () => {
    setExecCommand(contentEditableInsert);
    const root = createEditor("<p><b>te</b><i>h</i> and teh</p>");
    const target = new ContentEditableReviewTarget(root);
    const read = target.read();
    if (!read.ok) throw new Error("unreadable");
    expect(
      await target.apply({
        edits: [edit(0, 3, "teh", "wonderful"), edit(8, 11, "teh", "the")],
        before: read.text,
        after: "wonderful and the",
        signature: read.signature,
      }),
    ).toEqual({ status: "rejected", reason: "host-refused" });
    expect(root.innerHTML).toBe("<p><b>te</b><i>h</i> and teh</p>");
    expect(
      await target.apply({
        edits: [edit(0, 3, "teh", "the")],
        before: read.text,
        after: "the and teh",
        signature: read.signature,
      }),
    ).toEqual({ status: "rejected", reason: "unsupported" });
    expect(root.innerHTML).toBe("<p><b>te</b><i>h</i> and teh</p>");
  });

  test("protected spans and split graphemes are refused before native writes", async () => {
    const writes = jest.fn(contentEditableInsert);
    setExecCommand(writes);
    for (const [html, original, replacement, start] of [
      ["<p><code>teh</code></p>", "teh", "the", 0],
      ["<p>😀teh</p>", "\ude00", "x", 1],
    ] as const) {
      const root = createEditor(html);
      root.focus();
      const target = new ContentEditableReviewTarget(root);
      const read = target.read();
      if (!read.ok) throw new Error("unreadable");
      expect(
        await target.apply({
          edits: [edit(start, start + original.length, original, replacement)],
          before: read.text,
          after: read.text.slice(0, start) + replacement + read.text.slice(start + original.length),
          signature: read.signature,
        }),
      ).toEqual({ status: "rejected", reason: "host-refused" });
      expect(root.innerHTML).toBe(html);
    }
    expect(writes).not.toHaveBeenCalled();
  });

  test("post-write verification checks link destinations and style attributes", async () => {
    for (const attribute of ["href", "style"]) {
      const root = createEditor('<p><a href="#keep" style="color:red">teh</a></p>');
      setExecCommand((command, ui, value) => {
        contentEditableInsert(command, ui, value);
        root
          .querySelector("a")!
          .setAttribute(attribute, attribute === "href" ? "#changed" : "color:blue");
        return true;
      });
      root.focus();
      const target = new ContentEditableReviewTarget(root);
      const read = target.read();
      if (!read.ok) throw new Error("unreadable");
      expect(
        await target.apply({
          edits: [edit(0, 3, "teh", "the")],
          before: read.text,
          after: "the",
          signature: read.signature,
        }),
      ).toEqual({ status: "unverified" });
    }
  });

  test("model fingerprints without a verified bridge remain review-only", () => {
    const prose = createEditor("<p>x</p>");
    prose.className = "ProseMirror";
    expect(new ContentEditableReviewTarget(prose).capabilities).toEqual({
      apply: false,
      bulk: false,
    });
    const container = document.createElement("div");
    container.className = "ql-container";
    const quill = createEditor("<p>x</p>");
    quill.className = "ql-editor";
    container.append(quill);
    document.body.append(container);
    expect(new ContentEditableReviewTarget(quill).kind).toBe("quill");
  });

  test("a Quill without a reachable model (bundled Quill 2) writes through its beforeinput handling", async () => {
    const container = document.createElement("div");
    container.className = "ql-container";
    const quill = createEditor("<p>We saw teh cat.</p>");
    quill.className = "ql-editor";
    container.append(quill);
    document.body.append(container);
    const target = new ContentEditableReviewTarget(quill);
    expect(target.capabilities).toEqual({ apply: true, bulk: true });
    const snapshot = target.read();
    if (!snapshot.ok) throw new Error("Quill text was not read.");
    const request = {
      before: snapshot.text,
      after: "We saw the cat.",
      signature: snapshot.signature,
      edits: [{ start: 7, end: 10, original: "teh", replacement: "the" }],
    };
    // Nobody cancels the event: nothing changes.
    expect(await target.apply(request)).toEqual({ status: "rejected", reason: "host-refused" });
    expect(quill.textContent).toBe("We saw teh cat.");
    // The test DOM keeps no target ranges; a browser does.
    const NativeInputEvent = globalThis.InputEvent;
    globalThis.InputEvent = class extends NativeInputEvent {
      private readonly ranges: StaticRange[];
      constructor(type: string, init: InputEventInit = {}) {
        super(type, init);
        this.ranges = init.targetRanges ?? [];
      }
      override getTargetRanges() {
        return this.ranges;
      }
    };
    try {
      // Like Quill 2: apply the target range to the model, render it, cancel the event.
      quill.addEventListener("beforeinput", (event) => {
        const [staticRange] = event.getTargetRanges();
        const range = document.createRange();
        range.setStart(staticRange.startContainer, staticRange.startOffset);
        range.setEnd(staticRange.endContainer, staticRange.endOffset);
        range.deleteContents();
        range.insertNode(document.createTextNode(event.data ?? ""));
        quill.normalize();
        event.preventDefault();
      });
      expect((await target.apply(request)).status).toBe("applied");
    } finally {
      globalThis.InputEvent = NativeInputEvent;
    }
    expect(quill.textContent).toBe("We saw the cat.");
  });
});

describe("in-field review button", () => {
  const launcherButton = () =>
    document
      .querySelector("[data-fluenttyper-review-launcher]")
      ?.shadowRoot?.querySelector<HTMLButtonElement>("button") ?? null;
  const shown = () => {
    const button = launcherButton();
    return !!button && !button.hidden;
  };
  function sized<T extends HTMLElement>(
    element: T,
    rect = { left: 100, top: 50, width: 300, height: 120 },
  ) {
    element.getBoundingClientRect = () => new DOMRect(rect.left, rect.top, rect.width, rect.height);
    return element;
  }
  function launcher(overrides: Partial<ConstructorParameters<typeof ReviewLauncher>[1]> = {}) {
    const review = jest.fn();
    const instance = new ReviewLauncher(document, {
      isEnabled: () => true,
      canShowFor: () => true,
      reviewedElement: () => null,
      review,
      uiLanguage: () => "en",
      ...overrides,
    });
    return { instance, review };
  }
  const focusIn = (element: HTMLElement) => {
    element.focus();
    element.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true, composed: true }));
  };

  test("only multi-line editors the review can read get a button", () => {
    const area = document.createElement("textarea");
    const input = document.createElement("input");
    const locked = document.createElement("textarea");
    locked.readOnly = true;
    const rich = createEditor("<p>Some text</p>");
    const single = createEditor("<p>Some text</p>");
    single.setAttribute("aria-multiline", "false");
    document.body.append(area, input, locked);
    expect(launcherFieldFor(area)).toBe(area);
    expect(launcherFieldFor(input)).toBeNull();
    expect(launcherFieldFor(locked)).toBeNull();
    // (jsdom does not inherit isContentEditable to children; the e2e covers a caret inside.)
    expect(launcherFieldFor(rich)).toBe(rich);
    expect(launcherFieldFor(single)).toBeNull();
  });

  test("a Gutenberg editing-host canvas puts the button on the selected field only", () => {
    const canvas = createEditor('<p class="block-editor-rich-text__editable">Some text</p>');
    const field = canvas.querySelector("p")!;
    Object.defineProperty(field, "isContentEditable", { configurable: true, value: true });
    document.getSelection()!.removeAllRanges();
    expect(launcherFieldFor(canvas)).toBeNull();
    setCaret(field.firstChild!, 2);
    expect(launcherFieldFor(canvas)).toBe(field);
  });

  test("shows on the focused field with text, in its corner; clicking reviews that field", () => {
    const field = sized(textarea("We saw teh cat."));
    const other = sized(textarea("Another box."), { left: 100, top: 300, width: 300, height: 120 });
    const { instance, review } = launcher();
    try {
      focusIn(field);
      expect(shown()).toBe(true);
      // Bottom inline-end corner, inside the field: 100 + 300 - 6 - 24, 50 + 120 - 6 - 24.
      expect(launcherButton()!.style.left).toBe("370px");
      expect(launcherButton()!.style.top).toBe("140px");
      expect(launcherButton()!.getAttribute("aria-label")).toBe("Review this text (FluentTyper)");
      // The page's markup and layout are untouched: the button lives in its own host.
      expect(field.style.paddingRight).toBe("");

      launcherButton()!.click();
      expect(review).toHaveBeenCalledTimes(1);
      expect(review.mock.calls[0]?.[0]).toBe(field);
      expect(review.mock.calls[0]?.[0]).not.toBe(other);
    } finally {
      instance.dispose();
    }
    expect(document.querySelector("[data-fluenttyper-review-launcher]")).toBeNull();
  });

  test("follows a UI language change while the page stays open", () => {
    const field = sized(textarea("We saw teh cat."));
    let language = "en";
    const { instance } = launcher({ uiLanguage: () => language });
    focusIn(field);
    expect(launcherButton()!.getAttribute("aria-label")).toBe("Review this text (FluentTyper)");

    language = "de_DE";
    instance.refresh();

    expect(launcherButton()!.getAttribute("aria-label")).toBe("Diesen Text prüfen (FluentTyper)");
    instance.dispose();
  });

  test("a prefilled compact field shows on focus without a new line, clear of its text", () => {
    const field = sized(textarea("What asd asd"), { left: 100, top: 50, width: 300, height: 32 });
    field.focus();
    const { instance } = launcher();
    try {
      expect(shown()).toBe(true);
      expect(launcherButton()!.style.left).toBe("370px");
      expect(launcherButton()!.style.top).toBe("88px");
      expect(reviewLauncherSlot(field)).toEqual({ left: 370, top: 88, size: 24 });
      field.style.direction = "rtl";
      instance.refresh();
      expect(launcherButton()!.style.left).toBe("106px");
      expect(launcherButton()!.style.top).toBe("88px");
    } finally {
      instance.dispose();
    }
  });

  test.each([
    [0.5, "ltr", 211, 59],
    [0.5, "rtl", 107, 59],
    [2, "ltr", 634, 176],
    [2, "rtl", 110, 176],
  ] as const)(
    "field action slots scale client dimensions at %s in %s",
    (scale, direction, left, top) => {
      const field = sized(textarea("What asd asd"), {
        left: 100,
        top: 50,
        width: 300 * scale,
        height: 80 * scale,
      });
      field.style.direction = direction;
      for (const [name, value] of Object.entries({
        offsetWidth: 300,
        offsetHeight: 80,
        clientLeft: 2,
        clientTop: 2,
        clientWidth: 280,
        clientHeight: 76,
      }))
        Object.defineProperty(field, name, { configurable: true, value });
      expect(reviewLauncherSlot(field)).toEqual({ left, top, size: 24 });
    },
  );

  test("a compact field never puts the button over nearby controls or text", () => {
    const field = sized(textarea("What asd asd"), { left: 100, top: 50, width: 300, height: 32 });
    const control = document.createElement("button");
    const text = document.createElement("p");
    text.textContent = "Text below the field";
    document.body.append(control, text);
    const { instance } = launcher();
    try {
      withProperty(
        document,
        "elementsFromPoint",
        () => [control, document.body],
        () => {
          focusIn(field);
          expect(shown()).toBe(false);
          expect(reviewLauncherSlot(field)).toBeNull();
        },
      );
      withProperty(
        document,
        "elementsFromPoint",
        () => [text, document.body],
        () => {
          instance.refresh();
          expect(shown()).toBe(false);
        },
      );
      withProperty(
        document,
        "elementsFromPoint",
        () => [document.body],
        () => {
          instance.refresh();
          expect(shown()).toBe(true);
        },
      );
    } finally {
      instance.dispose();
    }
  });

  test("a prefilled compact shadow field shows on startup and avoids shadow controls", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = host.attachShadow({ mode: "open" });
    const field = sized(document.createElement("textarea"), {
      left: 100,
      top: 50,
      width: 300,
      height: 32,
    });
    field.value = "What asd asd";
    root.append(field);
    field.focus();
    withProperty(
      document,
      "elementsFromPoint",
      () => [host, document.body],
      () => {
        const { instance } = launcher();
        try {
          expect(shown()).toBe(true);
          const control = document.createElement("button");
          root.append(control);
          withProperty(
            root,
            "elementsFromPoint",
            () => [control],
            () => {
              instance.refresh();
              expect(shown()).toBe(false);
            },
          );
        } finally {
          instance.dispose();
        }
      },
    );
  });

  test("Enable and Review share one position and size, with no second icon during activation", async () => {
    const field = sized(textarea("What asd asd"), { left: 100, top: 50, width: 300, height: 32 });
    field.focus();
    const activate = jest.fn();
    const manual = new ManualAttachUiManager({ iconUrl: "/icon/icon16.png", onActivate: activate });
    const { instance } = launcher({ canShowFor: (element) => !manual.has(element) });
    try {
      const position = { left: launcherButton()!.style.left, top: launcherButton()!.style.top };
      const background = launcherButton()!.style.backgroundColor;
      manual.ensureForElement(field);
      const enable = document.querySelector<HTMLButtonElement>(".ft-manual-attach-button")!;
      expect(shown()).toBe(false);
      expect(enable.parentElement!.style.left).toBe(position.left);
      expect(enable.parentElement!.style.top).toBe(position.top);
      expect(enable.style.width).toBe(launcherButton()!.style.width);
      expect(enable.style.backgroundColor).toBe(background);
      expect(field.style.paddingRight).toBe("");
      enable.click();
      expect(activate).toHaveBeenCalledWith(field);
      expect(shown()).toBe(false);
      await until(() => shown());
      expect(document.querySelector(".ft-manual-attach-button")).toBeNull();
      expect(launcherButton()!.style.left).toBe(position.left);
      expect(launcherButton()!.style.top).toBe(position.top);
    } finally {
      manual.removeAll();
      instance.dispose();
    }
  });

  test("field actions respect forced colors and reduced motion", () => {
    const button = document.createElement("button");
    withProperty(
      document.defaultView!,
      "matchMedia",
      () => ({ matches: true }),
      () => {
        styleFieldActionButton(button, "dark", "success");
        expect(button.style.backgroundColor.toLowerCase()).toBe("buttonface");
        expect(button.style.color.toLowerCase()).toBe("buttontext");
        expect(button.style.borderColor.toLowerCase()).toBe("buttontext");
        expect(button.style.transition).toBe("none");
      },
    );
  });

  test.each(["video", "iframe", "object", "canvas", "img", "svg", "embed", "audio"])(
    "compact actions avoid non-text %s surfaces",
    (tag) => {
      const field = sized(textarea("What asd asd"), { left: 100, top: 50, width: 300, height: 32 });
      const surface = document.createElement(tag);
      document.body.append(surface);
      withProperty(
        document,
        "elementsFromPoint",
        () => [surface],
        () => {
          expect(fieldActionSlot(field)).toBeNull();
        },
      );
    },
  );

  test("compact actions avoid controls in adjacent nested shadow roots", () => {
    const field = sized(textarea("What asd asd"), { left: 100, top: 50, width: 300, height: 32 });
    const host = document.createElement("div");
    document.body.append(host);
    const root = host.attachShadow({ mode: "open" });
    const nested = document.createElement("div");
    root.append(nested);
    const nestedRoot = nested.attachShadow({ mode: "open" });
    const button = document.createElement("button");
    button.textContent = "Page action";
    nestedRoot.append(button);
    withProperty(
      document,
      "elementsFromPoint",
      () => [host],
      () => {
        withProperty(
          root,
          "elementsFromPoint",
          () => [nested, host],
          () => {
            withProperty(
              nestedRoot,
              "elementsFromPoint",
              () => [button, nested, host],
              () => {
                expect(fieldActionSlot(field)).toBeNull();
              },
            );
          },
        );
      },
    );
  });

  test("painted visibility falls back to inherited CSS visibility", () => {
    const field = sized(textarea("What asd asd"));
    const parent = document.createElement("div");
    field.before(parent);
    parent.append(field);
    withProperty(field, "checkVisibility", undefined, () => {
      parent.style.visibility = "hidden";
      expect(fieldActionSlot(field)).toBeNull();
      parent.style.visibility = "visible";
      expect(fieldActionSlot(field)).not.toBeNull();
    });
  });

  test.each(["Enable", "Review"])(
    "%s follows CSS-only painted visibility without a layout change",
    async (action) => {
      const field = sized(textarea("What asd asd"));
      let painted = true;
      Object.defineProperty(field, "checkVisibility", { value: () => painted });
      const manual = new ManualAttachUiManager({
        iconUrl: "/icon/icon16.png",
        onActivate: jest.fn(),
      });
      const instance = action === "Review" ? launcher().instance : null;
      try {
        if (!instance) {
          withProperty(HTMLElement.prototype, "showPopover", undefined, () =>
            manual.ensureForElement(field),
          );
        }
        const container = instance
          ? launcherButton()!
          : document.querySelector<HTMLElement>(".ft-manual-attach")!;
        await new Promise<void>((resolve) =>
          window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())),
        );
        expect(container.hidden).toBe(false);
        painted = false;
        await until(() => container.hidden === true);
        painted = true;
        await until(() => !container.hidden);
      } finally {
        manual.removeAll();
        instance?.dispose();
      }
    },
  );

  test.each(["Enable textarea", "Enable input", "Review"])(
    "%s follows live media preferences and removes its listeners",
    async (action) => {
      const view = document.defaultView!;
      const previous = Object.getOwnPropertyDescriptor(view, "matchMedia");
      const media = new Map<
        string,
        {
          matches: boolean;
          listeners: Set<() => void>;
          addEventListener: (name: string, listener: () => void) => void;
          removeEventListener: (name: string, listener: () => void) => void;
        }
      >();
      Object.defineProperty(view, "matchMedia", {
        configurable: true,
        value: (query: string) => {
          if (!media.has(query)) {
            const listeners = new Set<() => void>();
            media.set(query, {
              matches: false,
              listeners,
              addEventListener: (_name, listener) => {
                listeners.add(listener);
              },
              removeEventListener: (_name, listener) => {
                listeners.delete(listener);
              },
            });
          }
          return media.get(query)!;
        },
      });
      const bodyBackground = document.body.style.backgroundColor;
      const rootBackground = document.documentElement.style.backgroundColor;
      document.body.style.backgroundColor = "transparent";
      document.documentElement.style.backgroundColor = "transparent";
      const field =
        action === "Enable input" ? document.createElement("input") : textarea("What asd asd");
      if (!field.isConnected) document.body.append(field);
      field.style.backgroundColor = "transparent";
      sized(field);
      const manual = new ManualAttachUiManager({
        iconUrl: "/icon/icon16.png",
        onActivate: jest.fn(),
      });
      const instance = action === "Review" ? launcher().instance : null;
      try {
        if (!instance) manual.ensureForElement(field);
        const button = instance
          ? launcherButton()!
          : document.querySelector<HTMLButtonElement>(".ft-manual-attach-button")!;
        await new Promise<void>((resolve) =>
          view.requestAnimationFrame(() => view.requestAnimationFrame(() => resolve())),
        );
        const initialBackground = button.style.backgroundColor;
        const change = (feature: string, matches: boolean) => {
          const query = [...media.entries()].find(([name]) => name.includes(feature))![1];
          query.matches = matches;
          for (const listener of query.listeners) listener();
        };
        change("forced-colors", true);
        change("prefers-reduced-motion", true);
        await until(
          () =>
            button.style.backgroundColor.toLowerCase() === "buttonface" &&
            button.style.transition === "none",
        );
        expect(button.style.getPropertyValue("--ft-field-action-transition")).toBe("none");
        if (!instance)
          expect(
            [...button.children].every(
              (child) =>
                (child as HTMLElement).style.transition === "var(--ft-field-action-transition)",
            ),
          ).toBe(true);
        change("forced-colors", false);
        change("prefers-reduced-motion", false);
        change("prefers-color-scheme", true);
        await until(
          () =>
            button.style.backgroundColor !== initialBackground &&
            button.style.backgroundColor.toLowerCase() !== "buttonface",
        );
        change("prefers-color-scheme", false);
        await until(() => button.style.backgroundColor === initialBackground);
        manual.removeAll();
        instance?.dispose();
        expect([...media.values()].every((query) => query.listeners.size === 0)).toBe(true);
      } finally {
        manual.removeAll();
        instance?.dispose();
        document.body.style.backgroundColor = bodyBackground;
        document.documentElement.style.backgroundColor = rootBackground;
        if (previous) Object.defineProperty(view, "matchMedia", previous);
        else Reflect.deleteProperty(view, "matchMedia");
      }
    },
  );

  test("Enable follows nested scroll and viewport resize, hides offscreen, and stops after removal", async () => {
    const wrapper = document.createElement("div");
    const field = sized(textarea("What asd asd"), { left: 100, top: 150, width: 300, height: 32 });
    document.body.append(wrapper);
    wrapper.append(field);
    const manual = new ManualAttachUiManager({
      iconUrl: "/icon/icon16.png",
      onActivate: jest.fn(),
    });
    try {
      manual.ensureForElement(field);
      const container = document.querySelector<HTMLElement>(".ft-manual-attach")!;
      expect(container.style.top).toBe("188px");
      sized(field, { left: 100, top: 50, width: 300, height: 32 });
      wrapper.dispatchEvent(new Event("scroll"));
      await until(() => container.style.top === "88px");
      sized(field, { left: 100, top: -100, width: 300, height: 32 });
      window.dispatchEvent(new Event("scroll"));
      await until(() => container.hidden === true);
      sized(field, { left: 200, top: 60, width: 300, height: 32 });
      window.dispatchEvent(new Event("resize"));
      await until(() => !container.hidden && container.style.left === "470px");
      // Queue an update, then remove the field action before that frame runs.
      window.dispatchEvent(new Event("resize"));
      manual.removeAll();
      const requestFrame = jest.spyOn(window, "requestAnimationFrame");
      try {
        window.dispatchEvent(new Event("scroll"));
        window.dispatchEvent(new Event("resize"));
        expect(requestFrame).not.toHaveBeenCalled();
      } finally {
        requestFrame.mockRestore();
      }
      expect(container.isConnected).toBe(false);
    } finally {
      manual.removeAll();
    }
  });

  test.each(["missing", "throws"])(
    "Enable escapes a transformed parent when Popover API %s",
    (failure) => {
      const wrapper = document.createElement("div");
      wrapper.style.cssText = "transform:translateZ(0);overflow:hidden;";
      const field = sized(textarea("What asd asd"), { left: 100, top: 50, width: 300, height: 32 });
      wrapper.append(field);
      document.body.append(wrapper);
      withProperty(
        HTMLElement.prototype,
        "showPopover",
        failure === "missing"
          ? undefined
          : () => {
              throw new Error("Popover refused");
            },
        () => {
          const manual = new ManualAttachUiManager({
            iconUrl: "/icon/icon16.png",
            onActivate: jest.fn(),
          });
          try {
            manual.ensureForElement(field);
            const container = document.querySelector<HTMLElement>(".ft-manual-attach")!;
            expect(container.parentElement).toBe(document.documentElement);
            expect(container.style.position).toBe("fixed");
            expect(container.style.left).toBe("370px");
            expect(container.style.top).toBe("88px");
            expect(wrapper.style.position).toBe("");
            expect(container.hasAttribute("popover")).toBe(false);
          } finally {
            manual.removeAll();
          }
        },
      );
    },
  );

  test.each([
    [48, 80, "ltr"],
    [96, 80, "ltr"],
    [48, 80, "rtl"],
    [48, 32, "ltr"],
  ] as const)(
    "Enable remains reachable at %s px wide, %s px high, %s",
    (width, height, direction) => {
      const field = sized(textarea("What asd asd"), { left: 100, top: 50, width, height });
      field.style.direction = direction;
      field.autocomplete = "street-address";
      const onActivate = jest.fn();
      const manual = new ManualAttachUiManager({ iconUrl: "/icon/icon16.png", onActivate });
      try {
        manual.ensureForElement(field);
        const container = document.querySelector<HTMLElement>(".ft-manual-attach")!;
        const button = container.querySelector<HTMLButtonElement>("button")!;
        expect(container.hidden).toBe(false);
        expect(Number.parseFloat(container.style.left)).toBeGreaterThanOrEqual(100);
        expect(Number.parseFloat(container.style.left) + FIELD_ACTION_SIZE_PX).toBeLessThanOrEqual(
          100 + width,
        );
        button.click();
        expect(onActivate).toHaveBeenCalledWith(field);
      } finally {
        manual.removeAll();
      }
    },
  );

  test("field actions share one frame and suspend outside the visible area", () => {
    let intersect: IntersectionObserverCallback = () => {};
    const observe = jest.fn();
    const unobserve = jest.fn();
    const disconnect = jest.fn();
    const constructors = jest.fn();
    class VisibilityObserver {
      constructor(callback: IntersectionObserverCallback) {
        constructors();
        intersect = callback;
      }
      observe = observe;
      unobserve = unobserve;
      disconnect = disconnect;
    }
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    const stops: (() => void)[] = [];
    const reads = Array.from({ length: 40 }, () => {
      const field = sized(textarea("What asd asd"));
      return { field, read: jest.spyOn(field, "getBoundingClientRect"), update: jest.fn() };
    });
    const visibility = (visible: boolean) => {
      intersect(
        reads.slice(0, 2).map(({ field }) => ({
          target: field,
          isIntersecting: visible,
          boundingClientRect: new window.DOMRect(),
          intersectionRect: new window.DOMRect(),
          intersectionRatio: visible ? 1 : 0,
          rootBounds: null,
          time: 0,
        })),
        {} as IntersectionObserver,
      );
    };
    withProperty(globalThis, "IntersectionObserver", VisibilityObserver, () => {
      withProperty(
        window,
        "requestAnimationFrame",
        (callback: FrameRequestCallback) => {
          frames.set(++nextFrame, callback);
          return nextFrame;
        },
        () => {
          withProperty(
            window,
            "cancelAnimationFrame",
            (id: number) => frames.delete(id),
            () => {
              try {
                for (const { field, update } of reads)
                  stops.push(trackFieldActionLayout(field, update));
                expect(constructors).toHaveBeenCalledTimes(1);
                expect(observe).toHaveBeenCalledTimes(40);
                expect(frames.size).toBe(0);
                visibility(true);
                expect(frames.size).toBe(1);
                for (let count = 0; count < 3; count++) {
                  const [id, callback] = [...frames][0];
                  frames.delete(id);
                  callback(0);
                  expect(frames.size).toBe(1);
                }
                expect(reads.slice(2).every(({ read }) => read.mock.calls.length === 0)).toBe(true);
                expect(
                  reads.slice(0, 2).every(({ update }) => update.mock.calls.length === 1),
                ).toBe(true);
                visibility(false);
                expect(frames.size).toBe(0);
                visibility(true);
                expect(frames.size).toBe(1);
                expect(
                  reads.slice(0, 2).every(({ update }) => update.mock.calls.length === 3),
                ).toBe(true);
              } finally {
                for (const stop of stops) stop();
                for (const { read } of reads) read.mockRestore();
              }
              expect(frames.size).toBe(0);
              expect(unobserve).toHaveBeenCalledTimes(40);
              expect(disconnect).toHaveBeenCalledTimes(1);
            },
          );
        },
      );
    });
  });

  test.each(["Enable", "Review"])(
    "%s hides outside the visible area and returns without a layout change",
    (action) => {
      let intersect: IntersectionObserverCallback = () => {};
      class VisibilityObserver {
        constructor(callback: IntersectionObserverCallback) {
          intersect = callback;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
      const field = sized(textarea("What asd asd"));
      const manual = new ManualAttachUiManager({
        iconUrl: "/icon/icon16.png",
        onActivate: jest.fn(),
      });
      let instance: ReviewLauncher | null = null;
      withProperty(globalThis, "IntersectionObserver", VisibilityObserver, () => {
        try {
          if (action === "Enable") manual.ensureForElement(field);
          else instance = launcher().instance;
          const container =
            action === "Enable"
              ? document.querySelector<HTMLElement>(".ft-manual-attach")!
              : launcherButton()!;
          const visibility = (visible: boolean) =>
            intersect(
              [
                {
                  target: field,
                  isIntersecting: visible,
                  boundingClientRect: new window.DOMRect(),
                  intersectionRect: new window.DOMRect(),
                  intersectionRatio: visible ? 1 : 0,
                  rootBounds: null,
                  time: 0,
                },
              ],
              {} as IntersectionObserver,
            );
          expect(container.hidden).toBe(true);
          visibility(true);
          expect(container.hidden).toBe(false);
          visibility(false);
          expect(container.hidden).toBe(true);
          visibility(true);
          expect(container.hidden).toBe(false);
        } finally {
          manual.removeAll();
          instance?.dispose();
        }
      });
    },
  );

  test.each([
    [0.5, "missing"],
    [2, "missing"],
    [0.5, "throws"],
    [2, "throws"],
  ] as const)("Enable maps a modal fallback at scale %s when Popover API %s", (scale, failure) => {
    const dialog = document.createElement("dialog");
    dialog.open = true;
    dialog.style.cssText = `position:fixed;transform:scale(${scale});`;
    document.body.append(dialog);
    sized(dialog, { left: 200, top: 100, width: 400 * scale, height: 200 * scale });
    Object.defineProperties(dialog, {
      offsetWidth: { value: 400 },
      offsetHeight: { value: 200 },
      clientLeft: { value: 2 },
      clientTop: { value: 2 },
      scrollLeft: { value: 10 },
      scrollTop: { value: 20 },
    });
    const matches = dialog.matches.bind(dialog);
    Object.defineProperty(dialog, "matches", {
      value: (selector: string) => selector === ":modal" || matches(selector),
    });
    const field = sized(textarea("What asd asd"), {
      left: 250,
      top: 150,
      width: 300 * scale,
      height: 80 * scale,
    });
    dialog.append(field);
    const manual = new ManualAttachUiManager({
      iconUrl: "/icon/icon16.png",
      onActivate: jest.fn(),
    });
    withProperty(
      HTMLElement.prototype,
      "showPopover",
      failure === "missing"
        ? undefined
        : () => {
            throw new Error("Popover refused");
          },
      () => {
        try {
          manual.ensureForElement(field);
          const container = dialog.querySelector<HTMLElement>(".ft-manual-attach")!;
          const slot = fieldActionSlot(field)!;
          expect(container.style.position).toBe("absolute");
          expect(
            Number.parseFloat(container.style.left) * scale + 200 + (2 - 10) * scale,
          ).toBeCloseTo(slot.left, 0);
          expect(
            Number.parseFloat(container.style.top) * scale + 100 + (2 - 20) * scale,
          ).toBeCloseTo(slot.top, 0);
          expect(container.style.transform).toBe(`scale(${1 / scale})`);
        } finally {
          manual.removeAll();
        }
        expect(dialog.style.position).toBe("fixed");
      },
    );
  });

  test("Enable follows field resize and disconnects its observer on removal", async () => {
    let resize = () => {};
    const observe = jest.fn();
    const disconnect = jest.fn();
    class FieldResizeObserver {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe = observe;
      disconnect = disconnect;
    }
    const field = sized(textarea("What asd asd"), { left: 100, top: 50, width: 300, height: 32 });
    const manual = new ManualAttachUiManager({
      iconUrl: "/icon/icon16.png",
      onActivate: jest.fn(),
    });
    try {
      withProperty(globalThis, "ResizeObserver", FieldResizeObserver, () => {
        manual.ensureForElement(field);
      });
      const container = document.querySelector<HTMLElement>(".ft-manual-attach")!;
      expect(observe).toHaveBeenCalledWith(field);
      expect(container.style.top).toBe("88px");
      sized(field, { left: 100, top: 50, width: 300, height: 80 });
      resize();
      await until(() => container.style.top === "100px");
      manual.removeAll();
      expect(disconnect).toHaveBeenCalledTimes(1);
    } finally {
      manual.removeAll();
    }
  });

  test.each(["Enable", "Review"])(
    "%s follows field movement without a scroll or resize event",
    async (action) => {
      const field = sized(textarea("What asd asd"), { left: 100, top: 50, width: 300, height: 80 });
      const manual = new ManualAttachUiManager({
        iconUrl: "/icon/icon16.png",
        onActivate: jest.fn(),
      });
      const instance = action === "Review" ? launcher().instance : null;
      try {
        if (action === "Enable") manual.ensureForElement(field);
        const container =
          action === "Enable"
            ? document.querySelector<HTMLElement>(".ft-manual-attach")!
            : launcherButton()!;
        expect(container.style.top).toBe("100px");
        sized(field, { left: 100, top: 90, width: 300, height: 80 });
        await until(() => container.style.top === "140px");
        sized(field, { left: 160, top: 90, width: 300, height: 80 });
        await until(() => container.style.left === "430px");
        const mutations: MutationRecord[] = [];
        const observer = new MutationObserver((records) => mutations.push(...records));
        observer.observe(container, { attributes: true });
        try {
          await new Promise<void>((resolve) =>
            window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())),
          );
          expect(mutations).toHaveLength(0);
        } finally {
          observer.disconnect();
        }
      } finally {
        manual.removeAll();
        instance?.dispose();
      }
    },
  );

  test("visible while typing; hidden without text, during its review, and when turned off", () => {
    const field = sized(textarea(""));
    let reviewed: HTMLElement | null = null;
    let enabled = true;
    const { instance } = launcher({
      reviewedElement: () => reviewed,
      isEnabled: () => enabled,
    });
    focusIn(field);
    expect(shown()).toBe(false);

    field.value = "Now some text";
    field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    // Review is available as soon as the field contains text.
    expect(shown()).toBe(true);
    field.value += " while typing";
    field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    expect(shown()).toBe(true);

    field.value = "  ";
    field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    expect(shown()).toBe(false);
    field.value = "Now some text";
    field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    expect(shown()).toBe(true);

    reviewed = field;
    instance.refresh();
    expect(shown()).toBe(false);
    // A Gutenberg review shows the canvas that contains the focused field.
    reviewed = field.parentElement;
    instance.refresh();
    expect(shown()).toBe(false);
    reviewed = null;
    enabled = false;
    instance.refresh();
    expect(shown()).toBe(false);
    enabled = true;
    instance.refresh();
    expect(shown()).toBe(true);

    // Leaving the field hides it; too small a field never gets one.
    field.blur();
    field.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true, composed: true }));
    expect(shown()).toBe(false);
    const tiny = sized(textarea("Some text here"), { left: 0, top: 0, width: 80, height: 20 });
    focusIn(tiny);
    expect(shown()).toBe(false);
    instance.dispose();
  });

  test("an editable body (TinyMCE, CKEditor 4 frames) never holds the button", () => {
    const body = document.body;
    body.innerHTML = "<p>Hello there, this is my blog post.</p>";
    body.setAttribute("contenteditable", "true");
    Object.defineProperty(body, "isContentEditable", { configurable: true, value: true });
    sized(body);
    const { instance, review } = launcher();
    try {
      focusIn(body);
      expect(shown()).toBe(true);
      // The user's saved content is the body's: nothing of FluentTyper's is in it.
      expect(body.innerHTML).not.toContain("data-fluenttyper-review-launcher");
      expect(
        document.documentElement.querySelector(":scope > [data-fluenttyper-review-launcher]"),
      ).not.toBeNull();
      launcherButton()!.click();
      expect(review).toHaveBeenCalledWith(body);

      // A modal dialog that is itself part of the editable content is no place for it either.
      const dialog = document.createElement("dialog");
      dialog.setAttribute("open", "");
      const field = document.createElement("textarea");
      field.value = "In a dialog with some text.";
      dialog.append(field);
      body.append(dialog);
      Object.defineProperty(dialog, "isContentEditable", { configurable: true, value: true });
      const matches = dialog.matches.bind(dialog);
      jest
        .spyOn(dialog, "matches")
        .mockImplementation(
          ((selector: string) => selector === ":modal" || matches(selector)) as Element["matches"],
        );
      sized(field);
      focusIn(field);
      expect(shown()).toBe(true);
      expect(body.innerHTML).not.toContain("data-fluenttyper-review-launcher");
    } finally {
      instance.dispose();
    }
  });

  test("one icon per field: the enable icon wins until FluentTyper is on there", () => {
    const field = sized(textarea("Some text here"));
    let awaitingEnable = true;
    const { instance } = launcher({ canShowFor: () => !awaitingEnable });
    focusIn(field);
    expect(shown()).toBe(false);
    awaitingEnable = false;
    instance.refresh();
    expect(shown()).toBe(true);
    instance.dispose();
  });
});

describe("review controller lifecycle", () => {
  function controller(uiLanguage = () => "en", suggestionsOpen = () => false) {
    const suspend = jest.fn();
    const resume = jest.fn();
    const onActiveChange = jest.fn();
    const review = createReviewController({
      createEngine: () => new LocalReviewEngine(undefined, async (lang) => explanationTable(lang)),
      suspend,
      resume,
      suggestionsOpen,
      onActiveChange,
      uiLanguage,
    });
    return { review, suspend, resume, onActiveChange };
  }

  const root = () => document.querySelector("[data-fluenttyper-review]")?.shadowRoot ?? null;

  test("an open notice switches to a new UI language", () => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    let language = "en";
    const { review } = controller(() => language);
    review.invoke();
    expect(root()!.querySelector(".status")?.textContent).toBe(
      "Click into a text field, then start the review.",
    );

    language = "de_DE";
    review.handleOptionsChanged();

    expect(root()!.querySelector(".status")?.textContent).toBe(
      "Klicken Sie in ein Textfeld und starten Sie dann die Prüfung.",
    );
    expect(document.querySelectorAll("[data-fluenttyper-review]")).toHaveLength(1);
    review.dispose();
  });

  test("a watched field keeps its panel hidden when the UI language changes", async () => {
    const field = textarea("We saw teh cat.");
    let language = "en";
    const { review } = controller(() => language);
    review.watch(field);
    const panel = () => root()?.querySelector<HTMLElement>(".panel");
    await until(() => panel()?.hidden === true, 2000);

    language = "de_DE";
    review.handleOptionsChanged();

    await until(() => root()?.querySelector("h2")?.textContent === "Prüfung", 2000);
    expect(panel()!.hidden).toBe(true);
    review.dispose();
    field.remove();
  });

  test("dispose ends a watch that has not started yet", async () => {
    const field = textarea("We saw teh cat.");
    const { review } = controller(() => "en");
    review.watch(field);
    review.dispose();
    // Past the watch delay (300 ms): nothing starts.
    await Bun.sleep(400);
    expect(root()).toBeNull();
    field.remove();
  });

  test("an open review switches to a new UI language, keeping its findings", async () => {
    const field = textarea("We saw teh cat.");
    let language = "en";
    const { review } = controller(() => language);
    review.invoke();
    await until(() => root()?.querySelector(".status")?.textContent === "Issues: 1");
    expect(root()!.querySelector("h2")?.textContent).toBe("Review");
    // A finding's card is open when the language changes.
    root()!.querySelector<HTMLElement>(".item")!.click();
    expect(root()!.querySelector<HTMLElement>(".card")!.hidden).toBe(false);
    const explanation = () => root()!.querySelector(".card p")?.textContent;
    const key = "review_msg_typo" as const;
    expect(explanation()).toBe(reviewExplanation(key, "en"));

    language = "de_DE";
    review.handleOptionsChanged();

    // The explanations come from the engine first; then the panel is rebuilt at once.
    await until(() => root()!.querySelector("h2")?.textContent === "Prüfung");
    expect(root()!.querySelector(".item .change")?.textContent).toBe("teh \u2192 the");
    // The card is still open, now in German, explanation included.
    expect(root()!.querySelector<HTMLElement>(".card")!.hidden).toBe(false);
    expect(explanation()).toBe(reviewExplanation(key, "de"));
    expect(explanation()).not.toBe(reviewExplanation(key, "en"));
    expect(document.querySelectorAll("[data-fluenttyper-review]")).toHaveLength(1);
    review.close();
    expect(field.value).toBe("We saw teh cat.");
  });

  test("invoke reads only, shows results, and Escape restores everything", async () => {
    const field = textarea("We saw teh cat.");
    const { review, suspend } = controller();
    review.invoke();
    expect(field.value).toBe("We saw teh cat.");
    // Suggestions keep working while a review is open.
    expect(suspend).not.toHaveBeenCalled();
    await until(() => root()?.querySelector(".status")?.textContent === "Issues: 1");
    expect(root()!.querySelector(".item .change")?.textContent).toBe("teh \u2192 the");
    // No CSS Custom Highlight API here: the overlay path is used and nothing is registered.
    expect((globalThis as { CSS?: { highlights?: unknown } }).CSS?.highlights).toBeUndefined();

    field.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(review.reviewedElement).toBeNull();
    expect(root()).toBeNull();
    // Listeners are gone: edits after closing are not observed.
    field.value = "changed";
    field.dispatchEvent(new Event("input"));
    expect(field.value).toBe("changed");
  });

  test("Escape closes an open suggestion popup first, not the review", async () => {
    const field = textarea("We saw teh cat.");
    let popup = true;
    const { review } = controller(undefined, () => popup);
    review.invoke();
    await until(() => root()?.querySelector(".status")?.textContent === "Issues: 1");
    const escape = () =>
      field.dispatchEvent(
        new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    expect(escape()).toBe(true);
    expect(review.reviewedElement).not.toBeNull();
    popup = false;
    expect(escape()).toBe(false);
    expect(review.reviewedElement).toBeNull();
  });

  test("suggestions pause only while a fix is written", async () => {
    setExecCommand(textControlInsert);
    const field = textarea("We saw teh cat.");
    const { review, suspend, resume } = controller();
    review.invoke();
    await until(() => root()?.querySelector(".status")?.textContent === "Issues: 1");
    expect(suspend).not.toHaveBeenCalled();
    root()!.querySelector<HTMLElement>(".item")!.click();
    root()!.querySelector<HTMLElement>(".card [data-action=apply]")!.click();
    expect(suspend).toHaveBeenCalledWith(field);
    expect(resume).not.toHaveBeenCalled();
    await until(() => resume.mock.calls.length === 1);
    expect(resume).toHaveBeenCalledWith(field);
    review.close();
  });

  test("a review opened during an IME composition writes nothing until the composition ends", async () => {
    // As the content runtime does from its start.
    for (const type of ["compositionstart", "compositionend"])
      document.addEventListener(type, recordComposition, true);
    try {
      setExecCommand(textControlInsert);
      const field = textarea("We saw teh cat.");
      field.dispatchEvent(new Event("compositionstart", { bubbles: true }));
      const { review } = controller();
      review.invoke();
      await until(
        () => root()?.querySelector(".status")?.textContent === "Paused while you compose text.",
      );
      expect(root()!.querySelector(".card [data-action=apply]")).toBeNull();
      expect(field.value).toBe("We saw teh cat.");

      field.dispatchEvent(new Event("compositionend", { bubbles: true }));
      await until(() => root()?.querySelector(".status")?.textContent === "Issues: 1");
      root()!.querySelector<HTMLElement>(".item")!.click();
      root()!.querySelector<HTMLElement>(".card [data-action=apply]")!.click();
      await until(() => field.value === "We saw the cat.");
      review.close();
    } finally {
      for (const type of ["compositionstart", "compositionend"])
        document.removeEventListener(type, recordComposition, true);
    }
  });

  test("a review opened during an IME composition in a Notion block reads again when it ends", async () => {
    // Notion keeps focus on its page root: the composition events fire there, not on the leaf.
    for (const type of ["compositionstart", "compositionend"])
      document.addEventListener(type, recordComposition, true);
    const page = document.createElement("div");
    try {
      page.contentEditable = "true";
      page.tabIndex = 0;
      page.setAttribute("data-content-editable-root", "true");
      Object.defineProperty(page, "isContentEditable", { value: true });
      const content = page.appendChild(document.createElement("div"));
      content.className = "notion-page-content";
      const leaf = content.appendChild(document.createElement("div"));
      leaf.contentEditable = "true";
      leaf.setAttribute("data-content-editable-leaf", "true");
      Object.defineProperty(leaf, "isContentEditable", { value: true });
      leaf.textContent = "We saw teh cat.";
      document.body.append(page);
      page.focus();
      setCaret(leaf.firstChild!, 3);
      page.dispatchEvent(new Event("compositionstart", { bubbles: true }));
      const { review } = controller();
      review.invoke();
      expect(review.reviewedElement).toBe(leaf);
      await until(
        () => root()?.querySelector(".status")?.textContent === "Paused while you compose text.",
      );
      expect(root()!.querySelector(".card [data-action=apply]")).toBeNull();

      page.dispatchEvent(new Event("compositionend", { bubbles: true }));
      await until(() => root()?.querySelector(".status")?.textContent === "Issues: 1");
      review.close();
    } finally {
      page.remove();
      for (const type of ["compositionstart", "compositionend"])
        document.removeEventListener(type, recordComposition, true);
    }
  });

  test("closing a review in the middle of a write resumes suggestions", async () => {
    const field = textarea("We saw teh cat.");
    const { review, suspend, resume } = controller();
    review.invoke();
    await until(() => root()?.querySelector(".status")?.textContent === "Issues: 1");
    root()!.querySelector<HTMLElement>(".item")!.click();
    root()!.querySelector<HTMLElement>(".card [data-action=apply]")!.click();
    expect(suspend).toHaveBeenCalledWith(field);
    review.close();
    expect(resume).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledWith(field);
  });

  test("editing invalidates at once; results come back after the pause", async () => {
    const field = textarea("We saw teh cat.");
    const { review } = controller();
    review.invoke();
    await until(() => root()?.querySelector(".status")?.textContent === "Issues: 1");
    field.value = "We saw teh cat and teh dog.";
    field.dispatchEvent(new Event("input"));
    expect(root()!.querySelector(".status")?.textContent).toBe("Text changed. Updating\u2026");
    expect(root()!.querySelectorAll(".item")).toHaveLength(0);
    await until(() => root()?.querySelector(".status")?.textContent === "Issues: 2");
    review.close();
  });

  test("invoking again on the same editor focuses the panel instead of restarting", async () => {
    textarea("teh");
    const { review, onActiveChange } = controller();
    review.invoke();
    review.invoke();
    expect(onActiveChange).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll("[data-fluenttyper-review]")).toHaveLength(1);
    review.close();
  });

  test("invoking again after the selection was lost starts a new review", async () => {
    const field = textarea("Outside teh. Inside teh.");
    field.setSelectionRange(13, 24);
    const { review, onActiveChange } = controller();
    review.invoke();
    const status = () => root()?.querySelector(".status")?.textContent;
    await until(() => status() === "Issues: 1");
    // Back in the field, typing at the selection's edge: it cannot be followed any more.
    field.focus();
    field.value = "Outside teh. Inside teh.!";
    field.dispatchEvent(new Event("input"));
    await until(() => status() !== "Issues: 1" && status() !== "Text changed. Updating…");
    const stale = status();
    // The shortcut again reviews the field anew instead of focusing a dead panel.
    field.setSelectionRange(0, 0);
    review.invoke();
    // Closed once, then opened again.
    expect(onActiveChange).toHaveBeenCalledTimes(3);
    await until(() => status() === "Issues: 2");
    expect(stale).not.toBe(status());
    review.close();
  });

  test("an unsupported target explains itself instead of scanning", () => {
    const input = document.createElement("input");
    input.type = "password";
    document.body.append(input);
    input.focus();
    const { review, suspend } = controller();
    review.invoke();
    expect(suspend).not.toHaveBeenCalled();
    expect(root()?.querySelector(".status")?.textContent).toContain("excluded from review");
    review.dispose();
    expect(root()).toBeNull();
  });

  test("a notice in a modal dialog opens inside the dialog, where its close button works", () => {
    // Outside a modal dialog everything is inert: a notice there could not be closed.
    const dialog = document.createElement("dialog");
    dialog.setAttribute("open", "");
    const matches = dialog.matches.bind(dialog);
    jest
      .spyOn(dialog, "matches")
      .mockImplementation(
        ((selector: string) => selector === ":modal" || matches(selector)) as Element["matches"],
      );
    const input = document.createElement("input");
    input.type = "password";
    dialog.append(input);
    document.body.append(dialog);
    input.focus();
    const { review } = controller();
    review.invoke();
    const host = document.querySelector("[data-fluenttyper-review]");
    expect(host?.parentElement).toBe(dialog);
    expect(root()?.querySelector(".status")?.textContent).toContain("excluded from review");
    root()!.querySelector<HTMLElement>("[data-action=close]")!.click();
    expect(root()).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  test("only FluentTyper's own highlight names are ever touched", () => {
    const names = Object.values(REVIEW_HIGHLIGHT_NAMES);
    expect(names.every((name) => name.startsWith("fluenttyper-review-"))).toBe(true);
    // The page stylesheet styles exactly these names.
    const css = fs.readFileSync(
      path.resolve(import.meta.dir, "../public/suggestions/suggestions.css"),
      "utf8",
    );
    for (const name of names) expect(css).toContain(`::highlight(${name})`);
  });
});

describe("adversarial review regressions", () => {
  const hosts = () => document.querySelectorAll("[data-fluenttyper-review]");

  test("a text-control fix is refused when focus cannot move to the field", async () => {
    setExecCommand(textControlInsert);
    const field = textarea("teh cat");
    const other = createEditor("<p>Other editor text.</p>");
    other.tabIndex = 0;
    const target = new TextControlReviewTarget(field);
    // The page keeps focus elsewhere (a hidden field cannot take it either).
    jest.spyOn(field, "focus").mockImplementation(() => other.focus());
    other.focus();
    expect(
      await target.apply({ edits: [edit(1, 3, "eh", "he")], before: "teh cat", after: "the cat" }),
    ).toEqual({ status: "stale" });
    expect(field.value).toBe("teh cat");
    expect(other.textContent).toBe("Other editor text.");
  });

  test("autocomplete tokens are case-insensitive; more secret names are refused", () => {
    for (const [attribute, value] of [
      ["autocomplete", "One-Time-Code"],
      ["autocomplete", "CC-Number"],
      ["name", "mfa_code"],
      ["name", "ssn"],
      ["id", "verification-code"],
      ["name", "cc_number"],
    ] as const) {
      const field = document.createElement("input");
      field.setAttribute(attribute, value);
      document.body.append(field);
      field.focus();
      expect(resolveReviewTarget(document)).toEqual({ ok: false, reason: "sensitive" });
      field.remove();
    }
  });

  test("Trix, TinyMCE and CKEditor 4 fingerprints without their editor are review-only", () => {
    for (const html of [
      '<trix-editor contenteditable="true"></trix-editor>',
      '<div class="mce-content-body" contenteditable="true"></div>',
      '<div class="cke_editable" contenteditable="true"></div>',
    ]) {
      const wrapper = document.createElement("div");
      wrapper.innerHTML = html;
      const editor = wrapper.firstElementChild as HTMLElement;
      Object.defineProperty(editor, "isContentEditable", { configurable: true, value: true });
      document.body.append(wrapper);
      expect(new ContentEditableReviewTarget(editor).capabilities.apply).toBe(false);
      wrapper.remove();
    }
  });

  test("pressing the shortcut again from the panel keeps the review", async () => {
    textarea("We saw teh cat.");
    const onActiveChange = jest.fn();
    const review = createReviewController({ onActiveChange });
    review.invoke();
    await until(
      () => hosts()[0]?.shadowRoot?.querySelector(".status")?.textContent === "Issues: 1",
    );
    // Focus is now in the panel, so no editor is focused.
    (hosts()[0].shadowRoot!.querySelector("[data-action=close]") as HTMLElement).focus();
    review.invoke();
    expect(review.reviewedElement).not.toBeNull();
    expect(onActiveChange).toHaveBeenCalledTimes(1);
    expect(hosts()).toHaveLength(1);
    review.close();
  });

  test("a Docs review still starting is started once and can be cancelled", async () => {
    let answer: (reply: { status: "cancelled" }) => void = () => {};
    const surface = {
      reviewRead: jest.fn(
        () =>
          new Promise<{ status: "cancelled" }>((resolve) => {
            answer = resolve;
          }),
      ),
      reviewApply: jest.fn(),
      setReviewActive: jest.fn(),
      reviewFocusEditor: jest.fn(),
      onReviewSourceChange: jest.fn(() => () => {}),
    };
    const review = createReviewController({ getDocsSurface: () => surface as never });
    review.invoke();
    review.invoke();
    expect(surface.setReviewActive.mock.calls).toEqual([[true]]);
    // Closed while Docs is answering: nothing opens afterwards, typing resumes.
    review.close();
    answer({ status: "cancelled" });
    await Bun.sleep(20);
    expect(hosts()).toHaveLength(0);
    expect(review.reviewedElement).toBeNull();
    expect(surface.setReviewActive.mock.calls).toEqual([[true], [false]]);
  });

  test("a Docs window is reported as partial, and Docs input rechecks without the panel", async () => {
    // A window cut from the middle of a long document, mid-sentence at both ends.
    let text = "ut sentence. We saw teh cat. Last wor";
    const windowStart = 20_000;
    const after = 500;
    const listeners = new Set<() => void>();
    const surface = {
      reviewRead: jest.fn(() =>
        Promise.resolve({
          status: "ready" as const,
          snapshot: {
            token: "t",
            scope: "doc",
            text,
            windowStart,
            documentLength: windowStart + text.length + after,
            anchor: windowStart + 20,
            focus: windowStart + 20,
          },
        }),
      ),
      reviewApply: jest.fn(),
      setReviewActive: jest.fn(),
      reviewFocusEditor: jest.fn(),
      onReviewSourceChange: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    const review = createReviewController({ getDocsSurface: () => surface as never });
    review.invoke();
    const panel = () => hosts()[0]?.shadowRoot;
    const status = () => panel()?.querySelector(".status")?.textContent;
    await until(() => status() === "Issues: 1");
    // "ut" and "wor" are cut words, not findings; they count as not reviewed.
    expect(panel()?.querySelector(".scope")?.textContent).toBe("Part of the document");
    const unread = windowStart + after + "ut sentence. ".length + "wor".length;
    expect(panel()?.querySelector(".notes")?.textContent).toContain(
      `Only the text around the cursor was reviewed; ${unread} characters`,
    );
    // Typing in Docs' own input frame is the only signal; nothing in the panel is touched.
    text = "ut sentence. We saw teh cat and teh dog. Last wor";
    expect(listeners.size).toBe(1);
    listeners.forEach((listener) => listener());
    await until(() => status() === "Issues: 2", 4000);
    review.close();
    expect(listeners.size).toBe(0);
  });

  test("Docs highlights follow its text runs, step aside for its menus and answer only clicks", async () => {
    // The click handler tells text controls apart; the shared jsdom globals lack them.
    const globals = globalThis as Record<string, unknown>;
    const lent = ["HTMLInputElement", "HTMLTextAreaElement"].map((name) => ({
      name,
      had: Object.prototype.hasOwnProperty.call(globals, name),
      value: globals[name],
    }));
    for (const { name } of lent) {
      globals[name] = (window as unknown as Record<string, unknown>)[name];
    }
    const boxOf = (node: Element, left: number, top: number, width: number, height: number) => {
      node.getBoundingClientRect = () => new DOMRect(left, top, width, height);
    };
    let text = "We saw teh cat.";
    const editor = document.createElement("div");
    editor.className = "kix-appview-editor";
    boxOf(editor, 0, 0, 800, 600);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const run = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    run.setAttribute("aria-label", text);
    // 10px per character (no canvas font here): "teh" is drawn at 170-200.
    boxOf(run, 100, 100, 150, 20);
    svg.append(run);
    editor.append(svg);
    document.body.append(editor);
    const keys = new Set<(key: string) => boolean>();
    const surface = {
      reviewRead: jest.fn(() =>
        Promise.resolve({
          status: "ready" as const,
          snapshot: {
            token: "t",
            scope: "doc",
            text,
            windowStart: 0,
            documentLength: text.length,
            anchor: 0,
            focus: 0,
          },
        }),
      ),
      reviewApply: jest.fn(),
      setReviewActive: jest.fn(),
      reviewFocusEditor: jest.fn(),
      onReviewSourceChange: () => () => {},
      onReviewKey: (listener: (key: string) => boolean) => {
        keys.add(listener);
        return () => keys.delete(listener);
      },
    };
    const review = createReviewController({ getDocsSurface: () => surface as never });
    const press = (type: string, x: number, y: number, init: MouseEventInit = {}) =>
      editor.dispatchEvent(
        new window.MouseEvent(type, { bubbles: true, clientX: x, clientY: y, detail: 1, ...init }),
      );
    const clickAt = (x: number, y: number, from = { x, y }, init: MouseEventInit = {}) => {
      press("pointerdown", from.x, from.y);
      press("click", x, y, init);
    };
    const panel = () => hosts()[0]?.shadowRoot ?? document.createDocumentFragment();
    const marks = () => Array.from(panel().querySelectorAll<HTMLElement>(".mark"));
    const cardOpen = () => panel().querySelector<HTMLElement>(".card")?.hidden === false;
    const docsNote = "the page itself is not highlighted";
    try {
      review.invoke();
      await until(() => panel().querySelector(".status")?.textContent === "Issues: 1");
      await until(() => marks().length === 1);
      expect([marks()[0].style.left, marks()[0].style.width]).toEqual(["170px", "30px"]);
      expect(panel().querySelector(".notes")?.textContent ?? "").not.toContain(docsNote);

      // A drag, a shift-click or a double click selects text: no card.
      clickAt(175, 110, { x: 110, y: 110 });
      clickAt(175, 110, undefined, { shiftKey: true });
      clickAt(175, 110, undefined, { detail: 2 });
      expect(cardOpen()).toBe(false);
      // A click opens the card; Escape pressed in Docs' own frame closes it, and
      // only while a card is open is the key taken from Docs.
      clickAt(175, 110);
      expect(cardOpen()).toBe(true);
      const escape = (key: string) => [...keys].some((listener) => listener(key));
      expect(escape("a")).toBe(false);
      expect(escape("Escape")).toBe(true);
      expect(cardOpen()).toBe(false);
      expect(escape("Escape")).toBe(false);
      // A click on Docs' own bubble (a link's) over the word is not a click on the text.
      const bubble = document.createElement("div");
      bubble.className = "docs-bubble";
      editor.append(bubble);
      bubble.dispatchEvent(
        new window.MouseEvent("click", { bubbles: true, clientX: 175, clientY: 110, detail: 1 }),
      );
      expect(cardOpen()).toBe(false);
      bubble.remove();
      // The second click of a double click closes what the first opened.
      clickAt(175, 110);
      clickAt(175, 110, undefined, { detail: 2 });
      expect(cardOpen()).toBe(false);
      // The page's context menu closes the card; one inside the panel does not.
      clickAt(175, 110);
      panel()
        .querySelector(".card")!
        .dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, composed: true }));
      expect(cardOpen()).toBe(true);
      document.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true }));
      expect(cardOpen()).toBe(false);

      // A Docs menu over the word hides its mark until the menu goes away.
      const menu = document.createElement("div");
      menu.setAttribute("role", "menu");
      boxOf(menu, 160, 90, 100, 50);
      document.body.append(menu);
      document.dispatchEvent(new window.MouseEvent("pointerup", { bubbles: true }));
      await until(() => marks().length === 0);
      menu.remove();
      document.dispatchEvent(new window.MouseEvent("pointerup", { bubbles: true }));
      await until(() => marks().length === 1);

      // A change with no keystroke (a collaborator, a menu command) re-renders
      // the runs; a quiet read picks up the new text, once Docs' editor has
      // focus (only then can it be read).
      const focused = jest
        .spyOn(GoogleDocsReviewTarget.prototype, "editorFocused")
        .mockReturnValue(false);
      text = "We saw teh cat and teh dog.";
      run.setAttribute("aria-label", text);
      boxOf(run, 100, 100, 270, 20);
      await Bun.sleep(1300);
      expect(panel().querySelector(".status")?.textContent).toBe("Issues: 1");
      focused.mockReturnValue(true);
      await until(() => panel().querySelector(".status")?.textContent === "Issues: 2", 4000);
      await until(() => marks().length === 2);

      // Runs gone (pages not rendered): the list is all there is, and the note says so.
      svg.remove();
      document.dispatchEvent(new window.MouseEvent("pointerup", { bubbles: true }));
      await until(() => (panel().querySelector(".notes")?.textContent ?? "").includes(docsNote));
      // Docs applies one fix at a time: a paint keeps that note too.
      expect(panel().querySelector(".notes")?.textContent).toContain("Apply fixes individually.");
      expect(marks()).toHaveLength(0);
      review.close();
      expect(keys.size).toBe(0);
    } finally {
      review.close();
      for (const { name, had, value } of lent) {
        if (had) globals[name] = value;
        else delete globals[name];
      }
    }
  }, 10000);

  test("an unknown word offers its suggestions; nothing changes until one is picked", async () => {
    setExecCommand(textControlInsert);
    const field = textarea("Where wa it?");
    field.setSelectionRange(0, 0);
    const lookups: string[] = [];
    const review = createReviewController({
      lookupSpelling: (_lang, words) => {
        lookups.push(...words.map((item) => item.word));
        return Promise.resolve(
          words.map(({ word }) => (word === "wa" ? ["was", "way", "want", "war", "wax"] : null)),
        );
      },
    });
    review.invoke();
    const root = () => hosts()[0]!.shadowRoot!;
    await until(
      () =>
        root().querySelector(".item .change")?.textContent ===
        "wa \u2192 was / way / want / \u2026",
    );
    expect(field.value).toBe("Where wa it?");
    expect(lookups).toContain("wa");

    root().querySelector<HTMLElement>(".item")!.click();
    const card = root().querySelector<HTMLElement>(".card")!;
    // No preselected fix: no Apply button, one button per suggestion, focus on the first.
    expect(card.querySelector("[data-action=apply]")).toBeNull();
    const choices = () => Array.from(card.querySelectorAll<HTMLButtonElement>("button.suggestion"));
    expect(choices().map((button) => button.textContent)).toEqual([
      "was",
      "way",
      "want",
      "war",
      "wax",
    ]);
    expect(choices()[1].getAttribute("aria-label")).toBe("Replace with \u201Cway\u201D");
    expect(root().activeElement).toBe(choices()[0]);
    expect(card.textContent).toContain("Nothing changes until you pick a word.");
    expect(card.querySelector("[data-action=dictionary]")?.textContent).toBe(
      "Add \u201Cwa\u201D to dictionary",
    );
    // Arrow keys move between suggestions without applying anything.
    choices()[0].dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, composed: true }),
    );
    expect(root().activeElement).toBe(choices()[1]);
    expect(field.value).toBe("Where wa it?");

    choices()[1].click();
    await until(() => field.value === "Where way it?");
    await until(
      () =>
        root().querySelector(".status")?.textContent === "All found issues are resolved. Fixed: 1.",
    );
    review.close();
  });

  test("with default rules, English text shows resolved after one fix", async () => {
    // Default rules include rules for other languages. They do not apply to
    // English text, so they must not make the check incomplete.
    const defaultRules = reviewRuleIds({ codeMode: false });
    expect(defaultRules.some((ruleId) => !runsInReviewLanguage(ruleId, "en_US"))).toBe(true);
    setExecCommand(textControlInsert);
    const field = textarea("Where wa it?");
    field.setSelectionRange(0, 0);
    const review = createReviewController({
      getOptions: () => ({
        lang: "en_US",
        enabledRules: defaultRules,
        userDictionary: [],
        insertSpaceAfterAutocomplete: true,
      }),
      lookupSpelling: (_lang, words) =>
        Promise.resolve(words.map(({ word }) => (word === "wa" ? ["was", "way"] : null))),
    });
    review.invoke();
    const root = () => hosts()[0]!.shadowRoot!;
    await until(() => root().querySelector(".status")?.textContent === "Issues: 1");
    expect(root().querySelector(".notes")?.textContent).not.toContain("English-only checks");

    root().querySelector<HTMLElement>(".item")!.click();
    root().querySelector<HTMLButtonElement>(".card button.suggestion")!.click();
    await until(() => field.value === "Where was it?");
    await until(
      () =>
        root().querySelector(".status")?.textContent === "All found issues are resolved. Fixed: 1.",
    );
    review.close();
  });

  test("a page script clicking 'Add to dictionary' changes no settings", async () => {
    textarea("Where wa it? We saw teh cat.");
    const addToDictionary = jest.fn(async () => true);
    const review = createReviewController({
      addToDictionary,
      lookupSpelling: (_lang, words) =>
        Promise.resolve(words.map(({ word }) => (word === "wa" ? ["was", "way"] : null))),
    });
    review.invoke();
    const root = () => hosts()[0]!.shadowRoot!;
    const items = () => Array.from(root().querySelectorAll<HTMLElement>(".item"));
    await until(
      () => items().length === 2 && root().querySelector(".panel[data-spelling=checking]") === null,
    );
    // Both card kinds offer the button: a rule finding ("teh") and an unknown word ("wa").
    for (const word of ["teh", "wa"]) {
      items()
        .find((item) => item.querySelector(".change")?.textContent?.startsWith(`${word} `))!
        .click();
      const add = root().querySelector<HTMLButtonElement>(".card [data-action=dictionary]")!;
      expect(add.textContent).toBe(`Add “${word}” to dictionary`);
      // element.click() from script is an untrusted event.
      add.click();
      await Bun.sleep(20);
      expect(addToDictionary).not.toHaveBeenCalled();
    }
    expect(items()).toHaveLength(2);
    review.close();
  });

  test("an editor class set again to the same value keeps the findings", async () => {
    // CKEditor 4 sets its editable's class again on focus changes: a press on the
    // panel must not clear the finding under the pointer before the click.
    const editor = document.createElement("div");
    editor.className = "editable";
    editor.setAttribute("contenteditable", "true");
    Object.defineProperty(editor, "isContentEditable", { configurable: true, value: true });
    editor.textContent = "We saw teh cat.";
    document.body.append(editor);
    editor.focus();
    const review = createReviewController();
    review.invoke();
    const status = () => hosts()[0]?.shadowRoot?.querySelector(".status")?.textContent;
    await until(() => status() === "Issues: 1");
    editor.setAttribute("class", "editable");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(status()).toBe("Issues: 1");
    // A real class change still rechecks.
    editor.setAttribute("class", "editable focused");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(status()).not.toBe("Issues: 1");
    review.close();
    editor.remove();
  });

  test("an editor removed without any event is noticed", async () => {
    const field = textarea("We saw teh cat.");
    const review = createReviewController();
    review.invoke();
    const status = () => hosts()[0]?.shadowRoot?.querySelector(".status")?.textContent;
    await until(() => status() === "Issues: 1");
    field.value = "We saw teh cat and teh dog.";
    // Checked about once a second, then the usual pause before rechecking.
    await until(() => status() === "Issues: 2", 4000);
    field.remove();
    await until(() => status() === "The reviewed field is no longer available.", 4000);
    review.close();
  }, 15000);
});

describe("review controller with Local AI", () => {
  /** A provider whose generations wait forever, or answer "She walk" -> "She walks". */
  function fakeProvider(answer: boolean) {
    const signals: AbortSignal[] = [];
    const provider: ReviewAiProvider & { disposed: boolean } = {
      disposed: false,
      status: () => Promise.resolve(readyStatus()),
      onStatus: () => () => {},
      generate: (request, signal) => {
        signals.push(signal);
        if (!answer) return new Promise(() => {});
        const segments = request.segments.map(({ id, text }) => ({
          id,
          text: text.replace("She walk ", "She walks "),
        }));
        return Promise.resolve({
          outcome: { ok: true as const, segments },
          modelId: "model-a",
          promptVersion: AI_PROMPT_VERSION,
        });
      },
      openSetup: () => {},
      dismissSetupOffer: () => {},
      dispose() {
        this.disposed = true;
      },
    };
    return { provider, signals };
  }

  function controller(options: { aiEnabled?: () => boolean; answer?: boolean } = {}) {
    const providers: Array<ReturnType<typeof fakeProvider>> = [];
    const review = createReviewController({
      createAiProvider: () => {
        const fake = fakeProvider(options.answer ?? false);
        providers.push(fake);
        return fake.provider;
      },
      aiEnabled: options.aiEnabled,
    });
    return { review, providers };
  }

  test("each review gets its own provider, asked only after the checks, disposed on Escape", async () => {
    const field = textarea("We saw teh cat. She walk home.");
    const { review, providers } = controller();
    review.invoke();
    expect(providers).toHaveLength(1);
    await until(() => providers[0].signals.length === 1);
    expect(field.value).toBe("We saw teh cat. She walk home.");

    field.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(review.reviewedElement).toBeNull();
    expect(providers[0].signals[0].aborted).toBe(true);
    expect(providers[0].provider.disposed).toBe(true);

    field.focus();
    review.invoke();
    expect(providers).toHaveLength(2);
    review.close();
    expect(providers[1].provider.disposed).toBe(true);
  });

  test("leaving the page disposes the provider", async () => {
    textarea("We saw teh cat. She walk home.");
    const { review, providers } = controller();
    review.invoke();
    await until(() => providers[0].signals.length === 1);
    window.dispatchEvent(new Event("pagehide"));
    expect(review.reviewedElement).toBeNull();
    expect(providers[0].provider.disposed).toBe(true);
  });

  test("turning the preference off while a review is open stops its AI work", async () => {
    textarea("We saw teh cat. She walk home.");
    let enabled = true;
    const { review, providers } = controller({ aiEnabled: () => enabled });
    review.invoke();
    await until(() => providers[0].signals.length === 1);
    enabled = false;
    review.handleOptionsChanged();
    expect(providers[0].signals[0].aborted).toBe(true);
    expect(review.reviewedElement).not.toBeNull();
    review.close();
  });

  test("turning the preference on while a review is open starts its AI work", async () => {
    textarea("We saw teh cat. She walk home.");
    let enabled = false;
    const { review, providers } = controller({ aiEnabled: () => enabled });
    review.invoke();
    await Bun.sleep(50);
    expect(providers[0].signals).toHaveLength(0);
    enabled = true;
    review.handleOptionsChanged();
    await until(() => providers[0].signals.length === 1);
    review.close();
  });

  test("Escape in the editor closes an open AI batch preview before the review", async () => {
    // Not at a clause start, so only the model (not native agreement) finds "She walk" twice.
    const field = textarea("We saw teh cat. Then She walk home now. Then She walk there too.");
    const { review } = controller({ answer: true });
    review.invoke();
    const shadow = () => document.querySelector("[data-fluenttyper-review]")!.shadowRoot!;
    const batchButton = () => shadow().querySelector<HTMLButtonElement>("[data-action=ai-batch]")!;
    await until(() => !batchButton().hidden);
    batchButton().click();
    const preview = () => shadow().querySelector<HTMLElement>("section.batch")!;
    expect(preview().hidden).toBe(false);

    field.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(review.reviewedElement).not.toBeNull();
    expect(preview().hidden).toBe(true);
    field.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(review.reviewedElement).toBeNull();
    expect(field.value).toBe("We saw teh cat. Then She walk home now. Then She walk there too.");
  });
});

describe("FT-INV-1 and FT-INV-5 verified Review transactions", () => {
  test("identical words, sentences and paragraphs keep their occurrence after a DOM rerender", async () => {
    setExecCommand(contentEditableInsert);
    const root = createEditor("<p>He go home. She waits. He go home.</p><p>He go home.</p>");
    root.tabIndex = 0;
    const target = new ContentEditableReviewTarget(root);
    const before = target.read();
    if (!before.ok) throw new Error("no snapshot");
    // Same text with different nodes: the port rebuilds its map before writing.
    root
      .querySelector("p")!
      .replaceChildren(document.createTextNode("He go home. She waits. He go home."));
    const start = before.text.lastIndexOf("go");
    const result = await target.apply({
      before: before.text,
      signature: before.signature,
      edits: [edit(start, start + 2, "go", "goes")],
      after: before.text.slice(0, start) + "goes" + before.text.slice(start + 2),
    });
    expect(result.status).toBe("applied");
    expect(root.textContent).toBe("He go home. She waits. He go home.He goes home.");
  });

  test("a host callback after one native batch keeps newer text without rollback", async () => {
    const root = createEditor("<p>teh first and teh last.</p>");
    root.tabIndex = 0;
    const target = new ContentEditableReviewTarget(root);
    const read = target.read();
    if (!read.ok) throw new Error("no snapshot");
    let writes = 0;
    setExecCommand((...args) => {
      writes += 1;
      const result = contentEditableInsert(...args);
      root.dispatchEvent(new Event("input", { bubbles: true }));
      return result;
    });
    root.addEventListener("input", () => {
      root.querySelector("p")!.textContent = "host newer draft";
    });
    const start = read.text.lastIndexOf("teh");
    const result = await target.apply({
      before: read.text,
      signature: read.signature,
      edits: [edit(start, start + 3, "teh", "the"), edit(0, 3, "teh", "the")],
      after: "the first and the last.",
    });
    expect(result).toEqual({ status: "unverified" });
    expect(writes).toBe(1);
    expect(root.textContent).toBe("host newer draft");
  });

  test("invalid ranges and split graphemes are refused by the text-control port", async () => {
    setExecCommand(textControlInsert);
    for (const value of ["🙂 teh", "e\u0301 teh", "👨‍👩‍👧 teh"]) {
      const field = textarea(value);
      const target = new TextControlReviewTarget(field);
      for (const [start, end] of [
        [0, 1],
        [0.5, 1],
        [NaN, 1],
        [-1, 1],
        [0, Infinity],
      ]) {
        const result = await target.apply({
          before: value,
          after: "corrupt",
          edits: [edit(start, end, value.slice(start, end), "X")],
        });
        expect(result.status).toBe("rejected");
        expect(field.value).toBe(value);
      }
    }
  });

  test("Apply All handles growth, deletion, punctuation and Unicode, with autosave and submission parity", async () => {
    setExecCommand(textControlInsert);
    const field = textarea("🙂 teh  café go.");
    field.name = "draft";
    const form = document.createElement("form");
    document.body.append(form);
    form.append(field);
    let saved = field.value;
    field.addEventListener("input", () => {
      saved = field.value;
    });
    const result = await new TextControlReviewTarget(field).apply({
      before: field.value,
      after: "🙂 the café goes!",
      edits: [
        edit(13, 15, "go", "goes"),
        edit(15, 16, ".", "!"),
        edit(3, 6, "teh", "the"),
        edit(7, 8, " ", ""),
      ],
    });
    expect(result.status).toBe("applied");
    expect(field.value).toBe("🙂 the café goes!");
    expect(saved).toBe(field.value);
    expect(new field.ownerDocument.defaultView!.FormData(form).get("draft")).toBe(saved);
  });
});

test("FT-INV-4 contenteditable reports verified native edge-space normalization", async () => {
  const root = createEditor("<p>We need fix this bug.</p>");
  setExecCommand((command, showUi, value) =>
    contentEditableInsert(command, showUi, value?.replace(/ /g, "\u00a0")),
  );
  const target = new ContentEditableReviewTarget(root);
  const before = target.read();
  if (!before.ok) throw new Error("No snapshot");
  const result = await target.apply({
    before: before.text,
    signature: before.signature,
    edits: [edit(8, 8, "", "to ")],
    after: "We need to fix this bug.",
  });
  expect(root.textContent).toBe("We need to\u00a0fix this bug.");
  expect(result).toEqual({ status: "applied", text: "We need to\u00a0fix this bug." });
});

describe("Review selection ownership", () => {
  test("does not restore an obsolete rich selection after focus changes during verification", async () => {
    const root = createEditor("<p>teh word</p>");
    root.focus();
    setCaret(root.querySelector("p")!.firstChild as Text, 8);
    setExecCommand(contentEditableInsert);
    const target = new ContentEditableReviewTarget(root);
    const read = target.read();
    if (!read.ok) throw new Error("Expected readable editor");
    const pending = target.apply({
      before: read.text,
      after: "the word",
      signature: read.signature,
      edits: [edit(0, 3, "teh", "the")],
    });
    const other = createEditor("<p>other input</p>");
    other.focus();
    const text = other.querySelector("p")!.firstChild as Text;
    setCaret(text, 2);
    await pending;
    expect(document.activeElement).toBe(other);
    expect(document.getSelection()!.anchorNode).toBe(text);
    expect(document.getSelection()!.anchorOffset).toBe(2);
    expect(root.textContent).toBe("the word");
  });

  test("refuses a text-control write when native editing is unavailable", async () => {
    const field = textarea("teh");
    field.setSelectionRange(1, 3, "backward");
    const target = new TextControlReviewTarget(field);
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    expect(
      await target.apply({ before: "teh", after: "the", edits: [edit(0, 3, "teh", "the")] }),
    ).toEqual({ status: "rejected", reason: "unsupported" });
    expect(field.value).toBe("teh");
    expect([field.selectionStart, field.selectionEnd, field.selectionDirection]).toEqual([
      1,
      3,
      "backward",
    ]);
  });
});

test("text-control verification preserves newer host input without restoring the old snapshot", async () => {
  const field = textarea("teh");
  setExecCommand((...args) => {
    textControlInsert(...args);
    queueMicrotask(() => {
      field.value = "new host input";
    });
    return true;
  });
  const result = await new TextControlReviewTarget(field).apply({
    before: "teh",
    after: "the",
    edits: [edit(0, 3, "teh", "the")],
  });
  expect(result).toEqual({ status: "unverified" });
  expect(field.value).toBe("new host input");
});

test("Review does not take focus from a different text field", async () => {
  const field = textarea("teh");
  const target = new TextControlReviewTarget(field);
  const other = textarea("new input");
  setExecCommand(textControlInsert);
  expect(
    await target.apply({ before: "teh", after: "the", edits: [edit(0, 3, "teh", "the")] }),
  ).toEqual({ status: "stale" });
  expect(field.value).toBe("teh");
  expect(other.value).toBe("new input");
  expect(document.activeElement).toBe(other);
});

test("Review retains a backward rich-text selection after one correction", async () => {
  const root = createEditor("<p>teh word</p>");
  root.focus();
  const text = root.querySelector("p")!.firstChild as Text;
  document.getSelection()!.setBaseAndExtent(text, 8, text, 4);
  setExecCommand(contentEditableInsert);
  const target = new ContentEditableReviewTarget(root);
  const read = target.read();
  if (!read.ok) throw new Error("Expected readable editor");
  expect(
    await target.apply({
      before: read.text,
      after: "the word",
      signature: read.signature,
      edits: [edit(0, 3, "teh", "the")],
    }),
  ).toEqual({ status: "applied" });
  const selection = document.getSelection()!;
  expect(selection.toString()).toBe("word");
  expect(selection.anchorOffset).toBe(8);
  expect(selection.focusOffset).toBe(4);
});

test("Review retains a new caret in the same editor during delayed verification", async () => {
  const root = createEditor("<p>teh word</p>");
  root.focus();
  const text = root.querySelector("p")!.firstChild as Text;
  setCaret(text, 8);
  setExecCommand(contentEditableInsert);
  const target = new ContentEditableReviewTarget(root);
  const read = target.read();
  if (!read.ok) throw new Error("Expected readable editor");
  const pending = target.apply({
    before: read.text,
    after: "the word",
    signature: read.signature,
    edits: [edit(0, 3, "teh", "the")],
  });
  setCaret(text, 5);
  expect(await pending).toEqual({ status: "applied" });
  expect(document.getSelection()!.anchorOffset).toBe(5);
});

test("native batch normalization checks every remapped edit boundary", async () => {
  for (const [text, original, replacement, reverse] of [
    ["We saw teh cat and need fix.", "teh", "the", false],
    ["We go home and need fix.", "go", "proceed", true],
  ] as const) {
    const root = createEditor(`<p><b>${text}</b> tail</p>`);
    root.focus();
    setExecCommand((command, ui, value) =>
      contentEditableInsert(command, ui, value?.replace(/to $/, "to\u00a0")),
    );
    const target = new ContentEditableReviewTarget(root);
    const before = target.read();
    if (!before.ok) throw new Error("No snapshot");
    const first = before.text.indexOf(original);
    const last = before.text.indexOf("fix");
    const edits = [
      edit(first, first + original.length, original, replacement),
      edit(last, last, "", "to "),
    ];
    const after = before.text.replace(original, replacement).replace("fix", "to fix");
    const result = await target.apply({
      before: before.text,
      signature: before.signature,
      edits: reverse ? edits.reverse() : edits,
      after,
    });
    expect(root.textContent).toBe(after.replace("to fix", "to\u00a0fix"));
    expect(result).toEqual({ status: "applied", text: root.textContent });
    root.remove();
  }
});

test("native batch normalization rejects changed spaces between edit boundaries", async () => {
  const root = createEditor("<p>We saw teh cat and need fix.</p>");
  root.focus();
  setExecCommand((command, ui, value) =>
    contentEditableInsert(command, ui, value?.replace("cat and", "cat\u00a0and")),
  );
  const target = new ContentEditableReviewTarget(root);
  const before = target.read();
  if (!before.ok) throw new Error("No snapshot");
  const last = before.text.indexOf("fix");
  const result = await target.apply({
    before: before.text,
    signature: before.signature,
    edits: [edit(7, 10, "teh", "the"), edit(last, last, "", "to ")],
    after: "We saw the cat and need to fix.",
  });
  expect(result).toEqual({ status: "unverified" });
  expect(root.textContent).toBe("We saw the cat\u00a0and need to fix.");
});

for (const kind of ["quill", "prosemirror"] as const) {
  test(`${kind} reconciliation rejects formatting changed after bridge verification`, async () => {
    const root = createEditor("teh");
    root.className = kind === "quill" ? "ql-editor" : "ProseMirror";
    const container = document.createElement("div");
    container.className = "ql-container";
    document.body.append(container);
    container.append(root);
    let snapshot = { text: "teh", signature: "before", protectedRanges: [] };
    jest
      .spyOn(
        InjectedHostEditorPageBridge.prototype,
        kind === "quill" ? "readQuill" : "readProseMirror",
      )
      .mockImplementation(() => snapshot);
    const write = jest
      .spyOn(
        InjectedHostEditorPageBridge.prototype,
        kind === "quill" ? "applyQuill" : "applyProseMirror",
      )
      .mockImplementation(() => {
        root.innerHTML = "<b>the</b>";
        snapshot = { text: "the", signature: "later-host-formatting", protectedRanges: [] };
        return { status: "applied", signature: "bridge-verified-formatting" };
      });
    const target = new ContentEditableReviewTarget(root);
    expect(
      await target.apply({
        before: "teh",
        after: "the",
        signature: "before",
        edits: [edit(0, 3, "teh", "the")],
      }),
    ).toEqual({ status: "unverified" });
    expect(write).toHaveBeenCalledTimes(1);
    expect(root.innerHTML).toBe("<b>the</b>");
  });
}

test("native individual corrections preserve sibling node identity by refusing cross-node ranges", async () => {
  const root = createEditor("<span>foo</span><span>bar</span>");
  const nodes = [...root.children];
  const click = jest.fn();
  nodes[1].addEventListener("click", click);
  const state = { host: true };
  Object.assign(nodes[1], { hostState: state });
  const write = jest.fn(contentEditableInsert);
  setExecCommand(write);
  const target = new ContentEditableReviewTarget(root);
  const read = target.read();
  if (!read.ok) throw new Error("Expected readable editor");
  expect(
    await target.apply({
      before: read.text,
      after: "quux",
      signature: read.signature,
      edits: [edit(0, 6, "foobar", "quux")],
    }),
  ).toEqual({ status: "rejected", reason: "unsupported" });
  expect(write).not.toHaveBeenCalled();
  expect(root.innerHTML).toBe("<span>foo</span><span>bar</span>");
  expect(root.children[0]).toBe(nodes[0]);
  expect(root.children[1]).toBe(nodes[1]);
  expect((nodes[1] as Element & { hostState: unknown }).hostState).toBe(state);
  nodes[1].dispatchEvent(new Event("click"));
  expect(click).toHaveBeenCalledTimes(1);
});

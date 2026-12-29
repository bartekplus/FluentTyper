import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import puppeteer, { type Browser, type Page, type CDPSession } from "puppeteer";
import { sleep, waitUntil } from "./e2e-helpers";
import { TYPING_RULE_IDS } from "../../src/core/domain/grammar/ruleCatalog";
import { MAX_CONTEXT } from "../../src/adapters/chrome/content-script/google-docs/GoogleDocsModel";

/**
 * [rule id, keys typed, resulting Docs text, resulting text on an ordinary page].
 *
 * Expectations are the observed behaviour of both paths, not a restatement of what each
 * rule does: the point is that Google Docs corrects exactly what a normal field corrects.
 * The fourth entry is present only where the two legitimately differ, and says why.
 */
const GRAMMAR_CASES: Array<[string, string, string, string?]> = [
  ["capitalizeSentenceStart", "hello. world ", "Hello. World "],
  ["capitalizeAfterLineBreak", "hello\nworld ", "hello\nWorld "],
  ["englishPronounICapitalization", "i am here ", "I am here "],
  ["englishContractionNormalization", "im ready ", "I'm ready "],
  ["englishTypoWhitelistCorrection", "teh cat ", "the cat "],
  ["doubleSpaceToPeriod", "Hello  ", "Hello. "],
  ["englishModalOfCorrection", "could of gone ", "could have gone "],
  ["englishYourWelcomeCorrection", "your welcome.", "you're welcome."],
  ["englishTheirThereBeVerb", "their is one ", "there is one "],
  ["englishAlotCorrection", "alot ", "a lot "],
  ["englishPronounVerbWhitelistAgreement", "you was late ", "you were late "],
  ["englishArticleAnCorrection", "a hour ", "an hour "],
  ["englishOrdinalSuffix", "the 21th birthday ", "the 21st birthday "],
  ["englishProperNounCapitalization", "on monday ", "on Monday "],
  // Only the unambiguous clock form compacts; "3. 14" is deliberately left alone.
  ["technicalTokenCompaction", "at 12: 30 ", "at 12:30 "],
  ["mathOperatorSpacing", "x=y ", "x = y "],
  // Docs converts every pasted NBSP to a plain space, so the rule's non-breaking space
  // cannot survive the only edit channel Docs offers. A plain space is the best available.
  ["measurementUnitFormatting", "10kg ", "10 kg ", "10\u00a0kg "],
  ["currencySpacing", "250EUR ", "250 EUR ", "250\u00a0EUR "],
  ["slashContextSpacing", "https: //x ", "https://x "],
  ["openingBracketSpacing", "(a){x ", "(a) {x "],
  ["closingBracketSpacing", "Hello (world )", "Hello (world)"],
  // The space after the comma is a deferred repair that needs a typing pause, so both
  // paths stop here while text keeps arriving. Asserted to keep the two in step.
  ["commaPeriodSpacing", "Hello ,world ", "Hello,world "],
  ["collapseRepeatedSpaces", "hello  world ", "hello world "],
  ["trimSpaceBeforeLineBreak", "hello  \n", "hello\n"],
  ["ellipsisShortcut", "wait... ", "wait\u2026 "],
  ["emdashShortcut", "word--x ", "word\u2014x "],
  ["smartQuoteNormalization", 'say "hi" ', "say \u201chi\u201d "],
  // French (France) only; in the fixture's English the assertion guards against a spurious edit.
  ["frenchPunctuationSpacing", "Bonjour! ", "Bonjour! "],
  ["duplicatePunctuationCollapse", "hello,, ", "hello, "],
  ["autoBracketClose", "f(", "f()"],
];

/**
 * Docs edits are a cross-world round trip, so corrections are judged between keystrokes.
 * The adapter replays the positions a burst skipped, so this does not have to be anywhere
 * near human speed: 25ms/char is ~500 WPM. `FT_DELAY` re-measures the floor, which sits
 * at ~20ms/char once the fixture models the host honestly - the earlier 2ms figure came
 * from a fixture whose reads resolved in a microtask, which made the whole read-write
 * sequence atomic in tests and hid every race it was supposed to measure.
 */
const TYPING_DELAY_MS = Number(process.env.FT_DELAY ?? 25);

let browser: Browser;
let page: Page;
let cdp: CDPSession;
let isolated: number;

let mainCode: string;
let controllerCode: string;
const fixturePath = `${import.meta.dir}/fixtures/google-docs/`;
async function evaluate<T>(expression: string): Promise<T> {
  const result = await cdp.send("Runtime.evaluate", {
    expression,
    contextId: isolated,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value as T;
}
async function model(): Promise<{ text: string; pastes: number }> {
  return page.evaluate(
    () => (window as unknown as { model: { text: string; pastes: number } }).model,
  );
}
async function seed(
  text: string,
  predictions: string[],
  options: object = {},
  anchor = text.length,
  focus = anchor,
) {
  await evaluate(
    `predictions=${JSON.stringify(predictions)};events=[];requests=[];startDocs(${JSON.stringify(options)});`,
  );
  await page.evaluate(
    (state) => {
      const f = window as unknown as {
        setModel: (text: string, a: number, f: number) => void;
        focusEditor: () => void;
      };
      f.setModel(state.text, state.anchor, state.focus);
      f.focusEditor();
    },
    { text, anchor, focus },
  );
  await evaluate("docs.triggerActiveSuggestion()");
  await waitUntil("Docs suggestions", () =>
    evaluate<boolean>("document.querySelector('iframe').hasAttribute('data-ft-docs-key-state')"),
  );
}
/**
 * A fresh adapter with only these rules, once grammar has read the document. Until then it
 * has no baseline, so it cannot tell typed text from text that was already there and judges
 * only the caret. Live Docs is read long before anyone types; typing into that gap is what
 * lost the correction whenever the first keystroke beat the first read.
 */
async function startGrammar(rules: string[]) {
  await evaluate(`predictions=[];startDocs({enabledGrammarRules:${JSON.stringify(rules)}})`);
  await waitUntil("the adapter's first model read", () =>
    evaluate<boolean>("docs.grammarBaseline !== null"),
  );
}
async function expectText(text: string) {
  try {
    await waitUntil("verified model text", async () => (await model()).text === text);
  } catch (error) {
    // What the host ended up with says whether a correction was lost or text was corrupted.
    const state = await page.evaluate(() => (window as unknown as { model: object }).model);
    const events = await evaluate<string[]>("events").catch(() => null);
    throw new Error(
      `${(error as Error).message}: expected ${JSON.stringify(text)}, model ${JSON.stringify(state)}, events ${JSON.stringify(events)}`,
      { cause: error },
    );
  }
}

describe("Google Docs cross-world fixture (not live Docs)", () => {
  beforeAll(async () => {
    const build = async (entry: string) => {
      const result = await Bun.build({
        entrypoints: [fixturePath + entry],
        target: "browser",
        format: "iife",
      });
      if (!result.success) throw new Error(result.logs.join("\n"));
      return result.outputs[0].text();
    };
    mainCode = await build("main.ts");
    controllerCode = await build("controller.ts");

    browser = await puppeteer.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
  });
  beforeEach(async () => {
    if (page) await page.close();
    page = await browser.newPage();
    await page.setContent(await Bun.file(fixturePath + "editor.html").text());
    await page.addScriptTag({ content: mainCode });
    await page.frames()[1].addScriptTag({ content: mainCode });
    cdp = await page.createCDPSession();
    const { frameTree } = await cdp.send("Page.getFrameTree");
    isolated = (
      await cdp.send("Page.createIsolatedWorld", {
        frameId: frameTree.frame.id,
        worldName: "fluenttyper-fixture",
      })
    ).executionContextId;
    await evaluate(controllerCode);
    // `FT_CPU=6` replays the suite on a host this many times slower, roughly a loaded CI runner.
    if (process.env.FT_CPU) await page.emulateCPUThrottling(Number(process.env.FT_CPU));
  });
  afterAll(async () => {
    await browser?.close();
  });
  test("real typing crosses worlds and Tab commits exactly once", async () => {
    await evaluate('predictions=["hello"]');
    await page.keyboard.type("hel");
    await waitUntil("completion", () =>
      evaluate<boolean>("document.querySelector('iframe').hasAttribute('data-ft-docs-key-state')"),
    );
    await page.keyboard.press("Tab");
    await expectText("hello");
    await waitUntil("accepted statistics", () => evaluate<boolean>('events.includes("accepted")'));
    expect((await model()).pastes).toBe(1);
    expect((await evaluate<string[]>("events")).filter((v) => v === "accepted")).toHaveLength(1);
  });
  // Regression: a click (or an arrow key) that only moved the caret opened the menu. The
  // dismiss forgot the snapshot, so the next poll read the moved caret as an edit.
  test("a click or an arrow key that only moves the caret requests no suggestions", async () => {
    await evaluate('predictions=["hello"]');
    await page.keyboard.type("hello wor", { delay: TYPING_DELAY_MS });
    const menuShown = () =>
      evaluate<boolean>("document.querySelector('iframe').hasAttribute('data-ft-docs-key-state')");
    await waitUntil("completion", menuShown);
    const moveCaret = (caret: number) =>
      page.evaluate((at) => {
        const f = window as unknown as {
          model: { text: string };
          setModel: (text: string, a: number, f: number) => void;
        };
        f.setModel(f.model.text, at, at);
      }, caret);
    const requested = () => evaluate<number>("requests.length");
    const before = await requested();
    // A click: pointerdown in the input frame, then Docs moves the caret.
    await page
      .frames()[1]
      .evaluate(() =>
        document.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true })),
      );
    await moveCaret(2);
    // Several 200ms polls.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(await menuShown()).toBe(false);
    expect(await requested()).toBe(before);
    await page.keyboard.press("ArrowRight");
    await moveCaret(3);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(await menuShown()).toBe(false);
    expect(await requested()).toBe(before);
    // An edit still asks.
    await page.keyboard.type("l", { delay: TYPING_DELAY_MS });
    await waitUntil("a request after the edit", async () => (await requested()) > before);
  });
  test("visible suggestions remain usable across repeated snapshot refreshes", async () => {
    await seed("hel", ["hello"]);
    // Model-driven refreshes, not a fixed sleep: exceed the bridge's eight-token cache.
    for (let index = 0; index < 12; index += 1) await evaluate("docs.refresh()");
    await page.keyboard.press("Tab");
    await expectText("hello");
    expect((await model()).pastes).toBe(1);
  });
  test("non-prefix spelling and mid-word replacement", async () => {
    await seed("hellp world", ["hello"], {}, 3);
    await page.keyboard.press("Tab");
    await expectText("hello world");
  });
  test("title and comment fields retain the ordinary FluentTyper helper", async () => {
    await evaluate('predictions=["hello"]');
    for (const selector of ["#title", "#comment"]) {
      await page.click(selector);
      await page.keyboard.type("hel");
      await waitUntil("generic popup", () =>
        page.evaluate(() =>
          Array.from(document.querySelectorAll<HTMLElement>('[id^="ft-menu-"]')).some(
            (menu) => menu.id !== "ft-menu--1" && menu.style.display === "block",
          ),
        ),
      );
      await page.keyboard.press("Tab");
      await waitUntil("generic completion", () =>
        page.$eval(
          selector,
          (el) => (el as HTMLInputElement | HTMLTextAreaElement).value === "hello",
        ),
      );
    }
    expect((await model()).text).toBe("");
    expect((await model()).pastes).toBe(0);
  });
  test("the shared menu honors existing theme variables", async () => {
    // The variable set below is the light one; a dark-mode developer machine reads another.
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
    await page.evaluate(() => {
      document.documentElement.style.setProperty(
        "--ft-theme-suggestion-bg-light",
        "rgb(12, 34, 56)",
      );
    });
    await seed("hel", ["hello"]);
    expect(
      await page.$eval(
        "#ft-menu--1",
        (el) =>
          getComputedStyle(el.shadowRoot!.querySelector(".ft-suggestion-panel")!).backgroundColor,
      ),
    ).toBe("rgb(12, 34, 56)");
  });
  test("digit shortcuts select the requested suggestion", async () => {
    await seed("hel", ["hello", "help"]);
    await page.keyboard.press("2");
    await expectText("help");
  });
  test("arrow navigation and Enter acceptance", async () => {
    await seed("hel", ["hello", "help"]);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expectText("help");
  });
  // Hiding and re-rendering the menu for every arrow press replays the panel's pop-in
  // animation, which the user sees as the popup blinking.
  test("arrow navigation moves the highlight without re-rendering the menu", async () => {
    await seed("hel", ["hello", "help"]);
    await page.evaluate(() => {
      const w = window as unknown as { hides: number };
      w.hides = 0;
      const menu = document.querySelector<HTMLElement>("#ft-menu--1")!;
      menu.shadowRoot!.querySelector("li")!.setAttribute("data-kept", "true");
      new MutationObserver(() => {
        if (menu.style.display === "none") w.hides++;
      }).observe(menu, { attributes: true, attributeFilter: ["style"] });
    });
    await page.keyboard.press("ArrowDown");
    await waitUntil("the highlight to move", () =>
      page.$eval("#ft-menu--1", (el) =>
        el.shadowRoot!.querySelectorAll("li")[1].classList.contains("highlight"),
      ),
    );
    expect(
      await page.$eval("#ft-menu--1", (el) => [
        el.shadowRoot!.querySelector("li")!.getAttribute("data-kept"),
        el.shadowRoot!.querySelectorAll("li.highlight").length,
        (window as unknown as { hides: number }).hides,
      ]),
    ).toEqual(["true", 1, 0]);
  });
  // Any second render of unchanged suggestions hides and re-shows the menu, replaying its
  // pop-in animation: the popup blinks once, shortly after it appears.
  test.each([[[]], [["englishTypoWhitelistCorrection"]]])(
    "the menu is rendered once for one set of suggestions (rules: %p)",
    async (rules) => {
      await evaluate(
        `predictions=["hello","help"];startDocs({enabledGrammarRules:${JSON.stringify(rules)}})`,
      );
      await page.evaluate(() => {
        const w = window as unknown as { renders: string[]; model: { text: string } };
        w.renders = [];
        const menu = document.querySelector<HTMLElement>("#ft-menu--1")!;
        new MutationObserver((records) => {
          if (records.some((r) => r.addedNodes.length)) w.renders.push(w.model.text);
        }).observe(menu.shadowRoot!.querySelector("ul")!, { childList: true });
      });
      await page.keyboard.type("hel", { delay: TYPING_DELAY_MS });
      await waitUntil("completion", () =>
        evaluate<boolean>(
          "document.querySelector('iframe').hasAttribute('data-ft-docs-key-state')",
        ),
      );
      // Long enough for the idle trigger (240ms) and several polls (200ms each).
      await sleep(800);
      const renders = await page.evaluate(
        () => (window as unknown as { renders: string[] }).renders,
      );
      expect(renders.filter((text) => text === "hel")).toEqual(["hel"]);
      expect((await evaluate<unknown[]>("requests")).length).toBeLessThanOrEqual(3);
    },
  );
  test("space acceptance follows the configured setting", async () => {
    await seed("hel", ["hello "], { autocomplete: true });
    await page.keyboard.press("Space");
    await expectText("hello ");
  });
  test("multiline snippets preserve their line breaks", async () => {
    await seed("brb", ["Hello,\n\nBartosz\n"]);
    await page.keyboard.press("Tab");
    await expectText("Hello,\n\nBartosz\n");
  });
  test("next-word prediction uses the shared coordinator", async () => {
    await seed("Hello ", ["world "]);
    await page.keyboard.press("Tab");
    await expectText("Hello world ");
    expect((await evaluate<Array<{ text: string }>>("requests")).at(-1)?.text).toContain("Hello ");
  });
  test("inline mode renders an owned ghost and accepts it", async () => {
    await seed("hel", ["hello"], { inline_suggestion: true });
    expect(await page.$(".ft-suggestion-inline")).not.toBeNull();
    expect(
      await page.$eval(".ft-suggestion-inline", (el) => parseFloat(getComputedStyle(el).maxWidth)),
    ).toBeGreaterThan(20);
    expect(await page.$eval(".ft-suggestion-inline", (el) => getComputedStyle(el).whiteSpace)).toBe(
      "pre",
    );
    await page.keyboard.press("Tab");
    await expectText("hello");
  });
  test("inline text expansion previews as a replacement", async () => {
    await seed("brb", ["be right back"], { inline_suggestion: true });
    expect(await page.$eval(".ft-suggestion-inline", (el) => el.textContent)).toBe(
      " → be right back",
    );
    await page.keyboard.press("Tab");
    await expectText("be right back");
  });
  test("explicit noncollapsed selection replacement", async () => {
    await seed("The bad phrase.", ["good sentence"], {}, 14, 4);
    await page.keyboard.press("Tab");
    await expectText("The good sentence.");
  });
  test("mouse acceptance retains editor focus", async () => {
    await seed("hel", ["hello"]);
    await page.locator("#ft-menu--1 >>> li").click();
    await expectText("hello");
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("IFRAME");
  });
  test("ignored writes are never learned or retried", async () => {
    await seed("helo", ["hello"]);
    await page.evaluate(() => {
      (window as unknown as { model: { mode: string } }).model.mode = "ignore";
    });
    await page.keyboard.press("Tab");
    await waitUntil(
      "unverified notice",
      async () =>
        (await page.$eval('[role="status"]', (el) => el.textContent))?.includes(
          "could not be verified",
        ) ?? false,
    );
    expect((await evaluate<string[]>("events")).includes("accepted")).toBe(false);
    expect((await model()).pastes).toBe(1);
  });
  test("native undo observation reverses personalization once", async () => {
    await seed("helo", ["hello"]);
    await page.keyboard.press("Tab");
    await expectText("hello");
    await waitUntil("learning", () => evaluate<boolean>('events.includes("learned")'));
    await page.evaluate(() =>
      (window as unknown as { setModel: (text: string) => void }).setModel("helo"),
    );
    await waitUntil("reversal", () => evaluate<boolean>('events.includes("reverted")'));
    expect((await evaluate<string[]>("events")).filter((v) => v === "reverted")).toHaveLength(1);
  });
  test("accepted snippet expansions are not learned, exact shortcuts are left to the background", async () => {
    try {
      // Partial shortcut "em" -> "email": labelled, so never sent for learning.
      await evaluate('snippetShortcuts=["email"]');
      await seed("em", ["private@example.com"]);
      await page.keyboard.press("Tab");
      await expectText("private@example.com");
      await waitUntil("accepted statistics", () =>
        evaluate<boolean>('events.includes("accepted")'),
      );
      expect((await evaluate<string[]>("events")).includes("learned")).toBe(false);
      // Exact shortcut: unlabelled; the background's exact-trigger check excludes it.
      await evaluate("snippetShortcuts=[null]");
      await seed("email", ["private@example.com"]);
      await page.keyboard.press("Tab");
      await waitUntil("learning", () => evaluate<boolean>('events.includes("learned")'));
    } finally {
      await evaluate("snippetShortcuts=[]");
    }
  });
  test("IME composition suppresses accepting suggestions", async () => {
    await seed("hel", ["hello"]);
    await page
      .frames()[1]
      .evaluate(() =>
        document.activeElement!.dispatchEvent(
          new CompositionEvent("compositionstart", { bubbles: true }),
        ),
      );
    expect(
      await page.$eval("iframe", (frame) => frame.hasAttribute("data-ft-docs-key-state")),
    ).toBe(false);
  });
  test("the shared local grammar catalog performs automatic correction", async () => {
    await startGrammar(["englishTypoWhitelistCorrection"]);
    await page.keyboard.type("teh ");
    await expectText("the ");
    expect((await evaluate<string[]>("events")).includes("accepted")).toBe(false);
  });
  // The readable context is a window around the caret, so in a long document it starts at
  // an arbitrary cut. Gating all of grammar on finding a line break inside that window
  // turned every paragraph longer than the window - an ordinary long document - into one
  // where nothing was corrected at all.
  test("corrections still run where the context window starts mid-paragraph", async () => {
    await startGrammar(["englishTypoWhitelistCorrection", "capitalizeSentenceStart"]);
    const paragraph = "lorem ipsum dolor sit amet ".repeat(500);
    expect(paragraph.length).toBeGreaterThan(MAX_CONTEXT);
    await page.evaluate((text) => {
      const fixture = window as unknown as {
        setModel: (value: string, a: number, f: number) => void;
        focusEditor: () => void;
      };
      fixture.setModel(text, text.length, text.length);
      fixture.focusEditor();
    }, paragraph);
    await page.keyboard.type("teh ", { delay: TYPING_DELAY_MS });
    await expectText(`${paragraph}the `);
  });
  // Writing to Docs means setting the user's real selection and then pasting over it. If
  // anything is awaited in between, a keystroke arriving in that gap is typed INTO the
  // selected range and destroys the word being corrected. The correction may be lost -
  // that is only latency - but the text must never come out mangled.
  test("a keystroke during an in-flight correction never destroys text", async () => {
    await startGrammar(["englishTypoWhitelistCorrection"]);
    await page.evaluate(() => {
      (window as unknown as { annotateDelayMs: number }).annotateDelayMs = 40;
    });
    // Each pause lands the next keystroke at a different point of the write: 120ms and
    // 140ms used to fall between selecting the range and pasting over it, turning
    // "teh " + "X" into "tX ", and 160ms fell after the paste but before the caret was
    // put back, giving "theX ".
    for (const pause of [120, 140, 160]) {
      await page.evaluate(() => {
        const fixture = window as unknown as {
          setModel: (value: string, a: number, f: number) => void;
          focusEditor: () => void;
        };
        fixture.setModel("", 0, 0);
        fixture.focusEditor();
      });
      await page.keyboard.type("teh ");
      await sleep(pause);
      await page.keyboard.type("X");
      // A correction may land or not, so no state change marks the end. Wait past the write.
      await sleep(600);
      expect([`the X`, `teh X`]).toContain((await model()).text);
    }
  });
  // Reading the model costs one round trip, and on a large document that round trip can
  // be longer than the gap between keystrokes - so no read ever completes inside a
  // sentence. A read that spanned a keystroke is still a self-consistent model and a
  // perfectly good baseline; discarding it left long documents uncorrected entirely.
  test("corrections survive a model read slower than the typing", async () => {
    await startGrammar(["englishTypoWhitelistCorrection"]);
    await page.evaluate(() => {
      (window as unknown as { annotateDelayMs: number }).annotateDelayMs = 120;
    });
    await page.keyboard.type("teh cat ", { delay: 90 });
    await expectText("the cat ");
  });
  // When no read completes for the whole sentence, every position since the last baseline
  // has to be replayed at once. Capping that at 64 and judging only the caret beyond it
  // wrote off the rest of the sentence permanently.
  test("a correction survives a sentence longer than the replay window", async () => {
    await startGrammar(["englishTypoWhitelistCorrection"]);
    await page.evaluate(() => {
      (window as unknown as { annotateDelayMs: number }).annotateDelayMs = 300;
    });
    const rest = "cat sat on the mat and looked at the dog for a while longer now ok ";
    expect(rest.length).toBeGreaterThan(64);
    await page.keyboard.type(`teh ${rest}`, { delay: 15 });
    await expectText(`the ${rest}`);
  });
  // The readable window slides with the caret once the document outgrows it, so the two
  // snapshots of a burst no longer begin at the same offset. Comparing them by position
  // within their own window meant replay never ran at all in a long document, and a
  // correction landed only if a read AND a write fitted between two keystrokes.
  test("a burst is still caught up in a document longer than the window", async () => {
    await startGrammar(["englishTypoWhitelistCorrection"]);
    const paragraph = "lorem ipsum dolor sit amet ".repeat(500);
    expect(paragraph.length).toBeGreaterThan(MAX_CONTEXT);
    await page.evaluate((text) => {
      const fixture = window as unknown as {
        setModel: (value: string, a: number, f: number) => void;
        focusEditor: () => void;
        annotateDelayMs: number;
      };
      fixture.setModel(text, text.length, text.length);
      fixture.focusEditor();
      fixture.annotateDelayMs = 40;
    }, paragraph);
    // Let the adapter see the document once, as it would have long before the user types.
    await waitUntil("a first model read", async () => (await model()).text === paragraph);
    await sleep(300);
    await page.keyboard.type("teh cat sat down ", { delay: 25 });
    await expectText(`${paragraph}the cat sat down `);
  });
  // Rules see the text before the caret, and in a long document that was the whole 8KB
  // window. Measurement formatting refuses any context over 512 characters, so it never
  // fired anywhere but at the top of a short document.
  test("measurement formatting still runs deep inside a long document", async () => {
    await startGrammar(["measurementUnitFormatting"]);
    const paragraph = "lorem ipsum dolor sit amet ".repeat(500);
    expect(paragraph.length).toBeGreaterThan(MAX_CONTEXT);
    await page.evaluate((text) => {
      const fixture = window as unknown as {
        setModel: (value: string, a: number, f: number) => void;
        focusEditor: () => void;
      };
      fixture.setModel(text, text.length, text.length);
      fixture.focusEditor();
    }, paragraph);
    await page.keyboard.type("10kg ", { delay: TYPING_DELAY_MS });
    await expectText(`${paragraph}10 kg `);
  });
  // Typing does not pause for the model read, so by the time the text comes back the
  // boundary that earned the correction is several keystrokes behind the caret. The whole
  // phrase is typed as one burst here: without replaying the skipped positions only the
  // final caret is ever judged, and the correction is lost.
  test("a correction is still made when the burst runs past it", async () => {
    await startGrammar(["englishTypoWhitelistCorrection"]);
    await page.keyboard.type("teh cat sat down ", { delay: 0 });
    await expectText("the cat sat down ");
  });
  // The same burst on a host several times slower: no model read finishes between two
  // keystrokes, so the correction rests entirely on replay from the pre-burst baseline.
  test("a correction is still made when every read loses to the burst", async () => {
    await page.emulateCPUThrottling(6);
    await startGrammar(["englishTypoWhitelistCorrection"]);
    await page.keyboard.type("teh cat sat down ", { delay: 0 });
    await expectText("the cat sat down ");
  });
  // A correction that the host rewrites on insertion (Docs turns a pasted no-break
  // space into an ordinary one) used to fail verification, so the caret was never
  // moved off the spot the paste left it and everything typed next landed mid-word.
  test("the caret follows a correction the host rewrites on insertion", async () => {
    await startGrammar(["measurementUnitFormatting"]);
    await page.keyboard.type("10kg ", { delay: TYPING_DELAY_MS });
    await expectText("10 kg ");
    const caret = await page.evaluate(
      () => (window as unknown as { model: { anchor: number; focus: number } }).model,
    );
    expect([caret.anchor, caret.focus]).toEqual([6, 6]);
    await page.keyboard.type("x", { delay: TYPING_DELAY_MS });
    await expectText("10 kg x");
  });
  // A text diff does not say the user typed it. Only Ctrl/Cmd+V is recognisable from the
  // key, so a paste from the menu or Shift+Insert used to reach the next read unmarked and
  // be replayed as typing, rewriting text the user never typed.
  test.each([
    ["the Edit menu", null],
    ["Shift+Insert", { key: "Insert", shiftKey: true }],
    ["Ctrl+V", { key: "v", ctrlKey: true }],
  ] as Array<[string, KeyboardEventInit | null]>)(
    "a paste from %s is never replayed as typing",
    async (_name, key) => {
      await startGrammar(["englishTypoWhitelistCorrection", "measurementUnitFormatting"]);
      await page.frames()[1].evaluate((init) => {
        const input = document.querySelector("#input")!;
        if (init) input.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true }));
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "teh 10kg cat");
        input.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true }));
      }, key);
      // A paste that is not replayed changes nothing. Wait past several polls before the check.
      await sleep(700);
      expect(await model()).toMatchObject({ text: "teh 10kg cat", pastes: 1 });
      // Typing resumes as typing once the paste has been accounted for.
      await page.keyboard.type(" teh ", { delay: TYPING_DELAY_MS });
      await expectText("teh 10kg cat the ");
    },
  );
  // The last position of a replayed run is the caret itself. After an earlier correction
  // lands, the key events that would have triggered it are gone, so it was judged with no
  // triggers at all - that is, not judged - and then marked as done.
  test("a burst ending exactly on a second correction gets both", async () => {
    await startGrammar(["englishTypoWhitelistCorrection"]);
    await page.evaluate(() => {
      (window as unknown as { annotateDelayMs: number }).annotateDelayMs = 40;
    });
    await page.keyboard.type("teh teh ", { delay: 0 });
    await expectText("the the ");
  });
  // Trimming the context to 512 characters is not the same as losing the boundary: a real
  // line break or full stop a few characters back is still right there in what is left.
  test.each([
    ["capitalizeAfterLineBreak", `${"a".repeat(600)}\n`, "hello ", "Hello "],
    ["capitalizeSentenceStart", `${"lorem ".repeat(100)}done. `, "next ", "Next "],
    ["capitalizeAfterLineBreak", `${"lorem ipsum ".repeat(1200)}\n`, "hello ", "Hello "],
    ["capitalizeSentenceStart", `${"lorem ipsum ".repeat(1200)}done. `, "next ", "Next "],
    // The cut is not a beginning: nothing here says this word opens a sentence.
    ["capitalizeSentenceStart", `${"a".repeat(600)}${" ".repeat(520)}`, "next ", "next "],
  ])("%s still sees a real boundary %#  past the context cut", async (rule, before, keys, out) => {
    await startGrammar([rule]);
    const text = before.replace("\\n", "\n");
    await page.evaluate((value) => {
      const fixture = window as unknown as {
        setModel: (value: string, a: number, f: number) => void;
        focusEditor: () => void;
      };
      fixture.setModel(value, value.length, value.length);
      fixture.focusEditor();
    }, text);
    await page.keyboard.type(keys, { delay: TYPING_DELAY_MS });
    // The last case expects no edit. Wait so that a wrong correction has time to land.
    await sleep(500);
    await expectText(text + out);
  });
  // A replayed boundary is judged where it was typed, so what followed it THEN is what
  // counts. Handing it the rest of the burst as if it had already been there tripped the
  // measurement rule's guard against editing mid-text.
  test.each([
    ["10kg cat ", "10 kg cat "],
    ["10kg and 5km ok ", "10 kg and 5 km ok "],
  ])("a measurement is formatted when the burst %p runs past it", async (keys, expected) => {
    await startGrammar(["measurementUnitFormatting"]);
    await page.evaluate(() => {
      (window as unknown as { annotateDelayMs: number }).annotateDelayMs = 40;
    });
    await page.keyboard.type(keys, { delay: 0 });
    await expectText(expected);
  });
  test("a measurement typed in front of existing text is still left alone", async () => {
    await startGrammar(["measurementUnitFormatting"]);
    await page.evaluate(() => {
      const fixture = window as unknown as {
        setModel: (value: string, a: number, f: number) => void;
        focusEditor: () => void;
        annotateDelayMs: number;
      };
      fixture.setModel("cat", 0, 0);
      fixture.focusEditor();
      fixture.annotateDelayMs = 40;
    });
    await page.keyboard.type("10kg and ", { delay: 0 });
    // The measurement must stay as typed. Wait so that a wrong correction has time to land.
    await sleep(700);
    expect(await model()).toMatchObject({ text: "10kg and cat", pastes: 0 });
  });
  test("every typing rule is covered by a Docs typing case", async () => {
    const covered = new Set(GRAMMAR_CASES.map(([ruleId]) => ruleId));
    expect(TYPING_RULE_IDS.filter((ruleId) => !covered.has(ruleId))).toEqual([]);
  });
  // Docs must correct exactly what an ordinary page corrects. Every catalog rule is
  // typed through the real cross-world path and compared against the generic helper
  // on the same fixture, so a Docs-only regression cannot pass unnoticed again.
  test.each(GRAMMAR_CASES)(
    "grammar rule %s behaves the same in Docs",
    async (ruleId, typed, expected, genericExpected = expected) => {
      await startGrammar([ruleId]);
      await page.evaluate(() => {
        const fixture = window as unknown as {
          setModel: (text: string, a: number, f: number) => void;
          focusEditor: () => void;
        };
        fixture.setModel("", 0, 0);
        fixture.focusEditor();
      });
      await page.keyboard.type(typed, { delay: TYPING_DELAY_MS });
      await expectText(expected);

      await page.focus("#comment");
      await page.keyboard.type(typed, { delay: TYPING_DELAY_MS });
      await waitUntil(
        `generic parity for ${ruleId}`,
        async () =>
          (await page.$eval("#comment", (field) => (field as HTMLTextAreaElement).value)) ===
          genericExpected,
      );
    },
  );
  test("multiple visible carets use a fixed palette without choosing a collaborator", async () => {
    await page.evaluate(() => {
      const remote = document.querySelector(".kix-cursor-caret")!.cloneNode(true) as HTMLElement;
      remote.style.left = "500px";
      document.body.appendChild(remote);
    });
    await seed("hel", ["hello"], { inline_suggestion: true });
    expect(await page.$(".ft-suggestion-inline")).toBeNull();
    await page.keyboard.press("Tab");
    await expectText("hello");
  });
  test("a colored collaborator caret does not displace the local caret anchor", async () => {
    await page.evaluate(() => {
      const remote = document.querySelector(".kix-cursor-caret")!.cloneNode(true) as HTMLElement;
      remote.style.left = "500px";
      remote.style.borderLeft = "2px solid rgb(66, 133, 244)";
      document.body.appendChild(remote);
    });
    await seed("hel", ["hello"], { inline_suggestion: true });
    expect(await page.$(".ft-suggestion-inline")).not.toBeNull();
    await page.keyboard.press("Tab");
    await expectText("hello");
  });
  test("RTL text uses logical offsets and a direction-aware menu", async () => {
    await page.$eval(".kix-cursor-caret", (element) => {
      (element as HTMLElement).style.direction = "rtl";
    });
    await seed("של", ["שלום"], { inline_suggestion: true });
    await page.keyboard.press("Tab");
    await expectText("שלום");
  });
  test("offline fixture uses no network service for local suggestions", async () => {
    await page.setOfflineMode(true);
    await seed("hel", ["hello"]);
    await page.keyboard.press("Tab");
    await expectText("hello");
  });
  test("document tab changes invalidate the old snapshot before editing", async () => {
    await seed("helo", ["hello"]);
    await page.evaluate(() => {
      (window as unknown as { fixtureScope: string }).fixtureScope += "&changed-tab=2";
    });
    await page.keyboard.press("Tab");
    await waitUntil("fresh prediction after rejection", () =>
      evaluate<boolean>("requests.length > 1"),
    );
    expect((await model()).pastes).toBe(0);
  });
  test("late acknowledged writes recover and learn only once", async () => {
    await seed("helo", ["hello"]);
    await page.evaluate(() => {
      (window as unknown as { model: { mode: string } }).model.mode = "ignore";
    });
    await page.keyboard.press("Tab");
    await waitUntil(
      "uncertain edit",
      async () =>
        (await page.$eval('[role="status"]', (el) => el.textContent))?.includes(
          "could not be verified",
        ) ?? false,
    );
    await page.evaluate(() =>
      (window as unknown as { setModel: (text: string) => void }).setModel("hello"),
    );
    await waitUntil("late acceptance", () => evaluate<boolean>('events.includes("accepted")'));
    expect((await model()).pastes).toBe(1);
    expect((await evaluate<string[]>("events")).filter((v) => v === "accepted")).toHaveLength(1);
  });
  async function reviewPanel() {
    return page.evaluate(() => {
      const root = document.querySelector("[data-fluenttyper-review]")?.shadowRoot;
      return {
        open: !!root,
        status: root?.querySelector(".status")?.textContent ?? "",
        scope: root?.querySelector(".scope")?.textContent ?? "",
        notes: root?.querySelector(".notes")?.textContent ?? "",
        items: Array.from(root?.querySelectorAll<HTMLElement>(".item") ?? []).map(
          (item) => item.querySelector(".change")?.textContent ?? "",
        ),
        fixAllHidden: root?.querySelector<HTMLElement>("[data-action=fix-all]")?.hidden ?? true,
        cardOpen: !(root?.querySelector<HTMLElement>(".card")?.hidden ?? true),
      };
    });
  }
  async function clickInReview(selector: string) {
    await page.evaluate((selectorInner) => {
      document
        .querySelector("[data-fluenttyper-review]")
        ?.shadowRoot?.querySelector<HTMLElement>(selectorInner)
        ?.click();
    }, selector);
  }
  test("review lists findings from the logical model and applies one verified edit", async () => {
    await startGrammar([]);
    await page.evaluate(() => {
      const f = window as unknown as { setModel: (text: string) => void; focusEditor: () => void };
      f.setModel("We saw teh cat and teh dog.");
      f.focusEditor();
    });
    await evaluate("startReview()");
    await waitUntil(
      "docs review findings",
      async () => (await reviewPanel()).status === "Issues: 2",
    ).catch(async (error) => {
      throw new Error(`${String(error)} ${JSON.stringify(await reviewPanel())}`);
    });
    const panel = await reviewPanel();
    expect(panel.items).toEqual(["teh \u2192 the", "teh \u2192 the"]);
    // No canvas geometry: honest panel-only findings, and no Docs batch.
    expect(panel.notes).toContain("Google Docs: findings are listed here");
    expect(panel.fixAllHidden).toBe(true);
    expect((await model()).pastes).toBe(0);

    await clickInReview(".item");
    await waitUntil("docs card", async () => (await reviewPanel()).cardOpen);
    await clickInReview(".card [data-action=apply]");
    await expectText("We saw the cat and teh dog.");
    // One minimal paste through the transaction; the other occurrence is untouched.
    expect((await model()).pastes).toBe(1);
    await waitUntil(
      "docs recheck",
      async () => (await reviewPanel()).status === "Fixed: 1. Issues: 1",
    );
    await evaluate("review.dispose()");
    expect((await reviewPanel()).open).toBe(false);
  });
  test("review reads a long document whole, far from the caret and with all of it selected", async () => {
    await startGrammar([]);
    // About 40,000 characters: well past the typing window around the caret.
    const filler = "Plenty of fine prose here. ".repeat(1500);
    const text = `Where wa it?  We saw teh cat.\n${filler}The end.`;
    await page.evaluate((value) => {
      const f = window as unknown as {
        setModel: (text: string, anchor?: number, focus?: number) => void;
        focusEditor: () => void;
      };
      f.setModel(value);
      f.focusEditor();
    }, text);
    await evaluate("startReview()");
    await waitUntil("whole-document findings", async () =>
      (await reviewPanel()).items.includes("teh \u2192 the"),
    ).catch(async (error) => {
      throw new Error(`${String(error)} ${JSON.stringify(await reviewPanel())}`);
    });
    let panel = await reviewPanel();
    expect(panel.items).toEqual(["it?␣␣We \u2192 it?␣We", "teh \u2192 the"]);
    expect(panel.notes).not.toContain("outside");
    await evaluate("review.dispose()");

    // Select all: the whole document is the scope, not a refused selection.
    await page.evaluate((length) => {
      (window as unknown as { setModel: (t: string, a: number, f: number) => void }).setModel(
        (window as unknown as { model: { text: string } }).model.text,
        0,
        length,
      );
    }, text.length);
    await evaluate("startReview()");
    await waitUntil("select-all findings", async () =>
      (await reviewPanel()).items.includes("teh \u2192 the"),
    ).catch(async (error) => {
      throw new Error(`${String(error)} ${JSON.stringify(await reviewPanel())}`);
    });
    panel = await reviewPanel();
    expect(panel.items).toEqual(["it?␣␣We \u2192 it?␣We", "teh \u2192 the"]);
    expect((await model()).pastes).toBe(0);
    await evaluate("review.dispose()");
  });
  test("review highlights findings where Docs shows their text, and a click opens the card", async () => {
    await startGrammar([]);
    const text = "We saw teh cat and teh dog.\nThe end is near teh river.";
    await page.evaluate((value) => {
      const f = window as unknown as {
        docsRuns: object;
        setModel: (text: string) => void;
        focusEditor: () => void;
      };
      // Like Docs: list numbers as runs of their own, DOM order unlike reading order.
      f.docsRuns = { markers: true, shuffle: true };
      f.setModel(value);
      f.focusEditor();
    }, text);
    await evaluate("startReview()");
    await waitUntil("docs findings", async () => (await reviewPanel()).status === "Issues: 3");
    // Where the canvas draws each "teh": 20px in, on its line, 16px Arial.
    const expected = await page.evaluate((value) => {
      const canvas = document.querySelector("canvas")!;
      const box = canvas.getBoundingClientRect();
      const ctx = canvas.getContext("2d")!;
      ctx.font = "16px Arial";
      const spots: Array<{ left: number; top: number; width: number }> = [];
      value.split("\n").forEach((line, row) => {
        for (let at = line.indexOf("teh"); at >= 0; at = line.indexOf("teh", at + 1)) {
          spots.push({
            left: box.left + canvas.clientLeft + 20 + ctx.measureText(line.slice(0, at)).width,
            top: box.top + canvas.clientTop + 60 + row * 24 - 16,
            width: ctx.measureText("teh").width,
          });
        }
      });
      return spots;
    }, text);
    const marks = async () =>
      page.evaluate(() =>
        Array.from(
          document
            .querySelector("[data-fluenttyper-review]")!
            .shadowRoot!.querySelectorAll<HTMLElement>(".mark"),
        ).map((mark) => {
          const rect = mark.getBoundingClientRect();
          return { left: rect.left, top: rect.top, width: rect.width };
        }),
      );
    await waitUntil("docs highlights", async () => (await marks()).length === 3);
    const painted = (await marks()).sort((a, b) => a.top - b.top || a.left - b.left);
    painted.forEach((mark, index) => {
      expect(Math.abs(mark.left - expected[index].left)).toBeLessThan(2);
      expect(Math.abs(mark.width - expected[index].width)).toBeLessThan(2);
      expect(Math.abs(mark.top - expected[index].top)).toBeLessThan(4);
    });
    // Highlighted: no "listed here only" note.
    expect((await reviewPanel()).notes).not.toContain("Google Docs: findings are listed here");
    // A click on the second line's "teh" opens its card; Docs still gets the click.
    const target = expected[2];
    await page.mouse.click(target.left + target.width / 2, target.top + 10);
    await waitUntil("docs card from a click", async () => (await reviewPanel()).cardOpen);
    // Keys go to Docs' own frame: Escape there closes the card and never reaches Docs.
    await page.evaluate(() => (window as unknown as { focusEditor: () => void }).focusEditor());
    await page.keyboard.press("Escape");
    await waitUntil("card closed by Escape", async () => !(await reviewPanel()).cardOpen);
    await page.mouse.click(target.left + target.width / 2, target.top + 10);
    await waitUntil("docs card again", async () => (await reviewPanel()).cardOpen);
    await clickInReview(".card [data-action=apply]");
    await expectText("We saw teh cat and teh dog.\nThe end is near the river.");
    // The page redraws its runs; the two findings left are measured again.
    await waitUntil("remeasured highlights", async () => (await marks()).length === 2);
    const left = (await marks()).sort((a, b) => a.left - b.left);
    expect(Math.abs(left[0].left - expected[0].left)).toBeLessThan(2);
    // A change with no keystroke (a collaborator, a menu command) is picked up
    // once Docs re-renders the page; with focus in the panel Docs cannot be
    // read, so it is picked up when focus returns to the document.
    await page.evaluate(() =>
      (window as unknown as { setModel: (text: string) => void }).setModel(
        "We saw teh cat and teh dog.\nThe end is near the river teh end.",
      ),
    );
    // While focus is in the panel, no recheck may occur. Wait past several re-render polls.
    await sleep(1000);
    expect((await reviewPanel()).status).toBe("Fixed: 1. Issues: 2");
    await page.evaluate(() => (window as unknown as { focusEditor: () => void }).focusEditor());
    await waitUntil(
      "docs recheck without a keystroke",
      async () => (await reviewPanel()).status === "Issues: 3",
    );
    await waitUntil("new highlight", async () => (await marks()).length === 3);
    await evaluate("review.dispose()");
  });
  test("without Docs' text runs the review lists findings only, and says so", async () => {
    await startGrammar([]);
    await page.evaluate(() => {
      const f = window as unknown as { setModel: (text: string) => void; focusEditor: () => void };
      f.setModel("We saw teh cat.");
      f.focusEditor();
    });
    await evaluate("startReview()");
    await waitUntil("docs findings", async () => (await reviewPanel()).status === "Issues: 1");
    expect((await reviewPanel()).notes).toContain("Google Docs: findings are listed here");
    const marks = await page.evaluate(
      () =>
        document.querySelector("[data-fluenttyper-review]")!.shadowRoot!.querySelectorAll(".mark")
          .length,
    );
    expect(marks).toBe(0);
    await evaluate("review.dispose()");
  });
  test("review in Docs pauses typing corrections and refuses a stale fix", async () => {
    await startGrammar(["englishTypoWhitelistCorrection"]);
    await page.evaluate(() => {
      const f = window as unknown as { setModel: (text: string) => void; focusEditor: () => void };
      f.setModel("See teh plan.");
      f.focusEditor();
    });
    await evaluate("startReview()");
    await waitUntil("docs review", async () => (await reviewPanel()).status === "Issues: 1");
    // Typing grammar is paused while reviewing: "teh " typed now stays as typed.
    await page.keyboard.type(" teh ", { delay: TYPING_DELAY_MS });
    await expectText("See teh plan. teh ");
    // The document changed after the scan: the old fix must not be written.
    await page.evaluate(() => {
      (window as unknown as { setModel: (text: string) => void }).setModel("Now teh changed.");
    });
    await clickInReview(".item");
    await clickInReview(".card [data-action=apply]");
    await waitUntil("stale or rechecked", async () => {
      const panel = await reviewPanel();
      return panel.status.includes("Issues") && !panel.status.startsWith("Fixed");
    });
    expect((await model()).text).toBe("Now teh changed.");
    expect((await model()).pastes).toBe(0);
    await evaluate("review.dispose()");
    // Closing re-reads the document; typing corrections resume once that read lands.
    await waitUntil("docs resumed", () =>
      evaluate<boolean>("!docs.reviewActive && !docs.reading && !!docs.snapshot"),
    );
    // After the review, typing corrections resume.
    await page.evaluate(() => {
      const f = window as unknown as { setModel: (text: string) => void; focusEditor: () => void };
      f.setModel("");
      f.focusEditor();
    });
    await page.keyboard.type("teh ", { delay: TYPING_DELAY_MS });
    await expectText("the ");
  });
  test("an open review rechecks when the document is typed into", async () => {
    await startGrammar(["englishTypoWhitelistCorrection"]);
    await page.evaluate(() => {
      const f = window as unknown as { setModel: (text: string) => void; focusEditor: () => void };
      f.setModel("See teh plan.");
      f.focusEditor();
    });
    await evaluate("startReview()");
    await waitUntil("docs review", async () => (await reviewPanel()).status === "Issues: 1");
    // Only Docs' input frame sees these keys; the panel is never touched.
    await page.keyboard.type(" teh ", { delay: TYPING_DELAY_MS });
    await expectText("See teh plan. teh ");
    // The typed "teh" is listed (its sentence-start capital too) without touching the panel.
    const typos = async () =>
      (await reviewPanel()).items.filter((item) => item === "teh \u2192 the").length;
    await waitUntil("recheck after typing", async () => (await typos()) === 2).catch(
      async (error) => {
        throw new Error(`${String(error)} ${JSON.stringify(await reviewPanel())}`);
      },
    );
    await evaluate("review.dispose()");
  });
  test("a review survives a settings restart made while its panel has focus", async () => {
    await startGrammar(["englishTypoWhitelistCorrection"]);
    await page.evaluate(() => {
      const f = window as unknown as { setModel: (text: string) => void; focusEditor: () => void };
      f.setModel("See teh plan.");
      f.focusEditor();
    });
    await evaluate("startReview()");
    await waitUntil("docs review", async () => (await reviewPanel()).status === "Issues: 1");
    // The keyboard moves into the review panel: Docs' input frame loses focus.
    await page.evaluate(() => {
      document
        .querySelector("[data-fluenttyper-review]")!
        .shadowRoot!.querySelector<HTMLElement>(".item")!
        .focus();
    });
    expect(await evaluate<string>("document.activeElement?.tagName ?? ''")).not.toBe("IFRAME");
    // A settings restart replaces the adapter while the panel still has focus.
    await evaluate('startDocs({ enabledGrammarRules: ["englishTypoWhitelistCorrection"] })');
    // Applying from the panel: the new adapter finds and focuses Docs itself.
    await clickInReview(".item");
    await waitUntil("docs card", async () => (await reviewPanel()).cardOpen);
    await clickInReview(".card [data-action=apply]");
    await expectText("See the plan.");
    // The model changes before the cross-world apply finishes. A programmatic
    // click restores keyboard focus to the panel only after that acknowledgement.
    await waitUntil("restart fix completed", async () =>
      (await reviewPanel()).status.includes("Fixed: 1."),
    );
    // Typing in Docs still rechecks the review, without touching the panel.
    await page.evaluate(() => {
      (window as unknown as { focusEditor: () => void }).focusEditor();
    });
    await page.keyboard.type(" teh ", { delay: TYPING_DELAY_MS });
    await expectText("See the plan. teh ");
    await waitUntil("recheck after restart", async () =>
      (await reviewPanel()).items.includes("teh \u2192 the"),
    ).catch(async (error) => {
      throw new Error(`${String(error)} ${JSON.stringify(await reviewPanel())}`);
    });
    await evaluate("review.dispose()");
  });
  test("a review keeps rechecking after Docs replaces its input frame", async () => {
    await startGrammar(["englishTypoWhitelistCorrection"]);
    await page.evaluate(() => {
      const f = window as unknown as { setModel: (text: string) => void; focusEditor: () => void };
      f.setModel("See teh plan.");
      f.focusEditor();
    });
    await evaluate("startReview()");
    await waitUntil("docs review", async () => (await reviewPanel()).status === "Issues: 1");
    // The panel takes focus, then Docs swaps in a new input frame.
    await page.evaluate(() => {
      document
        .querySelector("[data-fluenttyper-review]")!
        .shadowRoot!.querySelector<HTMLElement>(".item")!
        .focus();
      (window as unknown as { replaceInputFrame: () => void }).replaceInputFrame();
    });
    // Typing into the new frame, without any panel action, still rechecks.
    await page.evaluate(() => (window as unknown as { focusEditor: () => void }).focusEditor());
    await page.keyboard.type(" teh ", { delay: TYPING_DELAY_MS });
    await expectText("See teh plan. teh ");
    await waitUntil(
      "recheck after the frame was replaced",
      async () =>
        (await reviewPanel()).items.filter((item) => item === "teh \u2192 the").length === 2,
    ).catch(async (error) => {
      throw new Error(`${String(error)} ${JSON.stringify(await reviewPanel())}`);
    });
    await evaluate("review.dispose()");
  });
  test("a long document is reviewed around the cursor and reported as partial", async () => {
    await startGrammar([]);
    // About 69,000 characters: longer than a review read's 50,000-character window.
    const filler = "Plain words stay here. ".repeat(3000);
    await page.evaluate((text) => {
      const f = window as unknown as {
        setModel: (text: string) => void;
        focusEditor: () => void;
      };
      f.setModel(text);
      f.focusEditor();
    }, `Early teh line. ${filler}Late teh line.`);
    await evaluate("startReview()");
    await waitUntil(
      "docs window review",
      async () => (await reviewPanel()).status === "Issues: 1",
    ).catch(async (error) => {
      throw new Error(`${String(error)} ${JSON.stringify(await reviewPanel()).slice(0, 600)}`);
    });
    const panel = await reviewPanel();
    // Only the "teh" near the cursor is in the window; the early one is not claimed as checked.
    expect(panel.items).toEqual(["teh \u2192 the"]);
    expect(panel.scope).toBe("Part of the document");
    expect(panel.notes).toMatch(/Only the text around the cursor was reviewed; \d+ characters/);
    await evaluate("review.dispose()");
  });
  test("horizontal row menu navigates with Left/Right arrows and dismisses on Up/Down", async () => {
    await seed("hel", ["hello", "help", "helmet"], { horizontalSuggestions: true });
    const keyState = await page.$eval("iframe", (frame) =>
      frame.getAttribute("data-ft-docs-key-state"),
    );
    expect(keyState).toContain("ArrowLeft");
    expect(keyState).toContain("ArrowRight");
    expect(keyState).not.toContain("ArrowUp");

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Tab");
    await expectText("help");

    await seed("hel", ["hello", "help"], { horizontalSuggestions: true });
    await page.keyboard.press("ArrowDown");
    await waitUntil("horizontal menu dismissed on ArrowDown", () =>
      evaluate<boolean>("!document.querySelector('iframe').hasAttribute('data-ft-docs-key-state')"),
    );
  });
  test("disposing removes UI and keyboard interception", async () => {
    await seed("hel", ["hello"]);
    await evaluate("docs.dispose()");
    expect(await page.$("#ft-menu--1")).toBeNull();
    expect(
      await page.$eval("iframe", (frame) => frame.hasAttribute("data-ft-docs-key-state")),
    ).toBe(false);
  });
});

import { createEditor, setCaret } from "./codeContextTestUtils";
import { afterEach, beforeEach, describe, expect, jest, test, type Mock } from "bun:test";
import { installMainWorldStartController } from "../src/adapters/chrome/content-script/MainWorldStartController";
import {
  EARLY_TAB_ACCEPT_BRIDGE_TARGET_ATTR,
  EARLY_TAB_ACCEPT_ENTRY_ID_ATTR,
  EARLY_TAB_ACCEPT_ENABLED_ATTR,
  EARLY_TAB_ACCEPT_MESSAGE_TYPE,
  EARLY_TAB_ACCEPT_VISIBLE_ATTR,
} from "../src/adapters/chrome/content-script/suggestions/EarlyTabAcceptBridgeProtocol";
import {
  HOST_EDITOR_ENABLED_ATTR,
  HOST_EDITOR_ENABLED_EVENT,
} from "../src/adapters/chrome/content-script/suggestions/HostEditorBridgeProtocol";
import {
  installEarlyTabAcceptMainWorldBridge,
  uninstallEarlyTabAcceptMainWorldBridge,
} from "../src/adapters/chrome/content-script/suggestions/EarlyTabAcceptMainWorldBridge";

declare global {
  interface Window {
    __ftEarlyTabAcceptBridgeInstalled?: boolean;
  }
}

function createMenu(entryId: string, styles: Partial<CSSStyleDeclaration> = {}): HTMLDivElement {
  const menu = document.createElement("div");
  menu.id = `ft-menu-${entryId}`;
  menu.style.display = "block";
  Object.assign(menu.style, styles);
  return menu;
}

/** Sets the bridge markers on element. All markers are "true" unless overrides change them. */
function bridgeTarget(
  entryId: string,
  overrides: Record<string, string> = {},
  element: Element = createEditor(""),
): Element {
  const attributes = {
    "data-suggestion": "true",
    [EARLY_TAB_ACCEPT_ENABLED_ATTR]: "true",
    [EARLY_TAB_ACCEPT_BRIDGE_TARGET_ATTR]: "true",
    [EARLY_TAB_ACCEPT_ENTRY_ID_ATTR]: entryId,
    [EARLY_TAB_ACCEPT_VISIBLE_ATTR]: "true",
    ...overrides,
  };
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

function pressTab(target: EventTarget): KeyboardEvent {
  const event = new window.KeyboardEvent("keydown", {
    key: "Tab",
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

function acceptRequest(entryId: string) {
  return { source: "ft-early-tab-accept-request", type: EARLY_TAB_ACCEPT_MESSAGE_TYPE, entryId };
}

describe("EarlyTabAcceptMainWorldBridge", () => {
  let postMessageSpy: Mock<typeof window.postMessage>;

  beforeEach(() => {
    installEarlyTabAcceptMainWorldBridge(document);
    postMessageSpy = jest.spyOn(window, "postMessage");
  });

  afterEach(() => {
    postMessageSpy.mockRestore();
    document.querySelectorAll('[id^="ft-menu-"]').forEach((node) => node.remove());
    uninstallEarlyTabAcceptMainWorldBridge(document);
  });

  test("does not capture Tab when a linked site popup opens before observers run", () => {
    const input = bridgeTarget("race", { "aria-controls": "site-list" });
    const popup = document.createElement("div");
    popup.id = "site-list";
    popup.setAttribute("role", "listbox");
    popup.innerHTML = '<div role="option">Site choice</div>';
    for (const node of [popup, popup.firstElementChild!])
      node.getClientRects = () =>
        [
          { left: 10, top: 10, right: 20, bottom: 20, width: 10, height: 10 },
        ] as unknown as DOMRectList;
    document.body.append(createMenu("race"), popup);
    expect(pressTab(input).defaultPrevented).toBe(false);
    expect(postMessageSpy).not.toHaveBeenCalled();
  });

  test.each([
    ["page", document],
    ["window", window],
  ] as const)(
    "posts an early accept request before a later %s capture listener stops propagation",
    (_, captureTarget) => {
      const input = bridgeTarget("7");
      document.body.append(createMenu("7"));
      const captureBlocker = (event: Event) => {
        event.stopImmediatePropagation();
      };
      captureTarget.addEventListener("keydown", captureBlocker, true);

      const keydown = pressTab(input);

      expect(postMessageSpy).toHaveBeenCalledWith(acceptRequest("7"), "*");
      expect(keydown.defaultPrevented).toBe(true);
      captureTarget.removeEventListener("keydown", captureBlocker, true);
    },
  );

  test("does not post when there is no visible FluentTyper menu", () => {
    const input = bridgeTarget("7", { [EARLY_TAB_ACCEPT_VISIBLE_ATTR]: "false" });
    document.body.append(createMenu("7", { display: "none" }));

    expect(pressTab(input).defaultPrevented).toBe(false);
    expect(postMessageSpy).not.toHaveBeenCalled();
  });

  test("does not post when Tab acceptance is disabled for the managed target", () => {
    const input = bridgeTarget("11", { [EARLY_TAB_ACCEPT_ENABLED_ATTR]: "false" });
    document.body.append(createMenu("11"));

    expect(pressTab(input).defaultPrevented).toBe(false);
    expect(postMessageSpy).not.toHaveBeenCalled();
  });

  test("does not post for plain text inputs that should keep the regular Tab handler", () => {
    const input = bridgeTarget(
      "13",
      { [EARLY_TAB_ACCEPT_BRIDGE_TARGET_ATTR]: "false" },
      document.createElement("input"),
    );
    document.body.append(input, createMenu("13"));

    expect(pressTab(input).defaultPrevented).toBe(false);
    expect(postMessageSpy).not.toHaveBeenCalled();
  });

  test("does not post when the popup host was removed without clearing the visible flag", () => {
    const input = bridgeTarget("17");
    const menu = createMenu("17");
    document.body.append(menu);
    menu.remove();

    expect(pressTab(input).defaultPrevented).toBe(false);
    expect(postMessageSpy).not.toHaveBeenCalled();
  });

  test("does not post when the popup host is computed hidden without clearing the visible flag", () => {
    const input = bridgeTarget("19");
    document.body.append(createMenu("19", { visibility: "hidden" }));

    expect(pressTab(input).defaultPrevented).toBe(false);
    expect(postMessageSpy).not.toHaveBeenCalled();
  });

  test.each(['role="toolbar"', 'data-qa="emoji-picker"'])(
    "leaves Tab to a non-writing control with stale managed markers: %s",
    (attribute) => {
      const toolbar = document.createElement("div");
      toolbar.innerHTML = `<div ${attribute}></div>`;
      const input = bridgeTarget(
        "31",
        { "data-ft-avoid-conflicts": "false" },
        document.createElement("input"),
      );
      toolbar.firstElementChild!.append(input);
      document.body.append(toolbar, createMenu("31"));

      expect(pressTab(input).defaultPrevented).toBe(false);
      expect(postMessageSpy).not.toHaveBeenCalled();
    },
  );

  test("posts for a contenteditable body when the bridge markers live on the html root", () => {
    document.body.setAttribute("contenteditable", "true");
    Object.defineProperty(document.body, "isContentEditable", {
      value: true,
      configurable: true,
    });
    bridgeTarget("29", {}, document.documentElement);
    document.documentElement.append(createMenu("29"));

    const keydown = pressTab(document.body);

    expect(postMessageSpy).toHaveBeenCalledWith(acceptRequest("29"), "*");
    expect(keydown.defaultPrevented).toBe(true);
  });

  test("early Tab yields after a rendered prose suggestion moves into code", () => {
    const root = bridgeTarget(
      "context",
      { "data-ft-suggestion-context": "prose" },
      createEditor("<p>hel</p><code>hel</code>"),
    );
    document.body.append(createMenu("context"));
    setCaret(root.lastElementChild!.firstChild!);
    expect(pressTab(root).defaultPrevented).toBe(false);
  });

  test("falls back to the deep active element inside an open shadow root", () => {
    const host = document.createElement("div");
    document.body.append(host, createMenu("shadow"));
    const shadow = host.attachShadow({ mode: "open" });
    const editable = bridgeTarget("shadow", {}, createEditor("<p>hel</p>")) as HTMLElement;
    editable.tabIndex = 0;
    shadow.append(editable);
    editable.focus();

    // Dispatch from an unrelated element so composedPath does not contain the shadow target.
    const keydown = pressTab(document.body);

    expect(postMessageSpy).toHaveBeenCalledWith(acceptRequest("shadow"), "*");
    expect(keydown.defaultPrevented).toBe(true);
    host.remove();
  });
});

describe("MainWorldStartController", () => {
  test("preserves HOST_EDITOR_ENABLED_EVENT across document.open before and after enable", () => {
    const doc = document.implementation.createHTMLDocument("frame");
    const listeners = new Set<EventListenerOrEventListenerObject>();
    const origAdd = doc.addEventListener.bind(doc);
    const origRemove = doc.removeEventListener.bind(doc);
    doc.addEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => {
      if (type === HOST_EDITOR_ENABLED_EVENT) listeners.add(listener);
      return origAdd(type, listener, options);
    }) as typeof doc.addEventListener;
    doc.removeEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions,
    ) => {
      if (type === HOST_EDITOR_ENABLED_EVENT) listeners.delete(listener);
      return origRemove(type, listener, options);
    }) as typeof doc.removeEventListener;
    // Simulate browser document.open(): clear every listener registered on the document.
    doc.open = (() => {
      for (const listener of [...listeners]) {
        origRemove(HOST_EDITOR_ENABLED_EVENT, listener);
      }
      listeners.clear();
      return doc;
    }) as typeof doc.open;

    const stopDocs = jest.fn();
    const stopWord = jest.fn();
    const deps = {
      prepareGoogleDocsAnnotation: jest.fn(),
      installEarlyTabAcceptMainWorldBridge: jest.fn(),
      uninstallEarlyTabAcceptMainWorldBridge: jest.fn(),
      installGoogleDocsMainWorld: jest.fn(() => stopDocs),
      installWordReviewMainWorld: jest.fn(() => stopWord),
    };

    const dispose = installMainWorldStartController(doc, deps);
    try {
      const dispatchEnabled = (enabled: boolean) => {
        doc.documentElement.setAttribute(HOST_EDITOR_ENABLED_ATTR, String(enabled));
        doc.dispatchEvent(new Event(HOST_EDITOR_ENABLED_EVENT));
        doc.documentElement.removeAttribute(HOST_EDITOR_ENABLED_ATTR);
      };

      // 1. document.open() BEFORE first enable must not lose the enable listener.
      doc.open();
      dispatchEnabled(true);
      expect(deps.installEarlyTabAcceptMainWorldBridge).toHaveBeenCalledTimes(1);
      expect(deps.installWordReviewMainWorld).toHaveBeenCalledTimes(1);

      // 2. document.open() AFTER enable tears down active bridges and stays ready to re-enable.
      doc.open();
      expect(deps.uninstallEarlyTabAcceptMainWorldBridge).toHaveBeenCalledTimes(2);
      expect(stopWord).toHaveBeenCalledTimes(1);

      dispatchEnabled(true);
      expect(deps.installEarlyTabAcceptMainWorldBridge).toHaveBeenCalledTimes(2);
      expect(deps.installWordReviewMainWorld).toHaveBeenCalledTimes(2);

      // 3. Disabling after document.open() still tears down cleanly.
      dispatchEnabled(false);
      expect(deps.uninstallEarlyTabAcceptMainWorldBridge).toHaveBeenCalledTimes(3);
      expect(stopWord).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
    }
  });

  test("preserves the caller document when a saved document.open is called on another document", () => {
    const parentDoc = document.implementation.createHTMLDocument("parent");
    const iframeDoc = document.implementation.createHTMLDocument("iframe");
    const parentRootBefore = parentDoc.documentElement;
    const iframeRootBefore = iframeDoc.documentElement;
    parentDoc.body.textContent = "parent unsaved draft";
    iframeDoc.body.textContent = "old iframe";

    const openedTargets: Document[] = [];
    const nativeOpen = function (this: Document) {
      openedTargets.push(this);
      const nextRoot = this.createElement("html");
      const nextBody = this.createElement("body");
      nextBody.textContent = "rewritten";
      nextRoot.append(this.createElement("head"), nextBody);
      this.replaceChild(nextRoot, this.documentElement);
      return this;
    };
    parentDoc.open = nativeOpen as typeof parentDoc.open;

    const stopWord = jest.fn();
    const deps = {
      prepareGoogleDocsAnnotation: jest.fn(),
      installEarlyTabAcceptMainWorldBridge: jest.fn(),
      uninstallEarlyTabAcceptMainWorldBridge: jest.fn(),
      installGoogleDocsMainWorld: jest.fn(() => jest.fn()),
      installWordReviewMainWorld: jest.fn(() => stopWord),
    };

    const dispose = installMainWorldStartController(parentDoc, deps);
    try {
      // Save document.open before document_end, then enable the parent bridges.
      const savedOpen = Reflect.get(parentDoc, "open") as (this: Document) => Document;
      parentDoc.documentElement.setAttribute(HOST_EDITOR_ENABLED_ATTR, "true");
      parentDoc.dispatchEvent(new Event(HOST_EDITOR_ENABLED_EVENT));
      parentDoc.documentElement.removeAttribute(HOST_EDITOR_ENABLED_ATTR);
      expect(deps.installEarlyTabAcceptMainWorldBridge).toHaveBeenCalledTimes(1);

      const returned = Reflect.apply(savedOpen, iframeDoc, []);
      expect(returned).toBe(iframeDoc);
      expect(openedTargets).toEqual([iframeDoc]);
      // Parent root stays intact and active bridges are not torn down.
      expect(parentDoc.documentElement).toBe(parentRootBefore);
      expect(parentDoc.body.textContent).toBe("parent unsaved draft");
      expect(deps.uninstallEarlyTabAcceptMainWorldBridge).not.toHaveBeenCalled();
      expect(stopWord).not.toHaveBeenCalled();
      // Target iframe root was rewritten.
      expect(iframeDoc.documentElement).not.toBe(iframeRootBefore);
      expect(iframeDoc.body.textContent).toBe("rewritten");
    } finally {
      dispose();
    }
  });

  test("skips teardown for the three-argument document.open popup overload", () => {
    const doc = document.implementation.createHTMLDocument("popup-caller");
    const rootBefore = doc.documentElement;
    const fakePopup = { close: jest.fn() } as unknown as Window;
    const nativeOpen = jest.fn(function (this: Document, ...args: unknown[]) {
      return args.length >= 3 ? fakePopup : this;
    });
    doc.open = nativeOpen as unknown as typeof doc.open;

    const stopWord = jest.fn();
    const deps = {
      prepareGoogleDocsAnnotation: jest.fn(),
      installEarlyTabAcceptMainWorldBridge: jest.fn(),
      uninstallEarlyTabAcceptMainWorldBridge: jest.fn(),
      installGoogleDocsMainWorld: jest.fn(() => jest.fn()),
      installWordReviewMainWorld: jest.fn(() => stopWord),
    };

    const dispose = installMainWorldStartController(doc, deps);
    try {
      doc.documentElement.setAttribute(HOST_EDITOR_ENABLED_ATTR, "true");
      doc.dispatchEvent(new Event(HOST_EDITOR_ENABLED_EVENT));
      doc.documentElement.removeAttribute(HOST_EDITOR_ENABLED_ATTR);
      expect(deps.installEarlyTabAcceptMainWorldBridge).toHaveBeenCalledTimes(1);

      const popup = doc.open("about:blank", "_blank", "width=340,height=340");
      expect(popup).toBe(fakePopup);
      expect(doc.documentElement).toBe(rootBefore);
      expect(deps.uninstallEarlyTabAcceptMainWorldBridge).not.toHaveBeenCalled();
      expect(stopWord).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });
});

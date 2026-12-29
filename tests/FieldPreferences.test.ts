import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  FIELD_PREFERENCE_LIMIT,
  sanitizeFieldPreferences,
  type FieldPreference,
} from "../src/core/domain/fieldPreferences";
import {
  fieldSignatureSource,
  hashFieldSignature,
} from "../src/adapters/chrome/content-script/suggestions/FieldSignature";
import { FieldPreferenceService } from "../src/adapters/chrome/background/FieldPreferenceService";
import { FieldPreferenceRepository } from "../src/core/application/repositories/FieldPreferenceRepository";
import type { SettingsManager } from "../src/core/application/settingsManager";
import { renderFieldPreferencesPanel } from "../src/ui/options/FieldPreferencesPanel";
import { i18n } from "../src/ui/options/fluenttyperI18n";

const signature = "a".repeat(64);
const record: FieldPreference = {
  version: 1,
  enabled: true,
  topOrigin: "https://example.com",
  frameOrigin: "https://frame.example.com",
  signature,
  label: "Writing field",
};
const sender = {
  tab: { id: 1, url: "https://example.com/private?secret=yes" },
  origin: "https://frame.example.com",
  url: "https://frame.example.com/edit?token=secret",
} as chrome.runtime.MessageSender;
const options = {
  url: "chrome-extension://test/options.html",
  tab: { id: 2 },
} as chrome.runtime.MessageSender;

let previousChrome: unknown;
afterEach(() => {
  Object.assign(globalThis, { chrome: previousChrome });
});
beforeEach(() => {
  previousChrome = (globalThis as unknown as { chrome?: unknown }).chrome;
  Object.assign(globalThis, {
    chrome: { runtime: { getURL: (path: string) => `chrome-extension://test/${path}` } },
  });
});

test("signatures reject unstable and duplicate anchors and never include typed text", async () => {
  document.body.innerHTML = '<form id="compose"><input id="subject" value="private text"></form>';
  const input = document.querySelector("input")!;
  const source = fieldSignatureSource(input)!;
  expect(source).not.toContain("private text");
  expect(await hashFieldSignature(source)).toMatch(/^[a-f0-9]{64}$/);
  input.value = "changed";
  expect(fieldSignatureSource(input)).toBe(source);
  input.setAttribute("autocomplete", "section-account-123 on");
  expect(fieldSignatureSource(input)).toBe(source);
  const duplicate = input.cloneNode() as HTMLElement;
  document.body.append(duplicate);
  expect(fieldSignatureSource(input)).toBeNull();
  duplicate.remove();
  input.id = "subject-123";
  expect(fieldSignatureSource(input)).toBeNull();
});

test("shadow hosts and form anchors are required and distinguish fields", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = '<input id="subject">';
  const input = root.querySelector("input")!;
  expect(fieldSignatureSource(input)).toBeNull();
  host.id = "composer";
  expect(fieldSignatureSource(input)).toContain("composer");
  const source = fieldSignatureSource(input);
  host.id = "reply";
  expect(fieldSignatureSource(input)).not.toBe(source);
});

test("invalid stored records are discarded and extra data is stripped", () => {
  expect(
    sanitizeFieldPreferences([
      record,
      record,
      { ...record, version: 2 },
      { ...record, signature: "bad" },
      { ...record, topOrigin: "https://example.com/path" },
    ]),
  ).toEqual([record]);
  expect(sanitizeFieldPreferences([{ ...record, text: "private" }])).toEqual([record]);
});

describe("background field preferences", () => {
  function setup(initial: unknown = []) {
    let stored = initial;
    const settings = {
      get: async () => stored,
      getRaw: async () => stored,
      set: async (_: string, value: unknown) => {
        stored = value;
      },
    } as unknown as SettingsManager;
    const repository = new FieldPreferenceRepository(settings);
    const service = new FieldPreferenceService();
    const call = (request: unknown, from = sender) =>
      service.handle(request, from, repository, async () => {});
    return { call, stored: () => stored };
  }
  test("HTTP hashing uses the secure background without persisting raw anchors", async () => {
    const { call, stored } = setup();
    const source = JSON.stringify(["1", "INPUT", "text", "", "email", "id:recipient"]);
    const response = await call({ action: "hash", source });
    expect(response.ok).toBe(true);
    if (!response.ok) throw new Error(response.error);
    expect(response.signature).toBe(await hashFieldSignature(source));
    expect(stored()).toEqual([]);
    expect((await call({ action: "hash", source: "bad" })).ok).toBe(false);
    const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto")!;
    const send = chrome.runtime.sendMessage;
    try {
      Object.defineProperty(globalThis, "crypto", { configurable: true, value: {} });
      chrome.runtime.sendMessage = (async () => response) as typeof chrome.runtime.sendMessage;
      expect(await hashFieldSignature(source)).toBe(response.signature!);
    } finally {
      Object.defineProperty(globalThis, "crypto", cryptoDescriptor);
      chrome.runtime.sendMessage = send;
    }
  });

  test("invalid and duplicate records do not displace valid preferences during updates", async () => {
    const valid = Array.from({ length: FIELD_PREFERENCE_LIMIT + 1 }, (_, i) => ({
      ...record,
      signature: i.toString(16).padStart(64, "0"),
    }));
    const raw = [
      ...Array.from({ length: FIELD_PREFERENCE_LIMIT }, () => null),
      ...Array.from({ length: FIELD_PREFERENCE_LIMIT }, () => valid[0]),
      ...valid,
    ];
    const expected = valid.slice(0, FIELD_PREFERENCE_LIMIT);
    expect(sanitizeFieldPreferences(raw)).toEqual(expected);
    const { call, stored } = setup(raw);
    expect((await call({ action: "rename", ...valid[0], label: "Subject" }, options)).ok).toBe(
      true,
    );
    expect(stored()).toEqual([{ ...valid[0], label: "Subject" }, ...expected.slice(1)]);
  });

  test("trusted origin scope, serialization, no raw URLs and settings-only management", async () => {
    const { call, stored } = setup();
    const results = await Promise.all([
      call({ action: "enable", signature, label: "Subject", topOrigin: "https://evil.example" }),
      call({ action: "enable", signature: "b".repeat(64), label: "Reply" }),
    ]);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(stored()).toHaveLength(2);
    expect(JSON.stringify(stored())).not.toContain("secret");
    expect(JSON.stringify(stored())).not.toContain("evil");
    expect(await call({ action: "list" }, { ...sender, origin: "https://other.example" })).toEqual({
      ok: true,
      records: [],
    });
    expect((await call({ action: "clear", topOrigin: record.topOrigin })).ok).toBe(false);
    expect((await call({ action: "rename", ...record, label: "My subject" }, options)).ok).toBe(
      true,
    );
    expect((stored() as (typeof record)[])[0].label).toBe("My subject");
    expect((await call({ action: "clear", topOrigin: record.topOrigin }, options)).ok).toBe(true);
    expect(stored()).toEqual([]);
  });
  test("top-level about:blank pop-out windows scope preferences to their inherited origin", async () => {
    const { call, stored } = setup();
    const popoutSender = {
      tab: { id: 7, url: "about:blank" },
      origin: "https://outlook.office.com",
      url: "about:blank",
      frameId: 0,
    } as chrome.runtime.MessageSender;

    const expected: FieldPreference[] = [
      {
        version: 1,
        enabled: true,
        topOrigin: "https://outlook.office.com",
        frameOrigin: "https://outlook.office.com",
        signature,
        label: "Compose",
      },
    ];
    expect((await call({ action: "enable", signature, label: "Compose" }, popoutSender)).ok).toBe(
      true,
    );
    expect(stored()).toEqual(expected);
    expect(await call({ action: "list" }, popoutSender)).toEqual({
      ok: true,
      records: expected,
    });
    // Subframes inside an about:blank tab or opaque pop-outs are still refused.
    expect((await call({ action: "list" }, { ...popoutSender, frameId: 2 })).ok).toBe(false);
    expect((await call({ action: "list" }, { ...popoutSender, origin: "null" })).ok).toBe(false);
  });

  test("opaque senders, malformed requests, storage limits and errors fail safely", async () => {
    const { call } = setup(
      Array.from({ length: 100 }, (_, i) => ({
        ...record,
        signature: i.toString(16).padStart(64, "0"),
      })),
    );
    expect((await call({ action: "enable", signature, label: "Field" })).ok).toBe(false);
    expect((await call({ action: "list" }, { ...sender, origin: "null" })).ok).toBe(false);
    expect((await call({ action: "enable", signature: "x", label: "Field" })).ok).toBe(false);
    const service = new FieldPreferenceService();
    const failing = {
      read: async () => {
        throw new Error("storage");
      },
    } as unknown as FieldPreferenceRepository;
    expect((await service.handle({ action: "list" }, sender, failing, async () => {})).ok).toBe(
      false,
    );
  });
});

describe("saved writing fields panel", () => {
  beforeEach(() => {
    i18n.lang = "en";
    const records = [{ ...record, topOrigin: "https://a.test", signature: "abcdef12".repeat(8) }];
    (chrome.runtime as { sendMessage?: unknown }).sendMessage = async () => ({ ok: true, records });
  });

  test("two quick renders show each site one time", async () => {
    const root = document.createElement("div");
    await Promise.all([renderFieldPreferencesPanel(root), renderFieldPreferencesPanel(root)]);
    expect(root.querySelectorAll("section")).toHaveLength(1);
  });

  test("the panel text comes from the i18n catalog", async () => {
    const root = document.createElement("div");
    await renderFieldPreferencesPanel(root);
    expect(i18n.get("field_preferences_title")).not.toBe("field_preferences_title");
    expect(root.querySelector("h4")?.textContent).toBe("Saved writing fields");
    expect(Array.from(root.querySelectorAll("button"), (button) => button.textContent)).toEqual([
      "Forget all fields for this site",
      "Save label",
      "Forget",
    ]);
    expect(root.querySelector("input")?.getAttribute("aria-label")).toBe(
      "Saved field label (abcdef12)",
    );
  });
});

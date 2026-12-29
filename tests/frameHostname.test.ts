import { expect, test } from "bun:test";
import { frameHostname } from "../src/adapters/chrome/content-script/frameHostname";

function view(
  hostname: string,
  protocol = "https:",
  origin = "https://example.com",
  parent?: Window,
  options: { windowOrigin?: string; opener?: Window | null } = {},
): Window {
  const value = {
    location: { hostname, protocol, origin },
    origin: options.windowOrigin,
    parent,
    opener: options.opener ?? null,
  } as unknown as Window;
  if (!parent) Object.assign(value, { parent: value });
  return value;
}
test("inherited canvases use the creator hostname for site settings", () => {
  const owner = view("example.com");
  expect(frameHostname(view("", "blob:", "https://example.com"))).toBe("example.com");
  expect(frameHostname(view("", "blob:", "null", owner))).toBe("example.com");
  expect(frameHostname(view("", "about:", "null", view("", "about:", "null", owner)))).toBe(
    "example.com",
  );
});
test("about:blank pop-out windows inherit their opener hostname and origin", () => {
  const opener = view("outlook.office.com");
  // Inherited Window.origin survives even after the opener is closed or inaccessible.
  expect(
    frameHostname(
      view("", "about:", "null", undefined, { windowOrigin: "https://outlook.office.com" }),
    ),
  ).toBe("outlook.office.com");
  // Falls back to window.opener when Window.origin is opaque/unavailable.
  expect(frameHostname(view("", "about:", "null", undefined, { opener }))).toBe(
    "outlook.office.com",
  );
  // An about:blank iframe inside an about:blank pop-out walks parent then opener.
  const popout = view("", "about:", "null", undefined, { opener });
  expect(frameHostname(view("", "about:", "null", popout))).toBe("outlook.office.com");
  // Non-web origins are ignored.
  expect(
    frameHostname(
      view("", "about:", "null", undefined, { windowOrigin: "chrome-extension://abcdef" }),
    ),
  ).toBe("");
});
test("hostname lookup stops at an inaccessible or cyclic parent/opener", () => {
  const inaccessible = new Proxy({} as Window, {
    get() {
      throw new Error("Cross-origin access is unavailable.");
    },
  });
  expect(frameHostname(view("", "about:", "null", inaccessible))).toBe("");
  expect(frameHostname(view("", "about:", "null", undefined, { opener: inaccessible }))).toBe("");
  const cyclic = view("", "about:", "null") as unknown as { opener: unknown };
  cyclic.opener = cyclic;
  expect(frameHostname(cyclic as unknown as Window)).toBe("");
});

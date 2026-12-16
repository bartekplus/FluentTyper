import { installWordReviewMainWorld } from "./review/WordReviewMainWorld";
import {
  installGoogleDocsMainWorld,
  prepareGoogleDocsAnnotation,
} from "./google-docs/GoogleDocsMainWorld";
import {
  installEarlyTabAcceptMainWorldBridge,
  uninstallEarlyTabAcceptMainWorldBridge,
} from "./suggestions/EarlyTabAcceptMainWorldBridge";
import {
  HOST_EDITOR_ENABLED_ATTR,
  HOST_EDITOR_ENABLED_EVENT,
} from "./suggestions/HostEditorBridgeProtocol";

export interface MainWorldStartDeps {
  prepareGoogleDocsAnnotation: (win: Window) => void;
  installEarlyTabAcceptMainWorldBridge: (doc: Document) => void;
  uninstallEarlyTabAcceptMainWorldBridge: (doc: Document) => void;
  installGoogleDocsMainWorld: (win: Window) => () => void;
  installWordReviewMainWorld: (doc: Document) => () => void;
}

const DEFAULT_DEPS: MainWorldStartDeps = {
  prepareGoogleDocsAnnotation,
  installEarlyTabAcceptMainWorldBridge,
  uninstallEarlyTabAcceptMainWorldBridge,
  installGoogleDocsMainWorld,
  installWordReviewMainWorld,
};

/**
 * Installs the `document_start` MAIN-world lifecycle listener for early Tab
 * acceptance, Google Docs, and Word Online. Preserves the listener across
 * `document.open()` rewrites (such as CKEditor 4 iframe setup and `setData`),
 * which otherwise clear every document listener.
 */
export function installMainWorldStartController(
  doc: Document = document,
  deps: MainWorldStartDeps = DEFAULT_DEPS,
): () => void {
  const win = doc.defaultView;
  // The hint must precede Docs initialization; it performs no text read or work.
  if (win) {
    deps.prepareGoogleDocsAnnotation(win);
  }

  let stopDocs: (() => void) | null = null;
  let stopWord: (() => void) | null = null;

  const disable = () => {
    deps.uninstallEarlyTabAcceptMainWorldBridge(doc);
    stopDocs?.();
    stopDocs = null;
    stopWord?.();
    stopWord = null;
  };

  const onEnabled = () => {
    if (doc.documentElement?.getAttribute(HOST_EDITOR_ENABLED_ATTR) === "true") {
      deps.installEarlyTabAcceptMainWorldBridge(doc);
      if (win) {
        stopDocs ??= deps.installGoogleDocsMainWorld(win);
      }
      stopWord ??= deps.installWordReviewMainWorld(doc);
    } else {
      disable();
    }
  };

  doc.addEventListener(HOST_EDITOR_ENABLED_EVENT, onEnabled);

  const ownOpenDescriptor = Object.getOwnPropertyDescriptor(doc, "open");
  const originalOpen = Reflect.get(doc, "open") as ((...values: unknown[]) => unknown) | undefined;
  let wrappedOpen: typeof doc.open | null = null;
  if (typeof originalOpen === "function") {
    wrappedOpen = function (this: unknown, ...args: unknown[]) {
      const result = Reflect.apply(originalOpen, this, args);
      // Only reset when this call actually rewrote `doc` itself:
      // - `open.call(otherDoc)` targets another document (`this !== doc`).
      // - The 3-argument overload `document.open(url, name, features)` opens a
      //   new window and leaves `doc` and its listeners intact.
      if (this === doc && args.length < 3 && result === doc) {
        disable();
        doc.addEventListener(HOST_EDITOR_ENABLED_EVENT, onEnabled);
      }
      return result;
    } as typeof doc.open;
    doc.open = wrappedOpen;
  }

  return () => {
    disable();
    doc.removeEventListener(HOST_EDITOR_ENABLED_EVENT, onEnabled);
    if (wrappedOpen && Object.getOwnPropertyDescriptor(doc, "open")?.value === wrappedOpen) {
      if (ownOpenDescriptor) {
        Object.defineProperty(doc, "open", ownOpenDescriptor);
      } else {
        delete (doc as { open?: unknown }).open;
      }
    }
  };
}

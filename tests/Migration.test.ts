import { jest, mock } from "bun:test";

const settingsGet = jest.fn<(key: string) => Promise<unknown>>();
const settingsSet = jest.fn<(key: string, value: unknown) => Promise<unknown>>();
const settingsRemoveRaw = jest.fn<(key: string) => Promise<unknown>>();
const settingsManagerCtor = jest.fn().mockImplementation(() => ({
  get: settingsGet,
  getRaw: settingsGet,
  set: settingsSet,
  setRaw: settingsSet,
  removeRaw: settingsRemoveRaw,
}));
let importNonce = 0;

function freshModulePath(path: string): string {
  importNonce += 1;
  return `${path}?bun_test_nonce_migration=${importNonce}`;
}

function installMigrationModuleMocks(): void {
  mock.module("../src/core/application/settingsManager", () => ({
    SettingsManager: settingsManagerCtor,
  }));
}

describe("migrateToLocalStore", () => {
  const baseChrome = globalThis.chrome;
  let migrateToLocalStore: (lastVersion?: string) => Promise<void>;

  beforeEach(async () => {
    mock.restore();
    installMigrationModuleMocks();
    jest.clearAllMocks();
    settingsGet.mockResolvedValue(undefined);
    settingsRemoveRaw.mockResolvedValue(undefined);
    (globalThis as { chrome: unknown }).chrome = {
      runtime: {
        getManifest: jest.fn(() => ({ version: "2026.2.1" })),
      },
      storage: {
        sync: {
          // The real API answers later, by promise or by callback.
          get: jest.fn((_: unknown, callback?: (result: unknown) => void) => {
            const result = new Promise((resolve) => setTimeout(() => resolve({ key: "value" }), 5));
            if (callback) void result.then(callback);
            return result;
          }),
        },
        local: {
          set: jest.fn(),
        },
      },
    };

    ({ migrateToLocalStore } = await import(
      freshModulePath("../src/adapters/chrome/background/Migration")
    ));
  });

  afterEach(() => {
    globalThis.chrome = baseChrome;
  });

  afterAll(() => {
    mock.restore();
  });

  test("migrates sync storage to local storage for older versions", async () => {
    settingsGet.mockResolvedValueOnce("en").mockResolvedValueOnce("en");

    await migrateToLocalStore("2023.01.01");

    const localSet = global.chrome.storage.local.set as unknown as jest.Mock;
    const copy = localSet.mock.calls.findIndex(([items]) => items.key === "value");
    // The copy ends before the language migration writes.
    expect(copy).toBeGreaterThanOrEqual(0);
    expect(localSet.mock.invocationCallOrder[copy]).toBeLessThan(
      settingsSet.mock.invocationCallOrder[0],
    );
    expect(global.chrome.storage.local.set).toHaveBeenCalledWith({
      lastVersion: "2026.2.1",
    });
    expect(settingsRemoveRaw).toHaveBeenCalledWith("revertOnBackspace");
  });

  test("updates language and fallbackLanguage to full supported keys", async () => {
    settingsGet.mockResolvedValueOnce("en").mockResolvedValueOnce("fr");

    await migrateToLocalStore("2024.01.01");

    expect(settingsSet).toHaveBeenCalledWith("language", "en_US");
    expect(settingsSet).toHaveBeenCalledWith("fallbackLanguage", "fr_FR");
    expect(settingsRemoveRaw).toHaveBeenCalledWith("revertOnBackspace");
  });

  test("skips the sync and language migrations for new versions", async () => {
    await migrateToLocalStore("2026.36.0");

    expect(global.chrome.storage.sync.get).not.toHaveBeenCalled();
    expect(settingsSet).not.toHaveBeenCalled();
    expect(settingsRemoveRaw).toHaveBeenCalledWith("revertOnBackspace");
    expect(global.chrome.storage.local.set).toHaveBeenCalledWith({
      lastVersion: "2026.2.1",
    });
  });

  test("enables personalization on fresh installs without overwriting existing profiles", async () => {
    // Fresh install: no lastVersion and empty sync storage.
    (global.chrome.storage.sync.get as unknown as jest.Mock).mockResolvedValueOnce({});
    await migrateToLocalStore(undefined);
    expect(settingsSet).toHaveBeenCalledWith("personalizationEnabled", true);

    // Upgrade from existing profile without personalizationEnabled: preserve old off state.
    settingsSet.mockClear();
    settingsGet.mockResolvedValueOnce(undefined);
    await migrateToLocalStore("2026.34.0");
    expect(settingsSet).toHaveBeenCalledWith("personalizationEnabled", false);

    // Upgrade from 2026.35.0 without personalizationEnabled: preserve old off state.
    settingsSet.mockClear();
    settingsGet.mockResolvedValueOnce(undefined);
    await migrateToLocalStore("2026.35.0");
    expect(settingsSet).toHaveBeenCalledWith("personalizationEnabled", false);

    // Upgrade from existing profile that already opted in: keep true.
    settingsSet.mockClear();
    settingsGet.mockResolvedValueOnce(true);
    await migrateToLocalStore("2026.34.0");
    expect(settingsSet).not.toHaveBeenCalledWith("personalizationEnabled", expect.anything());

    // Legacy sync upgrade with no lastVersion: treat as upgrade, not fresh install.
    settingsSet.mockClear();
    (global.chrome.storage.sync.get as unknown as jest.Mock).mockResolvedValueOnce({
      "store.settings.language": '"en_US"',
    });
    settingsGet.mockResolvedValue(undefined);
    await migrateToLocalStore(undefined);
    expect(settingsSet).toHaveBeenCalledWith("personalizationEnabled", false);
  });
});

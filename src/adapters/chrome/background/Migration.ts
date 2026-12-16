import {
  DEFAULT_PERSONALIZATION_ENABLED,
  KEY_PERSONALIZATION_ENABLED,
} from "@core/domain/constants";
import { SUPPORTED_LANGUAGES } from "@core/domain/lang";
import { SettingsManager } from "@core/application/settingsManager";
import { getSettingStorageKey } from "@core/domain/contracts/settings";

const LEGACY_REVERT_ON_BACKSPACE_KEY = "revertOnBackspace";
const LAST_VERSION_CUTOFF_STORE = "2023.09.30";
const LAST_VERSION_CUTOFF_LANGUAGE = "2024.04.21";
const LAST_VERSION_CUTOFF_PERSONALIZATION_DEFAULT = "2026.35.0";

export async function migrateToLocalStore(lastVersion?: string): Promise<void> {
  const currentVersion = chrome.runtime.getManifest().version;
  const settingsManager = new SettingsManager();
  let migratedFromLegacySync = false;

  if (shouldMigrate(lastVersion, LAST_VERSION_CUTOFF_STORE)) {
    // Copy before the migrations below, so that the copy cannot write old values over them.
    const syncItems = await chrome.storage.sync.get(null);
    migratedFromLegacySync = Boolean(syncItems && Object.keys(syncItems).length > 0);
    await chrome.storage.local.set(syncItems);
  }

  if (shouldMigrate(lastVersion, LAST_VERSION_CUTOFF_LANGUAGE)) {
    await migrateLanguageSettings(settingsManager);
  }

  await initializePersonalizationDefault(settingsManager, lastVersion, migratedFromLegacySync);

  await settingsManager.removeRaw(LEGACY_REVERT_ON_BACKSPACE_KEY);
  // Site profiles are normalized later, by sanitizeLanguageSettings in updatePresageConfig.

  await chrome.storage.local.set({ lastVersion: currentVersion });
}

function shouldMigrate(lastVersion: string | undefined, cutoffVersion: string): boolean {
  return (
    !lastVersion ||
    lastVersion.localeCompare(cutoffVersion, undefined, {
      numeric: true,
      sensitivity: "base",
    }) <= 0
  );
}

/**
 * Enables personalization by default only for fresh installations.
 * Upgrades from profiles at or before 2026.35.0 that never saved the key keep the old off state.
 */
async function initializePersonalizationDefault(
  settingsManager: SettingsManager,
  lastVersion: string | undefined,
  migratedFromLegacySync: boolean,
): Promise<void> {
  const existing = await settingsManager.get(KEY_PERSONALIZATION_ENABLED);
  if (typeof existing === "boolean") {
    return;
  }
  const isPreDefaultUpgrade =
    (typeof lastVersion === "string" &&
      shouldMigrate(lastVersion, LAST_VERSION_CUTOFF_PERSONALIZATION_DEFAULT)) ||
    (!lastVersion && migratedFromLegacySync);
  if (isPreDefaultUpgrade) {
    await settingsManager.set(KEY_PERSONALIZATION_ENABLED, false);
    return;
  }
  if (!lastVersion) {
    await settingsManager.set(KEY_PERSONALIZATION_ENABLED, DEFAULT_PERSONALIZATION_ENABLED);
  }
}

async function migrateLanguageSettings(settingsManager: SettingsManager): Promise<void> {
  const langProps: Array<"language" | "fallbackLanguage"> = ["language", "fallbackLanguage"];
  for (const langProp of langProps) {
    const storageKey = getSettingStorageKey(langProp);
    const language = await settingsManager.get(storageKey);
    for (const key of Object.keys(SUPPORTED_LANGUAGES)) {
      if (typeof language === "string" && key.startsWith(language)) {
        await settingsManager.set(storageKey, key);
        break;
      }
    }
  }
}

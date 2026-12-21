import { readFileSync, writeFileSync, existsSync } from 'fs';
import { join } from 'path';
import { AppSettings } from '../../shared/types';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../../shared/settingsPolicy';
import { checkOutputDirectory, defaultSystemRoots } from './pathPolicy';
import { getDataDir, getDefaultOutputDir, getRestrictedRoots } from './paths';

let cache: AppSettings | null = null;

function getSettingsPath(): string {
  return join(getDataDir(), 'settings.json');
}

export { sanitizeSettings, DEFAULT_SETTINGS };

/**
 * A stored output folder is only accepted if it is a folder a job may write into.
 * settings.json is a plain file on disk, so a tampered or hand-edited value must not
 * turn the output folder into "/usr/bin" (which would also make the open-path
 * allowlist trust every binary in it).
 */
function safeOutputDirectory(candidate: string): string {
  try {
    return checkOutputDirectory(candidate, {
      outputDirectory: '',
      knownFiles: [],
      restrictedRoots: getRestrictedRoots(),
      systemRoots: defaultSystemRoots()
    });
  } catch {
    console.warn(`Ignoring unusable output folder "${candidate}", using the default.`);
    return getDefaultOutputDir();
  }
}

export function loadSettings(): AppSettings {
  if (cache) return cache;
  const p = getSettingsPath();
  let next: AppSettings;
  try {
    next = existsSync(p)
      ? sanitizeSettings(JSON.parse(readFileSync(p, 'utf-8')))
      : sanitizeSettings({ outputDirectory: getDefaultOutputDir() });
  } catch {
    next = sanitizeSettings({ outputDirectory: getDefaultOutputDir() });
  }
  next.outputDirectory = safeOutputDirectory(next.outputDirectory || getDefaultOutputDir());
  cache = next;
  return next;
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const current = loadSettings();
  cache = sanitizeSettings({ ...current, ...patch });
  cache.outputDirectory = safeOutputDirectory(cache.outputDirectory || getDefaultOutputDir());
  try {
    writeFileSync(getSettingsPath(), JSON.stringify(cache, null, 2));
  } catch (err) {
    console.error('Save settings failed:', err);
  }
  return cache;
}

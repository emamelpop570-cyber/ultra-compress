
/**
 * Security posture (spec item 8). Everything here is checked against the real source or
 * the real module, not against a description of it.
 */
import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => require('os').tmpdir(), getAppPath: () => require('os').tmpdir() },
  ipcMain: { handle: () => { throw new Error('registerIpc must not run in tests'); } },
  dialog: {}, shell: {}, BrowserWindow: {}, clipboard: {}, session: {}
}));

import { CONTENT_SECURITY_POLICY } from '../src/shared/csp';
import { validateSettingsPatch, validateVideoInfo, scanFolder } from '../src/main/ipc';
import { checkOpenablePath, checkOutputDirectory, defaultSystemRoots, type PathPolicy } from '../src/main/services/pathPolicy';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf-8');

const policy: PathPolicy = {
  outputDirectory: '',
  knownFiles: [],
  restrictedRoots: [join(tmpdir(), 'app-install')],
  systemRoots: defaultSystemRoots()
};

/**
 * Check whether this environment can create both file and directory symlinks.
 * Windows may deny this without Developer Mode or elevated permissions.
 */
const canCreateSymlinks = (() => {
  const root = mkdtempSync(join(tmpdir(), 'uctest-symlink-check-'));

  try {
    const targetFile = join(root, 'target.txt');
    writeFileSync(targetFile, 'test');

    symlinkSync(targetFile, join(root, 'file-link'));
    symlinkSync(root, join(root, 'directory-link'));

    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;

    if (
      process.platform === 'win32' &&
      ['EPERM', 'EACCES', 'ENOTSUP'].includes(code ?? '')
    ) {
      return false;
    }

    throw error;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
})();

const symlinkIt = canCreateSymlinks ? it : it.skip;

describe('content security policy', () => {
  it('allows no remote origin and no unsafe-eval', () => {
    expect(CONTENT_SECURITY_POLICY).toContain("default-src 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("script-src 'self'");
    expect(CONTENT_SECURITY_POLICY).not.toContain('unsafe-eval');
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/https?:/);
    expect(CONTENT_SECURITY_POLICY).not.toContain('*');
    expect(CONTENT_SECURITY_POLICY).toContain("object-src 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
  });

  it('the build injects it as a meta tag and the main process as a header', () => {
    expect(read('electron.vite.config.ts')).toContain('CONTENT_SECURITY_POLICY');
    expect(read('src/main/index.ts')).toMatch(/onHeadersReceived/);
    expect(read('src/main/index.ts')).toContain("'Content-Security-Policy'");
  });

  it('the shipped page carries no inline script', () => {
    const html = read('src/renderer/index.html');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/i);
    expect(html).toContain('src="./main.tsx"');
  });
});

describe('window hardening', () => {
  const main = read('src/main/index.ts');

  it('sandbox, context isolation and no node integration', () => {
    expect(main).toMatch(/sandbox:\s*true/);
    expect(main).toMatch(/contextIsolation:\s*true/);
    expect(main).toMatch(/nodeIntegration:\s*false/);
    expect(main).toMatch(/webviewTag:\s*false/);
  });

  it('denies window.open, navigation, redirects and webviews', () => {
    expect(main).toMatch(/setWindowOpenHandler\(\(\)\s*=>\s*\(\{\s*action:\s*'deny'\s*\}\)\)/);
    expect(main).toContain("'will-navigate'");
    expect(main).toContain("'will-redirect'");
    expect(main).toContain("'will-attach-webview'");
  });

  it('denies every permission request and every non-local request', () => {
    expect(main).toContain('setPermissionRequestHandler');
    expect(main).toContain('setPermissionCheckHandler');
    expect(main).toContain('onBeforeRequest');
  });

  it('uses the macOS-only title bar option only on macOS', () => {
    expect(main).toMatch(/isMac \? \{ titleBarStyle: 'hiddenInset' as const \} : \{\}/);
  });
});

describe('preload surface', () => {
  const preload = read('src/main/preload.ts');

  it('goes through contextBridge and never exposes ipcRenderer itself', () => {
    expect(preload).toContain('contextBridge.exposeInMainWorld');
    expect(preload).not.toMatch(/exposeInMainWorld\([^,]+,\s*ipcRenderer\s*\)/);
    expect(preload).not.toMatch(/window\.require|nodeIntegration/);
  });

  it('resolves dropped files with webUtils.getPathForFile', () => {
    expect(preload).toContain('webUtils.getPathForFile');
  });

  it('every renderer call is an allowlisted channel name', () => {
    const channels = [...preload.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]);
    const allowed = new Set([
      'dialog:openFiles', 'dialog:openFolder', 'dialog:saveFile', 'video:analyze',
      'video:plan', 'video:start', 'file:start', 'jobs:list', 'jobs:get', 'jobs:state',
      'jobs:cancel', 'jobs:cancelAll', 'jobs:pause', 'jobs:resume', 'jobs:clearCompleted',
      'history:list', 'history:clear', 'history:backup', 'history:restore',
      'dashboard:stats', 'settings:get', 'settings:save', 'settings:defaultOutputDir',
      'shell:openFolder', 'shell:openFile', 'clipboard:copyPath', 'folder:scan'
    ]);

    expect(channels.length).toBeGreaterThan(10);
    for (const c of channels) {
      expect(allowed.has(c), `unexpected channel ${c}`).toBe(true);
    }
  });
});

describe('settings patch validation', () => {
  it('rejects unknown keys instead of merging them', () => {
    expect(() => validateSettingsPatch({ hardwareAcceleration: false }, policy)).toThrow(/Unknown setting/);
    // a JSON body can carry __proto__ as a real own key (an object literal cannot)
    expect(() => validateSettingsPatch(JSON.parse('{"__proto__":{"polluted":true}}'), policy))
      .toThrow(/Unknown setting/);
    expect(() => validateSettingsPatch(JSON.parse('{"constructor":{"x":1}}'), policy))
      .toThrow(/Unknown setting/);
  });

  it('checks every value type and range', () => {
    expect(() => validateSettingsPatch({ maxConcurrentJobs: 0 }, policy)).toThrow(/1 to 8/);
    expect(() => validateSettingsPatch({ maxConcurrentJobs: 9 }, policy)).toThrow(/1 to 8/);
    expect(() => validateSettingsPatch({ maxConcurrentJobs: 2.5 }, policy)).toThrow(/1 to 8/);
    expect(() => validateSettingsPatch({ cpuUsage: 'turbo' }, policy)).toThrow(/CPU usage/);
    expect(() => validateSettingsPatch({ defaultCodec: 'vp9' }, policy)).toThrow(/codec/);
    expect(() => validateSettingsPatch({ autoOpenOutput: 'yes' }, policy)).toThrow(/boolean/);
    expect(() => validateSettingsPatch(null, policy)).toThrow();
    expect(() => validateSettingsPatch([], policy)).toThrow();
  });

  it('accepts the values the UI actually sends, including 2160p', () => {
    expect(validateSettingsPatch({ defaultResolution: '2160p' }, policy)).toEqual({ defaultResolution: '2160p' });
    expect(validateSettingsPatch({
      defaultMode: 'extreme', defaultCodec: 'av1', cpuUsage: 'low',
      maxConcurrentJobs: 4, autoOpenOutput: true
    }, policy)).toMatchObject({ maxConcurrentJobs: 4, autoOpenOutput: true });
  });
});

describe('video info validation', () => {
  const good = {
    path: '/v/a.mp4', size: 1000, duration: 10, width: 1280, height: 720, fps: 30,
    videoCodec: 'h264', videoBitrate: 2500, audioCodec: 'aac', audioBitrate: 128,
    hasAudio: true, format: 'mp4'
  };

  it('accepts a well formed analysis result', () => {
    expect(validateVideoInfo(good)).toMatchObject({ path: '/v/a.mp4', width: 1280 });
  });

  it('rejects nonsense from a compromised renderer', () => {
    expect(() => validateVideoInfo({ ...good, width: NaN })).toThrow();
    expect(() => validateVideoInfo({ ...good, height: -4 })).toThrow();
    expect(() => validateVideoInfo({ ...good, duration: 1e9 })).toThrow();
    expect(() => validateVideoInfo({ ...good, hasAudio: 'yes' })).toThrow();
    expect(() => validateVideoInfo({ ...good, path: 'x'.repeat(5000) })).toThrow();
    expect(() => validateVideoInfo(null)).toThrow();
  });
});

describe('path policy', () => {
  it('refuses system folders and the app folders as an output directory', () => {
    const sys = defaultSystemRoots('linux');
    expect(sys).toContain('/usr');

    const linuxPolicy: PathPolicy = {
      ...policy,
      systemRoots: sys
    };

    expect(() => checkOutputDirectory('/usr/bin', linuxPolicy)).toThrow(/system folder/);
    expect(() => checkOutputDirectory(join(tmpdir(), 'app-install', 'out'), policy)).toThrow(/installation or data/);
    expect(() => checkOutputDirectory('relative/path', policy)).toThrow(/absolute/);
    expect(() => checkOutputDirectory('/', policy)).toThrow();
  });

  it('only opens paths the app produced', () => {
    const dir = mkdtempSync(join(tmpdir(), 'uctest-sec-'));

    try {
      const produced = join(dir, 'clip_compressed.mp4');
      writeFileSync(produced, 'x');

      const outPolicy: PathPolicy = {
        ...policy,
        outputDirectory: dir
      };

      expect(checkOpenablePath(produced, outPolicy)).toBeTruthy();
      expect(() => checkOpenablePath('/usr/bin/env', outPolicy)).toThrow(/Refusing to open/);
      expect(() => checkOpenablePath('/etc/passwd', outPolicy)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  symlinkIt('stops a symlink that points outside the output folder', () => {
    const root = mkdtempSync(join(tmpdir(), 'uctest-link-'));

    try {
      const out = join(root, 'out');
      mkdirSync(out, { recursive: true });
      symlinkSync('/etc', join(out, 'escape'));

      const outPolicy: PathPolicy = {
        ...policy,
        outputDirectory: out
      };

      expect(() => checkOpenablePath(join(out, 'escape', 'passwd'), outPolicy)).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('folder scan', () => {
  symlinkIt('skips symlinks, respects depth and file count', () => {
    const root = mkdtempSync(join(tmpdir(), 'uctest-scan-'));

    try {
      mkdirSync(join(root, 'a', 'b', 'c'), { recursive: true });
      writeFileSync(join(root, 'one.txt'), 'x');
      writeFileSync(join(root, 'a', 'two.txt'), 'x');
      writeFileSync(join(root, 'a', 'b', 'three.txt'), 'x');
      writeFileSync(join(root, 'a', 'b', 'c', 'deep.txt'), 'x');

      symlinkSync(root, join(root, 'loop'));
      symlinkSync('/etc/passwd', join(root, 'shadow-link'));

      const all = scanFolder(root);

      expect(all.map((f) => f.path.split('/').pop()).sort())
        .toEqual(['deep.txt', 'one.txt', 'three.txt', 'two.txt']);

      expect(scanFolder(root, { maxDepth: 1 }).length).toBe(2);
      expect(scanFolder(root, { maxFiles: 1 }).length).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

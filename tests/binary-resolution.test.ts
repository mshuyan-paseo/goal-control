import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { findCodexBinary } from '../server/codex';

describe.skipIf(process.platform !== 'win32')('Windows Codex executable discovery', () => {
  let root: string;
  const native = (prefix: string) => join(prefix, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe');
  function file(path: string) { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, 'fixture'); return path; }
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'goal-binary-fixture-'));
    vi.stubEnv('PATH', join(root, 'absent'));
    vi.stubEnv('APPDATA', join(root, 'app-data'));
    vi.stubEnv('PASEO_GOAL_CODEX_BIN', '');
  });
  afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });
  test('finds the native executable behind a custom npm prefix on PATH', () => {
    const prefix = join(root, 'custom npm');
    const executable = file(native(prefix));
    file(join(prefix, 'codex.cmd'));
    vi.stubEnv('PATH', prefix);
    expect(findCodexBinary()).toBe(executable);
  });
  test('respects PATH ordering instead of preferring an unrelated default install', () => {
    file(native(join(process.env.APPDATA!, 'npm')));
    const preferred = file(join(root, 'preferred', 'codex.exe'));
    vi.stubEnv('PATH', [join(root, 'preferred'), join(root, 'other')].join(delimiter));
    expect(findCodexBinary()).toBe(preferred);
  });
  test('a directory named codex.exe is not an executable', () => {
    mkdirSync(join(root, 'invalid', 'codex.exe'), { recursive: true });
    const good = file(native(join(root, 'valid')));
    vi.stubEnv('PATH', [join(root, 'invalid'), join(root, 'valid')].join(delimiter));
    expect(findCodexBinary()).toBe(good);
  });
  test('keeps explicit native binary overrides first', () => {
    const override = file(join(root, 'override', 'codex.exe'));
    vi.stubEnv('PASEO_GOAL_CODEX_BIN', override);
    expect(findCodexBinary()).toBe(override);
  });
  test('keeps support for the default npm installation', () => {
    const executable = file(native(join(process.env.APPDATA!, 'npm')));
    expect(findCodexBinary()).toBe(executable);
  });
  test('reports no match without launching a shell or a user session', () => {
    expect(() => findCodexBinary()).toThrow('找不到 Codex');
  });
});

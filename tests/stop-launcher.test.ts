import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, vi } from 'vitest';
import { getStopCapability, stopAgent } from '../server/stop-agent';

test.skipIf(process.platform !== 'win32')('Windows public launcher preserves spaced paths and one target (fake CLI only)', async () => {
  const testRoot = dirname(fileURLToPath(import.meta.url));
  const scratch = mkdtempSync(join(testRoot, '.stop launcher-'));
  try {
    const cli = join(scratch, 'fake paseo.cmd');
    const capture = join(scratch, 'capture.mjs');
    const receipt = join(scratch, 'arguments.json');
    writeFileSync(cli, '@"%GOAL_TEST_NODE%" "%~dp0capture.mjs" %*\r\n');
    writeFileSync(capture, "import { writeFileSync } from 'node:fs'; writeFileSync(process.env.GOAL_TEST_RECEIPT, JSON.stringify(process.argv.slice(2)));\n");
    vi.stubEnv('PASEO_CLI', cli);
    vi.stubEnv('PASEO_HOME', scratch);
    vi.stubEnv('PASEO_HOST', 'unrelated-host:9999');
    vi.stubEnv('GOAL_TEST_NODE', process.execPath);
    vi.stubEnv('GOAL_TEST_RECEIPT', receipt);
    expect(getStopCapability()).toMatchObject({ available: true, cli, home: scratch });
    const id = '97a6b590-8cde-4588-abac-e111761b89eb';
    await stopAgent(id);
    expect(JSON.parse(readFileSync(receipt, 'utf8'))).toEqual(['stop', id, '--json', '--home', scratch]);
  } finally {
    vi.unstubAllEnvs();
    if (!resolve(scratch).startsWith(resolve(testRoot) + sep)) throw new Error('Test cleanup escaped plugin tests');
    rmSync(scratch, { recursive: true, force: true });
  }
});

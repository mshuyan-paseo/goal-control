import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ files: new Set<string>(), execute: vi.fn() }));
vi.mock('node:fs', () => ({ existsSync: (path: string) => mocks.files.has(path) }));
vi.mock('node:child_process', () => ({ execFile: mocks.execute }));
import { getStopCapability, stopAgent } from '../server/stop-agent';

const id = '97a6b590-8cde-4588-abac-e111761b89eb';
const cli = 'C:\\Paseo Public CLI\\paseo.cmd';
const home = 'C:\\Paseo User Home';

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('PASEO_CLI', cli);
  vi.stubEnv('PASEO_HOME', home);
  mocks.files.clear();
  mocks.files.add(cli);
  mocks.execute.mockReset();
  mocks.execute.mockImplementation((_file, _args, _options, callback) => {
    callback(null, '', '');
    return {};
  });
});

describe('public stop CLI capability', () => {
  test('uses the host-provided launcher without deriving an installation layout', () => {
    expect(getStopCapability({ PASEO_CLI: cli, PASEO_HOME: home }, 'win32')).toEqual({
      available: true, transport: 'cli', source: 'PASEO_CLI', cli, home,
    });
  });

  test('discovers a Windows launcher on PATH when no launcher is supplied', () => {
    const path = 'C:\\Tools\\paseo.cmd';
    mocks.files.add(path);
    expect(getStopCapability({ PATH: 'C:\\Missing;C:\\Tools', PASEO_HOME: home }, 'win32'))
      .toMatchObject({ available: true, source: 'PATH', cli: path });
  });

  test('discovers the POSIX public CLI without a bundled runner', () => {
    mocks.files.add('/usr/local/bin/paseo');
    expect(getStopCapability({ PATH: '/missing:/usr/local/bin', PASEO_HOME: '/home/user/.paseo' }, 'linux'))
      .toMatchObject({ available: true, source: 'PATH', cli: '/usr/local/bin/paseo' });
  });

  test('never silently substitutes a PATH CLI for a broken explicit launcher', () => {
    mocks.files.add('C:\\Tools\\paseo.exe');
    expect(getStopCapability({ PASEO_CLI: 'C:\\Missing\\paseo.cmd', PATH: 'C:\\Tools', PASEO_HOME: home }, 'win32'))
      .toMatchObject({ available: false, reason: 'missing-cli' });
  });

  test.each([undefined, '', 'relative-home'])('requires an absolute daemon home: %s', value => {
    expect(getStopCapability({ PASEO_CLI: cli, PASEO_HOME: value }, 'win32'))
      .toMatchObject({ available: false, reason: 'missing-home' });
  });

  test('reports missing CLI capability rather than guessing a desktop installation path', () => {
    mocks.files.clear();
    expect(getStopCapability({ PATH: '', PASEO_HOME: home }, 'win32'))
      .toMatchObject({ available: false, reason: 'missing-cli' });
  });

  test.each(['C:\\User%PATH%', 'C:\\User!name', 'C:\\User"name', 'C:\\User\nname'])('refuses unsafe batch arguments: %s', unsafeHome => {
    expect(getStopCapability({ PASEO_CLI: cli, PASEO_HOME: unsafeHome }, 'win32'))
      .toMatchObject({ available: false, reason: 'unsafe-shell-path' });
  });

  test('rejects a JS entrypoint instead of recreating the private Node/Electron runner', () => {
    mocks.files.add('C:\\Tools\\index.js');
    expect(getStopCapability({ PASEO_CLI: 'C:\\Tools\\index.js', PASEO_HOME: home }, 'win32'))
      .toMatchObject({ available: false, reason: 'unsupported-cli' });
  });
});

describe('stop execution (subprocess is always isolated)', () => {
  test('passes one UUID and explicit daemon home through the Windows batch launcher', async () => {
    vi.stubEnv('PASEO_HOST', 'unrelated-host:9999');
    await stopAgent(id);
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    const [executable, args, options] = mocks.execute.mock.calls[0];
    expect(executable.toLowerCase()).toMatch(/cmd\.exe$/);
    expect(args).toEqual(['/d', '/v:off', '/s', '/c', `""${cli}" "stop" "${id}" "--json" "--home" "${home}""`]);
    expect(options).toMatchObject({ windowsHide: true, timeout: 20000, maxBuffer: 128 * 1024, windowsVerbatimArguments: true });
    expect(JSON.stringify(args)).not.toMatch(/app\.asar|runner|node-script|--all|--cwd/);
  });

  test('runs a Windows native launcher directly without a command shell', async () => {
    const executable = 'C:\\Tools\\paseo.exe';
    mocks.files.add(executable);
    vi.stubEnv('PASEO_CLI', executable);
    await stopAgent(id);
    expect(mocks.execute.mock.calls[0].slice(0, 2)).toEqual([executable, ['stop', id, '--json', '--home', home]]);
  });

  test('does not execute anything for invalid agent input', async () => {
    await expect(stopAgent(`${id} & whoami`)).rejects.toThrow(/无效/);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  test('fails closed when the daemon target is unknown', async () => {
    vi.stubEnv('PASEO_HOME', '');
    await expect(stopAgent(id)).rejects.toThrow(/PASEO_HOME/);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  test('sanitizes errors and never retries an uncertain stop request', async () => {
    mocks.execute.mockImplementation((_file, _args, _options, callback) => {
      callback(new Error('private token in stderr'), '', 'private token in stderr');
      return {};
    });
    await expect(stopAgent(id)).rejects.toThrow(/^Paseo 停止请求失败或超时/);
    expect(mocks.execute).toHaveBeenCalledTimes(1);
  });
});

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { posix, win32 } from 'node:path';

const execute = promisify(execFile);

export type StopCapability =
  | { available: true; transport: 'cli'; source: 'PASEO_CLI' | 'PATH'; cli: string; home: string }
  | { available: false; reason: 'missing-home' | 'missing-cli' | 'unsupported-cli' | 'unsafe-shell-path'; message: string };

/** SDK 0.15.2's public Agent handle has no cancel/stop. Discover only a public CLI launcher. */
export function getStopCapability(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): StopCapability {
  const paths = platform === 'win32' ? win32 : posix;
  const home = env.PASEO_HOME;
  if (!home || !paths.isAbsolute(home)) {
    return { available: false, reason: 'missing-home', message: '无法确认当前主机 PASEO_HOME，未发送停止请求。' };
  }
  const source = env.PASEO_CLI ? 'PASEO_CLI' : 'PATH';
  const candidates = env.PASEO_CLI ? [env.PASEO_CLI] : (env.PATH ?? '').split(platform === 'win32' ? ';' : ':')
    .filter(directory => paths.isAbsolute(directory))
    .flatMap(directory => (platform === 'win32' ? ['paseo.exe', 'paseo.cmd', 'paseo.bat', 'paseo.com'] : ['paseo'])
      .map(name => paths.join(directory, name)));
  const cli = candidates.find(candidate => paths.isAbsolute(candidate) && existsSync(candidate));
  if (!cli) {
    return { available: false, reason: 'missing-cli', message: 'Paseo 公开 CLI 不可用，请检查 PASEO_CLI 或 PATH 后重试。' };
  }
  if (platform === 'win32' && !/\.(exe|com|cmd|bat)$/i.test(cli)) {
    return { available: false, reason: 'unsupported-cli', message: 'PASEO_CLI 必须指向可执行的公开 CLI 启动器。' };
  }
  // Batch files need cmd.exe. Refuse expansion/control characters instead of interpreting them.
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(cli) && /["%!^&|<>\r\n]/.test(cli + home)) {
    return { available: false, reason: 'unsafe-shell-path', message: 'Paseo CLI 或主机目录包含不支持的命令字符，未发送停止请求。' };
  }
  return { available: true, transport: 'cli', source, cli, home };
}

/** Only GoalService's explicit pause action calls this; deleting a Goal must not interrupt a turn. */
export async function stopAgent(agentId: string): Promise<void> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(agentId)) throw new Error('无效会话。');
  const capability = getStopCapability();
  if (!capability.available) throw new Error(capability.message);
  const { cli, home } = capability;
  // Explicit --home prevents an inherited PASEO_HOST or CLI default from selecting another daemon.
  const args = ['stop', agentId, '--json', '--home', home];
  const options = { windowsHide: true, timeout: 20000, maxBuffer: 128 * 1024 };
  try {
    if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(cli)) {
      const command = '"' + [cli, ...args].map(argument => '"' + argument + '"').join(' ') + '"';
      await execute(process.env.ComSpec || 'cmd.exe', ['/d', '/v:off', '/s', '/c', command], {
        ...options, windowsVerbatimArguments: true,
      });
    } else {
      await execute(cli, args, options);
    }
  } catch {
    // A timeout or lost response is uncertain: never retry or include CLI diagnostics in the error.
    throw new Error('Paseo 停止请求失败或超时；请刷新确认当前执行状态后再操作。');
  }
}

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { goalSchema, type Goal } from '../shared/contracts';

export function findCodexBinary(): string {
  const isFile = (path: string) => { try { return statSync(path).isFile(); } catch { return false; } };
  const override = process.env.PASEO_GOAL_CODEX_BIN;
  if (override && isFile(override)) return override;
  const directories = (process.env.PATH ?? '').split(delimiter).map(path => path.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  const paths: string[] = [];
  const addDirectory = (directory: string) => {
    paths.push(join(directory, process.platform === 'win32' ? 'codex.exe' : 'codex'));
    if (process.platform !== 'win32') return;
    // npm can use any prefix. Resolve its native executable without executing a .cmd/.ps1 shim.
    const platformPackage = `codex-win32-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;
    const target = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
    const vendor = ['@openai', platformPackage, 'vendor', target, 'bin', 'codex.exe'];
    paths.push(join(directory, 'node_modules', '@openai', 'codex', 'node_modules', ...vendor));
    paths.push(join(directory, 'node_modules', ...vendor));
  };
  directories.forEach(addDirectory);
  if (process.platform === 'win32') {
    addDirectory(join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'npm'));
  }
  const found = paths.find(isFile);
  if (!found) throw new Error('找不到 Codex 可执行文件，请检查此主机的 Codex 安装。');
  return found;
}

type Pending = { resolve(value: any): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> };

/** This connection manages persisted Goals only; it never resumes a user's thread. */
export class CodexGoalClient {
  private process: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private pending = new Map<number, Pending>();
  private sequence = 0;
  constructor(private options: { home?: string; binary?: string; timeoutMs?: number } = {}) {}

  private connect(): Promise<void> {
    if (this.ready) return this.ready;
    const child = spawn(this.options.binary ?? findCodexBinary(), ['app-server', '--stdio'], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...(this.options.home ? { CODEX_HOME: this.options.home } : {}) },
    });
    this.process = child;
    // Never forward native stderr: config/MCP diagnostics can contain credentials.
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      let message: any;
      try { message = JSON.parse(line); } catch { return; }
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id); clearTimeout(pending.timer);
      if (message.error) {
        const code = message.error.code;
        const diagnostic = String(message.error.message ?? '');
        const safe = code === -32601 ? '当前 Codex 版本不支持目标接口，请更新此主机的 Codex。'
          : /not found|no rollout/i.test(diagnostic) ? '找不到目标对应的 Codex 线程，请打开原会话后刷新。'
          : /locked|lock|loaded by|another process/i.test(diagnostic) ? 'Codex 线程正被其他进程占用，请稍后刷新重试。'
          : /origin|authorization|authoriz|provenance/i.test(diagnostic) ? 'Codex 未接受此次目标操作的用户授权，请刷新后重试。'
          : /budget/i.test(diagnostic) ? 'Codex 未接受此 Token 预算，请核对预算后重试。'
          : 'Codex 无法完成目标操作，请刷新确认目标状态后重试。';
        pending.reject(new Error(safe));
      }
      else pending.resolve(message.result);
    });
    const disconnected = () => {
      lines.close();
      if (this.process !== child) return;
      this.process = null; this.ready = null;
      for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(new Error('Codex 目标连接已断开，请重试。')); }
      this.pending.clear();
    };
    child.on('error', disconnected); child.on('exit', disconnected);
    child.stdin.on('error', disconnected); child.stdout.on('error', disconnected);
    this.ready = this.raw('initialize', {
      clientInfo: { name: 'paseo_goal_control', version: '0.1.0' }, capabilities: { experimentalApi: true },
    }).then(() => { child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n'); }).catch(error => { this.close(); throw error; });
    return this.ready;
  }

  private raw(method: string, params: unknown): Promise<any> {
    return new Promise((resolve, reject) => {
      const child = this.process;
      if (!child) { reject(new Error('Codex 目标连接不可用。')); return; }
      const id = ++this.sequence;
      const timer = setTimeout(() => {
        this.pending.delete(id); reject(new Error('读取或更新目标超时，请刷新确认实际状态后重试。')); this.close();
      }, this.options.timeoutMs ?? 15000);
      this.pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n', error => {
        if (!error) return;
        const pending = this.pending.get(id); this.pending.delete(id); clearTimeout(timer);
        pending?.reject(new Error('无法发送目标请求，请重试。'));
      });
    });
  }

  async request(method: string, params: unknown): Promise<any> { await this.connect(); return this.raw(method, params); }
  async get(threadId: string): Promise<Goal | null> {
    const result = await this.request('thread/goal/get', { threadId });
    return result.goal === null ? null : goalSchema.parse(result.goal);
  }
  async set(threadId: string, patch: { objective?: string; status?: Goal['status']; tokenBudget?: number | null }): Promise<Goal> {
    const result = await this.request('thread/goal/set', { threadId, origin: 'user', ...patch });
    return goalSchema.parse(result.goal);
  }
  async clear(threadId: string): Promise<void> { await this.request('thread/goal/clear', { threadId, origin: 'user' }); }
  close(): void {
    const child = this.process;
    this.process = null; this.ready = null;
    for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(new Error('Codex 目标连接已关闭。')); }
    this.pending.clear(); child?.kill();
  }
}

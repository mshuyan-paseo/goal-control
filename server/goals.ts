import { createHash } from 'node:crypto';
import { mutateGoalInput, type Goal, type GoalMutation, type GoalView } from '../shared/contracts';

export type GoalAgent = GoalView['agent'] & { threadId: string; provider: string; archived?: boolean };
export interface GoalDependencies {
  agent(id: string): Promise<GoalAgent>;
  get(threadId: string): Promise<Goal | null>;
  set(threadId: string, patch: { objective?: string; status?: Goal['status']; tokenBudget?: number | null }): Promise<Goal>;
  clear(threadId: string): Promise<void>;
  stop(agentId: string): Promise<void>;
  send(agentId: string): Promise<void>;
}

export function goalRevision(goal: Goal | null): string {
  // Usage updates continuously while a run is active; only editable state participates.
  return createHash('sha256').update(JSON.stringify(goal && [goal.threadId, goal.createdAt, goal.objective, goal.status, goal.tokenBudget])).digest('hex');
}

export class GoalService {
  private locks = new Map<string, Promise<unknown>>();
  constructor(private dependencies: GoalDependencies) {}
  private async agent(id: string): Promise<GoalAgent> {
    const agent = await this.dependencies.agent(id);
    if (agent.provider !== 'codex') throw new Error('当前目标控制仅支持 Codex 会话。');
    if (agent.archived || agent.status === 'closed') throw new Error('会话已关闭或归档，无法管理目标。');
    if (!agent.threadId) throw new Error('此会话尚未建立 Codex 线程，请先发送一条消息。');
    return agent;
  }
  async read(id: string): Promise<GoalView> {
    const agent = await this.agent(id);
    const goal = await this.dependencies.get(agent.threadId);
    return { agent: { id: agent.id, title: agent.title, status: agent.status, workspaceId: agent.workspaceId }, goal, revision: goalRevision(goal), fetchedAt: Date.now() };
  }
  /** Answer delivery owns the next prompt. Only reactivate that same formerly active Goal. */
  async resumeAfterAnswer(id: string, atQuestion: Goal, stillAllowed: () => boolean): Promise<GoalView | null> {
    const agent = await this.agent(id);
    return this.serialize(agent.threadId, async () => {
      if (!stillAllowed() || atQuestion.status !== 'active') return null;
      const current = await this.read(id);
      const goal = current.goal;
      if (!goal || goal.status !== 'blocked' || goal.threadId !== atQuestion.threadId ||
        goal.createdAt !== atQuestion.createdAt || goal.objective !== atQuestion.objective ||
        goal.tokenBudget !== atQuestion.tokenBudget ||
        (goal.tokenBudget !== null && goal.tokensUsed >= goal.tokenBudget) || !stillAllowed()) return null;
      await this.dependencies.set(goal.threadId, { status: 'active' });
      const result = await this.read(id);
      if (!result.goal || result.goal.status !== 'active' || result.goal.objective !== atQuestion.objective ||
        result.goal.createdAt !== atQuestion.createdAt) throw new Error('回答已送达，但目标恢复尚未确认，请检查实际状态。');
      return result;
    });
  }
  async mutate(input: GoalMutation): Promise<{ view: GoalView; message: string; warning: string | null; verified: boolean }> {
    const request = mutateGoalInput.parse(input);
    const agent = await this.agent(request.agentId);
    return this.serialize(agent.threadId, () => this.apply(request));
  }
  private async serialize<T>(threadId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(threadId) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(operation);
    this.locks.set(threadId, task);
    try { return await task; }
    finally { if (this.locks.get(threadId) === task) this.locks.delete(threadId); }
  }
  private async apply(input: GoalMutation) {
    const deps = this.dependencies;
    let agent = await this.agent(input.agentId);
    const before = await deps.get(agent.threadId);
    // Pause is user intent, not an edit: status-only progress must not make it lose to auto-resume.
    // Hashing the other fields still rejects a different objective, budget or Goal identity.
    const pauseStatusRace = input.action === 'pause' && before && ['active','blocked','paused'].includes(before.status) &&
      (['active','blocked'] as const).some(status => goalRevision({ ...before, status }) === input.expectedRevision);
    if (goalRevision(before) !== input.expectedRevision && !pauseStatusRace) throw new Error('目标已变更，请刷新后检查最新目标，再保存你的修改。');
    let message = '';
    let warning: string | null = null;
    let lastKnownGoal = before;
    const refreshAgent = async () => {
      try { agent = await this.agent(input.agentId); return true; }
      catch { warning = '目标状态已更新，但无法确认会话运行状态，请刷新后重试。'; return false; }
    };
    const wake = async () => {
      const known = await refreshAgent();
      if (known && agent.status === 'running') return;
      try { if (!known) throw new Error('Unknown execution state'); await deps.send(agent.id); }
      catch {
        warning = '启动执行失败，目标已保留。请刷新确认状态后重试。';
        try {
          const current = await deps.get(agent.threadId);
          if (current && current.objective === lastKnownGoal?.objective && current.status === 'active') lastKnownGoal = await deps.set(agent.threadId, { status: 'paused' });
        } catch { warning = '启动执行失败，且无法确认是否已恢复暂停。请刷新目标，并在会话中检查执行状态。'; }
      }
    };
    if (input.action === 'save') {
      if (!input.objective) throw new Error('请输入目标内容。');
      lastKnownGoal = await deps.set(agent.threadId, { objective: input.objective, status: 'active', ...(input.tokenBudget !== undefined ? { tokenBudget: input.tokenBudget } : {}) });
      await wake();
      message = before?.status==='active' ? '目标已保存。' : '目标已保存并启用。';
      if(warning) message = '目标已保存，启动尚未完成。';
      if (before && agent.status === 'running') message += '当前轮结束后将按最新目标继续。';
    } else {
      if (!before) throw new Error('此会话还没有目标，请先新建目标。');
      if (input.action === 'resume') {
        lastKnownGoal = await deps.set(agent.threadId, { status: 'active' });
        await wake();
        message = warning ? '启动未完成。' : '目标已开始执行。';
      } else {
        if (input.action === 'pause') lastKnownGoal = await deps.set(agent.threadId, { status: 'paused' });
        else { await deps.clear(agent.threadId); lastKnownGoal = null; }
        if (input.action === 'pause') {
          const known = await refreshAgent();
          if (!known || agent.status === 'running' || agent.status === 'initializing') {
            try { await deps.stop(agent.id); }
            catch { warning = '目标状态已更新，但停止当前执行失败。请在会话中点击停止，并刷新确认。'; }
          }
          message = '目标已暂停。';
        } else {
          message = '目标已删除，当前执行将继续完成这一轮。';
        }
      }
    }
    try {
      const view = await this.read(input.agentId);
      if (input.action === 'pause' && ['running', 'initializing'].includes(view.agent.status)) {
        warning = '目标状态已更新，但当前执行尚未停止。请在会话中点击停止，并刷新确认。';
      }
      return { view, message, warning, verified: true };
    } catch {
      const view: GoalView = { agent: { id: agent.id, title: agent.title, status: agent.status, workspaceId: agent.workspaceId }, goal: lastKnownGoal, revision: goalRevision(lastKnownGoal), fetchedAt: 0 };
      return { view, message: '目标操作已提交，请刷新确认最终状态。', warning: [warning, '回读确认失败，请刷新后再操作。'].filter(Boolean).join(' '), verified: false };
    }
  }
}

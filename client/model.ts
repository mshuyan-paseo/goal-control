import type { RpcOutput } from '@getpaseo/plugin';
import type { Goal, GoalMutation, GoalView, listGoals, mutateGoal } from '../shared/contracts';

export type GoalDirectory = RpcOutput<typeof listGoals>;
export interface GoalTransport {
  get(agentId: string): Promise<GoalView>;
  list(): Promise<GoalDirectory>;
  mutate(input: GoalMutation): Promise<RpcOutput<typeof mutateGoal>>;
}
export const statusLabels: Record<Goal['status'], string> = {
  active: '已启用', paused: '已暂停', blocked: '受阻', usageLimited: '用量受限',
  budgetLimited: '预算已用尽', complete: '已完成',
};
export function agentStatusLabel(status: string): string {
  return ({ running: '运行中', initializing: '启动中', idle: '空闲', error: '异常', closed: '已关闭' } as Record<string, string>)[status] ?? '状态未知';
}
export const statusHints: Record<Goal['status'], string> = {
  active: '目标已启用，实际执行状态以原会话为准。',
  paused: '目标已暂停。可继续执行，或编辑后保存并开始。',
  blocked: '目标执行受阻，请先查看会话，再继续执行。',
  usageLimited: '已达到服务商用量限制，请在用量恢复后继续。',
  budgetLimited: 'Token 预算已用尽。本页仅展示预算，请处理预算限制后刷新。',
  complete: '此目标已完成。可重新开始，或删除后为此会话创建新目标。',
};
export function goalStatusLabel(goal: Goal, agentStatus?: string): string {
  if (goal.status !== 'active') return statusLabels[goal.status];
  if (agentStatus === 'running') return '执行中';
  if (agentStatus === 'initializing') return '启动中';
  return statusLabels.active;
}
export function pillLabel(goal: Goal | null, stale = false, agentStatus?: string): string {
  if (!goal) return '';
  return `目标 · ${goalStatusLabel(goal, stale ? undefined : agentStatus)}${stale ? '（过期）' : ''}`;
}
export interface Draft { objective: string; revision: string }
export interface GoalState {
  view: GoalView | null;
  draft: Draft | null;
  stale: boolean;
  loading: boolean;
  busy: boolean;
  error: string | null;
  message: string | null;
  warning: string | null;
  verifiedAt: number;
}
const emptyState = (): GoalState => ({ view: null, draft: null, stale: true, loading: false,
  busy: false, error: null, message: null, warning: null, verifiedAt: 0 });
const draftFor = (view: GoalView): Draft => ({ objective: view.goal?.objective ?? '', revision: view.revision });
export function isDirty(state: GoalState): boolean {
  return !!state.draft && !!state.view && state.draft.objective !== (state.view.goal?.objective ?? '');
}
export function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (/[\u3400-\u9fff]/.test(raw)) return raw;
  if (/revision|conflict|changed elsewhere|stale/i.test(raw)) return '目标已在其他设备修改，请刷新并核对最新内容。';
  if (/not found|not available|no longer/i.test(raw)) return '找不到此会话或目标，请刷新会话列表。';
  if (/not.*codex|unsupported|provider/i.test(raw)) return '此会话暂不支持目标控制，请检查会话类型与服务状态。';
  if (/timeout|timed out/i.test(raw)) return '主机响应超时，请刷新后重试。';
  return '无法确认主机状态，请检查连接并刷新。';
}

export interface GoalStore {
  readonly transport: GoalTransport;
  snapshot(id: string): GoalState;
  subscribe(listener: () => void): () => void;
  edit(id: string, patch: Partial<Pick<Draft, 'objective'>>): void;
  rebase(id: string, keepDraft: boolean): void;
  refresh(id: string): Promise<void>;
  act(id: string, action: GoalMutation['action']): Promise<void>;
}

/** Class-free for the host's Hermes bundle. Drafts keep their original settings revision. */
export function createGoalStore(transport: GoalTransport): GoalStore {
  const states = new Map<string, GoalState>();
  const listeners = new Set<() => void>();
  const reads = new Map<string, Promise<void>>();
  const generations = new Map<string, number>();
  const snapshot = (id: string): GoalState => {
    if (!states.has(id)) states.set(id, emptyState());
    return states.get(id)!;
  };
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  function patch(id: string, update: Partial<GoalState>) {
    states.set(id, { ...snapshot(id), ...update });
    listeners.forEach(listener => listener());
  }
  function edit(id: string, update: Partial<Pick<Draft, 'objective'>>) {
    const draft = snapshot(id).draft;
    if (draft && !snapshot(id).busy) patch(id, { draft: { ...draft, ...update } });
  }
  function rebase(id: string, keepDraft: boolean) {
    const state = snapshot(id);
    if (!state.view || state.stale || state.busy) return;
    patch(id, { draft: keepDraft && state.draft ? { ...state.draft, revision: state.view.revision } : draftFor(state.view), message: null, warning: null });
  }
  function refresh(id: string): Promise<void> {
    if (snapshot(id).busy) return Promise.resolve();
    const pending = reads.get(id);
    if (pending) return pending;
    const generation = generations.get(id) ?? 0;
    patch(id, { loading: true });
    const task = transport.get(id).then(view => {
      if ((generations.get(id) ?? 0) !== generation) return;
      const previous = snapshot(id);
      patch(id, { view, draft: !previous.draft || !isDirty(previous) ? draftFor(view) : previous.draft,
        stale: false, error: null, verifiedAt: Date.now() });
    }).catch(error => {
      if ((generations.get(id) ?? 0) === generation) patch(id, { stale: true, error: errorMessage(error) });
    }).finally(() => {
      reads.delete(id);
      if ((generations.get(id) ?? 0) === generation) patch(id, { loading: false });
    });
    reads.set(id, task);
    return task;
  }
  async function act(id: string, action: GoalMutation['action']) {
    const state = snapshot(id);
    if (!state.view || state.stale || state.busy) return;
    if (action === 'save' && !state.view.goal) return;
    if (Date.now() - state.verifiedAt > 20000) {
      patch(id, { stale: true, error: '请先刷新目标，再进行修改。' });
      return;
    }
    const draft = state.draft;
    if (action === 'save' && (!draft?.objective.trim() || draft.objective.trim().length > 32000 ||
      draft.revision !== state.view.revision)) return;
    generations.set(id, (generations.get(id) ?? 0) + 1);
    patch(id, { busy: true, loading: false, message: null, warning: null });
    try {
      const result = await transport.mutate({ agentId: id, action,
        expectedRevision: action === 'save' ? draft!.revision : state.view.revision,
        ...(action === 'save' ? { objective: draft!.objective.trim() } : {}) });
      if ('verified' in result && result.verified === false) {
        patch(id, { view: result.view, stale: true, error: result.warning ?? '操作已提交，请刷新确认实际状态。',
          message: result.message, warning: result.warning });
        return;
      }
      patch(id, { view: result.view,
        draft: action === 'save' || action === 'delete' ? draftFor(result.view) :
          isDirty(state) ? draft : draftFor(result.view),
        stale: false, error: null, message: result.message, warning: result.warning, verifiedAt: Date.now() });
    } catch (error) {
      patch(id, { stale: true, message: `修改尚未确认：${errorMessage(error)}` });
    } finally {
      patch(id, { busy: false });
    }
    // An uncertain mutation is never retried automatically; only read its actual result.
    if (snapshot(id).stale) {
      await reads.get(id);
      await refresh(id);
    }
  }
  return { transport, snapshot, subscribe, edit, rebase, refresh, act };
}

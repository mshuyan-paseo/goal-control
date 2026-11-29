import type { PluginButtonRegistration, PluginClientContext } from '@getpaseo/plugin/client';
import { AppState } from 'react-native';
import { listGoals, type Goal } from '../shared/contracts';
import { pillLabel } from './model';
import { HostAgentGoalPopover } from './host';
import { notifyGoalChange, subscribeGoalChanges } from './goal-changes';

type Agent = { id: string; workspaceId: string; provider: string; status: string };
type AgentListResult = Awaited<ReturnType<PluginClientContext['paseo']['agents']['list']>>;
type AgentListSubscription = NonNullable<AgentListResult['subscription']>;
/** One owned directory observation, paginated reads, and a single bounded Goal poll. */
export function registerGoalPills(client: PluginClientContext) {
  let disposed = false;
  let active = AppState.currentState === 'active' || AppState.currentState == null;
  let loading = false;
  let rerun = false;
  let polling = false;
  let observing = false;
  let directoryTimer: ReturnType<typeof setTimeout> | undefined;
  let owned: AgentListSubscription | undefined;
  let unlisten: (() => void) | undefined;
  const abort = new AbortController();
  type Toolbar = { workspaceId: string; registration: PluginButtonRegistration; goal: Goal; agentStatus: string };
  const pills = new Map<string, Toolbar>();
  let goalGeneration = 0;
  function removeToolbar(toolbar: Toolbar) { toolbar.registration.remove(); }
  let agents: Agent[] = [];
  let goalEntries: Awaited<ReturnType<typeof fetchGoals>> | null = null;
  let goalStale = true;
  let directoryStale = true;
  async function fetchGoals() { return (await client.rpc(listGoals, {})).entries; }
  function reconcile() {
    if (disposed) return;
    const present = new Set(agents.map(agent => agent.id));
    for (const [id, pill] of pills) if (!present.has(id)) { removeToolbar(pill); pills.delete(id); }
    for (const agent of agents) {
      const entry = goalEntries?.find(item => item.id === agent.id);
      const existing = pills.get(agent.id);
      if (existing && existing.workspaceId !== agent.workspaceId) { removeToolbar(existing); pills.delete(agent.id); }
      const current = pills.get(agent.id);
      const known = !goalStale && !!entry && !entry.error;
      if (known && entry.goal === null) {
        if (current) removeToolbar(current);
        pills.delete(agent.id);
        continue;
      }
      // Loading/errors never invent an entry. Previously confirmed goals may remain visibly stale.
      if (!current && (!known || !entry.goal || directoryStale)) continue;
      const goal = known && entry.goal ? entry.goal : current!.goal;
      const agentStatus = directoryStale ? (known ? entry.status : current!.agentStatus) : agent.status;
      const label = pillLabel(goal, directoryStale || !known, agentStatus);
      if (current) {
        current.goal = goal;
        current.agentStatus = agentStatus;
        current.registration.update({ label, title: label });
      } else {
        const registration = client.addComposerPill({
          id: 'goal',
          workspaceId: agent.workspaceId,
          agentId: agent.id,
          button: {
            title: label,
            label,
            icon: 'Target',
            behavior: { kind: 'popover', Content: HostAgentGoalPopover },
          },
        });
        pills.set(agent.id, { workspaceId: agent.workspaceId, goal, agentStatus, registration });
      }
    }
  }
  async function poll() {
    if (disposed || !active || polling) return;
    polling = true;
    const generation = goalGeneration;
    try { const entries = await fetchGoals(); if (!disposed && generation === goalGeneration) { goalEntries = entries; goalStale = false; } }
    catch { goalStale = true; }
    finally { polling = false; reconcile(); if (!disposed && generation !== goalGeneration) void poll(); }
  }
  async function directory(first?: AgentListResult) {
    if (disposed) return;
    if (loading) { rerun = true; return; }
    loading = true;
    try {
      const filter = { includeArchived: false };
      let page = first ?? await client.paseo.agents.list({ filter, page: { limit: 100 }, signal: abort.signal });
      const collected = [...page.entries];
      const cursors = new Set<string>();
      while (page.pageInfo.nextCursor && !disposed) {
        const cursor = page.pageInfo.nextCursor;
        if (cursors.has(cursor)) throw new Error('Session pagination did not advance.');
        cursors.add(cursor);
        page = await client.paseo.agents.list({ filter, page: { limit: 100, cursor }, signal: abort.signal });
        collected.push(...page.entries);
      }
      if (disposed) return;
      agents = [...new Map(collected.filter(({ agent }) => agent.provider === 'codex' && agent.workspaceId && !agent.archivedAt)
        .map(({ agent }) => [agent.id, { id: agent.id, workspaceId: agent.workspaceId!, provider: agent.provider, status: agent.status }])).values()];
      directoryStale = false;
      reconcile();
    } catch { directoryStale = true; reconcile(); }
    finally {
      loading = false;
      if (rerun && !disposed) { rerun = false; void directory(); }
    }
  }
  async function observe() {
    if (observing || disposed || owned) return;
    observing = true;
    try {
      const result = await client.paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 100 }, subscribe: {}, signal: abort.signal });
      if (disposed) { await result.subscription.release(); return; }
      owned = result.subscription;
      unlisten = owned.subscribe({ snapshot: snapshot => { void directory(snapshot); },
        update: () => {
          if (disposed) return;
          if (!directoryTimer) directoryTimer = setTimeout(() => { directoryTimer = undefined; void directory(); }, 250);
        }, error: () => {
          directoryStale = true;
          unlisten?.();
          const failed = owned;
          owned = undefined;
          void failed?.release().catch(() => {});
          reconcile();
        } });
    } catch { directoryStale = true; reconcile(); }
    finally { observing = false; }
  }
  void observe();
  void poll();
  const stopChanges = subscribeGoalChanges(client.paseo, view => {
    if (disposed) return;
    goalGeneration++;
    goalEntries = [...(goalEntries ?? []).filter(entry => entry.id !== view.agent.id), { ...view.agent, goal: view.goal, error: null }];
    const current = pills.get(view.agent.id);
    if (!view.goal && current) { removeToolbar(current); pills.delete(view.agent.id); }
    reconcile();
    void poll();
  });
  const timer = setInterval(() => { void poll(); if (!owned && !disposed && active) void observe(); }, 8000);
  const appState = AppState.addEventListener('change', value => {
    active = value === 'active';
    if (active) { void directory(); void poll(); }
  });
  return async function cleanupGoalPills() {
    disposed = true;
    clearInterval(timer);
    if (directoryTimer) clearTimeout(directoryTimer);
    appState.remove();
    abort.abort();
    unlisten?.();
    stopChanges();
    for (const pill of pills.values()) removeToolbar(pill);
    pills.clear();
    await owned?.release();
  };
}

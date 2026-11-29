import type { PluginServerContext, PluginHandlerContext } from '@getpaseo/plugin/server';
import { getGoal, listGoals, mutateGoal } from './shared/contracts';
import { CodexGoalClient } from './server/codex';
import { GoalService, type GoalAgent } from './server/goals';
import { stopAgent } from './server/stop-agent';
import { OwnerGoalCommands } from './server/owner';
import { GoalAcknowledgements } from './server/acknowledge';
import { AnsweredGoals } from './server/answered-goals';

export default function contribute(server: PluginServerContext) {
  const native = new CodexGoalClient();
  const owners = new Map<string,string>();
  let acknowledgements:GoalAcknowledgements|undefined;
  function service({ paseo }: PluginHandlerContext) {
    // Shared lock service keeps concurrent desktop/mobile requests serialized.
    return getService(paseo);
  }
  let instance: GoalService | undefined;
  const answeredGoals = new AnsweredGoals((id, goal, allowed) => instance?.resumeAfterAnswer(id, goal, allowed) ?? Promise.resolve(null));
  const getService = (paseo: PluginHandlerContext['paseo']) => {
    if(instance)return instance;
    acknowledgements=new GoalAcknowledgements(paseo);
    const commands=new OwnerGoalCommands({
      read:threadId=>native.get(threadId),
      supports:async id=>{const result=await paseo.agents.ref(id).commands();return !result.error&&result.commands.some(command=>command.name==='goal'&&command.kind==='command');},
      send:(id,command)=>acknowledgements!.send(id,command),
    });
    const owner=(threadId:string)=>{const id=owners.get(threadId);if(!id)throw new Error('无法定位目标所属会话，请刷新。');return id;};
    return instance = new GoalService({
    agent: async id => {
      let result;
      try { result = await paseo.agents.ref(id).refresh(); }
      catch { throw new Error('无法读取会话状态，请确认主机连接后刷新。'); }
      if (!result) throw new Error('找不到此主机上的会话。');
      const agent = result.agent;
      // Read only the native identity; never project provider configuration or credentials.
      const persistence = (agent as unknown as { persistence?: { sessionId?: string } }).persistence;
      const threadId=agent.runtimeInfo?.sessionId ?? persistence?.sessionId ?? '';
      if(threadId)owners.set(threadId,agent.id);
      if (threadId && agent.provider === 'codex') {
        for (const request of agent.pendingPermissions ?? []) answeredGoals.asked(agent.id, request, () => native.get(threadId));
      }
      return { id: agent.id, title: agent.title || '未命名会话', status: agent.status,
        workspaceId: agent.workspaceId ?? null, threadId,
        provider: agent.provider, archived: Boolean(agent.archivedAt),
      } satisfies GoalAgent;
    },
    get: threadId => native.get(threadId), set: (threadId, patch) => commands.set(owner(threadId),threadId,patch), clear: threadId => commands.clear(owner(threadId),threadId),
    stop: stopAgent,
    send: async id => {
      await paseo.agents.ref(id).send('用户已在目标面板点击开始/继续。请先读取当前实际保存的 Goal，按该目标继续执行并验证结果。不要新建或替换目标；如果没有目标记录，请停止并报告。', { activeTurnBehavior: 'steer' });
    },
    });
  };
  server.handle(getGoal, async (input, context) => service(context).read(input.agentId));
  server.handle(mutateGoal, async (input, context) => {
    // User control wins over an older answer, including while its native write is queued.
    answeredGoals.invalidate(input.agentId);
    return service(context).mutate(input);
  });
  const removers = [
    server.on('agent.permission_requested', (event, context) => {
      if (event.agent.provider === 'codex') answeredGoals.asked(event.agent.id, event.request, async () => (await service(context).read(event.agent.id)).goal);
    }),
    server.on('agent.permission_resolved', async (event) => {
      if (event.agent.provider === 'codex') await answeredGoals.answered(event.agent.id, event.requestId, event.resolution);
    }),
    server.on('agent.archived', event => answeredGoals.invalidate(event.agent.id)),
    server.on('agent.closed', event => answeredGoals.invalidate(event.agent.id)),
  ];
  server.handle(listGoals, async (_input, context) => {
    const agents = [];
    let cursor: string | undefined;
    do {
      const page = await context.paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 100, ...(cursor ? { cursor } : {}) } });
      agents.push(...page.entries.map(entry => entry.agent));
      cursor = page.pageInfo.hasMore ? page.pageInfo.nextCursor ?? undefined : undefined;
    } while (cursor);
    const entries = await Promise.all(agents.filter(agent => agent.provider === 'codex' && !agent.archivedAt).map(async agent => {
      try { const view = await service(context).read(agent.id); return { ...view.agent, goal: view.goal, error: null }; }
      catch { return { id: agent.id, title: agent.title || '未命名会话', status: agent.status, workspaceId: agent.workspaceId ?? null, goal: null, error: '目标暂时无法读取，请打开会话后刷新。' }; }
    }));
    return { entries };
  });
  return () => {answeredGoals.close();for(const remove of removers)remove();acknowledgements?.close();native.close();};
}

import { describe, expect, test } from 'vitest';
import { GoalService, goalRevision, type GoalAgent, type GoalDependencies } from '../server/goals';
import type { Goal } from '../shared/contracts';

const id = '97a6b590-8cde-4588-abac-e111761b89eb';
function setup(initial: Goal | null = { threadId: 'thread', objective: 'Original', status: 'active', tokenBudget: null, tokensUsed: 10, timeUsedSeconds: 2, createdAt: 10, updatedAt: 11 }) {
  let goal = initial;
  const calls: string[] = [];
  const agent: GoalAgent = { id, title: '代码生成智能体', status: 'running', workspaceId: 'workspace', threadId: 'thread', provider: 'codex' };
  let stopFails = false; let sendFails = false;
  const deps: GoalDependencies = {
    agent: async () => ({ ...agent }),
    get: async () => goal ? { ...goal } : null,
    set: async (_thread, patch) => { calls.push('set:' + (patch.status ?? 'edit')); goal = { ...(goal ?? { threadId:'thread', objective:'', status:'paused', tokenBudget:null, tokensUsed:0, timeUsedSeconds:0, createdAt:10, updatedAt:11 }), ...patch }; return {...goal}; },
    clear: async () => { calls.push('clear'); goal = null; },
    stop: async () => { calls.push('stop'); if(stopFails) throw new Error('internal secret'); agent.status = 'idle'; },
    send: async () => { calls.push('send'); if(sendFails) throw new Error('internal secret'); agent.status = 'running'; },
  };
  return { service: new GoalService(deps), calls, agent, deps, goal: () => goal, failStop: () => { stopFails = true; }, failSend: () => { sendFails = true; } };
}

describe('Goal controls', () => {
  test('an answer resumes only a goal that was active at the question and is now blocked, without sending another prompt', async () => {
    const s=setup();const original=(await s.service.read(id)).goal!;
    await s.deps.set('thread',{status:'blocked'});s.calls.length=0;s.agent.status='idle';
    const result=await s.service.resumeAfterAnswer(id,original,()=>true);
    expect(result?.goal?.status).toBe('active');expect(s.calls).toEqual(['set:active']);
    expect(result?.goal?.objective).toBe(original.objective);
  });
  test.each(['paused','complete','usageLimited','budgetLimited','active'] as const)('an answer never changes a currently %s goal',async status=>{
    const s=setup();const original=(await s.service.read(id)).goal!;
    await s.deps.set('thread',{status});s.calls.length=0;
    expect(await s.service.resumeAfterAnswer(id,original,()=>true)).toBeNull();
    expect(s.calls).toEqual([]);expect(s.goal()?.status).toBe(status);
  });
  test('a stale answer cannot resume a deleted, replaced, edited or previously inactive goal',async()=>{
    for(const change of ['deleted','createdAt','objective','previouslyPaused','budget'] as const){
      const s=setup();const original=(await s.service.read(id)).goal!;
      if(change==='previouslyPaused')original.status='paused';
      if(change==='deleted')await s.deps.clear('thread');
      else {await s.deps.set('thread',{status:'blocked'});const goal=s.goal()!;
        if(change==='createdAt')goal.createdAt++;
        if(change==='objective')goal.objective='Different';
        if(change==='budget'){goal.tokenBudget=5;goal.tokensUsed=5;}}
      s.calls.length=0;
      expect(await s.service.resumeAfterAnswer(id,original,()=>true)).toBeNull();
      expect(s.calls).toEqual([]);
    }
  });
  test('manual pause invalidates a pending answer before the shared mutation lock releases',async()=>{
    const s=setup();const original=(await s.service.read(id)).goal!;
    await s.deps.set('thread',{status:'blocked'});s.calls.length=0;
    let valid=true;
    const before=await s.service.read(id);
    const paused=s.service.mutate({agentId:id,expectedRevision:before.revision,action:'pause'});
    valid=false;
    const answered=s.service.resumeAfterAnswer(id,original,()=>valid);
    await paused;expect(await answered).toBeNull();
    expect(s.goal()?.status).toBe('paused');expect(s.calls).not.toContain('set:active');
  });
  test('manual pause wins even when an answer resume has already entered its native write',async()=>{
    const s=setup();const original=(await s.service.read(id)).goal!;
    await s.deps.set('thread',{status:'blocked'});s.calls.length=0;
    const before=await s.service.read(id);
    let entered!:()=>void;let release!:()=>void;let valid=true;
    const writing=new Promise<void>(resolve=>{entered=resolve;});
    const gate=new Promise<void>(resolve=>{release=resolve;});const set=s.deps.set;
    s.deps.set=async(thread,patch)=>{if(patch.status==='active'){entered();await gate;}return set(thread,patch);};
    const answered=s.service.resumeAfterAnswer(id,original,()=>valid);
    await writing;valid=false;
    const paused=s.service.mutate({agentId:id,expectedRevision:before.revision,action:'pause'});
    release();await answered;await paused;
    expect(s.goal()?.status).toBe('paused');expect(s.calls).toEqual(['set:active','set:paused','stop']);
  });

  test('pauses persisted goal before interrupting the original agent', async () => {
    const s=setup(); const v=await s.service.read(id);
    const result=await s.service.mutate({agentId:id,expectedRevision:v.revision,action:'pause'});
    expect(s.calls).toEqual(['set:paused','stop']); expect(result.view.goal?.status).toBe('paused'); expect(result.warning).toBeNull();
  });
  test('resumes an idle paused session through the original agent, without opening a new one', async () => {
    const s=setup(); s.agent.status='idle'; await s.deps.set('thread',{status:'paused'}); s.calls.length=0;
    const v=await s.service.read(id); const result=await s.service.mutate({agentId:id,expectedRevision:v.revision,action:'resume'});
    expect(s.calls).toEqual(['set:active','send']); expect(result.view.goal?.status).toBe('active'); expect(result.view.agent.status).toBe('running');
  });
  test('does not send another prompt when the session is already running', async () => {
    const s=setup(); const v=await s.service.read(id);
    await s.service.mutate({agentId:id,expectedRevision:v.revision,action:'resume'});
    expect(s.calls).not.toContain('send');
  });
  test('rejects stale edits but does not reject merely because token usage changes', async () => {
    const s=setup(); const v=await s.service.read(id);
    await s.deps.set('thread',{objective:'Other client edit'});
    await expect(s.service.mutate({agentId:id,expectedRevision:v.revision,action:'save',objective:'Old draft'})).rejects.toThrow(/已变更/);
    const current=await s.service.read(id);
    const goal=s.goal()!; const before=goalRevision(goal); goal.tokensUsed+=1000;
    expect(goalRevision(goal)).toBe(before);
    await s.service.mutate({agentId:id,expectedRevision:current.revision,action:'save',objective:'Fresh draft'});
    expect(s.goal()?.objective).toBe('Fresh draft');
  });
  test('save-and-start explicitly creates an active goal through native owner commands', async () => {
    const s=setup(null); const v=await s.service.read(id);
    const result=await s.service.mutate({agentId:id,expectedRevision:v.revision,action:'save',objective:'New target',tokenBudget:1000});
    expect(result.view.goal?.status).toBe('active'); expect(s.calls).toEqual(['set:active']);
  });
  test('save-and-start wakes an idle original session',async()=>{
    const s=setup(null);s.agent.status='idle';const v=await s.service.read(id);
    const result=await s.service.mutate({agentId:id,expectedRevision:v.revision,action:'save',objective:'New target'});
    expect(s.calls).toEqual(['set:active','send']);expect(result.view.agent.status).toBe('running');
  });
  test('delete removes only the goal and lets the current run finish', async () => {
    const s=setup();const v=await s.service.read(id);
    const result=await s.service.mutate({agentId:id,expectedRevision:v.revision,action:'delete'});
    expect(s.calls).toEqual(['clear']);expect(result.view.goal).toBeNull();expect(result.view.agent.id).toBe(id);
    expect(result.view.agent.status).toBe('running');expect(result.message).toMatch(/继续完成这一轮/);
    expect(result.warning).toBeNull();
  });
  test('reports a partial stop failure while preserving the actual paused state', async () => {
    const s=setup();s.failStop();const v=await s.service.read(id);
    const result=await s.service.mutate({agentId:id,expectedRevision:v.revision,action:'pause'});
    expect(result.view.goal?.status).toBe('paused');expect(result.warning).toMatch(/停止/);expect(result.warning).not.toContain('secret');
  });
  test('failed wakeup restores paused state and never claims it started', async () => {
    const s=setup();s.agent.status='idle';s.failSend();const v=await s.service.read(id);
    const result=await s.service.mutate({agentId:id,expectedRevision:v.revision,action:'resume'});
    expect(result.view.goal?.status).toBe('paused');expect(result.warning).toMatch(/启动/);expect(result.message).not.toMatch(/已开始/);
  });
  test('serializes simultaneous changes so only one stale revision can win', async () => {
    const s=setup(); const v=await s.service.read(id);
    const results=await Promise.allSettled(['A','B'].map(objective=>s.service.mutate({agentId:id,expectedRevision:v.revision,action:'save',objective})));
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(results.filter(r=>r.status==='rejected')).toHaveLength(1);
  });
  test('rejects empty objectives and unsupported/archived sessions', async () => {
    const s=setup();const v=await s.service.read(id);
    await expect(s.service.mutate({agentId:id,expectedRevision:v.revision,action:'save',objective:'  '})).rejects.toThrow();
    s.agent.provider='opencode';await expect(s.service.read(id)).rejects.toThrow(/Codex/);
  });
  test('detects a successful CLI no-op when the run is still active', async () => {
    const s=setup();s.deps.stop=async()=>{};const v=await s.service.read(id);
    const result=await s.service.mutate({agentId:id,expectedRevision:v.revision,action:'pause'});
    expect(result.warning).toMatch(/停止/);expect(result.view.agent.status).toBe('running');
  });
  test('refreshes execution status after mutation rather than using the old running snapshot', async () => {
    const s=setup();const originalSet=s.deps.set;
    s.deps.set=async(t,p)=>{const goal=await originalSet(t,p);s.agent.status='idle';return goal;};
    const v=await s.service.read(id);await s.service.mutate({agentId:id,expectedRevision:v.revision,action:'resume'});
    expect(s.calls).toContain('send');
  });
  test('keeps a committed delete visible as unverified when final readback fails', async () => {
    const s=setup();const v=await s.service.read(id);const clear=s.deps.clear;
    s.deps.clear=async t=>{await clear(t);s.deps.get=async()=>{throw new Error('native secret');};};
    const result=await s.service.mutate({agentId:id,expectedRevision:v.revision,action:'delete'});
    expect(result.verified).toBe(false);expect(result.view.goal).toBeNull();expect(result.warning).toMatch(/刷新/);
    expect(result.warning).not.toContain('secret');
  });
  test('reports uncertainty when failed startup cannot be rolled back', async () => {
    const s=setup();s.agent.status='idle';const v=await s.service.read(id);
    s.deps.send=async()=>{s.deps.get=async()=>{throw new Error('internal');};throw new Error('send failed');};
    const result=await s.service.mutate({agentId:id,expectedRevision:v.revision,action:'resume'});
    expect(result.verified).toBe(false);expect(result.warning).toMatch(/启动/);expect(result.view.goal?.status).toBe('active');
  });
});

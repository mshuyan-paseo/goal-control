import type { Goal } from '../shared/contracts';

interface OwnerDependencies {
  supports(agentId:string):Promise<boolean>;
  send(agentId:string,command:string):Promise<void>;
  read(threadId:string):Promise<Goal|null>;
}
type Patch={objective?:string;status?:Goal['status'];tokenBudget?:number|null};

/** Route mutations through the session owner: a second writer cannot append native goal instructions. */
export class OwnerGoalCommands {
  private pending=new Map<string,Promise<Goal|null>>();
  constructor(private deps:OwnerDependencies,private timing={pollMs:100,timeoutMs:15000}){}
  private async execute(agentId:string,threadId:string,command:string,matches:(goal:Goal|null)=>boolean):Promise<Goal|null>{
    if(this.pending.has(threadId))throw new Error('上次目标操作仍在确认，请稍后刷新，不要重复提交。');
    const operation=(async()=>{
      if(!await this.deps.supports(agentId))throw new Error('此会话不支持原生目标命令，请更新主机上的 Paseo 和 Codex。');
      // send resolves on the original native handler's timeline acknowledgement, not dispatch.
      await this.deps.send(agentId,command);
      const deadline=Date.now()+this.timing.timeoutMs;
      do{
        const goal=await this.deps.read(threadId);
        if(matches(goal))return goal;
        await new Promise(resolve=>setTimeout(resolve,this.timing.pollMs));
      }while(Date.now()<deadline);
      throw new Error('目标命令已完成，但目标状态已改变，请刷新确认实际状态。');
    })();
    this.pending.set(threadId,operation);
    const release=()=>{if(this.pending.get(threadId)===operation)this.pending.delete(threadId);};
    operation.then(release,release);
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{return await Promise.race([operation,new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(new Error('目标命令已发送，但尚未确认结果。请刷新确认实际目标后再操作，不要重复提交。')),this.timing.timeoutMs);})]);}
    finally{if(timer)clearTimeout(timer);}
  }
  async set(agentId:string,threadId:string,patch:Patch):Promise<Goal>{
    if(this.pending.has(threadId))throw new Error('上次目标操作仍在确认，请稍后刷新，不要重复提交。');
    const before=await this.deps.read(threadId);
    if(this.pending.has(threadId))throw new Error('上次目标操作仍在确认，请稍后刷新，不要重复提交。');
    if(patch.tokenBudget!==undefined&&patch.tokenBudget!==(before?.tokenBudget??null))throw new Error('当前 Paseo 原生目标命令不支持修改预算；面板仅显示已有预算。');
    if(patch.objective!==undefined){
      const objective=patch.objective.trim();
      if(!objective||/^(pause|resume|clear)$/i.test(objective))throw new Error('目标内容不能仅为 pause、resume 或 clear，请填写完整目标。');
      const result=await this.execute(agentId,threadId,'/goal '+objective,goal=>goal?.objective===objective&&goal.status==='active');
      return result!;
    }
    if(patch.status!=='paused'&&patch.status!=='active')throw new Error('不支持的目标操作。');
    if(before?.status===patch.status)return before;
    const result=await this.execute(agentId,threadId,patch.status==='paused'?'/goal pause':'/goal resume',goal=>goal?.status===patch.status);
    return result!;
  }
  async clear(agentId:string,threadId:string):Promise<void>{
    await this.execute(agentId,threadId,'/goal clear',goal=>goal===null);
  }
}

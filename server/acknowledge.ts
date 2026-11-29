import type { PluginHandlerContext } from '@getpaseo/plugin/server';

type Api=PluginHandlerContext['paseo'];

/** Wait for the owner's completed OOB response. Dispatch acknowledgement alone is insufficient. */
export class GoalAcknowledgements {
  private cancellations=new Set<()=>void>();
  private closed=false;
  constructor(private paseo:Api){}
  async send(agentId:string,command:string):Promise<void>{
    if(this.closed)throw new Error('目标操作监听已关闭，请重新连接并刷新确认。');
    const handle=this.paseo.agents.ref(agentId);
    const baseline=await handle.timeline.refetch({direction:'tail',limit:1,projection:'canonical'});
    if(this.closed)throw new Error('目标操作监听已关闭，请重新连接并刷新确认。');
    const after=baseline.entries.at(-1)?.seqEnd??0;
    const expected=command==='/goal pause'?'Goal paused.':command==='/goal resume'?'Goal resumed.':command==='/goal clear'?'Goal cleared.':'Goal set: '+command.slice(6).trim();
    let sent=false;let finished=false;let polling=false;
    let resolve!:()=>void;let reject!:(error:Error)=>void;
    const completion=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});
    void completion.catch(()=>{});
    let unsubscribe:ReturnType<typeof handle.timeline.subscribe>|undefined;
    let timer:ReturnType<typeof setInterval>|undefined;
    const cleanup=()=>{if(timer)clearInterval(timer);unsubscribe?.();this.cancellations.delete(cancel);};
    const settle=(error?:Error)=>{if(finished)return;finished=true;cleanup();if(error)reject(error);else resolve();};
    const cancel=()=>settle(new Error('目标操作监听已关闭，请重新连接并刷新确认。'));
    this.cancellations.add(cancel);
    const accept=(seq:number|undefined,item:{type:string;text?:unknown})=>{
      if(!sent||finished||seq===undefined||seq<=after||item.type!=='assistant_message'||typeof item.text!=='string')return;
      const text=item.text.trim();
      if(text===expected)settle();
      else if(text.startsWith('Failed to update goal:'))settle(new Error('原会话未能完成目标命令，请刷新确认状态后重试。'));
    };
    const reconcile=async()=>{
      if(finished||polling||!sent)return;polling=true;
      try{const page=await handle.timeline.refetch({direction:'tail',limit:100,projection:'canonical'});for(const entry of page.entries)accept(entry.seqEnd,entry.item);}
      catch{/* Keep the write barrier until an actual owner response is recovered. */}
      finally{polling=false;}
    };
    try{
      unsubscribe=handle.timeline.subscribe(update=>{
        if(update.event.type==='timeline')accept('seq' in update?update.seq:undefined,update.event.item);
        else if(update.event.type==='subscription_restored')void reconcile();
      });
      await unsubscribe.ready;
    }catch{finished=true;cleanup();throw new Error('无法建立目标操作确认连接，未发送修改。');}
    if(finished||this.closed)return completion;
    timer=setInterval(()=>void reconcile(),1000);timer.unref();
    sent=true;
    // A send failure may be a lost acknowledgement after dispatch. Do not release the barrier on it.
    void handle.send(command,{activeTurnBehavior:'steer'}).catch(()=>{});
    return completion;
  }
  close(){this.closed=true;for(const cancel of [...this.cancellations])cancel();}
}

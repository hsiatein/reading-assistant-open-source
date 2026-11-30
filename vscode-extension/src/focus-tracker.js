'use strict';

// Runs in the extension host: book Webviews can be hidden, suspended or closed.
// The backend unions these intervals with browser sessions and other windows.
class FocusTracker {
  constructor(api, {focused=false, now=()=>performance.now(), log=()=>{}}={}) {
    this.api=api;this.now=now;this.log=log;this.focused=focused;
    this.ready=false;this.origin=0;this.clock=0;this.last=now();this.queue=[];
    this.initializing=null;this.inflight=null;this.closed=false;this.timers=[];
  }
  time() {return this.origin+(this.now()-this.clock)/1000;}
  async initialize() {
    if(this.closed||this.ready)return;
    if(this.initializing)return this.initializing;
    this.initializing=(async()=>{
      try {
        const data=await this.api.request('/_assist/achievements/progress',undefined,{timeout:10000});
        if(this.closed)return;
        if(!Number.isFinite(data.server_time))throw Error('等待服务器时钟。');
        this.origin=data.server_time;this.clock=this.last=this.now();this.ready=true;
      }catch(error){this.log(error.message);}finally{this.initializing=null;}
    })();
    return this.initializing;
  }
  sample() {
    const end=this.now(),elapsed=(end-this.last)/1000;
    if(this.ready&&!this.closed&&this.focused&&elapsed>0&&elapsed<=5){
      const interval={start:this.origin+(this.last-this.clock)/1000,end:this.origin+(end-this.clock)/1000};
      const tail=this.queue.at(-1);
      if(tail&&Math.abs(tail.end-interval.start)<.002&&interval.end-tail.start<=10)tail.end=interval.end;
      else this.queue.push(interval);
    }
    this.last=end;
  }
  setFocused(value) {
    this.sample();this.focused=!!value;
    if(!this.focused)void this.flush();
  }
  prune() {this.queue=this.queue.filter(i=>i.start>=this.time()-110).slice(-12);}
  async flush() {
    if(!this.ready)return;
    if(this.inflight)return this.inflight;
    this.prune();if(!this.queue.length)return;
    const batch=this.queue.splice(0,12);
    this.inflight=(async()=>{
      try {
        await this.api.request('/_assist/achievements/vscode-focus',{intervals:batch},{timeout:10000});
      }catch(error){
        this.queue=[...batch,...this.queue];this.prune();this.log(error.message);
        if(error.status===400){this.ready=false;this.queue=[];void this.initialize();}
      }finally{this.inflight=null;}
    })();
    return this.inflight;
  }
  start() {
    if(this.closed||this.timers.length)return;
    void this.initialize();
    this.timers.push(setInterval(()=>this.sample(),1000),setInterval(()=>void this.flush(),10000),setInterval(()=>void this.initialize(),30000));
  }
  async dispose() {
    if(this.closed)return;
    this.sample();this.focused=false;this.closed=true;
    this.timers.forEach(clearInterval);this.timers=[];
    if(this.inflight)await this.inflight;
    await this.flush();
  }
}
module.exports={FocusTracker};

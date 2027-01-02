import {it,expect,vi,afterEach} from 'vitest';
import {EventEmitter} from 'node:events';
import type {Page,Request} from 'playwright';
import {observeBookingInitialLoad} from '../src/services/bookingInitialLoadBarrier';
afterEach(()=>vi.useRealTimers());
it.each([2,Infinity])('allows only bounded readiness checks, never two stop commands (%s)',async available=>{
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout','performance']});
 const context=new EventEmitter(),frame={};
 const page=Object.assign(new EventEmitter(),{context:()=>context,mainFrame:()=>frame,isClosed:()=>false});
 const b=observeBookingInitialLoad(page as unknown as Page,context as any);
 const q={method:()=> 'POST',resourceType:()=> 'fetch',isNavigationRequest:()=>false,frame:()=>frame,
  failure:()=>({errorText:'net::ERR_ABORTED'})};
 b.beginNavigation(35_000);context.emit('request',q);
 await vi.advanceTimersByTimeAsync(31_500);
 let checks=0,stops=0;
 const drain=b.drainBeforeInformation(()=>true,async(n,confirm)=>{
  expect(n).toBe(1);
  if(++checks<available)return null;
  expect(confirm()).toBe(true);stops++;
  setTimeout(()=>context.emit('requestfailed',q),650);
  return ()=>'C';
 });
 await vi.advanceTimersByTimeAsync(3500);await drain;
 expect(stops).toBe(available===2?1:0);expect(checks).toBe(Math.min(3,available));
 const quiet=b.waitForFreshQuiet();await vi.advanceTimersByTimeAsync(5000);
 expect((await quiet).status).toBe(stops?'QUIET_BEFORE_INFORMATION':'TIMED_OUT_NO_INFORMATION');
 b.dispose();
});
it.each(['C','F','?',''])('requires a second real terminal and then 500 ms of quiet (%s)',async protocol=>{
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout','performance']});
 const context=new EventEmitter(),frame={};
 const p=Object.assign(new EventEmitter(),{context:()=>context,mainFrame:()=>frame,isClosed:()=>false});
 const b=observeBookingInitialLoad(p as unknown as Page,context as any);
 const q={method:()=> 'POST',resourceType:()=> 'fetch',isNavigationRequest:()=>false,frame:()=>frame,
  failure:()=>({errorText:'net::ERR_ABORTED'})};
 b.beginNavigation(35_000);context.emit('request',q);context.emit('response',{request:()=>q});
 await vi.advanceTimersByTimeAsync(32_000);
 let end='';
 const changed=await b.drainBeforeInformation(()=>true,async(n,check)=>{
  expect(n).toBe(1);expect(check()).toBe(true);
  context.emit('requestfailed',q);return ()=>end;
 });
 expect(changed).toBe(false);
 let ready=false;
 const status=b.waitForFreshQuiet().then(r=>{ready=true;return r;});
 await vi.advanceTimersByTimeAsync(524);end=protocol;
 await vi.advanceTimersByTimeAsync(500);expect(ready).toBe(false);
 await vi.advanceTimersByTimeAsync(protocol?1:4000);
 const outcome=await status;
 expect(outcome.status).toBe(protocol==='C'?'QUIET_BEFORE_INFORMATION':protocol?'UNVERIFIED_NO_INFORMATION':'TIMED_OUT_NO_INFORMATION');
 expect(b.finishQuietHandoff()).toBe(protocol==='C');
});
it('uses the DOM read budget before a fresh independent quiet interval',async()=>{
 const {p,b,r}=fixture();
 p.emit('request',r);
 const sample=b.settleBeforeSample(performance.now()+8000);
 await vi.advanceTimersByTimeAsync(5200);
 p.emit('requestfinished',r);
 await vi.advanceTimersByTimeAsync(50);await sample;
 expect(b.finishQuietHandoff()).toBe(false);
});
it('allows late baseline completion but still needs a full fresh quiet window',async()=>{
 const {p,b,r}=fixture();p.emit('request',r);
 const sample=b.settleBeforeSample(performance.now()+8000);
 await vi.advanceTimersByTimeAsync(5600);p.emit('requestfinished',r);
 await vi.advanceTimersByTimeAsync(50);await sample;
 let ready=false;const result=b.waitForFreshQuiet().then(x=>{ready=true;return x;});
 await vi.advanceTimersByTimeAsync(499);expect(ready).toBe(false);
 await vi.advanceTimersByTimeAsync(1);expect((await result).status).toBe('QUIET_BEFORE_INFORMATION');
 expect(b.finishQuietHandoff()).toBe(true);
});
it('never loses a pending request or records arbitrary metadata at the deadline',async()=>{
 const {p,b}=fixture();
 p.emit('request',{method:()=> 'GET',resourceType:()=> 'image'});
 const sample=b.settleBeforeSample(performance.now()+8000);
 await vi.advanceTimersByTimeAsync(6000);await sample;
 const result=b.waitForFreshQuiet();
 p.emit('request',{method:()=> 'untrusted',resourceType:()=> 'sensitive'});
 await vi.advanceTimersByTimeAsync(5000);
 expect(await result).toMatchObject({status:'TIMED_OUT_NO_INFORMATION',pendingRequests:2,
  pendingByPhaseAndType:{'GET.image.baseline':1,'OTHER.other.duringQuiet':1}});
 expect(b.finishQuietHandoff()).toBe(false);
});
it('uses only the unspent navigation time for three delayed baseline POSTs, then requires fresh quiet',async()=>{
 const {p,b}=fixture();
 b.beginNavigation(35_000);
 const posts=Array.from({length:3},()=>({method:()=> 'POST',resourceType:()=> 'fetch'}));
 for(const q of posts)p.emit('request',q);
 await vi.advanceTimersByTimeAsync(12_000);
 const passive=b.drainBeforeInformation(()=>true);
 await vi.advanceTimersByTimeAsync(8000);
 for(const q of posts)p.emit('requestfinished',q);
 await vi.advanceTimersByTimeAsync(50);
 expect(await passive).toBe(true);
 let ready=false;
 const end=b.waitForFreshQuiet().then(v=>{ready=true;return v;});
 await vi.advanceTimersByTimeAsync(499);expect(ready).toBe(false);
 await vi.advanceTimersByTimeAsync(1);
 expect(await end).toMatchObject({status:'QUIET_BEFORE_INFORMATION',pendingRequests:0,settledRequests:3,initialDiagnostics:{drain:{remainingAtStartMs:23000,pendingAtStart:3,pendingAtEnd:0}}});
 expect(b.finishQuietHandoff()).toBe(true);
});
it('headers, a new document and reaching the navigation deadline cannot clear even one pending POST',async()=>{
 const {p,b}=fixture(),f={};Object.assign(p,{mainFrame:()=>f});
 b.beginNavigation(35_000);
 const q={method:()=> 'POST',resourceType:()=> 'fetch'};
 p.emit('request',q);p.emit('response',{request:()=>q});
 await vi.advanceTimersByTimeAsync(34_000);p.emit('framenavigated',f);
 const passive=b.drainBeforeInformation(()=>true);
 await vi.advanceTimersByTimeAsync(1000);expect(await passive).toBe(true);
 const end=b.waitForFreshQuiet();
 await vi.advanceTimersByTimeAsync(5000);
 expect(await end).toMatchObject({status:'TIMED_OUT_NO_INFORMATION',pendingRequests:1,pendingByPhaseAndType:{'POST.fetch.baseline':1},
  initialDiagnostics:{mainFrameCommits:1,beforeLatestCommit:1,oldestMs:40_000,withResponseHeaders:1,drain:{waitedMs:1000,remainingAtStartMs:1000,pendingAtEnd:1}}});
 expect(b.finishQuietHandoff()).toBe(false);expect(p.listenerCount('response')+p.listenerCount('framenavigated')).toBe(0);
});
it('a spent navigation allowance adds no wait and the ordinary final guard still refuses pending traffic',async()=>{
 const {p,b,r}=fixture();b.beginNavigation(35000);p.emit('request',r);
 await vi.advanceTimersByTimeAsync(35001);expect(await b.drainBeforeInformation(()=>true)).toBe(false);
 const end=b.waitForFreshQuiet();await vi.advanceTimersByTimeAsync(5000);
 expect(await end).toMatchObject({status:'TIMED_OUT_NO_INFORMATION',pendingRequests:1,initialDiagnostics:{drain:{remainingAtStartMs:0,waitedMs:0}}});
 expect(b.finishQuietHandoff()).toBe(false);
});
it('cannot roll a deadline forward or repeat the passive drain',async()=>{
 const {b}=fixture();b.beginNavigation(35000);expect(()=>b.beginNavigation(35000)).toThrow('INITIAL_NAVIGATION_BUDGET');
 expect((await b.waitForFreshQuiet()).status).toBe('UNVERIFIED_NO_INFORMATION');
 const {b:c}=fixture();c.beginNavigation(35000);
 expect(await c.drainBeforeInformation(()=>true)).toBe(false);
 await expect(c.drainBeforeInformation(()=>true)).rejects.toThrow('INITIAL_DRAIN_UNVERIFIED');
});
it('aborts passive waiting on a guard stop without clearing requests',async()=>{
 const {p,b,r}=fixture();b.beginNavigation(35000);p.emit('request',r);
 let clear=true;const pending=expect(b.drainBeforeInformation(()=>clear)).rejects.toThrow('INITIAL_DRAIN_INTERRUPTED');
 clear=false;await vi.advanceTimersByTimeAsync(50);await pending;
 p.emit('requestfinished',r);clear=true;
 expect((await b.waitForFreshQuiet()).status).toBe('UNVERIFIED_NO_INFORMATION');
 expect(b.finishQuietHandoff()).toBe(false);
});
it('distinguishes three long-lived POSTs from three replacements even at the same clock tick',async()=>{
 for(const replaced of [false,true]){
  const {p,b}=fixture();
  const req=()=>({method:()=> 'POST',resourceType:()=> 'fetch',url:()=>{throw Error('URL_NOT_ALLOWED');},debug:'PRIVATE_VALUE'});
  const initial=[req(),req(),req()];
  b.beginNavigation(35000);
  for(const r of initial)p.emit('request',r);
  p.emit('response',{request:()=>initial[0]});
  await vi.advanceTimersByTimeAsync(13000);
  const wait=b.drainBeforeInformation(()=>true);
  if(replaced){
   for(const r of initial){p.emit('requestfinished',r);p.emit('request',req());}
  }else p.emit('response',{request:()=>initial[1]});
  await vi.advanceTimersByTimeAsync(22000);
  expect(await wait).toBe(true);
  const result=b.waitForFreshQuiet();
  await vi.advanceTimersByTimeAsync(5000);
  const actual=await result;
  expect(actual).toMatchObject({status:'TIMED_OUT_NO_INFORMATION',pendingRequests:3,
    pendingByPhaseAndType:{'POST.fetch.baseline':3},initialDiagnostics:{
     drain:{pendingAtStart:3,pendingAtEnd:3},
     cohorts:{fromDrainStart:replaced?0:3,addedDuringDrain:replaced?3:0,addedBeforeQuiet:0,addedDuringQuiet:0,
      originalWithHeadersAtStart:replaced?0:1,originalWithHeadersLater:replaced?0:1,originalWithoutHeaders:replaced?0:1}}});
  expect(JSON.stringify(actual)).not.toContain('PRIVATE_VALUE');
  expect(b.finishQuietHandoff()).toBe(false);
  vi.useRealTimers();
 }
});
it('keeps requests arriving between drain and quiet separate from those arriving during quiet',async()=>{
 const {p,b}=fixture();
 b.beginNavigation(35000);
 expect(await b.drainBeforeInformation(()=>true)).toBe(false);
 const req=()=>({method:()=> 'POST',resourceType:()=> 'fetch'});
 p.emit('request',req());
 const ready=b.waitForFreshQuiet();
 p.emit('request',req());
 await vi.advanceTimersByTimeAsync(5000);
 expect(await ready).toMatchObject({status:'TIMED_OUT_NO_INFORMATION',pendingRequests:2,
  pendingByPhaseAndType:{'POST.fetch.baseline':1,'POST.fetch.duringQuiet':1},
  initialDiagnostics:{cohorts:{fromDrainStart:0,addedDuringDrain:0,addedBeforeQuiet:1,addedDuringQuiet:1}}});
 expect(b.finishQuietHandoff()).toBe(false);
});
it('permits real settlement during quiet only after a new unbroken 500ms interval',async()=>{
 const {p,b,r}=fixture();b.beginNavigation(1000);p.emit('request',r);
 const wait=b.drainBeforeInformation(()=>true);
 await vi.advanceTimersByTimeAsync(1000);await wait;
 let done=false;const result=b.waitForFreshQuiet().then(value=>{done=true;return value;});
 await vi.advanceTimersByTimeAsync(4000);p.emit('requestfinished',r);
 await vi.advanceTimersByTimeAsync(499);expect(done).toBe(false);
 await vi.advanceTimersByTimeAsync(1);
 expect(await result).toMatchObject({status:'QUIET_BEFORE_INFORMATION',pendingRequests:0,
  initialDiagnostics:{cohorts:{fromDrainStart:0,addedBeforeQuiet:0,addedDuringQuiet:0,addedDuringDrain:0}}});
 expect(b.finishQuietHandoff()).toBe(true);
});
it('a replacement is drained only through the original navigation deadline',async()=>{
 const {p,b,r}=fixture();b.beginNavigation(35000);p.emit('request',r);
 const passive=b.drainBeforeInformation(()=>true);p.emit('request',{});p.emit('requestfinished',r);
 await vi.advanceTimersByTimeAsync(35000);expect(await passive).toBe(true);
 const end=b.waitForFreshQuiet();await vi.advanceTimersByTimeAsync(5000);
 expect(await end).toMatchObject({status:'TIMED_OUT_NO_INFORMATION',pendingRequests:1,initialDiagnostics:{drain:{waitedMs:35000}}});
 expect(b.finishQuietHandoff()).toBe(false);
});
it('drains turnover beyond the five-second window then starts a fresh quiet interval',async()=>{
 const {p,b,r}=fixture(),late={};
 b.beginNavigation(35000);p.emit('request',r);
 let finished=false;
 const passive=b.drainBeforeInformation(()=>true).then(x=>{finished=true;return x;});
 p.emit('request',late);p.emit('requestfinished',r);
 await vi.advanceTimersByTimeAsync(8000);expect(finished).toBe(false);
 p.emit('requestfinished',late);await vi.advanceTimersByTimeAsync(50);expect(await passive).toBe(true);
 const end=b.waitForFreshQuiet();await vi.advanceTimersByTimeAsync(500);
 expect(await end).toMatchObject({status:'QUIET_BEFORE_INFORMATION',pendingRequests:0,startedRequests:2,settledRequests:2});
 expect(b.finishQuietHandoff()).toBe(true);
});
function fixture(){vi.useFakeTimers({toFake:['setTimeout','clearTimeout','performance']});const p=new EventEmitter() as EventEmitter&{isClosed:()=>boolean};p.isClosed=()=>false;return {p,b:observeBookingInitialLoad(p as unknown as Page),r:{} as Request};}
it('requires a NEW quiet window even when the earlier load was already idle',async()=>{const {p,b,r}=fixture();p.emit('request',r);p.emit('requestfinished',r);await vi.advanceTimersByTimeAsync(1000);let done=false;const result=b.waitForFreshQuiet().then(x=>{done=true;return x;});await vi.advanceTimersByTimeAsync(499);expect(done).toBe(false);await vi.advanceTimersByTimeAsync(1);expect((await result).status).toBe('QUIET_BEFORE_INFORMATION');b.dispose();});
it('passive delayed traffic resets quiet time without any UI operation',async()=>{const {p,b,r}=fixture();let done=false;const result=b.waitForFreshQuiet().then(x=>{done=true;return x;});await vi.advanceTimersByTimeAsync(100);p.emit('request',r);await vi.advanceTimersByTimeAsync(100);p.emit('requestfinished',r);await vi.advanceTimersByTimeAsync(499);expect(done).toBe(false);await vi.advanceTimersByTimeAsync(1);expect(await result).toMatchObject({status:'QUIET_BEFORE_INFORMATION',startedRequests:1,settledRequests:1,pendingRequests:0});b.dispose();});
it('uses an absolute deadline despite continuing passive activity',async()=>{const {p,b}=fixture();const result=b.waitForFreshQuiet();for(let i=0;i<20;i++){const r={} as Request;p.emit('request',r);p.emit('requestfinished',r);await vi.advanceTimersByTimeAsync(250);}expect((await result).status).toBe('TIMED_OUT_NO_INFORMATION');b.dispose();});
it('never declares quiet while a tracked request remains pending',async()=>{const {p,b,r}=fixture();p.emit('request',r);const result=b.waitForFreshQuiet();await vi.advanceTimersByTimeAsync(5000);expect(await result).toMatchObject({status:'TIMED_OUT_NO_INFORMATION',pendingRequests:1});b.dispose();});
it('a failed request settling is quietness, not a claim of HTTP success',async()=>{const {p,b,r}=fixture();p.emit('request',r);p.emit('requestfailed',r);const result=b.waitForFreshQuiet();await vi.advanceTimersByTimeAsync(500);expect(await result).toMatchObject({status:'QUIET_BEFORE_INFORMATION',failedRequests:1});b.dispose();});
it('rejects unknown event order and an excessive load budget',async()=>{for(const mode of ['unknown','budget']){const {p,b,r}=fixture();if(mode==='unknown')p.emit('requestfinished',r);else for(let i=0;i<1001;i++)p.emit('request',{});expect((await b.waitForFreshQuiet()).status).toBe('UNVERIFIED_NO_INFORMATION');b.dispose();vi.useRealTimers();}});
it('disposal removes listeners and cannot manufacture a quiet result',async()=>{const {p,b}=fixture();b.dispose();expect(['request','requestfinished','requestfailed'].map(n=>p.listenerCount(n))).toEqual([0,0,0]);expect((await b.waitForFreshQuiet()).status).toBe('UNVERIFIED_NO_INFORMATION');});
it('hands off a quiet snapshot once, removing the initial observer only after validation',async()=>{const {p,b}=fixture();const result=b.waitForFreshQuiet();await vi.advanceTimersByTimeAsync(500);expect((await result).status).toBe('QUIET_BEFORE_INFORMATION');expect(b.finishQuietHandoff()).toBe(true);expect(b.finishQuietHandoff()).toBe(false);expect(['request','requestfinished','requestfailed'].map(n=>p.listenerCount(n))).toEqual([0,0,0]);});
it('traffic after quiet but before the installed guard invalidates the handoff even when it settles',async()=>{const {p,b,r}=fixture();const result=b.waitForFreshQuiet();await vi.advanceTimersByTimeAsync(500);expect((await result).status).toBe('QUIET_BEFORE_INFORMATION');p.emit('request',r);p.emit('requestfinished',r);expect(b.finishQuietHandoff()).toBe(false);});
it('accounts for the same original, replaced, failed and still open requests at the quiet boundary',async()=>{
 const {p,b,r}=fixture();const a={},x={},y={},z={};
 b.beginNavigation(1000);
 p.emit('request',r);p.emit('request',a);
 const wait=b.drainBeforeInformation(()=>true);
 p.emit('requestfailed',r);p.emit('request',x);
 await vi.advanceTimersByTimeAsync(1000);await wait;
 p.emit('request',y);p.emit('requestfinished',a);
 const ready=b.waitForFreshQuiet();
 p.emit('requestfailed',x);p.emit('request',z);p.emit('requestfinished',y);
 await vi.advanceTimersByTimeAsync(5000);
 const result=await ready;
 p.emit('requestfinished',z);
 expect(result).toMatchObject({status:'TIMED_OUT_NO_INFORMATION',pendingRequests:1,initialDiagnostics:{cohorts:{
  accounted:true,fromDrainStart:0,addedDuringQuiet:1,turnover:{
   fromDrainStart:{started:2,finished:1,failed:1},addedDuringDrain:{started:1,finished:0,failed:1},
   addedBeforeQuiet:{started:1,finished:1,failed:0},addedDuringQuiet:{started:1,finished:0,failed:0}
  }
 }}});
 expect(b.finishQuietHandoff()).toBe(false);
});

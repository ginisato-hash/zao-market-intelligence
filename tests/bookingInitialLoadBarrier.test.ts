import {it,expect,vi,afterEach} from 'vitest';
import {EventEmitter} from 'node:events';
import type {Page,Request} from 'playwright';
import {observeBookingInitialLoad} from '../src/services/bookingInitialLoadBarrier';
afterEach(()=>vi.useRealTimers());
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

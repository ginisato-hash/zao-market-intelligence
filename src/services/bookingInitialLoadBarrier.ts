import type {Frame,Page,Request,Response} from 'playwright';

// Observe the initial page load only. No request, navigation or UI operation.
// A fresh quiet interval is required after the caller enters this barrier;
// an old Playwright networkidle event cannot satisfy it. New passive timer
// traffic resets quiet time but never extends the absolute waiting budget.
export function observeBookingInitialLoad(page:Page){
 const pending=new Map<Request,number>();let lastActivity=performance.now(),seen=0,settled=0,failed=0,unverified=false,disposed=false,quietSnapshot:{seen:number;settled:number;failed:number}|null=null;
 // Diagnostic counters only. Response headers, elapsed time and navigation
 // never settle pending requests. The observer follows the entire page lifetime.
 const responseSeen=new WeakSet<Request>();
 let lastMainCommit=-Infinity,commits=0,navEnd:number|null=null;
 let drain:{pendingAtStart:number;pendingAtEnd:number;waitedMs:number;remainingAtStartMs:number}|null=null;
 const headers=(r:Response)=>{try{responseSeen.add(r.request());}catch{/* diagnostic only */}};
 const commit=(f:Frame)=>{if(f===page.mainFrame()){lastMainCommit=performance.now();commits++;}};
 page.on('response',headers);page.on('framenavigated',commit);
 function pendingEvidence(now:number){
  let beforeLatestCommit=0,withResponseHeaders=0,oldestMs=0;
  for(const [request,at] of pending){
   if(at<lastMainCommit)beforeLatestCommit++;
   if(responseSeen.has(request))withResponseHeaders++;
   oldestMs=Math.max(oldestMs,Math.floor(now-at));
  }
  return {mainFrameCommits:commits,beforeLatestCommit,withResponseHeaders,oldestMs,drain};
 }
 const start=(r:Request)=>{lastActivity=performance.now();seen++;if(pending.has(r)||seen>1000){unverified=true;return;}pending.set(r,lastActivity);};
 // The route diagnostic tail alone misses long-lived, early requests. Do not
 // retain URLs, headers, payloads or identifiers and never settle a request here.
 function pendingSummary(began:number){
  const counts:Record<string,number>={};
  for(const [request,at] of pending){
   let key='OTHER.other';
   try{
    const method=request.method(),resource=request.resourceType();
    key=(['GET','HEAD','POST'].includes(method)?method:'OTHER')+'.'+
      (['document','xhr','fetch','image','stylesheet','script','font','websocket'].includes(resource)?resource:'other');
   }catch{/* opaque requests remain pending */}
   key+=at<began?'.baseline':'.duringQuiet';
   counts[key]=(counts[key]??0)+1;
  }
  return counts;
 }
 const finish=(r:Request,isFailed:boolean)=>{lastActivity=performance.now();settled++;if(isFailed)failed++;if(!pending.delete(r))unverified=true;};
 const finished=(r:Request)=>finish(r,false),failure=(r:Request)=>finish(r,true);
 page.on('request',start);page.on('requestfinished',finished);page.on('requestfailed',failure);
 const dispose=()=>{if(disposed)return;disposed=true;page.off('response',headers);page.off('framenavigated',commit);page.off('request',start);page.off('requestfinished',finished);page.off('requestfailed',failure);pending.clear();};
 return {
  // Start once, just before the one allowed goto. DOMContentLoaded can
  // precede the last response by seconds. Only consume what remains of
  // that navigation's budget, and never restart it on another document.
  beginNavigation(timeoutMs:number){
   if(navEnd!==null||disposed||!Number.isFinite(timeoutMs)||timeoutMs<=0||timeoutMs>35_000){
    unverified=true;throw Error('INITIAL_NAVIGATION_BUDGET');
   }
   navEnd=performance.now()+timeoutMs;
  },
  async drainBeforeInformation(isClear:()=>boolean){
   // Direct users without a navigation budget get only the original barrier.
   if(navEnd===null)return false;
   if(drain!==null||disposed||unverified||page.isClosed()||!isClear()){
    unverified=true;throw Error('INITIAL_DRAIN_UNVERIFIED');
   }
   const end=navEnd,start=performance.now(),initial=new Set(pending.keys());
   drain={pendingAtStart:initial.size,pendingAtEnd:initial.size,waitedMs:0,remainingAtStartMs:Math.max(0,Math.floor(end-start))};
   // A newly arriving request cannot extend the wait. All requests,
   // including new arrivals, still participate in waitForFreshQuiet.
   while(initial.size&&performance.now()<end){
    if(disposed||unverified||page.isClosed()||!isClear())throw Error('INITIAL_DRAIN_INTERRUPTED');
    for(const r of initial)if(!pending.has(r))initial.delete(r);
    if(initial.size)await new Promise<void>(resolve=>setTimeout(resolve,Math.max(1,Math.min(50,end-performance.now()))));
   }
   drain.pendingAtEnd=pending.size;drain.waitedMs=Math.floor(performance.now()-start);
   if(disposed||unverified||page.isClosed()||!isClear())throw Error('INITIAL_DRAIN_INTERRUPTED');
   return drain.pendingAtStart>0&&drain.waitedMs>0;
  },
  // Spend only unused DOM-read time before sampling the initial listing.
  // No quiet snapshot, route change, navigation, retry or timeout extension.
  async settleBeforeSample(bodyDeadline:number){
   const stop=Math.min(performance.now()+6000,bodyDeadline-2000);
   while(pending.size&&!disposed&&!page.isClosed()&&!unverified&&performance.now()<stop)
    await new Promise<void>(resolve=>setTimeout(resolve,Math.min(50,Math.max(1,stop-performance.now()))));
  },
  async waitForFreshQuiet(){
   const began=performance.now(),quietWindowMs=500,maxWaitMs=5000;
   for(;;){
    const now=performance.now(),elapsed=now-began;
    const status=disposed||page.isClosed()||unverified?'UNVERIFIED_NO_INFORMATION':elapsed>=maxWaitMs?'TIMED_OUT_NO_INFORMATION':pending.size===0&&now-Math.max(began,lastActivity)>=quietWindowMs?'QUIET_BEFORE_INFORMATION':null;
    if(status){quietSnapshot=status==='QUIET_BEFORE_INFORMATION'?{seen,settled,failed}:null;return {status,quietWindowMs,maxWaitMs,startedRequests:seen,settledRequests:settled,failedRequests:failed,pendingRequests:pending.size,
     ...(drain?{initialDiagnostics:pendingEvidence(now)}:{}),
     ...(pending.size?{pendingByPhaseAndType:pendingSummary(began)}:{})};}
    await new Promise<void>(resolve=>setTimeout(resolve,Math.min(25,maxWaitMs-elapsed)));
   }
  },
  finishQuietHandoff(){const valid=quietSnapshot!==null&&!disposed&&!page.isClosed()&&!unverified&&pending.size===0&&seen===quietSnapshot.seen&&settled===quietSnapshot.settled&&failed===quietSnapshot.failed;dispose();return valid;},
  dispose
 };
}
export type BookingInitialLoadObserver=ReturnType<typeof observeBookingInitialLoad>;
export type BookingInitialLoadReadiness=Awaited<ReturnType<BookingInitialLoadObserver['waitForFreshQuiet']>>;

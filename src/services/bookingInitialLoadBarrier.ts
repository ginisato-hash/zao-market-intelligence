import type {BrowserContext,Frame,Page,Request,Response} from 'playwright';
export type ObservationPhase='initial'|'draining'|'recheck'|'quiet'|'afterQuiet';
export type StopLoadedFetches=(count:number,ready:()=>boolean,end:number)=>Promise<null|(()=>string)>;

// Observe the initial page load only. No request, navigation or UI operation.
// A fresh quiet interval is required after the caller enters this barrier;
// an old Playwright networkidle event cannot satisfy it. New passive timer
// traffic resets quiet time but never extends the absolute waiting budget.
export function observeBookingInitialLoad(page:Page,ownedContext?:BrowserContext){
 // Chromium can detach a frame while its requests are still live. In the
 // dedicated single-page collector the context owns both ends of each event.
 if(ownedContext&&page.context()!==ownedContext)throw Error('INITIAL_CONTEXT_MISMATCH');
 const traffic=ownedContext??page;
 let tail:{requests:Map<Request,string>;protocol:()=>string}|undefined;
 const evidence=()=>{
  if(!tail)return undefined;
  const pw=[...tail.requests.values()].join(''),cdp=tail.protocol();
  return {schema:'LOADED_FETCH_TERMINALS_V1' as const,pw,cdp,verified:pw.length===cdp.length&&
   /^[FC]+$/.test(pw)&&/^[FC]+$/.test(cdp)&&pw.split('C').length===cdp.split('C').length};
 };
 let phase:ObservationPhase='initial';
 const pending=new Map<Request,number>();let lastActivity=performance.now(),seen=0,settled=0,failed=0,unverified=false,disposed=false,quietSnapshot:{seen:number;settled:number;failed:number}|null=null;
 // Diagnostic counters only. Response headers, elapsed time and navigation
 // never settle pending requests. The observer follows the entire page lifetime.
 const responseSeen=new WeakSet<Request>();
 // Tag request objects only. Equal totals at successive boundaries can hide
 // complete turnover. Never persist identifiers or inspect a request payload.
 const atDrainStart=new WeakSet<Request>(),atDrainEnd=new WeakSet<Request>();
 const headersAtDrainStart=new WeakSet<Request>();
 // Account for each request present when draining began or newly observed
 // before the quiet verdict. A failure settles the request but is not success.
 const counts=()=>({started:0,finished:0,failed:0});
 const turnover={fromDrainStart:counts(),addedDuringDrain:counts(),addedBeforeQuiet:counts(),addedDuringQuiet:counts()};
 const cohortOf=new WeakMap<Request,ReturnType<typeof counts>>();
 const tag=(r:Request,c:ReturnType<typeof counts>)=>{c.started++;cohortOf.set(r,c);};
 let lastMainCommit=-Infinity,commits=0,navEnd:number|null=null;
 let drain:{pendingAtStart:number;pendingAtEnd:number;waitedMs:number;remainingAtStartMs:number}|null=null;
 const headers=(r:Response)=>{try{responseSeen.add(r.request());}catch{/* diagnostic only */}};
 const commit=(f:Frame)=>{if(f===page.mainFrame()){lastMainCommit=performance.now();commits++;}};
 traffic.on('response',headers);page.on('framenavigated',commit);
 function pendingEvidence(now:number,atQuietStart:WeakSet<Request>){
  let beforeLatestCommit=0,withResponseHeaders=0,oldestMs=0;
  const cohorts={fromDrainStart:0,addedDuringDrain:0,addedBeforeQuiet:0,addedDuringQuiet:0,
    originalWithHeadersAtStart:0,originalWithHeadersLater:0,originalWithoutHeaders:0};
  for(const [request,at] of pending){
   if(atDrainStart.has(request)){
    cohorts.fromDrainStart++;
    if(headersAtDrainStart.has(request))cohorts.originalWithHeadersAtStart++;
    else if(responseSeen.has(request))cohorts.originalWithHeadersLater++;
    else cohorts.originalWithoutHeaders++;
   }else if(atDrainEnd.has(request))cohorts.addedDuringDrain++;
   else if(atQuietStart.has(request))cohorts.addedBeforeQuiet++;
   else cohorts.addedDuringQuiet++;
   if(at<lastMainCommit)beforeLatestCommit++;
   if(responseSeen.has(request))withResponseHeaders++;
   oldestMs=Math.max(oldestMs,Math.floor(now-at));
  }
  const accounted=!unverified&&!disposed&&Object.entries(turnover).every(([key,row])=>
   row.started===row.finished+row.failed+cohorts[key as keyof typeof turnover]);
  return {mainFrameCommits:commits,beforeLatestCommit,withResponseHeaders,oldestMs,drain,
   cohorts:{...cohorts,accounted,turnover:structuredClone(turnover)}};
 }
 const start=(r:Request)=>{lastActivity=performance.now();seen++;if(pending.has(r)||seen>1000){unverified=true;return;}pending.set(r,lastActivity);
  if(phase==='draining')tag(r,turnover.addedDuringDrain);
  if(phase==='recheck')tag(r,turnover.addedBeforeQuiet);
  if(phase==='quiet')tag(r,turnover.addedDuringQuiet);
 };
 // The route diagnostic tail alone misses long-lived, early requests. Do not
 // retain URLs, headers, payloads or identifiers and never settle a request here.
 function pendingSummary(atQuietStart:WeakSet<Request>){
  const counts:Record<string,number>={};
  for(const request of pending.keys()){
   let key='OTHER.other';
   try{
    const method=request.method(),resource=request.resourceType();
    key=(['GET','HEAD','POST'].includes(method)?method:'OTHER')+'.'+
      (['document','xhr','fetch','image','stylesheet','script','font','websocket'].includes(resource)?resource:'other');
   }catch{/* opaque requests remain pending */}
   key+=atQuietStart.has(request)?'.baseline':'.duringQuiet';
   counts[key]=(counts[key]??0)+1;
  }
  return counts;
 }
 const finish=(r:Request,isFailed:boolean)=>{lastActivity=performance.now();settled++;if(isFailed)failed++;if(!pending.delete(r)){unverified=true;return;}
  if(tail?.requests.has(r)){
   let code=isFailed?'E':'F';
   try{if(isFailed&&r.failure()?.errorText==='net::ERR_ABORTED')code='C';}catch{unverified=true;}
   tail.requests.set(r,code);
  }
  const group=cohortOf.get(r);
  if(group)group[isFailed?'failed':'finished']++;
 };
 const finished=(r:Request)=>finish(r,false),failure=(r:Request)=>finish(r,true);
 traffic.on('request',start);traffic.on('requestfinished',finished);traffic.on('requestfailed',failure);
 const dispose=()=>{if(disposed)return;disposed=true;traffic.off('response',headers);page.off('framenavigated',commit);traffic.off('request',start);traffic.off('requestfinished',finished);traffic.off('requestfailed',failure);pending.clear();tail=undefined;};
 return {
  observationPhase:()=>phase,
  // Start once, just before the one allowed goto. DOMContentLoaded can
  // precede the last response by seconds. Only consume what remains of
  // that navigation's budget, and never restart it on another document.
  beginNavigation(timeoutMs:number){
   if(navEnd!==null||disposed||!Number.isFinite(timeoutMs)||timeoutMs<=0||timeoutMs>35_000){
    unverified=true;throw Error('INITIAL_NAVIGATION_BUDGET');
   }
   navEnd=performance.now()+timeoutMs;
  },
  async drainBeforeInformation(isClear:()=>boolean,stopLoaded?:StopLoadedFetches){
   // Direct users without a navigation budget get only the original barrier.
   if(navEnd===null)return false;
   if(drain!==null||disposed||unverified||page.isClosed()||!isClear()){
    unverified=true;throw Error('INITIAL_DRAIN_UNVERIFIED');
   }
   const end=navEnd,start=performance.now(),initial=new Set(pending.keys());
   phase='draining';
   for(const r of initial){
    atDrainStart.add(r);tag(r,turnover.fromDrainStart);
    if(responseSeen.has(r))headersAtDrainStart.add(r);
   }
   drain={pendingAtStart:initial.size,pendingAtEnd:initial.size,waitedMs:0,remainingAtStartMs:Math.max(0,Math.floor(end-start))};
   // Keep the original navigation deadline even when the initial cohort
   // has turned over. A terminal is always a real requestfinished/failed.
   // A preflight can race the last response. Recheck readiness in the
   // original navigation budget, without reissuing a stop or a site request.
   let checks=0,nextCheck=0,stopIssued=false;
   while(pending.size&&performance.now()<end){
    if(disposed||unverified||page.isClosed()||!isClear()){unverified=true;throw Error('INITIAL_DRAIN_INTERRUPTED');}
    const now=performance.now();
    if(!stopIssued&&checks<3&&now>=nextCheck&&ownedContext&&stopLoaded&&end-now<=3500&&end-now>=1000&&pending.size<=32){
     const original=new Map([...pending.keys()].map(r=>[r,'P']));
     const ready=()=>!disposed&&!unverified&&!page.isClosed()&&isClear()&&performance.now()<end&&
       pending.size===original.size&&[...pending].every(([r,at])=>original.has(r)&&now-at>=10000&&
        r.method()==='POST'&&r.resourceType()==='fetch'&&!r.isNavigationRequest()&&r.frame()===page.mainFrame());
     if(ready()){
      checks++;nextCheck=now+500;
      try{
       const protocol=await stopLoaded(original.size,()=>{
        if(stopIssued||!ready())return false;
        stopIssued=true;
        tail={requests:original,protocol:()=>''};
        return true;
       },end);
       if(protocol&&tail)tail.protocol=protocol;
       else if(protocol||tail)unverified=true;
      }catch{unverified=true;throw Error('INITIAL_LOADED_TERMINATION_UNVERIFIED');}
     }
    }
    if(pending.size)await new Promise<void>(resolve=>setTimeout(resolve,Math.max(1,Math.min(50,end-performance.now()))));
   }
   drain.pendingAtEnd=pending.size;drain.waitedMs=Math.floor(performance.now()-start);
   for(const r of pending.keys())atDrainEnd.add(r);
   phase='recheck';
   if(disposed||unverified||page.isClosed()||!isClear()){unverified=true;throw Error('INITIAL_DRAIN_INTERRUPTED');}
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
   let protocolEnd=tail&&tail.protocol()===''?Infinity:began;
   const atQuietStart=new WeakSet(pending.keys());
   phase='quiet';
   for(;;){
    const now=performance.now(),elapsed=now-began;
    if(tail)protocolEnd=tail.protocol()===''?Infinity:Math.min(now,protocolEnd);
    const quiet=pending.size===0&&now-Math.max(began,lastActivity,protocolEnd)>=quietWindowMs;
    const status=disposed||page.isClosed()||unverified?'UNVERIFIED_NO_INFORMATION':elapsed>=maxWaitMs?'TIMED_OUT_NO_INFORMATION':quiet?(tail&&!evidence()?.verified?'UNVERIFIED_NO_INFORMATION':'QUIET_BEFORE_INFORMATION'):null;
    if(status){phase='afterQuiet';quietSnapshot=status==='QUIET_BEFORE_INFORMATION'?{seen,settled,failed}:null;return {status,quietWindowMs,maxWaitMs,startedRequests:seen,settledRequests:settled,failedRequests:failed,pendingRequests:pending.size,
     ...(drain?{initialDiagnostics:pendingEvidence(now,atQuietStart)}:{}),...(tail?{loadedFetchTerminals:evidence()}:{}),
     ...(pending.size?{pendingByPhaseAndType:pendingSummary(atQuietStart)}:{})};}
    await new Promise<void>(resolve=>setTimeout(resolve,Math.min(25,maxWaitMs-elapsed)));
   }
  },
  finishQuietHandoff(){const valid=quietSnapshot!==null&&!disposed&&!page.isClosed()&&!unverified&&pending.size===0&&(!tail||evidence()?.verified===true)&&seen===quietSnapshot.seen&&settled===quietSnapshot.settled&&failed===quietSnapshot.failed;dispose();return valid;},
  dispose
 };
}
export type BookingInitialLoadObserver=ReturnType<typeof observeBookingInitialLoad>;
export type BookingInitialLoadReadiness=Awaited<ReturnType<BookingInitialLoadObserver['waitForFreshQuiet']>>;

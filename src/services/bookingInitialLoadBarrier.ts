import type {Page,Request} from 'playwright';

// Observe the initial page load only. No request, navigation or UI operation.
// A fresh quiet interval is required after the caller enters this barrier;
// an old Playwright networkidle event cannot satisfy it. New passive timer
// traffic resets quiet time but never extends the absolute waiting budget.
export function observeBookingInitialLoad(page:Page){
 const pending=new Map<Request,number>();let lastActivity=performance.now(),seen=0,settled=0,failed=0,unverified=false,disposed=false,quietSnapshot:{seen:number;settled:number;failed:number}|null=null;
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
 const dispose=()=>{if(disposed)return;disposed=true;page.off('request',start);page.off('requestfinished',finished);page.off('requestfailed',failure);pending.clear();};
 return {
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

import type {Page} from 'playwright';
import type {ObservationPhase} from './bookingInitialLoadBarrier';
import {bookingServedTuple} from './bookingProductObservability';

// Network ids are scoped to this session. They never grant completion to
// Playwright requests. An unresolved protocol leg can veto a controlled stop.
function observeInitialPostFetch(session:import('playwright').CDPSession,mainFrame:()=>string|null,phase?:()=>ObservationPhase){
 // Each row represents one observed POST leg. Reuse of the same protocol id
 // supersedes the old leg. Identifiers never leave this map. A phase is the
 // local receipt of a protocol event, never a wire time or a guard input.
 type Outcome='finished'|'failed'|'canceled'|'failedUnknownCancel'|'superseded'|'pending';
 type Leg={loader:string|null;start:ObservationPhase;header:ObservationPhase|null;end:ObservationPhase|null;outcome:Outcome};
 const open=new Map<string,Leg>(),legs:Leg[]=[];
 let started=0,finished=0,failed=0,superseded=0,overflow=false;
 const current=():ObservationPhase=>{
  try{return phase?.()??'initial';}catch{overflow=true;return 'initial';}
 };
 const terminal=(id:string,outcome:Exclude<Outcome,'pending'>)=>{
  const leg=open.get(id);
  if(!leg)return false;
  leg.end=current();leg.outcome=outcome;open.delete(id);
  return true;
 };
 const start=(e:{requestId:string;type?:string;request:{method:string};frameId?:string;loaderId:string})=>{
  // Redirects can reuse an id. Do not count the earlier leg as completed.
  if(terminal(e.requestId,'superseded'))superseded++;
  if(e.request.method!=='POST'||e.type!=='Fetch')return;
  if(started>=1000||!e.requestId||e.requestId.length>256){overflow=true;return;}
  started++;
  const loader=e.frameId===mainFrame()&&e.loaderId&&e.loaderId.length<=256?e.loaderId:null;
  const leg:Leg={loader,start:current(),header:null,end:null,outcome:'pending'};
  open.set(e.requestId,leg);legs.push(leg);
 };
 const headers=(e:{requestId:string})=>{const p=open.get(e.requestId);if(p)p.header??=current();};
 const done=(e:{requestId:string})=>{if(terminal(e.requestId,'finished'))finished++;};
 const failure=(e:{requestId:string;canceled?:boolean})=>{
  if(terminal(e.requestId,e.canceled===true?'canceled':e.canceled===false?'failed':'failedUnknownCancel'))failed++;
 };
 session.on('Network.requestWillBeSent',start);session.on('Network.responseReceived',headers);
 session.on('Network.loadingFinished',done);session.on('Network.loadingFailed',failure);
 return {
  trackOpenMain(loader:string,count:number){
   if(overflow||!loader||count<1||open.size!==count)return null;
   const group=[...open.values()],stopAt=legs.length;
   if(group.some(leg=>leg.loader!==loader||leg.outcome!=='pending'))return null;
   // A redirect, lost id, detach or unknown failure cannot count as a cancellation.
   // A fresh protocol leg cannot be matched to a denied Playwright route via
   // counts. Reject even a headerless failure outside the frozen set.
   return ()=>overflow||legs.length!==stopAt?'?':open.size?'':group.map(leg=>
    leg.outcome==='finished'?'F':leg.outcome==='canceled'?'C':'?').join('');
  },
  snapshot(loader:string|null){
   let boundMain=0,otherMain=0,unknownOrChild=0,withHeaders=0;
   for(const p of open.values()){
    if(p.header!==null)withHeaders++;
    if(!p.loader||!loader)unknownOrChild++;else if(p.loader===loader)boundMain++;else otherMain++;
   }
   // One character per leg in start order in each column. At most 4,000
   // characters per page. Only the loader bound to the visible document.
   const codes={initial:'I',draining:'D',recheck:'R',quiet:'Q',afterQuiet:'A'} as const;
   const outcome={finished:'F',failed:'E',canceled:'C',failedUnknownCancel:'U',superseded:'S',pending:'P'} as const;
   const main=loader&&phase?legs.filter(x=>x.loader===loader):null;
   const currentDocument=main?{schema:'CDP_POST_FETCH_PHASES_V1',withinBounds:!overflow,
    start:main.map(x=>codes[x.start]).join(''),
    firstHeaders:main.map(x=>x.header?codes[x.header]:'-').join(''),
    end:main.map(x=>x.end?codes[x.end]:'-').join(''),
    outcome:main.map(x=>outcome[x.outcome]).join('')}:null;
   return {scope:'PAGE_SESSION_POST_FETCH_DIAGNOSTIC_ONLY',started,finished,failed,superseded,overflow,
    ...(currentDocument?{currentDocument}:{}),
    pending:open.size,boundMain,otherMain,unknownOrChild,withHeaders};
  },
  dispose(){
   session.off('Network.requestWillBeSent',start);session.off('Network.responseReceived',headers);
   session.off('Network.loadingFinished',done);session.off('Network.loadingFailed',failure);open.clear();legs.length=0;
  }
 };
}

/** Browser-protocol metadata only. No page-script timing value grants HTTP authority.
 * URLs, frame/loader/node identities remain bounded in RAM and are never evidence fields. */
export async function observeBookingCurrentDocument(page:Page,phase?:()=>ObservationPhase){
 const bounded=async<T>(pending:Promise<T>,ms=1000)=>{let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([pending,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('DOCUMENT_PROTOCOL_TIMEOUT')),ms);})]);}finally{if(timer)clearTimeout(timer);}};
 const session=await bounded(page.context().newCDPSession(page));
 const responses:Array<{frame:string;loader:string;status:number;url:string}>=[];
 let overflow=false,unverified=false,closed=false,mainFrameId:string|null=null;
 const received=(e:{type:string;frameId?:string;loaderId:string;response:{status:number;url:string}})=>{
  if(e.type!=='Document'||e.frameId!==mainFrameId)return;
  if(typeof e.frameId!=='string'||e.frameId.length>256||!e.loaderId||e.loaderId.length>256||typeof e.response.url!=='string'||e.response.url.length>8192||!Number.isInteger(e.response.status)||e.response.status<100||e.response.status>599){unverified=true;return;}
  if(responses.length>=16){overflow=true;return;}
  responses.push({frame:e.frameId,loader:e.loaderId,status:e.response.status,url:e.response.url});
 };
 const posts=observeInitialPostFetch(session,()=>mainFrameId,phase);
 let boundLoader:string|null=null,bindingFailed=false;
 session.on('Network.responseReceived',received);
 try{await bounded((async()=>{await session.send('Page.enable');mainFrameId=(await session.send('Page.getFrameTree')).frameTree.frame.id;await session.send('Network.enable');})());}catch{posts.dispose();session.off('Network.responseReceived',received);await bounded(session.detach(),200).catch(()=>undefined);throw Error('DOCUMENT_PROTOCOL_UNAVAILABLE');}
 const url=(s:string)=>{const u=new URL(s);u.hash='';return u.href;};
 const snapshot=async()=>{
  if(closed||overflow||unverified)throw Error('CURRENT_DOCUMENT_UNVERIFIED');
  const a=(await session.send('Page.getFrameTree')).frameTree.frame;
  const {root}=await session.send('DOM.getDocument',{depth:1,pierce:false});
  const b=(await session.send('Page.getFrameTree')).frameTree.frame;
  const elements=(root.children??[]).filter(n=>n.nodeType===1&&n.nodeName==='HTML');
  if(a.id!==mainFrameId||a.id!==b.id||a.loaderId!==b.loaderId||a.url!==b.url||!a.loaderId||root.nodeName!=='#document'||!root.backendNodeId||!root.documentURL||elements.length!==1||!elements[0]!.backendNodeId||url(root.documentURL)!==url(b.url))throw Error('CURRENT_DOCUMENT_CHANGED');
  const matches=responses.filter(r=>r.frame===b.id&&r.loader===b.loaderId);
  if(matches.length!==1||matches[0]!.status!==200||url(matches[0]!.url)!==url(b.url)||url(page.url())!==url(b.url))throw Error('CURRENT_DOCUMENT_UNVERIFIED');
  return {frame:b.id,loader:b.loaderId,url:b.url,document:root.backendNodeId,element:elements[0]!.backendNodeId};
 };
 const read=()=>bounded(snapshot());
 return {postFetchDiagnostics:()=>posts.snapshot(boundLoader),async bind(input:{propertySlug:string;checkin:string;checkout:string}){
  boundLoader=null;
  if(bindingFailed)return null;
  let original:Awaited<ReturnType<typeof read>>;try{original=await read();}catch{return null;}
  if(bookingServedTuple(original.url,input.propertySlug,input.checkin,input.checkout)===null)return null;
  boundLoader=original.loader;
  return {responseStatus:200 as const,
   async stopLoadedFetches(count:number,ready:()=>boolean,end:number){
    if(bindingFailed||closed||boundLoader!==original.loader||performance.now()>=end)return null;
    if(!await bounded(page.evaluate(()=>document.readyState==='complete'),Math.min(500,end-performance.now())))return null;
    const check=posts.trackOpenMain(original.loader,count);
    const remaining=end-performance.now();
    if(!check||remaining<250||bindingFailed||closed||!ready())return null;
    // Stop only this owned document's remaining loads. This command is not a
    // receipt. Both browser event streams must still close every original leg.
    await bounded(session.send('Page.stopLoading'),Math.min(750,remaining));
    return check;
   },
   async assertUnchanged(){
   try{
    const next=await read();
    if(bindingFailed||next.frame!==original.frame||next.loader!==original.loader||next.url!==original.url||next.document!==original.document||next.element!==original.element)throw Error('CURRENT_DOCUMENT_CHANGED');
   }catch(error){
    // A previously valid loader cannot identify the current document after
    // a failed fence, even if the protocol later resumes or the URL returns.
    boundLoader=null;bindingFailed=true;throw error;
   }
  },dispose:async()=>{}};
 },async dispose(){if(closed)return;closed=true;posts.dispose();boundLoader=null;responses.length=0;session.off('Network.responseReceived',received);await bounded(session.detach(),200);}};
}

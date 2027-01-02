import {EventEmitter} from 'node:events';
import type {Page} from 'playwright';
import {expect,it} from 'vitest';
import {observeBookingCurrentDocument} from '../src/services/bookingCurrentDocument';

async function pageSession(phase?:Parameters<typeof observeBookingCurrentDocument>[1]){
 const session=Object.assign(new EventEmitter(),{
  async send(method:string){
   if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'main',loaderId:'current',url}}};
   if(method==='DOM.getDocument')return {root:{nodeName:'#document',backendNodeId:1,documentURL:url,children:[{nodeType:1,nodeName:'HTML',backendNodeId:2}]}};
   return {};
  },async detach(){}
 });
 const url='https://www.booking.com/hotel/jp/synthetic.ja.html?checkin=2027-01-15&checkout=2027-01-16&group_adults=2&group_children=0&no_rooms=1&selected_currency=JPY';
 const page={evaluate:async()=>true,context:()=>({newCDPSession:async()=>session}),url:()=>url} as unknown as Page;
 const watch=await observeBookingCurrentDocument(page,phase);
 session.emit('Network.responseReceived',{type:'Document',requestId:'doc',frameId:'main',loaderId:'current',response:{status:200,url}});
 const tuple={propertySlug:'synthetic',checkin:'2027-01-15',checkout:'2027-01-16'};
 const bound=await watch.bind(tuple);expect(bound).not.toBeNull();
 const post=(requestId:string,loaderId='current',frameId='main')=>session.emit('Network.requestWillBeSent',
  {requestId,frameId,loaderId,type:'Fetch',request:{method:'POST',url:'redacted-origin',postData:'secret-test-marker'}});
 return {session,watch,post,bound:bound!,tuple};
}
it.each(['normal','foreign','redirect','unconfirmed','extra','wrongLoader','wrongFrame','late'])('checks every leg through Page.stopLoading (%s)',async mode=>{
 const {watch,session,post,bound}=await pageSession(()=>'draining');
 let stopped=0;const previous=session.send;
 session.send=async method=>{
  if(method==='Page.stopLoading'){
   stopped++;
   if(mode==='redirect')post('a');
   session.emit('Network.loadingFinished',{requestId:'b'});
   if(mode!=='late')session.emit('Network.loadingFailed',{requestId:mode==='foreign'?'other':'a',
    ...(mode==='unconfirmed'?{}:{canceled:true})});
   if(mode==='extra'){
    post('other');session.emit('Network.loadingFailed',{requestId:'other',canceled:false});
   }
  }
  return previous(method);
 };
 post('a',mode==='wrongLoader'?'prior':'current',mode==='wrongFrame'?'other':'main');post('b');
 const check=await bound.stopLoadedFetches(2,()=>true,performance.now()+2000);
 if(mode==='wrongLoader'||mode==='wrongFrame'){expect(check).toBeNull();expect(stopped).toBe(0);}
 else{
  expect(stopped).toBe(1);expect(check).toBeTypeOf('function');
  if(mode==='late'||mode==='foreign'){
   expect(check!()).toBe('');
   if(mode==='late'){session.emit('Network.loadingFailed',{requestId:'a',canceled:true});expect(check!()).toBe('CF');}
  }else expect(check!()).toBe(mode==='normal'?'CF':mode==='unconfirmed'?'?F':'?');
 }
 await watch.dispose();
});
it('separates document loaders, redirects and terminal events without persisting request details',async()=>{
 const {session,watch,post}=await pageSession();
 post('id1','old');post('id2');post('id3','child','frame');post('id4');post('id5');post('id5');
 session.emit('Network.responseReceived',{type:'Fetch',requestId:'id1'});
 session.emit('Network.loadingFailed',{requestId:'id4'});
 session.emit('Network.loadingFinished',{requestId:'id5'});
 session.emit('Network.loadingFinished',{requestId:'id5'});
 expect(watch.postFetchDiagnostics()).toEqual({scope:'PAGE_SESSION_POST_FETCH_DIAGNOSTIC_ONLY',started:6,finished:1,failed:1,superseded:1,overflow:false,
  pending:3,boundMain:1,otherMain:1,unknownOrChild:1,withHeaders:1});
 await watch.dispose();
 expect(session.eventNames()).toEqual([]);
});
it('bounds diagnostics and does not manufacture completion on overflow',async()=>{
 const {watch,post}=await pageSession(()=>'draining');
 for(let i=0;i<1001;i++)post(String(i));
 expect(watch.postFetchDiagnostics()).toMatchObject({overflow:true,pending:1000,started:1000,finished:0,failed:0});
 expect(watch.postFetchDiagnostics().currentDocument).toMatchObject({withinBounds:false,outcome:'P'.repeat(1000)});
 await watch.dispose();
});
it('joins events to their original leg through cancellations, turnover and redirects without returning network identifiers',async()=>{
 let phase:import('../src/services/bookingInitialLoadBarrier').ObservationPhase='initial';
 const {session,watch,post}=await pageSession(()=>phase);
 post('previous','old');post('child','abc','other');
 post('private-a');post('private-b');post('private-c');post('private-d');
 session.emit('Network.responseReceived',{requestId:'private-c'});
 phase='draining';
 session.emit('Network.loadingFailed',{requestId:'private-b',canceled:true,errorText:'private-marker'});
 session.emit('Network.loadingFinished',{requestId:'private-a'});
 post('private-d');post('private-e');
 session.emit('Network.loadingFailed',{requestId:'private-e',canceled:false});
 phase='recheck';
 session.emit('Network.responseReceived',{requestId:'private-d'});
 post('private-f');
 phase='quiet';
 session.emit('Network.loadingFailed',{requestId:'private-f'});
 session.emit('Network.loadingFinished',{requestId:'private-f'});
 post('private-g');
 phase='afterQuiet';
 session.emit('Network.loadingFinished',{requestId:'private-d'});
 const snapshot=watch.postFetchDiagnostics();
 expect(snapshot).toMatchObject({started:10,finished:2,failed:3,superseded:1,pending:4,boundMain:2,otherMain:1,unknownOrChild:1,
  currentDocument:{withinBounds:true,start:'IIIIDDRQ',firstHeaders:'--I-R---',end:'DD-DADQ-',outcome:'FCPSFEUP'}});
 expect(JSON.stringify(snapshot)).not.toMatch(/private-|redacted-origin|secret-test-marker|requestId|loaderId/);
 await watch.dispose();
 const next=await pageSession(()=>'initial');
 next.post('private-c');
 expect(next.watch.postFetchDiagnostics().currentDocument).toMatchObject({start:'I',outcome:'P',firstHeaders:'-',end:'-'});
 await next.watch.dispose();
});
it('invalidates a previous binding after a protocol error or failed tuple check',async()=>{
 const {watch,post,bound,session,tuple}=await pageSession(()=>'quiet');
 post('one');
 expect(watch.postFetchDiagnostics().currentDocument?.outcome).toBe('P');
 expect(await watch.bind({...tuple,propertySlug:'different'})).toBeNull();
 expect(watch.postFetchDiagnostics().currentDocument).toBeUndefined();
 expect(await watch.bind(tuple)).not.toBeNull();
 const send=session.send;session.send=async()=>{throw Error('interrupted');};
 await expect(bound.assertUnchanged()).rejects.toThrow();
 session.send=send;
 expect(await watch.bind(tuple)).toBeNull();
 expect(watch.postFetchDiagnostics()).toMatchObject({pending:1,boundMain:0});
 expect(watch.postFetchDiagnostics().currentDocument).toBeUndefined();
 await watch.dispose();
});

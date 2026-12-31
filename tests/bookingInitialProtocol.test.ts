import {EventEmitter} from 'node:events';
import type {Page} from 'playwright';
import {expect,it} from 'vitest';
import {observeBookingCurrentDocument} from '../src/services/bookingCurrentDocument';

async function pageSession(){
 const session=Object.assign(new EventEmitter(),{
  async send(method:string){
   if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'main',loaderId:'current',url}}};
   if(method==='DOM.getDocument')return {root:{nodeName:'#document',backendNodeId:1,documentURL:url,children:[{nodeType:1,nodeName:'HTML',backendNodeId:2}]}};
   return {};
  },async detach(){}
 });
 const url='https://www.booking.com/hotel/jp/synthetic.ja.html?checkin=2027-01-15&checkout=2027-01-16&group_adults=2&group_children=0&no_rooms=1&selected_currency=JPY';
 const page={context:()=>({newCDPSession:async()=>session}),url:()=>url} as unknown as Page;
 const watch=await observeBookingCurrentDocument(page);
 session.emit('Network.responseReceived',{type:'Document',requestId:'doc',frameId:'main',loaderId:'current',response:{status:200,url}});
 expect(await watch.bind({propertySlug:'synthetic',checkin:'2027-01-15',checkout:'2027-01-16'})).not.toBeNull();
 const post=(requestId:string,loaderId='current',frameId='main')=>session.emit('Network.requestWillBeSent',
  {requestId,frameId,loaderId,type:'Fetch',request:{method:'POST',url:'redacted-origin',postData:'secret-test-marker'}});
 return {session,watch,post};
}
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
 const {watch,post}=await pageSession();
 for(let i=0;i<1001;i++)post(String(i));
 expect(watch.postFetchDiagnostics()).toMatchObject({overflow:true,pending:1000,started:1000,finished:0,failed:0});
 await watch.dispose();
});

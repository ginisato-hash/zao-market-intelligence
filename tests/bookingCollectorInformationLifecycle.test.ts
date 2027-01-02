// Execute the actual runner function, without importing its scheduled entry or any DB/API path.
// Every browser request is served by owned synthetic HTML. No external networking.
import {it,expect,vi} from 'vitest';
import {readFileSync,mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import ts from 'typescript';
import {chromium,type Browser} from 'playwright';
import {launchOwnedBookingBrowser,ownedBookingBrowserStatus,terminateOwnedBookingBrowser} from '../src/services/bookingOwnedBrowser';
import {createAnonymousBookingCaptureContext} from '../src/services/bookingProductObservability';
import {captureBookingRateCells,deriveBookingRateCell,directionalBookingReceipt} from '../src/services/bookingRateCellEvidence';
import {BookingUiBlockGuard} from '../src/services/bookingUiBlockGuard';
import {selectFixedTwoPersonSignals} from '../src/services/bookingFixedProductSelection';
import {listingCaptureFinalGuardClear} from '../src/services/observedListingRelative';
import {classifyBlock} from '../src/services/crawlThrottlePolicy';
import {productFactsFixtureHtml} from './fixtures/bookingProductFactsPage';
import {guardedCalendarFixture} from './fixtures/bookingGuardedCalendarPage';
import {observeBookingInitialLoad} from '../src/services/bookingInitialLoadBarrier';
import {observeBookingCurrentDocument} from '../src/services/bookingCurrentDocument';
import {buildBookingPreviewRowPolicyDiagnostics} from '../src/services/autoRunnerMarketRefresh';
import {isFutureStay,requireFutureStay,InvalidCollectionStay} from '../src/services/collectionStayDate';

function actualCollector(overrides:Record<string,unknown>){
 // These synthetic documents have fixed stay URLs. Pin only the synchronous
 // calendar checks, leaving the real browser and safety deadlines untouched.
 const fixtureNow=Date.parse('2027-01-14T12:00:00+09:00');
 const dependencies={
  buildBookingPreviewRowPolicyDiagnostics:(row:any)=>buildBookingPreviewRowPolicyDiagnostics({warning_flags:[],...row}),
  observeBookingCurrentDocument,directionalBookingReceipt,InvalidCollectionStay,selectFixedTwoPersonSignals,
  isFutureStay:(date:string)=>isFutureStay(date,'2027-01-14'),
  requireFutureStay:(...args:Parameters<typeof requireFutureStay>)=>{
   const clock=vi.spyOn(Date,'now').mockReturnValue(fixtureNow);
   try{return requireFutureStay(...args);}finally{clock.mockRestore();}
  },...overrides};
 const path=new URL('../src/scripts/runAutoRunnerMarketRefreshRotating.ts',import.meta.url),source=readFileSync(path,'utf8');
 const parsed=ts.createSourceFile('runner.ts',source,ts.ScriptTarget.ES2022,true);
 const declaration=parsed.statements.find(s=>ts.isFunctionDeclaration(s)&&s.name?.text==='collectBookingLive');
 if(!declaration)throw Error('ACTUAL_COLLECTOR_NOT_FOUND');
 const body=ts.transpileModule(declaration.getText(parsed),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
 return new Function(...Object.keys(dependencies),body+'\nreturn collectBookingLive;')(...Object.values(dependencies)) as (...args:any[])=>Promise<any[]>;
}

it('baseline screenshot resources cannot poison the strict information phase or stop later planned properties',async()=>{
 const browsers:Browser[]=[],launch=async()=>{const b=await launchOwnedBookingBrowser();browsers.push(b);return b;},debug=mkdtempSync(join(tmpdir(),'booking-runner-lifecycle-'));
 let served=0,reservations=0,shots=0;
 const collect=actualCollector({launchOwnedBookingBrowser:launch,ownedBookingBrowserStatus,terminateOwnedBookingBrowser,USER_AGENT:'synthetic-agent',
  createAnonymousBookingCaptureContext:async(b:Browser,agent:string)=>{
   const context=await createAnonymousBookingCaptureContext(b,agent);
   await context.route('**/*',route=>{served++;const missing=route.request().url().includes('/no-rate.ja.html');
    const body=route.request().url().includes('/baseline-shot')?'synthetic resource':missing?productFactsFixtureHtml().replace(/<table id='hprt-table'>[\s\S]*?<\/table>/u,''):productFactsFixtureHtml();
    return route.fulfill({status:200,contentType:'text/html; charset=utf-8',body});
   });
   const newPage=context.newPage.bind(context);context.newPage=async()=>{const page=await newPage(),shot=page.screenshot.bind(page),wait=page.waitForTimeout.bind(page);
    page.waitForTimeout=async ms=>{if(ms!==5000)await wait(ms);};
    page.screenshot=(async options=>{shots++;await page.evaluate(()=>fetch('/baseline-shot'));return shot(options);}) as typeof page.screenshot;
    return page;
   };return context;
  },sleep:async()=>{},jitterDelayMs:()=>0,backoffDelayMs:()=>0,shouldEarlyStop:(n:number)=>n>=3,
  nextDay:()=> '2027-01-16',buildBookingRenderedDomUrl:({slug}:{slug:string})=>`https://www.booking.com/hotel/jp/${slug}.ja.html?checkin=2027-01-15&checkout=2027-01-16&group_adults=2&group_children=0&no_rooms=1&selected_currency=JPY`,
  join,mkdirSync,writeFileSync,createHash,BookingUiBlockGuard,observeBookingInitialLoad,captureBookingRateCells,deriveBookingRateCell,classifyBlock,
  analyzeBookingRenderedDomSignals:()=>({synthetic:true}),buildBookingRenderedDomRow:(x:unknown)=>x,toPreviewRow:(x:unknown)=>x,
  sanitizeBookingUrl:()=> 'synthetic',toSingleLine:(x:unknown)=>String(x)});
 const targets=['no-rate','external','external-two'].map(property_slug=>({property_slug,canonical_property_name:'synthetic',reason_codes:[],checkin:'2027-01-15'})),captures:Array<Record<string,unknown>>=[];
 try{
  const rows=await collect(targets,debug,'2027-01-15T00:00:00+09:00',undefined,captures,()=>{reservations++;return true;});
  expect(rows).toHaveLength(3);expect(reservations).toBe(3);expect(shots).toBe(3);expect(served).toBe(6);
  expect(captures).toHaveLength(3);expect(captures[0]?.informationDiagnostics).toMatchObject({schema:'BOOKING_INFORMATION_LIFECYCLE_DIAGNOSTICS_V2',lifecycle:'FINAL',termination:{verified:true}});expect(listingCaptureFinalGuardClear(captures[0]!)).toBe(true);expect(captures[0]?.problems).toContain('NO_RATE_TABLE_NO_INTERACTION');
  expect(captures.slice(1).every(x=>x.cells===1&&x.pageFinalBlockStateVerified===true&&x.informationRequestRefused===false)).toBe(true);
  expect(captures.every(x=>x.marketPriceEligible===false)).toBe(true);
 }finally{for(const b of browsers)await terminateOwnedBookingBrowser(b);rmSync(debug,{recursive:true,force:true});}
},30000);

type WaitCase='change-fixed-id'|'static-overflow'|'fixed-ok'|'static-adults'|'static-rooms'|'static-children'|'change-price'|'change-option'|'change-id'|'change-adults'|'change-rooms'|'change-party-text'|'exhausted'|'new-stream'|'failed-initial'|'open-popup';
async function runFreshLoadFixture(mode:WaitCase|'precheck-triplet'|'delayed-baseline'|'click-post'|'timeout'|'without-barrier'|'precheck-baseline'|'during-arm'|'before-route-ready'|'quantity-change'|'header-change'|'unmatched-final'){
 const fixed=mode==='fixed-ok'||mode==='change-fixed-id';
 const party={'static-adults':'大人1名 子供0名 1部屋','static-rooms':'大人2名 子供0名 ２部屋','static-children':'大人2名 子供1名 1部屋'};
 const html=mode==='header-change'||mode.startsWith('change-')||mode.startsWith('static-')||fixed
   ?productFactsFixtureHtml().replace('>Party</button>', '>'+(party[mode as keyof typeof party]??'Party')+'</button>')
     .replace('<select>', mode==='static-overflow'?"<select hidden><option value='0'>0</option></select>".repeat(6)+'<select>':'<select>')
   :guardedCalendarFixture('normal');
 const browsers:Browser[]=[],launch=async()=>{const b=await launchOwnedBookingBrowser();browsers.push(b);return b;},debug=mkdtempSync(join(tmpdir(),'booking-fresh-load-'));
 let documents=0,baselinePosts=0,reservations=0,barrierEntries=0,armed=0,informationClicks=0;
 let fixturePage:any;
 class ObservedGuard extends BookingUiBlockGuard {async closeReadOnlyInformationPage(){if(mode==='without-barrier')await new Promise(r=>setTimeout(r,300));informationClicks+=await fixturePage.evaluate(()=>(window as any).fixtureInformationClicks??0).catch(()=>0);return super.closeReadOnlyInformationPage();}private injected=false;private finalInjected=false;async armReadOnlyInformation(){
   if(mode.startsWith('change-')){
    // Simulate a change after the passive read, while one real fetch is still
    // in flight. Keep the document, URL and prices unchanged in the ID case.
    const requested=fixturePage.waitForRequest((r:{url:()=>string})=>r.url().endsWith('/wait-change'));
    await fixturePage.evaluate((which:string)=>{
     void fetch('/wait-change',{method:'POST'}).catch(()=>{});
     setTimeout(()=>{
      const row=document.querySelector('#hprt-table tr[data-block-id]')!;
      const party=document.querySelector('button[aria-label^="宿泊人数と部屋数"]')!;
      if(which==='change-price'){
       row.querySelector('.prco-wrapper')!.textContent='1泊 大人2名 ￥22,000';
       row.querySelector('option[value="1"]')!.textContent='1 (￥22,000)';
      }else if(which==='change-fixed-id'){
       row.setAttribute('data-block-id','123_456_2_0_1');
       row.querySelector('[aria-controls^="policyModal_"]')!.setAttribute('aria-controls','policyModal_123_456_2_0_1');
       document.getElementById('policyModal_123_456_2_0_0')!.id='policyModal_123_456_2_0_1';
      }else if(which==='change-id'){
       row.setAttribute('data-block-id','123_457_2_0_0');
       row.querySelector('[aria-controls^="policyModal_"]')!.setAttribute('aria-controls','policyModal_123_457_2_0_0');
       document.getElementById('policyModal_123_456_2_0_0')!.id='policyModal_123_457_2_0_0';
      }else if(which==='change-party-text')party.textContent='大人1名 子供0名 1部屋';
      else if(which==='change-rooms')party.setAttribute('aria-label','宿泊人数と部屋数。大人2名 子供0名 2部屋');
      else if(which==='change-adults')party.setAttribute('aria-label','宿泊人数と部屋数。大人1名 子供0名 1部屋');
      else if(which==='change-option')row.querySelector('option[value="1"]')!.textContent='1 (￥19,000)';
     },120);
    },mode);
    await requested;
   }
   if(mode==='new-stream'){
    await fixturePage.evaluate(()=>{setInterval(()=>void fetch('/new',{method:'POST'}).catch(()=>{}),165);});
   }
   if(mode==='open-popup'){
    await fixturePage.evaluate(()=>{window.open('about:blank');});
   }
   if(mode==='exhausted'||mode==='failed-initial'){
    const started=fixturePage.waitForRequest((r:{url:()=>string})=>r.url().endsWith('/old'));
    await fixturePage.evaluate(()=>{void fetch('/old',{method:'POST'}).catch(()=>{});});
    await started;
   }
   if(mode==='precheck-triplet'){
    const started=fixturePage.waitForRequest((r:{url:()=>string})=>r.url().endsWith('/delayed-2'));
    await fixturePage.evaluate(()=>{for(let i=0;i<3;i++)void fetch('/delayed-'+i,{method:'POST'}).catch(()=>{});});
    await started;
   }
   if(['precheck-baseline','quantity-change','header-change'].includes(mode)&&!this.injected){this.injected=true;await fixturePage.evaluate((m:string)=>{setTimeout(()=>{if(m==='precheck-baseline')void fetch('/precheck-delayed',{method:'POST'}).catch(()=>{});else if(m==='quantity-change')(document.querySelector('#hprt-table select') as HTMLSelectElement).value='1';else document.querySelector('[data-testid="searchbox-dates-container"]')!.setAttribute('aria-label','2027年1月17日(日) — 2027年1月18日(月)');},250);},mode);}await super.armReadOnlyInformation();armed++;}
 // Exercise the arm-time installer only in its two dedicated race tests.
 // All other cases use the owned preinstalled path from about:blank.
 override async prepareInformationRoutesBeforeNavigation(){
  if(mode==='during-arm'||mode==='before-route-ready')return;
  return super.prepareInformationRoutesBeforeNavigation();
 }
 async finishReadOnlyInformation(){if(mode==='unmatched-final'&&!this.finalInjected&&fixturePage.isClosed()){this.finalInjected=true;(this as any).informationRequestSeen({method:()=> 'GET',resourceType:()=> 'xhr',isNavigationRequest:()=>false});}await super.finishReadOnlyInformation();}}
 const readiness=mode==='timeout'?()=>({waitForFreshQuiet:async()=>{barrierEntries++;return {status:'TIMED_OUT_NO_INFORMATION'};},finishQuietHandoff:()=>false,dispose:()=>{}}):mode==='without-barrier'?()=>({waitForFreshQuiet:async()=>({status:'QUIET_BEFORE_INFORMATION'}),finishQuietHandoff:()=>true,dispose:()=>{}}):(page:any)=>{const b=observeBookingInitialLoad(page);return {...b,beginNavigation:(ms:number)=>b.beginNavigation(mode==='exhausted'?1:ms),waitForFreshQuiet:async()=>{barrierEntries++;return b.waitForFreshQuiet();}};};
 const collect=actualCollector({launchOwnedBookingBrowser:launch,ownedBookingBrowserStatus,terminateOwnedBookingBrowser,USER_AGENT:'synthetic-agent',observeBookingInitialLoad:readiness,
  observeBookingCurrentDocument:async(...args:Parameters<typeof observeBookingCurrentDocument>)=>{
   const observer=await observeBookingCurrentDocument(...args);
   return mode!=='exhausted'?observer:{...observer,postFetchDiagnostics:()=>({started:1,finished:1,withHeaders:1,pending:0})};
  },
  createAnonymousBookingCaptureContext:async(b:Browser,agent:string)=>{
   const context=await createAnonymousBookingCaptureContext(b,agent);
   await context.route('**/*',async route=>{if(route.request().isNavigationRequest())documents++;else if(route.request().method()==='POST')baselinePosts++;
    if(route.request().url().endsWith('/wait-change'))await new Promise(r=>setTimeout(r,450));
    if(route.request().url().endsWith('/old')){
     if(mode==='failed-initial')return route.abort('failed');
     await new Promise(r=>setTimeout(r,6700));
     return route.abort('failed').catch(()=>{});
    }
    if(mode==='precheck-triplet'&&route.request().url().includes('/delayed-'))await new Promise(r=>setTimeout(r,6100));
    return route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:html.replace("<div class='prco-wrapper'>￥20,000</div>","<div class='prco-wrapper'>1泊 大人2名 ￥20,000</div>")});});
   if(mode==='during-arm'){const route=context.route.bind(context);context.route=(async(...args:Parameters<typeof context.route>)=>{const installed=await route(...args);await fixturePage.evaluate(()=>fetch('/during-arm',{method:'POST'}).catch(()=>{}));return installed;}) as typeof context.route;}
   if(mode==='before-route-ready'){const route=context.route.bind(context);context.route=(async(...args:Parameters<typeof context.route>)=>{await fixturePage.evaluate(()=>fetch('/before-route-ready',{method:'POST'}).catch(()=>{}));return route(...args);}) as typeof context.route;}
   const newPage=context.newPage.bind(context);context.newPage=async()=>{const page=await newPage(),wait=page.waitForTimeout.bind(page);
    fixturePage=page;
    if(mode==='click-post')await page.addInitScript(()=>{document.addEventListener('click',e=>{if(e.target instanceof Element&&e.target.closest('button[aria-controls^=policyModal_]'))void fetch('/policy-post',{method:'POST'}).catch(()=>{});},true);});
    await page.addInitScript(()=>{(window as any).fixtureInformationClicks=0;document.addEventListener('click',e=>{if(e.target instanceof Element&&e.target.closest('[data-testid="searchbox-dates-container"],[id^="room_type_id_"],button[aria-controls]'))(window as any).fixtureInformationClicks++;},true);});
    const close=page.close.bind(page);page.close=(async options=>{if(mode==='without-barrier')await wait(300);informationClicks+=await page.evaluate(()=>(window as any).fixtureInformationClicks??0).catch(()=>0);return close(options);}) as typeof page.close;
    page.waitForTimeout=async ms=>{if(ms!==5000)await wait(ms);};
    page.screenshot=(async()=>{if(mode==='delayed-baseline'||mode==='without-barrier')await page.evaluate(()=>{setTimeout(()=>{void fetch('/baseline-delayed',{method:'POST'}).catch(()=>{});},250);});return Buffer.alloc(0);}) as typeof page.screenshot;
    return page;
   };return context;
  },sleep:async()=>{},jitterDelayMs:()=>0,backoffDelayMs:()=>0,shouldEarlyStop:(n:number)=>n>=3,
  nextDay:()=> '2027-01-16',buildBookingRenderedDomUrl:({slug}:{slug:string})=>`https://www.booking.com/hotel/jp/${slug}.ja.html?checkin=2027-01-15&checkout=2027-01-16&group_adults=2&group_children=0&no_rooms=1&selected_currency=JPY`,
  join,mkdirSync,writeFileSync,createHash,BookingUiBlockGuard:ObservedGuard,captureBookingRateCells,deriveBookingRateCell,classifyBlock,
  analyzeBookingRenderedDomSignals:()=>({synthetic:true}),buildBookingRenderedDomRow:(x:unknown)=>x,toPreviewRow:(x:unknown)=>x,
  sanitizeBookingUrl:()=> 'synthetic',toSingleLine:(x:unknown)=>String(x)});
 const onePage=fixed||mode.startsWith('static-')||mode.startsWith('change-')||['exhausted','new-stream','open-popup','failed-initial'].includes(mode);
 const targets=(onePage?['external']:['external','external-two']).map(property_slug=>({property_slug,canonical_property_name:'synthetic',reason_codes:[],checkin:'2027-01-15'})),captures:Array<Record<string,unknown>>=[];
 const loop:Record<string,unknown>={};
 try{const rows=await collect(targets,debug,'2027-01-15T00:00:00+09:00',undefined,captures,()=>{reservations++;return true;},fixed?{products:[{source:'booking',sourcePropertyId:'external',productId:'123',ratePlanId:'456',standardProduct:{maxAdults:2}}]}:null,undefined,loop);return {rows,captures,documents,baselinePosts,reservations,barrierEntries,armed,informationClicks,loop};}
 finally{for(const b of browsers)await terminateOwnedBookingBrowser(b);rmSync(debug,{recursive:true,force:true});}
}
it.each(['static-adults','static-rooms','static-children'] as const)(
 'the actual collector refuses %s when the visible header already contradicts the accessible label',async mode=>{
  const r=await runFreshLoadFixture(mode);
  expect([r.documents,r.reservations,r.informationClicks,r.armed]).toEqual([1,1,0,0]);
  expect(r.captures[0]).toMatchObject({cells:0});
  expect(r.captures[0]?.problems).toContain('VISIBLE_PARTY_CONFLICT_NO_INTERACTION');
 },15000);
it('the actual collector refuses a quantity outside the bounded DOM capture',async()=>{
 const r=await runFreshLoadFixture('static-overflow');
 expect([r.documents,r.reservations,r.informationClicks,r.armed]).toEqual([1,1,0,0]);
 expect(r.captures[0]).toMatchObject({cells:0,marketPriceEligible:false});
},15000);
it('the actual collector keeps one unchanged fixed product through the guard',async()=>{
 const r=await runFreshLoadFixture('fixed-ok');
 expect([r.documents,r.reservations,r.armed]).toEqual([1,1,1]);
 expect(r.captures[0]).toMatchObject({cells:1,initialLoadHandoffVerified:true,pageFinalBlockStateVerified:true});
},15000);
it.each(['change-fixed-id','change-price','change-option','change-id','change-adults','change-rooms','change-party-text'] as const)(
 'the actual collector refuses %s during the initial drain before any information click',async mode=>{
  const r=await runFreshLoadFixture(mode);
  expect([r.documents,r.reservations,r.baselinePosts,r.barrierEntries,r.armed]).toEqual([1,1,1,1,1]);
  expect(r.informationClicks).toBe(0);
  expect(r.captures[0]).toMatchObject({cells:0,initialLoadHandoffVerified:true,
   initialLoadReadiness:{status:'QUIET_BEFORE_INFORMATION',pendingRequests:0,initialDiagnostics:{drain:{pendingAtStart:1}}}});
  const reason=mode==='change-fixed-id'||mode==='change-price'||mode==='change-id'||mode==='change-option'
   ?'SELECTED_RATE_CHANGED_DURING_WAIT':'CAPTURE_STAGE_INFORMATION_GUARD_ARM';
  expect(r.captures[0]?.problems).toContain(reason);
 },15000);
it.each(['exhausted','new-stream'] as const)('the actual collector refuses %s even if protocol counters appear complete',async mode=>{
 const r=await runFreshLoadFixture(mode);
 expect(r.documents).toBe(1);expect(r.informationClicks).toBe(0);expect(r.armed).toBe(0);
 expect(r.captures[0]).toMatchObject({cells:0,initialLoadHandoffVerified:null,initialLoadReadiness:{status:'TIMED_OUT_NO_INFORMATION'}});
 if(mode==='exhausted'){
  expect(r.captures[0]?.protocolPostFetch).toMatchObject({started:1,finished:1,pending:0});
  expect(r.captures[0]?.initialLoadReadiness).toMatchObject({pendingRequests:1});
 }else expect(r.baselinePosts).toBeGreaterThan(5);
},18000);
it('the actual collector accounts for an initial request failure as failed, separate from the successful main document',async()=>{
 const r=await runFreshLoadFixture('failed-initial');
 expect(r.captures[0]?.initialLoadReadiness).toMatchObject({pendingRequests:0,failedRequests:1});
 expect(r.captures[0]?.protocolPostFetch).toMatchObject({started:1,finished:0,failed:1,pending:0});
},15000);
it('the actual collector refuses an unexpected popup before arming the guard',async()=>{
 const r=await runFreshLoadFixture('open-popup');
 expect(r.informationClicks).toBe(0);expect(r.armed).toBe(0);
 expect(r.captures[0]).toMatchObject({status:'CAPTURE_FAILED',marketPriceEligible:false,pageFinalBlockStateVerified:false});expect(r.captures[0]?.cells).toBeUndefined();
},15000);
it('the actual collector waits once for delayed baseline traffic, then reads both properties under fresh guards',async()=>{
 const r=await runFreshLoadFixture('precheck-triplet');
 expect([r.rows.length,r.documents,r.reservations,r.baselinePosts,r.barrierEntries,r.armed]).toEqual([2,2,2,6,2,2]);
 for(const c of r.captures)expect(c).toMatchObject({cells:1,initialLoadHandoffVerified:true,informationRequestRefused:false,
  protocolPostFetch:{scope:'PAGE_SESSION_POST_FETCH_DIAGNOSTIC_ONLY',started:3,finished:3,pending:0,overflow:false,
   currentDocument:{schema:'CDP_POST_FETCH_PHASES_V1',withinBounds:true,start:'III',end:'DDD',outcome:'FFF'}},
  initialLoadReadiness:{status:'QUIET_BEFORE_INFORMATION',pendingRequests:0,initialDiagnostics:{drain:{pendingAtStart:3,pendingAtEnd:0}}}});
},30000);
it('waits for a fresh passive window after screenshots; delayed baseline POST never enters the information guard',async()=>{const r=await runFreshLoadFixture('delayed-baseline');expect(r.rows).toHaveLength(2);expect(r.documents).toBe(2);expect(r.baselinePosts).toBe(2);expect(r.barrierEntries).toBe(2);expect(r.captures.every(c=>c.cells===1&&c.informationRequestRefused===false&&c.pageFinalBlockStateVerified===true)).toBe(true);expect(r.captures.every(c=>(c.initialLoadReadiness as any).status==='QUIET_BEFORE_INFORMATION')).toBe(true);},30000);
it('v2 aborts click POSTs without discarding independently unchanged rows or later properties',async()=>{const r=await runFreshLoadFixture('click-post');expect(r.rows).toHaveLength(2);expect(r.reservations).toBe(2);expect(r.documents).toBe(2);expect(r.baselinePosts).toBe(0);expect(r.captures.every(c=>c.cells===1&&c.informationRequestRefused===true&&c.pageFinalBlockStateVerified===true)).toBe(true);},30000);
it('a never-quiet page receives no information interaction or retry',async()=>{const r=await runFreshLoadFixture('timeout');expect(r.rows).toHaveLength(2);expect(r.armed).toBe(0);expect(r.barrierEntries).toBe(2);expect(r.captures.every(c=>c.status==='INITIAL_LOAD_NOT_QUIESCENT_NO_INFORMATION')).toBe(true);expect(r.baselinePosts).toBe(0);},30000);
it('v2 keeps a safely aborted late request separate from row verification',async()=>{const r=await runFreshLoadFixture('without-barrier');expect(r.rows).toHaveLength(2);expect(r.baselinePosts).toBe(0);expect(r.captures.every(c=>c.informationRequestRefused===true&&c.pageFinalBlockStateVerified===true)).toBe(true);},30000);
it('checks quiet at the arm boundary after passive prechecks, before any information click',async()=>{const r=await runFreshLoadFixture('precheck-baseline');expect(r.rows).toHaveLength(2);expect(r.baselinePosts).toBe(2);expect(r.barrierEntries).toBe(2);expect(r.captures.every(c=>c.cells===1&&c.initialLoadHandoffVerified===true&&c.informationRequestRefused===false&&c.initialLoadReadinessPhase==='IMMEDIATELY_BEFORE_INFORMATION_ARM')).toBe(true);},30000);
it('arm-time installer denies traffic without inheriting the earlier quiet snapshot',async()=>{const r=await runFreshLoadFixture('during-arm');expect(r.rows).toHaveLength(2);expect(r.baselinePosts).toBe(0);expect(r.captures[0]).toMatchObject({cells:0,initialLoadHandoffVerified:false,informationRequestRefused:true,pageFinalBlockStateVerified:false,observedDeniedRequestPhase:'ARMING'});},30000);
it('a request seen before the information route is ready stops and verifies owned termination without converting it to an abort receipt',async()=>{
 const r=await runFreshLoadFixture('before-route-ready');expect(r.rows).toHaveLength(1);expect(r.reservations).toBe(1);expect(r.documents).toBe(1);expect(r.baselinePosts).toBe(1);expect(r.informationClicks).toBe(0);
 expect(r.captures[0]).toMatchObject({cells:0,initialLoadHandoffVerified:false,pageFinalBlockStateVerified:false,informationFailureCode:'UNABORTED_OBSERVED_REQUEST',informationDiagnostics:{lifecycle:'FINAL',termination:{verified:true,processExited:true,serverClosed:true,clientDisconnected:true},counts:{seen:1,abortSucceeded:0,unmatched:1},lastUnmatched:[{method:'POST',resourceType:'fetch',routeStarted:null,abortSucceeded:null}]}});
 expect(r.loop).toMatchObject({status:'STOPPED',visited:1,stoppedAfterTargetOrdinal:1,unvisitedTargets:1,informationFailureCode:'UNABORTED_OBSERVED_REQUEST'});
},30000);
it('quantity changes during the fresh wait prevent the first calendar click',async()=>{const r=await runFreshLoadFixture('quantity-change');expect(r.rows).toHaveLength(2);expect(r.informationClicks).toBe(0);expect(r.captures.every(c=>c.cells===0&&c.initialLoadHandoffVerified===true)).toBe(true);},30000);
it('passive-year header changes during the fresh wait prevent all room, tax and policy clicks',async()=>{const r=await runFreshLoadFixture('header-change');expect(r.rows).toHaveLength(2);expect(r.informationClicks).toBe(0);expect(r.captures.every(c=>c.cells===0&&c.initialLoadHandoffVerified===true)).toBe(true);},30000);
it('normal collector saves the final unmatched request and actual loop stop ordinal without attempting the next target',async()=>{
 const r=await runFreshLoadFixture('unmatched-final');expect(r.rows).toHaveLength(1);expect(r.reservations).toBe(1);expect(r.documents).toBe(1);expect(r.baselinePosts).toBe(0);
 expect(r.captures[0]).toMatchObject({pageFinalBlockStateVerified:false,informationFailureCode:'UNABORTED_OBSERVED_REQUEST',informationDiagnostics:{counts:{unmatched:1},lastUnmatched:[{id:1,method:'GET',resourceType:'xhr',routeStarted:null}]}});
 expect(r.loop).toMatchObject({status:'STOPPED',planned:2,visited:1,pagesStarted:1,stoppedAfterTargetOrdinal:1,unvisitedTargets:1,stopReason:'INFORMATION_GUARD_FAILURE',informationFailureCode:'UNABORTED_OBSERVED_REQUEST'});
},30000);

// Replay the real pre-capture gate using owned synthetic pages. These statuses
// reproduce a possible failure mechanism; they do not identify the actual OTA cause.
async function runCaptureEntryFixture(mode:'redirect-other-origin'|'200'|'202'|'403'|'goto-timeout'|'overflow'|'202-reload'|'202-xhr'|'202-iframe'|'202-fake-response'|'202-wrong-tuple'|'200-reload-202'|'document-replaced'|'202-later-403'|'202-captcha'|'202-fake-timing'|'document-protocol-stall'|'root-replaced'|'quiet-document-replaced'|'202-later-429'){
 // A real second hop, restricted to loopback. A new 200 response must
 // never inherit the requested property's identity.
 const redirectStatuses:number[]=[];
 const redirect=mode==='redirect-other-origin'?createServer((_req,response)=>{
  response.writeHead(200,{'content-type':'text/html; charset=utf-8','connection':'close'});
  response.end(productFactsFixtureHtml());
 }):null;
 if(redirect){redirect.listen(0,'127.0.0.1');await once(redirect,'listening');}
 const browsers:Browser[]=[],debug=mkdtempSync(join(tmpdir(),'booking-capture-entry-'));let captureCalls=0,fixturePage:any;
 class DocumentSwapGuard extends BookingUiBlockGuard{override async armReadOnlyInformation(){await super.armReadOnlyInformation();if(mode==='quiet-document-replaced')await fixturePage.evaluate((html:string)=>{document.open();document.write(html);document.close();},productFactsFixtureHtml());}}
 const collect=actualCollector({launchOwnedBookingBrowser:async()=>{const b=await launchOwnedBookingBrowser();browsers.push(b);return b;},ownedBookingBrowserStatus,terminateOwnedBookingBrowser,USER_AGENT:'synthetic-agent',
  createAnonymousBookingCaptureContext:async(b:Browser,agent:string)=>{
   const context=await createAnonymousBookingCaptureContext(b,agent);
   if(mode==='document-protocol-stall'){const open=context.newCDPSession.bind(context);context.newCDPSession=async page=>{const session=await open(page),send=session.send.bind(session);let docs=0;session.send=(async(method:any,params:any)=>{if(method==='DOM.getDocument'&&++docs===2)return new Promise(()=>{});return send(method,params);}) as typeof session.send;return session;};}
   let mainDocuments=0;
   const observedStatuses=redirectStatuses;
   context.on('response',response=>{if(response.request().isNavigationRequest())observedStatuses.push(response.status());});
   await context.route('**/*',route=>{
    const request=route.request(),main=request.isNavigationRequest()&&request.frame().parentFrame()===null;
    if(main)mainDocuments++;
    if(main&&redirect&&mainDocuments===1){
      const address=redirect.address();
      if(!address||typeof address==='string')throw Error('NO_LOOPBACK');
      return route.fulfill({status:302,headers:{location:'http://127.0.0.1:'+address.port+'/other'},body:''});
    }
    const transition=['202-reload','202-wrong-tuple','200-reload-202','202-later-403','202-later-429','202-captcha'].includes(mode);
    const status=mode==='403'?403:mode==='202'||mode==='202-xhr'||mode==='202-iframe'||mode==='202-fake-response'||mode==='202-fake-timing'?202:transition?(mainDocuments===1?(mode==='200-reload-202'?200:202):mode==='200-reload-202'?202:(mode==='202-later-403'||mode==='202-later-429')&&mainDocuments===2?(mode==='202-later-429'?429:403):200):200;
    const action=transition&&mainDocuments===1?`<script>setTimeout(()=>location.replace(${JSON.stringify(mode==='202-wrong-tuple'?request.url().replace('checkin=2027-01-15','checkin=2027-01-17'):request.url())}),30)</script>`:(mode==='202-later-403'||mode==='202-later-429')&&mainDocuments===2?`<script>setTimeout(()=>location.reload(),30)</script>`:mode==='202-xhr'?'<script>fetch("/extra")</script>':mode==='202-iframe'?'<iframe src="/extra"></iframe>':'';
    return route.fulfill({status:main?status:200,contentType:'text/html; charset=utf-8',body:main?(mode==='202-captcha'?'CAPTCHA Verify you are human':productFactsFixtureHtml())+action:'synthetic subresource'});
   });
   const newPage=context.newPage.bind(context);context.newPage=async()=>{const page=await newPage(),wait=page.waitForTimeout.bind(page);fixturePage=page;
    if(mode==='202-fake-timing')await page.addInitScript(()=>{const fake={responseStatus:200,get name(){return document.URL;}};Performance.prototype.getEntriesByType=function(){return [fake] as unknown as PerformanceEntryList;};});
    page.waitForTimeout=async ms=>{if(ms===5000&&['202-reload','202-wrong-tuple','200-reload-202','202-later-403','202-later-429','202-captcha'].includes(mode)){
      if(mode!=='202-later-403'&&mode!=='202-later-429')await page.waitForFunction(({want})=>{const n=performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;return n?.responseStatus===want;},{want:mode==='200-reload-202'?202:200});
      if(mode==='202-later-403'||mode==='202-later-429'){
       const denied=mode==='202-later-403'?403:429;
       for(let i=0;i<80&&!observedStatuses.includes(denied);i++)await wait(25);
       await wait(120);
      }
    }else if(ms!==5000)await wait(ms);};
    if(mode==='goto-timeout')page.goto=(async()=>{const e=new Error('timeout https://sensitive.invalid/?cookie=secret auth=Bearer-hidden');e.name='TimeoutError';throw e;}) as typeof page.goto;
    page.screenshot=(async()=>{if(mode==='document-replaced')await page.goto(page.url());if(mode==='root-replaced')await page.evaluate((html:string)=>{document.open();document.write(html);document.close();},productFactsFixtureHtml());if(mode==='202-fake-response')(page as any).emit('response',{status:()=>200,request:()=>({isNavigationRequest:()=>true,frame:()=>page.mainFrame()})});if(mode==='overflow')for(let i=0;i<20;i++)(page as any).emit('response',{status:()=>200,request:()=>({isNavigationRequest:()=>true,frame:()=>page.mainFrame()})});return Buffer.alloc(0);}) as typeof page.screenshot;
    return page;
   };return context;
  },sleep:async()=>{},jitterDelayMs:()=>0,backoffDelayMs:()=>0,shouldEarlyStop:()=>true,nextDay:()=> '2027-01-16',
  buildBookingRenderedDomUrl:()=> 'https://www.booking.com/hotel/jp/synthetic.ja.html?checkin=2027-01-15&checkout=2027-01-16&group_adults=2&group_children=0&no_rooms=1&selected_currency=JPY',
  join,mkdirSync,writeFileSync,createHash,BookingUiBlockGuard:DocumentSwapGuard,observeBookingInitialLoad,
  captureBookingRateCells:async(...args:Parameters<typeof captureBookingRateCells>)=>{captureCalls++;return captureBookingRateCells(...args);},deriveBookingRateCell,classifyBlock,
  analyzeBookingRenderedDomSignals:(input:unknown)=>input,buildBookingRenderedDomRow:(x:unknown)=>x,toPreviewRow:(x:unknown)=>x,sanitizeBookingUrl:()=> 'synthetic',toSingleLine:(x:unknown)=>String(x)});
 const captures:Array<Record<string,any>>=[],loop:Record<string,unknown>={};
 try{const rows=await collect([{property_slug:'synthetic',canonical_property_name:'synthetic',reason_codes:[],checkin:'2027-01-15'}],debug,'2027-01-15T00:00:00+09:00',undefined,captures,()=>true,null,undefined,loop);return {captures,rows,loop,captureCalls,redirectStatuses,browserStatuses:browsers.map(ownedBookingBrowserStatus)};}
 finally{if(redirect){redirect.closeAllConnections();await new Promise<void>(resolve=>redirect.close(()=>resolve()));}for(const b of browsers)await terminateOwnedBookingBrowser(b);rmSync(debug,{recursive:true,force:true});}
}
it('the actual collector refuses HTTP redirect to an unrelated 200 document',async()=>{
 const r=await runCaptureEntryFixture('redirect-other-origin');
 expect(r.redirectStatuses).toEqual([302,200]);
 expect(r.captureCalls).toBe(0);
 expect(r.captures[0]).toMatchObject({marketPriceEligible:false,currentDocumentHttpProof:{status:'UNVERIFIED'}});
},15000);
it.each(['200','202','403','goto-timeout'] as const)('capture entry diagnostics distinguish %s without changing the real capture or block gate',async mode=>{
 const r=await runCaptureEntryFixture(mode),c=r.captures[0]!,d=c.captureEntryDiagnostics;
 expect(d.schema).toBe('BOOKING_CAPTURE_ENTRY_DIAGNOSTICS_V1');
 expect(Object.keys(d).sort()).toEqual(['captureCalled','failurePhase','initialHttpStatus','loaded','mainDocumentStatuses','navigationErrorClass','phase','preCaptureBlock','reason','responseOverflow','responseUnverified','schema'].sort());
 expect(JSON.stringify(d)).not.toMatch(/sensitive|secret|Bearer|https?:|cookie|header|bodyText|pageTitle/iu);
 if(mode==='200'){expect(r.captureCalls).toBe(1);expect(d).toMatchObject({loaded:true,initialHttpStatus:200,captureCalled:true,reason:'CAPTURE_CALLED',preCaptureBlock:null,navigationErrorClass:'NONE',mainDocumentStatuses:[200]});expect(c.cells).toBe(1);}
 if(mode==='202'){expect(r.captureCalls).toBe(0);expect(c.status).toBe('NO_SELECTED_CAPTURE');expect(d).toMatchObject({loaded:true,initialHttpStatus:202,captureCalled:false,reason:'INITIAL_HTTP_NOT_200',preCaptureBlock:'NOT_EVALUATED',mainDocumentStatuses:[202]});expect(r.loop.status).toBe('COMPLETE');}
 if(mode==='403'){expect(r.captureCalls).toBe(0);expect(r.loop).toMatchObject({status:'STOPPED',stopReason:'HTTP_OR_UI_BLOCK'});expect(c.pageFinalBlockReason).toBe('forbidden_403');expect(d).toMatchObject({initialHttpStatus:403,captureCalled:false,reason:'INITIAL_HTTP_NOT_200'});}
 if(mode==='goto-timeout'){expect(r.captureCalls).toBe(0);expect(d).toMatchObject({loaded:false,initialHttpStatus:0,captureCalled:false,reason:'PRECAPTURE_EXCEPTION',failurePhase:'GOTO',navigationErrorClass:'TIMEOUT',mainDocumentStatuses:[]});}
},30000);
it('capture entry diagnostics bound document response counts and do not turn overflow into a capture permission',async()=>{
 const r=await runCaptureEntryFixture('overflow'),d=r.captures[0]!.captureEntryDiagnostics;
 expect(d.mainDocumentStatuses).toHaveLength(16);expect(d.responseOverflow).toBe(true);expect(d.responseUnverified).toBe(false);expect(r.captureCalls).toBe(1);expect(d.initialHttpStatus).toBe(200);
},30000);

it('a current bound200 document after an initial202 reaches the existing passive tuple and material checks',async()=>{
 const r=await runCaptureEntryFixture('202-reload'),c=r.captures[0]!;
 expect(c.captureEntryDiagnostics).toMatchObject({initialHttpStatus:202,reason:'CAPTURE_CALLED',captureCalled:true,mainDocumentStatuses:[202,200]});
 expect(c.currentDocumentHttpProof).toMatchObject({status:'BOUND_200',responseStatus:200});
 expect(c.httpStatus).toBe(200);expect(c.cells).toBe(1);expect(c.pageFinalBlockStateVerified).toBe(true);expect(r.loop.status).toBe('COMPLETE');
},30000);
it.each(['202-xhr','202-iframe','202-fake-response','202-fake-timing','202-wrong-tuple','200-reload-202'] as const)('current document proof refuses %s rather than borrowing a200 response',async mode=>{
 const r=await runCaptureEntryFixture(mode),c=r.captures[0]!;expect(r.captureCalls).toBe(0);expect(c.currentDocumentHttpProof.status).toBe('UNVERIFIED');expect(c.currentDocumentHttpProof.responseStatus).toBeNull();
},30000);
it.each(['document-replaced','root-replaced'] as const)('%s after binding is sticky and produces no selected capture',async mode=>{
 const r=await runCaptureEntryFixture(mode),c=r.captures[0]!;expect(r.captureCalls).toBe(0);expect(c.currentDocumentHttpProof.status).toBe('CHANGED');expect(c.pageFinalBlockStateVerified).toBe(false);expect(r.loop.status).toBe('STOPPED');
},30000);
it.each(['202-later-403','202-later-429','202-captcha'] as const)('current200 proof never clears a real restriction for %s',async mode=>{
 const r=await runCaptureEntryFixture(mode),c=r.captures[0]!;expect(r.captureCalls).toBe(0);expect(c.pageFinalBlockStateVerified===false||c.pageFinalBlockReason!==null).toBe(true);expect(r.loop.status).toBe('STOPPED');
},30000);

it('a stalled native document proof returns a finite sticky STOP and still reaches owned process termination',async()=>{
 const started=Date.now(),r=await runCaptureEntryFixture('document-protocol-stall'),c=r.captures[0]!;
 expect(Date.now()-started).toBeLessThan(7000);expect(r.captureCalls).toBe(0);expect(c.currentDocumentHttpProof.status).toBe('CHANGED');expect(c.protocolPostFetch?.currentDocument).toBeUndefined();expect(c.pageFinalBlockStateVerified).toBe(false);expect(r.loop.status).toBe('STOPPED');expect(r.browserStatuses).toEqual([expect.objectContaining({owned:true,processExited:true,serverClosed:true,clientDisconnected:true})]);
},10000);

it('root replacement during quiet/arm is fenced before the first information interaction or capture publication',async()=>{
 const r=await runCaptureEntryFixture('quiet-document-replaced'),c=r.captures[0]!;expect(r.captureCalls).toBe(1);expect(c.status).toBe('CAPTURE_FAILED');expect(c.capturePath).toBeUndefined();expect(c.currentDocumentHttpProof.status).toBe('CHANGED');expect(c.protocolPostFetch?.currentDocument).toBeUndefined();expect(c.pageFinalBlockStateVerified).toBe(false);expect(r.loop.status).toBe('STOPPED');
},10000);

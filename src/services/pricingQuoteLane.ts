import {readBoundedStableFd} from './boundedStableFile';
// Existing budgets/backoff/cooldown remain binding. Default OFF does no file I/O.
import { constants, existsSync, fstatSync, openSync, closeSync, mkdirSync, fsyncSync, writeSync,statSync,unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {buildRegionalRegistry} from './regionalMarketRegistry';
import {REGIONAL_OFFICIAL_DISCOVERY} from './regionalOfficialDiscovery';
import {planRegionalQuoteRotation} from './regionalQuoteRotation';
import {isOwnPropertyName} from './ownPropertyTargets';
import { readRmsQuoteRequestSnapshot, RmsQuoteRequestReadError } from './rmsQuoteRequest';
import { type UsefulQuoteState } from './usefulQuoteRefreshPlanner';
import {isPricingQuoteReservation,type PricingQuoteReservation as Reservation} from './pricingQuoteReservation';
import {readObservedListingPlannerFeedback} from './observedListingPlannerFeedback';
export {isPricingQuoteReservation} from './pricingQuoteReservation';
import type { MarketRefreshPropertyTarget } from './marketRefreshTargetUniverse';
import { MAX_TARGETS_PER_PROPERTY_PER_RUN, type RotatingCaps, type RotatingDemandConfig, type RotatingTarget } from './rotatingCollectionScopePlanner';
const ROOT='.data/run-state/pricing-quote-attempts';
const jstDate=(ms:number)=>new Date(ms+9*3600000).toISOString().slice(0,10);

/** Includes failed/crashed request reservations, not just successful history appends. No quote outcome is inferred. */
export function readQuoteReservations(now:string,root=ROOT):Reservation[]{
 const current=Date.parse(now);if(!Number.isFinite(current))throw Error('QUOTE_ATTEMPT_TIME');
 const rows:Reservation[]=[];
 for(let days=0;days<3;days++){
  const path=join(root,jstDate(current-days*86400000)+'.jsonl');if(!existsSync(path))continue;
  let fd:number|undefined;
  try{
   fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);const before=fstatSync(fd,{bigint:true});
   if(!before.isFile()||before.size>1024n*1024n)throw Error('BUDGET');
   const bytes=readBoundedStableFd(fd,1024*1024),after=fstatSync(fd,{bigint:true});
   if(bytes.length>1024*1024||before.size!==after.size||before.mtimeNs!==after.mtimeNs)throw Error('CHANGED');
   for(const line of bytes.toString('utf8').split('\n')){
    if(!line)continue;if(line.length>1024||rows.length>=20000)throw Error('BUDGET');
    const r=JSON.parse(line) as Reservation;if(!isPricingQuoteReservation(r)||Date.parse(r.attemptAt)>current)throw Error('SCHEMA');
    if(current-Date.parse(r.attemptAt)<=48*3600000)rows.push(r);
   }
  }catch{throw Error('QUOTE_ATTEMPT_STATE_UNVERIFIED');}finally{if(fd!==undefined)closeSync(fd);}
 }
 return rows;
}

export function reserveQuoteRequest(target:RotatingTarget,at:string,root=ROOT):boolean{
 const row:Reservation={kind:'QUOTE_REQUEST_RESERVED_V1',source:'booking',propertySlug:target.property_slug,stayDate:target.stay_date,attemptAt:at};
 if(target.source!=='booking'||!isPricingQuoteReservation(row))throw Error('QUOTE_ATTEMPT_SCOPE');
 const lockDir=join(root,'locks'),key='booking|'+row.propertySlug+'|'+row.stayDate,lockPath=join(lockDir,createHash('sha256').update(key).digest('hex')+'.lock');
 mkdirSync(lockDir,{recursive:true,mode:0o700});let lock:number;
 try{lock=openSync(lockPath,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);}catch{return false;}
 const own=fstatSync(lock,{bigint:true});
 try{
  // Reread AND append under the same pair lock. An orphan lock is never guessed stale/deleted.
  const recent=readQuoteReservations(at,root);
  if(recent.some(r=>r.propertySlug===row.propertySlug&&r.stayDate===row.stayDate&&Date.parse(at)-Date.parse(r.attemptAt)<24*3600000))return false;
  const fd=openSync(join(root,jstDate(Date.parse(at))+'.jsonl'),constants.O_WRONLY|constants.O_APPEND|constants.O_CREAT|constants.O_NOFOLLOW,0o600);
  try{const bytes=Buffer.from(JSON.stringify(row)+'\n');if(fstatSync(fd).size+bytes.length>1024*1024||writeSync(fd,bytes)!==bytes.length)throw Error('QUOTE_ATTEMPT_BUDGET_OR_PARTIAL_WRITE');fsyncSync(fd);}finally{closeSync(fd);}
  return true;
 }catch{return false;}finally{
  closeSync(lock);
  try{const current=statSync(lockPath,{bigint:true});if(current.dev===own.dev&&current.ino===own.ino)unlinkSync(lockPath);}catch{/* Never remove a replacement/unknown lock. */}
 }
}

export function resolvePricingQuoteLane(env:Record<string,string|undefined>,input:{
 now:string | (() => Date);runDate:string;legacyTargets:RotatingTarget[];caps:RotatingCaps;config:RotatingDemandConfig;
 properties:readonly MarketRefreshPropertyTarget[];lastCollectedAt:ReadonlyMap<string,string>;reservationRoot?:string;
}){
 const disabled={enabled:false,status:'DISABLED',targets:input.legacyTargets,diagnostics:null,reserve:undefined,requestSnapshot:null};
 if(env['ZMI_USEFUL_QUOTES_ENABLED']!=='1')return disabled;
 let stage: 'CONFIGURATION'|'REQUEST_READ'|'REGISTRY'|'ATTEMPT_READ'|'SELECTION' = 'CONFIGURATION';
 try{
  if(env['ZMI_RATE_CELL_EVIDENCE_ENABLED']!=='1'||!env['ZMI_RMS_QUOTE_REQUEST_PATH'])throw Error('INPUT');
  stage='REQUEST_READ';
  const now = input.now;
  const clock = typeof now === 'function' ? now : () => now;
  const snapshot=readRmsQuoteRequestSnapshot(env['ZMI_RMS_QUOTE_REQUEST_PATH'],{releaseGitSha:env['ZMI_RMS_QUOTE_SOURCE_RELEASE']??'',bundleSha256:env['ZMI_RMS_QUOTE_BUNDLE_SHA256']??'',graphSha256:env['ZMI_RMS_QUOTE_GRAPH_SHA256']??''},clock);
  const {request,validatedAt,rawSha256}=snapshot;
  // These are existing verified collection mappings, not assertions of room comparability or independent ownership.
  stage='REGISTRY'; const registry=buildRegionalRegistry([REGIONAL_OFFICIAL_DISCOVERY],input.properties);
  const slugs=new Set(input.properties.filter(p=>p.source==='booking'&&p.enabled_for_live&&p.verified_mapping).map(p=>p.property_slug));
  const states=new Map<string,UsefulQuoteState>();
  const needs=new Set(request.needs.map(n=>n.stayDate));
  const set=(slug:string,date:string,at:string)=>{
   if(!slugs.has(slug)||!needs.has(date))return;
   const key='booking|'+slug+'|'+date,old=states.get(key);
   if(!old||Date.parse(old.lastAttemptAt!)<Date.parse(at))states.set(key,{source:'booking',propertySlug:slug,stayDate:date,lastAttemptAt:at,lastUsableAt:null,usableBasisVersion:null,retryAfter:null});
  };
  for(const [key,at]of input.lastCollectedAt){const [source,slug,date]=key.split('|');if(source==='booking'&&slug&&date)set(slug,date,at);}
  stage='ATTEMPT_READ';
  const cooling=new Set<string>();
  for(const r of readQuoteReservations(validatedAt,input.reservationRoot)){
   if(Date.parse(validatedAt)-Date.parse(r.attemptAt)<24*3600000)cooling.add(r.propertySlug+'|'+r.stayDate);
   set(r.propertySlug,r.stayDate,r.attemptAt);
  }
  const feedback=readObservedListingPlannerFeedback(env,{now:validatedAt,request});
  for(const s of feedback.states){
   if(!slugs.has(s.propertySlug)||!needs.has(s.stayDate))continue;
   const key=s.source+'|'+s.propertySlug+'|'+s.stayDate,old=states.get(key),oldAt=Date.parse(old?.lastAttemptAt??''),knownAt=Date.parse(s.lastAttemptAt??'');
   // A newer reservation absent from the sealed read invalidates its older usable state.
   if(Number.isFinite(oldAt)&&(!Number.isFinite(knownAt)||oldAt>knownAt))continue;
   states.set(key,{...s,lastAttemptAt:s.lastAttemptAt??old?.lastAttemptAt??null});
  }
  const ownKeys=new Set<string>();
  // Do not count an already reserved request toward coverage. The real
  // pair lock still rechecks the reservation immediately before dispatch.
  const legacy=input.legacyTargets.filter(t=>t.source==='booking'&&!cooling.has(t.property_slug+'|'+t.stay_date));
  const protectedTargets=legacy.filter(t=>{if(!isOwnPropertyName(t.canonical_property_name))return false;
   if(ownKeys.has(t.property_slug))return false;ownKeys.add(t.property_slug);return true;});
  const urgent=legacy.find(t=>!isOwnPropertyName(t.canonical_property_name)&&t.reason_codes.includes('near_term_dense'));
  if(urgent)protectedTargets.push(urgent);
  stage='SELECTION'; const plan=planRegionalQuoteRotation({now:validatedAt,runDate:input.runDate,registry:registry.properties,needs:request.needs,states:[...states.values()],caps:input.caps,config:input.config,legacyProtected:protectedTargets,coverageFraction:0.5,freshHours:36,farDeadlineHours:168,...(feedback.minProperties===null?{}:{minComparisonProperties:feedback.minProperties})});
  // Preserve the existing ordinary per-property cap; this lane does not inherit the separate winter quota exception.
  const targets=plan.selected;
  const allowed=new Set(targets.map(t=>t.source+'|'+t.property_slug+'|'+t.stay_date));
  const reserved=new Set<string>();
  const reserve=(target:RotatingTarget,at:string)=>{const key=target.source+'|'+target.property_slug+'|'+target.stay_date;
   if(!allowed.has(key)||!Number.isFinite(Date.parse(at))||Date.parse(at)<Date.parse(validatedAt)||Date.parse(at)>=Date.parse(request.expiresAt))throw Error('QUOTE_ATTEMPT_NOT_SELECTED_OR_EXPIRED');
   if(reserved.has(key)||!snapshot.isCurrent())return false;
   const ok=reserveQuoteRequest(target,at,input.reservationRoot);if(ok)reserved.add(key);return ok;};
  return {enabled:true,status:'READY',targets,reserve,requestSnapshot:snapshot,diagnostics:{...plan,selected:targets,selectedAfterPropertyCap:targets.length,requestSha256:request.requestSha256,requestValidation:{validatedAt,rawSha256,timeFailure:null},source:request.source,eligibleDates:request.needs.filter(n=>n.priceDecisionEligible).length,registryVersion:registry.regionVersion,registrySha256:registry.registrySha256,registryCounts:registry.counts,listingFeedback:feedback.diagnostics,usableQuoteAssertions:[...states.values()].filter(s=>s.lastUsableAt!==null).length,priceAuthority:false}};
 }catch(error){return {enabled:true,status:'HELD_UNVERIFIED_INPUT_OR_ATTEMPT_STATE',targets:[] as RotatingTarget[],reserve:undefined,requestSnapshot:null,
  diagnostics:{schema:'PRICING_QUOTE_LANE_FIRST_FAILURE_V1',stage:error instanceof RmsQuoteRequestReadError?error.stage:stage,
   reason:error instanceof RmsQuoteRequestReadError?error.reason:stage==='CONFIGURATION'?'QUOTE_CONFIGURATION_UNVERIFIED':stage==='ATTEMPT_READ'?'QUOTE_ATTEMPT_STATE_UNVERIFIED':'QUOTE_STAGE_CAUSE_NOT_RECORDED',
   ...(error instanceof RmsQuoteRequestReadError?{requestValidation:error.evidence}:{}),
   usableQuoteAssertions:0,priceAuthority:false,selected:[],selectedAfterPropertyCap:0,excluded:{} as Record<string,number>,candidates:0}};}
}

export function quoteSelectionMetrics(targets:readonly RotatingTarget[]){
 const count=(by:(t:RotatingTarget)=>string)=>{const m:Record<string,number>={};for(const t of targets)m[by(t)]=(m[by(t)]??0)+1;return m;};
 const distinct=Object.fromEntries(['booking','jalan'].map(s=>[s,new Set(targets.filter(t=>t.source===s).map(t=>t.property_slug)).size]));
 return {booking_pages:targets.filter(t=>t.source==='booking').length,jalan_pages:targets.filter(t=>t.source==='jalan').length,planned_requests:targets.length,planned_requests_after:targets.length,
 selected_targets_by_source:count(t=>t.source),selected_targets_by_bucket:count(t=>t.bucket),selected_targets_by_tier:count(t=>t.tier),selected_distinct_properties_by_source:distinct,selected_distinct_stay_dates:new Set(targets.map(t=>t.stay_date)).size,selected_targets_by_property:count(t=>t.source+'|'+t.property_slug),
 near_term_dense_selected_count:targets.filter(t=>t.reason_codes.includes('near_term_dense')).length,ordinary_weekday_near_term_selected_count:targets.filter(t=>t.reason_codes.includes('near_term_dense')&&t.reason_codes.includes('ordinary_weekday')).length,forced_checkin_selected_count:targets.filter(t=>t.reason_codes.includes('forced_checkin_date')).length,
 winter_lane_selected:targets.filter(t=>t.winter_lane!==undefined).length,property_diversity_warning:Object.entries(distinct).filter(([,n])=>n>0&&n<3).map(([s,n])=>s+'_distinct_properties_lt_3:'+n)};
}

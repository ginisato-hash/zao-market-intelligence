// Supply evidence from the normal, paired Booking collector only. A channel
// without an offer is not a zero price, physical occupancy or a conversion.
import {isOwnPropertyName} from './ownPropertyTargets';
import {marketPropertyGroup} from './marketPropertyGroups';
import {digest,instant} from './marketRowPriceQuality';
import {classifyListingCanonicalRow,listingRowFinalGuardFailure,type ListingCanonicalRow,type ListingAttempt} from './observedListingRelative';
const HOUR=3_600_000;
const hash=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{64}$/u.test(v);

// Operator directory https://meito-takamiya.com/hotels/ checked 2027-01-02.
// Keep historical aliases unchanged. Concentration is checked on the full
// regional set, including properties outside the legacy four-property panel.
const correlated=new Set(['hammond-takamiya','onsen-amp-stay-oakhill','rurikura-resort','ji-tian-wu-shan-xing-shi',
 'lucent-takamiya','jurin','meitoya-sou','shinzanso-takamiya']);
export const supplyOperatingGroup=(slug:string)=>correlated.has(slug)?'TAKAMIYA_OPERATING_GROUP':null;
type Reports=ReadonlyMap<string,Record<string,any>>;
function observation(row:ListingCanonicalRow,attempt:ListingAttempt,reports:Reports,at:number){
 const r=row.raw,slug=attempt.propertyId,stay=attempt.stayDate,observedAt=r.collected_at_jst!;
 if(!/^[a-z0-9-]{1,120}$/u.test(slug)||r.source_slug_or_code!==slug||r.source_property_id!==slug||r.checkin!==stay||
   r.stay_scope!=='2_adults_1_room_1_night'||r.availability_status!=='sold_out_or_unavailable'||r.sold_out_status!=='channel_unavailable'||
   r.source_primary_price!==''||r.normalized_total_price!==''||r.is_price_excluded_from_dp!=='true'||
   r.is_price_usable_for_dp_direct!=='false'||r.is_price_usable_for_dp_directional!=='false'||
   !(Date.parse(stay+'T00:00:00+09:00')>at)||listingRowFinalGuardFailure(row,reports,at)!==null)return null;
 const x=classifyListingCanonicalRow(row,at);
 if(x.amount!==null||x.reasons.some(reason=>reason!=='PRIMARY_AMOUNT_UNVERIFIED'&&reason!=='LATEST_NOT_AVAILABLE_PRICE'))return null;
 const slot=/\/auto-runner-market-refresh-rotating\/(\d{8}_\d{6})\//u.exec(r.debug_artifact_path??'')?.[1];
 if(!slot)return null;
 const d=reports.get('auto_runner_market_refresh_rotating_'+slot);
 const c=d?.rate_cell_evidence?.captures?.find((v:any)=>v.propertySlug===slug&&v.stayDate===stay&&v.attemptedNetwork===true);
 const proof=c?.currentDocumentHttpProof,p=c?.previewRowPolicyDiagnostics;
 if(!Array.isArray(d?.trusted_append?.appended_row_ids)||!d.trusted_append.appended_row_ids.includes(row.rowId)||
   !c||c.channelZero!==true||c.unfilteredNoOffer!==true||!hash(c.captureSha256)||!hash(c.rawSha256)||c.status!==undefined||
   !(instant(observedAt)<=instant(attempt.attemptedAt)&&instant(attempt.attemptedAt)<=instant(c.verifiedChannelCaptureAt??'')&&
     instant(c.verifiedChannelCaptureAt??'')<=instant(c.completedAt)&&instant(c.completedAt)<=at)||
   c.httpStatus!==200||c.blockStateVerified!==true||c.cells!==0||!Array.isArray(c.problems)||c.problems.length||
   c.initialLoadReadiness?.status!=='QUIET_BEFORE_INFORMATION'||c.initialLoadReadiness.pendingRequests!==0||
   c.initialLoadHandoffVerified!==true||proof?.schema!=='BOOKING_CURRENT_DOCUMENT_HTTP_PROOF_V1'||
   proof.status!=='BOUND_200'||proof.responseStatus!==200||p?.source!=='booking'||p.sourcePropertyId!==slug||
   p.checkin!==stay||p.checkout!==r.checkout||p.primaryAmountJpy!==null||p.availabilityStatus!==r.availability_status||
   p.classification!=='excluded'||p.blockedOrLoginWarning!==false||p.individualRowPolicyRejection!=='')return null;
 return {slug,observedAt,attemptedAt:attempt.attemptedAt,capturedAt:String(c.verifiedChannelCaptureAt),completedAt:String(c.completedAt),
   rowId:row.rowId,rowHash:row.rowHash,rawRecordSha256:digest(r),captureSha256:String(c.captureSha256),rawSha256:String(c.rawSha256)};
}

// Include every attempted rival, including failed and unclassified searches.
// Removing one hotel or the known correlated operator must still leave a
// strict majority. An ambiguous/more recent attempt never revives a prior zero.
export function channelPressure(input:{date:string;at:number;currentStart:number;minProperties:number;attempts:ListingAttempt[];
 rows:ListingCanonicalRow[];reports:Reports}){
 const {at,date}=input,from=Math.max(input.currentStart,at-12*HOUR);
 const bySlug=new Map<string,ListingAttempt[]>();
 for(const a of input.attempts){
  if(a.stayDate!==date||instant(a.attemptedAt)<=from||instant(a.attemptedAt)>at||
    isOwnPropertyName(a.propertyId))continue;
  const attempts=bySlug.get(a.propertyId)??[];attempts.push(a);bySlug.set(a.propertyId,attempts);
 }
 const panel=[...bySlug.keys()].sort();
 const minimum=Math.max(3,input.minProperties);
 if(panel.length<minimum||panel.length>100)return null;
 const physical=new Set(panel.map(s=>marketPropertyGroup('booking',s).propertyKey??s));
 if(physical.size!==panel.length)return null;
 const rowsBySlug=new Map<string,ListingCanonicalRow[]>();
 for(const row of input.rows){
  const r=row.raw,slug=r.source_slug_or_code||r.source_property_id||'';
  if(r.checkin!==date||r.source!=='booking'||instant(r.collected_at_jst??'')<=from)continue;
  const group=rowsBySlug.get(slug)??[];group.push(row);rowsBySlug.set(slug,group);
 }
 const zeros=panel.flatMap(slug=>{
  const attempts=bySlug.get(slug)!;
  const latest=Math.max(...attempts.map(a=>instant(a.attemptedAt)));
  const newest=attempts.filter(a=>instant(a.attemptedAt)===latest);
  if(newest.length!==1||!newest[0]!.completedObservationRowId)return [];
  const rows=rowsBySlug.get(slug)??[],row=rows.find(r=>r.rowId===newest[0]!.completedObservationRowId);
  if(!row||rows.some(r=>r!==row&&instant(r.raw.collected_at_jst!)>=instant(row.raw.collected_at_jst!)))return [];
  const point=observation(row,newest[0]!,input.reports,at);
  return point?[point]:[];
 });
 if(!zeros.length)return null;
 const n=panel.length,k=zeros.length;
 const groupCount=panel.filter(s=>supplyOperatingGroup(s)!==null).length;
 const groupZeros=zeros.filter(x=>supplyOperatingGroup(x.slug)!==null).length;
 const conservativeShare=Math.min((k-1)/(n-1),groupCount===n?0:(k-groupZeros)/(n-groupCount));
 const supported=k>=minimum&&groupZeros*2<=k&&groupCount*2<=n&&conservativeShare>0.5;
 // A bounded supply component feeds the existing M transform once. There
 // is no invented price history or summation of overlapping price effects.
 const confidence=supported?k/(k+2)/(1+(k-groupZeros)/k+Math.max(groupZeros/k,groupCount/n)):0;
 const curveIndex=supported?1+0.02*(2*conservativeShare-1):null;
 return {schema:'BOOKING_CHANNEL_SCARCITY_V1' as const,scope:'OTA_SEARCH_ONLY' as const,from:new Date(from).toISOString(),
   panel,zeros,unconfirmed:n-k,groupCount,groupZeros,conservativeShare,confidence,curveIndex};
}

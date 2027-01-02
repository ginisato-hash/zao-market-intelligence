import {bookingPolicyObservationKey} from './bookingPaymentTerms';
import {readBookingGuardedCalendarStay,parseBookingSelectedCalendarEvidence,type BookingSelectedCalendarEvidence} from './bookingGuardedCalendarStay';
import {readBookingProductFacts,captureBookingProductFacts,usesFreshAnonymousBookingContext,rankBookingDiscoveryRows,readBookingMaterialRow,readBookingHeaderSnapshot,readBookingPassiveStay,type BookingProductFacts} from './bookingProductObservability';
import {BOOKING_ADOPTION_V2,BOOKING_ADOPTION_V2_DIGEST,bookingOpaqueRateId,bookingSelectedQuotePartyConflict,bookingTaxInclusiveLabelV2,bookingServedTuple,bookingQuoteHasNightConflict,bookingVisiblePartyV2,readBookingCompositeStay,validateBookingStayBindingV2,type BookingStayBindingV2} from './bookingProductObservability';
// Bounded, selected-product evidence from the public page already loaded by the collector.
// No booking selection/submission, price API, credentials or whole-page text export.
import type { Page } from 'playwright';
import { BookingUiBlockGuard } from './bookingUiBlockGuard';
import type {StopLoadedFetches} from './bookingInitialLoadBarrier';
import {excludesBookingPair,readBookingChannelZero,type ChannelZero} from './bookingChannelInventory';
import type { BlockReason } from './crawlThrottlePolicy';
import { createHash } from 'node:crypto';
import { scrubExcerpt,canonicalJson,K27_T04_REFERENCE } from './marketEvidenceSidecar';
export interface BookingRateCell {
  blockId:string;roomName:string;roomText:string;occupancyText:string;priceText:string;conditionsText:string;
  oneRoomOptionText:string;policyControlId:string|null;policyContainerId:string|null;policyText:string|null;
  policyDomRawSha256?:string;priceRoleText?:string;taxDetails?:Array<{label:string;details:string}>;
  productFacts?:BookingProductFacts;rowProblems?:string[];oneRoomOptionEnabled?:boolean;
}
export interface BookingRateCellCapture {
  schema:'ZMI_BOOKING_RATE_CELLS_V1';parserVersion:'booking-rate-cell-v2'|'booking-rate-cell-v3'|'booking-rate-cell-v4'|'booking-rate-cell-v5';propertySlug:string;observedAt:string;
  adoptionPolicy?:{version:typeof BOOKING_ADOPTION_V2;digest:string};stayBinding?:BookingStayBindingV2;
  request:{checkin:string;checkout:string;adults:2;children:0;rooms:1;currency:'JPY'};
  requestUrlMatches:boolean;displayedCheckin:string|null;displayedCheckout:string|null;displayedParty:string;
  selectedCalendarEvidence?:BookingSelectedCalendarEvidence;
  channelZero?:ChannelZero;
  loadSettlement?:'NATURAL'|{schema:'LOADED_FETCH_TERMINALS_V1';pw:string;cdp:string;verified:boolean};
  cells:BookingRateCell[];problems:string[];blockReason:BlockReason;blockStateVerified:boolean;captureSha256:string;
}
const isoDate=(s:string)=>/^\d{4}-\d{2}-\d{2}$/u.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
const yen=(s:string)=>[...s.matchAll(/[￥¥]\s*([\d,]+)/gu)].map(m=>Number(m[1]!.replace(/,/gu,''))).filter(Number.isSafeInteger);
// A search for two adults does not prove that a particular rate can be
// booked for two. Counts labelled as room capacity are not the selected party.
function rowStayConflict(value:string){
 const text=value.normalize('NFKC').replace(/(?<=\d)\s+(?=\d+連?泊)/gu,'。').replace(/[\s\u200b-\u200f\u2060\ufeff]/gu,'');
 if(/(?:minimumstay|min\.?stay|atleast)(?:of|:)?(?:[2-9]|\d{2,})-?nights?|(?:[2-9]|\d{2,})-?nights?minimum/iu.test(text))return true;
 // Limits on a different offer or conditional discounts are not the number of
 // nights of this quote. Explicit minimum stays take priority over such text.
 const multiple='(?:[2-9]|\\d{2,}|[二三四五六七八九十]+)(?:連)?泊';
 if(/(?:連泊|連泊プラン)(?:が|の方|のご利用)?(?:のみ|限定|必須|が必要|専用)|(?:1|一)泊(?:のみ)?(?:の|での)?(?:ご?(?:宿泊|利用|予約))?(?:は|が)?(?:不可|できません|お断り|受付不可)|(?:minimumstay|atleast)(?:of)?(?:[2-9]|\d{2,})nights?/iu.test(text))return true;
 if(new RegExp('(?:最低|最短|少なくとも|最小)(?:でも|宿泊日数(?:は|:)?|宿泊数(?:は|:)?)?'+multiple,'u').test(text))return true;
 const other=text.replace(/(?:最大|最長|上限)(?:で|は)?\d+連?泊(?:まで)?|\d+連?泊(?:以上)?(?:なら|すると|で)(?:\d+%)?(?:割引|オフ)|キャンセル料(?:は|:)?\d+泊分/gu,'');
 return new RegExp('(?<![0-9])'+multiple+'(?!につき|当たり|あたり)','u').test(other);
}
// These two policy clauses describe an optional benefit or a tax unit.
// Keep the stored wording intact, including all adjacent restrictions.
function partyPolicyText(policy:string){
 return policy.normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/gu,'')
  .replace(/(?:子供|子ども|お子様)\s*1名まで(?:は)?\s*添い寝(?:が|は)?無料/gu,' ')
  .replace(/入湯税(?:は|:)?\s*大人\s*1名\s*1泊(?:につき|あたり|当たり)\s*\d{1,4}\s*円/gu,' ');
}
// A limitation can occur only in the policy dialog, after the visible price.
function restrictedParty(value:string){
 if(excludesBookingPair(value))return true;
 // Keep the last digit of a price separate from the following party count.
 const text=value.normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/gu,'')
   .replace(/(?<=[\d一二三四五六七八九十])\s+(?=[\d一二三四五六七八九十])/gu,'。').replace(/\s/gu,'');
 const min=/(?:最低|最少|少なくとも)(?:宿泊人数|利用人数)?(?:は|:)?(?:[3-9]|\d{2,})(?:名|人)|(?<!\d)(?:[3-9]|\d{2,})(?:名|人)様?(?:以上|から)(?!で(?:割引|お得))/u;
 const single=/(?<!\d)1(?:名|人)様?(?:まで|以下|迄)|(?<!\d)2(?:名|人)様?(?:での|の|で)?(?:ご?(?:利用|宿泊|予約))?(?:は|が)?(?:不可|禁止|できません|お断り|受付不可)/u;
 const english=/(?:minimum(?:occupancy|guests?)|atleast)(?:of|:)?(?:[3-9]|\d{2,})(?:guests?|people|adults?)|(?:1|one)(?:guest|person|adult)only/iu;
 // A bare party limit in the selected rate is independent of room capacity.
 for(const m of text.matchAll(/(?<![\d一二三四五六七八九十])(\d+|[一二三四五六七八九十]+)(?:名|人)様?(?:での|で|の)?(?:ご?(?:利用|宿泊|予約|滞在))?(?:に限|限り|限定|だけ|のみ|専用)/gu)){
  if(m[1]!=='二'&&Number(m[1])!==2)return true;
 }
 return min.test(text)||single.test(text)||english.test(text);
}
function rowPartyConflict(...texts:string[]){
 const labels=texts.map(v=>v.normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/gu,''));
 if(labels.some(bookingSelectedQuotePartyConflict)||labels.some(restrictedParty))return true;
 for(const label of labels){
  for(const m of label.matchAll(/(?:^|[・。,\s])(?:ご?利用|宿泊|予約)?人数\s*[:：]\s*(\d+)|(\d+)\s*(?:名|人)様?\s*(?:様?での|で|の)?(?:ご?利用|ご?宿泊|ご?予約)?(?:限定|のみ|専用)/gu)){
   if(Number(m[1]??m[2])!==2)return true;
  }
  if(/お?一人(?:様)?(?:での|で|の)?(?:ご?利用|ご?宿泊)?(?:限定|のみ|専用)|シングルユース|single[- ]occupancy\s+only/iu.test(label))return true;
 }
 return false;
}
type SelectedTerms=Pick<BookingRateCell,'conditionsText'|'occupancyText'|'priceText'|'priceRoleText'|'policyText'>;
function selectedTermProblems(cell:SelectedTerms){
 const exceeds=(value:string,max:number)=>typeof value!=='string'||value.length>max;
 if(exceeds(cell.occupancyText,160)||exceeds(cell.conditionsText,1600)||exceeds(cell.policyText??'',2400)||
    exceeds(cell.priceText,1600)||exceeds(cell.priceRoleText??'',1600))return ['SELECTED_ROW_TERMS_INCOMPLETE'];
 const labels=[cell.occupancyText,cell.conditionsText,cell.policyText??''];
 const prices=[cell.priceText,cell.priceRoleText??''];
 const reasons:string[]=[];
 const quote=prices.join(' ');
 if(bookingQuoteHasNightConflict(quote)||[...labels,...prices].some(rowStayConflict))reasons.push('SELECTED_NIGHT_COUNT_CONFLICT');
 if(bookingSelectedQuotePartyConflict(quote)||rowPartyConflict(cell.occupancyText,cell.conditionsText,
    partyPolicyText(cell.policyText??''),...prices))reasons.push('SELECTED_QUOTE_PARTY_CONFLICT');
 return reasons;
}
export function deriveBookingRateCell(cap:BookingRateCellCapture,cell:BookingRateCell){
  const reasons:string[]=[],m=/^(\d+)_(\d+)_(\d+)_(\d+)_(\d+)$/u.exec(cell.blockId);
  const v2=cap.parserVersion==='booking-rate-cell-v5';
  if(cap.schema!=='ZMI_BOOKING_RATE_CELLS_V1'||!['booking-rate-cell-v2','booking-rate-cell-v3','booking-rate-cell-v4','booking-rate-cell-v5'].includes(cap.parserVersion))reasons.push('CAPTURE_SCHEMA_UNKNOWN');
  if(v2&&(cap.adoptionPolicy?.version!==BOOKING_ADOPTION_V2||cap.adoptionPolicy.digest!==BOOKING_ADOPTION_V2_DIGEST))reasons.push('ADOPTION_POLICY_BINDING');
  if(v2&&(cap.request.adults!==2||cap.request.children!==0||cap.request.rooms!==1||cap.request.currency!=='JPY'||Date.parse(cap.request.checkout)-Date.parse(cap.request.checkin)!==86400000))reasons.push('V2_EXACT_REQUEST_TUPLE');
  if(v2&&cap.stayBinding!==undefined&&(!validateBookingStayBindingV2(cap.stayBinding,cap.request,cap.propertySlug)||cap.stayBinding.visibleParty.normalize('NFKC').trim().replace(/\s+/gu,' ')!==cap.displayedParty.normalize('NFKC').trim().replace(/\s+/gu,' ')))reasons.push('V2_STAY_BINDING_INVALID');
  const {captureSha256,...unsigned}=cap;
  if(captureSha256!==createHash('sha256').update(canonicalJson(unsigned)).digest('hex'))reasons.push('CAPTURE_SEAL_INVALID');
  const ownCells=cap.cells.filter(c=>c.blockId===cell.blockId);
  if(ownCells.length!==1||canonicalJson(ownCells[0])!==canonicalJson(cell))reasons.push('CELL_NOT_UNIQUE_IN_CAPTURE');
  if(!m||(v2?!bookingOpaqueRateId(cell.blockId):Number(m[3])!==2||Number(m[4])!==0||Number(m[5])!==0))reasons.push('NOT_EXACT_TWO_ADULT_RATE_CELL');
  if(!cap.requestUrlMatches||(!(v2&&cap.stayBinding&&validateBookingStayBindingV2(cap.stayBinding,cap.request,cap.propertySlug))&&(cap.displayedCheckin!==cap.request.checkin||cap.displayedCheckout!==cap.request.checkout))
    ||(v2?!bookingVisiblePartyV2(cap.displayedParty):!/大人\s*2名.*子供\s*0名.*1部屋/u.test(cap.displayedParty)))reasons.push('SERVED_TUPLE_NOT_CONFIRMED');
  if(cap.selectedCalendarEvidence!==undefined){const stay=parseBookingSelectedCalendarEvidence(cap.selectedCalendarEvidence);if(cap.parserVersion!=='booking-rate-cell-v4'||!stay||stay.checkin!==cap.displayedCheckin||stay.checkout!==cap.displayedCheckout||stay.checkin!==cap.request.checkin||stay.checkout!==cap.request.checkout||cap.request.adults!==2||cap.request.children!==0||cap.request.rooms!==1||cap.request.currency!=='JPY'||cap.requestUrlMatches!==true||typeof cap.displayedParty!=='string'||cap.displayedParty.normalize('NFKC').trim().replace(/\s+/gu,' ')!==cap.selectedCalendarEvidence.party.normalize('NFKC').trim().replace(/\s+/gu,' '))reasons.push('SELECTED_CALENDAR_EVIDENCE_INVALID');}
  if((cap.parserVersion==='booking-rate-cell-v4'||v2)&&cell.oneRoomOptionEnabled!==true)reasons.push('ONE_ROOM_QUANTITY_NOT_SELECTABLE');
  if(cap.parserVersion==='booking-rate-cell-v4'||v2){if(!Array.isArray(cell.rowProblems)||cell.rowProblems.length>5)reasons.push('ROW_STATUS_UNVERIFIED');else if(cell.rowProblems.length)reasons.push(...cell.rowProblems);}
  if(v2)for(const reason of selectedTermProblems(cell))if(!reasons.includes(reason))reasons.push(reason);
  if(!cell.roomName||!cell.roomText.includes(cell.roomName)||!v2&&!/人数:\s*2\b/u.test(cell.occupancyText))reasons.push('ROOM_OR_OCCUPANCY_UNBOUND');
  const roleText=cap.parserVersion!=='booking-rate-cell-v2'?cell.priceRoleText??'':cell.priceText;
  const pair=/元の料金\s*[￥¥]\s*([\d,]+)\s*現在の料金\s*[￥¥]\s*([\d,]+)/u.exec(roleText);
  const values=[...new Set(yen(roleText))],original=pair?Number(pair[1]!.replace(/,/gu,'')):null;
  // V5: a positive selected primary-price role is separate from an explicitly labelled fee.
  // This never proves that fee's applicability/unit or an all-mandatory comparison total.
  const selectedRole=v2?/^(?:[￥¥]\s*([\d,]+)\s+)?料金\s*[￥¥]\s*([\d,]+)\s*[＋+]\s*税[・、と]手数料\s*[（(]\s*[￥¥]\s*([\d,]+)\s*[)）]$/u.exec(roleText.normalize('NFKC').trim()):null;
  const selectedAmount=selectedRole&&(selectedRole[1]===undefined||Number(selectedRole[1].replace(/,/gu,''))===Number(selectedRole[2]!.replace(/,/gu,'')))?Number(selectedRole[2]!.replace(/,/gu,'')):null;
  const current=pair?Number(pair[2]!.replace(/,/gu,'')):selectedAmount??(values.length===1?values[0]!:null);
  if(current===null||current<=0||current>2_000_000||original!==null&&(original<current||original>2_000_000))reasons.push('PRICE_ROLE_AMBIGUOUS_OR_INVALID');
  const quantity=/^1\s*[（(]\s*[￥¥]\s*([\d,]+)\s*[)）]/u.exec(cell.oneRoomOptionText.trim());
  if(!quantity||Number(quantity[1]!.replace(/,/gu,''))!==current)reasons.push('ONE_ROOM_PRICE_NOT_CONFIRMED');
  if(cap.blockReason!==null||!cap.blockStateVerified)reasons.push('UI_BLOCKED_OR_UNVERIFIED');
  const policy=cell.policyText;
  if(!policy||!cell.policyControlId||cell.policyControlId!==`policyModal_${cell.blockId}`||cell.policyContainerId!==cell.policyControlId)reasons.push('SELECTED_POLICY_NOT_CAPTURED');
  const meal=policy&&/お食事は含まれておりません|食事は含まれていません|No meals are included/iu.test(policy)?'ROOM_ONLY' as const:'UNKNOWN' as const;
  const refundKinds=[policy&&/返金不可|払い戻し不可|non[- ]?refundable/iu.test(policy)?'NON_REFUNDABLE':null,
    policy&&/一部返金可|partially refundable/iu.test(policy)?'PARTIAL_REFUNDABLE':null,
    policy&&/キャンセル無料|無料でキャンセル|free cancellation/iu.test(policy)?'CONDITIONAL_REFUNDABLE':null].filter((v):v is string=>v!==null);
  const refund=refundKinds.length===1?refundKinds[0]!:'UNKNOWN';
  const tax=(v2?bookingTaxInclusiveLabelV2(cell.priceText):/税・手数料込/u.test(cell.priceText))?'DISPLAYED_TAX_FEES_INCLUDED' as const:'UNKNOWN' as const;
  const member=/ログインして.*会員限定料金|Genius|会員限定/u.test(cell.priceText);
  if(meal==='UNKNOWN')reasons.push('MEAL_UNKNOWN');if(refund==='UNKNOWN')reasons.push('CANCELLATION_UNKNOWN');if(tax==='UNKNOWN')reasons.push('TAX_BASIS_UNKNOWN');
  // An absent sale marker NEVER proves no discount. Preserve both explicit roles and the eligibility text.
  const promotion=pair?member?'MEMBER_CONDITIONAL_PAIR' as const:'EXPLICIT_PRICE_PAIR' as const:'UNCLASSIFIED' as const;
  const localTax=deriveLocalTaxDetail(cap.parserVersion!=='booking-rate-cell-v2'?cell.taxDetails:undefined);
  return {blockId:cell.blockId,roomId:m?.[1]??null,ratePlanId:m?.[2]??null,adults:2 as const,
    currentDisplayedJpy:current,prePromotionPlanJpy:original,memberConditional:member,meal,refund,tax,promotion,
    ...localTax,cancellationTerms:policy,priceTerms:cell.priceText,
    tupleAndProductBound:reasons.length===0,reasons,
    // Commercial comparison policy and independent ownership are separate accepted inputs, never inferred here.
    marketPriceEligible:false as const};
}
// A directional listing is not a tax-inclusive or fixed-product quote. Unknown
// terms stay unknown. Exact stay, public price, selected row and quantity do not.
export function directionalBookingReceipt(cap:BookingRateCellCapture,amount:number|null,room:string|undefined,card?:string){
  if(cap.parserVersion!=='booking-rate-cell-v5'||!amount||!Number.isSafeInteger(amount)||amount<1||
    cap.problems.length||cap.blockReason!==null||!cap.blockStateVerified||!cap.cells.length||cap.cells.length>3)return null;
  const normalize=(s:string)=>s.normalize('NFKC').replace(/\s+/gu,' ').trim();
  const matches=cap.cells.filter(cell=>{
    const d=deriveBookingRateCell(cap,cell);
    return d.currentDisplayedJpy===amount;
  });
  if(matches.length!==1)return null;
  const cell=matches[0]!,derived=deriveBookingRateCell(cap,cell);
  const facts=readBookingProductFacts(cap,cell,derived);
  const label=normalize(cell.roomName),window=normalize(card??'');
  const previewRoom=normalize(room??'');
  const mentioned=[...new Set(cap.cells.map(c=>normalize(c.roomName)).filter(n=>n&&window.includes(n)))];
  if(!previewRoom||!label||previewRoom.length>240||label.length>240||
    mentioned.some(n=>n!==label)||window.split(label).length>2)return null;
  const cardRoom=mentioned.length===1?label:null;
  const sameRoom=previewRoom===label||(label.includes(previewRoom)&&cardRoom===label);
  const terms=normalize([cell.priceText,cell.conditionsText,cell.policyText??''].join(' '));
  if(/(?:朝食|夕食|食事)(?:は|が)?(?:宿泊)?料金に含まれ(?:ます|ています|る)|パートナー[・\s-]*オファー|提携(?:会社|先).{0,8}(?:提供|オファー)|partner[\s-]+offer/iu.test(terms))return null;
  if(derived.reasons.some(r=>!['MEAL_UNKNOWN','CANCELLATION_UNKNOWN','TAX_BASIS_UNKNOWN'].includes(r))||
     !facts.publicPriceProved||facts.maximumAdults===1||!cell.priceText.trim()||!cell.priceRoleText?.trim()||
     !sameRoom||/(?:朝食|夕食|食事|二食|2食).{0,5}(?:付|込|あり|有り?|含まれ(?:ていま[すし]|ます|る))|[一1]泊[二2]食|夕朝食|会席|御膳|ビュッフェ|バイキング|\bwith (?:breakfast|dinner)|\b(?:breakfast|dinner|meals?) (?:is |are )?included|half.board|full.board/iu.test(terms.replace(/\bno meals? (?:are |is )?included\b/giu,''))||
     /Genius|会員限定|ログイン(?:が必要|して)|member.only|sign.in.to|クーポン|coupon|per person|1名あたり|一人あたり/iu.test(terms))return null;
  return {schema:'BOOKING_DIRECTIONAL_ROW_V1' as const,captureSha256:cap.captureSha256,propertySlug:cap.propertySlug,
    checkin:cap.request.checkin,checkout:cap.request.checkout,primaryAmountJpy:amount,
    previewRoom,cardRoom,rowSha256:createHash('sha256').update(canonicalJson(cell)).digest('hex'),directPriceEligible:false as const};
}
/** Only an explicit selected-row label and a per-person/per-night amount establish local-tax treatment. */
export function deriveLocalTaxDetail(rows:BookingRateCell['taxDetails']){
  const scope={localTaxKind:'ONSEN_TAX' as const,taxScope:'SELECTED_ROW_DECLARED_ITEMS_ONLY' as const};
  const unknown={...scope,localTaxTreatment:'UNKNOWN' as const,localTaxPerAdultNightJpy:null as number|null};
  if(!rows||rows.length>5||rows.some(r=>typeof r.label!=='string'||typeof r.details!=='string'||r.label.length>50||r.details.length>1000))return unknown;
  const taxes=rows.filter(r=>/入湯税/u.test(r.details));if(taxes.length!==1)return unknown;
  const row=taxes[0]!,text=row.details.normalize('NFKC'),matches=[...text.matchAll(/1名\s*[/／]\s*1泊につき\s*[¥￥]\s*([\d,]+)\s*の入湯税/gu)];
  const amounts=[...new Set(matches.map(m=>Number(m[1]!.replace(/,/gu,''))))],amount=amounts.length===1?amounts[0]!:NaN;
  if(!Number.isSafeInteger(amount)||amount<0||amount>10000||/ただし|別途|追加|含まれな|子供|子ども|歳|免除|場合|年齢|以上|以下|対象/iu.test(text))return unknown;
  if(['込','含まれるもの'].includes(row.label.trim()))return {...scope,localTaxTreatment:'EXPLICIT_INCLUDED' as const,localTaxPerAdultNightJpy:amount};
  if(['別','含まれないもの'].includes(row.label.trim()))return {...scope,localTaxTreatment:'EXPLICIT_EXCLUDED' as const,localTaxPerAdultNightJpy:amount};
  return unknown;
}
export function sealBookingRateCellCapture(x:Omit<BookingRateCellCapture,'captureSha256'>):BookingRateCellCapture{
  const {captureSha256:ignored,...body}=x as BookingRateCellCapture;
  return {...body,captureSha256:createHash('sha256').update(canonicalJson(body)).digest('hex')};
}
/** Only date/policy information controls are used. Blocked pages receive no further interaction. */
export async function captureBookingRateCells(page:Page,input:{propertySlug:string;checkin:string;checkout:string;observedAt:string;adoptionPolicy?:typeof BOOKING_ADOPTION_V2},maxProducts=3,externalGuard?:BookingUiBlockGuard,fixedProducts?:readonly {productId:string;ratePlanId:string}[],documentProof?:{assertUnchanged:()=>Promise<void>;stopLoadedFetches?:StopLoadedFetches}):Promise<BookingRateCellCapture>{
  if(!/^[a-z0-9-]+$/u.test(input.propertySlug)||!isoDate(input.checkin)||!isoDate(input.checkout)
    ||Date.parse(input.checkout)-Date.parse(input.checkin)!==86400000||!Number.isSafeInteger(maxProducts)||maxProducts<1||maxProducts>5||fixedProducts!==undefined&&(fixedProducts.length>5||fixedProducts.some(p=>!/^\d{1,20}$/u.test(p.productId)||!/^\d{1,20}$/u.test(p.ratePlanId))))throw Error('RATE_CELL_CAPTURE_SCOPE');
  const detailed=usesFreshAnonymousBookingContext(page),v2=input.adoptionPolicy===BOOKING_ADOPTION_V2;
  if(v2&&!detailed)throw Error('V2_FRESH_ANONYMOUS_CONTEXT_REQUIRED');
  const version=v2?'booking-rate-cell-v5' as const:detailed?'booking-rate-cell-v4' as const:'booking-rate-cell-v3' as const;
  const adoption=v2?{adoptionPolicy:{version:BOOKING_ADOPTION_V2,digest:BOOKING_ADOPTION_V2_DIGEST}}:{};
  const problems:string[]=[],request={checkin:input.checkin,checkout:input.checkout,adults:2 as const,children:0 as const,rooms:1 as const,currency:'JPY' as const};
  const served=new URL(page.url());
  const requestUrlMatches=v2?bookingServedTuple(page.url(),input.propertySlug,input.checkin,input.checkout)!==null:served.hostname==='www.booking.com'&&served.pathname===`/hotel/jp/${input.propertySlug}.ja.html`
    &&Object.entries({checkin:input.checkin,checkout:input.checkout,group_adults:'2',group_children:'0',no_rooms:'1',selected_currency:'JPY'}).every(([k,v])=>served.searchParams.get(k)===v);
  let displayedCheckin:string|null=null,displayedCheckout:string|null=null,displayedParty='',selectedCalendarEvidence:BookingSelectedCalendarEvidence|undefined,stayBinding:BookingStayBindingV2|undefined;
  const empty=(problem:string)=>sealBookingRateCellCapture({schema:'ZMI_BOOKING_RATE_CELLS_V1',parserVersion:version,...adoption,propertySlug:input.propertySlug,observedAt:input.observedAt,request,requestUrlMatches,displayedCheckin,displayedCheckout,displayedParty:'',cells:[],problems:[...problems,problem],blockReason:null,blockStateVerified:true});
  if(!requestUrlMatches)return empty('SERVED_URL_TUPLE_MISMATCH_NO_INTERACTION');
  const guard=externalGuard??new BookingUiBlockGuard(page,undefined,v2);
  const requireClear=async()=>{await documentProof?.assertUnchanged();await guard.requireClear();await documentProof?.assertUnchanged();};
  if(v2&&!guard.evidencePolicyV2)throw Error('V2_GUARD_POLICY_REQUIRED');
  let result:BookingRateCellCapture;
  let captureStage='PAGE_PRECHECK';
  let passiveHeader:Awaited<ReturnType<typeof readBookingHeaderSnapshot>>|null=null;
  try{
  await requireClear();
  if(await page.locator('#hprt-table tr[data-block-id]').count()===0){
   const zero=v2&&externalGuard&&documentProof?await readBookingChannelZero(page,input):null;
   if(!zero){if(detailed)problems.push('NO_RATE_TABLE_NO_INTERACTION');throw Error('NO_RATE_TABLE_NO_INTERACTION');}
   // No policy or calendar interaction. The same page, controls and notice must
   // survive the ownership, HTTP, load and final-guard checks of a priced row.
   captureStage='CHANNEL_ZERO_RECHECK';
   const confirm=async()=>{
    await requireClear();
    if(canonicalJson(await readBookingChannelZero(page,input))!==canonicalJson(zero))throw Error('CHANNEL_ZERO_CHANGED');
    await requireClear();
   };
   const stop=documentProof?.stopLoadedFetches;
   await guard.armReadOnlyInformation(stop?async(n,ready,end)=>{await confirm();return stop(n,ready,end);}:undefined);
   await confirm();
   if(guard.initialLoadHandoffVerified!==true)throw Error('CHANNEL_ZERO_HANDOFF');
   result=sealBookingRateCellCapture({schema:'ZMI_BOOKING_RATE_CELLS_V1',parserVersion:version,...adoption,
    propertySlug:input.propertySlug,observedAt:input.observedAt,request,requestUrlMatches,
    displayedCheckin:request.checkin,displayedCheckout:request.checkout,displayedParty:zero.party,channelZero:zero,
    cells:[],problems:[],blockReason:null,blockStateVerified:true});
  }else{
  if(detailed){
    captureStage='PASSIVE_DATE_PRECHECK';
    const passiveDenials:string[]=[];let passive=await readBookingPassiveStay(page,reason=>passiveDenials.push(reason+'_NO_INTERACTION'));
    if(v2&&!passive){const composite=await readBookingCompositeStay(page,input);if(!composite)throw Error('COMPOSITE_STAY_UNPROVED');stayBinding=composite.binding;passiveHeader=composite.header;displayedParty=composite.party;}
    if(!v2&&!passive&&passiveDenials.includes('PASSIVE_DATE_EXPLICIT_YEAR_MISSING_NO_INTERACTION')){
      captureStage='GUARDED_CALENDAR_DATE_PROOF';const calendar=await readBookingGuardedCalendarStay(page,guard,{checkin:input.checkin,checkout:input.checkout});
      if(calendar){passive=calendar;selectedCalendarEvidence=calendar.evidence;}
    }
    if(!v2&&!passive)problems.push(...passiveDenials);
    if((!v2&&!passive)||(passive&&(passive.stay.checkin!==input.checkin||passive.stay.checkout!==input.checkout))){problems.push('PASSIVE_STAY_HEADER_UNPROVEN_NO_INTERACTION');throw Error('PASSIVE_STAY_HEADER_UNPROVEN');}
    if(passive){passiveHeader=passive.header;displayedCheckin=passive.stay.checkin;displayedCheckout=passive.stay.checkout;displayedParty=passive.party;}
    if(v2&&passiveHeader){
      // Only the party control describes selected rooms. Availability text
      // elsewhere on the page may count unsold rooms instead.
      const visible=passiveHeader.partyText.normalize('NFKC');
      if(bookingSelectedQuotePartyConflict(visible)||[...visible.matchAll(/(\d+)\s*(?:部屋|室|rooms?\b)/giu)].some(m=>Number(m[1])!==1)){
        problems.push('VISIBLE_PARTY_CONFLICT_NO_INTERACTION');
        throw Error('VISIBLE_PARTY_CONFLICT');
      }
    }
    await requireClear();
    if(canonicalJson(await readBookingHeaderSnapshot(page))!==canonicalJson(passiveHeader))throw Error('PASSIVE_STAY_CHANGED_BEFORE_INFORMATION');
  }
  // Passive snapshots stay in memory. Discovery and fixed-product capture
  // must select the same rows, in the same order, across the network wait.
  const selectRates=async()=>{
    const rows=await page.locator('#hprt-table tr[data-block-id]').evaluateAll(es=>{
      const visible=es.filter(e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0),clipped=visible.slice(0,200),names=new Map<string,{name:string;text:string}>();
      for(const e of clipped){const a=e.querySelector('[id^="room_type_id_"]');if(a){const id=a.id.slice('room_type_id_'.length);names.set(id,{name:(a as HTMLElement).innerText.slice(0,4001),text:((a.closest('th') as HTMLElement|null)?.innerText??'').slice(0,4001)});}}
      // Keep this serialized browser callback self-contained: tsx injects a Node-only __name helper for named locals.
      return {overflow:visible.length>200,rows:clipped.map(e=>{const blockId=(e.getAttribute('data-block-id')??'').slice(0,200),id=blockId.split('_')[0]??'',room=names.get(id);
        const btn=e.querySelector('.hprt-table-cell-conditions button[aria-controls]');
        return {blockId,roomName:room?.name??'',roomText:room?.text??'',occupancyText:((e.querySelector('.hprt-table-cell-occupancy') as HTMLElement|null)?.innerText??'').slice(0,4001),priceText:((e.querySelector('.hprt-table-cell-price') as HTMLElement|null)?.innerText??'').slice(0,4001),conditionsText:((e.querySelector('.hprt-table-cell-conditions') as HTMLElement|null)?.innerText??'').slice(0,4001),
          priceRoleText:((e.querySelector('.hprt-table-cell-price .prco-wrapper') as HTMLElement|null)?.innerText??'').slice(0,4001),
          taxDetails:Array.from(e.querySelectorAll('.hprt-table-cell-price .hptr-taxinfo-block')).filter(t=>t.getBoundingClientRect().width>0&&t.getBoundingClientRect().height>0).slice(0,6).map(t=>{
            const label=((t.querySelector('.hptr-taxinfo-label') as HTMLElement|null)?.innerText??'').trim(),all=(t as HTMLElement).innerText.trim();
            return {label:label.slice(0,51),details:(all.startsWith(label)&&label!==''?all.slice(label.length).trim():'').slice(0,1001)};
          }),
          oneRoomOptionEnabled:Array.from(e.querySelectorAll('select option')).some(x=>(x as HTMLOptionElement).value==='1'&&!(x as HTMLOptionElement).disabled&&(x.closest('select') as HTMLSelectElement|null)?.disabled===false&&(x.closest('select')?.getBoundingClientRect().width??0)>0&&(x.closest('select')?.getBoundingClientRect().height??0)>0&&x.closest('select')?.getAttribute('aria-disabled')!=='true'&&!(x.closest('optgroup') as HTMLOptGroupElement|null)?.disabled),
          oneRoomOptionText:(Array.from(e.querySelectorAll('select option')).find(x=>(x as HTMLOptionElement).value==='1')?.textContent??'').slice(0,4001),policyControlId:btn?.getAttribute('aria-controls')?.slice(0,200)??null};})};
    });
    // Keep distinct room/rate products; explicit refundable and non-refundable rows remain separate.
    const discovered=detailed&&fixedProducts===undefined?rankBookingDiscoveryRows(rows.rows):rows.rows;
    const selected=discovered.filter(r=>(v2?bookingOpaqueRateId(r.blockId):/^\d+_\d+_2_0_0$/u.test(r.blockId))
      &&(input.propertySlug!==K27_T04_REFERENCE.ownSlug||r.blockId.startsWith(K27_T04_REFERENCE.bookingRoomId+'_'))
      &&(fixedProducts===undefined||fixedProducts.some(p=>v2?r.blockId.split('_')[0]===p.productId&&r.blockId.split('_')[1]===p.ratePlanId:r.blockId===`${p.productId}_${p.ratePlanId}_2_0_0`))).slice(0,maxProducts);
    return {overflow:rows.overflow,selected};
  };
  const materialIdentity=async(rates:Awaited<ReturnType<typeof selectRates>>)=>{
    const rows=[];
    for(const row of rates.selected){
      const fields=await readBookingMaterialRow(page,row.blockId,true);
      if(!fields.rowVisible)throw Error('SELECTED_ROW_NOT_VISIBLE');
      rows.push({blockId:row.blockId,fields});
    }
    return {overflow:rates.overflow,rows};
  };
  const changed=():never=>{
    problems.push('SELECTED_RATE_CHANGED_DURING_WAIT');
    throw Error('SELECTED_RATE_CHANGED_DURING_WAIT');
  };
  if(v2)captureStage='PASSIVE_RATE_PRECHECK';
  const beforeWait=v2?await materialIdentity(await selectRates()):null;
  if(v2)await requireClear();
  captureStage='INFORMATION_GUARD_ARM';
  const stopLoaded=documentProof?.stopLoadedFetches;
  if(detailed)await guard.armReadOnlyInformation(stopLoaded&&passiveHeader&&beforeWait?.rows.length&&!beforeWait.overflow?
   async(count,ready,end)=>{
    await requireClear();
    if(canonicalJson(await readBookingHeaderSnapshot(page))!==canonicalJson(passiveHeader)||
       canonicalJson(await materialIdentity(await selectRates()))!==canonicalJson(beforeWait))changed();
    await requireClear();
    return stopLoaded(count,ready,end);
   }:undefined);
  await requireClear();
  if(detailed&&passiveHeader&&canonicalJson(await readBookingHeaderSnapshot(page))!==canonicalJson(passiveHeader))throw Error('PASSIVE_STAY_CHANGED_DURING_INFORMATION_ARM');
  if(!detailed){
  captureStage='DATE_DETAILS';
  const dateButton=page.locator('#hp_availability_style_changes').getByTestId('searchbox-dates-container');
  let dateOpened=false;
  try{
    displayedParty=(await page.locator('#hp_availability_style_changes').getByRole('button',{name:/宿泊人数と部屋数/}).getAttribute('aria-label',{timeout:3000}))??'';
    if(await dateButton.getAttribute('aria-expanded',{timeout:3000})!=='false')throw Error('DATE_PANEL_ALREADY_OPEN');
    await requireClear();dateOpened=true;await dateButton.click({timeout:3000});await requireClear();
    const dates=await page.locator('[role="gridcell"][aria-selected="true"] [data-date]').evaluateAll(es=>es.filter(e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0).slice(0,4).map(e=>({date:e.getAttribute('data-date')?.slice(0,40)??null,label:(e.getAttribute('aria-label')??'').slice(0,300)})));
    const starts=dates.filter(d=>d.label.includes('チェックイン日')),ends=dates.filter(d=>d.label.includes('チェックアウト日'));
    if(starts.length===1)displayedCheckin=starts[0]!.date;if(ends.length===1)displayedCheckout=ends[0]!.date;
  }catch{problems.push('DISPLAYED_DATE_OR_PARTY_UNVERIFIED');}
  finally{if(dateOpened&&await guard.checkpoint()&&await dateButton.getAttribute('aria-expanded',{timeout:3000}).catch(()=>null)==='true')await dateButton.click({timeout:3000}).catch(()=>{problems.push('DATE_PANEL_CLOSE_FAILED');});}
  if(problems.includes('DATE_PANEL_CLOSE_FAILED')||problems.includes('DISPLAYED_DATE_OR_PARTY_UNVERIFIED'))throw Error('NO_RATE_INTERACTION_AFTER_PANEL_FAILURE');
  }
  await requireClear();
  captureStage='RATE_ROWS';
  if(detailed)guard.setInformationPhase('RATE_INFORMATION');
  const rates=await selectRates(),{selected}=rates;
  if(rates.overflow)problems.push('RATE_ROW_BUDGET_EXCEEDED');
  if(beforeWait){
    if(canonicalJson(await materialIdentity(rates))!==canonicalJson(beforeWait))changed();
    if(canonicalJson(await readBookingHeaderSnapshot(page))!==canonicalJson(passiveHeader))throw Error('PASSIVE_STAY_CHANGED_DURING_RATE_RECHECK');
    await requireClear();
  }
  const cells:BookingRateCell[]=[];
  const material=new Map<string,Awaited<ReturnType<typeof readBookingMaterialRow>>>(),policyDomHashes=new Map<string,string>(),headerBefore=passiveHeader;
  for(const [index,row] of selected.entries()){
    await requireClear();
    if(await page.locator('[role="dialog"]:visible').count()>0)throw Error('UNOWNED_INFORMATION_DIALOG_VISIBLE');
    if(detailed){const snapshot=await readBookingMaterialRow(page,row.blockId,v2);if(!snapshot.rowVisible)throw Error('SELECTED_ROW_NOT_VISIBLE');
      if(beforeWait&&canonicalJson(snapshot)!==canonicalJson(beforeWait.rows[index]!.fields))changed();
      material.set(row.blockId,snapshot);const {rowVisible,selectedValues,roomHref,roomControls,...fields}=snapshot;Object.assign(row,fields);}
    const rowProblems:string[]=[],problem=(reason:string)=>{(detailed?rowProblems:problems).push(reason);};
    captureStage='ROOM_TAX_DETAILS';
    const productFacts=detailed?await captureBookingProductFacts(page,guard,{blockId:row.blockId,roomName:scrubExcerpt(row.roomName,200)},v2):undefined;
    let policyText:string|null=null,policyContainerId:string|null=null,policyCapturedText:string|null=null,policyDomBefore='';
    let policyElement:import('playwright').ElementHandle<SVGElement|HTMLElement>|null=null,policyOwnedElement:import('playwright').ElementHandle<SVGElement|HTMLElement>|null=null;
    let policyDomRawSha256:string|undefined;
    const expectedControlId=`policyModal_${row.blockId}`;
    captureStage='POLICY_DETAILS';
    const button=page.locator(`#hprt-table tr[data-block-id="${row.blockId}"] button[aria-controls="${expectedControlId}"]`);
    // Booking also has a hidden TEMPLATE with this ID. Only the visible controlled
    // container containing this dialog is evidence; a globally named dialog is not.
    const owned=page.locator(`[id="${expectedControlId}"]:visible`),dialog=v2?page.locator(`[id="${expectedControlId}"][role="dialog"]:visible,[id="${expectedControlId}"]:visible [role="dialog"]:visible`):owned.getByRole('dialog',{name:'食事およびキャンセルポリシーと前払いポリシーに関する詳細',exact:true});
    let opened=false,identified=false;
    if(!v2&&await page.getByRole('dialog',{name:'食事およびキャンセルポリシーと前払いポリシーに関する詳細',exact:true}).isVisible())throw Error('POLICY_PANEL_ALREADY_OPEN');
    try{
      if(row.policyControlId!==expectedControlId)throw Error('POLICY_ID_INVALID');
      if(!v2&&await page.getByRole('dialog',{name:'食事およびキャンセルポリシーと前払いポリシーに関する詳細',exact:true}).isVisible())throw Error('POLICY_PANEL_ALREADY_OPEN');
      await requireClear();opened=true;await button.click({timeout:3000});await requireClear();
      await dialog.waitFor({state:'visible',timeout:3000});
      if(v2&&(await owned.count()!==1||await dialog.count()!==1))throw Error('POLICY_CONTAINER_NOT_UNIQUE');
      policyContainerId=await dialog.evaluate(e=>e.closest('[id^="policyModal_"]')?.id??null);
      if(policyContainerId!==expectedControlId)throw Error('POLICY_CONTAINER_MISMATCH');identified=true;
      if(detailed&&!v2)policyDomHashes.set(row.blockId,createHash('sha256').update(await dialog.textContent()??'').digest('hex'));
      if(v2){policyElement=await dialog.elementHandle();policyOwnedElement=await owned.elementHandle();if(!policyElement||!policyOwnedElement)problem('POLICY_SNAPSHOT_UNVERIFIED');policyDomBefore=await owned.textContent()??'';policyDomRawSha256=createHash('sha256').update(policyDomBefore).digest('hex');}
      const text=await dialog.innerText({timeout:3000});policyCapturedText=text;
      if(text.length>2400)problem('POLICY_TEXT_BUDGET_EXCEEDED');else policyText=scrubExcerpt(text,2400);
    }catch{problem('RATE_POLICY_UNVERIFIED');}
    finally{if(opened&&!identified&&await guard.checkpoint()&&!v2)throw Error('POLICY_INFORMATION_UNBOUND_STOP');if(opened&&identified&&await guard.checkpoint()){try{if(await dialog.isVisible()){if(v2&&policyElement){if(!await dialog.evaluate((el,prior)=>el===prior,policyElement))problem('POLICY_CONTAINER_CHANGED_DURING_INFORMATION');const repeated=await dialog.innerText({timeout:3000});if(policyCapturedText===null||bookingPolicyObservationKey(repeated)!==bookingPolicyObservationKey(policyCapturedText))problem('POLICY_TERMS_CHANGED_DURING_INFORMATION');}const close=dialog.getByRole('button',{name:v2?/^(?:閉じる|Close)$/u:'閉じる',exact:true});if(v2&&await close.count()!==1)throw Error('POLICY_CLOSE_NOT_UNIQUE');await close.click({timeout:3000});if(v2){await dialog.waitFor({state:'hidden',timeout:3000});if(await page.locator('[role="dialog"]:visible').count()!==0)throw Error('POLICY_PANEL_CLOSE_FAILED');if(policyOwnedElement){const retained=await policyOwnedElement.evaluate(el=>el.isConnected?el.textContent:null);if(retained!==null&&!/^(?:\s|閉じる|Close)*$/iu.test(retained)&&bookingPolicyObservationKey(retained)!==bookingPolicyObservationKey(policyDomBefore))problem('POLICY_TERMS_CHANGED_AFTER_INFORMATION');}}else if(await dialog.isVisible())throw Error('POLICY_PANEL_CLOSE_FAILED');}}catch{if(v2)guard.failInformationCleanup();throw Error('POLICY_PANEL_CLOSE_FAILED');}}}
    await requireClear();
    if(Object.values(row).some(v=>typeof v==='string'&&v.length>4000)){problems.push('RATE_CELL_TEXT_BUDGET_EXCEEDED');continue;}
    // Check before redaction and truncation. Retain only the reason on this
    // rate. A clipped restriction must not admit an otherwise plausible quote.
    if(v2)for(const reason of selectedTermProblems({...row,policyText:policyCapturedText}))problem(reason);
    cells.push({...row,...(policyDomRawSha256?{policyDomRawSha256}:{}),...(detailed?{productFacts:productFacts!,rowProblems}:{}),roomName:scrubExcerpt(row.roomName,200),roomText:scrubExcerpt(row.roomText,1600),occupancyText:scrubExcerpt(row.occupancyText,160),priceText:scrubExcerpt(row.priceText,1600),priceRoleText:scrubExcerpt(row.priceRoleText,1600),taxDetails:row.taxDetails.map(t=>({label:scrubExcerpt(t.label,51),details:scrubExcerpt(t.details,1001)})),conditionsText:scrubExcerpt(row.conditionsText,1600),oneRoomOptionText:scrubExcerpt(row.oneRoomOptionText,200),policyContainerId,policyText});
    if(problems.includes('POLICY_PANEL_CLOSE_FAILED')||v2&&opened&&!identified)break;
  }
  if(detailed){
    captureStage='MATERIAL_RECHECK';
    if(canonicalJson(await readBookingHeaderSnapshot(page))!==canonicalJson(headerBefore))throw Error('SERVED_TUPLE_OR_LOGIN_STATE_CHANGED');
    const finalUrl=new URL(page.url());if(finalUrl.origin!==served.origin||finalUrl.pathname!==served.pathname||['checkin','checkout','group_adults','group_children','no_rooms','selected_currency'].some(k=>finalUrl.searchParams.get(k)!==served.searchParams.get(k)))throw Error('SERVED_TUPLE_CHANGED_AFTER_INFORMATION');
    for(const cell of cells){if(canonicalJson(await readBookingMaterialRow(page,cell.blockId,v2))!==canonicalJson(material.get(cell.blockId))){if(v2)cell.rowProblems?.push('SELECTED_ROW_CHANGED_AFTER_INFORMATION');else throw Error('SELECTED_ROW_CHANGED_AFTER_INFORMATION');}
      const expectedHash=policyDomHashes.get(cell.blockId);if(expectedHash&&!v2){const dialog=v2?page.locator(`[id="policyModal_${cell.blockId}"][role="dialog"],[id="policyModal_${cell.blockId}"] [role="dialog"]`):page.locator(`[id="policyModal_${cell.blockId}"] [role="dialog"]`);if(await dialog.count()!==1||createHash('sha256').update(await dialog.textContent()??'').digest('hex')!==expectedHash){if(v2)cell.rowProblems?.push('POLICY_TERMS_CHANGED_AFTER_INFORMATION');else throw Error('POLICY_TERMS_CHANGED_AFTER_INFORMATION');}}
    }
  }
  if(v2&&await page.locator('[role="dialog"]:visible').count()!==0){guard.failInformationCleanup();throw Error('POLICY_PANEL_CLOSE_FAILED');}
  if(!cells.length)problems.push('NO_EXACT_RATE_CELL_CAPTURED');
  result=sealBookingRateCellCapture({schema:'ZMI_BOOKING_RATE_CELLS_V1',parserVersion:version,...adoption,...(stayBinding?{stayBinding}:{}),propertySlug:input.propertySlug,observedAt:input.observedAt,request,requestUrlMatches,displayedCheckin,displayedCheckout,displayedParty:scrubExcerpt(displayedParty,200),...(selectedCalendarEvidence?{selectedCalendarEvidence}:{}),cells,problems:[...new Set(problems)],blockReason:null,blockStateVerified:true});
  }
  }catch(error){if(detailed){problems.push('CAPTURE_STAGE_'+captureStage);if(v2)problems.push(error instanceof Error&&error.message==='POLICY_PANEL_CLOSE_FAILED'?'POLICY_CLOSE_UNVERIFIED':error instanceof Error&&error.name==='TimeoutError'?'DOM_OPERATION_TIMEOUT':error instanceof Error&&error.message.includes('strict mode violation')?'DOM_LOCATOR_AMBIGUOUS':'CAPTURE_OPERATION_UNVERIFIED');}result=empty('CAPTURE_UNVERIFIED');}
  finally{await guard.checkpoint();if(!externalGuard)guard.dispose();}
  const {captureSha256,channelZero,...unsigned}=result;
  if(guard.informationRequestRefused&&!v2)return sealBookingRateCellCapture({...unsigned,cells:[],problems:[...new Set([...result.problems,'UNEXPECTED_INFORMATION_REQUEST_REFUSED'])]});
  if(guard.reason!==null||!guard.stateVerified)return sealBookingRateCellCapture({...unsigned,cells:[],blockReason:guard.reason,blockStateVerified:guard.stateVerified,problems:[...new Set([...result.problems,'UI_BLOCKED_OR_UNVERIFIED'])]});
  if(v2&&guard.initialLoadHandoffVerified===true&&guard.initialLoadReadiness?.status==='QUIET_BEFORE_INFORMATION'){
    return sealBookingRateCellCapture({...result,loadSettlement:guard.initialLoadReadiness.loadedFetchTerminals??'NATURAL'});
  }
  return result;
}

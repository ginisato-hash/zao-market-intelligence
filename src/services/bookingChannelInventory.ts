import type {Page} from 'playwright';
import {createHash} from 'node:crypto';
import {canonicalJson} from './marketEvidenceSidecar';
import {bookingServedTuple,bookingVisiblePartyV2,parseExplicitBookingStayLabels,usesFreshAnonymousBookingContext} from './bookingProductObservability';
import type {BookingRateCellCapture} from './bookingRateCellEvidence';

type Stay={propertySlug:string;checkin:string;checkout:string};
export type ChannelZero={
 schema:'BOOKING_CHANNEL_ZERO_V1'; notice:string;dateLabel:string;party:string;servedTupleSha256:string;
 scope:'OTA_SEARCH_ONLY';physicalInventory:null;reason:'NOT_OFFERED_ON_CHANNEL';
};
const clean=(v:string)=>v.normalize('NFKC').replace(/\s+/gu,' ').trim();
const partyText=(v:string)=>clean(v).replace(/^宿泊人数の変更[。:]?\s*/u,'');
const day=String.raw`\d{4}年\d{1,2}月\d{1,2}日(?:\s*\([日月火水木金土](?:曜日)?\))?`;
const noticePattern=new RegExp('現在当サイトでは、\\s*('+day+'\\s*[〜~–—-]\\s*'+day+')\\s*の間にご提供できるこの宿泊施設の空室がありません。','gu');
const impossible=/連泊限定|最低(?:宿泊|泊数)|\d+泊以上(?:の|から|で)|チェックイン不可|予約(?:の)?受付(?:を)?停止|販売停止|休館|閉館|臨時休業|予約開始前|宿泊人数を変更|minimum stay|closed for arrival/iu;

// No hotel-wide inference. Only the dated, property-scoped availability notice
// counts. Generic "unavailable", an empty table or an individual sold-out plan
// supplies no observation. Never retain the full body, URL or recommendations.
export function parseBookingChannelZero(text:string,dateLabel:string,party:string,stay:Stay,servedTupleSha256:string|null):ChannelZero|null{
 if(!servedTupleSha256||!bookingVisiblePartyV2(partyText(party))||!/^.{1,180}$/u.test(clean(dateLabel))||
    Date.parse(stay.checkout)-Date.parse(stay.checkin)!==86400000)return null;
 const body=clean(text),hits=[...body.matchAll(noticePattern)];
 if(hits.length!==1||impossible.test(body)||!/\d{1,2}月\d{1,2}日|\d{4}-\d\d-\d\d/u.test(dateLabel))return null;
 const match=hits[0]!,dates=parseExplicitBookingStayLabels(clean(dateLabel),match[1]!);
 if(!dates||dates.checkin!==stay.checkin||dates.checkout!==stay.checkout)return null;
 return {schema:'BOOKING_CHANNEL_ZERO_V1',notice:match[0],dateLabel:clean(dateLabel),party:partyText(party),servedTupleSha256,
  scope:'OTA_SEARCH_ONLY',physicalInventory:null,reason:'NOT_OFFERED_ON_CHANNEL'};
}
export async function readBookingChannelZero(page:Page,stay:Stay):Promise<ChannelZero|null>{
 const tuple=bookingServedTuple(page.url(),stay.propertySlug,stay.checkin,stay.checkout);
 if(!tuple||!usesFreshAnonymousBookingContext(page)||await page.locator('#hprt-table tr[data-block-id]').count())return null;
 // Locate the actual hotel's availability section. Never inspect a different
 // hotel's status in recommendation cards, or infer a result from no rows.
 const notice=page.getByText(/現在当サイトでは、.*この宿泊施設の空室がありません。/su).filter({visible:true});
 if(await notice.count()!==1)return null;
 const body=await notice.evaluate(e=>{
  if(!e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})||e.closest('[aria-hidden="true"],[hidden]')||
     e.getBoundingClientRect().height<=0)return null;
  const headings=Array.from(document.querySelectorAll('h1,h2,h3,h4,[role="heading"]')).filter(el=>
   el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&!el.closest('[aria-hidden="true"],[hidden]')&&
   el.getBoundingClientRect().height>0&&Boolean(el.compareDocumentPosition(e)&Node.DOCUMENT_POSITION_FOLLOWING));
  const body=document.body.innerText,at=body.indexOf('現在当サイトでは、'),start=body.lastIndexOf('空室状況',at);
  const related=/選択した日程で予約可能な類似施設|他の宿泊施設|おすすめの宿泊施設|その他の宿泊施設/u;
  if(at<0||start<0||related.test(body.slice(start,at))||
    !e.closest('#hp_availability_style_changes,#availability')&&
    !(headings.at(-1)?.textContent?.trim()==='空室状況'))return null;
  const scope=body.slice(start).split(related)[0]!;
  if(scope.length>8000||!scope.includes('この宿泊施設の空室がありません。'))return null;
  return scope;
 },undefined,{timeout:1500});
 if(!body)return null;
 const dates=page.getByTestId('searchbox-dates-container').filter({visible:true});
 const parties=page.getByRole('button',{name:/宿泊人数と部屋数|宿泊人数の変更/u}).or(page.getByTestId('occupancy-config')).filter({visible:true});
 const read=async(el:typeof dates)=>{
  const count=await el.count();if(count<1||count>3)return [];
  const values=[];
  for(let i=0;i<count;i++){
   const field=el.nth(i);
   if(!await field.evaluate(e=>e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&e.closest('[hidden],[aria-hidden="true"],[aria-expanded="true"]')===null))return [];
   const text=clean(await field.innerText({timeout:1000})),aria=clean(await field.getAttribute('aria-label',{timeout:1000})??'');
   if(!text||text.length>180||aria.length>180)return [];
   values.push({text,aria});
  }
  return values;
 };
 const ds=await read(dates),ps=await read(parties);
 if(!ds.length||!ps.length||ps.some(p=>!bookingVisiblePartyV2(partyText(p.text))||
    p.aria&&!['宿泊人数の変更','宿泊人数と部屋数'].includes(p.aria)&&!bookingVisiblePartyV2(partyText(p.aria))))return null;
 const z=parseBookingChannelZero(body,ds[0]!.text,ps[0]!.text,stay,tuple);
 if(!z||ds.some(d=>!parseBookingChannelZero(body,d.text,z.party,stay,tuple)||
    d.aria&&!['日付を選択','日付','Dates'].includes(d.aria)&&!parseBookingChannelZero(body,d.aria,z.party,stay,tuple)))return null;
 return z;
}
export function verifiedBookingChannelZero(cap:BookingRateCellCapture):boolean{
 const {captureSha256,...raw}=cap,z=cap.channelZero,r=cap.request;
 if(!z||cap.schema!=='ZMI_BOOKING_RATE_CELLS_V1'||!cap.loadSettlement||cap.parserVersion!=='booking-rate-cell-v5'||cap.cells.length||cap.problems.length||!cap.requestUrlMatches||
   cap.blockReason!==null||!cap.blockStateVerified||r.adults!==2||r.children!==0||r.rooms!==1||r.currency!=='JPY'||
   cap.displayedCheckin!==r.checkin||cap.displayedCheckout!==r.checkout||cap.displayedParty!==z.party||
   !/^[a-z0-9-]{1,160}$/u.test(cap.propertySlug)||createHash('sha256').update(canonicalJson(raw)).digest('hex')!==captureSha256)return false;
 const tuple=bookingServedTuple('https://www.booking.com/hotel/jp/'+cap.propertySlug+'.ja.html?checkin='+r.checkin+'&checkout='+r.checkout+'&group_adults=2&group_children=0&no_rooms=1&selected_currency=JPY',cap.propertySlug,r.checkin,r.checkout);
 const rebuilt=parseBookingChannelZero(z.notice,z.dateLabel,z.party,{...r,propertySlug:cap.propertySlug},tuple);
 return !!rebuilt&&canonicalJson(rebuilt)===canonicalJson(z);
}

import type {Page} from 'playwright';
import {createHash} from 'node:crypto';
import {canonicalJson} from './marketEvidenceSidecar';
import {explicitDateField,readBookingDateFields,bookingServedTuple,bookingVisiblePartyV2,parseExplicitBookingStayLabels,usesFreshAnonymousBookingContext} from './bookingProductObservability';
import type {BookingRateCellCapture} from './bookingRateCellEvidence';

type Stay={propertySlug:string;checkin:string;checkout:string};
export type ChannelZero={
 schema:'BOOKING_CHANNEL_ZERO_V1'; notice:string;dateLabel:string;party:string;servedTupleSha256:string;
 review:{kind:'AVAILABILITY_ADJACENT_ALERTS_V1';scopeSha256:string;alertCount:number};
 scope:'OTA_SEARCH_ONLY';physicalInventory:null;reason:'NOT_OFFERED_ON_CHANNEL';
};
const clean=(v:string)=>v.normalize('NFKC').replace(/\s+/gu,' ').trim();
const partyText=(v:string)=>clean(v).replace(/^宿泊人数の変更[。:]?\s*/u,'');
const day=String.raw`\d{4}年\d{1,2}月\d{1,2}日(?:\s*\([日月火水木金土](?:曜日)?\))?`;
const noticePattern=new RegExp('現在当サイトでは、\\s*('+day+'\\s*[〜~–—-]\\s*'+day+')\\s*の間にご提供できるこの宿泊施設の空室がありません。','gu');
// Check availability text before a quote can become evidence of channel
// pressure. Unknown search failures, occupancy and stay restrictions do not
// indicate scarcity. Strip presentation padding, including zero-width spaces.
const compact=(v:string)=>clean(v).replace(/[\s\u200b-\u200f\u2060\ufeff]/gu,'');
const contraindication=[
 /(?:少なくとも|最低でも|最短で|少なくて(?:も)?|最小)[0-9一二三四五六七八九十]+(?:連)?泊|[0-9一二三四五六七八九十]+(?:連)?泊(?:以上)?(?:の|での)?(?:ご?(?:滞在|宿泊|利用|宿泊予約|予約))?(?:が|を|は)(?:必須|必要|要件|条件)/u,
 // The query terms themselves (2 guests / 1 room / 1 night) are not
 // restrictions. Reject a limit on party size or length of stay, including
 // compact notices with no explicit "minimum" or "occupancy" header.
 /(?:[0-9一二三四五六七八九十]+(?:(?:人|名)様?|連?泊)|お一人様?|ひとり|シングルユース|日帰り)(?:での|で|の)?(?:ご?(?:利用|宿泊|予約|滞在))?(?:のみ|だけ|に限|に限定|限り|専用|限定)/u,
 /(?:(?:[0-9]+|one|two|three|four)[-‐]?(?:night|guest|person|adult)s?|singleoccupancy)(?:stays?|bookings?|reservations?)?only/iu,
 /(?:[0-9一二三四五六七八九十]+(?:人|名)様?|お一人様?|ひとり|シングルユース|日帰り)(?:での|で|の|に|からの|までの)?(?:ご?(?:利用|予約|宿泊)(?:は|が|を)?)?(?:専用|限定|のみ(?:可|です|とな)|まで|迄|から|以上|以下|以外|不可|できません|出来ません|お断り|受け付けて|承れません|いただけません)|(?:[0-9一二三四五六七八九十]+(?:人|名)様?)からの(?:ご?利用|予約)|(?:最大(?:宿泊)?人数|定員|最低利用人数|最少人数|[1一]室(?:あたり|当たり))(?:は|が|:)?(?:大人)?[0-9一二三四五六七八九十]+(?:名|人)/u,
 /[0-9一二三四五六七八九十]+(?:連)?泊(?:のみ|だけ)?(?:での|で|の|は|が)?(?:ご?(?:利用|宿泊|予約|滞在)(?:は|が|を)?)?(?:受付)?(?:不可|禁止|制限|できません|出来ません|お断り|お受け|承れません|対象外|いただけません)/u,
 /single(?:use|occupancy)only|(?:maximum|minimum|max|min)\.?(?:room)?(?:occupancy|guests?)?[:=]?(?:of)?[0-9]+(?:people|guests?|adults?|persons?)|(?:one|1)[-‐]?night(?:stays?|bookings?)?(?:are|is)?(?:not(?:allowed|permitted|available)|unavailable)|restrictedto[0-9]+(?:guests?|adults?)/iu,
 /(?:最低|最短)(?:でも|で|は|ご利用は)?(?:[0-9一二三四五六七八九十]+連?泊)|(?:販売|予約|受付|宿泊)(?:対象)?期間外|(?:予約|販売|受付)(?:が|を|は)?(?:始まっていません|しておりません|いたしておりません|を行っておりません|できません|できない|承れません|承っておりません)|(?:ご利用|ご宿泊|お泊まり|ご予約)(?:を|は|が)?(?:いただけません|頂けません|承れません|承ることができません)|(?:予約|販売)(?:の)?受付(?:は|が|を)?(?:終了|開始前|休止|停止|しておりません)/u,
 /連泊(?:限定|のみ|が必要|以上|プラン)|最低(?:宿泊|泊数|滞在|[0-9一二三四五六七八九十]+連?泊)|(?:[0-9一二三四五六七八九十]+泊)(?:以上|から|限定|が必要|より)|最短(?:滞在|宿泊|\d+泊)|\d+連泊|(?:宿泊|滞在|連泊|宿泊日)数(?:を変更|の制限|が短)/u,
 /(?:チェック(?:イン|アウト)|到着|出発)(?:は|が|の)?(?:不可|制限|でき|出来)|(?:チェックイン|入館|到着)(?:時刻|時間)(?:を過ぎ|が過ぎ)/u,
 /売り?止[めま]?|販売(?:を|の|が)?(?:休止|停止|終了|中止|開始前|制限|一時|準備|していません)|未発売|未販売|発売前|(?:販売|予約|受付|ご予約)(?:の)?開始(?:予定|日|まで)|(?:予約|販売)(?:の|受付|の受付)?(?:を|が|は)?(?:受け付けていません|受け付けておりません|一時|停止|休止|中止|受付前|開始前|終了|締切|締め切)|受付(?:を|が|は)?(?:停止|終了|中止|休止|開始前)|休館|閉館|臨時休業|休業中/u,
 /(?:人数|定員|ご利用条件|宿泊条件|検索条件|ご指定の条件|宿泊要件|年齢制限|お子様の年齢)(?:が|を|に|では|の|を満た|に一致|に合|でご利用|で予約|でご予約)?(?:を?変更して|変更する必要|異な|多すぎ|超え|満た|制限|適合|不足|上限|合[うわ]|一致|ご?予約でき|ご?利用でき)|宿泊人数を変更|条件.{0,15}(?:該当|一致|合う|合致|適合|見つかり|満たし|変更して)|定員(?:超過|オーバー)/u,
 /(?:エラー|障害|不具合|アクセス拒否|タイムアウト|問題が発生|時間をおいて|もう一度お試し|再読み込み|読み込めません|取得できません|検索できません|通信失敗|表示できません)|(?:取得|表示|検索|通信|読み込み|ロード)(?:に|が)?(?:失敗|できず|できな|中断)/u,
 /minimum(?:lengthof)?stay|atleast\d+nights?|closedfor(?:arrival|departure)|(?:sales?|booking)(?:closed|suspended)|occupancy(?:limit|exceeded)|(?:load|search|network|request)(?:error|failed)|anerroroccurred|tryagainlater|unabletoload/iu,
];
// Apply the selected party rule to the requested two guests. A denied
// range excludes guests inside it. An allowed range excludes those outside.
// Match only the adjacent words, so a cancellation or a discount for a
// different party does not become a prohibition on the selected stay.
export function excludesBookingPair(value:string){
 const label=value.normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/gu,'')
  .replace(/(?<=[\d一二三四五六七八九十])\s+(?=[\d一二三四五六七八九十])/gu,'。');
 // Only supply the omitted guest unit in an explicit party field.
 // Keep the operator and its polarity for the shared checks below.
 const raw=label.replace(/\s/gu,'');
 // The selected party has no children. A labelled child count is a
 // separate dimension, not an adult limit or a child-policy sentence.
 let compact='',cursor=0;
 for(const field of raw.matchAll(/(?:お?子(?:供|ども|様|さま)|幼児|乳児)(?:の?人数|の?数)(?:[:=]|は)/gu)){
  const start=field.index!+field[0].length;
  const zero=/^(?:0|零|ゼロ)(?:(?:人|名)様?)?(?=$|[、。・,;|/()](?!\d)|大人|お?子|幼児|乳児|部屋数|客室数)/u.exec(raw.slice(start));
  if(!zero)return true;
  compact+=raw.slice(cursor,field.index)+'。';
  cursor=start+zero[0].length;
 }
 compact+=raw.slice(cursor);
 const countField=/人数(?:[:=]|は(?=[大\d一二三四五六七八九十]))(?:大人)?/gu;
 const valueOfCount=/^(?:\d{1,4}|[一二三四五六七八九十]{1,4})(?:(?:(?:名|人)様?|persons?|adults?|guests?|people|pax)?(?:[-~〜–—−]|から)(?:\d{1,4}|[一二三四五六七八九十]{1,4}))?(?![\d一二三四五六七八九十])/iu;
 let s='',offset=0;
 for(const field of compact.matchAll(countField)){
  const start=field.index!+field[0].length,token=valueOfCount.exec(compact.slice(start));
  if(!token)return true;
  const end=start+token[0].length;
  const unit=/^(?:persons?|adults?|guests?|people|pax)(?![a-z])/iu.exec(compact.slice(end));
  const next=end+(unit?.[0].length??0);
  if(/^(?:[-~〜–—−a-z]|[.,、・／/+&]\d)/iu.test(compact.slice(next)))return true;
  s+=compact.slice(offset,start)+token[0].replace(/persons?|adults?|guests?|people|pax/iu,'名');
  if(unit||!/^(?:人(?!数)|名)/u.test(compact.slice(end)))s+='名';
  offset=next;
 }
 s+=compact.slice(offset);
 // Only the ordering against two matters. Multi-character kanji counts exceed two.
 const compare=(v:string)=>/^\d+$/u.test(v)?Math.sign(Number(v)-2):v==='一'?-1:v==='二'?0:1;
 const denied=/^(?:の?(?:場合|方|お客様|お客さま)|での|で|の)?(?:は|が|を|も)?[、,:]?(?:ご?(?:宿泊|予約|利用|滞在|受付)(?:は|を|が|も)?[、,:]?)?(?:不可|禁止|できません|出来ません|お断り|受付不可|お受け(?:できません|しておりません)|承れません|いただけません|対象外)/u;
 const limited=/^(?:の?(?:場合|方|お客様)|での|で|の)?(?:ご?(?:宿泊|予約|利用|滞在))?(?:に限|限り|限定|だけ|のみ|専用)/u;
 const discount=/^(?:の|は|が|で|なら|の場合は?|でのご?(?:利用|宿泊|予約)で)?(?:\d{1,3}%)?(?:割引|オフ|お得)/u;
 const ranges=/(?<![\d一二三四五六七八九十])(\d{1,4}|[一二三四五六七八九十]{1,4})(?:(?:名|人)様?)?(?:[-~〜–—−]|から)(\d{1,4}|[一二三四五六七八九十]{1,4})(?:(?:名|人)様?(?:まで)?|guests?|persons?|adults?)/giu;
 for(const m of s.matchAll(ranges)){
  const includesPair=compare(m[1]!)<=0&&compare(m[2]!)>=0;
  const rest=s.slice(m.index!+m[0].length);
  if(/^(?:未満|以上|以下|を超える|以外)/u.test(rest))return true;
  if(denied.test(rest)?includesPair:!includesPair&&!discount.test(rest))return true;
 }
 // Never re-interpret the upper endpoint as a separate exact party limit.
 const text=s.replace(ranges,'。');
 const bounds=/(?<![\d一二三四五六七八九十])(\d{1,4}|[一二三四五六七八九十]{1,4})(?:人|名)様?(未満|に満たない|に満たず|より少ない|以上|から|以下|まで|迄|以外|を超える|より多い|より)?/gu;
 for(const m of text.matchAll(bounds)){
  const order=compare(m[1]!),op=m[2],rest=text.slice(m.index!+m[0].length);
  const minimum=op==='以上'||op==='から'||op==='より';
  const maximum=op==='以下'||op==='まで'||op==='迄';
  const inside=op==='未満'||op==='に満たない'||op==='に満たず'||op==='より少ない'?order>0:
   minimum?order<=0:maximum?order>=0:op==='以外'?order!==0:
   op==='を超える'||op==='より多い'?order<0:order===0;
  if(denied.test(rest)){if(inside)return true;continue;}
  if(!inside&&limited.test(rest))return true;
  if(discount.test(rest))continue;
  if(!inside&&(minimum||maximum))return true;
  const prefix=text.slice(0,m.index).slice(-24);
  if(!op&&order!==0&&/人数(?:[:=]|は)(?:大人)?$/u.test(prefix)&&
    !/(?:最大|上限|最小|最低|最少|定員|少なくとも)(?:宿泊|利用|収容|催行|予約)?人数(?:[:=]|は)(?:大人)?$/u.test(prefix))return true;
  if(order>0&&/(?:最低|最少|最小|少なくとも)(?:(?:利用|宿泊|催行|予約)?人数)?(?:は|[:=])?(?:大人)?$/u.test(prefix))return true;
  if(order<0&&/(?:(?:定員|最大|上限)(?:(?:宿泊|利用|収容)?人数)?|宿泊可能人数)(?:が|は|[:=])?(?:大人)?$/u.test(prefix))return true;
  if(!op&&order!==0&&/^(?:用(?:プラン|の料金|客室|です)|(?:での|の|で)?(?:ご?(?:利用|宿泊|予約)(?:時|の場合)?)?(?:の)?(?:料金|価格|金額)|(?:ご?利用|宿泊)時|分|(?:あたり|当たり))/u.test(rest))return true;
 }
 if(/シングルユース|single[- ]?occupancyonly|(?:price|rate)per(?:person|guest|adult)|(?:1|one)(?:guest|person|adult)only/iu.test(text))return true;
 if(/(?:minimum|min\.?|atleast)(?:occupancy|partysize|guests?)?(?:of|:|is)?(?:[3-9]|\d{2,}|three|four)(?:guests?|people|adults?|persons?)|(?:(?:maximum|max\.?)(?:occupancy|partysize)|sleeps)(?:of|:|is)?(?:1(?!\d)|one)|(?:maximum|max\.?)(?:of|:|is)?(?:1|one)(?:guest|person|adult)/iu.test(text))return true;
 if(/(?:for|pricefor|ratefor)(?:one|three|four|1|[3-9]|\d{2,})(?:persons?|people|guests?|adults?)/iu.test(text))return true;
 return /(?:fewerthan|lessthan|under)(?:[3-9]|\d{2,}|three|four)(?:guests?|adults?|persons?|people)(?:are|is)?not(?:allowed|accepted|permitted)|(?<!\d)(?:[3-9]|\d{2,}|three|four)(?:guests?|people|adults?|persons?)minimum/iu.test(text);
}
// A closed offer or an incompatible search does not establish market scarcity.
// Ignore only the clause about an ancillary service, keeping adjacent text.
export function bookingSalesRestricted(value:string,selectedRate=true){
 const s=value.normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/gu,'')
  .replace(/(?<=\d)\s+(?=\d)/gu,'。').replace(/\s/gu,'')
  .replace(/(?:レストラン|売店|駐車場|大浴場|貸切風呂)(?:の|は|が)?(?:定休日|休業日?|予約不可)|(?:無料)?キャンセル(?:の)?受付(?:は)?終了|(?:休業日|定休日)(?:なし|はありません)|(?:販売停止|休館|休業)中?ではありません/gu,'。')
  // Party-specific denials are checked by excludesBookingPair. Only
  // remove that exact predicate, never a following independent closure.
  .replace(/(?:\d{1,4}|[一二三四五六七八九十]{1,4})(?:人|名)様?(?:以下|以上|未満|まで|以外)?(?:の|での|で)?(?:は|が)?ご?予約(?:は|が)?(?:不可|できません|出来ません|承れません)/gu,'。');
 const closed=/休[館業]|閉館|定休日|売り?止め|(?:販売|(?:ご)?予約|受付|申込)(?:の?受付)?(?:は|が|を|の|が既に)?(?:休止|停止|終了|中止|売り?切れ|締め?切|不可|対象外|開始前|期間外|期限切れ|できません|出来ません|承れません|受け付けていません)|(?:検索|宿泊|利用)条件(?:が|を|に)(?:一致しません|合いません|満たしません)/u;
 const unavailable=/売り?切れ|満室|(?:空き|空室|空き部屋|空き客室)(?:は|が)?(?:ありません|なし|ございません)|予約受付前|予約終了/iu;
 const english=/temporarilyclosed|closedfor(?:reservations?|bookings?|arrival|departure)|(?:sales?|bookings?|reservations?)(?:are|is)?(?:closed|suspended)|soldout|noavailability|(?:room|rate|property|offer)(?:is)?(?:unavailable|nolongeravailable|notavailable)/iu;
 const zero=/(?:在庫|残り|残室|空室|空き(?:客室|部屋)|予約可能な客室)(?:数)?(?:は|が|:|=)?(?:0+(?!\d)|ゼロ|零|なし|無し)|(?<![0-9])0+rooms?(?:left|available)/iu;
 return closed.test(s)||english.test(s)||unavailable.test(s)||(selectedRate&&zero.test(s));
}
const restricted=(v:string)=>{const s=compact(v);return excludesBookingPair(v)||bookingSalesRestricted(clean(v).replace(noticePattern,'。'),false)||contraindication.some(pattern=>pattern.test(s));};
const screening='AVAILABILITY_ADJACENT_ALERTS_V1' as const;
// Positive inventory counters can be the only evidence of a simultaneous
// offer when the selectable rate table has not yet appeared.
const positiveCounter=/(?:残室|空室|空き(?:部屋|客室)|残り(?:部屋|客室)|(?:ご?予約|販売)可能(?:な)?(?:部屋|客室|室))数[はが:=]{0,2}(?:残り|あと)?(?:わずか|僅か|0*[1-9]\d*|[一二三四五六七八九十]+(?:室|部屋))/u;
const offers=(v:string)=>positiveCounter.test(compact(v))||/(?:空室|空き(?:部屋)?)(?:が|は|:)?(?:(?:あり|有り)(?!ません|得ません)|[1-9]\d*(?:室|部屋))|残(?:り|室)(?:は|が|:)?(?:わずか|僅か|あと|[1-9]\d*)|あと[1-9]\d*(?:室|部屋)|(?:今すぐ|この(?:部屋|客室)を)予約|[1-9]\d*(?:室|部屋)(?:空いて|ご?予約可能)|予約可能な(?:お部屋|客室)|only[1-9]\d*(?:rooms?|left)|rooms?available/iu.test(compact(v));

// A search narrowed to one room or rate cannot establish availability across
// this OTA. Accept the query constructed by buildBookingRenderedDomUrl only.
function zeroTuple(url:string,stay:Stay){
 const tuple=bookingServedTuple(url,stay.propertySlug,stay.checkin,stay.checkout);
 if(!tuple)return null;
 const u=new URL(url),langs=u.searchParams.getAll('lang');
 if(u.origin!=='https://www.booking.com'||u.username||u.password||u.hash||
    langs.length>1||langs.some(v=>v!=='ja')||u.searchParams.size!==6+langs.length)return null;
 return tuple;
}

// No hotel-wide inference. Only the dated, property-scoped availability notice
// counts. Generic "unavailable", an empty table or an individual sold-out plan
// supplies no observation. Never retain the full body, URL or recommendations.
export function parseBookingChannelZero(text:string,dateLabel:string,party:string,stay:Stay,servedTupleSha256:string|null):Omit<ChannelZero,'review'>|null{
 if(!servedTupleSha256||!bookingVisiblePartyV2(partyText(party))||!/^.{1,180}$/u.test(clean(dateLabel))||
    Date.parse(stay.checkout)-Date.parse(stay.checkin)!==86400000)return null;
 const body=clean(text),hits=[...body.matchAll(noticePattern)];
 if(hits.length!==1||restricted(body)||offers(body)||!/\d{1,2}月\d{1,2}日|\d{4}-\d\d-\d\d/u.test(dateLabel))return null;
 const match=hits[0]!,dates=parseExplicitBookingStayLabels(clean(dateLabel),match[1]!);
 if(!dates||dates.checkin!==stay.checkin||dates.checkout!==stay.checkout)return null;
 return {schema:'BOOKING_CHANNEL_ZERO_V1',notice:match[0],dateLabel:clean(dateLabel),party:partyText(party),servedTupleSha256,
  scope:'OTA_SEARCH_ONLY',physicalInventory:null,reason:'NOT_OFFERED_ON_CHANNEL'};
}
export async function readBookingChannelZero(page:Page,stay:Stay):Promise<ChannelZero|null>{
 const startUrl=page.url(),tuple=zeroTuple(startUrl,stay);
 if(!tuple||!usesFreshAnonymousBookingContext(page)||await page.locator('#hprt-table tr[data-block-id]').count())return null;
 // Locate the actual hotel's availability section. Never inspect a different
 // hotel's status in recommendation cards, or infer a result from no rows.
 const notice=page.getByText(/現在当サイトでは、.*この宿泊施設の空室がありません。/su).filter({visible:true});
 if(await notice.count()!==1)return null;
 const roomControls='#hprt-table [data-block-id],select[name^="nr_rooms_"],[data-testid="room-quantity-select"],[data-testid="availability-table"] [data-room-id]';
 const visible=await notice.evaluate((e,selectors)=>{
  // Inline page callbacks only. The production tsx transform wraps named
  // local functions with a Node helper that is not defined in the page.
  const visibility={checkOpacity:true,checkVisibilityCSS:true},hidden='[aria-hidden="true"],[hidden]';
  if(!(e instanceof HTMLElement)||!e.checkVisibility(visibility)||e.closest(hidden)||
   e.getBoundingClientRect().height<=0||e.getBoundingClientRect().width<=0)return null;
  const content=e.innerText,body=document.body.innerText,at=body.indexOf('現在当サイトでは、');
  // A hidden duplicate or a different hotel's notice must not supply the dates.
  if(!content||content.length>2048||at<0||body.indexOf('現在当サイトでは、',at+1)!==-1||
    !body.includes(content)||[...e.querySelectorAll('*')].some(x=>(!x.checkVisibility(visibility)||x.closest(hidden))&&x.textContent?.trim()))return null;
  for(let node:Element|null=e;node;node=node.parentElement){
   const style=getComputedStyle(node);
   if(style.opacity==='0'||style.visibility==='hidden'||style.display==='none'||node.matches('[aria-hidden="true"],[hidden]'))return null;
  }
  const headings=Array.from(document.querySelectorAll('h1,h2,h3,h4,[role="heading"]')).filter(el=>
   el.checkVisibility(visibility)&&!el.closest(hidden)&&el.getBoundingClientRect().height>0&&Boolean(el.compareDocumentPosition(e)&Node.DOCUMENT_POSITION_FOLLOWING));
  const section=[...document.querySelectorAll('#hp_availability_style_changes,#availability')].find(node=>node.contains(e));
  const start=body.lastIndexOf('空室状況',at),related=/選択した日程で予約可能な類似施設|他の宿泊施設|おすすめの宿泊施設|その他の宿泊施設|近くの宿泊施設/u;
  if(start<0||related.test(body.slice(start,at))||!section&&headings.at(-1)?.textContent?.trim()!=='空室状況'||
    e.closest('[data-testid="property-card"],[data-testid="recommendations"],[aria-busy="true"]'))return null;
  const scope=body.slice(start).split(related)[0]!;
  if(scope.length>8000||!scope.includes(content))return null;
  // A picker can sit alongside a nested notice or in a separate panel.
  // aria-hidden alone does not make a visible purchase control disappear.
  if([...document.querySelectorAll(selectors)].some(el=>el.checkVisibility(visibility)))return null;
  const warnings=[...document.querySelectorAll<HTMLElement>('[role="alert"],[aria-live="assertive"],[data-testid*="error"],[data-testid*="restriction"],[aria-invalid="true"]')].filter(el=>el.checkVisibility(visibility)&&!el.closest(hidden));
  if(warnings.length>24||warnings.some(w=>w.getAttribute('aria-invalid')==='true'||
   /error|restriction/iu.test(w.getAttribute('data-testid')??'')||!w.innerText.trim()||w.innerText.length>2000))return null;
  const adjacent=body.slice(Math.max(0,start-1800),start);
  // Inspect the surrounding availability panel and visible error messages in
  // RAM only, including messages outside the clipped hotel section.
  const panel=section instanceof HTMLElement?section.innerText.split(related)[0]!:'';
  if(panel.length>16000||panel&&!panel.includes(content))return null;
  return {content,scope,adjacent,panel,alerts:warnings.map(w=>w.innerText)};
 },roomControls,{timeout:1500});
 if(!visible||[visible.scope,visible.adjacent,visible.panel,...visible.alerts].some(restricted))return null;
 const {content:body,scope,panel,alerts}=visible;
 if([scope,visible.adjacent,panel,...alerts].some(offers))return null;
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
 // The notice and parent can agree even when a typed check-in field
 // still belongs to a previous search. Do not infer a year by DOM order.
 const typed=[];
 for(let i=0;i<ds.length;i++){
  const container=dates.nth(i);
  const fields=await readBookingDateFields(container);
  if(fields.some(f=>f.count>0)&&
    (!explicitDateField(fields[0]!,'start',stay.checkin)||!explicitDateField(fields[1]!,'end',stay.checkout)))return null;
  const title=clean(await container.getAttribute('title',{timeout:1000})??'');
  if(title&&!['日付を選択','日付','Dates'].includes(title)&&!parseBookingChannelZero(body,title,ps[0]?.text??'',stay,tuple))return null;
  if(await container.locator('time[datetime]:visible').count()!==fields.reduce((sum,f)=>sum+f.times.length,0))return null;
  typed.push({fields,title});
 }
 if(!ds.length||!ps.length||ps.some(p=>!bookingVisiblePartyV2(partyText(p.text))||
    p.aria&&!['宿泊人数の変更','宿泊人数と部屋数'].includes(p.aria)&&!bookingVisiblePartyV2(partyText(p.aria))))return null;
 const z=parseBookingChannelZero(body,ds[0]!.text,ps[0]!.text,stay,tuple);
 // Also catch late controls and open shadow trees after inspecting the search fields.
 if(await page.locator(roomControls).filter({visible:true}).count())return null;
 if(!z||page.url()!==startUrl||ds.some(d=>!parseBookingChannelZero(body,d.text,z.party,stay,tuple)||
    d.aria&&!['日付を選択','日付','Dates'].includes(d.aria)&&!parseBookingChannelZero(body,d.aria,z.party,stay,tuple)))return null;
 const scopeSha256=createHash('sha256').update(canonicalJson({scope:clean(scope),alerts:alerts.map(clean),typed,adjacent:clean(visible.adjacent),panel:clean(panel)})).digest('hex');
 return {...z,review:{kind:screening,scopeSha256,alertCount:alerts.length}};
}
export function verifiedBookingChannelZero(cap:BookingRateCellCapture):boolean{
 const {captureSha256,...raw}=cap,z=cap.channelZero,r=cap.request;
 if(!z||cap.schema!=='ZMI_BOOKING_RATE_CELLS_V1'||!cap.loadSettlement||cap.parserVersion!=='booking-rate-cell-v5'||cap.cells.length||cap.problems.length||!cap.requestUrlMatches||
   cap.blockReason!==null||!cap.blockStateVerified||r.adults!==2||r.children!==0||r.rooms!==1||r.currency!=='JPY'||
   cap.displayedCheckin!==r.checkin||cap.displayedCheckout!==r.checkout||cap.displayedParty!==z.party||
   !/^[a-z0-9-]{1,160}$/u.test(cap.propertySlug)||createHash('sha256').update(canonicalJson(raw)).digest('hex')!==captureSha256)return false;
 const tuple=bookingServedTuple('https://www.booking.com/hotel/jp/'+cap.propertySlug+'.ja.html?checkin='+r.checkin+'&checkout='+r.checkout+'&group_adults=2&group_children=0&no_rooms=1&selected_currency=JPY',cap.propertySlug,r.checkin,r.checkout);
 const rebuilt=parseBookingChannelZero(z.notice,z.dateLabel,z.party,{...r,propertySlug:cap.propertySlug},tuple);
 const review=z.review;
 if(review?.kind!==screening||!Number.isInteger(review.alertCount)||review.alertCount<0||review.alertCount>24||
    typeof review.scopeSha256!=='string'||!/^[0-9a-f]{64}$/u.test(review.scopeSha256))return false;
 return !!rebuilt&&canonicalJson({...rebuilt,review:{kind:screening,scopeSha256:review.scopeSha256,alertCount:review.alertCount}})===canonicalJson(z);
}

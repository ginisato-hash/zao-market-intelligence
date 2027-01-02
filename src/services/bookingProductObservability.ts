// Observational facts only. No price authority, browser navigation, reservation selection or authentication.
import type {Browser,BrowserContext,Page,Locator} from 'playwright';
import {scrubExcerpt,canonicalJson} from './marketEvidenceSidecar';
import {createHash} from 'node:crypto';
export const bookingOpaqueRateId=(id:string)=>/^\d{1,20}_\d{1,20}_\d{1,20}_\d{1,20}_\d{1,20}$/u.test(id);
export function bookingSelectedQuotePartyConflict(text:string){
 const n=text.normalize('NFKC'),different=(re:RegExp,want:number)=>[...n.matchAll(re)].some(m=>!/(?:up to|max(?:imum)?(?: occupancy)?|capacity|sleeps|定員|最大宿泊人数|最大収容人数)\s*[:：]?\s*$/iu.test(n.slice(0,m.index))&&Number(m[1])!==want);
 return different(/大人\s*[:：]?\s*(\d+)\s*(?:名|人)/gu,2)||different(/(?:子供|子ども|子様|お子様|お子さま)\s*[:：]?\s*(\d+)\s*(?:名|人)/gu,0)
  ||different(/\b(\d+)\s*adults?\b/giu,2)||different(/\badults?\s*:\s*(\d+)\b/giu,2)
  ||different(/\b(\d+)\s*(?:children|child)\b/giu,0)||different(/\b(?:children|child)\s*:\s*(\d+)\b/giu,0)
  ||different(/\b(?:for|price for)\s+(\d+)\s*rooms?\b/giu,1)||different(/\brooms?\s*:\s*(\d+)\b/giu,1)||different(/(?:客室数|部屋数)\s*[:：]\s*(\d+)/gu,1);
}
export function bookingTaxInclusiveLabelV2(text:string){return /税[・、と]手数料込|税込み?|すべての税金と料金が含まれ|tax(?:es)? (?:and |& )?(?:fees|charges) included/iu.test(text.normalize('NFKC'));}
export const BOOKING_ADOPTION_V2='BOOKING_2P_ADOPTION_V2' as const;
export const BOOKING_ADOPTION_V2_DIGEST=createHash('sha256').update('TD6545859658+TD6545970990:calendar-difference-no-literal-night-or-weekday;opaque-rate-tokens-selected-visible-party;controlled-policy-dom-close;policy-visible-snapshot-and-normal-closed-dom-teardown;preclose-known-request-drain;explicit-primary-role-separate-fee;explicit-partial-cancel-noshow-full-booking-payment-series;2adults/0children/1room/1night/JPY;composite-stay;capacity-auxiliary;selected-total;anonymous-selected-public;abort-verified-row-scope;semantic-conditions;matched-anchor-weight').digest('hex');
import type {BookingUiBlockGuard} from './bookingUiBlockGuard';
const anonymousContexts=new WeakSet<BrowserContext>();
export async function createAnonymousBookingCaptureContext(browser:Browser,userAgent:string){
 if(!userAgent||userAgent.length>700)throw Error('BOOKING_CONTEXT_OPTIONS');
 const context=await browser.newContext({userAgent,locale:'ja-JP',serviceWorkers:'block'});anonymousContexts.add(context);return context;
}
export function bookingInformationTextSafe(text:string,max:number):boolean{
 if(typeof text!=='string'||text.length>max)return false;const s=text.normalize('NFKC'),phone=s.replace(/[()\s\u2010-\u2015\u2212\u30fc-]/gu,'');
 return !/https?:\/\/|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\b(?:password|bearer|api[_ -]?key|(?:access|refresh)[_ -]?token|token|cookie)\b|パスワード|認証情報|住所|電話/iu.test(s)
  &&!/(?:^|[^0-9])(?:0\d{9,10}|\+?81\d{9,12}|\+\d{9,15})(?:$|[^0-9])/u.test(phone);
}
async function visibleInformationText(panel:Locator):Promise<string>{
 return panel.evaluate(e=>{
  const walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT),parts:string[]=[];let node:Node|null;
  while((node=walker.nextNode())!==null){const p=node.parentElement;if(!p||p.closest('button,input,select,script,style,template,[aria-hidden="true"]')||p.getBoundingClientRect().width===0||p.getBoundingClientRect().height===0)continue;
   parts.push(node.textContent??'');if(parts.join('\n').length>4500)throw Error('INFORMATION_TEXT_BUDGET');
  }
  return parts.join('\n');
 });
}
function capacityInformationText(text:string):string{
 const lines=text.normalize('NFKC').split(/[。;；\n]/u).map(s=>s.trim()).filter(Boolean),out:string[]=[];
 for(let i=0;i<lines.length;i++){let s=lines[i]!;if(/^(?:最大宿泊人数|最大収容人数|最大大人人数|大人の定員|大人定員|定員|Maximum adults|Maximum occupancy)\s*[:：]?$/iu.test(s)&&/^\d{1,2}\s*(?:名|人)?$/u.test(lines[i+1]??''))s+=lines[++i]!;
  if(/最大(?:宿泊|収容|大人)|大人(?:の)?定員|定員|maximum (?:adult|occup)/iu.test(s))out.push(s);
 }
 return out.join('\n');
}
export interface BookingProductFacts {
 schema:'BOOKING_SELECTED_PRODUCT_FACTS_V1'|'BOOKING_SELECTED_PRODUCT_FACTS_V2';blockId:string;
 anonymousPublicContext:{freshUnauthenticatedContext:true;signedOutControlVisible:boolean;selectedRowPublicChecked?:true}|null;
 passiveMaximumAdults?:number|null;
 roomCapacity:{controlId:string;containerId:string;roomId:string;roomName:string;maximumAdults:number;explicitText:string}|null;
 taxTotal:{controlId:string;containerId:string;explicitText:string}|null;
}
export function explicitMaximumAdults(text:string):number|null{
 const xs=text.normalize('NFKC').split(/[。;；\n]/u).map(s=>s.trim()).filter(s=>/最大(?:宿泊|収容|大人)|大人(?:の)?定員|定員|maximum (?:adult|occup)/iu.test(s));
 const matches=xs.map(s=>/^(?:(?:最大宿泊人数|最大収容人数|最大大人人数|大人の定員|大人定員|定員)\s*[:：]?\s*(\d{1,2})\s*(?:名|人)|Maximum (?:adults|occupancy)\s*:\s*(\d{1,2}))$/iu.exec(s));
 if(!xs.length||matches.some(x=>!x))return null;const v=[...new Set(matches.map(x=>Number(x![1]??x![2])))];return v.length===1&&v[0]!>0&&v[0]!<=30?v[0]!:null;
}
export function roomKindFromName(name:string):'DOUBLE'|'TWIN'|null{
 const n=name.normalize('NFKC');if(/suite|family|triple|スイート|スィート|ファミリー|トリプル/iu.test(n))return null;
 const twin=/twin|ツイン/iu.test(n),double=/double|ダブル/iu.test(n);return twin!==double?twin?'TWIN':'DOUBLE':null;
}
/** Discovery ranks evidence quality, never a lower price. A fixed accepted product is selected elsewhere without replacement. */
export function rankBookingDiscoveryRows<T extends {blockId:string;roomName:string;priceText:string;conditionsText:string;oneRoomOptionText:string}>(rows:readonly T[]):T[]{
 const score=(r:T)=>[
  /suite|family|triple|スイート|スィート|ファミリー|トリプル|シングルルーム|\bsingle room\b/iu.test(r.roomName.normalize('NFKC'))?1:0,
  /ログインして|Genius|会員限定|提携会社|パートナー[・\s-]*オファー|partner[\s-]+offer|クーポン|1泊2食|[朝夕]食[付き込]+|(?:朝食|夕食|食事)(?:は|が)?(?:宿泊)?料金に含まれ(?:ます|ています|る)/iu.test((r.priceText+' '+r.conditionsText).normalize('NFKC'))?1:0,
  roomKindFromName(r.roomName)!==null?0:1,/税・手数料込/u.test(r.priceText)?0:1,
  /^1\s*[（(]/u.test(r.oneRoomOptionText.trim())?0:1,/返金不可|non.refundable/iu.test(r.conditionsText)?0:1];
 return rows.map((r,i)=>({r,i,s:score(r)})).sort((a,b)=>{for(let i=0;i<a.s.length;i++)if(a.s[i]!==b.s[i])return a.s[i]!-b.s[i]!;return a.i-b.i;}).map(x=>x.r);
}
const token=(s:string|null):s is string=>typeof s==='string'&&/^[-A-Za-z0-9_:]{1,160}$/u.test(s);
/** Additional information controls only; unsupported markup stays UNKNOWN rather than using party/bed count. */
export async function captureBookingProductFacts(page:Page,guard:BookingUiBlockGuard,row:{blockId:string;roomName:string},v2=false):Promise<BookingProductFacts>{
 const out:BookingProductFacts={schema:'BOOKING_SELECTED_PRODUCT_FACTS_V1',blockId:row.blockId,anonymousPublicContext:null,roomCapacity:null,taxTotal:null};
 if(!anonymousContexts.has(page.context())||!(v2?bookingOpaqueRateId(row.blockId):/^\d+_\d+_2_0_0$/u.test(row.blockId)))return out;
 await guard.requireClear();
 if(v2){
  const material=await readBookingMaterialRow(page,row.blockId,v2);
  if(!material.rowVisible||material.selectedValues.some(v=>v!=='0'))throw Error('PASSIVE_PRODUCT_ROW_UNVERIFIED');
  out.schema='BOOKING_SELECTED_PRODUCT_FACTS_V2';
  const maxima=[...(material.roomText+'。'+material.occupancyText).normalize('NFKC').matchAll(/(?:最大宿泊人数|最大収容人数|大人の定員|定員)\s*[:：]?\s*(?:大人\s*)?(\d{1,2})\s*名/gu)].map(m=>Number(m[1]));
  const known=[...new Set(maxima)];out.passiveMaximumAdults=known.includes(1)?1:known.length===1?known[0]!:null;
  if(material.priceText.trim()&&material.priceRoleText.trim()&&!/Genius|会員限定|ログイン(?:が必要|して)|member.only|sign.in.to/iu.test(material.priceText+' '+material.conditionsText))out.anonymousPublicContext={freshUnauthenticatedContext:true,signedOutControlVisible:false,selectedRowPublicChecked:true};
  return out; // Capacity and redundant tax modals are not mandatory v2 evidence.
 }
 const signedOut=page.locator('header [data-testid="header-sign-in-button"],header a').filter({hasText:/^(?:ログイン|Sign in)$/u});
 if(await signedOut.count()===1&&await signedOut.isVisible().catch(()=>false))out.anonymousPublicContext={freshUnauthenticatedContext:true,signedOutControlVisible:true};
 const roomId=row.blockId.split('_')[0]!,anchor=page.locator(`[id="room_type_id_${roomId}"]`);
 if(await anchor.count()===1){
  const controls=await anchor.getAttribute('aria-controls'),href=await anchor.getAttribute('href'),id=href===`#RD${roomId}`&&(controls===null||controls===`RD${roomId}`)?`RD${roomId}`:null;
  if(id){const container=page.locator(`[id="${id}"]:visible`);if(await container.count()!==0)throw Error('ROOM_PANEL_ALREADY_OPEN');let opened=false,identified=false;
   try{
    await guard.requireClear();opened=true;await anchor.click({timeout:2000});await guard.requireClear();await container.waitFor({state:'visible',timeout:2000});identified=true;
    const text=await visibleInformationText(container);if(!bookingInformationTextSafe(text,4000)||!text.normalize('NFKC').replace(/\s+/gu,' ').includes(row.roomName.normalize('NFKC').replace(/\s+/gu,' ')))throw Error('ROOM_FACTS_SCOPE');
    const explicitText=capacityInformationText(text),maximumAdults=explicitMaximumAdults(explicitText);
    if(explicitText.length<=300&&maximumAdults!==null)out.roomCapacity={controlId:id,containerId:id,roomId,roomName:row.roomName,maximumAdults,explicitText};
   }catch{/* Missing or ambiguous room details remain unknown. */}
   finally{if(opened&&!identified&&await guard.checkpoint())throw Error('ROOM_INFORMATION_UNBOUND_STOP');
    if(opened&&await guard.checkpoint()&&await container.isVisible()){
    const close=container.getByRole('button',{name:/^(?:閉じる|Close)$/u});if(await close.count()!==1){out.roomCapacity=null;throw Error('ROOM_PANEL_CLOSE_UNVERIFIED');}await close.click({timeout:2000});await guard.requireClear();if(await container.isVisible()){out.roomCapacity=null;throw Error('ROOM_PANEL_CLOSE_UNVERIFIED');}
   }}
  }
 }
 await guard.requireClear();
 const taxButtons=page.locator(`#hprt-table tr[data-block-id="${row.blockId}"] .hprt-table-cell-price button[aria-controls]`).filter({hasText:/税|手数料|Taxes|fees/iu});
 if(await taxButtons.count()===1){const id=await taxButtons.getAttribute('aria-controls');if(token(id)){
  const panel=page.locator(`[id="${id}"]:visible`);if(await panel.count()!==0)throw Error('TAX_PANEL_ALREADY_OPEN');let opened=false,identified=false;
  try{await guard.requireClear();opened=true;await taxButtons.click({timeout:2000});await guard.requireClear();await panel.waitFor({state:'visible',timeout:2000});identified=true;
   const text=(await visibleInformationText(panel)).trim();if(!bookingInformationTextSafe(text,1000))throw Error('TAX_TEXT_BUDGET_OR_SENSITIVE');out.taxTotal={controlId:id,containerId:id,explicitText:scrubExcerpt(text,1000)};
  }catch{/* A row label never implies all mandatory charges. */}
  finally{if(opened&&!identified&&await guard.checkpoint())throw Error('TAX_INFORMATION_UNBOUND_STOP');
   if(opened&&await guard.checkpoint()&&await panel.isVisible()){
   const close=panel.getByRole('button',{name:/^(?:閉じる|Close)$/u});if(await close.count()!==1){out.taxTotal=null;throw Error('TAX_PANEL_CLOSE_UNVERIFIED');}await close.click({timeout:2000});await guard.requireClear();if(await panel.isVisible()){out.taxTotal=null;throw Error('TAX_PANEL_CLOSE_UNVERIFIED');}
  }}
 }}
 return out;
}
export function usesFreshAnonymousBookingContext(page:Page):boolean{return typeof page.context==='function'&&anonymousContexts.has(page.context());}
/** Sealed v4 row evidence only. It cannot reinterpret or enrich a historical v2/v3 capture. */
export function readBookingProductFacts(cap:{parserVersion:string},cell:{blockId:string;roomName:string;productFacts?:BookingProductFacts},derived:{tupleAndProductBound:boolean;memberConditional:boolean;currentDisplayedJpy:number|null}){
 const no={maximumAdults:null as number|null,roomCapacityProved:false,publicPriceProved:false,allMandatoryText:null as string|null};
 if(cap.parserVersion==='booking-rate-cell-v5'){
  const f=cell.productFacts;
  if(!f||f.schema!=='BOOKING_SELECTED_PRODUCT_FACTS_V2'||f.blockId!==cell.blockId)return no;
  const n=f.passiveMaximumAdults;
  return {maximumAdults:typeof n==='number'&&Number.isSafeInteger(n)&&n>=1&&n<=30?n:null,roomCapacityProved:typeof n==='number',
   publicPriceProved:f.anonymousPublicContext?.freshUnauthenticatedContext===true&&f.anonymousPublicContext.selectedRowPublicChecked===true&&!derived.memberConditional&&derived.currentDisplayedJpy!==null,allMandatoryText:null};
 }
 if(cap.parserVersion!=='booking-rate-cell-v4')return no;
 const f=cell.productFacts;if(!f||f.schema!=='BOOKING_SELECTED_PRODUCT_FACTS_V1'||f.blockId!==cell.blockId)return no;
 const r=f.roomCapacity,roomId=cell.blockId.split('_')[0];
 const roomOk=!!r&&typeof r.explicitText==='string'&&bookingInformationTextSafe(r.explicitText,300)&&r.controlId===`RD${roomId}`&&r.containerId===r.controlId&&r.roomId===roomId&&r.roomName===cell.roomName&&explicitMaximumAdults(r.explicitText)===r.maximumAdults;
 const a=f.anonymousPublicContext,publicOk=a?.freshUnauthenticatedContext===true&&a.signedOutControlVisible===true&&derived.tupleAndProductBound&&!derived.memberConditional&&derived.currentDisplayedJpy!==null;
 const t=f.taxTotal,taxOk=!!t&&token(t.controlId)&&t.containerId===t.controlId&&typeof t.explicitText==='string'&&bookingInformationTextSafe(t.explicitText,1000);
 return {maximumAdults:roomOk?r!.maximumAdults:null,roomCapacityProved:roomOk,publicPriceProved:publicOk,allMandatoryText:taxOk?t!.explicitText:null};
}
export async function readBookingMaterialRow(page:Page,blockId:string,v2=false){
 if(!(v2?bookingOpaqueRateId(blockId):/^\d+_\d+_2_0_0$/u.test(blockId)))throw Error('MATERIAL_ROW_ID');
 const row=page.locator(`#hprt-table tr[data-block-id="${blockId}"]`);if(await row.count()!==1)throw Error('MATERIAL_ROW_NOT_UNIQUE');
 return row.evaluate((e,{id,v2})=>{
  const anchors=Array.from(document.querySelectorAll('[id="room_type_id_'+id+'"]')).filter(a=>a.getBoundingClientRect().width>0&&a.getBoundingClientRect().height>0);
  if(anchors.length!==1)throw Error('MATERIAL_ROOM_ID_NOT_UNIQUE');const anchor=anchors[0] as HTMLElement;
  // Only a visible price inside this rate row can support the selected quantity.
  // Inline browser callbacks avoid Node-only helpers when serialized by tsx.
  const roles=Array.from(e.querySelectorAll<HTMLElement>('.hprt-table-cell-price .prco-wrapper,[data-testid="price-and-discounted-price"]')).filter(node=>node.getBoundingClientRect().width>0&&node.getBoundingClientRect().height>0&&
    node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&!node.closest('[aria-hidden="true"],[hidden]'));
  const distinct=roles.filter(r=>r.closest('tr')===e&&!roles.some(p=>p!==r&&p.contains(r)));
  const conflicts=roles.some(r=>r.closest('tr')!==e||roles.some(p=>p!==r&&p.contains(r)&&p.innerText.trim()!==r.innerText.trim()));
  const role=!conflicts&&distinct.length===1?distinct[0]:undefined;
  const legacy=e.querySelector<HTMLElement>('.hprt-table-cell-price');
  const price=role?.closest<HTMLElement>('.hprt-table-cell-price,td')??role;
  const selects=Array.from(e.querySelectorAll('select')).filter(node=>node.closest('tr')===e&&node.getBoundingClientRect().width>0&&node.getBoundingClientRect().height>0&&
    node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&!node.closest('[aria-hidden="true"],[hidden]'));
  const quantities=Array.from(e.querySelectorAll('select'));
  // A truncated prefix could omit the sole visible control after hidden
  // placeholders and conceal a non-zero selection. Keep the bound explicit.
  if(v2&&quantities.length>6)throw Error('QUANTITY_CONTROL_OVERFLOW');
  const one=selects.length===1?Array.from(selects[0]!.options).filter(o=>o.value==='1'):[];
  const option=one.length===1?one[0]:undefined;
  const enabled=!!option&&!option.disabled&&!option.closest('optgroup')?.disabled&&
    !selects[0]!.matches(':disabled')&&!option.closest('[hidden],[aria-disabled="true"],[aria-hidden="true"]');
  return {rowVisible:e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0,
   roomName:anchor.innerText.slice(0,4001),roomText:((anchor.closest('th') as HTMLElement|null)?.innerText??'').slice(0,4001),occupancyText:((e.querySelector('.hprt-table-cell-occupancy') as HTMLElement|null)?.innerText??'').slice(0,4001),
   priceText:((v2?price:legacy)?.innerText??'').slice(0,4001),priceRoleText:((v2?role:legacy?.querySelector<HTMLElement>('.prco-wrapper'))?.innerText??'').slice(0,4001),
   conditionsText:((e.querySelector('.hprt-table-cell-conditions') as HTMLElement|null)?.innerText??'').slice(0,4001),
   taxDetails:Array.from(e.querySelectorAll('.hprt-table-cell-price .hptr-taxinfo-block')).filter(t=>t.getBoundingClientRect().width>0&&t.getBoundingClientRect().height>0).slice(0,6).map(t=>{const label=((t.querySelector('.hptr-taxinfo-label') as HTMLElement|null)?.innerText??'').trim(),all=(t as HTMLElement).innerText.trim();return {label:label.slice(0,51),details:(all.startsWith(label)&&label!==''?all.slice(label.length).trim():'').slice(0,1001)};}),
   oneRoomOptionText:v2?(option?.textContent??'').slice(0,4001):(Array.from(e.querySelectorAll('select option')).find(x=>(x as HTMLOptionElement).value==='1')?.textContent??'').slice(0,4001),
   oneRoomOptionEnabled:v2?enabled:Array.from(e.querySelectorAll('select option')).some(x=>(x as HTMLOptionElement).value==='1'&&!(x as HTMLOptionElement).disabled&&(x.closest('select') as HTMLSelectElement|null)?.disabled===false&&(x.closest('select')?.getBoundingClientRect().width??0)>0&&(x.closest('select')?.getBoundingClientRect().height??0)>0&&x.closest('select')?.getAttribute('aria-disabled')!=='true'&&!(x.closest('optgroup') as HTMLOptGroupElement|null)?.disabled),
   selectedValues:quantities.slice(0,6).map(x=>x.value),policyControlId:e.querySelector('.hprt-table-cell-conditions button[aria-controls]')?.getAttribute('aria-controls')??null,
   roomHref:anchor.getAttribute('href'),roomControls:anchor.getAttribute('aria-controls')};
 },{id:blockId.split('_')[0]!,v2});
}
export async function readBookingDateFields(date:Locator){
 const dateFields=[];
 for(const id of ['date-display-field-start','date-display-field-end']as const){const f=date.getByTestId(id),count=await f.count(),visible=count===1&&await f.isVisible()&&await f.evaluate(e=>e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&e.closest('[aria-hidden="true"], [hidden]')===null);
  const times=visible?await f.evaluate(e=>[e,...e.querySelectorAll('time[datetime]')].filter(t=>t.matches('time[datetime]')&&t.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&t.getBoundingClientRect().width>0&&t.getBoundingClientRect().height>0&&t.closest('[aria-hidden="true"], [hidden]')===null).slice(0,3).map(t=>({value:t.getAttribute('datetime')?.slice(0,41)??'',text:(t as HTMLElement).innerText.slice(0,181)}))):[];
  dateFields.push({id,count,visible,text:visible?(await f.innerText({timeout:2000})).slice(0,181):'',aria:visible?(await f.getAttribute('aria-label'))?.slice(0,181)??null:null,
   title:visible?(await f.getAttribute('title'))?.slice(0,181)??null:null,times,unapprovedEmbeddedState:visible?await f.evaluate(e=>e.hasAttribute('data-date')||e.querySelector('input,select,[data-date]')!==null):true});
 }
 return dateFields;
}
export async function readBookingHeaderSnapshot(page:Page){
 const date=page.locator('#hp_availability_style_changes').getByTestId('searchbox-dates-container'),party=page.locator('#hp_availability_style_changes').getByRole('button',{name:/宿泊人数と部屋数/}),login=page.locator('header [data-testid="header-sign-in-button"],header a').filter({hasText:/^(?:ログイン|Sign in)$/u});
 const dateCount=await date.count(),partyCount=await party.count();if(dateCount!==1||partyCount!==1)throw Error('HEADER_CONTROL_NOT_UNIQUE');
 const dateFields=await readBookingDateFields(date);
 return {dateCount,partyCount,dateVisible:await date.isVisible(),partyVisible:await party.isVisible(),dateText:await date.innerText({timeout:2000}),dateAria:await date.getAttribute('aria-label'),expanded:await date.getAttribute('aria-expanded'),party:await party.getAttribute('aria-label'),partyText:await party.innerText({timeout:2000}),signedOutControlVisible:await login.count()===1&&await login.isVisible(),dateFields};
}

// Only an explicitly year-bearing visible-control label proves the year. Never
// fill it from the request URL, today's date or a month/day-only label.
function dateLabelParts(raw:string){
 const normalized=raw.normalize('NFKC').trim().replace(/^日付を選択\s+/u,'').replace(/\s+/gu,' ').replace(/日([日月火水木金土])曜日/gu,'日($1)');
 const s=normalized.startsWith('チェックイン')?normalized.replace(/、\s*(?=チェックアウト)/u,' — '):normalized;
 const jp=/^(?:チェックイン(?:日)?\s*[:：]?\s*)?(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日(?:\s*\(([日月火水木金土])(?:曜日)?\))?\s*(?:[–—〜~−-]|から)\s*(?:チェックアウト(?:日)?\s*[:：]?\s*)?(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日(?:\s*\(([日月火水木金土])(?:曜日)?\))?$/u.exec(s);
 if(jp)return [{y:jp[1]?Number(jp[1]):null,m:Number(jp[2]),d:Number(jp[3]),w:jp[4]??null},{y:jp[5]?Number(jp[5]):null,m:Number(jp[6]),d:Number(jp[7]),w:jp[8]??null}];
 const iso=/^(\d{4})-(\d{2})-(\d{2})\s*(?:[–—〜~]| - )\s*(\d{4})-(\d{2})-(\d{2})$/u.exec(s);
 return iso?[{y:Number(iso[1]),m:Number(iso[2]),d:Number(iso[3]),w:null},{y:Number(iso[4]),m:Number(iso[5]),d:Number(iso[6]),w:null}]:null;
}
export function parseExplicitBookingStayLabels(dateText:string,dateAria:string|null):{checkin:string;checkout:string}|null{
 const labels=[dateText,dateAria??''];if(labels.some(s=>!bookingInformationTextSafe(s,180)))return null;
 const parsed=labels.map(dateLabelParts),full=parsed.filter((p):p is NonNullable<typeof p>=>p!==null&&p.every(d=>d.y!==null));
 if(!full.length)return null;
 const strings=full[0]!.map(d=>`${d.y}-${String(d.m).padStart(2,'0')}-${String(d.d).padStart(2,'0')}`);
 if(strings.some(s=>!/^\d{4}-\d{2}-\d{2}$/u.test(s)||!Number.isFinite(Date.parse(s+'T00:00:00Z'))||new Date(s+'T00:00:00Z').toISOString().slice(0,10)!==s)||Date.parse(strings[1]!)-Date.parse(strings[0]!)!==86400000)return null;
 for(let i=0;i<labels.length;i++){
  const parts=parsed[i];if(!parts){if(!['','Dates','日付','日付を選択'].includes(labels[i]!.normalize('NFKC').trim()))return null;continue;}
  for(let j=0;j<2;j++){const d=parts[j]!,actual=new Date(strings[j]+'T00:00:00Z');
   if(d.y!==null&&d.y!==actual.getUTCFullYear()||d.m!==actual.getUTCMonth()+1||d.d!==actual.getUTCDate()||d.w!==null&&d.w!=='日月火水木金土'[actual.getUTCDay()])return null;
  }
 }
 return {checkin:strings[0]!,checkout:strings[1]!};
}
type VisibleBookingDateField={id:string;count:number;visible:boolean;text:string;aria:string|null;title?:string|null;times?:readonly {value:string;text:string}[]};
export function explicitDateField(field:VisibleBookingDateField,role:'start'|'end',fromRange?:string){
 const times=field.times??[];
 if(times.length>1||times.some(t=>typeof t.value!=='string'||!/^\d{4}-\d{2}-\d{2}$/u.test(t.value)))return null;
 // A semantic time must be a unique visible descendant of this exact typed
 // start/end field. Hidden state, generic data-date and calendar candidates are
 // never assigned a role from their DOM order.
 const labels=[field.text,field.aria??'',field.title??'',...times.flatMap(t=>[t.value,t.text])];if(field.id!==`date-display-field-${role}`||field.count!==1||!field.visible||labels.some(s=>!bookingInformationTextSafe(s,180)))return null;
 const prefix=role==='start'?'チェックイン':'チェックアウト';
 const parse=(raw:string)=>{const s=raw.normalize('NFKC').trim().replace(/\s+/gu,' ').replace(/日([日月火水木金土])曜日/gu,'日($1)');
  const jp=new RegExp('^(?:'+prefix+'(?:日)?\\s*[:：]?\\s*)?(?:(\\d{4})年)?(\\d{1,2})月(\\d{1,2})日(?:\\s*\\(([日月火水木金土])(?:曜日)?\\))?$','u').exec(s);
  if(jp)return {y:jp[1]?Number(jp[1]):null,m:Number(jp[2]),d:Number(jp[3]),w:jp[4]??null};
  const iso=/^(\d{4})-(\d{2})-(\d{2})$/u.exec(s);return iso?{y:Number(iso[1]),m:Number(iso[2]),d:Number(iso[3]),w:null}:null;
 };
 const parsed=labels.map(parse),full=parsed.find(p=>p?.y!==null&&p!==null);if(!full&&!fromRange||!parsed.some(p=>p!==null))return null;
 const value=fromRange??`${full!.y}-${String(full!.m).padStart(2,'0')}-${String(full!.d).padStart(2,'0')}`,at=new Date(value+'T00:00:00Z');
 if(!/^\d{4}-\d{2}-\d{2}$/u.test(value)||!Number.isFinite(at.getTime())||at.toISOString().slice(0,10)!==value)return null;
 for(let i=0;i<labels.length;i++){const p=parsed[i];if(!p){if(!['',prefix,prefix+'日'].includes(labels[i]!.normalize('NFKC').trim()))return null;continue;}
  if(p.y!==null&&p.y!==at.getUTCFullYear()||p.m!==at.getUTCMonth()+1||p.d!==at.getUTCDate()||p.w!==null&&p.w!=='日月火水木金土'[at.getUTCDay()])return null;
 }
 return value;
}
/** Both unique visible typed descendants must explicitly prove their own year.
 * Outer labels still have to agree. No request/current-year/hidden-state fallback.
 */
export function parseExplicitBookingDateFields(dateText:string,dateAria:string|null,fields:readonly VisibleBookingDateField[]){
 if(fields.length!==2)return null;
 const start=explicitDateField(fields[0]!,'start'),end=explicitDateField(fields[1]!,'end');if(!start||!end)return null;
 const range=start+' — '+end,a=parseExplicitBookingStayLabels(dateText,range),b=parseExplicitBookingStayLabels(dateAria??'',range);
 return a&&b&&a.checkin===start&&a.checkout===end&&b.checkin===start&&b.checkout===end?a:null;
}
export interface BookingStayBindingV2 {
 schema:'BOOKING_STAY_BINDING_V2';yearSource:'REQUEST_TUPLE_FINAL_SERVED_URL_AND_VISIBLE_CALENDAR_LABELS';
 checkin:string;checkout:string;visibleDateText:string;visibleDateAria:string|null;visibleParty:string;
 servedTupleSha256:string;headerBeforeSha256:string;headerAfterSha256:string;conditionsUnchanged:true;oneNightBasis:'CONFIRMED_CALENDAR_DATE_DIFFERENCE';
}
const headerHash=(x:unknown)=>createHash('sha256').update(canonicalJson(x)).digest('hex');
export function bookingQuoteHasNightConflict(text:string){const n=text.normalize('NFKC');return /(?<!\d)(?:[2-9]|\d{2,})\s*泊(?!につき|当たり|あたり)/u.test(n);}
export function bookingVisiblePartyV2(text:string){return /^(?:宿泊人数と部屋数[。:]?\s*(?:選択済みの内容[:]?\s*)?)?大人\s*2名\s*(?:[·・,、]\s*)?(?:子供\s*0名\s*(?:[·・,、]\s*)?)?1部屋[。.]?$/u.test(text.normalize('NFKC').trim().replace(/\s+/gu,' '));}
export function bookingOneNightQuoteText(text:string){const n=text.normalize('NFKC');return /(?<![\d/／])1\s*泊(?!につき|当たり|あたり)/u.test(n)&&!/(?<!\d)(?:[2-9]|\d{2,})\s*泊/u.test(n);}
export function bookingServedTuple(url:string,slug:string,checkin:string,checkout:string){
 try{const u=new URL(url),want={checkin,checkout,group_adults:'2',group_children:'0',no_rooms:'1',selected_currency:'JPY'};
  if(u.protocol!=='https:'||u.hostname!=='www.booking.com'||u.pathname!==`/hotel/jp/${slug}.ja.html`||Object.entries(want).some(([k,v])=>u.searchParams.getAll(k).length!==1||u.searchParams.get(k)!==v))return null;
  return headerHash({propertySlug:slug,...want});
 }catch{return null;}
}
/** Composite evidence has its own year source; never claims a year was displayed. */
export function validateBookingStayBindingV2(b:BookingStayBindingV2,request:{checkin:string;checkout:string},slug:string){
 if(!b||typeof b.visibleDateText!=='string'||typeof b.visibleParty!=='string'||b.visibleDateAria!==null&&typeof b.visibleDateAria!=='string'||b.schema!=='BOOKING_STAY_BINDING_V2'||b.yearSource!=='REQUEST_TUPLE_FINAL_SERVED_URL_AND_VISIBLE_CALENDAR_LABELS'||b.checkin!==request.checkin||b.checkout!==request.checkout||b.conditionsUnchanged!==true||b.oneNightBasis!=='CONFIRMED_CALENDAR_DATE_DIFFERENCE'
  ||!/^[0-9a-f]{64}$/u.test(b.headerBeforeSha256)||b.headerBeforeSha256!==b.headerAfterSha256||b.servedTupleSha256!==bookingServedTuple(`https://www.booking.com/hotel/jp/${slug}.ja.html?checkin=${request.checkin}&checkout=${request.checkout}&group_adults=2&group_children=0&no_rooms=1&selected_currency=JPY`,slug,request.checkin,request.checkout))return false;
 const full=request.checkin+' — '+request.checkout;
 return !!(dateLabelParts(b.visibleDateText)||dateLabelParts(b.visibleDateAria??''))&&!!parseExplicitBookingStayLabels(b.visibleDateText,full)
  &&!!parseExplicitBookingStayLabels(b.visibleDateAria??'',full)&&bookingVisiblePartyV2(b.visibleParty);
}
export async function readBookingCompositeStay(page:Page,input:{propertySlug:string;checkin:string;checkout:string}){
 const header=await readBookingHeaderSnapshot(page),tuple=bookingServedTuple(page.url(),input.propertySlug,input.checkin,input.checkout);
 if(!tuple||!header.dateVisible||!header.partyVisible||header.expanded!=='false'||header.party===null)return null;
 // Any explicit child year or semantic date must agree; hidden values never supply it.
 if(header.dateFields.some(f=>f.count>0)&&(!explicitDateField(header.dateFields[0]!,'start',input.checkin)||!explicitDateField(header.dateFields[1]!,'end',input.checkout)))return null;
 const h=headerHash(header),binding:BookingStayBindingV2={schema:'BOOKING_STAY_BINDING_V2',yearSource:'REQUEST_TUPLE_FINAL_SERVED_URL_AND_VISIBLE_CALENDAR_LABELS',checkin:input.checkin,checkout:input.checkout,
  visibleDateText:header.dateText,visibleDateAria:header.dateAria,visibleParty:header.party,servedTupleSha256:tuple,headerBeforeSha256:h,headerAfterSha256:h,conditionsUnchanged:true,oneNightBasis:'CONFIRMED_CALENDAR_DATE_DIFFERENCE'};
 if(!validateBookingStayBindingV2(binding,input,input.propertySlug))return null;
 return {header,party:header.party,binding};
}
export type BookingPassiveStayDenial = 'PASSIVE_DATE_CONTROL_NOT_UNIQUE'|'PASSIVE_PARTY_CONTROL_NOT_UNIQUE'|'PASSIVE_DATE_CONTROL_NOT_VISIBLE'|'PASSIVE_PARTY_CONTROL_NOT_VISIBLE'|'PASSIVE_DATE_CONTROL_NOT_CLOSED'|'PASSIVE_DATE_EXPLICIT_YEAR_MISSING'|'PASSIVE_DATE_LABEL_CONFLICT_OR_INVALID'|'PASSIVE_PARTY_LABEL_UNPROVEN'|'PASSIVE_TYPED_DATE_FIELDS_ABSENT_OR_NOT_UNIQUE'|'PASSIVE_TYPED_DATE_FIELDS_UNPROVEN'|'PASSIVE_OUTER_DATE_YEAR_TOKENS_PRESENT_FORMAT_UNPROVEN'|'PASSIVE_OUTER_DATE_NO_YEAR_TOKENS'|'PASSIVE_TYPED_TITLE_YEAR_WITNESS_PRESENT'|'PASSIVE_TYPED_TITLE_YEAR_WITNESS_ABSENT'|'PASSIVE_TYPED_TIME_WITNESS_PRESENT'|'PASSIVE_TYPED_TIME_WITNESS_ABSENT_OR_AMBIGUOUS';
// Closed diagnostic codes only: do not export DOM labels, URLs or page text.
export async function readBookingPassiveStay(page:Page,recordDenial?:(reason:BookingPassiveStayDenial)=>void){
 const deny=(reason:BookingPassiveStayDenial)=>{recordDenial?.(reason);return null;};
 const date=page.locator('#hp_availability_style_changes').getByTestId('searchbox-dates-container'),party=page.locator('#hp_availability_style_changes').getByRole('button',{name:/宿泊人数と部屋数/});
 if(await date.count()!==1)return deny('PASSIVE_DATE_CONTROL_NOT_UNIQUE');
 if(await party.count()!==1)return deny('PASSIVE_PARTY_CONTROL_NOT_UNIQUE');
 if(!await date.isVisible())return deny('PASSIVE_DATE_CONTROL_NOT_VISIBLE');
 if(!await party.isVisible())return deny('PASSIVE_PARTY_CONTROL_NOT_VISIBLE');
 const header=await readBookingHeaderSnapshot(page),range=parseExplicitBookingStayLabels(header.dateText,header.dateAria);
 const fieldConflict=!!range&&header.dateFields.some(f=>f.count>0)&&(!explicitDateField(header.dateFields[0]!,'start',range.checkin)||!explicitDateField(header.dateFields[1]!,'end',range.checkout));
 const stay=fieldConflict?null:range??parseExplicitBookingDateFields(header.dateText,header.dateAria,header.dateFields);
 if(!header.dateVisible)return deny('PASSIVE_DATE_CONTROL_NOT_VISIBLE');
 if(!header.partyVisible)return deny('PASSIVE_PARTY_CONTROL_NOT_VISIBLE');
 if(header.expanded!=='false')return deny('PASSIVE_DATE_CONTROL_NOT_CLOSED');
 if(!stay){
  const hasYear=(s:string)=>bookingInformationTextSafe(s,180)&&/(?:\d{4}年|\d{4}-\d{2}-\d{2})/u.test(s.normalize('NFKC'));
  const outerYear=[header.dateText,header.dateAria??''].some(hasYear),childYear=header.dateFields.filter(f=>f.count===1&&f.visible).some(f=>[f.text,f.aria??'',f.title??'',...f.times.flatMap(t=>[t.value,t.text])].some(hasYear));
  recordDenial?.(header.dateFields.some(f=>hasYear(f.title??''))?'PASSIVE_TYPED_TITLE_YEAR_WITNESS_PRESENT':'PASSIVE_TYPED_TITLE_YEAR_WITNESS_ABSENT');
  recordDenial?.(header.dateFields.every(f=>f.times.length===1)?'PASSIVE_TYPED_TIME_WITNESS_PRESENT':'PASSIVE_TYPED_TIME_WITNESS_ABSENT_OR_AMBIGUOUS');
  recordDenial?.(header.dateFields.some(f=>f.count!==1)?'PASSIVE_TYPED_DATE_FIELDS_ABSENT_OR_NOT_UNIQUE':'PASSIVE_TYPED_DATE_FIELDS_UNPROVEN');
  recordDenial?.(outerYear?'PASSIVE_OUTER_DATE_YEAR_TOKENS_PRESENT_FORMAT_UNPROVEN':'PASSIVE_OUTER_DATE_NO_YEAR_TOKENS');
  return deny(outerYear||childYear?'PASSIVE_DATE_LABEL_CONFLICT_OR_INVALID':'PASSIVE_DATE_EXPLICIT_YEAR_MISSING');
 }
 if(header.party===null||!bookingInformationTextSafe(header.party,200))return deny('PASSIVE_PARTY_LABEL_UNPROVEN');
 const partyText=header.party.normalize('NFKC').trim().replace(/\s+/gu,' ');
 if(!/^(?:宿泊人数と部屋数[。:]?\s*(?:選択済みの内容[:]?\s*)?)?大人\s*2名\s*(?:[·・,、]\s*)?子供\s*0名\s*(?:[·・,、]\s*)?1部屋[。.]?$/u.test(partyText))return deny('PASSIVE_PARTY_LABEL_UNPROVEN');
 return {header,stay,party:partyText};
}

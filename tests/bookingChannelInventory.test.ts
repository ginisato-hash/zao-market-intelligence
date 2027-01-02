import {it,expect} from 'vitest';
import {excludesBookingPair,parseBookingChannelZero} from '../src/services/bookingChannelInventory';
import {renderHistoryCsv} from '../src/services/localHistorySchemaDesign';
import {buildProposedHistoryRow} from '../src/services/bookingPreviewAppendProposal';
import {parseCsvTable,toSoldOutFlag} from '../src/services/historyToDbSyncDryRun';
import {digest} from '../src/services/marketRowPriceQuality';
import {channelPressure} from '../src/services/bookingMarketSupply';
import {verifiedLoadSettlement,classifyListingCanonicalRow} from '../src/services/observedListingRelative';
import type {PreviewRow} from '../src/services/autoRunnerBookingPreview';

const date='2027-01-23',checkout='2027-01-24',checkin=date;
const notice='現在当サイトでは、2027年1月23日(土)〜2027年1月24日(日)の間にご提供できるこの宿泊施設の空室がありません。';
const party='大人2名・子供0名・1部屋',label='1月23日(土) — 1月24日(日)';
function parsed(text=notice,dates=label,who=party){
 return parseBookingChannelZero(text,dates,who,{propertySlug:'example',checkin,checkout},digest('tuple'));
}
it('does not convert sales, occupancy restrictions or incompatible rate units into inventory pressure',()=>{
 for(const restriction of ['最低三名様','3名様よりご予約を承ります','最大利用人数は大人一人','1名利用時の料金',
  '一人当たり','Price per guest','for 3 guests','当館の休業日です','冬季休業','この料金は予約受付終了',
  'このプランは販売停止中','この日は販売対象外','このプランは申込期限切れ','宿泊条件に一致しません','Booking closed'])
  expect(parsed(notice+' '+restriction),restriction).toBeNull();
 expect(parsed(notice+' 正しい人数は2名です')).not.toBeNull();
});
it('does not use a mismatched adult or child field as evidence that the requested pair sold out',()=>{
 for(const text of ['人数：3 guests','利用人数：1 person','人数：大人2 子供人数：1','子ども人数：不明','お子様人数：2名','幼児人数：０～１','人数：2 guests以下は宿泊不可','人数：2 guests未満限定','人数：3 adults','人数：2 children','人数：3 people','子供の人数：1名','人数：2 子供人数：0.5','子供人数：0名は受付不可','人数：3 adults～4 adults','人数：2人以上4人以下は宿泊不可'])
  expect(parsed(notice+' '+text),text).toBeNull();
 for(const text of ['人数：2 guests','利用人数：2 persons','最大人数：4 guests','人数：大人2 子供人数：0','子供人数：0名','お子様の人数：０人','幼児人数：0'])
  expect(parsed(notice+' '+text),text).not.toBeNull();
});
it('compares the requested pair against both sides of an explicit guest limit with or without a unit',()=>{
 for(let n=1;n<=5;n++){
  const allowed:Record<string,boolean>={'以上':2>=n,'未満':2<n,'以下':2<=n,'まで':2<=n,'以外':n!==2,
   'に満たない':n>2,'より多い':2>n,'より少ない':2<n,'を超える':2>n,'':2===n};
  for(const [op,inside] of Object.entries(allowed))for(const unit of ['','名']){
   const prefix='人数：'+n+unit+op;
   expect(excludesBookingPair(prefix+'は宿泊不可'),prefix).toBe(inside);
   expect(excludesBookingPair(prefix+'限定'),prefix).toBe(!inside);
  }
  for(let hi=n;hi<=5;hi++)for(const sep of ['～','〜','−','-','から'])for(const [a,b] of [['',''],['','人'],['名','名'],['名','']] as const){
   const prefix='利用人数：'+n+a+sep+hi+b,inside=n<=2&&2<=hi;
   expect(excludesBookingPair(prefix+'は宿泊不可'),prefix).toBe(inside);
   expect(excludesBookingPair(prefix+'限定'),prefix).toBe(!inside);
  }
 }
});
it('keeps a dated roomless notice with no price and no hotel-wide claim',()=>{
 expect(parsed()).toMatchObject({scope:'OTA_SEARCH_ONLY',physicalInventory:null,reason:'NOT_OFFERED_ON_CHANNEL'});
 expect(parsed(notice,'日付を選択 '+label,'宿泊人数の変更 '+party)).toEqual({...parsed(),dateLabel:'日付を選択 '+label});
});
it.each(['×','残り0室','料金の表示ができません',notice+notice,notice+'休館',notice+'2泊以上のご予約',
 notice.replaceAll('2027','2026'),notice.replace('(日)','(月)'),notice.replace('24日','25日')])('refuses %s',text=>expect(parsed(text)).toBeNull());
it.each(['最低2泊','2 泊以上必要','2泊から予約可','連泊限定','最低２泊','売止め','売り止め','販売休止','受付終了',
 '販売開始前','ご予約の受付を停止','検索条件に合うお部屋がありません','人数が多すぎます','検索エラー','条件に合致しません',
 '閉館','臨時休業','チェックイン不可','Minimum length of stay','Closed for arrival','アクセス拒否','読み込みに失敗',
 '残室数：1室','空室数は２','予約可能室数 3 室','残り客室数 １室','残室数：わずか','空き部屋数 1','ご予約可能なお部屋：2室',
 '空室あり','残り 1 室','あと２室','残りわずか','今すぐ予約','Only 3 rooms left'])('rejects mixed notices with %s',warning=>{
 expect(parsed(warning+notice)).toBeNull();expect(parsed(notice+warning)).toBeNull();
});
it.each(['3名様未満は宿泊不可','３ 人 未満 の ご予約 は できません','三名に満たない場合は宿泊できません',
 '3名様未満はお断り','2名様以下は予約不可','2名以下のご利用はお断り',
 '2名様では宿泊できません','2名様のご予約は承れません','2名様未満限定',
 '3～4名でのご利用','三名から四名まで','2名以上は予約禁止',
 '3名様未満のご宿泊をお受けできません','3名に満たない場合はご利用いただけません','３人未満不可',
 '2名様のご利用は対象外','fewer than 3 guests are not allowed','3 guests minimum',
 '1-1 guests only','2名様までのご予約は不可','3名に満たない方はご予約できません',
 '3名様未満の場合は、ご宿泊いただけません','最大1名','定員一人','最少利用人数は三名','minimum of 3 guests',
 '1〜4名のご予約はできません'])('does not infer scarcity from a party restriction (%s)',term=>{
 expect(parsed(term+notice)).toBeNull();expect(parsed(notice+term)).toBeNull();
});
it.each(['3～4名様は予約不可','3～4名様なら割引','3～4名で10%オフ'])('keeps notices with unrelated terms (%s)',term=>{
 expect(parsed(notice+term)).toEqual(parsed());
});
it('requires concordant date/party, no day rollover or inference',()=>{
 for(const date of ['日付を選択',label.replace('23','22'),label.replace('日(日)','日(火)')])expect(parsed(notice,date)).toBeNull();
 for(const who of ['','大人1名・子供1名・1部屋',party+' 2部屋'])expect(parsed(notice,label,who)).toBeNull();
});
it('matches report to controlled termination and rejects missing, incomplete or contradictory streams',()=>{
 const t={schema:'LOADED_FETCH_TERMINALS_V1',pw:'FCC',cdp:'CCF',verified:true};
 const c={initialLoadHandoffVerified:true,initialLoadReadiness:{status:'QUIET_BEFORE_INFORMATION',pendingRequests:0,loadedFetchTerminals:t}};
 expect(verifiedLoadSettlement(c,{loadSettlement:t})).toBe(true);
 for(const cdp of ['','FF','CC?','CCC','FCF','C'.repeat(33)]){
  const receipt={...t,cdp};
  expect(verifiedLoadSettlement({...c,initialLoadReadiness:{...c.initialLoadReadiness,loadedFetchTerminals:receipt}},{loadSettlement:receipt})).toBe(false);
 }
 expect(verifiedLoadSettlement(c,{})).toBe(false);
 expect(verifiedLoadSettlement({},{loadSettlement:t})).toBe(false);
});
it('does not turn negated labels, mixed availability or errors into a physical sellout',()=>{
 expect(toSoldOutFlag({sold_out_status:'not_sold_out'})).toBe(0);
 expect(toSoldOutFlag({sold_out_status:'sold_out'})).toBe(1);
 expect(toSoldOutFlag({availability_status:'sold_out_or_unavailable',sold_out_status:'not_sold_out'})).toBeNull();
 expect(toSoldOutFlag({availability_status:'available',sold_out_status:'sold_out'})).toBeNull();
 expect(toSoldOutFlag({sold_out_status:'channel_unavailable'})).toBeNull();
});

const observedAt='2027-01-02T12:00:06+09:00',at=Date.parse(observedAt)+120000;
const attemptedAt=new Date(at-100000).toISOString(),completedAt=new Date(at-10000).toISOString();
function prepare(panel=['a','b','c']){
 const run_id='auto_runner_market_refresh_rotating_20270102_120006';
 const captures=panel.map(slug=>({propertySlug:slug,stayDate:date,attemptedNetwork:true,completedAt,channelZero:true,unfilteredNoOffer:true,
  verifiedChannelCaptureAt:new Date(at-20000).toISOString(),httpStatus:200,pageFinalBlockStateVerified:true,blockStateVerified:true,
  cells:0,problems:[],rawSha256:digest(slug),captureSha256:digest('cap'+slug),initialLoadHandoffVerified:true,
  initialLoadReadiness:{status:'QUIET_BEFORE_INFORMATION',pendingRequests:0},
  currentDocumentHttpProof:{schema:'BOOKING_CURRENT_DOCUMENT_HTTP_PROOF_V1',status:'BOUND_200',responseStatus:200},
  previewRowPolicyDiagnostics:{source:'booking',sourcePropertyId:slug,checkin,checkout,primaryAmountJpy:null,
   availabilityStatus:'sold_out_or_unavailable',classification:'excluded',blockedOrLoginWarning:false,individualRowPolicyRejection:''},
  informationDiagnostics:{schema:'BOOKING_INFORMATION_LIFECYCLE_DIAGNOSTICS_V2',lifecycle:'FINAL',failure:null,overflow:false,
   counts:{unmatched:0,abortFailed:0,abortPending:0},termination:{mode:'OWNED_PROCESS_KILL',owned:true,planned:true,
    terminationStarted:true,verified:true,processExited:true,serverClosed:true,clientDisconnected:true,unexpectedDisconnect:false}}}));
 const report={run_id,generated_at_jst:observedAt,dry_run:false,decision:'rotating_market_refresh_success',rate_cell_evidence:{captures}};
 const rows=panel.map(slug=>{
  const preview:PreviewRow={source:'booking',property_slug:slug,canonical_property_name:'Example '+slug,checkin,checkout,
   stay_scope:'2_adults_1_room_1_night',availability_status:'sold_out_or_unavailable',primary_price_numeric:null,
   official_tax_fee_adder_numeric:null,computed_total_with_tax_fee:null,basis_confidence:'insufficient',dp_usage:'audit_only',
   classification:'excluded',screenshot_path:'',debug_path:'/test/auto-runner-market-refresh-rotating/20270102_120006/booking/'+slug+'_'+date,
   channel_zero_verified:true,selected_public_price_verified:false,warning_flags:['sold_out_or_unavailable_detected'],collected_at_jst:observedAt,source_phase:'AUTO-RUNNER08X'};
  const h=buildProposedHistoryRow({row:preview,sourceCsvPath:'test.csv',sourceReportPath:'test.json'});
  const raw=parseCsvTable(renderHistoryCsv([h])).rows[0]!;
  expect(raw).toMatchObject({sold_out_status:'channel_unavailable',source_primary_price:'',normalized_total_price:'',is_price_excluded_from_dp:'true'});
  return {rowId:h.rowId,rowHash:h.rowHash,mirrorRowHash:h.rowHash,raw,quarantineReason:null};
 });
 const attempts=rows.map((r,i)=>({propertyId:panel[i]!,stayDate:date,attemptedAt,completedObservationRowId:r.rowId as string|null}));
 return {date,at,currentStart:at-48*3600000,minProperties:3,rows,attempts,
  reports:new Map([[run_id,{...report,trusted_append:{appended_row_ids:rows.map(r=>r.rowId)}}]]),captures};
}
it('uses the original row hash, latest successful attempt and every unconfirmed rival in the denominator',()=>{
 const i=prepare();expect(channelPressure(i)).toMatchObject({curveIndex:1.02,conservativeShare:1,unconfirmed:0});
 i.attempts.push({...i.attempts[0]!,propertyId:'xi-raku',completedObservationRowId:null});
 i.attempts.push({...i.attempts[0]!,propertyId:'japanese-hostel-miuraya',completedObservationRowId:null});
 expect(channelPressure(i)?.panel).toHaveLength(3);
 i.attempts.push({...i.attempts[0]!,propertyId:'d',completedObservationRowId:null});
 expect(channelPressure(i)?.curveIndex).toBeGreaterThan(1);
 i.attempts.push({...i.attempts[0]!,propertyId:'e',completedObservationRowId:null});
 expect(channelPressure(i)).toMatchObject({conservativeShare:.5,unconfirmed:2,curveIndex:null});
});
it('prevents self, new attempts, mismatched properties, stale receipts or unfinished pages from confirming pressure',()=>{
 for(const mutate of [
  (i:ReturnType<typeof prepare>)=>{i.captures[0]!.channelZero=false;},
  (i:ReturnType<typeof prepare>)=>{i.captures[0]!.unfilteredNoOffer=false;},
  (i:ReturnType<typeof prepare>)=>{i.captures[0]!.informationDiagnostics.termination.verified=false;},
  (i:ReturnType<typeof prepare>)=>{i.captures[0]!.verifiedChannelCaptureAt='';},
  (i:ReturnType<typeof prepare>)=>{i.rows[1]!.raw.property_identity_match='false';},
  (i:ReturnType<typeof prepare>)=>{i.rows[1]!.raw.source_primary_price='0';},
  (i:ReturnType<typeof prepare>)=>{i.rows[1]!.raw.sold_out_status='unknown';},
  (i:ReturnType<typeof prepare>)=>{i.rows[1]!.mirrorRowHash=digest('other');},
  (i:ReturnType<typeof prepare>)=>{i.attempts.push({...i.attempts[0]!,attemptedAt:completedAt,completedObservationRowId:null});},
  (i:ReturnType<typeof prepare>)=>{i.at+=12*3600000;},
 ]){const i=prepare();mutate(i);expect(channelPressure(i)?.curveIndex??null).toBeNull();}
 expect(channelPressure(prepare(['xi-raku','a','b']))).toBeNull();
});
it('does not equate a correlated operator with independent properties',()=>{
 expect(channelPressure(prepare(['a','lucent-takamiya','jurin']))).toMatchObject({curveIndex:null,groupZeros:2});
 const i=prepare(['a','b','lucent-takamiya','jurin']);
 i.attempts.push(...['c','d'].map(propertyId=>({propertyId,attemptedAt,stayDate:date,completedObservationRowId:null})));
 expect(channelPressure(i)).toMatchObject({curveIndex:null,groupZeros:2,conservativeShare:.5});
});
it('keeps an unverified paid preview out of the companion relative-price lane too',()=>{
 const row=prepare().rows[0]!;
 row.raw.availability_status='available_price_basis';row.raw.dp_exclusion_reason='price_observation_unverified';
 expect(classifyListingCanonicalRow(row,at).reasons).toContain('AMOUNT_ROLE_OR_DATA_QUALITY_UNVERIFIED');
});

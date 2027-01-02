import {it,expect,afterEach} from 'vitest';
import Database from 'better-sqlite3';
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';import {createHash} from 'node:crypto';
import {buildRowHash} from '../src/services/localHistorySchemaDesign';
import {digest} from '../src/services/marketRowPriceQuality';
import {captureObservedListingCanonicalInput} from '../src/services/observedListingCanonicalInput';
import {analyzeObservedListingRelative,type ListingCanonicalRow} from '../src/services/observedListingRelative';
import {serializeCollectorJson,consumeListingReportBytes,LISTING_REPORT_TOTAL_BYTES,LISTING_REPORT_FILE_BYTES} from '../src/services/observedListingReportBudget';
import {captureListingRunReport,readCapturedListingRunReport} from '../src/services/observedListingReportReceipt';
import type {RmsQuoteRequest} from '../src/services/rmsQuoteRequest';
const dirs:string[]=[],asOf='2026-11-01T03:00:00.000Z',date='2027-01-06',sha=(b:string)=>createHash('sha256').update(b).digest('hex');
const policy={version:'SYNTHETIC_BUDGET_ONLY',maxCurrentAgeHours:48,maxComparisonAgeHours:168,minProperties:3,validForMinutes:120,productionAccepted:false as const};
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
function fixture(padding=230000,count=73,failed=false){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'listing-budget-SYNTHETIC-')));dirs.push(root);mkdirSync(join(root,'.data/reports/automation'),{recursive:true});const dbPath=join(root,'.data/zao-market-intelligence.sqlite'),db=new Database(dbPath);db.exec('CREATE TABLE market_signal_history(row_id TEXT PRIMARY KEY,row_hash TEXT,raw_json TEXT,source TEXT,checkin_date TEXT,collected_at_jst TEXT)');const rows:ListingCanonicalRow[]=[],reports:{runId:string;rawSha256:string;rawJson:string}[]=[],paths:string[]=[];
 for(let n=0;n<count;n++){
  const id=n<6?'synthetic-p'+(n%3):'synthetic-old'+n,at=new Date(Date.parse(n<3?'2026-10-29T04:00:00Z':n<6?'2026-10-30T04:00:00Z':'2026-10-29T05:00:00Z')+n*3000).toISOString(),slot=new Date(Date.parse(at)+9*3600000).toISOString().slice(0,19).replace(/[-:]/gu,'').replace('T','_'),runId='auto_runner_market_refresh_rotating_'+slot;
  const r:Record<string,string>={source:'booking',source_phase:'synthetic',collector_stage:'fixture',canonical_property_name:'Synthetic '+id,source_slug_or_code:id,source_property_id:id,checkin:date,checkout:'2027-01-07',stay_scope:'2_adults_1_room_1_night',collected_date_jst:at.slice(0,10),collected_at_jst:at,availability_status:'available_price_basis',sold_out_status:'not_sold_out',source_primary_price:'10000',normalized_total_price:'10000',basis_confidence:'B',source_classification:'booking_assumed_room_only_two_person_standard',is_price_usable_for_dp_direct:'false',is_price_usable_for_dp_directional:'true',is_price_excluded_from_dp:'false',property_identity_match:'true',group_adults:'2',group_children:'0',no_rooms:'1',stay_nights:'1',currency:'JPY',warning_flags:'room_basis=confirmed_two_person_standard_room',normalized_total_price_basis:'visible_booking_price_directional_only',source_tax_or_fee_classification:'official_visible_adder_not_available',debug_artifact_path:root+'/.data/debug/auto-runner-market-refresh-rotating/'+slot+'/booking/'+id+'_'+date};
  r.row_id=[r.collected_date_jst,r.source,r.canonical_property_name,id,r.checkin,r.checkout,r.stay_scope].join('|');r.row_hash=buildRowHash({source:r.source!,sourcePhase:r.source_phase!,collectorStage:r.collector_stage!,canonicalPropertyName:r.canonical_property_name!,sourceSlugOrCode:id,sourcePropertyId:id,checkin:r.checkin!,checkout:r.checkout!,stayScope:r.stay_scope!,collectedDateJst:r.collected_date_jst!,availabilityStatus:r.availability_status!,soldOutStatus:r.sold_out_status!,normalizedTotalPrice:10000,basisConfidence:r.basis_confidence!,sourceClassification:r.source_classification!,isPriceUsableForDpDirect:false,isPriceUsableForDpDirectional:true,isPriceExcludedFromDp:false});rows.push({rowId:r.row_id,rowHash:r.row_hash,mirrorRowHash:r.row_hash,raw:r,quarantineReason:null});db.prepare('INSERT INTO market_signal_history VALUES(?,?,?,?,?,?)').run(r.row_id,r.row_hash,JSON.stringify(r),'booking',date,at);
  const rawJson=JSON.stringify({run_id:runId,dry_run:false,decision:'rotating_market_refresh_success',generated_at_jst:at,rate_cell_evidence:{captures:[{propertySlug:id,stayDate:date,attemptedNetwork:true,completedAt:new Date(Date.parse(at)+2000).toISOString(),pageFinalBlockStateVerified:!(failed&&n===3),informationFailureCode:failed&&n===3?'ABORT_FAILED':null}]},syntheticDiagnosticPadding:'x'.repeat(padding)}),path=join(root,'.data/reports/automation',runId+'.json');writeFileSync(path,rawJson);reports.push({runId,rawSha256:sha(rawJson),rawJson});paths.push(path);
 }
 db.close();const body={kind:'K27_MARKET_QUOTE_REQUEST_V1' as const,propertyId:'330695' as const,createdAt:asOf,expiresAt:'2026-11-02T15:00:00.000Z',source:{runId:'k27run_2026-11-01_00000000',releaseGitSha:'a'.repeat(40),bundleSha256:'b'.repeat(64),graphSha256:'c'.repeat(64),evidenceSha256:'d'.repeat(64),observedAt:asOf},needs:[{stayDate:date,admittedAt:asOf,priceDecisionEligible:true,decisionImpact:1,changedAt:null,dateEvidenceSha256:'e'.repeat(64)}]},request={...body,requestSha256:digest(body)}as RmsQuoteRequest;
 return {root,dbPath,request,rows,reports,paths};
}
const capture=(f:ReturnType<typeof fixture>)=>captureObservedListingCanonicalInput({root:f.root,dbPath:f.dbPath,request:f.request,asOf,policy,producerCodeSha256s:[digest('synthetic-producer')],quarantine:[]});
it('73 bounded raw reports above old16MiB pass the real canonical loader and analyzer together with all receipts pinned',()=>{const f=fixture(),total=f.reports.reduce((n,r)=>n+Buffer.byteLength(r.rawJson),0);expect(total).toBeGreaterThan(16*1024*1024);expect(total).toBeLessThan(LISTING_REPORT_TOTAL_BYTES);const before=readFileSync(f.dbPath),x=capture(f);expect(x.artifact.days[0]!.status).toBe('SUPPORTED_NEUTRAL');expect(x.artifact.days[0]!.commonProperties).toBe(3);expect(x.manifest.sourceFiles.filter(s=>s.path.includes('/reports/')).length).toBe(73);expect(readFileSync(f.dbPath).equals(before)).toBe(true);expect(existsSync(join(f.root,'.data/market-listing'))).toBe(false);});
it('raw reports above32MiB pass one-by-one with exact full raw bindings and unchanged analysis',()=>{const f=fixture(490000),x=capture(f);expect(f.reports.reduce((n,r)=>n+Buffer.byteLength(r.rawJson),0)).toBeGreaterThan(LISTING_REPORT_TOTAL_BYTES);expect(x.artifact.days[0]!.status).toBe('SUPPORTED_NEUTRAL');expect(x.artifact.days[0]!.commonProperties).toBe(3);for(const r of f.reports)expect(x.manifest.sourceFiles.some(s=>s.path.endsWith('/'+r.runId+'.json')&&s.sha256===r.rawSha256)).toBe(true);const {sourceSnapshotSha256,...snapshot}=x.manifest,base={rows:f.rows,attempts:[],sourceSnapshot:snapshot,targetDates:[date],asOf,policy,sourceSnapshotSha256,baselineBundleSha256:f.request.source.bundleSha256};expect(analyzeObservedListingRelative({...base,reports:f.reports})).toEqual(analyzeObservedListingRelative({...base,reports:f.reports.map(captureListingRunReport)}));expect(existsSync(join(f.root,'.data/market-listing'))).toBe(false);});
it('retained final-guard evidence above32MiB still refuses without dropping guards',()=>{const f=fixture(490000);for(let i=0;i<f.paths.length;i++){const d=JSON.parse(f.reports[i]!.rawJson);d.rate_cell_evidence.captures[0].blockReason='x'.repeat(490000);writeFileSync(f.paths[i]!,JSON.stringify(d));}expect(()=>capture(f)).toThrow('LISTING_REPORT_TOTAL_BUDGET');});
it('serialized or copied projection cannot replace an original receipt and retained guards are immutable',()=>{const f=fixture(1000,6),r=captureListingRunReport(f.reports[0]!),saved=readCapturedListingRunReport(r);expect(()=>readCapturedListingRunReport({...r})).toThrow('LISTING_REPORT_RECEIPT_BINDING');expect(()=>readCapturedListingRunReport(JSON.parse(JSON.stringify(r)))).toThrow('LISTING_REPORT_RECEIPT_BINDING');expect(()=>{saved.report.dry_run=true;}).toThrow();expect(()=>{saved.report.rate_cell_evidence.captures[0].pageFinalBlockStateVerified=false;}).toThrow();expect(()=>{(saved as any).report={};}).toThrow();});
it('one report over2MiB is still refused independently of the aggregate budget',()=>{const f=fixture(LISTING_REPORT_FILE_BYTES+1,6);expect(()=>capture(f)).toThrow('STABLE_READ_SIZE');});
it('a failed-final receipt above old16MiB remains quarantined and cannot be a common comparison',()=>{const f=fixture(230000,73,true),x=capture(f);expect(x.artifact.days[0]!.commonProperties).toBe(2);expect(x.artifact.days[0]!.status).toBe('INSUFFICIENT_Y_ONLY');expect(x.manifest.rowRefs.find(r=>r.rowId===f.rows[3]!.rowId)!.quarantineReason).toBe('OBSERVATION_FINAL_GUARD_UNVERIFIED');});
it('raw report tampering stays refused by analyzer binding and final source readback',()=>{const f=fixture(),x=capture(f),{sourceSnapshotSha256,...snapshot}=x.manifest;expect(()=>analyzeObservedListingRelative({rows:f.rows,attempts:[],reports:f.reports.map((r,i)=>i===0?{...r,rawSha256:'0'.repeat(64)}:r),sourceSnapshot:snapshot,targetDates:[date],asOf,policy,sourceSnapshotSha256,baselineBundleSha256:f.request.source.bundleSha256})).toThrow('LISTING_REPORT_RECEIPT_BINDING');writeFileSync(f.paths[0]!,f.reports[0]!.rawJson+' ');expect(()=>x.assertUnchanged()).toThrow('LISTING_CANONICAL_CHANGED');});
it('existing90-report cache count is retained even while total bytes remain below32MiB',()=>{const f=fixture(1000,91);expect(()=>capture(f)).toThrow('LISTING_REPORT_BUDGET');});
it('finite32MiB accounting accepts its exact boundary and rejects overflow or nonfinite inputs',()=>{expect(consumeListingReportBytes(LISTING_REPORT_TOTAL_BYTES-1,1)).toBe(LISTING_REPORT_TOTAL_BYTES);expect(()=>consumeListingReportBytes(LISTING_REPORT_TOTAL_BYTES,1)).toThrow('LISTING_REPORT_TOTAL_BUDGET');expect(()=>consumeListingReportBytes(0,LISTING_REPORT_FILE_BYTES+1)).toThrow('LISTING_REPORT_FILE_BUDGET');expect(()=>consumeListingReportBytes(NaN,1)).toThrow();});

it('bounds diagnostics for sixty full sessions without dropping a single guard or changing any receipt projection',()=>{
 const entry={propertySlug:'synthetic',stayDate:date,pageFinalBlockStateVerified:false,informationFailureCode:'ABORT_FAILED',
   protocolPostFetch:{pending:1000,boundMain:1000},initialLoadReadiness:{pendingRequests:1000,initialDiagnostics:{drain:{pendingAtStart:1000}}}};
 const rows=Array.from({length:60},()=>entry);
 const runId='test-run',report={run_id:runId,decision:'rotating_market_refresh_success',dry_run:false,
  rate_cell_evidence:{schema:'ZMI_BOOKING_RATE_CELLS_V1',captures:rows},pad:'市場'};
 const format=(v:unknown)=>JSON.stringify(v,null,2)+'\n';
 const enriched={...report,rate_cell_evidence:{...report.rate_cell_evidence,captures:rows.map(row=>({...row,
  protocolPostFetch:{...row.protocolPostFetch,currentDocument:{schema:'CDP_POST_FETCH_PHASES_V1',start:'I'.repeat(1000),firstHeaders:'-'.repeat(1000),end:'-'.repeat(1000),outcome:'P'.repeat(1000)}},
  initialLoadReadiness:{...row.initialLoadReadiness,initialDiagnostics:{...row.initialLoadReadiness.initialDiagnostics,cohorts:{fromDrainStart:1000}}}
 }))}};
 const fit=(obj:typeof report,offset=0)=>obj.pad+='x'.repeat(LISTING_REPORT_FILE_BYTES-Buffer.byteLength(format(obj))+offset);
 fit(enriched);
 expect(serializeCollectorJson(enriched)).toBe(format(enriched));
 enriched.pad+='x';
 const trimmed=serializeCollectorJson(enriched);
 expect(JSON.parse(trimmed)).toEqual({...report,pad:enriched.pad,requestPhaseDiagnosticsOmitted:'REPORT_BYTE_LIMIT'});
 expect(enriched.rate_cell_evidence.captures[59]?.protocolPostFetch.currentDocument.start).toHaveLength(1000);
 const receiptOf=(rawJson:string)=>readCapturedListingRunReport(captureListingRunReport({runId,rawJson,rawSha256:sha(rawJson)})).report;
 expect(receiptOf(trimmed)).toEqual(receiptOf(format(report)));
 fit(report);enriched.pad=report.pad;
 expect(serializeCollectorJson(enriched)).toBe(format(report));
 enriched.pad+='x';report.pad+='x';
 expect(serializeCollectorJson(enriched)).toBe(format(report));
 expect(()=>receiptOf(serializeCollectorJson(enriched))).toThrow('LISTING_REPORT_FILE_BUDGET');
});

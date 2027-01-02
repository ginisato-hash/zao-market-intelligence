import { collectionDay, isFutureStay, InvalidCollectionStay, requireFutureStay } from "../services/collectionStayDate";
import {loadCurrentCollectorQuoteReference} from '../services/currentCollectorQuoteReference';
import {createAnonymousBookingCaptureContext} from '../services/bookingProductObservability';
// Phase AUTO-RUNNER16X — rotating 2-hourly market refresh runner.
//
// Default mode is dry-run: builds the rotating per-slot plan and writes
// report/debug artifacts with ZERO collection/append/sync/publish. Live mode
// requires the full gate set AND PLANNER_ROTATION_ENABLED=1 AND not dry-run; it
// reuses the proven Booking rendered-DOM extractor and Jalan collectTarget, then
// the shared append/sync/context pipeline. Rakuten/Google are never collected.
// No pricing/PMS output. No launchd changes.

import Database from "better-sqlite3";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {createHash} from 'node:crypto';
import {observeCollectorSource,bindCollectorProducerEvidence} from '../services/collectorProducerEvidence';
import {selectFixedTwoPersonSignals} from '../services/bookingFixedProductSelection';
import type {MarketPanel} from '../services/marketTwoPersonCurve';
import {captureBookingRateCells,deriveBookingRateCell,directionalBookingReceipt} from '../services/bookingRateCellEvidence';
import {observeBookingInitialLoad} from '../services/bookingInitialLoadBarrier';
import { readComparisonBaseline } from '../services/bookingComparisonBaseline';
import {observeBookingCurrentDocument} from '../services/bookingCurrentDocument';
import {bookingPrimaryLiveGates,enabledCollectionTargets,optionalSecondaryCollection} from '../services/bookingPrimaryCollection';
import {beginNormalCurvePublication,normalCurveAttempt,finishNormalCurvePublication,closeNormalCurvePublication} from '../services/twoPersonCurvePublicationLane';
import {serializeCollectorJson} from '../services/observedListingReportBudget';
import {recordNormalObservedListingDiagnostic} from '../services/observedListingPublicationLane';
import {readCaptureTwoPersonPanel,recordTwoPersonMarketAdmission} from '../services/twoPersonMarketAdmissionLane';
import {rotatingCollectorClock} from '../services/rotatingCollectorClock';
import {resolvePricingQuoteLane,quoteSelectionMetrics} from '../services/pricingQuoteLane';
import {BookingUiBlockGuard} from '../services/bookingUiBlockGuard';
import {launchOwnedBookingBrowser,ownedBookingBrowserStatus,terminateOwnedBookingBrowser} from '../services/bookingOwnedBrowser';
import { join, resolve } from "node:path";
import { chromium, type Response } from "playwright";
import {
  analyzeBookingRenderedDomSignals,
  buildBookingRenderedDomRow,
  buildBookingRenderedDomUrl,
  sanitizeBookingUrl,
  type BookingRenderedDomRow
} from "../services/bookingRenderedDomProbe";
import { isTrustedAppendCollected, isVerifiedTrustedMirror, rowsActuallyAppended, TRUSTED_MIRROR_FLAG, trustedAppendAndMirror, type TrustedAppendResult } from "../services/freshHistoryToDbSync";
import { readHistoryShards, summarizeHistoryRows, toSingleLine } from "../services/historyCsvRecords";
import { toPreviewRow, type PreviewRow as BookingPreviewRow } from "../services/autoRunnerBookingPreview";
import {
  MARKET_EVIDENCE_SIDECAR_DIR, appendEvidenceSidecar, buildEvidenceForAcceptedRows, captureBookingEvidence, evidenceExportStatus, guardedReader,
  isEvidenceSidecarEnabled, type BookingCaptureRef
} from "../services/marketEvidenceSidecar";
import {
  appendHistoryRowsAtomic,
  buildAppendPlan,
  buildBookingSourceLevelCheck,
  buildBookingPreviewRowPolicyDiagnostics,
  buildJalanSourceLevelCheck,
  buildJalanMatrixFromPlannerTargets,
  buildSourceBlockReport,
  type AppendPlan,
  type ExistingHistoryKey,
  type SourceBlockReport
} from "../services/autoRunnerMarketRefresh";
import { type JalanImprovedPreviewRow } from "../services/jalanBoundedCollectionProbeImproved";
import { collectTarget, ensureJalanDebugDirs } from "./probeJalanBoundedCollectionImproved";
import { liveTargets } from "../services/marketRefreshTargetUniverse";
import {
  DAILY_PAGE_CAPACITY,
  buildRotatingPlan,
  candidateStayDates,
  scaledRotatingCaps,
  type RotatingDemandConfig,
  type RotatingPlan,
  type RotatingTarget
} from "../services/rotatingCollectionScopePlanner";
import { loadWinterSalesScope } from "../services/kirakuWinterSalesScope";
import { resolveCrawlVolumeMultiplier, resolveForcedCheckinDates, resolveNearTermDenseDays, resolveWinterActiveRefreshEnabled, resolveWinterComparableSet, resolveWinterSalesLaneEnabled } from "../services/crawlVolumeConfig";
import {
  backoffDelayMs,
  classifyBlock,
  jitterDelayMs,
  shouldEarlyStop,
  sleep
} from "../services/crawlThrottlePolicy";
import { LEGACY_SKI_SEASON_WINDOW, skiSeasonWindowFor } from "../services/kirakuWinterSalesWindow";

const HISTORY_DIR = ".data/history";
const DB_PATH = ".data/zao-market-intelligence.sqlite";
// 冬季 transition の cooldown 上書き済み世代キー (gitignored の .data/run-state/ 配下)。
const WINTER_TRANSITION_LEDGER_PATH = ".data/run-state/winter_transition_overrides.json";
const AI_CONTEXT_PATH = ".data/ai-context/latest_market_snapshot.json";
const REPORT_DIR = ".data/reports/automation";
const DEBUG_ROOT = ".data/debug/auto-runner-market-refresh-rotating";
const USER_AGENT = "Mozilla/5.0 (compatible; zao-market-intelligence-rotating/0.1; low-volume bounded)";

const DEMAND_CONFIG: RotatingDemandConfig = {
  public_holidays: {
    "2026-07-20": "海の日", "2026-08-11": "山の日", "2026-09-21": "敬老の日",
    "2026-09-22": "国民の休日", "2026-09-23": "秋分の日", "2026-10-12": "スポーツの日",
    "2026-11-03": "文化の日", "2026-11-23": "勤労感謝の日", "2027-01-01": "元日",
    "2027-01-11": "成人の日", "2027-02-11": "建国記念の日", "2027-02-23": "天皇誕生日"
  },
  long_weekend_dates: new Set([
    "2026-07-18", "2026-07-19", "2026-09-19", "2026-09-20", "2026-09-21", "2026-09-22",
    "2026-10-10", "2026-10-11", "2026-11-21", "2026-11-22", "2027-01-09", "2027-01-10"
  ]),
  peak_periods: [
    { code: "obon", from: "2026-08-08", to: "2026-08-16" },
    { code: "autumn_foliage", from: "2026-10-10", to: "2026-11-08", saturday_only: true },
    { code: "ski_season", from: LEGACY_SKI_SEASON_WINDOW.from, to: LEGACY_SKI_SEASON_WINDOW.to, saturday_only: true },
    { code: "year_end_peak", from: "2026-12-28", to: "2027-01-03" }
  ]
};

function writeJson(path: string, value: unknown): void { writeFileSync(path, serializeCollectorJson(value), "utf8"); }

// Most-recent collected_at per (source|slug|checkin) for 24h cooldown.
function readLastCollectedAt(): Map<string, string> {
  const map = new Map<string, string>();
  if (!existsSync(HISTORY_DIR)) return map;
  for (const { header: h, rows } of readHistoryShards(HISTORY_DIR)) {
    const si = h.indexOf("source"); const slugI = h.indexOf("source_slug_or_code"); const ci = h.indexOf("checkin"); const atI = h.indexOf("collected_at_jst");
    for (const c of rows) {
      const key = `${c[si]}|${c[slugI]}|${c[ci]}`;
      const at = c[atI] ?? "";
      const prev = map.get(key);
      if (prev === undefined || at > prev) map.set(key, at);
    }
  }
  return map;
}

function readWinterTransitionLedger(): Set<string> {
  try {
    const parsed = JSON.parse(readFileSync(WINTER_TRANSITION_LEDGER_PATH, "utf8")) as { keys?: unknown };
    return new Set(Array.isArray(parsed.keys) ? parsed.keys.filter((k): k is string => typeof k === "string") : []);
  } catch { return new Set(); }
}
function writeWinterTransitionLedger(keys: ReadonlySet<string>): void {
  mkdirSync(resolve(".data/run-state"), { recursive: true });
  writeJson(WINTER_TRANSITION_LEDGER_PATH, { keys: [...keys].sort() });
}

interface StateSummary { history_rows: number; db_rows: number; ai_context_rows: number; duplicate_row_id_count: number }
function readState(): StateSummary {
  // Logical CSV records, not physical lines: the sync service counts records, and
  // EXPECTED_HISTORY_ROW_COUNT below must use the same unit or the sync never runs.
  const { history_rows: history, duplicate_row_id_count: duplicateRowIds } = summarizeHistoryRows(HISTORY_DIR);
  let dbRows = 0;
  if (existsSync(DB_PATH)) {
    const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
    try { dbRows = (db.prepare("SELECT COUNT(*) AS c FROM market_signal_history").get() as { c: number }).c; } finally { db.close(); }
  }
  let ai = 0;
  if (existsSync(AI_CONTEXT_PATH)) ai = (JSON.parse(readFileSync(AI_CONTEXT_PATH, "utf8")) as { market_signal_history_row_count?: number }).market_signal_history_row_count ?? 0;
  return { history_rows: history, db_rows: dbRows, ai_context_rows: ai, duplicate_row_id_count: duplicateRowIds };
}

function runCmd(cmd: string, args: string[], env: Record<string, string | undefined> = {}): { status: number | null; stdout: string; stderr: string; parsed: Record<string, unknown> } {
  const r = spawnSync(cmd, args, { cwd: process.cwd(), env: { ...process.env, ...env }, encoding: "utf8" });
  const parsed: Record<string, unknown> = {};
  for (const line of (r.stdout ?? "").split(/\r?\n/u)) { const i = line.indexOf("="); if (i > 0) parsed[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", parsed };
}

async function collectBookingLive(targets: readonly RotatingTarget[], debugPath: string, collectedAtJst: string, evidenceSink?: BookingCaptureRef[],rateCellSink?:Array<Record<string,unknown>>,reserveAttempt?:(target:RotatingTarget,at:string)=>boolean,panel:MarketPanel|null=null,publicationGuard?:(sourcePropertyId:string,stayDate:string)=>boolean,loopDiagnostics?:Record<string,unknown>): Promise<BookingPreviewRow[]> {
  const rows: BookingPreviewRow[] = [];
  if(loopDiagnostics)Object.assign(loopDiagnostics,{schema:'BOOKING_COLLECTION_LOOP_DIAGNOSTICS_V1',status:'RUNNING',planned:targets.length,visited:0,pagesStarted:0,reservationRefused:0,publicationRefused:0,stoppedAfterTargetOrdinal:null,unvisitedTargets:targets.length,stopReason:null,informationFailureCode:null});
  if(targets.length===0){if(loopDiagnostics)loopDiagnostics['status']='COMPLETE';return rows;}
  let consecutiveBlocks = 0;
  let backoffAttempt = 0;
  let index = 0;
  try {
    for (const t of targets) {
      // Polite jitter between sequential requests (skip before the very first).
      if (index > 0) await sleep(jitterDelayMs());
      index += 1;
      if(loopDiagnostics){loopDiagnostics['visited']=index;loopDiagnostics['unvisitedTargets']=targets.length-index;}
      const target = { canonicalPropertyName: t.canonical_property_name, slug: t.property_slug };
      if (!isFutureStay(t.checkin)) {
        rateCellSink?.push({ propertySlug: t.property_slug, stayDate: t.checkin, status: "CHECKIN_REFUSED_NO_NETWORK", marketPriceEligible: false });
        continue;
      }
      const checkout = nextDay(t.checkin);
      const probeUrl = buildBookingRenderedDomUrl({ ...target, checkin: t.checkin });
      const artifactDir = join(debugPath, "booking", `${t.property_slug}_${t.checkin}`);
      mkdirSync(artifactDir, { recursive: true });
      const screenshotPath = join(artifactDir, "screenshot.png");
      if(reserveAttempt&& !reserveAttempt(t,new Date().toISOString())){
        if(loopDiagnostics)loopDiagnostics['reservationRefused']=Number(loopDiagnostics['reservationRefused'])+1;
        rateCellSink?.push({propertySlug:t.property_slug,stayDate:t.checkin,status:'REQUEST_RESERVATION_REFUSED_NO_NETWORK',marketPriceEligible:false});continue;
      }
      if(publicationGuard&&!publicationGuard(t.property_slug,t.checkin)){if(loopDiagnostics)loopDiagnostics['publicationRefused']=Number(loopDiagnostics['publicationRefused'])+1;rateCellSink?.push({propertySlug:t.property_slug,stayDate:t.checkin,status:'PUBLICATION_GUARD_REFUSED_NO_NETWORK',marketPriceEligible:false});continue;}
      // A fresh owned process per target prevents Chromium's graceful teardown
      // from dispatching unobservable keepalive requests after DOM capture.
      const browser=await launchOwnedBookingBrowser();
      try{
      const context=await createAnonymousBookingCaptureContext(browser,USER_AGENT);
      const page = await context.newPage();
      page.setDefaultTimeout(35_000);
      // Retain asynchronous response detection through screenshot and normal page close.
      const initialLoad=rateCellSink!==undefined?observeBookingInitialLoad(page,context):null;
      const pageGuard=rateCellSink!==undefined?new BookingUiBlockGuard(page,initialLoad!,true):null;
      let rateCellRecord:Record<string,unknown>|null=null;
      let fixedCapture:Awaited<ReturnType<typeof captureBookingRateCells>>|null=null;
      let initialLoadReadiness:Awaited<ReturnType<NonNullable<typeof initialLoad>['waitForFreshQuiet']>>|null=null;
      const fixedProducts=panel?.products.filter(p=>p.sourcePropertyId===t.property_slug&&p.source==='booking');
      let uiBlock:ReturnType<typeof classifyBlock>=null,uiStateUnverified=false;
      let comparisonBaselineSamples: number | null = null;
      let firstComparisonText: { pageTitle: string; bodyText: string } | null = null;
      let loaded = false; let httpStatus = 0; let finalUrl = probeUrl; let pageTitle = ""; let bodyText = ""; let error = "";
      const documentObserver=rateCellSink!==undefined?await observeBookingCurrentDocument(page,initialLoad?.observationPhase):null;
      let documentProof:Awaited<ReturnType<NonNullable<typeof documentObserver>['bind']>>=null;
      let documentProofState:'NOT_MEASURED'|'BOUND_200'|'UNVERIFIED'|'CHANGED'='NOT_MEASURED';
      // Closed diagnostics only: do not retain request URLs, page text or errors.
      // This observes the existing gate; it grants no additional capture or HTTP permission.
      type CaptureEntryPhase='GOTO'|'BASELINE_WAIT'|'DOM_READ'|'SCREENSHOT'|'CAPTURE_GATE'|'CAPTURE';
      let phase:CaptureEntryPhase='GOTO';
      let entryReason:'NOT_REACHED'|'EVIDENCE_DISABLED'|'INITIAL_HTTP_NOT_200'|'CURRENT_DOCUMENT_UNVERIFIED'|'PAGE_BLOCKED'|'CAPTURE_CALLED'|'CAPTURE_FAILED'|'PRECAPTURE_EXCEPTION'='NOT_REACHED';
      let entryBlock:ReturnType<typeof classifyBlock>|'NOT_EVALUATED'='NOT_EVALUATED';
      let failurePhase:CaptureEntryPhase|null=null,navigationErrorClass:'NONE'|'TIMEOUT'|'NETWORK_ERROR'|'OTHER'|'NON_GOTO_FAILURE'='NONE',captureCalled=false;
      const mainDocumentStatuses:number[]=[];let responseOverflow=false,responseUnverified=false;
      const mainDocumentResponse=(response:Response)=>{
        try{const request=response.request();if(!request.isNavigationRequest()||request.frame()!==page.mainFrame())return;
          const status=response.status();if(!Number.isInteger(status)||status<100||status>599){responseUnverified=true;return;}
          if(mainDocumentStatuses.length<16)mainDocumentStatuses.push(status);else responseOverflow=true;
        }catch{responseUnverified=true;}
      };
      page.on('response',mainDocumentResponse);
      try {
        phase='CAPTURE_GATE';if(pageGuard)await pageGuard.prepareInformationRoutesBeforeNavigation();phase='GOTO';
        requireFutureStay(t.checkin, "booking", probeUrl);
        if(loopDiagnostics)loopDiagnostics['pagesStarted']=Number(loopDiagnostics['pagesStarted'])+1;
        const navigationTimeout=35_000;
        initialLoad?.beginNavigation?.(navigationTimeout);
        const resp = await page.goto(probeUrl, { waitUntil: "domcontentloaded", timeout: navigationTimeout });
        loaded = resp !== null; httpStatus = resp?.status() ?? 0;
        phase='BASELINE_WAIT';
        await page.waitForTimeout(5_000);
        if(rateCellSink!==undefined&&(httpStatus===200||httpStatus===202)){
          documentProof=await documentObserver!.bind({propertySlug:t.property_slug,checkin:t.checkin,checkout});
          documentProofState=documentProof?'BOUND_200':'UNVERIFIED';
        }
        const fence = async () => {
          try { await documentProof!.assertUnchanged(); }
          catch { documentProofState = 'CHANGED'; pageGuard?.failInformationCleanup(); throw Error('CURRENT_DOCUMENT_CHANGED'); }
        };
        phase='DOM_READ';
        const bodyDeadline = performance.now() + 8_000;
        if(documentProof && initialLoad && pageGuard?.stateVerified && !pageGuard.hardStop && !pageGuard.reason){
          await initialLoad.settleBeforeSample?.(bodyDeadline);
          await fence();
        }
        finalUrl = page.url();
        const baselineTitle = await page.title().catch(() => null);
        pageTitle = baselineTitle ?? "";
        const remaining = bodyDeadline - performance.now();
        const baselineBody = remaining > 0 ? await page.locator("body").innerText({ timeout: Math.max(1,Math.floor(remaining)) }).catch(() => null) : null;
        bodyText = baselineBody ?? "";
        if (documentProof && pageGuard && baselineTitle !== null && baselineBody !== null && t.reason_codes.includes('LISTING_COMPARISON_REVISIT')) {
          firstComparisonText = { pageTitle, bodyText };
          const sample = await readComparisonBaseline({
            page, target, checkin: t.checkin, checkout, finalUrl, assertSameDocument: fence,
            guardClear: () => pageGuard.stateVerified && !pageGuard.hardStop && pageGuard.reason === null
          }, firstComparisonText, bodyDeadline);
          pageTitle = sample.pageTitle; bodyText = sample.bodyText;
          uiBlock = sample.block; comparisonBaselineSamples = sample.samples;
        }
        // Baseline screenshots may load ordinary page resources. Take them before
        // the information guard, which must remain strict through page close.
        phase='SCREENSHOT';
        await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => undefined);
        if(documentProof&&initialLoad&&pageGuard?.stateVerified&&!pageGuard.hardStop&&!pageGuard.reason&&performance.now()<bodyDeadline-2000){
          await initialLoad.settleBeforeSample?.(bodyDeadline);
        }
        phase='CAPTURE_GATE';
        if(documentProof)await fence();
        entryBlock=rateCellSink!==undefined&&documentProof?uiBlock??classifyBlock(200,`${pageTitle}\n${bodyText}`):'NOT_EVALUATED';
        entryReason=rateCellSink===undefined?'EVIDENCE_DISABLED':!documentProof?(httpStatus!==200?'INITIAL_HTTP_NOT_200':'CURRENT_DOCUMENT_UNVERIFIED'):entryBlock!==null?'PAGE_BLOCKED':'CAPTURE_CALLED';
        if(rateCellSink!==undefined&&documentProof&&entryBlock===null){
          await pageGuard!.requireClear();
          // Passive DOM prechecks precede the single fresh wait at the actual
          // information-arm boundary. The observer stays through route install.
          try{
            phase='CAPTURE';captureCalled=true;
            const capture=await captureBookingRateCells(page,{propertySlug:t.property_slug,checkin:t.checkin,checkout,observedAt:new Date().toISOString(),adoptionPolicy:'BOOKING_2P_ADOPTION_V2'},3,pageGuard!,fixedProducts?.length?fixedProducts:undefined,{assertUnchanged:fence,stopLoadedFetches:documentProof.stopLoadedFetches});
            await fence();
            fixedCapture=capture;
            uiBlock=capture.blockReason;uiStateUnverified=!capture.blockStateVerified;
            const capturePath=join(artifactDir,'selected_rate_cells_v1.json'),bytes=JSON.stringify(capture)+'\n';writeFileSync(capturePath,bytes,{encoding:'utf8',flag:'wx'});
            const derived=capture.cells.map(c=>deriveBookingRateCell(capture,c));
            rateCellRecord={propertySlug:t.property_slug,stayDate:t.checkin,capturePath,rawSha256:createHash('sha256').update(bytes).digest('hex'),captureSha256:capture.captureSha256,httpStatus:200,parserVersion:capture.parserVersion,cells:capture.cells.length,boundProducts:derived.filter(c=>c.tupleAndProductBound).length,problems:capture.problems,blockReason:capture.blockReason,blockStateVerified:capture.blockStateVerified,marketPriceEligible:false};
            if(pageGuard?.initialLoadReadiness&&pageGuard.initialLoadReadiness.status!=='QUIET_BEFORE_INFORMATION')rateCellRecord['status']='INITIAL_LOAD_NOT_QUIESCENT_NO_INFORMATION';

          }catch{entryReason='CAPTURE_FAILED';rateCellRecord={propertySlug:t.property_slug,stayDate:t.checkin,status:'CAPTURE_FAILED',marketPriceEligible:false};}
        }
      } catch (caught) {
        if (caught instanceof InvalidCollectionStay) {
          rateCellSink?.push({ propertySlug: t.property_slug, stayDate: t.checkin, status: "CHECKIN_REFUSED_NO_NETWORK", marketPriceEligible: false });
          continue;
        }
        failurePhase=phase;entryReason='PRECAPTURE_EXCEPTION';
        if(phase!=='GOTO')navigationErrorClass='NON_GOTO_FAILURE';
        else{const message=caught instanceof Error?caught.message:'';navigationErrorClass=caught instanceof Error&&(caught.name==='TimeoutError'||/timeout/iu.test(message))?'TIMEOUT':/net::ERR_[A-Z_]+/u.test(message)?'NETWORK_ERROR':'OTHER';}
        error = toSingleLine(caught instanceof Error ? caught.message : String(caught)); finalUrl = page.url() || probeUrl;
      }
      finally {
        page.off('response',mainDocumentResponse);
        // Separate protocol snapshot, taken before detaching the existing observer.
        // Never clear a pending request or admit a row from these counters.
        if(rateCellRecord&&documentObserver){
          try{rateCellRecord['protocolPostFetch']=documentObserver.postFetchDiagnostics();}
          catch{rateCellRecord['protocolPostFetch']=null;}
        }
        await documentProof?.dispose().catch(()=>undefined);
        await documentObserver?.dispose().catch(()=>{pageGuard?.failInformationCleanup();});
        initialLoad?.dispose();
        if(pageGuard)await pageGuard.checkpoint();
        if(pageGuard)await pageGuard.closeReadOnlyInformationPage().catch(()=>undefined);else await terminateOwnedBookingBrowser(browser);
        if(pageGuard){
          await pageGuard.finishReadOnlyInformation().catch(()=>undefined);
          uiBlock=pageGuard.reason??uiBlock;uiStateUnverified||=!pageGuard.stateVerified;
          initialLoadReadiness=pageGuard.initialLoadReadiness;
          if(rateCellRecord){rateCellRecord['initialLoadReadiness']=initialLoadReadiness;rateCellRecord['initialLoadReadinessPhase']=initialLoadReadiness?'IMMEDIATELY_BEFORE_INFORMATION_ARM':null;rateCellRecord['initialLoadHandoffVerified']=pageGuard.initialLoadHandoffVerified;rateCellRecord['pageFinalBlockReason']=uiBlock;rateCellRecord['pageFinalBlockStateVerified']=!uiStateUnverified;rateCellRecord['informationRequestRefused']=pageGuard.informationRequestRefused;rateCellRecord['informationDeniedRequest']=pageGuard.informationDeniedRequest;rateCellRecord['observedDeniedRequestPhase']=pageGuard.observedDeniedRequestPhase;rateCellRecord['informationFailureCode']=pageGuard.informationFailureCode;}
          pageGuard.dispose();
        }
      }
      // A later DOM sample cannot contribute a price if its final document or source guard failed.
      if (firstComparisonText && (uiStateUnverified || uiBlock || pageGuard?.hardStop || documentProofState !== 'BOUND_200')) {
        pageTitle = firstComparisonText.pageTitle;
        bodyText = firstComparisonText.bodyText;
      }
      let signals = analyzeBookingRenderedDomSignals({ target, checkin: t.checkin, checkout, loaded, httpStatus, finalUrl, pageTitle, bodyText, error });
      // A fixed-plan miss can remove a real offer. Only the unfiltered property
      // view may establish that this channel has no observed availability.
      const unfilteredNoOffer=signals.soldOutOrUnavailableDetected&&signals.primaryPriceCandidate===null;
      if(fixedProducts?.length===1){const selected=selectFixedTwoPersonSignals(signals,fixedCapture,fixedProducts[0]!,uiBlock,!uiStateUnverified);signals=selected.signals;if(rateCellRecord)rateCellRecord['fixedProductSelection']=selected.status;}
      if(rateCellRecord&&fixedCapture&&fixedCapture.cells.length&&!fixedProducts?.length&&documentProofState==='BOUND_200'&&
          pageGuard?.initialLoadHandoffVerified===true&&!pageGuard.hardStop&&pageGuard.informationDiagnostics.termination.verified===true){
        const choice=selectFixedTwoPersonSignals(signals,fixedCapture,null,uiBlock,!uiStateUnverified,200);
        signals=choice.signals;rateCellRecord['listingSelection']=choice.status;
      }
      if(rateCellSink){
        const record=rateCellRecord??{propertySlug:t.property_slug,stayDate:t.checkin,status:'NO_SELECTED_CAPTURE',marketPriceEligible:false};
        Object.assign(record,{attemptedNetwork:true,completedAt:new Date().toISOString(),pageFinalBlockReason:uiBlock,pageFinalBlockStateVerified:!uiStateUnverified});
        record['captureEntryDiagnostics']={schema:'BOOKING_CAPTURE_ENTRY_DIAGNOSTICS_V1',loaded,initialHttpStatus:Number.isInteger(httpStatus)&&httpStatus>=0&&httpStatus<=599?httpStatus:null,phase,reason:entryReason,preCaptureBlock:entryBlock,failurePhase,navigationErrorClass,captureCalled,mainDocumentStatuses,responseOverflow,responseUnverified};
        record['currentDocumentHttpProof']={schema:'BOOKING_CURRENT_DOCUMENT_HTTP_PROOF_V1',status:documentProofState,responseStatus:documentProofState==='BOUND_200'?200:null};
        if(comparisonBaselineSamples!==null)record['comparisonBaselineSamples']=comparisonBaselineSamples;
        if(pageGuard)record['informationDiagnostics']=pageGuard.informationDiagnostics;
        if(pageGuard)record['initialRouteCausalDiagnostics']=pageGuard.initialRouteCausalDiagnostics;
        rateCellSink.push(record);
        rateCellRecord=record;
      }
      const domRow: BookingRenderedDomRow = buildBookingRenderedDomRow({ target, checkin: t.checkin, checkout, probeUrl, signals, debugArtifactPath: artifactDir });
      const previewRow=toPreviewRow(domRow, { screenshotPath, debugPath: artifactDir, collectedAtJst });
      if(rateCellSink)previewRow.selected_public_price_verified=false;
      rows.push(previewRow);
      if(rateCellRecord){
        const admitted=!!fixedCapture&&documentProofState==='BOUND_200'&&!uiBlock&&!uiStateUnverified&&
          pageGuard?.initialLoadHandoffVerified===true&&pageGuard.informationFailureCode===null&&
          !pageGuard.hardStop&&pageGuard.informationDiagnostics.termination.verified===true;
        if(admitted&&unfilteredNoOffer&&fixedCapture?.channelZero&&previewRow.primary_price_numeric===null&&previewRow.availability_status==='sold_out_or_unavailable'){
          rateCellRecord['unfilteredNoOffer']=true;rateCellRecord['channelZero']=true;previewRow.channel_zero_verified=true;
        }
        if(fixedCapture)rateCellRecord['directionalRow']=directionalBookingReceipt(fixedCapture,previewRow.primary_price_numeric,previewRow.primary_room_name,previewRow.primary_room_card_text);
        previewRow.selected_public_price_verified=admitted&&!!rateCellRecord['directionalRow'];
        rateCellRecord['previewRowPolicyDiagnostics']=buildBookingPreviewRowPolicyDiagnostics(previewRow);
      }
      writeFileSync(join(artifactDir, "probe_url_sanitized.txt"), sanitizeBookingUrl(probeUrl), "utf8");
      // Evidence sidecar (ZMI_EVIDENCE_SIDECAR_ENABLED=1 only): keep what this extractor already parsed -- no new request.
      if (evidenceSink !== undefined) captureBookingEvidence(evidenceSink, artifactDir, { slug: t.property_slug, checkin: t.checkin, checkout, collectedAtJst, probeUrl, signals });

      // Detect a rate-limit/block signal and back off (never bypass). Stop early
      // after repeated consecutive blocks so the higher volume stays polite.
      const block = uiBlock ?? classifyBlock(httpStatus, `${pageTitle}\n${bodyText}\n${error}`);
      if(pageGuard?.hardStop||block!==null){if(loopDiagnostics)Object.assign(loopDiagnostics,{status:'STOPPED',stoppedAfterTargetOrdinal:index,unvisitedTargets:targets.length-index,stopReason:block!==null?'HTTP_OR_UI_BLOCK':'INFORMATION_GUARD_FAILURE',informationFailureCode:pageGuard?.informationFailureCode??null});await sleep(backoffDelayMs(backoffAttempt));break;} // Actual restriction, abort/guard/cleanup failure stops; page-local insufficient evidence does not.
      if (block !== null) {
        consecutiveBlocks += 1;
        await sleep(backoffDelayMs(backoffAttempt));
        backoffAttempt += 1;
        if (shouldEarlyStop(consecutiveBlocks)) break;
      } else {
        consecutiveBlocks = 0;
        backoffAttempt = 0;
      }
      }finally{
        // Setup/capture exceptions also end only this captured owned process.
        // Termination is single-attempt; no graceful fallback or blind retry.
        if(!ownedBookingBrowserStatus(browser).terminationStarted)await terminateOwnedBookingBrowser(browser);
      }
    }
  } catch(error){if(loopDiagnostics)Object.assign(loopDiagnostics,{status:'ERROR',stoppedAfterTargetOrdinal:index,unvisitedTargets:targets.length-index,stopReason:'COLLECTOR_EXCEPTION'});throw error;
  }
  if(loopDiagnostics&&loopDiagnostics['status']==='RUNNING')loopDiagnostics['status']='COMPLETE';
  return rows;
}

/** Sidecar export after an ACCEPTED history append. Never throws into the run: a failure is reported, history is untouched. */
function exportEvidenceSidecar(acceptedRows: ReadonlyArray<{ rowId: string; rowHash: string; shardMonth: string; checkin: string; checkout: string; collectedAtJst: string; sourceSlugOrCode: string; source: string; debugArtifactPath: string; normalizedTotalPrice: number | null; sourcePrimaryPrice: number | null; isPriceExcludedFromDp: boolean; availabilityStatus: string }>,
  bookingCaptures: readonly BookingCaptureRef[], runId: string): Record<string, unknown> {
  try {
    const read = guardedReader([DEBUG_ROOT]);
    const built = buildEvidenceForAcceptedRows({ acceptedRows, bookingCaptures, runId, read });
    const res = appendEvidenceSidecar(built.records, MARKET_EVIDENCE_SIDECAR_DIR);
    return { status: evidenceExportStatus(acceptedRows.length, built, res), accepted_rows: acceptedRows.length, records_built: built.records.length,
      written: res.written, identical: res.identical, conflicts: res.conflicts, tampered_shards: res.tamperedShards, locked_shards: res.lockedShards, rejected: built.rejected };
  } catch (caught) { return { status: "ERROR_NO_EFFECT_ON_HISTORY", error: caught instanceof Error ? caught.message : String(caught) }; }
}

function nextDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

async function run(): Promise<void> {
  const jst = rotatingCollectorClock(new Date());
  const ts = jst.runStamp;
  const runId = `auto_runner_market_refresh_rotating_${ts}`;
  mkdirSync(resolve(REPORT_DIR), { recursive: true });
  const debugPath = resolve(DEBUG_ROOT, ts);
  mkdirSync(debugPath, { recursive: true });

  const quoteReference=loadCurrentCollectorQuoteReference(process.env);
  const env=quoteReference.current()?quoteReference.env:quoteReference.heldEnv;
  const multiplier = resolveCrawlVolumeMultiplier(env);
  const caps = scaledRotatingCaps(multiplier);
  const nearTermDenseDays = resolveNearTermDenseDays(env);
  const forced = resolveForcedCheckinDates(env);
  if (forced.invalid.length > 0) console.warn(`warning_invalid_forced_checkin_dates=${forced.invalid.join(",")}`);
  const dryRun = env["ZMI_ROTATING_DRY_RUN"] === "1";
  const evidenceOn = isEvidenceSidecarEnabled(env);
  const rateCellsOn=env['ZMI_RATE_CELL_EVIDENCE_ENABLED']==='1'||env['ZMI_2P_QUALITY_ENABLED']==='1',rateCellCaptures:Array<Record<string,unknown>>=[];
  // Record this run's source observations; never infer a past producer from a later checkout.
  const producerStarted=rateCellsOn?observeCollectorSource():null;
  const bookingEvidence: BookingCaptureRef[] = [];
  const bookingCollectionDiagnostics:Record<string,unknown>={schema:'BOOKING_COLLECTION_LOOP_DIAGNOSTICS_V1',status:'NOT_RUN'};
  let evidenceSidecar: Record<string, unknown> = { status: "NOT_RUN" };
  let optionalJalanStatus='NOT_RUN';
  let curvePublication:Record<string,unknown>={status:'NOT_RUN'};
  let twoPersonAdmission:ReturnType<typeof recordTwoPersonMarketAdmission>={status:"NOT_RUN",eligibleRows:0};
  const liveGates = bookingPrimaryLiveGates(env);
  const rotationEnabled = env["PLANNER_ROTATION_ENABLED"] === "1";
  const liveMode = !dryRun && liveGates && rotationEnabled;

  const preflight = readState();
  // 冬季レーンは gate (ZMI_WINTER_SALES_LANE_ENABLED=1 かつ multiplier>=4) のときだけ。
  // 無効時は manifest 読込も ledger 書込みもせず、旧 planner と同一配分。
  const winterLaneEnabled = resolveWinterSalesLaneEnabled(env);
  const demandConfig: RotatingDemandConfig = { ...DEMAND_CONFIG, peak_periods: DEMAND_CONFIG.peak_periods.map((p) => (p.code === "ski_season" ? { ...p, from: skiSeasonWindowFor(winterLaneEnabled).from, to: skiSeasonWindowFor(winterLaneEnabled).to } : p)) };
  if (env["ZMI_WINTER_SALES_LANE_ENABLED"] === "1" && !winterLaneEnabled) console.warn(`warning_winter_sales_lane_disabled_multiplier_lt_4:multiplier=${multiplier}`);
  // 冬季販売 manifest (read-only)。欠落/stale/不正は全冬季日 WARM (販売中扱いにしない)。
  const winterScope = winterLaneEnabled ? loadWinterSalesScope(env) : undefined;
  if (winterScope?.warning != null) console.warn(`warning_${winterScope.warning}`);
  const winterLedger = winterLaneEnabled ? readWinterTransitionLedger() : new Set<string>();
  // default OFF: far-lead ACTIVE refresh + 自館専用予約 / 比較施設セット (registry_v0 既定)。
  const winterActiveRefresh = resolveWinterActiveRefreshEnabled(env);
  const winterComparableSet = resolveWinterComparableSet(env);
  const lastCollectedAt=readLastCollectedAt();
  const planInput = {
    winterLaneEnabled,
    ...(winterActiveRefresh ? { winterActiveRefresh } : {}),
    ...(winterComparableSet !== "registry_v0" ? { winterComparableSet } : {}),
    ...(winterScope !== undefined ? { winterScope } : {}),
    winterTransitionAttempted: winterLedger,
    runDateIso: jst.date,
    nowIso: jst.exactIso,
    slotHourJst: jst.hour,
    liveTargets: liveTargets(),
    config: demandConfig,
    lastCollectedAt,
    nearTermDenseDays,
    forcedDates: forced.valid
  };
  const plan: RotatingPlan = buildRotatingPlan({ ...planInput, caps });
  const quoteLane=resolvePricingQuoteLane(env,{now:()=>new Date(),runDate:jst.date,legacyTargets:plan.selected,caps,config:demandConfig,properties:planInput.liveTargets,lastCollectedAt});
  let selectedTargets=liveMode?enabledCollectionTargets(quoteLane.targets,env):quoteLane.targets;
  // Baseline (multiplier=1) plan for before/after reporting (no extra collection).
  const planBefore: RotatingPlan = buildRotatingPlan({ ...planInput, caps: scaledRotatingCaps(1) });
  // 6/25-style regression visibility: is the spot-check date in candidates/selected?
  const SPOT_CHECK_DATE = "2026-06-25";
  const sixCandidate = plan.candidate_count > 0
    ? candidateStayDates(jst.date, demandConfig, { researchWindow: skiSeasonWindowFor(winterLaneEnabled), nearTermDenseDays, forcedDates: forced.valid }).some((d) => d.stayDate === SPOT_CHECK_DATE)
    : false;
  const sixSelectedOrBoosted = selectedTargets.some((t) => t.stay_date === SPOT_CHECK_DATE) || forced.valid.includes(SPOT_CHECK_DATE);

  // transition の cooldown 上書きは世代ごとに 1 回: live で選ばれた時点で記録 (dry-run は記録しない)。
  if (!quoteLane.enabled && winterLaneEnabled && liveMode && plan.winter_lane.transition_keys_selected.length > 0) {
    writeWinterTransitionLedger(new Set([...winterLedger, ...plan.winter_lane.transition_keys_selected]));
  }

  let decision = dryRun || !liveMode ? "rotating_market_refresh_dry_run_ready" : "rotating_market_refresh_pending";
  let rowsAppended = 0;
  let appendPlan: AppendPlan | null = null;
  let dbSynced = false;
  let trustedAppend: TrustedAppendResult | null = null;
  let aiContextRefreshed = false;
  let chatgptPublished = false;
  let releaseUrl = "";
  let liveExecuted = false;
  // E0: real source-block/captcha reporting. In dry-run no collection happens,
  // so there is no source to be blocked — the flag stays false legitimately.
  let sourceBlockReport: SourceBlockReport = {
    source_block_or_captcha_detected: false,
    booking_source_level_captcha_or_block: false,
    jalan_source_level_captcha_or_block: false,
    blocked_or_captcha_rejected_rows_count: 0
  };

  if (liveMode) {
    const publication=beginNormalCurvePublication(env,{runId,root:process.cwd()},quoteLane.requestSnapshot);curvePublication={status:publication.status};
    if(publication.status==='HELD_SOURCE_OR_PUBLICATION_UNVERIFIED')selectedTargets=selectedTargets.filter(t=>t.source!=='booking');
    try {
    liveExecuted = selectedTargets.length>0;
    const bookingTargets = selectedTargets.filter((t) => t.source === "booking");
    const jalanRotating = selectedTargets.filter((t) => t.source === "jalan");
    const bookingRows = await collectBookingLive(bookingTargets, debugPath, jst.iso, evidenceOn ? bookingEvidence : undefined,rateCellsOn?rateCellCaptures:undefined,quoteLane.reserve?(target,at)=>quoteReference.current()&&quoteLane.reserve!(target,at):undefined,readCaptureTwoPersonPanel(env),publication.session?(property,date)=>normalCurveAttempt(publication.session,property,date):undefined,bookingCollectionDiagnostics);
    const jalanMatrix = buildJalanMatrixFromPlannerTargets(jalanRotating.map((t) => ({ source: "jalan" as const, property_slug: t.property_slug, canonical_property_name: t.canonical_property_name, stay_date: t.stay_date })));
    const jalanRows: JalanImprovedPreviewRow[] = [];
    const optionalJalan=await optionalSecondaryCollection(async()=>{
    const browser = jalanMatrix.targets.length>0?await chromium.launch({ headless: true }):null;
    try {
      if(browser===null&&jalanMatrix.targets.length>0)throw Error("JALAN_BROWSER_UNAVAILABLE");
      ensureJalanDebugDirs(resolve(debugPath, "jalan"));
      let jalanConsecutiveBlocks = 0;
      let jalanBackoffAttempt = 0;
      let jalanIndex = 0;
      for (const target of jalanMatrix.targets) {
        if (jalanIndex > 0) await sleep(jitterDelayMs());
        jalanIndex += 1;
        if (!isFutureStay(target.checkin)) continue;
        const res = await collectTarget({ browser:browser!, target, runId, checkedAt: jst.iso, debugPath: resolve(debugPath, "jalan"), reportPath: "", csvPath: "" });
        jalanRows.push(res.row);

        // Detect a rate-limit/block signal and back off; stop early after repeats.
        const blockText = `${res.row.warning_flags};${res.row.error_reason};${res.pageResult.final_status}`;
        const block = classifyBlock(res.pageResult.http_status, blockText);
        if (block !== null) {
          jalanConsecutiveBlocks += 1;
          await sleep(backoffDelayMs(jalanBackoffAttempt));
          jalanBackoffAttempt += 1;
          if (shouldEarlyStop(jalanConsecutiveBlocks)) break;
        } else {
          jalanConsecutiveBlocks = 0;
          jalanBackoffAttempt = 0;
        }
      }
    } finally { await browser?.close().catch(() => undefined); }
    return true;
    });optionalJalanStatus=jalanMatrix.targets.length>0?optionalJalan.status:'NOT_SELECTED';

    // Source-level page caps must match the rotating per-run caps (16X-F: 12/12),
    // not the legacy 09:00-runner defaults (Booking 9), or a full source would be
    // rejected as page_cap_exceeded.
    const bookingCheck = buildBookingSourceLevelCheck(bookingRows, caps.booking_pages_per_run);
    const jalanCheck = buildJalanSourceLevelCheck(jalanRows, caps.jalan_pages_per_run);
    appendPlan = buildAppendPlan({ appendDayJst: collectionDay(), bookingRows, jalanRows, existingKeys: readExistingKeys(), bookingSourceCheck: bookingCheck, jalanSourceCheck: jalanCheck, bookingReportPath: "", bookingCsvPath: "" });
    sourceBlockReport = buildSourceBlockReport({ bookingSourceCheck: bookingCheck, jalanSourceCheck: jalanCheck, rejectedRows: appendPlan.rejected_rows });

    if (quoteReference.current() && appendPlan.append_allowed && appendPlan.new_row_count > 0) {
      // Append and DB mirror in this process under the shared history-writer
      // lock; only the rows this append wrote can reach the DB (P0-G2).
      trustedAppend = trustedAppendAndMirror({
        historyDir: HISTORY_DIR, dbPath: DB_PATH, runId, generatedAtJst: jst.iso, rows: appendPlan.approved_rows, captureDir: debugPath,
        mirrorEnabled: env[TRUSTED_MIRROR_FLAG] === "1", legacyAppendLock: "hold", maxRows: caps.total_pages_per_run,
        write: (rows) => { appendHistoryRowsAtomic({ rows, historyDir: HISTORY_DIR, backupDir: resolve(HISTORY_DIR, ".backup", runId), historyBefore: preflight.history_rows }); }
      });
      rowsAppended = trustedAppend.rows_appended;
      // Evidence only for W: rows this run actually appended (not ones another job added first).
      if (evidenceOn && rowsAppended > 0) evidenceSidecar = exportEvidenceSidecar(rowsActuallyAppended(appendPlan.approved_rows, trustedAppend), bookingEvidence, runId);
      dbSynced = isVerifiedTrustedMirror(trustedAppend);
      if (dbSynced) { const ctx = runCmd("npm", ["run", "build:ai-context-packs"]); aiContextRefreshed = ctx.status === 0; }
    } else {
      // No-change run: nothing to write, but "synced" still needs a read-only
      // exact-mirror check (gate off) rather than being assumed.
      const check = runCmd("npm", ["run", "sync:history-to-db:fresh"], { HISTORY_TO_DB_SYNC: "" });
      dbSynced = check.status === 0 && String(check.parsed["mirror_exact_match"] ?? "") === "true" && Number(check.parsed["history_count"]) === preflight.history_rows;
      aiContextRefreshed = dbSynced;
    }

    // Record denial watermarks even when no canonical row was appended. Reservation refusal is not an observation.
    twoPersonAdmission=recordTwoPersonMarketAdmission(env,{runId,now:new Date().toISOString(),root:process.cwd(),captureDir:debugPath,dbPath:DB_PATH,mirrorExact:dbSynced&&quoteReference.current(),
      rows:quoteReference.current()&&trustedAppend&&appendPlan?rowsActuallyAppended(appendPlan.approved_rows,trustedAppend):[],captures:rateCellCaptures});
    if(publication.session&&quoteReference.current())curvePublication=finishNormalCurvePublication(publication.session,twoPersonAdmission);
    const post = readState();
    const aligned = dbSynced && aiContextRefreshed && post.history_rows === post.db_rows && post.db_rows === post.ai_context_rows && post.duplicate_row_id_count === 0;
    decision = aligned ? "rotating_market_refresh_success" : "rotating_market_refresh_partial_success";

    // Publish only when gated AND aligned AND gh available.
    if (quoteReference.current() && env["PUBLISH_CHATGPT_DB"] === "1" && aligned) {
      const pub = runCmd("npm", ["run", "publish:chatgpt-db"]);
      chatgptPublished = pub.status === 0 && String(pub.parsed["decision"] ?? "").includes("ready");
      releaseUrl = String(pub.parsed["release_url"] ?? "");
    }
    } finally {closeNormalCurvePublication(publication.session);}
  }

  const post = readState();
  if(!quoteReference.current()){decision='rotating_market_refresh_reference_config_unverified';process.exitCode=1;}
  const out = {
    run_id: runId, generated_at_jst: jst.iso, decision, dry_run: dryRun || !liveMode,
    ...(producerStarted?{producer_observation:bindCollectorProducerEvidence(runId,producerStarted,observeCollectorSource())}:{}),
    crawl_volume_multiplier: multiplier,
    near_term_dense_days: nearTermDenseDays,
    forced_checkin_dates: forced.valid.join(","),
    invalid_forced_checkin_dates: forced.invalid.join(","),
    slot_key: plan.slot_key, slot_index: plan.slot_index,
    live_collection_executed: liveExecuted,
    booking_pages: selectedTargets.filter((t) => t.source === "booking").length,
    jalan_pages: selectedTargets.filter((t) => t.source === "jalan").length,
    planned_requests: selectedTargets.length,
    optional_jalan_collection_status:optionalJalanStatus,
    planned_requests_before: planBefore.selected.length,
    planned_requests_after: selectedTargets.length,
    near_term_dense_candidate_count: plan.near_term_dense_candidate_count,
    near_term_dense_selected_count: plan.near_term_dense_selected_count,
    ordinary_weekday_near_term_candidate_count: plan.ordinary_weekday_near_term_candidate_count,
    ordinary_weekday_near_term_selected_count: plan.ordinary_weekday_near_term_selected_count,
    forced_checkin_candidate_count: plan.forced_checkin_candidate_count,
    forced_checkin_selected_count: plan.forced_checkin_selected_count,
    six_25_candidate_included: sixCandidate,
    six_25_selected_or_priority_boosted: sixSelectedOrBoosted,
    candidate_only_included: 0,
    unverified_targets_included: 0,
    rows_appended: rowsAppended,
    skipped_identical_rows: appendPlan?.skipped_identical_rows ?? 0,
    intraday_rows: appendPlan?.intraday_rows?.length ?? 0,
    hard_conflicts: appendPlan?.hard_conflicts?.length ?? 0,
    rejected_rows_by_reason: countRejected(appendPlan),
    price_sanity_excluded_count: appendPlan?.price_sanity_excluded_records.length ?? 0,
    price_sanity_excluded_records: appendPlan?.price_sanity_excluded_records ?? [],
    db_synced: dbSynced, trusted_append: trustedAppend,
    trusted_append_status: trustedAppend?.status ?? "not_run", trusted_append_unsaved_rows: trustedAppend?.unsaved_row_ids.length ?? 0, ai_context_refreshed: aiContextRefreshed, chatgpt_db_published: chatgptPublished, release_url: releaseUrl,
    history_rows: post.history_rows, db_rows: post.db_rows, ai_context_rows: post.ai_context_rows, duplicate_row_id_count: post.duplicate_row_id_count,
    selected_targets_by_source: plan.selected_by_source, selected_targets_by_bucket: plan.selected_by_bucket, selected_targets_by_tier: plan.selected_by_tier,
    selected_distinct_properties_by_source: plan.selected_distinct_properties_by_source,
    selected_distinct_stay_dates: plan.selected_distinct_stay_dates,
    selected_targets_by_property: plan.selected_targets_by_property,
    property_diversity_warning: plan.property_diversity_warning,
    excluded_by_cooldown: plan.excluded_by_cooldown.length, excluded_by_cap: plan.excluded_by_cap,
    excluded_by_property_diversity_cap: plan.excluded_by_property_diversity_cap,
    excluded_missing_mapping: 0,
    source_block_or_captcha_detected: sourceBlockReport.source_block_or_captcha_detected,
    booking_source_level_captcha_or_block: sourceBlockReport.booking_source_level_captcha_or_block,
    jalan_source_level_captcha_or_block: sourceBlockReport.jalan_source_level_captcha_or_block,
    blocked_or_captcha_rejected_rows_count: sourceBlockReport.blocked_or_captcha_rejected_rows_count,
    pricing_output_generated: false, pms_output_generated: false,
    winter_sales_lane_enabled: winterLaneEnabled,
    ...(evidenceOn ? { evidence_sidecar: evidenceSidecar } : {}),
    ...(env['ZMI_2P_CURVE_PUBLICATION_ENABLED']==='1'?{two_person_curve_publication:curvePublication}:{}),
    ...(env['ZMI_2P_QUALITY_ENABLED']==='1'?{two_person_admission:twoPersonAdmission}:{}),
    ...(rateCellsOn?{rate_cell_evidence:{schema:'ZMI_BOOKING_RATE_CELLS_V1',captures:rateCellCaptures,marketPriceEligible:false},booking_collection_lifecycle:bookingCollectionDiagnostics}:{}),
    winter_sales_scope_status: winterScope?.status ?? "lane_disabled",
    winter_lane_budget_per_run: plan.winter_lane.lane_budget_per_run,
    winter_lane_selected: plan.winter_lane.selected_count,
    winter_lane_required_pages_per_day: plan.winter_lane.required_pages_per_day,
    winter_lane_active_dates: plan.winter_lane.active_dates,
    winter_lane_warm_dates: plan.winter_lane.warm_dates,
    winter_lane: plan.winter_lane,
    caps: plan.caps,
    theoretical_daily_page_capacity: DAILY_PAGE_CAPACITY.theoretical_daily_page_capacity,
    booking_daily_capacity: DAILY_PAGE_CAPACITY.booking_daily_capacity,
    jalan_daily_capacity: DAILY_PAGE_CAPACITY.jalan_daily_capacity,
    ...(quoteLane.enabled?{...quoteSelectionMetrics(selectedTargets),collection_planner:'USEFUL_QUOTES_V1',useful_quote_lane:{status:quoteLane.status,diagnostics:quoteLane.diagnostics},legacy_rotating_plan:plan,
      near_term_dense_candidate_count:null,ordinary_weekday_near_term_candidate_count:null,forced_checkin_candidate_count:null,
      excluded_by_cooldown:quoteLane.diagnostics?.excluded['EXISTING_24H_REQUEST_COOLDOWN']??null,
      excluded_by_cap:quoteLane.diagnostics?quoteLane.diagnostics.candidates-selectedTargets.length:null,excluded_by_property_diversity_cap:null,
      winter_lane_budget_per_run:0,winter_lane_required_pages_per_day:0,winter_lane_active_dates:0,winter_lane_warm_dates:0,
      winter_lane:{status:'REPLACED_BY_ACTUAL_PRICING_SCOPE',selected_count:0}}:{}),
    quote_reference_configuration:quoteReference.diagnostic(),
    selected_targets: selectedTargets,
    report_path: resolve(REPORT_DIR, `${runId}.md`), json_path: resolve(REPORT_DIR, `${runId}.json`), csv_path: resolve(REPORT_DIR, `${runId}.csv`), debug_artifact_path: debugPath
  };

  writeJson(out.json_path, out);
  writeFileSync(out.csv_path, renderCsv(selectedTargets), "utf8");
  writeFileSync(out.report_path, renderReport(out), "utf8");
  writeJson(resolve(debugPath, "rotating_plan.json"), quoteLane.enabled?{legacyPlan:plan,actualTargets:selectedTargets,usefulQuoteLane:quoteLane.diagnostics,status:quoteLane.status}:plan);

  // A reference change during report I/O must become a failed final report before
  // any listing publication can bind it. No previously published report is edited.
  const referenceFinalCurrent=quoteReference.current();
  if(!referenceFinalCurrent){
    out.decision='rotating_market_refresh_reference_config_unverified';
    out.quote_reference_configuration=quoteReference.diagnostic();process.exitCode=1;
    writeJson(out.json_path,out);
    writeFileSync(out.report_path,renderReport(out),'utf8');
  }
  // Separate listing estimand; its immutable receipt binds the now-final report.
  if(liveMode&&referenceFinalCurrent){const listing=recordNormalObservedListingDiagnostic(env,{root:process.cwd(),runId,reportPath:out.json_path,dbPath:resolve(DB_PATH),mirrorExact:dbSynced,selectedRequestCurrent:()=>quoteReference.current()&&quoteLane.requestSnapshot?.isCurrent()===true},value=>writeFileSync(resolve(debugPath,'observed_listing_publication.json'),JSON.stringify(value)+'\n',{flag:'wx',mode:0o600}));
    if(listing.status!=='DISABLED')console.log('observed_listing_publication_status='+listing.status);}

  for (const [k, v] of Object.entries(out)) {
    if (typeof v === "object") continue;
    console.log(`${k}=${typeof v === "boolean" ? v : v}`);
  }
  // Collected rows that are in neither history nor a saved capture (or were not
  // appended at all) make the run fail visibly.
  if (trustedAppend !== null && !isTrustedAppendCollected(trustedAppend)) process.exitCode = 1;
}

function readExistingKeys(): ExistingHistoryKey[] {
  const keys: ExistingHistoryKey[] = [];
  if (!existsSync(HISTORY_DIR)) return keys;
  for (const { header: h, rows } of readHistoryShards(HISTORY_DIR)) {
    const ri = h.indexOf("row_id"); const hi = h.indexOf("row_hash"); const si = h.indexOf("shard_month");
    const pi = h.indexOf("normalized_total_price"); const ai = h.indexOf("availability_status"); const bi = h.indexOf("basis_confidence");
    const ddi = h.indexOf("is_price_usable_for_dp_directional"); const dei = h.indexOf("is_price_excluded_from_dp");
    for (const c of rows) {
      const rawPrice = pi >= 0 ? (c[pi] ?? "") : "";
      keys.push({ row_id: c[ri] ?? "", row_hash: c[hi] ?? "", shard_month: c[si] ?? "", normalized_total_price: rawPrice.trim() === "" ? null : Number(rawPrice), availability_status: ai >= 0 ? c[ai] : undefined, basis_confidence: bi >= 0 ? c[bi] : undefined, dp_directional: ddi >= 0 ? (c[ddi] ?? "").toLowerCase() === "true" : undefined, dp_excluded: dei >= 0 ? (c[dei] ?? "").toLowerCase() === "true" : undefined });
    }
  }
  return keys;
}

function countRejected(plan: AppendPlan | null): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of plan?.rejected_rows ?? []) out[r.reason] = (out[r.reason] ?? 0) + 1;
  return out;
}

function renderCsv(targets: readonly RotatingTarget[]): string {
  const header = ["source", "property_slug", "canonical_property_name", "stay_date", "bucket", "tier", "priority_score", "reason_codes"];
  const body = targets.map((t) => [t.source, t.property_slug, t.canonical_property_name, t.stay_date, t.bucket, t.tier, String(t.priority_score), t.reason_codes.join("|")].map((c) => (/[",\n]/u.test(c) ? `"${c.replace(/"/gu, '""')}"` : c)).join(","));
  return [header.join(","), ...body].join("\n") + "\n";
}

function renderReport(out: Record<string, unknown>): string {
  return `# Rotating Market Refresh (AUTO-RUNNER16X)

Generated at JST: ${out["generated_at_jst"]}
Slot: ${out["slot_key"]} (index ${out["slot_index"]})

## Decision
- decision: ${out["decision"]}
- dry_run: ${out["dry_run"]}
- live_collection_executed: ${out["live_collection_executed"]}

## Selection
- booking_pages: ${out["booking_pages"]} / jalan_pages: ${out["jalan_pages"]}
- by_source: ${JSON.stringify(out["selected_targets_by_source"])}
- by_bucket: ${JSON.stringify(out["selected_targets_by_bucket"])}
- by_tier: ${JSON.stringify(out["selected_targets_by_tier"])}
- distinct_properties_by_source: ${JSON.stringify(out["selected_distinct_properties_by_source"])}
- distinct_stay_dates: ${out["selected_distinct_stay_dates"]}
- by_property: ${JSON.stringify(out["selected_targets_by_property"])}
- property_diversity_warning: ${JSON.stringify(out["property_diversity_warning"])}
- excluded_by_cooldown: ${out["excluded_by_cooldown"]} / excluded_by_cap: ${out["excluded_by_cap"]} / excluded_by_property_diversity_cap: ${out["excluded_by_property_diversity_cap"]}

## Append / Sync / Publish
- rows_appended: ${out["rows_appended"]} / skipped_identical: ${out["skipped_identical_rows"]} / intraday: ${out["intraday_rows"]} / hard_conflicts: ${out["hard_conflicts"]}
- price_sanity_excluded_count: ${out["price_sanity_excluded_count"]}
- db_synced: ${out["db_synced"]} / ai_context_refreshed: ${out["ai_context_refreshed"]} / chatgpt_db_published: ${out["chatgpt_db_published"]}
- history/db/ai: ${out["history_rows"]}/${out["db_rows"]}/${out["ai_context_rows"]} / duplicate_row_id: ${out["duplicate_row_id_count"]}

## Safety
- pricing_output_generated: ${out["pricing_output_generated"]}
- pms_output_generated: ${out["pms_output_generated"]}
- source_block_or_captcha_detected: ${out["source_block_or_captcha_detected"]}
- booking_source_level_captcha_or_block: ${out["booking_source_level_captcha_or_block"]}
- jalan_source_level_captcha_or_block: ${out["jalan_source_level_captcha_or_block"]}
- blocked_or_captcha_rejected_rows_count: ${out["blocked_or_captcha_rejected_rows_count"]}
`;
}

run().catch((error) => { console.error(error); process.exitCode = 1; });

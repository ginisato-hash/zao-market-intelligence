import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { captureListingRunReport, readCapturedListingRunReport } from '../src/services/observedListingReportReceipt';
import { analyzeZaoBroadMarketIndex } from '../src/services/zaoBroadMarketIndex';
import { buildRowHash } from '../src/services/localHistorySchemaDesign';
import { digest } from '../src/services/marketRowPriceQuality';
import {
    canonicalListingRowSetSha256, listingPropertyAliases, type ListingAttempt, type ListingCanonicalRow,
} from '../src/services/observedListingRelative';

const NOW = '2026-11-01T04:00:00Z';
const dates = ['2027-01-06', '2027-01-07', '2027-01-08', '2027-01-09'];
const properties = { a: 10_000, b: 20_000, c: 30_000, d: 40_000 };
const CURRENT = '2026-11-01T03:00:00Z', REFERENCE = '2026-10-29T03:00:00Z';
const reports = new Map<string, Record<string, unknown>>();

function fixtureRow(property: keyof typeof properties, date: string, observedAt: string, multiplier: number, extra: Record<string, string> = {}) {
    const stayEnd = new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
    const slug = extra.source_slug_or_code ?? property;
    const slot = observedAt === REFERENCE ? '20261029_120000' : observedAt === CURRENT ? '20261101_120000' : '20261101_140000';
    const runId = 'auto_runner_market_refresh_rotating_' + slot;
    const amount = properties[property] * multiplier;
    const raw: Record<string, string> = {
        source: 'booking', source_phase: 'test', collector_stage: 'test', canonical_property_name: 'Fixture ' + property,
        source_slug_or_code: slug, source_property_id: property, checkin: date, checkout: stayEnd,
        collected_at_jst: observedAt, collected_date_jst: observedAt.slice(0, 10), stay_scope: '2_adults_1_room_1_night',
        availability_status: 'available_price_basis', sold_out_status: 'not_sold_out', is_price_excluded_from_dp: 'false', dp_exclusion_reason: '',
        source_primary_price: String(amount), normalized_total_price: String(amount), basis_confidence: 'B',
        source_classification: 'booking_assumed_room_only_two_person_standard', is_price_usable_for_dp_directional: 'true',
        property_identity_match: 'true', group_adults: '2', group_children: '0', no_rooms: '1', stay_nights: '1',
        currency: 'JPY', warning_flags: 'room_basis=confirmed_two_person_standard_room',
        normalized_total_price_basis: 'visible_booking_price_directional_only',
        source_tax_or_fee_classification: 'official_visible_adder_not_available',
        debug_artifact_path: '/fixture/auto-runner-market-refresh-rotating/' + slot + '/booking/' + slug, ...extra,
    };
    raw.row_id = [observedAt, slug, date].join('|');
    raw.row_hash = buildRowHash({
        source: raw.source!, sourcePhase: raw.source_phase!, collectorStage: raw.collector_stage!,
        canonicalPropertyName: raw.canonical_property_name!, sourceSlugOrCode: slug, sourcePropertyId: property,
        checkin: date, checkout: stayEnd, stayScope: raw.stay_scope!, collectedDateJst: raw.collected_date_jst!,
        availabilityStatus: raw.availability_status!, soldOutStatus: raw.sold_out_status!, normalizedTotalPrice: amount,
        basisConfidence: raw.basis_confidence!, sourceClassification: raw.source_classification!,
        isPriceUsableForDpDirect: false, isPriceUsableForDpDirectional: true, isPriceExcludedFromDp: false,
    });
    const report = reports.get(runId) ?? {
        run_id: runId, generated_at_jst: observedAt, dry_run: false, decision: 'rotating_market_refresh_success',
        rate_cell_evidence: { captures: [] as object[] },
    };
    const captures = (report.rate_cell_evidence as { captures: object[] }).captures;
    captures.push({ propertySlug: slug, stayDate: date, attemptedNetwork: true, completedAt: observedAt, pageFinalBlockStateVerified: true,
        rawSha256:'a'.repeat(64),captureSha256:'b'.repeat(64),
        directionalRow:{schema:'BOOKING_DIRECTIONAL_ROW_V1',captureSha256:'b'.repeat(64),rowSha256:'c'.repeat(64),directPriceEligible:false,
            propertySlug:slug,checkin:date,checkout:stayEnd,primaryAmountJpy:amount},
        blockStateVerified: true, httpStatus: 200, cells: 1, problems: [], initialLoadHandoffVerified: true,
        initialLoadReadiness: {status:'QUIET_BEFORE_INFORMATION',pendingRequests:0},
        currentDocumentHttpProof:{schema:'BOOKING_CURRENT_DOCUMENT_HTTP_PROOF_V1',status:'BOUND_200',responseStatus:200},
        previewRowPolicyDiagnostics:{source:'booking',sourcePropertyId:slug,checkin:date,checkout:stayEnd,
            primaryAmountJpy:amount,classification:'directional',availabilityStatus:'available_price_basis',blockedOrLoginWarning:false,individualRowPolicyRejection:''} });
    reports.set(runId, report);
    return { rowId: raw.row_id, rowHash: raw.row_hash, mirrorRowHash: raw.row_hash, raw, quarantineReason: null };
}

function analyze(rows: ListingCanonicalRow[], attempts: ListingAttempt[] = []) {
    const sourceSnapshot = {
        schema: 'OBSERVED_LISTING_CANONICAL_INPUT_MANIFEST_V1' as const, asOf: NOW,
        canonicalRowSetSha256: canonicalListingRowSetSha256(rows), attemptSetSha256: digest(attempts),
        canonicalRows: rows.length, targetDates: dates, attempts, propertyAliases: listingPropertyAliases(rows),
        producerCodeSha256s: [digest('producer')], producerSetSha256: digest([digest('producer')]), sourceFiles: [],
        attemptCoverage: { from: '2026-10-26', through: '2026-11-01', missingAttemptFiles: [] },
    };
    return analyzeZaoBroadMarketIndex({
        rows, attempts, reports, sourceSnapshot, sourceSnapshotSha256: digest(sourceSnapshot), asOf: NOW,
        baselineBundleSha256: digest('bundle'),
        policy: { version: 'test', maxCurrentAgeHours: 48, maxComparisonAgeHours: 168, minProperties: 3,
            validForMinutes: 120, productionAccepted: false },
    });
}

function fixtures(multipliers: readonly number[]) {
    reports.clear();
    const basis = dates.slice(1).flatMap(date => (['a', 'b', 'c', 'd'] as const)
        .map(property => fixtureRow(property, date, REFERENCE, 1)));
    const reference = (['a', 'b', 'c'] as const).map(property => fixtureRow(property, dates[0]!, REFERENCE, 1));
    const present = (['b', 'c', 'd'] as const).map((property, i) =>
        fixtureRow(property, dates[0]!, CURRENT, multipliers[i]!));
    return [...basis, ...reference, ...present];
}

describe('Zao normalized regional listing curve', () => {
    it.each([0.9,1.1])('refuses both directions when three aliases belong to one operator (%s)', (factor) => {
        reports.clear();
        const names = ['shinzanso-takamiya', 'jurin', 'meitoya-sou'];
        const build = (date:string, at:string, change:number) => (['a','b','c'] as const).map((key,i) =>
            fixtureRow(key,date,at,change,{source_slug_or_code:names[i]!}));
        const rows = [...dates.flatMap(date => build(date,REFERENCE,1)),...build(dates[0]!,CURRENT,factor)];
        const day = analyze(rows).days[0]!;
        expect(day.current.map(p=>p.propertyId).sort()).toEqual(['a','b','c']);
        expect(day.relativeIndex).toBeCloseTo(factor);
        expect(day.currentShare.knownGroupMaxShare).toBe(1);
        expect(day.referenceShare.knownGroupMaxShare).toBe(1);
        expect(day.reasons).toContain('OPERATING_GROUP_MAJORITY');
        expect(day.status).toBe('Y_ONLY');
    });
    it('applies the same capture gate after projecting a bound original report', () => {
        const rows=fixtures([1.1,1.1,1.1]);
        const before=analyze(rows);
        expect(before.days[0]!.status).toBe('SUPPORTED_CHANGE');
        const project=(runId:string,source:Record<string,unknown>)=>{
            const rawJson=JSON.stringify(source);
            const receipt=captureListingRunReport({runId,rawJson,rawSha256:createHash('sha256').update(rawJson).digest('hex')});
            reports.set(runId,readCapturedListingRunReport(receipt).report);
        };
        for(const [id,report] of reports)project(id,report);
        expect(analyze(rows)).toEqual(before);
        const id='auto_runner_market_refresh_rotating_20261101_120000';
        const altered=JSON.parse(JSON.stringify(reports.get(id)));
        altered.rate_cell_evidence.captures[0].previewRowPolicyDiagnostics.primaryAmountJpy++;
        project(id,altered);
        expect(analyze(rows).days[0]!.failures.BROAD_CAPTURE_INCOMPLETE).toBe(1);
    });
    it.each([{status:'NO_SELECTED_CAPTURE'}, {status:'INITIAL_LOAD_NOT_QUIESCENT_NO_INFORMATION'},
        {directionalRow:null},{captureSha256:'f'.repeat(64)},{initialLoadHandoffVerified:false}, {problems:['CAPTURE_UNVERIFIED']}, {cells:0},
        {currentDocumentHttpProof:undefined}, {previewRowPolicyDiagnostics:undefined}])('never treats cleanup as capture: %j', fault=>{
        const rows=fixtures([1.1,1.1,1.1]);
        const report=reports.get('auto_runner_market_refresh_rotating_20261101_120000')!;
        Object.assign((report.rate_cell_evidence as {captures:object[]}).captures[0]!,fault);
        const day=analyze(rows).days[0]!;
        expect(day.status).toBe('Y_ONLY');
        expect(day.failures.BROAD_CAPTURE_INCOMPLETE).toBe(1);
    });
    it('uses equal facility votes and admits a directional cross section with only two same-date matches', () => {
        const result = analyze(fixtures([1.1, 1.1, 1.1]));
        const day = result.days[0]!;
        expect(day.status).toBe('SUPPORTED_CHANGE');
        expect(day.referenceLevel).toBe(1);
        expect(day.relativeIndex).toBeCloseTo(1.1);
        expect(day.sensitivity.commonCount).toBe(2);
        expect(day.current.map(p => p.amountJpy)).toEqual([22_000, 33_000, 44_000]);
        expect(result.priceAuthority).toBe(false);
    });

    it('preserves neutral and refuses a direction sensitive to a facility entering or dropping out', () => {
        expect(analyze(fixtures([1, 1, 1])).days[0]?.status).toBe('SUPPORTED_NEUTRAL');
        const mixed = analyze(fixtures([0.8, 1.05, 1.01])).days[0]!;
        expect(mixed.status).toBe('Y_ONLY');
        expect(mixed.reasons).toContain('COMPOSITION_SENSITIVITY_DIRECTION_UNVERIFIED');
        const offsetting = analyze(fixtures([0.8, 1, 1.2])).days[0]!;
        expect(offsetting.relativeIndex).toBe(1);
        expect(offsetting.status).toBe('Y_ONLY');
    });

    it('does not use future rows, a mismatched current cohort, or a newer unreconciled attempt', () => {
        const rows = fixtures([1.1, 1.1, 1.1]), original = analyze(rows);
        const future = fixtureRow('d', dates[0]!, '2026-11-01T05:00:00Z', 5);
        expect(analyze([...rows, future]).days).toEqual(original.days);
        const blocked = analyze(rows, [{ propertyId: 'b', stayDate: dates[0]!,
            attemptedAt: '2026-11-01T03:01:00Z', completedObservationRowId: null }]).days[0]!;
        expect(blocked.current.map(p => p.propertyId)).toEqual(['c', 'd']);
        expect(blocked.status).toBe('Y_ONLY');
        const altered = rows.find(r => r.raw.source_slug_or_code === 'd' && r.raw.collected_at_jst === CURRENT)!;
        altered.raw.source_tax_or_fee_classification = 'different_verified_tax_label';
        expect(analyze(rows).days[0]?.failures).toMatchObject({ FACILITY_COHORT_BASELINE_UNSUPPORTED: 1 });
    });
});

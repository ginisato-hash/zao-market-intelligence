import { marketPropertyGroup } from './marketPropertyGroups';
import { isOwnPropertyName } from './ownPropertyTargets';
import { channelPressure, supplyOperatingGroup } from './bookingMarketSupply';
import { digest, instant } from './marketRowPriceQuality';
import {
    canonicalListingRowSetSha256, inspectListingPair, listingPropertyAliases, type ListingAnalysisPolicy, type ListingAttempt,
    type ListingCanonicalRow, type ListingSourceSnapshot,
} from './observedListingRelative';

export const ZAO_BROAD_MARKET_INDEX_V1 = 'ZAO_BROAD_MARKET_INDEX_V1' as const;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const JST = 9 * HOUR;
const EPSILON = 1e-12;
const MIN_BASELINE_DATES = 3;

// An owned browser may close cleanly after an incomplete capture. This check
// supplements (never replaces) the final guard, attempt and source-hash checks.
export function completeBroadObservation(r: Record<string,string>, reports: Input['reports']): boolean {
    if (r.is_price_excluded_from_dp !== 'false' || r.dp_exclusion_reason !== '' ||
        r.is_price_usable_for_dp_directional !== 'true' || r.sold_out_status !== 'not_sold_out' ||
        r.availability_status !== 'available_price_basis' || r.stay_scope !== '2_adults_1_room_1_night' ||
        !(Date.parse(r.checkin! + 'T00:00:00+09:00') > instant(r.collected_at_jst!))) return false;
    const slot = /\/auto-runner-market-refresh-rotating\/(\d{8}_\d{6})\//u.exec(r.debug_artifact_path ?? '')?.[1];
    const captures = slot && reports.get('auto_runner_market_refresh_rotating_' + slot)?.rate_cell_evidence?.captures;
    const slug = r.source_slug_or_code || r.source_property_id;
    if (!Array.isArray(captures)) return false;
    const rows = captures.filter(c => c?.propertySlug === slug && c.stayDate === r.checkin && c.attemptedNetwork === true);
    if (rows.length !== 1) return false;
    const c = rows[0], p = c.previewRowPolicyDiagnostics, doc = c.currentDocumentHttpProof;
    const match=c.directionalRow;
    const hash=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{64}$/u.test(v);
    return match?.schema==='BOOKING_DIRECTIONAL_ROW_V1'&&match.directPriceEligible===false&&
        hash(c.rawSha256)&&hash(match.rowSha256)&&hash(c.captureSha256)&&match.captureSha256===c.captureSha256&&
        match.propertySlug===slug&&match.checkin===r.checkin&&match.checkout===r.checkout&&
        match.primaryAmountJpy===Number(r.source_primary_price)&&c.status === undefined && c.blockStateVerified === true && c.httpStatus === 200 &&
        doc?.schema === 'BOOKING_CURRENT_DOCUMENT_HTTP_PROOF_V1' && doc.status === 'BOUND_200' && doc.responseStatus === 200 &&
        c.initialLoadReadiness?.status === 'QUIET_BEFORE_INFORMATION' && c.initialLoadReadiness.pendingRequests === 0 &&
        c.initialLoadHandoffVerified === true && Number.isSafeInteger(c.cells) && c.cells > 0 && c.cells <= 3 &&
        Array.isArray(c.problems) && c.problems.length === 0 &&
        p?.source === 'booking' && p.sourcePropertyId === slug && p.checkin === r.checkin && p.checkout === r.checkout &&
        p.primaryAmountJpy === Number(r.source_primary_price) && p.classification === 'directional' &&
        p.availabilityStatus === r.availability_status && p.blockedOrLoginWarning === false && p.individualRowPolicyRejection === '';
}

function median(values: readonly number[]) {
    const ordered = [...values].sort((a, b) => a - b);
    const middle = Math.floor(ordered.length / 2);
    if (ordered.length === 0) return null;
    return ordered.length % 2 === 1 ? ordered[middle]! : (ordered[middle - 1]! + ordered[middle]!) / 2;
}

type Normalized = { propertyId: string; cohort: string; groupKey: string | null; level: number; unknown: boolean };

type Input = {
    rows: ListingCanonicalRow[];
    attempts: ListingAttempt[];
    reports: Parameters<typeof inspectListingPair>[0]['reports'];
    sourceSnapshot: ListingSourceSnapshot;
    sourceSnapshotSha256: string;
    baselineBundleSha256: string;
    policy: ListingAnalysisPolicy;
    asOf: string;
};

/**
 * Index over an already validated canonical snapshot. Recency and
 * attempt state are rebuilt at each endpoint. The prior JST day boundary
 * fixes the reference. Observations cannot enter both cross sections.
 */
export function analyzeZaoBroadMarketIndex(input: Input) {
    const at = instant(input.asOf);
    const { sourceSnapshot, policy } = input;
    if (!Number.isFinite(at) || at > instant(sourceSnapshot.asOf) ||
        policy.maxComparisonAgeHours < 2 * policy.maxCurrentAgeHours) {
        throw Error('ZAO_BROAD_INDEX_REFERENCE_WINDOW');
    }
    if (digest(sourceSnapshot) !== input.sourceSnapshotSha256 ||
        sourceSnapshot.canonicalRowSetSha256 !== canonicalListingRowSetSha256(input.rows) ||
        sourceSnapshot.attemptSetSha256 !== digest(input.attempts)) {
        throw Error('ZAO_BROAD_INDEX_SOURCE_BINDING');
    }
    const epochAt = Math.floor((at + JST) / DAY) * DAY - JST;
    const referenceAt = epochAt - DAY;
    const referenceAgeHours = policy.maxComparisonAgeHours - 48;
    if (referenceAgeHours < policy.maxCurrentAgeHours) throw Error('ZAO_BROAD_INDEX_REFERENCE_WINDOW');
    const referencePolicy = { ...policy, maxCurrentAgeHours: referenceAgeHours };
    const referenceStart = referenceAt - referenceAgeHours * HOUR;
    const lookback = at - policy.maxComparisonAgeHours * HOUR;
    const referenceAsOf = new Date(referenceAt).toISOString();
    const referenceEpoch = new Date(epochAt + JST).toISOString().slice(0, 10);
    const attemptDates = sourceSnapshot.attemptCoverage as { from?: string; through?: string; missingAttemptFiles?: string[] } | undefined;
    const covered = (start: number, end: number) => {
        const day = (t: number) => new Date(t + JST).toISOString().slice(0, 10);
        const first = day(start), last = day(end);
        if (!attemptDates?.from || !attemptDates.through || !Array.isArray(attemptDates.missingAttemptFiles) ||
            attemptDates.from > first || attemptDates.through < last) return false;
        return attemptDates.missingAttemptFiles.every(path => {
            const date = /\/(\d{4}-\d{2}-\d{2})\.jsonl$/u.exec(path)?.[1];
            return date !== undefined && (date < first || date > last);
        });
    };
    const currentStart = Math.max(lookback, at - policy.maxCurrentAgeHours * HOUR, referenceAt);
    const attemptCoverageVerified = covered(currentStart, at);

    type Group = { rows: ListingCanonicalRow[]; aliases: string[]; date: string; propertyId: string; groupKey: string | null };
    const groupAt = (cutoff: number, earliest: number) => {
        const rows = input.rows.filter(row => {
            const observed = instant(row.raw.collected_at_jst ?? '');
            return observed >= earliest && observed <= cutoff;
        });
        const aliasesBySlug = new Map<string, ListingSourceSnapshot['propertyAliases'][number]>();
        for (const identity of listingPropertyAliases(rows)) {
            for (const slug of identity.propertyIds) {
                const key = identity.source + '|' + slug;
                if (aliasesBySlug.has(key)) throw Error('ZAO_BROAD_INDEX_AMBIGUOUS_ALIAS');
                aliasesBySlug.set(key, identity);
            }
        }
        const groups = new Map<string, Group>();
        for (const row of rows) {
            const raw = row.raw;
            const slug = raw.source_slug_or_code || raw.source_property_id || '';
            const identity = aliasesBySlug.get(raw.source + '|' + slug)!;
            const key = [identity.source, identity.physicalPropertyId, raw.checkin].join('|');
            const existing = groups.get(key);
            if (existing) {
                existing.rows.push(row);
                continue;
            }
            if (identity.source === 'booking' && identity.propertyIds.some(isOwnPropertyName)) continue;
            // Keep physical IDs stable while removing the same correlated
            // operating group in both price and channel-supply sensitivity.
            const operatingGroups = new Set(identity.propertyIds.flatMap(alias =>
                (identity.source === 'booking' ? supplyOperatingGroup(alias) : marketPropertyGroup(identity.source,alias).groupKey) ?? []));
            if (operatingGroups.size > 1) throw Error('ZAO_BROAD_INDEX_AMBIGUOUS_OPERATING_GROUP');
            const groupKey = [...operatingGroups][0] ?? null;
            const group = { rows: [row], aliases: identity.propertyIds, date: raw.checkin!,
                propertyId: identity.physicalPropertyId, groupKey };
            groups.set(key, group);
        }
        return [...groups.values()].sort((a, b) =>
            a.date.localeCompare(b.date) || a.propertyId.localeCompare(b.propertyId));
    };

    const failures = new Map<string, Record<string, number>>();
    const attemptsByDate = new Map<string, ListingAttempt[]>();
    for (const attempt of input.attempts) {
        const attempts = attemptsByDate.get(attempt.stayDate) ?? [];
        attempts.push(attempt);
        attemptsByDate.set(attempt.stayDate, attempts);
    }
    const dayFailures = (date: string) => {
        const current = failures.get(date) ?? {};
        failures.set(date, current);
        return current;
    };
    const select = (group: Group, cutoff: number, asOf: string) => {
        const attempts = (attemptsByDate.get(group.date) ?? []).filter(a =>
            instant(a.attemptedAt) <= cutoff && group.aliases.includes(a.propertyId));
        const { current, diagnostic } = inspectListingPair({
            rows: group.rows, attempts, aliases: group.aliases, reports: input.reports, asOf,
            policy: cutoff === at ? policy : referencePolicy,
        });
        const inWindow = cutoff === at ? current.at > referenceAt : covered(current.at, referenceAt);
        const complete = completeBroadObservation(current.x.raw, input.reports);
        if (!diagnostic.currentUsable || !diagnostic.normalTerminalVerified || current.amount === null || !inWindow || !complete) {
            if(cutoff!==at&&(!inWindow||!complete||!diagnostic.normalTerminalVerified)){
                const code=!inWindow?'REFERENCE_ATTEMPT_UNVERIFIED':'REFERENCE_CAPTURE_INCOMPLETE';
                const counts=dayFailures(group.date);
                counts[code]=(counts[code]??0)+1;
            }
            if (cutoff === at) {
                const code = !inWindow ? 'CURRENT_NOT_NEWER_THAN_REFERENCE' :
                    !complete ? 'BROAD_CAPTURE_INCOMPLETE' : diagnostic.firstExclusion ?? 'NORMAL_TERMINAL_UNVERIFIED';
                const counts = dayFailures(group.date);
                counts[code] = (counts[code] ?? 0) + 1;
            }
            return null;
        }
        return {
            date: group.date, propertyId: group.propertyId, groupKey: group.groupKey,
            requestAlias: current.h.property_id, sourcePropertyId: current.x.raw.source_property_id || current.h.property_id,
            cohort: current.cohort, unknown: current.unknown.length > 0, amountJpy: current.amount,
            observedAt: current.h.observed_at, rowId: current.x.rowId,
            rowHash: current.x.rowHash, rawRecordSha256: diagnostic.currentRawRecordSha256,
        };
    };
    const present = groupAt(at, lookback).flatMap(group => select(group, at, input.asOf) ?? []);
    const prior = groupAt(referenceAt, referenceStart)
        .flatMap(group => select(group, referenceAt, referenceAsOf) ?? []);
    type Observation = typeof present[number];
    const profileKey = (o: Observation) => o.propertyId + '|' + o.cohort;

    // Each reference stay date contributes once to a facility/cohort baseline.
    const profiles = new Map<string, Observation[]>();
    for (const observation of prior) {
        const key = profileKey(observation);
        const profile = profiles.get(key) ?? [];
        profile.push(observation);
        profiles.set(key, profile);
    }
    const baselines = new Map([...profiles].filter(([, rows]) => rows.length >= MIN_BASELINE_DATES)
        .map(([key, rows]) => [key, { levelJpy: median(rows.map(r => r.amountJpy))!, rows }]));
    const normalize = (o: Observation) => {
        const baseline = baselines.get(profileKey(o));
        return baseline ? { ...o, level: o.amountJpy / baseline.levelJpy } : null;
    };
    const byDate = (rows: Observation[], reportMissing: boolean) => {
        const days = new Map<string, NonNullable<ReturnType<typeof normalize>>[]>();
        for (const observation of rows) {
            const point = normalize(observation);
            if (!point) {
                if (reportMissing) {
                    const counts = dayFailures(observation.date);
                    counts.FACILITY_COHORT_BASELINE_UNSUPPORTED = (counts.FACILITY_COHORT_BASELINE_UNSUPPORTED ?? 0) + 1;
                }
                continue;
            }
            const points = days.get(point.date) ?? [];
            points.push(point);
            days.set(point.date, points);
        }
        return days;
    };
    const currentDays = byDate(present, true), referenceDays = byDate(prior, false);
    const level = (points: readonly Normalized[]) => median(points.map(x => x.level));
    const ratio = (current: readonly Normalized[], reference: readonly Normalized[]) => {
        const a = level(current), b = level(reference);
        return a === null || b === null ? null : a / b;
    };
    const shares = (points: readonly Normalized[]) => {
        const counts: Record<string, number> = {};
        for (const point of points) {
            const key = point.groupKey ?? 'UNKNOWN';
            counts[key] = (counts[key] ?? 0) + 1;
        }
        const n = points.length || 1;
        return {
            counts, groupUnknownShare: points.length ? (counts.UNKNOWN ?? 0) / n : 1,
            knownGroupMaxShare: Math.max(0, ...Object.entries(counts).filter(([k]) => k !== 'UNKNOWN').map(([, v]) => v / n)),
            attributeUnknownShare: points.length ? points.filter(p => p.unknown).length / n : 1,
        };
    };
    const sign = (n: number) => Math.abs(Math.log(n)) <= EPSILON ? 0 : Math.sign(Math.log(n));
    const days = sourceSnapshot.targetDates.map(date => {
        const current = currentDays.get(date) ?? [], reference = referenceDays.get(date) ?? [];
        const size = Math.min(current.length, reference.length);
        const relativeIndex = ratio(current, reference);
        const currentShare = shares(current), referenceShare = shares(reference);
        const referenceKeys = new Set(reference.map(profileKey));
        const common = current.filter(point => referenceKeys.has(profileKey(point)));
        const commonKeys = new Set(common.map(profileKey));
        const commonIndex = ratio(common, reference.filter(point => commonKeys.has(profileKey(point))));
        const union = new Set([...current, ...reference].map(p => p.propertyId));
        const operatingGroups = new Set([...current, ...reference].flatMap(p => p.groupKey ?? []));
        const leaveOne = [...union].map(id =>
            ratio(current.filter(p => p.propertyId !== id), reference.filter(p => p.propertyId !== id)))
            .filter((value): value is number => value !== null);
        const leaveOwner = [...operatingGroups].map(key =>
            ratio(current.filter(p => p.groupKey !== key), reference.filter(p => p.groupKey !== key)))
            .filter((value): value is number => value !== null);
        const sensitivity = [...leaveOne, ...leaveOwner, commonIndex].filter((n): n is number => n !== null);
        const direction = relativeIndex === null ? 0 : sign(relativeIndex);
        const reasons: string[] = [];
        if (!attemptCoverageVerified) reasons.push('ATTEMPT_WATERMARK_SCOPE_UNVERIFIED');
        if (size < policy.minProperties) reasons.push('INSUFFICIENT_CROSS_SECTION_PROPERTIES');
        if (!common.length) reasons.push('NO_SAME_COHORT_PANEL_OVERLAP');
        if (currentShare.knownGroupMaxShare > 0.5 || referenceShare.knownGroupMaxShare > 0.5) {
            reasons.push('OPERATING_GROUP_MAJORITY');
        }
        if (relativeIndex !== null && sensitivity.some(v => sign(v) !== direction)) {
            reasons.push('COMPOSITION_SENSITIVITY_DIRECTION_UNVERIFIED');
        }
        const deviation = relativeIndex === null ? 0 : Math.max(0, ...sensitivity.map(v => Math.abs(Math.log(v / relativeIndex))));
        const overlap = union.size ? common.length / union.size : 0;
        const eligible = relativeIndex !== null && reasons.length === 0;
        const uncertainty = Math.max(currentShare.groupUnknownShare, referenceShare.groupUnknownShare) +
            Math.max(currentShare.knownGroupMaxShare, referenceShare.knownGroupMaxShare) +
            Math.max(currentShare.attributeUnknownShare, referenceShare.attributeUnknownShare) + 1 - overlap + deviation;
        const confidence = eligible ? (size / (size + 2)) / (1 + uncertainty) : 0;
        const supply=attemptCoverageVerified?channelPressure({date,at,currentStart,minProperties:policy.minProperties,
            attempts:attemptsByDate.get(date)??[],rows:input.rows,reports:input.reports}):null;
        // Never compound a price move with its potentially correlated supply
        // signal. A qualified fall retains precedence over supply pressure.
        const useSupply=!!supply?.curveIndex&&(!eligible||direction>=0&&
            supply.confidence*Math.log(supply.curveIndex)>confidence*Math.log(relativeIndex!));
        return {
            date, status: !eligible ? 'Y_ONLY' : direction === 0 ? 'SUPPORTED_NEUTRAL' : 'SUPPORTED_CHANGE',
            ...(supply?{supply:{...supply,applied:useSupply}}:{}),
            observedLevel: level(current), referenceLevel: level(reference), relativeIndex, confidence, reasons,
            current, reference, currentShare, referenceShare, failures: failures.get(date) ?? {},
            sensitivity: {
                overlap, commonCount: common.length, commonIndex,
                leaveOneFacility: { min: leaveOne.length ? Math.min(...leaveOne) : null,
                    max: leaveOne.length ? Math.max(...leaveOne) : null },
                leaveOneOperatingGroup: leaveOwner, maxLogDeviation: deviation,
            },
        };
    });
    const reference = [...baselines.values()];
    const body = {
        schema: ZAO_BROAD_MARKET_INDEX_V1, evidenceKind: ZAO_BROAD_MARKET_INDEX_V1,
        asOf: input.asOf, referenceEpoch, referenceAsOf, sourceSnapshotAsOf: sourceSnapshot.asOf,
        sourceSnapshotSha256: input.sourceSnapshotSha256, baselineBundleSha256: input.baselineBundleSha256,
        referenceSha256: digest({ referenceEpoch, referenceAsOf, reference }), reference, days, minBaselineDates: MIN_BASELINE_DATES,
        priceAuthority: false as const, interpolation: false as const,
    };
    return { ...body, indexSha256: digest(body) };
}

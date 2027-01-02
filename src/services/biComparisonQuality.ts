// BI only. The RMS reader has a separate signed input policy and never imports this module.
import { unifyByPropertyCheckin, type BiHistoryRow } from "./biWebDataExport";
import { collectionDay, isCivilDate } from "./collectionStayDate";
import { deriveMealBasis, deriveRoomBasis, type PriceHistoryInputRow as Row } from "./priceHistorySignals";
import { hasUnavailableWarning, validatePrimaryPriceNumeric } from "./pricePlausibilityGuard";

const DAY = 86_400_000;
const MAX_AGE = 2 * DAY;
export const BI_COMPARISON_POLICY = "D+1..90 JST; both observations within 48h of export; latest attempt wins; directional display only; direct A/A pressure and gap only";

function observedMs(row: Row): number {
  const iso = row.observed_at;
  return isCivilDate(iso.slice(0, 10)) && /T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/u.test(iso)
    ? Date.parse(iso) : NaN;
}

export function inComparisonWindow(stay: string, asOf: number): boolean {
  if (!Number.isFinite(asOf) || !isCivilDate(stay)) return false;
  const lead = Date.parse(stay) - Date.parse(collectionDay(asOf));
  return lead > 0 && lead <= 90 * DAY;
}

function classify(row: Row, asOf: number) {
  const e = row.evidence;
  const at = observedMs(row);
  if (!e || !/^[a-f0-9]{64}$/u.test(e.rowHash) || !e.identityMatch || !row.property_id || !row.property_name || !row.source) return "unverified";
  if (row.is_price_excluded_from_dp || !e.excludedFalse || row.dp_exclusion_reason) return "excluded";
  if (!Number.isFinite(at) || at > asOf || asOf - at > MAX_AGE) return "outside_freshness";
  if (!inComparisonWindow(row.checkin_date, asOf)) return "monitoring_only";
  if (row.occupancy_basis !== "2_adults_1_rooms" || e.children !== "0" || e.nights !== "1" ||
      e.scope !== "2_adults_1_room_1_night" || e.currency !== "JPY" ||
      !isCivilDate(e.checkout) || Date.parse(e.checkout) - Date.parse(row.checkin_date) !== DAY) return "stay_mismatch";
  const room = deriveRoomBasis(row);
  const meal = deriveMealBasis(row);
  if (!["assumed_room_only", "confirmed_room_only"].includes(meal) ||
      !["confirmed_two_person_standard_room", "probable_two_person_standard_room"].includes(room)) return "basis_mismatch";
  if (row.availability_status_raw === "sold_out" && e.soldOut === "sold_out" &&
      row.normalized_total_price === null && room === "confirmed_two_person_standard_room" &&
      row.basis_confidence === "A") return "confirmed_sold_out";
  if (!["available", "available_price_basis"].includes(row.availability_status_raw) ||
      e.soldOut !== "not_sold_out" || hasUnavailableWarning(row.warning_flags)) return "availability_unverified";
  const price = row.normalized_total_price;
  if (price === null || !Number.isSafeInteger(price) || price <= 0 ||
      validatePrimaryPriceNumeric({ source: row.source, propertyName: row.property_name, price }).data_quality_suspect) return "invalid_price";
  if (/tax_only|per_person|coupon|broken/iu.test(e.priceBasis)) return "basis_mismatch";
  if (!e.priceBasis || !e.taxBasis || !["A", "B"].includes(e.priceGrade) ||
      !["A", "B"].includes(row.basis_confidence)) return "basis_unverified";
  if (e.direct && room === "confirmed_two_person_standard_room" && e.priceGrade === "A" && row.basis_confidence === "A" &&
      !/unknown|unavailable|not_available|directional|excluded|aggregate/iu.test(e.taxBasis + "|" + e.priceBasis + "|" + row.source_classification)) return "direct";
  return row.is_price_usable_for_dp_directional ? "directional" : "ineligible";
}

export function biAnchor(row: Row, asOf: number, ambiguous = false) {
  const tier = ambiguous ? "ambiguous_observation" : classify(row, asOf);
  const eligiblePriced = tier === "direct" || tier === "directional";
  const status = eligiblePriced ? "available" : tier === "confirmed_sold_out" ? "sold_out" : "unknown";
  const meal = deriveMealBasis(row);
  const room = deriveRoomBasis(row);
  const stayKey = JSON.stringify([row.checkin_date, row.source, row.occupancy_basis, row.evidence?.children,
    row.evidence?.nights, row.evidence?.currency, room, row.room_type_key, meal]);
  const key = JSON.stringify([stayKey, row.evidence?.priceBasis, row.evidence?.taxBasis, row.source_classification, tier]);
  return { row, tier, eligiblePriced, status, meal, room, stayKey, key, price: eligiblePriced ? row.normalized_total_price : null } as const;
}
export type BiAnchor = ReturnType<typeof biAnchor>;

// Rank attempts before eligibility. Conflicts at the same instant quarantine that
// instant, even if one row has a usable price. A malformed timestamp cannot be ordered.
export function latestAttempts(rows: readonly Row[], asOf: number): BiAnchor[] {
  const byTime = new Map<number, Row[]>();
  for (const row of rows) {
    const at = observedMs(row);
    const stamp = Number.isFinite(at) ? at : Infinity;
    const list = byTime.get(stamp) ?? [];
    list.push(row);
    byTime.set(stamp, list);
  }
  return [...byTime.keys()].sort((a, b) => b - a).slice(0, 3).map(t => {
    const tied = byTime.get(t)!;
    if (tied.length === 1) return biAnchor(tied[0]!, asOf);
    const unique = new Map(tied.map(r => [JSON.stringify(r), r]));
    return biAnchor(unique.get([...unique.keys()].sort()[0]!)!, asOf, unique.size > 1);
  });
}

export function sameStay(a: BiAnchor, b: BiAnchor): boolean {
  return a.row.property_id === b.row.property_id && a.row.property_name === b.row.property_name && a.stayKey === b.stayKey;
}

export function comparablePrices(a: BiAnchor, b: BiAnchor): boolean {
  return a.eligiblePriced && b.eligiblePriced && sameStay(a, b) && a.key === b.key;
}

// Match the latest attempt within each source before combining display prices.
// An availability response from a second OTA cannot refresh an old price.
export function unifiedPriceView(latest: readonly BiHistoryRow[], history: readonly Row[], asOf: number) {
  const attempts = new Map<string, Row[]>();
  const key = (name: string, date: string, source: string) => JSON.stringify([name, date, source]);
  for (const row of history) {
    if (!inComparisonWindow(row.checkin_date, asOf)) continue;
    const k = key(row.property_name, row.checkin_date, row.source);
    const list = attempts.get(k) ?? [];
    list.push(row);
    attempts.set(k, list);
  }
  const capped = new Set<string>();
  const guarded = latest.map(r => {
    const rows = attempts.get(key(r.canonical_property_name, r.checkin, r.source));
    const a = rows && latestAttempts(rows, asOf)[0];
    // Do not let raw source labels outlive the evidence behind them. In
    // particular, sold_out_or_unavailable is not affirmative sell-out proof.
    if (!a || a.status === "unknown" || a.row.observed_at !== r.collected_at_jst ||
        a.row.evidence?.checkout !== r.checkout || a.row.availability_status_raw !== r.availability_status ||
        a.price !== r.normalized_total_price || r.is_price_excluded_from_dp || r.dp_exclusion_reason) {
      return { ...r, availability_status: "excluded", is_price_usable_for_dp_directional: false,
        is_price_excluded_from_dp: true, normalized_total_price: null };
    }
    if (!a?.eligiblePriced || a.row.observed_at !== r.collected_at_jst ||
        a.row.evidence?.checkout !== r.checkout || a.price !== r.normalized_total_price ||
        a.row.availability_status_raw !== r.availability_status || !r.is_price_usable_for_dp_directional ||
        r.is_price_excluded_from_dp || r.dp_exclusion_reason) {
      return { ...r, is_price_usable_for_dp_directional: false };
    }
    if (a.tier !== "direct" || a.room !== "confirmed_two_person_standard_room") {
      capped.add(key(r.canonical_property_name, r.checkin, ""));
    }
    return r;
  });
  return unifyByPropertyCheckin(guarded).map(r => {
    if (!capped.has(key(r.canonical_property_name, r.checkin, "")) || r.median_directional_price == null) return r;
    return { ...r, price_confidence: r.price_confidence === "high" ? "medium" as const : r.price_confidence,
      price_basis_confidence: r.price_basis_confidence === "high" ? "medium" as const : r.price_basis_confidence,
      price_confidence_reason: "directional_or_probable_only" };
  });
}

export function comparisonSnapshot(rows: readonly Row[], competitorNames: readonly string[], asOf: number) {
  const own = ["三浦屋", "ホテル喜らく"];
  const competitors = [...new Set(competitorNames)].filter(n => !own.includes(n)).sort();
  const names = new Set([...own, ...competitors]);
  const attempts = new Map<string, Row[]>();
  for (const r of rows) {
    if (!names.has(r.property_name) || !inComparisonWindow(r.checkin_date, asOf)) continue;
    const k = JSON.stringify([r.property_name, r.source, r.checkin_date]);
    const list = attempts.get(k) ?? [];
    list.push(r);
    attempts.set(k, list);
  }
  const cohorts = new Map<string, Map<string, BiAnchor>>();
  for (const list of attempts.values()) {
    const a = latestAttempts(list, asOf)[0]!;
    if (a.tier !== "direct" || a.room !== "confirmed_two_person_standard_room") continue;
    const group = cohorts.get(a.key) ?? new Map<string, BiAnchor>();
    group.set(a.row.property_name, a);
    cohorts.set(a.key, group);
  }
  // Choose the nearest fully matched date, then the largest panel and stable key.
  const matched = [...cohorts].filter(([, g]) => own.every(n => g.has(n)) && g.size > own.length)
    .sort(([ka, a], [kb, b]) => a.get("三浦屋")!.row.checkin_date.localeCompare(b.get("三浦屋")!.row.checkin_date)
      || b.size - a.size || (ka < kb ? -1 : ka > kb ? 1 : 0));
  const group = matched[0]?.[1];
  const prices = competitors.flatMap(n => group?.has(n) ? [group.get(n)!.price!] : []).sort((a, b) => a - b);
  const mid = Math.floor(prices.length / 2);
  const median = prices.length ? (prices[mid]! + prices[Math.floor((prices.length - 1) / 2)]!) / 2 : null;
  const first = group?.get("三浦屋");
  const miuraya = first?.price ?? null;
  const kiraku = group?.get("ホテル喜らく")?.price ?? null;
  const gap = miuraya !== null && kiraku !== null && median !== null ? Math.round(median - (miuraya + kiraku) / 2) : null;
  return {
    own_miuraya_price: miuraya, own_kiraku_price: kiraku,
    competitor_vs_own_price_gap: gap, priority_competitor_vs_own_price_gap: gap,
    price_comparison: {
      status: group ? "comparable" : "not_comparable", reason: group ? "matched_direct" : "no_matched_fresh_direct_cohort",
      policy: BI_COMPARISON_POLICY, checkin: first?.row.checkin_date ?? null, source: first?.row.source ?? null,
      key: first?.key ?? null, matched_cohorts: matched.length, own_count: group ? own.length : 0,
      competitor_count: prices.length, competitor_universe: competitors.length, competitor_median: median,
      observations: group ? [...group.keys()].sort().map(name => {
        const r = group.get(name)!.row;
        return { name, observed_at: r.observed_at, row_hash: r.evidence!.rowHash };
      }) : []
    }
  };
}

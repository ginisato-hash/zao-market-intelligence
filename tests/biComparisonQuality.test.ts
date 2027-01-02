import { latestObservations } from "../src/services/biWebDataExport";
import { describe, expect, it } from "vitest";
import { biAnchor, comparisonSnapshot, latestAttempts, unifiedPriceView } from "../src/services/biComparisonQuality";
import { parseHistoryForPriceHistory, type PriceHistoryInputRow as Row } from "../src/services/priceHistorySignals";
import { buildDpPressureByCheckin, buildMarketPriceMovements } from "../src/services/marketPriceMovementSignals";
import { buildOwnPropertyPriceRows } from "../src/services/ownPropertyPricesExport";
import { detectPriceChanges } from "../src/services/priorityPriceChangeDetection";

const now = Date.parse("2026-12-21T02:00:05+09:00");
const at = (hours: number) => new Date(now - hours * 3600_000).toISOString();
const ref = (name: string) => ({ canonical_property_key: name, display_name: name, canonical_property_name: name });
function row(name: string, value: number, age = 0, date = "2027-01-15"): Row {
  return {
    source: "booking", property_id: name, property_name: name, observed_at: at(age),
    occupancy_basis: "2_adults_1_rooms", availability_status_raw: "available_price_basis", checkin_date: date,
    normalized_total_price: value, basis_confidence: "A", warning_flags: "", source_classification: "",
    is_price_excluded_from_dp: false, is_price_usable_for_dp_directional: true, dp_exclusion_reason: "",
    basis_note: "room_basis=confirmed_two_person_standard_room", room_type_key: "std",
    evidence: { rowHash: "a".repeat(64), direct: true, excludedFalse: true, identityMatch: true, priceGrade: "A",
      priceBasis: "total", taxBasis: "included", children: "0", nights: "1", currency: "JPY", soldOut: "not_sold_out",
      scope: "2_adults_1_room_1_night", checkout: new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10) }
  };
}
const directional = (r: Row): Row => ({ ...r, basis_confidence: "B", evidence: { ...r.evidence!, direct: false, priceGrade: "B" } });
const excluded = (r: Row, reason: string): Row => ({ ...directional(r), dp_exclusion_reason: reason,
  is_price_excluded_from_dp: true, is_price_usable_for_dp_directional: false });
const movement = (rows: Row[]) => buildMarketPriceMovements(rows, now).movements;
const gap = (rows: Row[]) => comparisonSnapshot(rows, ["HAMMOND", "JURIN", "HAMMOND"], now);

describe("BI comparison eligibility and provenance", () => {
  const view = (rows: Row[]) => unifiedPriceView(latestObservations(rows.map(r => ({
    source: r.source, canonical_property_name: r.property_name, source_slug_or_code: r.property_id,
    checkin: r.checkin_date, checkout: r.evidence!.checkout, availability_status: r.availability_status_raw,
    normalized_total_price: r.normalized_total_price, is_price_usable_for_dp_directional: r.is_price_usable_for_dp_directional,
    collected_at_jst: r.observed_at, tier: "", basis_confidence: r.basis_confidence, basis_note: r.basis_note,
    source_classification: "booking_assumed_room_only_two_person_standard"
  }))), rows, now)[0]!;
  it("checks each display price against its own observation, even if another site just updated", () => {
    const stale = row("HAMMOND", 43410, 49);
    const newer = { ...row("HAMMOND", 31000), source: "jalan", availability_status_raw: "not_found" };
    expect(view([stale, newer])).toMatchObject({ median_directional_price: null, price_confidence: "low", unified_availability_status: "excluded", inventory_confidence: "low" });
    expect(view([row("HAMMOND", 45000, 48)])).toMatchObject({ median_directional_price: 45000, price_confidence: "high" });
    expect(view([directional(row("HAMMOND", 40000))])).toMatchObject({ median_directional_price: 40000, price_confidence: "medium" });
  });
  it("never promotes unavailable, conflicting, excluded, wrong-party or unsupported dates in the unified display", () => {
    const base = row("HAMMOND", 40000);
    const mixed = { ...base, warning_flags: "sold_out_or_unavailable_detected;price_seen" };
    expect(biAnchor(mixed, now)).toMatchObject({tier: "availability_unverified", status: "unknown", price: null});
    expect(view([row("HAMMOND", 39250, 2), mixed]).median_directional_price).toBeNull();
    for (const v of [row("HAMMOND", 40000, -1), row("HAMMOND", 40000, 1, "2028-01-15"),
      excluded(base, "excluded_room_type_large"), { ...base, occupancy_basis: "1_adults_1_rooms" },
      { ...base, availability_status_raw: "sold_out" }]) expect(view([v]).median_directional_price).toBeNull();
    expect(view([base, { ...base, property_id: "conflicting alias" }]).median_directional_price).toBeNull();
    expect(view([row("HAMMOND", 39250, 1), excluded(base, "later_failure")]).median_directional_price).toBeNull();
  });
  it("preserves the canonical flags and never converts a raw direction-only B/B into direct", () => {
    const header = "row_hash,source,canonical_property_name,source_property_id,checkin,checkout,collected_at_jst,group_adults,group_children,no_rooms,stay_nights,currency,stay_scope,availability_status,sold_out_status,normalized_total_price,normalized_total_price_basis,normalized_total_price_confidence,source_tax_or_fee_classification,basis_confidence,property_identity_match,is_price_usable_for_dp_direct,is_price_usable_for_dp_directional,is_price_excluded_from_dp,basis_note";
    const data = "c".repeat(64) + ",booking,HAMMOND,h,2027-02-19,2027-02-20," + at(1) + ",2,0,1,1,JPY,2_adults_1_room_1_night,available_price_basis,not_sold_out,39254,visible_booking_price_directional_only,B,official_visible_adder_not_available,B,true,false,true,false,room_basis=confirmed_two_person_standard_room";
    const parsed = parseHistoryForPriceHistory([{ filename: "canonical.csv", content: header + "\n" + data }]).rows[0]!;
    expect(biAnchor(parsed, now).tier).toBe("directional");
    const mixed = parseHistoryForPriceHistory([{ filename: "canonical.csv",
      content: header + ",warning_flags\n" + data + ",sold_out_or_unavailable_detected" }]).rows[0]!;
    expect(mixed).toMatchObject({ warning_flags: "sold_out_or_unavailable_detected", normalized_total_price: null,
      observed_at: parsed.observed_at, availability_status_raw: "unknown", is_price_excluded_from_dp: true,
      is_price_usable_for_dp_directional: false, evidence: { rowHash: parsed.evidence!.rowHash, soldOut:"unknown" } });
    expect(parsed.evidence?.rowHash).toBe("c".repeat(64));
    expect(biAnchor({ ...parsed, basis_confidence: "A", evidence: { ...parsed.evidence!, direct: true, priceGrade: "A" } }, now).tier).toBe("directional");
  });
  it("quarantines conflicting unified rows even when input order reverses", () => {
    const a = { source: "booking", canonical_property_name: "三浦屋", source_slug_or_code: "m",
      checkin: "2027-01-15", checkout: "2027-01-16", availability_status: "available_price_basis",
      normalized_total_price: 34776, is_price_usable_for_dp_directional: true, collected_at_jst: at(1), tier: "B" };
    const b = { ...a, normalized_total_price: 95286 };
    expect(latestObservations([a, b])).toEqual(latestObservations([b, a]));
    expect(latestObservations([a, b])[0]!.normalized_total_price).toBeNull();
  });
  it("matches both own properties to one cohort and counts each competitor once", () => {
    const own = [row("三浦屋", 34776), row("ホテル喜らく", 29330)];
    const panel = [row("HAMMOND", 16830), row("JURIN", 20000)];
    const all = [...own, ...panel, panel[0]!, row("三浦屋", 95286, 1, "2027-01-14")];
    const result = gap(all);
    expect(result).toEqual(gap(all.reverse()));
    expect(result.price_comparison).toMatchObject({ checkin: "2027-01-15", competitor_count: 2, own_count: 2, competitor_median: 18415 });
    expect(result.competitor_vs_own_price_gap).toBe(-13638);
    expect(gap([row("三浦屋", 34776, 0, "2027-03-21"), own[1]!, ...panel]).competitor_vs_own_price_gap).toBeNull();
    for (const mismatch of [{ source: "jalan" }, { room_type_key: "other" }, { occupancy_basis: "1_adults_1_rooms" },
      { evidence: { ...own[0]!.evidence!, taxBasis: "excluded" } }, { observed_at: at(48.01) }, { observed_at: at(-1) }]) {
      expect(gap([{ ...own[0]!, ...mismatch }, own[1]!, ...panel]).price_comparison.status).toBe("not_comparable");
    }
  });
  it("quarantines same-time conflicts independently of order, including exclusions", () => {
    const a = row("三浦屋", 34776);
    const b = row("三浦屋", 95286);
    for (const r of [b, excluded(a, "excluded_room_type_large")]) {
      expect(latestAttempts([a, r], now)).toEqual(latestAttempts([r, a], now));
      expect(latestAttempts([a, r], now)[0]!.price).toBeNull();
    }
  });
  it.each([
    ["ホテル喜らく", "2027-02-16", 66456, 50661, "excluded_room_type_single"],
    ["三浦屋", "2027-01-14", 46539, 130100, "excluded_room_type_large"],
    ["三浦屋", "2027-01-15", 34776, 95286, ""]
  ] as const)("prevents false own price changes %s %s", (name, date, before, after, reason) => {
    const a = row(name, before, 24, date);
    const b = row(name, after, 0, date);
    const rows = reason.includes("single") ? [excluded(a, reason), directional(b)] : [a, reason ? excluded(b, reason) : directional(b)];
    const input = { rows, asOf: now, properties: [ref(name)] };
    expect(detectPriceChanges({ ...input, targetType: "own_property" })).toEqual([]);
    expect(buildOwnPropertyPriceRows({ ...input, coverageByPropertyKey: new Map() })[0]!.own_price_max).toBeNull();
  });
  it.each([["HAMMOND", 600, 57420, 39254], ["OAKHILL", 902, 18200, 18100],
    ["ペンション木いちご", 114, 24800, 22996], ["おおみや旅館", 766, 20000, 23500], ["わかまつや", 26, 24000, 22000]] as const)(
    "keeps %s directional evidence out of numerator, denominator and freshness", (name, hours, from, to) => {
      const a = directional(row(name, from, hours, "2026-12-29"));
      const b = directional(row(name, to, 0, "2026-12-29"));
      const m = movement([a, b])[0]!;
      expect(m.observation_interval_hours).toBe(hours);
      expect(m.price_confidence).not.toBe("high");
      expect(m.row_weight).toBe(0);
      expect(m.notes).toContain("directional/B/B");
      expect(m.price_delta_abs).toBe(hours <= 48 ? to - from : null);
      expect(buildDpPressureByCheckin([m])).toEqual([]);
    });
  it.each(["2027-01-04", "2027-03-10"])("non-votes never dilute %s", date => {
    const valid = [row("JURIN", 18000, 25, date), row("JURIN", 22000, 2, date)];
    const extra = [directional(row("HAMMOND", 18000, 20, date)), directional(row("HAMMOND", 18000, 0, date))];
    const pressure = buildDpPressureByCheckin(movement(valid));
    expect(pressure[0]!.weighted_sample_count).toBe(1);
    expect(buildDpPressureByCheckin(movement([...valid, ...extra]))).toEqual(pressure);
  });
  it.each([["名湯舎 創", "sold_out_or_unavailable", 1260], ["ル・ベール蔵王", "sold_out_or_unavailable", 1252],
    ["ペンションぷうたろう", "visible_no_safe_price", 24]] as const)("does not infer sellout or inherit an old price for %s", (name, status, hours) => {
    const last = { ...excluded(row(name, 1), "unknown_room_basis_excluded"), availability_status_raw: status, normalized_total_price: null };
    const m = movement([row(name, 145455, hours), last])[0]!;
    expect(m).toMatchObject({ latest_availability_status: "unknown", last_available_price: null, movement_score: 0,
      row_weight: 0, price_confidence: "low", latest_price: null, movement_type: "not_comparable" });
    expect(m.notes).toContain("excluded");
  });
  it.each([
    ["おおみや", "2026-12-28", "family_or_suite", 80080, 118],
    ["ル・ベール", "2026-12-29", "single", 21500, 108],
    ["名湯舎 創", "2026-12-22", "family_or_suite", 45540, 126]
  ] as const)("does not reopen %s using an excluded replacement", (name,date,room,amount,hours) => {
    const latest=excluded(row(name,amount,0,date),"excluded_room_type_"+room);
    const previous={...row(name,30000,hours,date),availability_status_raw:"sold_out",normalized_total_price:null,
      evidence:{...latest.evidence!,soldOut:"sold_out",direct:true,priceGrade:"A"}};
    const m=movement([previous,latest])[0]!;
    expect(m).toMatchObject({movement_type:"not_comparable",latest_price:null,latest_availability_status:"unknown",row_weight:0,movement_score:0});
    expect(view([latest])).toMatchObject({unified_availability_status:"excluded",inventory_confidence:"low"});
  });
  it("does not combine the two own-property prices on different stays or OTAs",()=>{
    const miuraya=row("三浦屋",142929,1,"2026-12-31");
    const kiraku={...row("ホテル喜らく",92048,1,"2027-01-02"),source:"jalan"};
    expect(gap([miuraya,kiraku,row("JURIN",30690,2,"2026-12-31")])).toMatchObject({competitor_vs_own_price_gap:null});
  });
  it("uses inclusive 48h and isolates remote monitoring, missing eligibility and unknown time", () => {
    const probable = { ...row("JURIN", 18000), basis_note: "room_basis=probable_two_person_standard_room" };
    expect(biAnchor(probable, now).tier).not.toBe("direct");
    expect(biAnchor(row("JURIN", 18000, 48), now).tier).toBe("direct");
    expect(biAnchor(row("JURIN", 18000, 48.001), now).price).toBeNull();
    for (const date of ["2026-08-10", "2026-12-21", "2028-02-29", "2029-02-01"]) {
      expect(biAnchor(row("JURIN", 18000, 0, date), now).tier).toBe("monitoring_only");
    }
    const minimal = parseHistoryForPriceHistory([{ filename: "old.csv", content: "source,checkin,normalized_total_price\nbooking,2027-01-15,11223" }]);
    expect(biAnchor(minimal.rows[0]!, now).price).toBeNull();
    const a = row("JURIN", 18000);
    expect(latestAttempts([a, { ...a, observed_at: "bad" }], now)[0]!.price).toBeNull();
  });
});

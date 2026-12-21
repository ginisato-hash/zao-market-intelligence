import { describe, it, expect, vi, afterEach } from "vitest";
import { isFutureStay, collectionDay, requireFutureStay, InvalidCollectionStay } from "../src/services/collectionStayDate";
import { buildPlannerDrivenBookingPlan, buildPlannerDrivenJalanMatrix, buildBookingPlan, buildJalanTargetMatrix, selectMarketRefreshDates } from "../src/services/autoRunnerMarketRefresh";
import { selectPreviewDates } from "../src/services/autoRunnerBookingPreview";

afterEach(() => { vi.useRealTimers(); });
describe("09 JST collection scope", () => {
  it("replaces the expired August peak with one future Saturday, within budget", () => {
    const today = "2026-12-21";
    const dates = ["2026-12-26", "2027-01-02", "2027-01-09"];
    const booking = buildBookingPlan(today).selected_targets;
    const jalan = buildJalanTargetMatrix(today);
    const plannedBooking = buildPlannerDrivenBookingPlan(booking.map(t => t.property_slug), today);
    const plannedJalan = buildPlannerDrivenJalanMatrix(jalan.map(t => t.jalan_yad_id), today);
    expect(plannedBooking.selected_targets).toEqual(booking);
    expect(plannedJalan.targets).toEqual(jalan);
    expect(booking).toHaveLength(9);
    expect(jalan).toHaveLength(15);
    for (const plan of [booking, jalan]) expect([...new Set(plan.map(t => t.checkin))]).toEqual(dates);
    expect(selectMarketRefreshDates(today, "2026-08-10")).toEqual(dates);
    expect(selectPreviewDates(today, "2026-08-10")).toEqual(dates);
  });
  it.each([selectPreviewDates, selectMarketRefreshDates])("rejects forced past, today, duplicates and malformed dates", select => {
    expect(select("2026-02-30", "2027-01-01")).toEqual([]);
    const forced = ["2026-08-10", "2026-12-21", "2027-02-29", "2027-01-01", "2027-01-01"];
    expect(select("2026-12-21", "2026-12-21", 1, forced)).toEqual(["2027-01-01", "2026-12-26", "2027-01-02", "2027-01-09"]);
    expect(isFutureStay("2028-02-29", "2028-02-28")).toBe(true);
  });
  it("rejects stale or mismatched URL dates on both sites immediately before navigation", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-25T14:59:59.999Z"));
    const today = collectionDay();
    expect(today).toBe("2026-12-25");
    const b = buildBookingPlan(today).selected_targets[0]!;
    const j = buildJalanTargetMatrix(today)[0]!;
    const sites = [["booking", b.url_sanitized], ["jalan", j.target_url]] as const;
    for (const [site, url] of sites) {
      expect(() => requireFutureStay("2026-12-26", site, url)).not.toThrow();
      expect(() => requireFutureStay("2026-12-27", site, url)).toThrow(InvalidCollectionStay);
      expect(() => requireFutureStay("2026-12-26", site, url + (site === "booking" ? "&checkin=2026-08-10" : "&stayMonth=08"))).toThrow(InvalidCollectionStay);
    }
    vi.advanceTimersByTime(1);
    expect(collectionDay()).toBe("2026-12-26");
    for (const [site, url] of sites) expect(() => requireFutureStay("2026-12-26", site, url)).toThrow(InvalidCollectionStay);
  });
});

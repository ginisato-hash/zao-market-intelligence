import { createHash } from "node:crypto";
import { basename } from "node:path";
import { buildPriorityCompetitorTargets, todayJstIso } from "./priorityRecrawlTargets";
import { roundRobinByGroup, todaysSelectedTargets } from "./priorityRefreshTiers";
import { checkoutForOneNight } from "./bookingRenderedDomProbe";

export const CRITICAL_FORMAT = "pricing_critical_booking_identity_v1";

export function criticalDigest(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

// Use the exact competitor queue selected by this job, independently of the
// low-confidence recrawl plan. Dates are anchored to the actual collection day.
export function criticalSelection(todayIso: string, cap: number) {
  if (!Number.isSafeInteger(cap) || cap < 1) throw new Error("INVALID_CRITICAL_CAP");
  const { targets } = buildPriorityCompetitorTargets({ todayIso });
  const due = todaysSelectedTargets(targets, todayIso).filter(t => t.source === "booking" && t.target_type === "competitor");
  return roundRobinByGroup(due, t => t.canonical_property_key).slice(0, cap);
}

export function matchesCriticalPage(finalUrl: string, slug: string, checkin: string): boolean {
  try {
    const url = new URL(finalUrl);
    if (url.origin !== "https://www.booking.com" || url.username || url.password ||
        url.pathname !== "/hotel/jp/" + slug + ".ja.html") return false;
    const expected = { checkin, checkout: checkoutForOneNight(checkin), group_adults: "2", group_children: "0", no_rooms: "1", selected_currency: "JPY" };
    if (Array.from(url.searchParams.keys()).some(k =>
      /^(?:checkin_.+|checkout_.+|room\d+|adults?|children|rooms?|currency|group_rooms|stay_length|nflt)$/iu.test(k) ||
      (Object.hasOwn(expected, k.toLowerCase()) && k !== k.toLowerCase()))) return false;
    return Object.entries(expected).every(([name, value]) => {
      const actual = url.searchParams.getAll(name);
      return actual.length === 1 && actual[0] === value;
    });
  } catch {
    return false;
  }
}

export function verifiedCriticalPage(input: {
  httpStatus: number; slug: string; checkin: string; blocked: boolean; navigations: number;
  responseUrl: string; beforeUrl: string; afterUrl: string; bodyText: string; error: string;
}): boolean {
  return input.httpStatus === 200 && !input.blocked && input.navigations === 1 &&
    input.bodyText.trim().length > 0 && input.error === "" &&
    [input.responseUrl, input.beforeUrl, input.afterUrl].every(url => matchesCriticalPage(url, input.slug, input.checkin));
}

// Only the child of the current producer receives the content digest. Never
// resolve a missing priority identity via the latest rotating batch or an alias.
export function criticalSlugs(path: string, raw: string, expectedDigest: string | undefined, cap: number, day = todayJstIso()): string[] | null {
  const data = JSON.parse(raw) as {
    format?: string; generated_at_jst?: string; live_collection_executed?: boolean; selection_model?: string;
    rows?: Array<Record<string, unknown>>;
  };
  const file = basename(path);
  if (!file.startsWith("pricing_critical_") && expectedDigest === undefined && data.format !== CRITICAL_FORMAT &&
      data.selection_model !== "stateless_tiered_date_sla") return null;
  const collected = data.generated_at_jst;
  if (!/^pricing_critical_competitor_recrawl_\d{8}_\d{6}\.json$/u.test(file) ||
      !expectedDigest || criticalDigest(raw) !== expectedDigest || data.format !== CRITICAL_FORMAT ||
      data.selection_model !== "stateless_tiered_date_sla" || data.live_collection_executed !== true ||
      typeof collected !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+09:00$/u.test(collected) ||
      !Number.isFinite(Date.parse(collected)) || collected.slice(0, 10) !== day ||
      !Array.isArray(data.rows) || data.rows.length > cap) throw new Error("CRITICAL_ARTIFACT_NOT_BOUND");
  const targets = criticalSelection(day, cap);
  const seen = new Set<string>();
  return data.rows.map(r => {
    const matches = targets.filter(t => t.canonical_property_name === r.canonical_property_name && t.checkin === r.checkin);
    const target = matches[0];
    if (matches.length !== 1 || !target || r.source !== "booking" || r.property_slug !== target.property_slug ||
        r.checkout !== checkoutForOneNight(target.checkin) || r.page_identity_verified !== true) {
      throw new Error("CRITICAL_TARGET_NOT_BOUND");
    }
    const key = target.property_slug + "/" + target.checkin;
    if (seen.has(key)) throw new Error("CRITICAL_DUPLICATE_TARGET");
    seen.add(key);
    return target.property_slug;
  });
}

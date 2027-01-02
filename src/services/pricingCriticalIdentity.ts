import { createHash } from "node:crypto";
import { basename } from "node:path";
import { buildPriorityCompetitorTargets, todayJstIso } from "./priorityRecrawlTargets";
import { roundRobinByGroup, todaysSelectedTargets } from "./priorityRefreshTiers";
import type { BookingUiBlockGuard } from "./bookingUiBlockGuard";
import type { BrowserContext, Page, Request, Response, Frame } from "playwright";
import { observeBookingCurrentDocument } from "./bookingCurrentDocument";
import { bookingServedTuple } from "./bookingProductObservability";
import { buildBookingRenderedDomUrl, checkoutForOneNight } from "./bookingRenderedDomProbe";

export const CRITICAL_FORMAT = "pricing_critical_booking_identity_v2";

// This collector owns a single context, with one scheduled page at a time.
// Keep denials sticky across page teardown and between consecutive targets.
export function guardCriticalContext(context: BrowserContext) {
  let failure: string | null = null, opening = false, opened: Page | undefined;
  const check = () => {
    if (failure) throw new Error("CRITICAL_BOOKING_STOP_" + failure);
  };
  context.on("page", page => {
    if (!opening || opened) failure ??= "UNEXPECTED_PAGE";
    else opened = page;
  });
  context.on("response", response => {
    const code = response.status();
    if (code !== 403 && code !== 429) return;
    try {
      const host = new URL(response.url()).hostname.replace(/\.$/u, "");
      if (host === "booking.com" || host.endsWith(".booking.com")) failure ??= "HTTP_" + code;
    } catch { failure ??= "RESPONSE_UNVERIFIED"; }
  });
  context.on("serviceworker", () => { failure ??= "UNEXPECTED_WORKER"; });
  return {
    check,
    async nextPage(): Promise<Page> {
      check();
      if (opening || context.pages().length || context.serviceWorkers().length) throw new Error("CRITICAL_CONTEXT_BUSY");
      opening = true;
      opened = undefined;
      try {
        const page = await context.newPage();
        if (opened !== page || context.pages().length !== 1) failure ??= "UNEXPECTED_PAGE";
        check();
        return page;
      } finally { opening = false; }
    }
  };
}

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
    const lang = url.searchParams.getAll("lang");
    if (url.hash || lang.length > 1 || (lang.length === 1 && lang[0] !== "ja") ||
        Array.from(url.searchParams.keys()).some(k => !Object.hasOwn(expected, k) && k !== "lang")) return false;
    return Object.entries(expected).every(([name, value]) => {
      const actual = url.searchParams.getAll(name);
      return actual.length === 1 && actual[0] === value;
    });
  } catch {
    return false;
  }
}

export interface CriticalDocument {
  initial_status: 200 | 202;
  current_status: 200;
  main_documents: 1 | 2;
  served_tuple_sha256: string;
  body_sha256: string;
}

function matchesDocument(doc: unknown, slug: string, checkin: string): doc is CriticalDocument {
  if (!doc || typeof doc !== "object") return false;
  const d = doc as Partial<CriticalDocument>;
  const url = buildBookingRenderedDomUrl({ slug, checkin, canonicalPropertyName: "" });
  return d.current_status === 200 &&
    ((d.initial_status === 200 && d.main_documents === 1) || (d.initial_status === 202 && d.main_documents === 2)) &&
    d.served_tuple_sha256 === bookingServedTuple(url, slug, checkin, checkoutForOneNight(checkin)) &&
    typeof d.body_sha256 === "string" && /^[a-f0-9]{64}$/u.test(d.body_sha256) && d.body_sha256 !== criticalDigest("");
}

// Observe the existing tab without initiating another request. A 202 cannot
// supply a quote. For a natural transition require the same stay throughout
// and the same verified 200 loader and document on both sides of the read.
export async function observeCriticalPage(page: Page, guard: BookingUiBlockGuard, slug: string, checkin: string) {
  const observer = await observeBookingCurrentDocument(page);
  const checkout = checkoutForOneNight(checkin);
  const requests: Request[] = [], statuses: number[] = [];
  let invalid = false, navigations = 0;
  const matches = (url: string) => matchesCriticalPage(url, slug, checkin);
  const request = (r: Request) => {
    if (!r.isNavigationRequest()) return;
    try {
      if (r.frame() !== page.mainFrame()) return;
      if (r.method() !== "GET" || !matches(r.url()) || r.redirectedFrom() || requests.length >= 2) invalid = true;
      else requests.push(r);
    } catch { invalid = true; }
  };
  const response = (r: Response) => {
    if (!r.request().isNavigationRequest()) return;
    try {
      if (r.frame() !== page.mainFrame()) return;
      if (!matches(r.url()) || r.request() !== requests[statuses.length] || r.fromServiceWorker()) invalid = true;
      else statuses.push(r.status());
    } catch { invalid = true; }
  };
  const navigation = (frame: Frame) => {
    if (frame !== page.mainFrame()) return;
    navigations++;
    if (!matches(frame.url()) || navigations > 2) invalid = true;
  };
  page.on("request", request).on("response", response).on("framenavigated", navigation);
  return {
    async bind(initial: Response | null) {
      const same = () => !invalid && guard.stateVerified && !guard.hardStop && !guard.reason && initial && initial.request() === requests[0] &&
        initial.status() === statuses[0] && requests.length === statuses.length && statuses.length === navigations &&
        (statuses.join(",") === "200" || statuses.join(",") === "202,200");
      if (!same()) return null;
      const proof = await observer.bind({propertySlug:slug, checkin, checkout});
      if (!proof) return null;
      try { await proof.assertUnchanged(); } catch { await proof.dispose(); return null; }
      return async (bodyText: string): Promise<CriticalDocument | null> => {
        try {
          if (!await guard.checkpoint()) return null;
          await proof.assertUnchanged();
          const tuple = bookingServedTuple(page.url(), slug, checkin, checkout);
          if (!same() || !matches(page.url()) || !tuple || !bodyText.trim()) return null;
          return { initial_status: statuses[0] === 202 ? 202 : 200, current_status: proof.responseStatus,
            main_documents: navigations === 1 ? 1 : 2, served_tuple_sha256: tuple, body_sha256: criticalDigest(bodyText) };
        } catch { return null; }
        finally { await proof.dispose(); }
      };
    },
    async dispose() {
      page.off("request", request).off("response", response).off("framenavigated", navigation);
      await observer.dispose();
    }
  };
}

export function verifiedCriticalPage(input: {
  httpStatus: number; slug: string; checkin: string; blocked: boolean; document: CriticalDocument | null;
  responseUrl: string; beforeUrl: string; afterUrl: string; bodyText: string; error: string;
}): boolean {
  const doc = input.document;
  return matchesDocument(doc, input.slug, input.checkin) && input.httpStatus === doc.initial_status &&
    !input.blocked && input.bodyText.trim().length > 0 && input.error === "" &&
    doc.body_sha256 === criticalDigest(input.bodyText) &&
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
        r.checkout !== checkoutForOneNight(target.checkin) || r.page_identity_verified !== true ||
        !matchesDocument(r.document_evidence, target.property_slug, target.checkin)) {
      throw new Error("CRITICAL_TARGET_NOT_BOUND");
    }
    const key = target.property_slug + "/" + target.checkin;
    if (seen.has(key)) throw new Error("CRITICAL_DUPLICATE_TARGET");
    seen.add(key);
    return target.property_slug;
  });
}

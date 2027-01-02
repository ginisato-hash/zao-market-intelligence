import { BookingUiBlockGuard } from "../src/services/bookingUiBlockGuard";
import { chromium } from "playwright";
import { bookingServedTuple } from "../src/services/bookingProductObservability";
import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { buildBookingRenderedDomUrl, checkoutForOneNight } from "../src/services/bookingRenderedDomProbe";
import { todayJstIso } from "../src/services/priorityRecrawlTargets";
import { CRITICAL_FORMAT, criticalDigest, criticalSelection, criticalSlugs, guardCriticalContext, matchesCriticalPage, observeCriticalPage, verifiedCriticalPage } from "../src/services/pricingCriticalIdentity";

it("retains a late context denial or unplanned second tab until shutdown", async () => {
  const browser = await chromium.launch({headless:true});
  try {
    for (const test of ["popup", "denied", "normal"]) {
      const context = await browser.newContext({serviceWorkers:"block"});
      await context.route("**/*", r => r.fulfill({status:test === "denied" ? 429 : 200, body:"ok"}));
      const boundary = guardCriticalContext(context);
      const first = await boundary.nextPage();
      await first.goto("https://www.booking.com/fixture");
      if (test === "popup") await (await context.newPage()).close();
      await first.close();
      if (test === "normal") await (await boundary.nextPage()).close();
      else await expect(boundary.nextPage()).rejects.toThrow(test === "denied" ? "HTTP_429" : "UNEXPECTED_PAGE");
      await context.close();
      if (test === "normal") boundary.check();
      else expect(() => boundary.check()).toThrow("CRITICAL_BOOKING_STOP");
    }
  } finally { await browser.close(); }
}, 15000);

const file = "pricing_critical_competitor_recrawl_20270102_133620.json";
const day = "2027-01-02";
const sample = (d = day) => ({
  format: CRITICAL_FORMAT, generated_at_jst: d + "T13:35:05+09:00", live_collection_executed: true,
  selection_model: "stateless_tiered_date_sla",
  rows: criticalSelection(d, 8).map(({canonical_property_name, property_slug, source, checkin}, i) => ({
    canonical_property_name, property_slug, source, checkin, checkout: checkoutForOneNight(checkin), page_identity_verified: true,
    document_evidence: { initial_status:200 as const, current_status:200 as const, main_documents:1 as const,
      served_tuple_sha256:bookingServedTuple(buildBookingRenderedDomUrl({slug:property_slug,checkin,canonicalPropertyName:canonical_property_name}),
        property_slug,checkin,checkoutForOneNight(checkin))!, body_sha256:criticalDigest("宿泊料金") },
    classification: i === 2 ? "excluded" : "directional", primary_price_numeric: i === 2 ? null : 23100 + i,
    room_basis: i === 2 ? "unknown_room_basis" : "confirmed_two_person_standard_room", primary_room_name: "ツインルーム",
    availability_status: i === 2 ? "sold_out_or_unavailable" : "available_price_basis"
  }))
});

describe("priority competitor identity survives the child boundary", () => {
  it("selects these three even when a separate batch only contains one", () => {
    const d = sample(), raw = JSON.stringify(d);
    expect(criticalSlugs(file, raw, criticalDigest(raw), 8, day)).toEqual([
      "hammond-takamiya","onsen-amp-stay-oakhill","ji-tian-wu-shan-xing-shi",
      "hammond-takamiya","onsen-amp-stay-oakhill","ji-tian-wu-shan-xing-shi",
      "hammond-takamiya","onsen-amp-stay-oakhill"
    ]);
    expect(criticalSlugs("booking_market_recrawl_preview_20270102_133620.json", "{}", undefined, 8, day)).toBeNull();
    expect(() => criticalSlugs(file, raw, undefined, 8, day)).toThrow();
    expect(() => criticalSlugs(file, raw + " ", criticalDigest(raw), 8, day)).toThrow();
    expect(() => criticalSlugs(file, raw, criticalDigest(raw), 8, "2027-01-03")).toThrow();
    expect(() => criticalSlugs(file, raw, criticalDigest(raw), 6, day)).toThrow();
  });
  it.each([
    { property_slug: undefined }, { property_slug: "onsen-amp-stay-oakhill" }, { source: "jalan" },
    { canonical_property_name: "ホテル喜らく", property_slug: "xi-raku" }, { checkin: "2027-01-31", checkout: "2027-02-01" },
    { checkout: "2027-02-01" }, { page_identity_verified: false }, { document_evidence: undefined },
    { document_evidence: sample().rows[1]!.document_evidence },
    { document_evidence: {...sample().rows[0]!.document_evidence, initial_status:202} },
    { document_evidence: {...sample().rows[0]!.document_evidence, body_sha256:criticalDigest("")} }
  ])("refuses even a self-consistent wrong identity %j", change => {
    const d = sample();
    Object.assign(d.rows[0]!, change);
    const raw = JSON.stringify(d);
    expect(() => criticalSlugs(file, raw, criticalDigest(raw), 8, day)).toThrow("CRITICAL_TARGET_NOT_BOUND");
  });
  it("rejects duplicates and bounced pages", () => {
    const d = sample();
    const r = d.rows[0]!;
    d.rows[1] = r;
    const raw = JSON.stringify(d);
    expect(() => criticalSlugs(file, raw, criticalDigest(raw), 8, day)).toThrow("CRITICAL_DUPLICATE_TARGET");
    const url = buildBookingRenderedDomUrl({ slug: r.property_slug, checkin: r.checkin, canonicalPropertyName: r.canonical_property_name });
    const matches = (u: string) => matchesCriticalPage(u, r.property_slug, r.checkin);
    expect(matches(url)).toBe(true);
    const page = {responseUrl:url,beforeUrl:url,afterUrl:url,checkin:r.checkin,slug:r.property_slug,
      httpStatus:200,blocked:false,document:r.document_evidence,bodyText:"宿泊料金",error:""};
    expect(verifiedCriticalPage(page)).toBe(true);
    for (const bad of [{responseUrl:""}, {afterUrl:url.replace(r.property_slug,"xi-raku")}, {beforeUrl:""},
      {httpStatus:403}, {httpStatus:202}, {document:null}, {bodyText:"差替え"}, {document:{...page.document,main_documents:2 as const}}, {blocked:true}, {bodyText:" "}, {error:"timeout"}])
      expect(verifiedCriticalPage({...page,...bad})).toBe(false);
    for (const u of [url + "&aid=bad", url + "&lang=en", url + "&group_rooms=2", url + "&room1=A", url + "&checkin_year=2029", url + "&group_adults=1", url.replace("2&no_rooms", "1&no_rooms"), url.replace("JPY","EUR"),
      url.replace("www.booking.com", "example.invalid"), url.replace(r.property_slug,"xi-raku"), url.replace(r.checkin,day)]) expect(matches(u)).toBe(false);
  });
  it("accepts only the existing verified 200 document and rejects a new loader across the body read", async () => {
    const browser = await chromium.launch({headless:true});
    const {property_slug:slug, checkin, canonical_property_name:canonicalPropertyName} = sample().rows[0]!;
    const url = buildBookingRenderedDomUrl({slug,checkin,canonicalPropertyName});
    try {
      for (const mode of ["direct", "natural", "pending", "denied", "throttled", "wrong", "fetch403", "late429", "extra", "reload", "replace", "body-denial", "same-document"]) {
        const context = await browser.newContext({serviceWorkers:"block"});
        let served = 0;
        // In-memory response only. The 202 -> 200 progression is initiated by
        // the fixture document, never by the observer.
        await context.route("**/*", route => {
          if (!route.request().isNavigationRequest()) {
            if (route.request().url().endsWith("/fixture-data")) return route.fulfill({status:mode === "fetch403" ? 403 : 429, body:""});
            return route.abort();
          }
          served++;
          const first202 = !["direct", "extra", "reload", "replace", "body-denial", "same-document"].includes(mode);
          const status = served === 1 ? (first202 ? 202 : 200) : mode === "denied" ? 403 : mode === "throttled" ? 429 : 200;
          const transit = served === 1 && (first202 && mode !== "pending" || mode === "extra");
          const body = transit ? '<script>setTimeout(()=>location.replace(' +
            JSON.stringify(mode === "wrong" ? url.replace(slug,"xi-raku") : url) + '),70)</script>' : "<main>宿泊料金</main>";
          return route.fulfill({status,contentType:"text/html; charset=utf-8",body});
        });
        const page = await context.newPage();
        const guard = new BookingUiBlockGuard(page);
        const o = await observeCriticalPage(page,guard,slug,checkin);
        try {
          const initial = await page.goto(url, {waitUntil:"domcontentloaded"});
          await page.locator("main").waitFor({timeout:3000});
          if (mode === "fetch403") await page.evaluate(() => fetch("/fixture-data").then(r=>r.status));
          const finish = await o.bind(initial);
          const body = await page.locator("body").innerText();
          if (mode === "late429") await page.evaluate(() => fetch("/fixture-data").then(r=>r.status));
          if (mode === "reload") await page.reload();
          if (mode === "replace") await page.evaluate(() => {
            document.documentElement.replaceWith(document.documentElement.cloneNode(true));
          });
          if (mode === "body-denial") await page.evaluate(() => { document.body.innerText = "Security Check: CAPTCHA"; });
          if (mode === "same-document") await page.evaluate(() => history.pushState({}, "", "#elsewhere"));
          const result = finish ? await finish(body) : null;
          if (mode === "direct" || mode === "natural") {
            expect(result, mode).toEqual({...sample().rows[0]!.document_evidence,
              initial_status:mode === "direct" ? 200 : 202, main_documents:mode === "direct" ? 1 : 2});
          } else expect(result, mode).toBeNull();
          expect(guard.reason,mode).toBe(["denied","fetch403"].includes(mode) ? "forbidden_403" :
            ["throttled","late429"].includes(mode) ? "rate_limited_429" : mode === "body-denial" ? "captcha_or_login_wall" : null);
          expect(served,mode).toBe(["direct","pending","replace","body-denial","same-document"].includes(mode) ? 1 : 2);
        } finally { await o.dispose(); await context.close(); guard.dispose(); }
      }
    } finally { await browser.close(); }
  }, 30000);
  it("runs the real append entry isolated, with no batch plan; no second append, conflict or empty success", () => {
    const root = mkdtempSync(join(tmpdir(), "critical-binding-"));
    const entry = resolve("src/scripts/runBookingMarketRecrawlAppendPlan.ts");
    const loader = resolve("node_modules/tsx/dist/loader.mjs");
    const run = (preview: ReturnType<typeof sample>, mirror = false) => {
      const raw = JSON.stringify(preview);
      writeFileSync(join(root, file), raw);
      const out = spawnSync(process.execPath, ["--import",loader,entry], {
        cwd: root, timeout: 15000, encoding:"utf8", env: {
          TZ:"Asia/Tokyo",TMPDIR:root,TSX_DISABLE_CACHE:"1", ZMI_TRUSTED_MIRROR_ENABLED:mirror ? "1" : "0",
          ZMI_RECRAWL_APPEND_ARTIFACT:join(root,file), ZMI_CRITICAL_PREVIEW_SHA256:criticalDigest(raw),
          ZMI_APPEND_BOOKING_MARKET_RECRAWL:"1", ZMI_APPEND_CONFLICT_POLICY:"skip_conflicts_append_unique"
        }
      });
      return { status:out.status, text:out.stdout + out.stderr };
    };
    mkdirSync(join(root,".data/history"), { recursive:true });
    const d = sample(todayJstIso());
    const first = run(d);
    expect(first.status, first.text).toBe(0);
    expect(first.text).toContain("rows_written=8");
    const history = () => readdirSync(join(root,".data/history")).filter(f=>f.endsWith(".csv")).sort()
      .map(f => readFileSync(join(root,".data/history",f),"utf8")).join("");
    const before = history();
    for (const slug of new Set(d.rows.map(r=>r.property_slug))) expect(before).toContain(slug);
    const replay = run(d);
    expect(replay.status, replay.text).toBe(0);
    expect(replay.text).toContain("noop_all_duplicates");
    const pendingMirror = run(d,true);
    expect(pendingMirror.status).toBe(1);
    expect(pendingMirror.text).toContain("REQUIRED_NOT_VERIFIED");
    d.rows[0]!.primary_price_numeric = 39990;
    expect(run(d).status).toBe(1);
    expect(run({...d,rows:[]}).status).toBe(1);
    expect(history()).toBe(before);
    const dir = join(root, ".data/history");
    const csv = join(dir, readdirSync(dir).find(f=>f.endsWith(".csv"))!);
    const raw = readFileSync(csv,"utf8");
    const firstRow = raw.split("\n")[1]!;
    writeFileSync(csv, raw.trimEnd() + "\n" + firstRow + "\n");
    const repeated = history();
    expect(run(sample(todayJstIso())).status).toBe(1);
    expect(history()).toBe(repeated);
  }, 60000);
});

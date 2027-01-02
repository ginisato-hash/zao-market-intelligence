import type { JalanImprovedExtractionCandidate } from "./jalanBoundedCollectionProbeImproved";
import type { ObservationAvailabilityStatus } from "./marketObservationSchema";
import { extractJalanProductRecords, stripRelatedPropertySections } from "../collectors/jalanProductBlockExtractor";

// Both probes build their own fixed party and dates. Do not accept a redirect
// with a different target, a missing field, or competing values for a field.
export function coreTargetMatches(requested: string, final: string | null): boolean {
  if (!final) return false;
  try {
    const a = new URL(requested), b = new URL(final);
    if (a.protocol !== "https:" || a.origin !== b.origin || a.pathname !== b.pathname || b.username || b.password) return false;
    for (const [key, value] of a.searchParams) {
      if (key === "lang") continue;
      const values = b.searchParams.getAll(key);
      if (values.length !== 1 || values[0] !== value) return false;
    }
    return true;
  } catch { return false; }
}

function propertySection(text: string): string {
  return stripRelatedPropertySections(text).split(/現在の検索条件に近い宿|他の条件で検索する|他の宿を探す|他の宿をご利用ください/u, 1)[0]!;
}

// Several rooms can share the same bracketed label on a single plan. Keep
// physical attributes from the room's own heading even on a later solo listing.
// Amounts, points, badge counts, marketing copy and row order are not identities.
export function coreJalanRoomName(label: string, rawRow: string): string {
  const text = rawRow.normalize("NFKC");
  const suffix = /^【[^】]+】([^\r\n]*)/u.exec(text)?.[1] ?? "";
  const area = /(\d+(?:\.\d+)?)\s*(?:m2|平米|平方メートル)/iu.exec(suffix)?.[1];
  const tatami = /(\d+(?:\.\d+)?)\s*畳/u.exec(suffix)?.[1];
  if (!area && !tatami) return label;
  const bath = /バス\s*(?:・\s*トイレ|トイレ)?\s*付/u.test(suffix);
  const noBath = /バスなし/u.test(suffix) || /(?:^|\n)\s*※?バスなし\s*(?:\r?\n|$)/u.test(text);
  const attributes = [
    area && area+"㎡", tatami && tatami+"畳",
    bath !== noBath && (bath ? "バス付" : "バスなし"),
    /禁煙/u.test(suffix) ? "禁煙" : /喫煙可/u.test(suffix) ? "喫煙可" : ""
  ].filter(Boolean);
  return label+" ("+attributes.join(" ")+")";
}

export function coreJalanProducts(text: string) {
  return extractJalanProductRecords(propertySection(text)).filter(row => !row.singleOccupancyOnly)
    .map(row => ({ ...row, roomName:coreJalanRoomName(row.roomName,row.rawRowText) }));
}

// The combined Booking outcome includes restrictions and generic unavailability.
export function bookingObservationStatus(classification: string): ObservationAvailabilityStatus {
  switch (classification) {
    case "booking_rendered_price_basis_candidate_found": return "AVAILABLE";
    case "booking_rendered_not_found": return "NOT_LISTED";
    case "booking_rendered_navigation_failed":
    case "booking_rendered_captcha_or_security":
    case "booking_rendered_login_required": return "COLLECTION_FAILED";
    case "booking_rendered_empty_or_near_empty": return "PARSE_FAILED";
    default: return "UNKNOWN";
  }
}

type Scope = Pick<JalanImprovedExtractionCandidate,
  "property_identity_confirmed" | "date_condition_evidence" | "stay_scope_evidence" | "error_reason">;

// Only a marker on the searched date in this page's own calendar witnesses
// unavailability on this channel. The legend and other properties are excluded.
export function jalanObservationStatus(status: string, http: number | null, scope: Scope,
  checkin: string, text: string): ObservationAvailabilityStatus {
  if (http === 404) return "NOT_LISTED";
  if (status === "failed" || http !== 200) return "COLLECTION_FAILED";
  if (!scope.property_identity_confirmed || !scope.date_condition_evidence || !scope.stay_scope_evidence) return "UNKNOWN";
  if (status === "not_listed" || status === "not_found") return "NOT_LISTED";
  if (status === "sold_out" && scope.error_reason === "selected_date_calendar_sold_out") {
    const date = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(checkin);
    if (!date) return "UNKNOWN";
    const month = date[1] + "年" + Number(date[2]) + "月";
    const calendar = propertySection(text);
    const lines = calendar.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
    const start = lines.indexOf(month);
    if (start < 1 || !lines.slice(0,start).includes("空室情報") ||
        !/^月\s+火\s+水\s+木\s+金\s+土\s+日$/u.test(lines[start+1] ?? "")) return "UNKNOWN";
    const matches: string[] = [];
    for (let i = start+2; i < lines.length && i < start+100; i++) {
      if (/^\d{4}年\d+月|^(?:○|▲|×|満)[：:]/u.test(lines[i]!)) break;
      if (lines[i] === String(Number(date[3])) && lines[i+1] !== "部屋") matches.push(lines[i+1] ?? "");
    }
    return matches.length === 1 && /^(?:×|満)$/u.test(matches[0]!) ? "SOLD_OUT" : "UNKNOWN";
  }
  if (status !== "available") return "UNKNOWN";
  if (/設定された条件でご利用できるプランがない|予約受付を停止中/u.test(propertySection(text))) return "PARSE_FAILED";
  return "AVAILABLE";
}

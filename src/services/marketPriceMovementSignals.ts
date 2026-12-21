// Phase ZMI MARKET-PRICE-MOVEMENT01 — competitor price movement + DP pressure
// proxy (pure, read-only derivation).
//
// IMPORTANT: this is an INVENTORY / DP-PRESSURE PROXY, not a measurement of real
// inventory. "sold_out" is an OTA listing state, not a guaranteed empty hotel.
// Derived only from existing canonical history. Own properties (三浦屋 / 喜らく /
// Kiraku / Miuraya) are NEVER included as market evidence. Comparisons are made
// only WITHIN a single source for the same property + checkin, and only between
// room-only, two-person standard (confirmed/probable) high/medium-confidence
// observations. No scraping, no live collection, no history write.

import {
  parseHistoryForPriceHistory,
  type NormalizedStatus,
  type PriceHistoryInputRow
} from "./priceHistorySignals";
import { isOwnProperty } from "./biWebDataExport";
import { comparablePrices, latestAttempts, sameStay, type BiAnchor } from "./biComparisonQuality";

export type MovementType =
  | "price_up_available"
  | "price_down_available"
  | "same_price_available"
  | "sold_out_after_price_up"
  | "sold_out_after_price_down"
  | "sold_out_after_same_price"
  | "newly_sold_out"
  | "newly_available"
  | "noise"
  | "unknown"
  | "not_comparable";

export type DpPressureLevel =
  | "high_upward_pressure"
  | "moderate_upward_pressure"
  | "neutral"
  | "downward_pressure"
  | "strong_downward_pressure";

export interface MarketPriceMovementRow {
  source: string;
  canonical_property_name: string;
  checkin: string;
  previous_observed_at: string;
  latest_observed_at: string;
  observation_interval_hours: number | null;
  previous_availability_status: NormalizedStatus;
  latest_availability_status: NormalizedStatus;
  previous_price: number | null;
  latest_price: number | null;
  price_delta_abs: number | null;
  price_delta_pct: number | null;
  movement_type: MovementType;
  movement_magnitude: "strong" | "meaningful" | "noise" | "none";
  meal_basis: string;
  room_basis: string;
  price_confidence: "high" | "medium" | "low";
  room_basis_confidence: "high" | "medium" | "low";
  row_weight: number;
  movement_score: number;
  last_available_price: number | null;
  is_own_property: boolean;
  notes: string;
}

export interface MarketDpPressureRow {
  checkin: string;
  movement_sample_count: number;
  weighted_sample_count: number;
  price_up_count: number;
  price_down_count: number;
  sold_out_transition_count: number;
  newly_available_count: number;
  noise_count: number;
  dp_pressure_score_raw: number;
  dp_pressure_score_normalized: number;
  dp_pressure_level: DpPressureLevel;
  dp_pressure_reason: string;
  latest_collected_at_jst: string;
}

const MARKET_SOURCES = new Set(["booking", "jalan", "rakuten"]);
const OWN_NAME_RE = /三浦屋|miuraya|喜らく|kiraku/iu; // belt-and-suspenders over isOwnProperty

function hoursBetween(aIso: string, bIso: string): number | null {
  const a = Date.parse(aIso);
  const b = Date.parse(bIso);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Number(((b - a) / (60 * 60 * 1000)).toFixed(2));
}

function magnitude(absDelta: number, pct: number): "strong" | "meaningful" | "noise" {
  const a = Math.abs(absDelta);
  const p = Math.abs(pct);
  if (p >= 0.05 || a >= 2000) return "strong";
  if (p >= 0.03 || a >= 1000) return "meaningful";
  return "noise";
}

const MOVEMENT_SCORE: Record<MovementType, number> = {
  price_up_available: 1.0,
  sold_out_after_price_up: 1.5,
  sold_out_after_same_price: 1.0,
  newly_sold_out: 0.8,
  sold_out_after_price_down: 0.5,
  price_down_available: -1.0,
  newly_available: -0.5,
  same_price_available: 0,
  noise: 0,
  unknown: 0,
  not_comparable: 0
};

function buildMovementForGroup(rows: PriceHistoryInputRow[], asOf: number): MarketPriceMovementRow {
  const attempts = latestAttempts(rows, asOf);
  const current = attempts[0]!;
  const previous = attempts[1];
  const prior = attempts[2];
  let movement: MovementType = "not_comparable";
  let delta: number | null = null;
  let pct: number | null = null;
  let mag: MarketPriceMovementRow["movement_magnitude"] = "none";
  const interval = previous ? hoursBetween(previous.row.observed_at, current.row.observed_at) : null;
  const compare = (a: BiAnchor, b: BiAnchor) => {
    delta = b.price! - a.price!;
    pct = Number((delta / a.price!).toFixed(4));
    mag = magnitude(delta, delta / a.price!);
    return { delta, mag };
  };
  if (!previous && current.eligiblePriced) movement = "unknown";
  if (previous && sameStay(previous, current)) {
    if (comparablePrices(previous, current)) {
      const t = compare(previous, current);
      movement = t.delta === 0 ? "same_price_available" : t.mag === "noise" ? "noise"
        : t.delta > 0 ? "price_up_available" : "price_down_available";
    } else if (current.status === "sold_out" && previous.tier === "direct") {
      movement = "newly_sold_out";
      if (prior && comparablePrices(prior, previous)) {
        const t = compare(prior, previous);
        movement = t.mag === "noise" ? "sold_out_after_same_price"
          : t.delta > 0 ? "sold_out_after_price_up" : "sold_out_after_price_down";
      }
    } else if (previous.status === "sold_out" && current.tier === "direct") {
      movement = "newly_available";
    }
  }

  // Directional observations can describe a trend, but never vote in
  // pressure. Zero weight excludes the observation from denominator and time.
  const votes = movement !== "unknown" && movement !== "not_comparable" &&
    current.tier !== "directional" && previous?.tier !== "directional";
  const confirmed = current.room === "confirmed_two_person_standard_room";
  const confidence = votes ? (confirmed ? "high" : "medium") : current.tier === "directional" ? "medium" : "low";
  const rowWeight = votes ? (confirmed ? 1 : 0.36) : 0;
  const describe = (a: BiAnchor) => [a.tier, a.row.basis_confidence, a.row.evidence?.priceGrade,
    a.row.evidence?.rowHash].join("/");
  return {
    source: current.row.source,
    canonical_property_name: current.row.property_name,
    checkin: current.row.checkin_date,
    previous_observed_at: previous?.row.observed_at ?? "",
    latest_observed_at: current.row.observed_at,
    observation_interval_hours: interval,
    previous_availability_status: previous?.status ?? "unknown",
    latest_availability_status: current.status,
    previous_price: previous?.price ?? null,
    latest_price: current.price,
    price_delta_abs: delta,
    price_delta_pct: pct,
    movement_type: movement,
    movement_magnitude: mag,
    meal_basis: current.meal,
    room_basis: current.room,
    price_confidence: confidence,
    room_basis_confidence: confidence,
    row_weight: rowWeight,
    movement_score: votes ? Number((MOVEMENT_SCORE[movement] * rowWeight).toFixed(4)) : 0,
    last_available_price: current.status === "sold_out" && votes ? previous!.price : current.price,
    is_own_property: false,
    notes: ["inventory_dp_pressure_proxy", votes ? "voting" : "no_vote",
      ...attempts.slice(0, current.status === "sold_out" ? 3 : 2).map(describe)].join(";")
  };
}

export interface BuildMovementResult {
  movements: MarketPriceMovementRow[];
  ownPropertyRows: number;
  notComparableRows: number;
}

// Build one movement row per (source, canonical_property_name, checkin) group,
// over MARKET (non-own) rows only.
export function buildMarketPriceMovements(rows: readonly PriceHistoryInputRow[], asOf = Date.now()): BuildMovementResult {
  let ownPropertyRows = 0;
  const groups = new Map<string, PriceHistoryInputRow[]>();
  for (const r of rows) {
    if (!MARKET_SOURCES.has(r.source)) continue;
    if (isOwnProperty(r.property_name) || OWN_NAME_RE.test(r.property_name)) { ownPropertyRows += 1; continue; }
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(r.checkin_date)) continue;
    const key = `${r.source}|${r.property_name}|${r.checkin_date}`;
    const list = groups.get(key) ?? [];
    list.push(r);
    groups.set(key, list);
  }
  const movements: MarketPriceMovementRow[] = [];
  for (const list of groups.values()) {
    const m = buildMovementForGroup(list, asOf);
    if (m) movements.push(m);
  }
  movements.sort((a, b) => (a.checkin === b.checkin ? `${a.source}|${a.canonical_property_name}`.localeCompare(`${b.source}|${b.canonical_property_name}`) : a.checkin.localeCompare(b.checkin)));
  const notComparableRows = movements.filter((m) => m.movement_type === "not_comparable").length;
  return { movements, ownPropertyRows, notComparableRows };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function pressureLevel(normalized: number): DpPressureLevel {
  if (normalized >= 0.6) return "high_upward_pressure";
  if (normalized >= 0.25) return "moderate_upward_pressure";
  if (normalized <= -0.6) return "strong_downward_pressure";
  if (normalized <= -0.25) return "downward_pressure";
  return "neutral";
}

const SOLD_OUT_TRANSITIONS = new Set<MovementType>([
  "sold_out_after_price_up",
  "sold_out_after_price_down",
  "sold_out_after_same_price",
  "newly_sold_out"
]);

export function buildDpPressureByCheckin(movements: readonly MarketPriceMovementRow[]): MarketDpPressureRow[] {
  const byCheckin = new Map<string, MarketPriceMovementRow[]>();
  for (const m of movements) {
    if (!(m.row_weight > 0) || m.is_own_property || m.movement_type === "not_comparable" || m.movement_type === "unknown") continue;
    const list = byCheckin.get(m.checkin) ?? [];
    list.push(m);
    byCheckin.set(m.checkin, list);
  }
  const out: MarketDpPressureRow[] = [];
  for (const [checkin, list] of byCheckin) {
    const weighted = list.reduce((s, m) => s + m.row_weight, 0);
    const scoreRaw = list.reduce((s, m) => s + m.movement_score, 0);
    const normalized = Number(clamp(scoreRaw / Math.max(weighted, 1), -1, 1).toFixed(4));
    const priceUp = list.filter((m) => m.movement_type === "price_up_available").length;
    const priceDown = list.filter((m) => m.movement_type === "price_down_available").length;
    const soldOut = list.filter((m) => SOLD_OUT_TRANSITIONS.has(m.movement_type)).length;
    const newlyAvail = list.filter((m) => m.movement_type === "newly_available").length;
    const noise = list.filter((m) => m.movement_type === "noise" || m.movement_type === "same_price_available").length;
    const level = pressureLevel(normalized);
    const latestCollected = list.reduce((acc, m) => (m.latest_observed_at > acc ? m.latest_observed_at : acc), "");
    out.push({
      checkin,
      movement_sample_count: list.length,
      weighted_sample_count: Number(weighted.toFixed(4)),
      price_up_count: priceUp,
      price_down_count: priceDown,
      sold_out_transition_count: soldOut,
      newly_available_count: newlyAvail,
      noise_count: noise,
      dp_pressure_score_raw: Number(scoreRaw.toFixed(4)),
      dp_pressure_score_normalized: normalized,
      dp_pressure_level: level,
      dp_pressure_reason: `up=${priceUp},down=${priceDown},sold_out=${soldOut},newly_available=${newlyAvail},weighted=${weighted.toFixed(2)} (inventory/DP pressure proxy)`,
      latest_collected_at_jst: latestCollected
    });
  }
  return out.sort((a, b) => a.checkin.localeCompare(b.checkin));
}

// ---------------------------------------------------------------------------
// CSV rendering.

export const MOVEMENT_CSV_HEADERS = [
  "source", "canonical_property_name", "checkin",
  "previous_observed_at", "latest_observed_at", "observation_interval_hours",
  "previous_availability_status", "latest_availability_status",
  "previous_price", "latest_price", "price_delta_abs", "price_delta_pct",
  "movement_type", "movement_magnitude", "meal_basis", "room_basis",
  "price_confidence", "room_basis_confidence", "row_weight", "movement_score",
  "last_available_price", "is_own_property", "notes"
] as const;

export const DP_PRESSURE_CSV_HEADERS = [
  "checkin", "movement_sample_count", "weighted_sample_count",
  "price_up_count", "price_down_count", "sold_out_transition_count", "newly_available_count", "noise_count",
  "dp_pressure_score_raw", "dp_pressure_score_normalized", "dp_pressure_level", "dp_pressure_reason",
  "latest_collected_at_jst"
] as const;

function num(v: number | null): string {
  return v === null ? "" : String(v);
}
function csvCell(v: string): string {
  return /[",\n\r]/u.test(v) ? `"${v.replace(/"/gu, '""')}"` : v;
}

export function renderMovementCsv(rows: readonly MarketPriceMovementRow[]): string {
  const body = rows.map((r) => [
    r.source, r.canonical_property_name, r.checkin,
    r.previous_observed_at, r.latest_observed_at, num(r.observation_interval_hours),
    r.previous_availability_status, r.latest_availability_status,
    num(r.previous_price), num(r.latest_price), num(r.price_delta_abs), num(r.price_delta_pct),
    r.movement_type, r.movement_magnitude, r.meal_basis, r.room_basis,
    r.price_confidence, r.room_basis_confidence, String(r.row_weight), String(r.movement_score),
    num(r.last_available_price), String(r.is_own_property), r.notes
  ].map(csvCell).join(","));
  return [MOVEMENT_CSV_HEADERS.join(","), ...body].join("\n") + "\n";
}

export function renderDpPressureCsv(rows: readonly MarketDpPressureRow[]): string {
  const body = rows.map((r) => [
    r.checkin, String(r.movement_sample_count), String(r.weighted_sample_count),
    String(r.price_up_count), String(r.price_down_count), String(r.sold_out_transition_count), String(r.newly_available_count), String(r.noise_count),
    String(r.dp_pressure_score_raw), String(r.dp_pressure_score_normalized), r.dp_pressure_level, r.dp_pressure_reason,
    r.latest_collected_at_jst
  ].map(csvCell).join(","));
  return [DP_PRESSURE_CSV_HEADERS.join(","), ...body].join("\n") + "\n";
}

// Pure assembly from raw history CSV files (parse -> movements -> DP pressure).
// Scripts do the file I/O and pass the contents here.
export function assembleMovementArtifacts(historyFiles: readonly { filename: string; content: string }[]): {
  movements: MarketPriceMovementRow[];
  dpPressure: MarketDpPressureRow[];
  ownPropertyRows: number;
  notComparableRows: number;
} {
  const parsed = parseHistoryForPriceHistory(historyFiles);
  return assembleParsedMovements(parsed.rows, Date.now());
}

export function assembleParsedMovements(rows: readonly PriceHistoryInputRow[], asOf: number) {
  const { movements, ownPropertyRows, notComparableRows } = buildMarketPriceMovements(rows, asOf);
  const dpPressure = buildDpPressureByCheckin(movements);
  return { movements, dpPressure, ownPropertyRows, notComparableRows };
}

export function latestCollectedAt(rows: readonly { latest_observed_at?: string; latest_collected_at_jst?: string }[]): string {
  return rows.reduce((acc, r) => {
    const v = r.latest_observed_at ?? r.latest_collected_at_jst ?? "";
    return v > acc ? v : acc;
  }, "");
}

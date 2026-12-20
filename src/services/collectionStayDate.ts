/** Calendar day in Japan, independent of the collector host's timezone. */
export function collectionDay(now = Date.now()): string {
  return new Date(now + 9 * 3600_000).toISOString().slice(0, 10);
}

export function isCivilDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const ms = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function isFutureStay(checkin: string, today = collectionDay()): boolean {
  return isCivilDate(today) && isCivilDate(checkin) && checkin > today;
}

export class InvalidCollectionStay extends Error {
  constructor() { super("CHECKIN_INVALID_OR_NOT_FUTURE_JST"); }
}

// Re-read the clock after jitter/browser setup and on every retry.
export function requireFutureStay(checkin: string, source: "booking" | "jalan", url: string): void {
  if (!isFutureStay(checkin)) throw new InvalidCollectionStay();
  let query: URLSearchParams;
  try { query = new URL(url).searchParams; } catch { throw new InvalidCollectionStay(); }
  const exactly = (field: string, value: string) => query.getAll(field).length === 1 && query.get(field) === value;
  const [year, month, day] = checkin.split("-");
  const matches = source === "booking"
    ? exactly("checkin", checkin) && exactly("checkout", new Date(Date.parse(checkin) + 86_400_000).toISOString().slice(0, 10))
    : exactly("stayYear", year!) && exactly("stayMonth", month!) && exactly("stayDay", day!);
  if (!matches) throw new InvalidCollectionStay();
}

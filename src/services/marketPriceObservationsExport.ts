import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalizeName, deriveBiMealBasis, deriveBiRoomBasis, isOwnProperty, type BiHistoryRow } from './biWebDataExport';
import { parseCsvLine, splitCsvRecords } from './historyCsvRecords';
import { normalizeStatus } from './priceHistorySignals';
import { hasUnavailableWarning } from './pricePlausibilityGuard';

export const MARKET_PRICE_OBSERVATIONS_FILE = 'market_price_observations.json';
export const MARKET_PRICE_OBSERVATIONS_SCHEMA = 'ZMI_MARKET_PRICE_OBSERVATIONS_V1';
export const MARKET_PRICE_OBSERVATIONS_MAX_BYTES = 25 * 1024 * 1024;
const SOURCES = ['booking', 'jalan', 'rakuten'] as const;
const DAY = 86_400_000;
const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
type PublicCondition = {
  adults: number | null; children: number | null; rooms: number | null; nights: number | null;
  meal: string; roomBasis: string; tax: string; basis: string; quality: string; referenceOnly: boolean;
};
type Observation = [day: number, price: number, observedAt: number, property: number, source: number, condition: number];
export type ObservationShard = { kind: 'HISTORY' | 'REPEATED_OBSERVATIONS'; file: string; raw: Buffer };

const HISTORY = /^zao_signals_\d{4}_\d{2}\.csv$/u;
const REPEATED = /^mkt_obs_\d{4}_\d{2}\.csv$/u;

function dayNumber(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return NaN;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time / DAY : NaN;
}

function integer(value: string) {
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(Number(value))) return null;
  return Number(value);
}

function conditionOf(row: (name: string) => string, repeated: boolean, name: string, source: string, basis: string): PublicCondition {
  const quality = row(repeated ? 'source_quality' : 'basis_confidence').toUpperCase();
  const labels = [row('source_classification'), row('warning_flags'), row('basis_note')].join('|');
  const bi: BiHistoryRow = {
    source, canonical_property_name: name, source_slug_or_code: '', checkin: '', checkout: '', availability_status: '',
    normalized_total_price: null, is_price_usable_for_dp_directional: row('is_price_usable_for_dp_directional') === 'true',
    collected_at_jst: '', tier: '', source_classification: row('source_classification'), warning_flags: row('warning_flags'),
    basis_note: row('basis_note'), dp_exclusion_reason: row('dp_exclusion_reason'),
  };
  const tax = row('source_tax_or_fee_classification');
  const meal = /meal_basis=meal_included|meal_included_plan_excluded|booking_meal_included/u.test(labels) ?
    'meal_included' : repeated ? 'unknown_meal_basis' : deriveBiMealBasis(bi);
  return {
    adults: integer(row(repeated ? 'search_adults' : 'group_adults')),
    children: integer(row(repeated ? 'search_children' : 'group_children')),
    rooms: integer(row(repeated ? 'search_rooms' : 'no_rooms')),
    nights: integer(row(repeated ? 'length_of_stay' : 'stay_nights')),
    meal, roomBasis: repeated ? 'unknown_room_basis' : deriveBiRoomBasis(bi),
    tax: /excluded|not_included/u.test(tax) ? 'excluded' : /included/u.test(tax) ? 'included' : 'unknown',
    basis, quality: ['A','HIGH'].includes(quality) ? 'high' : ['B','MEDIUM'].includes(quality) ? 'medium' : 'low_or_unknown',
    referenceOnly: repeated || isOwnProperty(name) || !bi.is_price_usable_for_dp_directional || row('is_price_excluded_from_dp') === 'true',
  };
}

export function buildMarketPriceObservations(shards: Iterable<ObservationShard>) {
  const observed: Observation[] = [], properties: string[] = [], conditions: PublicCondition[] = [];
  const propertyIds = new Map<string, number>(), conditionIds = new Map<string, number>();
  const originals: { kind: ObservationShard['kind']; file: string; sha256: string; records: number }[] = [];
  const seenIdentities = new Map<string, string>();
  const excluded: Record<string, number> = {};
  const omit = (reason: string) => { excluded[reason] = (excluded[reason] ?? 0) + 1; };
  const sources: Record<typeof SOURCES[number], number> = { booking: 0, jalan: 0, rakuten: 0 };
  let total = 0, oldest = Infinity, newest = -Infinity;
  for (const shard of shards) {
    const repeated = shard.kind === 'REPEATED_OBSERVATIONS';
    if (!(repeated ? REPEATED : HISTORY).test(shard.file)) throw Error('MARKET_OBSERVATIONS_UNRECOGNIZED_SHARD');
    const records = splitCsvRecords(shard.raw.toString('utf8'));
    const header = parseCsvLine(records[0] ?? '');
    const col = new Map(header.map((key, index) => [key, index]));
    const [id, stamp, property, stay, platform] = repeated ?
      ['observation_id','observed_at_jst','property_name','stay_date','source_platform'] :
      ['row_id','collected_at_jst','canonical_property_name','checkin','source'];
    const identityHash = repeated ? 'observation_hash' : 'row_hash';
    if (new Set(header).size !== header.length || [id, identityHash, stamp, property, stay, platform, 'currency', 'availability_status']
      .some(k => !col.has(k))) throw Error('MARKET_OBSERVATIONS_SCHEMA');
    originals.push({ kind: shard.kind, file: shard.file, sha256: hash(shard.raw), records: records.length - 1 });
    for (let i = 1; i < records.length; i++) {
      total++;
      const values = parseCsvLine(records[i]!);
      if (values.length !== header.length) { omit('INVALID_RECORD'); continue; }
      const row = (key: string) => values[col.get(key) ?? -1]?.trim() ?? '';
      const source = row(platform) as typeof SOURCES[number], sourceIndex = SOURCES.indexOf(source);
      if (sourceIndex < 0) { omit('OUTSIDE_OTA_SCOPE'); continue; }
      const originalId = row(id), contentSha = row(identityHash), observedAt = Date.parse(row(stamp));
      const date = dayNumber(row(stay)), name = canonicalizeName(row(property));
      if (!originalId || !/^[a-f0-9]{64}$/u.test(contentSha) || !Number.isFinite(date) ||
          !Number.isFinite(observedAt) || !/(?:Z|[+-]\d{2}:\d{2})$/u.test(row(stamp)) ||
          !name || name.length > 180) { omit('INVALID_OBSERVATION_IDENTITY'); continue; }
      const key = [shard.kind, originalId, observedAt].join('|');
      const fullRecord = contentSha + '|' + hash(JSON.stringify(values));
      const previous = seenIdentities.get(key);
      if (previous !== undefined) {
        if (previous !== fullRecord) throw Error('MARKET_OBSERVATIONS_SOURCE_IDENTITY_CONFLICT');
        omit('DUPLICATE_CANONICAL_COPY'); continue;
      }
      seenIdentities.set(key, fullRecord);
      if (row('currency') !== 'JPY') { omit('UNVERIFIED_JPY'); continue; }
      const status = normalizeStatus(row('availability_status'));
      if (status === 'sold_out' || status === 'not_listed' || status === 'unavailable') { omit('NO_AVAILABLE_PRICE'); continue; }
      if (hasUnavailableWarning(row('warning_flags')) ||
        /captcha|http_403|http_429|implausible|data_quality_suspect|price_ambiguous|request_tuple_mismatch|served_url_tuple_mismatch|tax_only|coupon_only/iu
        .test([row('warning_flags'), row('dp_exclusion_reason'), row('source_tax_or_fee_classification')].join('|'))) {
        omit('UNVERIFIED_PRICE'); continue;
      }
      const primaryValue = row(repeated ? 'observed_price' : 'source_primary_price');
      const normalizedValue = repeated ? '' : row('normalized_total_price');
      const primary = integer(primaryValue), normalized = integer(normalizedValue);
      const price = primary ?? (!primaryValue ? normalized : null);
      if (price === null || price <= 0) { omit('MISSING_OR_INVALID_PRICE'); continue; }
      const basis = repeated ? 'observed_product' : primary === null ? 'normalized' :
        /per_person|per_head|charge_per_human/iu.test(row('normalized_total_price_basis')) ? 'per_person' : 'listed';
      const condition = conditionOf(row, repeated, name, source, basis);
      if (status !== 'available' || basis === 'per_person' || basis === 'normalized') condition.referenceOnly = true;
      let propertyId = propertyIds.get(name);
      if (propertyId === undefined) {
        propertyId = properties.length; properties.push(name); propertyIds.set(name, propertyId);
      }
      const conditionKey = JSON.stringify(condition);
      let conditionId = conditionIds.get(conditionKey);
      if (conditionId === undefined) {
        conditionId = conditions.length; conditions.push(condition); conditionIds.set(conditionKey, conditionId);
      }
      observed.push([date, price, observedAt, propertyId, sourceIndex, conditionId]);
      sources[source]++;
      oldest = Math.min(oldest, date);
      newest = Math.max(newest, date);
    }
  }
  if (!observed.length || observed.length + Object.values(excluded).reduce((a, b) => a + b, 0) !== total) {
    throw Error('MARKET_OBSERVATIONS_COUNT_MISMATCH');
  }
  observed.sort((a, b) => a[2] - b[2]);
  const document = {
    schema: MARKET_PRICE_OBSERVATIONS_SCHEMA, currency: 'JPY',
    manifest: {
      originals, sourceRows: total, points: observed.length, excluded, sources, facilities: properties.length,
      firstStayDay: oldest, lastStayDay: newest, firstObservedAt: observed[0]![2], lastObservedAt: observed.at(-1)![2],
      observationsSha256: hash(JSON.stringify({ properties, conditions, observed })),
    },
    properties, conditions, observed,
  };
  return document;
}

export function readMarketPriceObservations(historyDir: string, repeatedDir: string) {
  const lists = [
    { kind: 'HISTORY' as const, dir: historyDir, files: readdirSync(historyDir).filter(f => HISTORY.test(f)).sort() },
    { kind: 'REPEATED_OBSERVATIONS' as const, dir: repeatedDir,
      files: existsSync(repeatedDir) ? readdirSync(repeatedDir).filter(f => REPEATED.test(f)).sort() : [] },
  ];
  const identities = new Map<string, string>();
  function identity(file: string) {
    const stat = lstatSync(file, { bigint: true });
    if (!stat.isFile()) throw Error('MARKET_OBSERVATIONS_SOURCE_FILE');
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('|');
  }
  function* shards() {
    for (const list of lists) {
      for (const file of list.files) {
        const path = join(list.dir, file), first = identity(path);
        const raw = readFileSync(path);
        if (identity(path) !== first) throw Error('MARKET_OBSERVATIONS_SOURCE_CHANGED');
        identities.set(path, first);
        yield { kind: list.kind, file, raw };
      }
    }
  }
  const document = buildMarketPriceObservations(shards());
  for (const [file, first] of identities) {
    if (identity(file) !== first) throw Error('MARKET_OBSERVATIONS_SOURCE_CHANGED');
  }
  for (const list of lists) {
    const filter = list.kind === 'HISTORY' ? HISTORY : REPEATED;
    const current = existsSync(list.dir) ? readdirSync(list.dir).filter(f => filter.test(f)).sort() : [];
    if (JSON.stringify(current) !== JSON.stringify(list.files)) throw Error('MARKET_OBSERVATIONS_SOURCE_CHANGED');
  }
  return document;
}

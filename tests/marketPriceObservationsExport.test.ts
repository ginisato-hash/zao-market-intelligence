import { describe, expect, it } from 'vitest';
import { buildMarketPriceObservations } from '../src/services/marketPriceObservationsExport';

const fields = ['row_id','row_hash','canonical_property_name','source','collected_at_jst','checkin',
  'currency','availability_status','source_primary_price','group_adults','stay_nights'];
const sample = (id: string, observed: string, source: string, price: string, status = 'available') =>
  [id, 'a'.repeat(64), '施設', source, observed, '2026-06-05', 'JPY', status, price, '2', '1'].join(',');
const source = (rows: string[]) => ({ kind: 'HISTORY' as const, file: 'zao_signals_2026_06.csv',
  raw: Buffer.from([fields.join(','), ...rows].join('\n')) });

describe('unaggregated public market price observations', () => {
  it('drops only the unverified amount in a mixed-availability observation', () => {
    const a = sample('a','2026-06-01T08:00:00+09:00','booking','38000','available_price_basis');
    const b = sample('b','2026-06-01T08:01:00+09:00','booking','35000','available_price_basis');
    const result = buildMarketPriceObservations([{ ...source([]), raw: Buffer.from([
      [...fields,'warning_flags'].join(','), a+',sold_out_or_unavailable_detected;price_seen', b+','
    ].join('\n')) }]);
    expect(result.manifest).toMatchObject({sourceRows:2, points:1, excluded:{UNVERIFIED_PRICE:1}});
    expect(result.observed[0]![1]).toBe(35000);
  });
  it('retains every identical coordinate and keeps previous dates; rejects absent prices and duplicate copies', () => {
    const first = sample('a', '2026-06-01T08:00:00+09:00', 'booking', '21000');
    const later = sample('a', '2026-06-01T09:00:00+09:00', 'booking', '21000');
    const sameDateOtherOta = sample('b', '2026-06-01T09:00:00+09:00', 'jalan', '21000');
    const sold = sample('c', '2026-06-01T09:00:00+09:00', 'rakuten', '21000', 'sold_out');
    const zero = sample('d', '2026-06-01T09:00:00+09:00', 'rakuten', '0');
    const result = buildMarketPriceObservations([source([later, first, sameDateOtherOta, sold, zero, first])]);
    expect(result.manifest).toMatchObject({ sourceRows: 6, points: 3, facilities: 1,
      excluded: { DUPLICATE_CANONICAL_COPY: 1, NO_AVAILABLE_PRICE: 1, MISSING_OR_INVALID_PRICE: 1 },
      sources: { booking: 2, jalan: 1, rakuten: 0 } });
    expect(result.observed.map(p => [p[1], p[4]])).toEqual([[21000, 0], [21000, 0], [21000, 1]]);
    expect(result.manifest.firstStayDay).toBe(Date.parse('2026-06-05T00:00:00Z') / 86_400_000);
    expect(result.observed[1]![2]).toBeGreaterThan(result.observed[0]![2]);
  });

  it('rejects conflicting copies instead of overwriting a known observation or publishing partial data', () => {
    const at = '2026-06-01T08:00:00+09:00';
    expect(() => buildMarketPriceObservations([source([
      sample('same', at, 'booking', '20000'), sample('same', at, 'booking', '21000'),
    ])])).toThrow('MARKET_OBSERVATIONS_SOURCE_IDENTITY_CONFLICT');
  });
});

import { expect, it } from 'vitest';
import { calendarDay, exactCoordinate, facilityHue, forwardRange, observationLightness, verifyObservations } from '../apps/zmi-bi-web/assets/market-price-map.mjs';

it('shows 90 inclusive calendar days starting at JST midnight across a year boundary', () => {
    const day = date => Date.parse(date) / 86_400_000;
    expect(forwardRange(Date.parse('2026-11-29T14:59:59.999Z'))).toEqual([day('2026-11-29'), day('2027-02-26')]);
    expect(forwardRange(Date.parse('2026-11-29T15:00:00.000Z'))).toEqual([day('2026-11-30'), day('2027-02-27')]);
    expect(calendarDay(day('2026-11-28'))).toEqual({ weekend: true, weekStart: false, monthStart: false });
    expect(calendarDay(day('2026-11-29'))).toEqual({ weekend: true, weekStart: false, monthStart: false });
    expect(calendarDay(day('2026-11-30'))).toEqual({ weekend: false, weekStart: true, monthStart: false });
    expect(calendarDay(day('2026-12-01'))).toEqual({ weekend: false, weekStart: false, monthStart: true });
});

it('keeps exact overlap records addressable and orders alpha by observation time', () => {
    const observed = [[0, 10000, 1, 0, 0, 0], [0, 10000, 2, 0, 0, 0], [0, 10000, 3, 1, 1, 0]];
    const dataset = { schema: 'ZMI_MARKET_PRICE_OBSERVATIONS_V1', currency: 'JPY', observed,
        properties: ['a', 'b'], conditions: [{}],
        manifest: { points: 3, facilities: 2, firstObservedAt: 1, lastObservedAt: 3, firstStayDay: 0, lastStayDay: 0 } };
    const index = verifyObservations(dataset);
    expect(exactCoordinate(index, 0, 10000, -1)).toEqual(observed);
    expect(exactCoordinate(index, 0, 10000, 0)).toEqual(observed.slice(0, 2));
    expect(exactCoordinate(index, 0, 10000, -1, 1)).toEqual(observed.slice(2));
    expect(observationLightness(1, 1, 3)).toBe(78);
    expect(observationLightness(2, 1, 3)).toBeLessThan(78);
    expect(observationLightness(3, 1, 3)).toBe(34);
    expect(facilityHue('喜らく')).toBe(facilityHue('喜らく'));
    expect(facilityHue('喜らく')).not.toBe(facilityHue('三浦屋'));
    expect(() => verifyObservations({ ...dataset, observed: observed.slice(1) })).toThrow();
});

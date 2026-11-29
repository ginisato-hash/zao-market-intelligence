import { expect, it } from 'vitest';
import { exactCoordinate, facilityHue, observationLightness, verifyObservations } from '../apps/zmi-bi-web/assets/market-price-map.mjs';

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

import { describe, expect, it } from 'vitest';
import {
  RING_BUFFER_SAMPLE_COUNT,
  buildGroundTrack,
  buildRingBuffer,
  createSatrec,
  ecefToGeodetic,
  geodeticToEcef,
  isNearRingBufferEdge,
  parseTleEpoch,
  parseTleText,
  propagateEcef,
  sampleRingBuffer,
  type EcefKm,
} from './propagate';

// Captured ISS (ZARYA) TLE fixture from 2026-12-23 (epoch 26357.51045748)
const FIXTURE_LINE1 = '1 25544U 98067A   26357.51045748  .00004187  00000+0  81399-4 0  9990';
const FIXTURE_LINE2 = '2 25544  51.6328  83.0428 0006747 159.0065 201.1202 15.49964450601105';
const FIXTURE_3LINE = `ISS (ZARYA)\n${FIXTURE_LINE1}\n${FIXTURE_LINE2}\n`;

// Checked-in geodetic & ECEF snapshots computed from the fixture TLE
const SNAPSHOT_EPOCH_ISO = '2026-12-23T12:15:03.526Z';
const SNAPSHOT_EPOCH = {
  lat: -0.000008,
  lon: 167.223648,
  altKm: 421.847,
};

const SNAPSHOT_PLUS_15M_ISO = '2026-12-23T12:30:03.526Z';
const SNAPSHOT_PLUS_15M = {
  lat: 41.932136,
  lon: -151.584235,
  altKm: 421.522,
};

function ecefDistanceKm(a: EcefKm, b: EcefKm): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

describe('parseTleEpoch & parseTleText', () => {
  it('extracts the exact UTC epoch from TLE line 1', () => {
    const parsed = parseTleEpoch(FIXTURE_LINE1);
    expect(parsed).not.toBeNull();
    expect(parsed?.epoch).toBe(SNAPSHOT_EPOCH_ISO);
    expect(parsed?.epochMs).toBe(Date.parse(SNAPSHOT_EPOCH_ISO));
  });

  it('parses both 3-line and 2-line TLE payloads', () => {
    const from3Line = parseTleText(FIXTURE_3LINE);
    expect(from3Line).toEqual({
      line1: FIXTURE_LINE1,
      line2: FIXTURE_LINE2,
      epoch: SNAPSHOT_EPOCH_ISO,
      epochMs: Date.parse(SNAPSHOT_EPOCH_ISO),
    });

    const from2Line = parseTleText(`${FIXTURE_LINE1}\r\n${FIXTURE_LINE2}`);
    expect(from2Line?.line1).toBe(FIXTURE_LINE1);
    expect(from2Line?.line2).toBe(FIXTURE_LINE2);
  });

  it('returns null for malformed TLE text', () => {
    expect(parseTleText('')).toBeNull();
    expect(parseTleText('not a tle\nat all')).toBeNull();
    expect(parseTleText(`${FIXTURE_LINE1}\n`)).toBeNull();
  });
});

describe('propagateEcef', () => {
  it('matches checked-in geodetic snapshots within 5 km at epoch and +15 min', () => {
    const satrec = createSatrec(FIXTURE_LINE1, FIXTURE_LINE2);

    const atEpoch = propagateEcef(satrec, new Date(SNAPSHOT_EPOCH_ISO));
    expect(atEpoch).not.toBeNull();
    const epochDistKm = ecefDistanceKm(
      atEpoch!.ecef,
      geodeticToEcef(SNAPSHOT_EPOCH),
    );
    expect(epochDistKm).toBeLessThan(5);
    expect(epochDistKm).toBeLessThan(0.01);

    const atPlus15 = propagateEcef(satrec, new Date(SNAPSHOT_PLUS_15M_ISO));
    expect(atPlus15).not.toBeNull();
    const plus15DistKm = ecefDistanceKm(
      atPlus15!.ecef,
      geodeticToEcef(SNAPSHOT_PLUS_15M),
    );
    expect(plus15DistKm).toBeLessThan(5);
    expect(plus15DistKm).toBeLessThan(0.01);
  });
});

describe('geodeticToEcef & ecefToGeodetic', () => {
  it('round-trips geodetic ↔ ECEF within 0.01 km across latitudes and altitudes', () => {
    const testPoints = [
      { lat: 0, lon: 0, altKm: 0 },
      { lat: 51.5074, lon: -0.1278, altKm: 420.5 },
      { lat: -33.8688, lon: 151.2093, altKm: 418.2 },
      { lat: 41.9321, lon: -151.5842, altKm: 421.522 },
      { lat: 89.999, lon: 120.5, altKm: 405 },
      { lat: 90, lon: 0, altKm: 420 },
      { lat: -90, lon: 0, altKm: 420 },
    ];

    for (const pt of testPoints) {
      const ecef = geodeticToEcef(pt);
      const back = ecefToGeodetic(ecef);
      const backEcef = geodeticToEcef(back);

      expect(ecefDistanceKm(ecef, backEcef)).toBeLessThan(0.01);
      expect(Math.abs(back.lat - pt.lat)).toBeLessThan(1e-6);
      expect(Math.abs(back.altKm - pt.altKm)).toBeLessThan(0.01);
      if (Math.abs(pt.lat) < 90) {
        expect(Math.abs(back.lon - pt.lon)).toBeLessThan(1e-6);
      }
    }
  });
});

describe('ring buffer & ground track', () => {
  it('builds 601 samples (±5 min at 1 Hz) and linearly interpolates within ~10 m', () => {
    const satrec = createSatrec(FIXTURE_LINE1, FIXTURE_LINE2);
    const centerSec = Date.parse(SNAPSHOT_PLUS_15M_ISO) / 1000;
    const buffer = buildRingBuffer(satrec, centerSec);

    expect(buffer.count).toBe(RING_BUFFER_SAMPLE_COUNT);
    expect(buffer.count).toBe(601);
    expect(buffer.xs.length).toBe(601);

    // Mid-second sample between integer 1 Hz slots
    const sampleTimeSec = centerSec + 12.4;
    const sample = sampleRingBuffer(buffer, sampleTimeSec);
    const direct = propagateEcef(satrec, new Date(sampleTimeSec * 1000));

    expect(sample).not.toBeNull();
    expect(direct).not.toBeNull();
    // Chord error at 1 s spacing is ~1 m (0.001 km), well under 0.01 km
    expect(ecefDistanceKm(sample!.ecef, direct!.ecef)).toBeLessThan(0.01);

    // Forward lookahead (~1 s) should be ~6–8 km ahead along the orbit
    expect(sample!.forwardEcef).not.toBeNull();
    const forwardStepKm = ecefDistanceKm(sample!.ecef, sample!.forwardEcef!);
    expect(forwardStepKm).toBeGreaterThan(6);
    expect(forwardStepKm).toBeLessThan(8.5);
  });

  it('applies additive ECEF correction and falls back outside the ±5 min window', () => {
    const satrec = createSatrec(FIXTURE_LINE1, FIXTURE_LINE2);
    const centerSec = Date.parse(SNAPSHOT_EPOCH_ISO) / 1000;
    const buffer = buildRingBuffer(satrec, centerSec);

    const correction: EcefKm = { x: 1.5, y: -2.0, z: 0.75 };
    const uncorrected = sampleRingBuffer(buffer, centerSec + 5);
    const corrected = sampleRingBuffer(buffer, centerSec + 5, correction);

    expect(uncorrected).not.toBeNull();
    expect(corrected).not.toBeNull();
    expect(corrected!.ecef.x - uncorrected!.ecef.x).toBeCloseTo(1.5, 6);
    expect(corrected!.ecef.y - uncorrected!.ecef.y).toBeCloseTo(-2.0, 6);
    expect(corrected!.ecef.z - uncorrected!.ecef.z).toBeCloseTo(0.75, 6);

    // Outside ±5 min window falls back to direct SGP4 propagation
    const outsideSec = centerSec + 600;
    expect(isNearRingBufferEdge(buffer, centerSec, 60)).toBe(false);
    expect(isNearRingBufferEdge(buffer, centerSec + 250, 60)).toBe(true);
    expect(isNearRingBufferEdge(buffer, outsideSec, 60)).toBe(true);

    const outsideSample = sampleRingBuffer(buffer, outsideSec);
    const directOutside = propagateEcef(satrec, new Date(outsideSec * 1000));
    expect(outsideSample).not.toBeNull();
    expect(directOutside).not.toBeNull();
    expect(ecefDistanceKm(outsideSample!.ecef, directOutside!.ecef)).toBeLessThan(0.001);
  });

  it('builds a 46-point ground track spanning ±45 min every 2 min', () => {
    const satrec = createSatrec(FIXTURE_LINE1, FIXTURE_LINE2);
    const centerSec = Date.parse(SNAPSHOT_EPOCH_ISO) / 1000;
    const track = buildGroundTrack(satrec, centerSec);

    expect(track).toHaveLength(46);

    const startDirect = propagateEcef(satrec, new Date((centerSec - 45 * 60) * 1000));
    const endDirect = propagateEcef(satrec, new Date((centerSec + 45 * 60) * 1000));
    expect(startDirect).not.toBeNull();
    expect(endDirect).not.toBeNull();

    expect(track[0].lat).toBeCloseTo(startDirect!.geodetic.lat, 5);
    expect(track[0].lng).toBeCloseTo(startDirect!.geodetic.lon, 5);
    expect(track[45].lat).toBeCloseTo(endDirect!.geodetic.lat, 5);
    expect(track[45].lng).toBeCloseTo(endDirect!.geodetic.lon, 5);
  });
});

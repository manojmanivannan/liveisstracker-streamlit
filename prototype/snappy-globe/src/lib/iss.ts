import {
  twoline2satrec,
  propagate,
  gstime,
  eciToGeodetic,
  degreesLat,
  degreesLong,
  type SatRec,
} from 'satellite.js';

export interface Geodetic {
  lat: number;
  lng: number;
  altKm: number;
  /** km/s, propagated */
  speedKmS: number;
}

export interface Sample extends Geodetic {
  /** Unix ms */
  t: number;
}

export interface Tle {
  line1: string;
  line2: string;
}

/**
 * Captured 2026-12-23. Only a fallback so the prototype still animates if
 * CelesTrak is unreachable; fresh TLE wins whenever it loads.
 */
export const FALLBACK_TLE: Tle = {
  line1:
    '1 25544U 98067A   26357.51045748  .00004187  00000+0  81399-4 0  9990',
  line2:
    '2 25544  51.6328  83.0428 0006747 159.0065 201.1202 15.49964450601105',
};

export function makeSatrec(tle: Tle): SatRec {
  const satrec = twoline2satrec(tle.line1.trim(), tle.line2.trim());
  if (satrec.error) throw new Error(`TLE rejected (satrec.error=${satrec.error})`);
  return satrec;
}

export function propagateGeodetic(satrec: SatRec, tMs: number): Geodetic | null {
  const date = new Date(tMs);
  const out = propagate(satrec, date);
  if (!out || !out.position) return null;
  const gmst = gstime(date);
  const geo = eciToGeodetic(out.position, gmst);
  const v = out.velocity;
  const speedKmS = v ? Math.hypot(v.x, v.y, v.z) : 0;
  return {
    lat: degreesLat(geo.latitude),
    lng: degreesLong(geo.longitude),
    altKm: geo.height,
    speedKmS,
  };
}

/**
 * One-second samples bracketing "now" and reaching a few minutes into the
 * future. Rebuilt wholesale once a second — ~180 propagations, well under a
 * millisecond. Per-frame work is just a lerp.
 */
export class PropagationBuffer {
  readonly satrec: SatRec;
  samples: Sample[] = [];
  private builtForSecond = -1;

  constructor(
    tle: Tle,
    private horizonMs = 180_000,
    private backMs = 3_000,
  ) {
    this.satrec = makeSatrec(tle);
  }

  refresh(nowMs: number): void {
    const second = Math.floor(nowMs / 1000);
    if (second === this.builtForSecond && this.samples.length > 0) return;
    this.builtForSecond = second;
    const base = second * 1000;
    const start = base - this.backMs;
    const end = base + this.horizonMs;
    const next: Sample[] = [];
    for (let t = start; t <= end; t += 1000) {
      const g = propagateGeodetic(this.satrec, t);
      if (g) next.push({ t, ...g });
    }
    this.samples = next;
  }

  sampleAt(tMs: number): Geodetic | null {
    const s = this.samples;
    if (s.length === 0) return null;
    if (tMs <= s[0].t) return s[0];
    const last = s[s.length - 1];
    if (tMs >= last.t) return last;
    // Linear scan is fine at this size and keeps the code obvious.
    let i = 1;
    while (i < s.length && s[i].t < tMs) i++;
    const a = s[i - 1];
    const b = s[i];
    const span = b.t - a.t;
    const f = span > 0 ? (tMs - a.t) / span : 0;
    let dl = b.lng - a.lng;
    if (dl > 180) dl -= 360;
    if (dl < -180) dl += 360;
    return {
      lat: a.lat + (b.lat - a.lat) * f,
      lng: a.lng + dl * f,
      altKm: a.altKm + (b.altKm - a.altKm) * f,
      speedKmS: a.speedKmS + (b.speedKmS - a.speedKmS) * f,
    };
  }
}

export interface LiveFix {
  lat: number;
  lng: number;
  altKm: number;
  speedKmh: number;
  /** Unix ms */
  t: number;
  receivedAt: number;
}

interface WhereTheIssResponse {
  latitude: number;
  longitude: number;
  altitude: number;
  velocity: number;
  timestamp: number;
}

export async function fetchTle(): Promise<Tle> {
  const res = await fetch(
    'https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=tle',
    { cache: 'no-store' },
  );
  if (!res.ok) throw new Error(`CelesTrak ${res.status}`);
  const lines = (await res.text())
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const l1 = lines.find((l) => l.startsWith('1 '));
  const l2 = lines.find((l) => l.startsWith('2 '));
  if (!l1 || !l2) throw new Error('CelesTrak: no TLE in response');
  return { line1: l1, line2: l2 };
}

export async function fetchFix(): Promise<LiveFix> {
  const res = await fetch('https://api.wheretheiss.at/v1/satellites/25544', {
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`wheretheiss.at ${res.status}`);
  const j = (await res.json()) as WhereTheIssResponse;
  return {
    lat: j.latitude,
    lng: j.longitude,
    altKm: j.altitude,
    speedKmh: j.velocity,
    t: j.timestamp * 1000,
    receivedAt: Date.now(),
  };
}

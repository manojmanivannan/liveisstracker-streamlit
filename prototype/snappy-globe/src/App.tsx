import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Globe, { type GlobeMethods } from 'react-globe.gl';
import * as THREE from 'three';
import {
  FALLBACK_TLE,
  PropagationBuffer,
  fetchFix,
  fetchTle,
  type LiveFix,
  type Tle,
} from './lib/iss';
import {
  CITIES,
  altitudeFraction,
  haversineKm,
  lngDelta,
  wrapLng,
  type City,
} from './lib/geo';

type TleStatus = 'loading' | 'live' | 'fallback';

interface Offset {
  lat: number;
  lng: number;
  alt: number;
}

interface Snapshot {
  lat: number;
  lng: number;
  altKm: number;
  speedKmh: number;
  fps: number;
  p95Ms: number;
  maxFrameMs: number;
  over20ms: number;
  dpr: number;
  fixAgeS: number | null;
  offsetKm: number;
  tleAgeH: number | null;
  tleStatus: TleStatus;
  fixError: string | null;
}

const TEXTURE =
  'https://unpkg.com/three-globe/example/img/earth-blue-marble.jpg';

let haloTexture: THREE.Texture | null = null;
function getHaloTexture(): THREE.Texture {
  if (haloTexture) return haloTexture;
  const size = 128;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(
    size / 2,
    size / 2,
    0,
    size / 2,
    size / 2,
    size / 2,
  );
  g.addColorStop(0, 'rgba(190,240,255,1)');
  g.addColorStop(0.25, 'rgba(90,190,255,0.55)');
  g.addColorStop(1, 'rgba(40,120,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  haloTexture = new THREE.CanvasTexture(c);
  return haloTexture;
}

function buildIssObject(): THREE.Object3D {
  const group = new THREE.Group();
  const core = new THREE.Mesh(
    new THREE.SphereGeometry(1.7, 20, 20),
    new THREE.MeshBasicMaterial({ color: 0xffd166 }),
  );
  group.add(core);
  const halo = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: getHaloTexture(),
      color: 0x8fd8ff,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  halo.scale.set(16, 16, 1);
  group.add(halo);
  return group;
}

function offsetLengthKm(o: Offset, atLat: number): number {
  const dLatKm = o.lat * 111.32;
  const dLngKm = o.lng * 111.32 * Math.cos((atLat * Math.PI) / 180);
  return Math.hypot(dLatKm, dLngKm, o.alt);
}

function tleEpochMs(tle: Tle): number | null {
  // TLE epoch lives in columns 19–32 of line 1; satellite.js exposes it, but
  // we only need a display age, so parse the raw field.
  const yy = Number.parseInt(tle.line1.slice(18, 20), 10);
  const doy = Number.parseFloat(tle.line1.slice(20, 32));
  if (!Number.isFinite(yy) || !Number.isFinite(doy)) return null;
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  return Date.UTC(year, 0, 1) + (doy - 1) * 86_400_000;
}

export default function App() {
  const globeRef = useRef<GlobeMethods | undefined>(undefined);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const markerRef = useRef<THREE.Object3D | null>(null);

  const [size, setSize] = useState({ width: window.innerWidth, height: window.innerHeight });
  const [tle, setTle] = useState<Tle | null>(null);
  const [tleStatus, setTleStatus] = useState<TleStatus>('loading');
  const [fix, setFix] = useState<LiveFix | null>(null);
  const [fixError, setFixError] = useState<string | null>(null);
  const [home, setHome] = useState<City>(CITIES[0]);
  const [snapshot, setSnapshot] = useState<Snapshot>({
    lat: 0,
    lng: 0,
    altKm: 0,
    speedKmh: 0,
    fps: 0,
    p95Ms: 0,
    maxFrameMs: 0,
    over20ms: 0,
    dpr: window.devicePixelRatio,
    fixAgeS: null,
    offsetKm: 0,
    tleAgeH: null,
    tleStatus: 'loading',
    fixError: null,
  });

  const bufferRef = useRef<PropagationBuffer | null>(null);
  const offsetRef = useRef<Offset>({ lat: 0, lng: 0, alt: 0 });
  const offsetTargetRef = useRef<Offset>({ lat: 0, lng: 0, alt: 0 });
  const latestRef = useRef({ lat: 0, lng: 0, altKm: 0, speedKmS: 0 });
  const fixRef = useRef<LiveFix | null>(null);
  const homeRef = useRef<City>(CITIES[0]);
  const frameTimesRef = useRef<number[]>([]);
  const snapRef = useRef<Snapshot>(snapshot);

  homeRef.current = home;
  fixRef.current = fix;

  // --- container sizing: react-globe.gl has no resize listener of its own ---
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize({ width: Math.round(width), height: Math.round(height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // --- TLE: live from CelesTrak, else the captured fallback ---
  useEffect(() => {
    let cancelled = false;
    fetchTle()
      .then((t) => {
        if (cancelled) return;
        setTle(t);
        setTleStatus('live');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.warn('CelesTrak failed, using fallback TLE:', err);
        setTle(FALLBACK_TLE);
        setTleStatus('fallback');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!tle) return;
    bufferRef.current = new PropagationBuffer(tle);
    bufferRef.current.refresh(Date.now());
  }, [tle]);

  // --- live position fix: 5 s polling, no custom headers (OPTIONS is 401) ---
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      try {
        const f = await fetchFix();
        if (cancelled) return;
        setFix(f);
        setFixError(null);
      } catch (err) {
        if (cancelled) return;
        setFixError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) {
          timer = window.setTimeout(tick, 5000 + Math.random() * 1500);
        }
      }
    };
    tick();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  // --- fold each fix into an additive correction on top of propagation ---
  useEffect(() => {
    if (!fix || !bufferRef.current) return;
    const base = bufferRef.current.sampleAt(fix.t);
    if (!base) return;
    const dLat = fix.lat - base.lat;
    const dLng = lngDelta(base.lng, fix.lng);
    const dAlt = fix.altKm - base.altKm;
    const large =
      Math.abs(dLat) > 0.27 || Math.abs(dLng) > 0.27 || Math.abs(dAlt) > 30;
    if (large) {
      // Research verdict: a >30 km jump is invisible at globe scale, so snap.
      offsetRef.current = { lat: dLat, lng: dLng, alt: dAlt };
    }
    offsetTargetRef.current = { lat: dLat, lng: dLng, alt: dAlt };
  }, [fix]);

  // --- the animation loop: one lerp per frame, marker moved imperatively ---
  useEffect(() => {
    let raf = 0;
    let last = performance.now();

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = now - last;
      last = now;
      if (dt > 0 && dt < 500) {
        const arr = frameTimesRef.current;
        arr.push(dt);
        if (arr.length > 240) arr.shift();
      }

      const buffer = bufferRef.current;
      const globe = globeRef.current;
      const marker = markerRef.current;
      if (!buffer || !globe || !marker) return;

      const wall = Date.now();
      buffer.refresh(wall);
      const g = buffer.sampleAt(wall);
      if (!g) return;

      const o = offsetRef.current;
      const target = offsetTargetRef.current;
      const k = 1 - Math.exp(-dt / 400); // ~0.4 s smoothing toward the fix
      o.lat += (target.lat - o.lat) * k;
      o.lng += (target.lng - o.lng) * k;
      o.alt += (target.alt - o.alt) * k;

      const lat = g.lat + o.lat;
      const lng = wrapLng(g.lng + o.lng);
      const altKm = Math.max(200, g.altKm + o.alt);

      const pos = globe.getCoords(lat, lng, altitudeFraction(altKm));
      if (pos) marker.position.set(pos.x, pos.y, pos.z);

      latestRef.current = { lat, lng, altKm, speedKmS: g.speedKmS };
    };

    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  // --- HUD: 4 Hz React updates, never per frame ---
  useEffect(() => {
    const id = window.setInterval(() => {
      const latest = latestRef.current;
      const arr = frameTimesRef.current;
      const avg =
        arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
      const sorted = arr.length > 0 ? [...arr].sort((a, b) => a - b) : [0];
      const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
      const f = fixRef.current;
      const t = tle;
      const next: Snapshot = {
        lat: latest.lat,
        lng: latest.lng,
        altKm: latest.altKm,
        speedKmh: f && Date.now() - f.t < 30_000 ? f.speedKmh : latest.speedKmS * 3600,
        fps: avg > 0 ? 1000 / avg : 0,
        p95Ms: p95,
        maxFrameMs: arr.length > 0 ? Math.max(...arr) : 0,
        over20ms: arr.filter((d) => d > 20).length,
        dpr: window.devicePixelRatio,
        fixAgeS: f ? (Date.now() - f.t) / 1000 : null,
        offsetKm: offsetLengthKm(offsetRef.current, latest.lat),
        tleAgeH: t ? (() => {
          const e = tleEpochMs(t);
          return e == null ? null : (Date.now() - e) / 3_600_000;
        })() : null,
        tleStatus,
        fixError,
      };
      snapRef.current = next;
      setSnapshot(next);
      (window as unknown as { __protoStats?: Snapshot }).__protoStats = next;
    }, 250);
    return () => window.clearInterval(id);
  }, [tle, tleStatus, fixError]);

  // --- point of view + pause when hidden ---
  useEffect(() => {
    if (!globeRef.current) return;
    globeRef.current.pointOfView(
      { lat: home.lat, lng: home.lng, altitude: 2.4 },
      0,
    );
  }, [home]);

  useEffect(() => {
    const onVis = () => {
      if (document.hidden) globeRef.current?.pauseAnimation();
      else globeRef.current?.resumeAnimation();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // globe.gl's default light leaves half the planet black. For a prototype
  // whose whole job is watching the marker, lit everywhere is the fairer test.
  const onGlobeReady = useCallback(() => {
    const g = globeRef.current;
    if (!g) return;
    const ambient = new THREE.AmbientLight(0xffffff, 2.2);
    const dir = new THREE.DirectionalLight(0xffffff, 1.4);
    dir.position.set(1, 0.6, 1);
    g.lights([ambient, dir]);
    g.pointOfView(
      { lat: homeRef.current.lat, lng: homeRef.current.lng, altitude: 2.4 },
      0,
    );
  }, []);

  const customLayerData = useMemo(() => [{ lat: 0, lng: 0 }], []);
  const homePoint = useMemo(
    () => [{ lat: home.lat, lng: home.lng }],
    [home],
  );
  const customThreeObject = useCallback(() => {
    const obj = buildIssObject();
    markerRef.current = obj;
    return obj;
  }, []);

  const centreOnIss = () => {
    const latest = latestRef.current;
    globeRef.current?.pointOfView(
      { lat: latest.lat, lng: latest.lng, altitude: 1.8 },
      900,
    );
  };

  return (
    <div className="app" ref={containerRef}>
      <Globe
        ref={globeRef}
        width={size.width}
        height={size.height}
        backgroundColor="#0b1020"
        globeImageUrl={TEXTURE}
        showAtmosphere
        atmosphereColor="#3a7bd5"
        atmosphereAltitude={0.18}
        animateIn={false}
        onGlobeReady={onGlobeReady}
        customLayerData={customLayerData}
        customThreeObject={customThreeObject}
        pointsData={homePoint}
        pointLat={(d: object) => (d as { lat: number }).lat}
        pointLng={(d: object) => (d as { lng: number }).lng}
        pointColor={() => '#5eead4'}
        pointRadius={0.35}
        pointAltitude={0.005}
        pointResolution={8}
        labelsData={homePoint}
        labelLat={(d: object) => (d as { lat: number }).lat}
        labelLng={(d: object) => (d as { lng: number }).lng}
        labelText={() => home.name}
        labelSize={0.55}
        labelColor={() => '#9fb3c8'}
        labelDotRadius={0.18}
        labelAltitude={0.006}
        labelResolution={2}
      />

      <div className="hud hud--tl">
        <div className="proto-tag">PROTOTYPE · throwaway</div>
        <div className="readout">
          <span className="k">LAT</span>
          <span className="v">{snapshot.lat.toFixed(3)}°</span>
          <span className="k">LNG</span>
          <span className="v">{snapshot.lng.toFixed(3)}°</span>
        </div>
        <div className="readout">
          <span className="k">ALT</span>
          <span className="v">{snapshot.altKm.toFixed(1)} km</span>
          <span className="k">SPD</span>
          <span className="v">{snapshot.speedKmh.toFixed(0)} km/h</span>
        </div>
        <div className="readout dim">
          <span className="k">FIX</span>
          <span className="v">
            {snapshot.fixAgeS == null ? '—' : `${snapshot.fixAgeS.toFixed(0)} s ago`}
            {fixError ? ' · error' : ''}
          </span>
        </div>
        <div className="readout dim">
          <span className="k">TLE</span>
          <span className="v">
            {tleStatus}
            {snapshot.tleAgeH != null ? ` · ${snapshot.tleAgeH.toFixed(1)} h old` : ''}
          </span>
          <span className="k">Δ</span>
          <span className="v">{snapshot.offsetKm.toFixed(2)} km</span>
        </div>
      </div>

      <div className={`hud hud--tr ${snapshot.fps > 0 && snapshot.fps < 45 ? 'bad' : ''}`}>
        <div className="fps">{snapshot.fps.toFixed(0)}<span>fps</span></div>
        <div className="dim">
          p95 {snapshot.p95Ms.toFixed(1)} · max {snapshot.maxFrameMs.toFixed(0)} ms
        </div>
        <div className="dim">
          long frames {snapshot.over20ms} · dpr {snapshot.dpr.toFixed(1)}
        </div>
      </div>

      <div className="hud hud--bottom">
        <label className="home">
          <span className="k">HOME</span>
          <select
            value={home.name}
            onChange={(e) =>
              setHome(CITIES.find((c) => c.name === e.target.value) ?? CITIES[0])
            }
          >
            {CITIES.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <div className="distance">
          <span className="k">DISTANCE</span>
          <strong>
            {haversineKm(home.lat, home.lng, snapshot.lat, snapshot.lng).toFixed(0)} km
          </strong>
        </div>
        <button className="centre" onClick={centreOnIss}>
          Centre on ISS
        </button>
      </div>
    </div>
  );
}

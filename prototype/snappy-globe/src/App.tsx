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
import { buildIssModel, orientIss } from './lib/issModel';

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

const ISS_SCALE = 1.35; // overall icon span ~10 globe units

let spotTexture: THREE.Texture | null = null;
/** Soft radial glow, white core fading to transparent: the nadir light pool. */
function getSpotTexture(): THREE.Texture {
  if (spotTexture) return spotTexture;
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
  g.addColorStop(0, 'rgba(215,245,255,0.95)');
  g.addColorStop(0.35, 'rgba(140,220,255,0.5)');
  g.addColorStop(0.75, 'rgba(90,180,255,0.14)');
  g.addColorStop(1, 'rgba(90,180,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  spotTexture = new THREE.CanvasTexture(c);
  spotTexture.colorSpace = THREE.SRGBColorSpace;
  return spotTexture;
}
const _forward = new THREE.Vector3();
const _here = new THREE.Vector3();
const _nadir = new THREE.Vector3();
const _normal = new THREE.Vector3();
const _zAxis = new THREE.Vector3(0, 0, 1);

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
  const groundRef = useRef<THREE.Mesh | null>(null);
  const tetherRef = useRef<THREE.Line | null>(null);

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
      if (pos) {
        _here.set(pos.x, pos.y, pos.z);
        marker.position.copy(_here);

        // Point the model along the orbit: truss across, modules forward.
        const ahead = buffer.sampleAt(wall + 700);
        const nextPos = ahead
          ? globe.getCoords(
              ahead.lat + o.lat,
              wrapLng(ahead.lng + o.lng),
              altitudeFraction(Math.max(200, ahead.altKm + o.alt)),
            )
          : null;
        if (nextPos) {
          _forward.set(
            nextPos.x - _here.x,
            nextPos.y - _here.y,
            nextPos.z - _here.z,
          );
          orientIss(marker, _here, _forward);
        }

        // Nadir light pool + tether: a virtual light straight down from the
        // station, so the ground position is readable at a glance.
        const ground = groundRef.current;
        const tether = tetherRef.current;
        const nadir = globe.getCoords(lat, lng, 0.004);
        if (ground && nadir) {
          _nadir.set(nadir.x, nadir.y, nadir.z);
          _normal.copy(_nadir).normalize();
          ground.position.copy(_nadir);
          ground.quaternion.setFromUnitVectors(_zAxis, _normal);
          ground.scale.setScalar(6.5);
          ground.visible = true;
        }
        if (tether && nadir) {
          const attr = tether.geometry.getAttribute(
            'position',
          ) as THREE.BufferAttribute;
          attr.setXYZ(0, _here.x, _here.y, _here.z);
          attr.setXYZ(1, nadir.x, nadir.y, nadir.z);
          attr.needsUpdate = true;
          tether.visible = true;
        }

        latestRef.current = {
          lat,
          lng,
          altKm,
          speedKmS: g.speedKmS,
        };
        return;
      }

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

    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(1, 32),
      new THREE.MeshBasicMaterial({
        map: getSpotTexture(),
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    ground.visible = false;
    ground.renderOrder = 2;
    g.scene().add(ground);
    groundRef.current = ground;

    const tether = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, 0, 0),
      ]),
      new THREE.LineBasicMaterial({
        color: 0x8fd8ff,
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
      }),
    );
    tether.frustumCulled = false;
    tether.visible = false;
    g.scene().add(tether);
    tetherRef.current = tether;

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
    const obj = buildIssModel();
    obj.scale.setScalar(ISS_SCALE);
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

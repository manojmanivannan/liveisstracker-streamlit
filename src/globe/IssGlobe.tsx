import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import Globe, { type GlobeMethods } from 'react-globe.gl';
import * as THREE from 'three';
import { getTransitionDurationMs, readPrefersReducedMotion } from '../lib/reducedMotion';
import type { IssPositionSample } from '../live/types';
import {
  ISS_MARKER_SCALE,
  NADIR_POOL_ALTITUDE,
  altitudeKmToGlobeFraction,
  buildIssModel,
  buildNadirPool,
  buildNadirTether,
  disposeThreeObject,
  orientIss,
  setIssDesaturated,
  updateNadirVisuals,
} from './marker';

export interface GroundTrackPoint {
  lat: number;
  lng: number;
  alt?: number;
}

export interface GroundTrackPath {
  points: ReadonlyArray<GroundTrackPoint>;
}

export interface HomePin {
  name: string;
  lat: number;
  lng: number;
}

export interface GlobeArc {
  startLat: number;
  startLng: number;
  endLat: number;
  endLng: number;
}

export interface SubSolarPoint {
  lat: number;
  lng: number;
}

export interface IssGlobeHandle {
  /** Access the underlying GlobeMethods instance for imperative 60 fps scene updates. */
  getGlobe: () => GlobeMethods | undefined;
  /**
   * Tween camera to the ISS at altitude 1.6 over 800 ms (0 ms under reduced motion),
   * then stop. OrbitControls remain free with no follow mode.
   */
  centreOnIss: (target: { lat: number; lng: number }, reducedMotion?: boolean) => void;
  /** Recenter camera on target coordinates (instant when reduced motion is active). */
  centerOn: (
    target: { lat: number; lng: number; altitude?: number },
    durationMs?: number,
  ) => void;
}

export interface IssGlobeProps {
  ref?: Ref<IssGlobeHandle>;
  /** Sub-solar coordinates used to orient the directional sunlight. */
  subSolar?: SubSolarPoint | null;
  /** Propagated ground track paths (±45 min SGP4) for `pathsData`. */
  groundTracks?: ReadonlyArray<GroundTrackPath>;
  /** Home city marker rendered via `htmlElementsData` at `htmlAltitude={0}`. */
  homeCity?: HomePin | null;
  /** Home↔ISS arc(s) rendered via `arcsData`. */
  arcs?: ReadonlyArray<GlobeArc>;
  /** Imperative 60 fps ISS position sampler called inside the globe's rAF loop. */
  sampleIssPosition?: (nowSec: number) => IssPositionSample | null;
  /** Desaturates the 3D ISS marker and nadir visuals (e.g. during `lastKnown` staleness). */
  issDesaturated?: boolean;
  /** Makes camera moves and canvas fade-in instant when `prefers-reduced-motion` is active. */
  reducedMotion?: boolean;
  /** Custom 3D objects override for the custom layer. */
  customLayerData?: ReadonlyArray<object>;
  customThreeObject?: THREE.Object3D | ((obj: object) => THREE.Object3D);
  customThreeObjectUpdate?: (obj: THREE.Object3D, sliceData: object) => void;
  /** Invoked after the globe mounts and defaults (pixel ratio, lights, POV) are applied. */
  onGlobeReady?: (globe: GlobeMethods) => void;
}

const EARTH_TEXTURE_URL = `${import.meta.env.BASE_URL}textures/earth-2048.jpg`;
const INITIAL_POV = { lat: 20, lng: 0, altitude: 2.2 } as const;
const CENTRE_ON_ISS_ALTITUDE = 1.6;
const CENTRE_ON_ISS_DURATION_MS = 800;
const DEFAULT_SUB_SOLAR: SubSolarPoint = { lat: 15, lng: -35 };
const RENDERER_CONFIG = { antialias: false, alpha: true } as const;

const EMPTY_PATHS: object[] = [];
const EMPTY_ARCS: object[] = [];
const EMPTY_HTML: object[] = [];
const EMPTY_CUSTOM: object[] = [];
const BUILTIN_ISS_LAYER_DATA: ReadonlyArray<object> = [{}];
const NOOP_CUSTOM_UPDATE = (): void => {};

// Pre-allocated vectors for zero-GC 60 fps ISS & nadir updates.
const _issPos = new THREE.Vector3();
const _issForward = new THREE.Vector3();
const _nadirPos = new THREE.Vector3();

const GROUND_TRACK_COLOR = 'rgba(94, 234, 212, 0.35)';
const ARC_COLOR = 'rgba(94, 234, 212, 0.7)';

function wrapLongitude(lng: number): number {
  const wrapped = ((((lng + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lng > 0 ? 180 : wrapped;
}

function createHomePinElement(pin: HomePin): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'home-pin';
  wrapper.style.pointerEvents = 'none';

  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('viewBox', '0 0 16 20');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '18');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('home-pin-icon');

  const path = document.createElementNS(svgNs, 'path');
  path.setAttribute(
    'd',
    'M8 1C4.686 1 2 3.686 2 7c0 4.418 6 11.5 6 11.5S14 11.418 14 7c0-3.314-2.686-6-6-6Z',
  );
  svg.appendChild(path);

  const innerDot = document.createElementNS(svgNs, 'circle');
  innerDot.setAttribute('cx', '8');
  innerDot.setAttribute('cy', '7');
  innerDot.setAttribute('r', '2.3');
  innerDot.classList.add('home-pin-dot');
  svg.appendChild(innerDot);

  const label = document.createElement('span');
  label.className = 'home-pin-label';
  label.textContent = pin.name;

  wrapper.appendChild(svg);
  wrapper.appendChild(label);
  return wrapper;
}

type TextureStatus = 'loading' | 'loaded' | 'error';

export function IssGlobe({
  ref,
  subSolar,
  groundTracks,
  homeCity,
  arcs,
  sampleIssPosition,
  issDesaturated = false,
  reducedMotion = false,
  customLayerData,
  customThreeObject,
  customThreeObjectUpdate,
  onGlobeReady,
}: IssGlobeProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const globeRef = useRef<GlobeMethods | undefined>(undefined);
  const directionalLightRef = useRef<THREE.DirectionalLight | null>(null);
  const issMarkerRef = useRef<THREE.Group | null>(null);
  const nadirPoolRef = useRef<THREE.Mesh | null>(null);
  const nadirTetherRef = useRef<THREE.Line | null>(null);
  const subSolarRef = useRef<SubSolarPoint | null | undefined>(subSolar);
  const sampleIssPositionRef = useRef<IssGlobeProps['sampleIssPosition']>(sampleIssPosition);
  const issDesaturatedRef = useRef<boolean>(issDesaturated);
  const reducedMotionRef = useRef<boolean>(reducedMotion);

  subSolarRef.current = subSolar;
  sampleIssPositionRef.current = sampleIssPosition;
  issDesaturatedRef.current = issDesaturated;
  reducedMotionRef.current = reducedMotion;

  const [size, setSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1024,
    height: typeof window !== 'undefined' ? window.innerHeight : 768,
  }));
  const [globeReady, setGlobeReady] = useState(false);
  const [textureStatus, setTextureStatus] = useState<TextureStatus>('loading');

  const fallbackMaterial = useMemo(
    () =>
      new THREE.MeshPhongMaterial({
        color: new THREE.Color('#13284f'),
        specular: new THREE.Color('#1e3d73'),
        shininess: 8,
      }),
    [],
  );

  useEffect(() => {
    return () => {
      fallbackMaterial.dispose();
    };
  }, [fallbackMaterial]);

  // Preload/detect resolution of the self-hosted Earth texture so the canvas fades in
  // once ready, or falls back cleanly to the dark-blue sphere on load failure.
  useEffect(() => {
    let active = true;
    const img = new Image();

    const finish = (status: TextureStatus) => {
      if (active) setTextureStatus(status);
    };

    img.onload = () => {
      if (typeof img.decode === 'function') {
        img
          .decode()
          .then(() => finish('loaded'))
          .catch(() => finish('loaded'));
      } else {
        finish('loaded');
      }
    };
    img.onerror = () => finish('error');
    img.src = EARTH_TEXTURE_URL;

    return () => {
      active = false;
      img.onload = null;
      img.onerror = null;
    };
  }, []);

  // Feed container dimensions to <Globe> via ResizeObserver.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = (width: number, height: number) => {
      const nextWidth = Math.max(1, Math.round(width));
      const nextHeight = Math.max(1, Math.round(height));
      setSize((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight },
      );
    };

    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      updateSize(rect.width, rect.height);
    }

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        updateSize(entry.contentRect.width, entry.contentRect.height);
      }
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
    };
  }, []);

  // Sync desaturated marker state for Ticket #17's `lastKnown` tier.
  useEffect(() => {
    const marker = issMarkerRef.current;
    if (marker) {
      setIssDesaturated(marker, issDesaturated);
    }
  }, [issDesaturated]);

  // Clean up nadir pool, tether, and built-in ISS marker resources on unmount.
  useEffect(() => {
    return () => {
      const globe = globeRef.current;
      const scene = globe?.scene();

      if (nadirPoolRef.current) {
        scene?.remove(nadirPoolRef.current);
        disposeThreeObject(nadirPoolRef.current);
        nadirPoolRef.current = null;
      }
      if (nadirTetherRef.current) {
        scene?.remove(nadirTetherRef.current);
        disposeThreeObject(nadirTetherRef.current);
        nadirTetherRef.current = null;
      }
      if (issMarkerRef.current) {
        disposeThreeObject(issMarkerRef.current);
        issMarkerRef.current = null;
      }
    };
  }, []);

  // Single rAF loop for imperative 60 fps ISS + nadir pool + tether updates,
  // coupled with `visibilitychange` so BOTH the WebGL loop and ISS rAF loop pause
  // when `document.hidden` and resume cleanly when visible.
  const hasIssSampler = Boolean(sampleIssPosition);

  useEffect(() => {
    let rafId = 0;

    const tickIss = () => {
      rafId = 0;
      if (document.hidden) return;

      const globe = globeRef.current;
      const marker = issMarkerRef.current;
      const sampler = sampleIssPositionRef.current;

      if (globe && marker && sampler) {
        const sample = sampler(Date.now() / 1000);
        const pool = nadirPoolRef.current;
        const tether = nadirTetherRef.current;

        if (!sample) {
          marker.visible = false;
          if (pool) pool.visible = false;
          if (tether) tether.visible = false;
        } else {
          const here = globe.getCoords(
            sample.lat,
            sample.lon,
            altitudeKmToGlobeFraction(sample.altKm),
          );
          _issPos.set(here.x, here.y, here.z);
          marker.position.copy(_issPos);
          marker.visible = true;

          if (sample.ahead) {
            const next = globe.getCoords(
              sample.ahead.lat,
              sample.ahead.lon,
              altitudeKmToGlobeFraction(sample.ahead.altKm),
            );
            _issForward.set(next.x - _issPos.x, next.y - _issPos.y, next.z - _issPos.z);
            orientIss(marker, _issPos, _issForward);
          }

          const nadir = globe.getCoords(sample.lat, sample.lon, NADIR_POOL_ALTITUDE);
          _nadirPos.set(nadir.x, nadir.y, nadir.z);
          updateNadirVisuals(pool, tether, _issPos, _nadirPos, issDesaturatedRef.current);
        }
      }

      rafId = window.requestAnimationFrame(tickIss);
    };

    const startIssLoop = () => {
      if (!globeReady || !hasIssSampler || document.hidden || rafId !== 0) return;
      rafId = window.requestAnimationFrame(tickIss);
    };

    const stopIssLoop = () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const handleVisibility = () => {
      const globe = globeRef.current;
      if (document.hidden) {
        stopIssLoop();
        globe?.pauseAnimation();
      } else {
        globe?.resumeAnimation();
        startIssLoop();
      }
    };

    startIssLoop();
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      stopIssLoop();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [globeReady, hasIssSampler]);

  const positionSunLight = useCallback((globe: GlobeMethods, point: SubSolarPoint) => {
    const dirLight = directionalLightRef.current;
    if (!dirLight) return;
    const coords = globe.getCoords(point.lat, wrapLongitude(point.lng), 3.5);
    dirLight.position.set(coords.x, coords.y, coords.z);
  }, []);

  const handleGlobeReady = useCallback(() => {
    const globe = globeRef.current;
    if (!globe) return;

    // Required mobile/GPU defaults
    globe.renderer().setPixelRatio(1);

    const controls = globe.controls();
    controls.autoRotate = false;
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 130;
    controls.maxDistance = 550;

    globe.pointOfView(INITIAL_POV, 0);

    // Balanced ambient + sub-solar directional light so night hemisphere stays legible
    const ambient = new THREE.AmbientLight(0xdbe8ff, 1.35);
    const directional = new THREE.DirectionalLight(0xfff6e8, 1.65);
    directionalLightRef.current = directional;
    positionSunLight(globe, subSolarRef.current ?? DEFAULT_SUB_SOLAR);
    globe.lights([ambient, directional]);

    // Mount nadir light pool and faint tether once onto the globe scene
    const scene = globe.scene();
    if (!nadirPoolRef.current) {
      const pool = buildNadirPool();
      scene.add(pool);
      nadirPoolRef.current = pool;
    }
    if (!nadirTetherRef.current) {
      const tether = buildNadirTether();
      scene.add(tether);
      nadirTetherRef.current = tether;
    }

    if (document.hidden) {
      globe.pauseAnimation();
    }

    setGlobeReady(true);
    onGlobeReady?.(globe);
  }, [onGlobeReady, positionSunLight]);

  // Reposition directional sunlight whenever sub-solar coordinates update.
  useEffect(() => {
    const globe = globeRef.current;
    if (!globe || !globeReady) return;
    positionSunLight(globe, subSolar ?? DEFAULT_SUB_SOLAR);
  }, [globeReady, positionSunLight, subSolar]);

  useImperativeHandle(
    ref,
    () => ({
      getGlobe: () => globeRef.current,
      centreOnIss: (target, reducedMotionArg) => {
        const globe = globeRef.current;
        if (!globe) return;
        const isReduced =
          reducedMotionArg ?? (reducedMotionRef.current || readPrefersReducedMotion());
        const effectiveDuration = getTransitionDurationMs(CENTRE_ON_ISS_DURATION_MS, isReduced);
        globe.pointOfView(
          {
            lat: target.lat,
            lng: wrapLongitude(target.lng),
            altitude: CENTRE_ON_ISS_ALTITUDE,
          },
          effectiveDuration,
        );
      },
      centerOn: (target, durationMs = CENTRE_ON_ISS_DURATION_MS) => {
        const globe = globeRef.current;
        if (!globe) return;
        const isReduced = reducedMotionRef.current || readPrefersReducedMotion();
        const effectiveDuration = getTransitionDurationMs(durationMs, isReduced);
        globe.pointOfView(
          {
            lat: target.lat,
            lng: wrapLongitude(target.lng),
            altitude: target.altitude ?? CENTRE_ON_ISS_ALTITUDE,
          },
          effectiveDuration,
        );
      },
    }),
    [],
  );

  const pathsData = useMemo(
    () => (groundTracks && groundTracks.length > 0 ? [...groundTracks] : EMPTY_PATHS),
    [groundTracks],
  );
  const arcsData = useMemo(
    () => (arcs && arcs.length > 0 ? [...arcs] : EMPTY_ARCS),
    [arcs],
  );
  const htmlElementsData = useMemo(
    () => (homeCity ? [homeCity] : EMPTY_HTML),
    [homeCity],
  );
  const useBuiltinIssLayer = Boolean(sampleIssPosition) && !customLayerData && !customThreeObject;

  const builtinIssObject = useCallback(() => {
    if (issMarkerRef.current) {
      disposeThreeObject(issMarkerRef.current);
    }
    const group = buildIssModel();
    group.scale.setScalar(ISS_MARKER_SCALE);
    group.visible = false;
    setIssDesaturated(group, issDesaturatedRef.current);
    issMarkerRef.current = group;
    return group;
  }, []);

  const customData = useMemo(() => {
    if (customLayerData && customLayerData.length > 0) return [...customLayerData];
    if (useBuiltinIssLayer) return [...BUILTIN_ISS_LAYER_DATA];
    return EMPTY_CUSTOM;
  }, [customLayerData, useBuiltinIssLayer]);

  const resolvedCustomThreeObject = useBuiltinIssLayer ? builtinIssObject : customThreeObject;
  const resolvedCustomThreeObjectUpdate = useBuiltinIssLayer
    ? NOOP_CUSTOM_UPDATE
    : customThreeObjectUpdate;

  const pathPointsAccessor = useCallback(
    (d: object) => (d as GroundTrackPath).points as GroundTrackPoint[],
    [],
  );
  const pathPointLatAccessor = useCallback((p: GroundTrackPoint) => p.lat, []);
  const pathPointLngAccessor = useCallback((p: GroundTrackPoint) => p.lng, []);
  const pathPointAltAccessor = useCallback((p: GroundTrackPoint) => p.alt ?? 0.005, []);
  const pathColorAccessor = useCallback(() => GROUND_TRACK_COLOR, []);
  const arcColorAccessor = useCallback(() => ARC_COLOR, []);

  const htmlElementAccessor = useCallback(
    (d: object) => createHomePinElement(d as HomePin),
    [],
  );

  const canvasVisible = globeReady && textureStatus !== 'loading';
  const stageClassName = [
    'globe-stage',
    canvasVisible ? 'globe-stage--visible' : '',
    reducedMotion ? 'globe-stage--reduced-motion' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={containerRef}
      className={stageClassName}
      aria-label="Interactive 3D Earth globe"
    >
      <Globe
        ref={globeRef}
        width={size.width}
        height={size.height}
        rendererConfig={RENDERER_CONFIG}
        backgroundColor="rgba(0,0,0,0)"
        enablePointerInteraction={false}
        showAtmosphere={false}
        animateIn={false}
        globeImageUrl={textureStatus === 'error' ? null : EARTH_TEXTURE_URL}
        globeMaterial={textureStatus === 'error' ? fallbackMaterial : undefined}
        arcsTransitionDuration={0}
        pathTransitionDuration={0}
        htmlTransitionDuration={0}
        pointsTransitionDuration={0}
        pathsData={pathsData}
        pathPoints={pathPointsAccessor}
        pathPointLat={pathPointLatAccessor}
        pathPointLng={pathPointLngAccessor}
        pathPointAlt={pathPointAltAccessor}
        pathColor={pathColorAccessor}
        pathStroke={1.2}
        arcsData={arcsData}
        arcStartLat="startLat"
        arcStartLng="startLng"
        arcEndLat="endLat"
        arcEndLng="endLng"
        arcColor={arcColorAccessor}
        arcStroke={null}
        htmlElementsData={htmlElementsData}
        htmlLat="lat"
        htmlLng="lng"
        htmlAltitude={0}
        htmlElement={htmlElementAccessor}
        customLayerData={customData}
        customThreeObject={resolvedCustomThreeObject}
        customThreeObjectUpdate={resolvedCustomThreeObjectUpdate}
        onGlobeReady={handleGlobeReady}
      />
    </div>
  );
}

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
  /** Recenter camera on target coordinates (instant when prefers-reduced-motion is set). */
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
  /** Custom 3D objects (e.g., primitive ISS model) for the custom layer. */
  customLayerData?: ReadonlyArray<object>;
  customThreeObject?: THREE.Object3D | ((obj: object) => THREE.Object3D);
  customThreeObjectUpdate?: (obj: THREE.Object3D, sliceData: object) => void;
  /** Invoked after the globe mounts and defaults (pixel ratio, lights, POV) are applied. */
  onGlobeReady?: (globe: GlobeMethods) => void;
}

const EARTH_TEXTURE_URL = `${import.meta.env.BASE_URL}textures/earth-2048.jpg`;
const INITIAL_POV = { lat: 20, lng: 0, altitude: 2.2 } as const;
const DEFAULT_SUB_SOLAR: SubSolarPoint = { lat: 15, lng: -35 };
const RENDERER_CONFIG = { antialias: false, alpha: true } as const;

const EMPTY_PATHS: object[] = [];
const EMPTY_ARCS: object[] = [];
const EMPTY_HTML: object[] = [];
const EMPTY_CUSTOM: object[] = [];

const GROUND_TRACK_COLOR = 'rgba(94, 234, 212, 0.35)';
const ARC_COLOR = 'rgba(94, 234, 212, 0.7)';

function wrapLongitude(lng: number): number {
  const wrapped = ((((lng + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lng > 0 ? 180 : wrapped;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function createHomePinElement(pin: HomePin): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'home-pin';

  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('home-pin-icon');

  const circle = document.createElementNS(svgNs, 'circle');
  circle.setAttribute('cx', '8');
  circle.setAttribute('cy', '8');
  circle.setAttribute('r', '5');
  svg.appendChild(circle);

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
  customLayerData,
  customThreeObject,
  customThreeObjectUpdate,
  onGlobeReady,
}: IssGlobeProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const globeRef = useRef<GlobeMethods | undefined>(undefined);
  const directionalLightRef = useRef<THREE.DirectionalLight | null>(null);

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

  // Pause WebGL rAF render loop while tab is hidden; resume when visible.
  useEffect(() => {
    const handleVisibility = () => {
      const globe = globeRef.current;
      if (!globe) return;
      if (document.hidden) {
        globe.pauseAnimation();
      } else {
        globe.resumeAnimation();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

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
    positionSunLight(globe, subSolar ?? DEFAULT_SUB_SOLAR);
    globe.lights([ambient, directional]);

    if (document.hidden) {
      globe.pauseAnimation();
    }

    setGlobeReady(true);
    onGlobeReady?.(globe);
  }, [onGlobeReady, positionSunLight, subSolar]);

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
      centerOn: (target, durationMs = 800) => {
        const globe = globeRef.current;
        if (!globe) return;
        const effectiveDuration = prefersReducedMotion() ? 0 : durationMs;
        globe.pointOfView(
          {
            lat: target.lat,
            lng: wrapLongitude(target.lng),
            altitude: target.altitude ?? 1.6,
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
  const customData = useMemo(
    () => (customLayerData && customLayerData.length > 0 ? [...customLayerData] : EMPTY_CUSTOM),
    [customLayerData],
  );

  const pathPointsAccessor = useCallback(
    (d: object) => (d as GroundTrackPath).points as GroundTrackPoint[],
    [],
  );
  const pathPointLatAccessor = useCallback((p: GroundTrackPoint) => p.lat, []);
  const pathPointLngAccessor = useCallback((p: GroundTrackPoint) => p.lng, []);
  const pathPointAltAccessor = useCallback((p: GroundTrackPoint) => p.alt ?? 0.005, []);

  const htmlElementAccessor = useCallback(
    (d: object) => createHomePinElement(d as HomePin),
    [],
  );

  const canvasVisible = globeReady && textureStatus !== 'loading';

  return (
    <div
      ref={containerRef}
      className={canvasVisible ? 'globe-stage globe-stage--visible' : 'globe-stage'}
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
        pathColor={GROUND_TRACK_COLOR}
        pathStroke={1.2}
        arcsData={arcsData}
        arcStartLat="startLat"
        arcStartLng="startLng"
        arcEndLat="endLat"
        arcEndLng="endLng"
        arcColor={ARC_COLOR}
        arcStroke={0.5}
        htmlElementsData={htmlElementsData}
        htmlLat="lat"
        htmlLng="lng"
        htmlAltitude={0}
        htmlElement={htmlElementAccessor}
        customLayerData={customData}
        customThreeObject={customThreeObject}
        customThreeObjectUpdate={customThreeObjectUpdate}
        onGlobeReady={handleGlobeReady}
      />
    </div>
  );
}

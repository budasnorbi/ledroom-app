import type { StageObject, WledCatalog } from "@backend/nest/features/led/led.types";
import {
  ledPositions3D,
  mixInTube,
  PlacedDevice,
  stripLedCount,
  tubeRuns
} from "@render/utils/stage";
import type { Frame } from "@render/utils/stage-frames";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

/** World px per metre: 4 px per LED makes a 60 LEDs/m strip. */
const PX_PER_M = 240;
/**
 * Tube radius (m): 30 mm across at 144 LEDs/m, in the stage's scale of 60 LEDs/m. A ball this big
 * on every LED overlaps its neighbours into one smooth tube.
 */
const TUBE_RADIUS = 0.036;
/** A tube thinner than this on screen (px across) is drawn that thick: the picture would miss it. */
const MIN_TUBE_PX = 1.5;
/** Room left around the strips when the camera is aimed at them (share of the picture). */
const FIT_MARGIN = 1.1;
/** Lit tubes are drawn this much brighter than white, so the bloom catches them. */
const HDR_BOOST = 2;
/**
 * The picture for the screen: three.js's ACES curve, on the brightest channel only and the others
 * in proportion. Curved one by one, purple would turn pink where the boosted blue has no room left.
 */
const COLOR_TRUE_OUTPUT = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    varying vec2 vUv;
    void main() {
      vec3 light = texture2D(tDiffuse, vUv).rgb;
      float top = max(light.r, max(light.g, light.b));
      float v = top / 0.6;
      float shown = (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);
      gl_FragColor = vec4(light * clamp(shown, 0.0, 1.0) / max(top, 0.00001), 1.0);
      #include <colorspace_fragment>
    }`
};
/** The bloom's threshold shader, measuring the brightest channel instead of the luminance. */
export const glowByBrightest = (shader: string): string =>
  shader.replace("luminance( texel.xyz )", "max( texel.r, max( texel.g, texel.b ) )");
/** An unlit tube: barely there, so the strips' shapes still show. */
const LED_OFF = new THREE.Color(0.012, 0.012, 0.012);

/** The camera as the user left it (another page meanwhile), until the app closes. */
let leftCamera: { stageId?: string; position: THREE.Vector3; target: THREE.Vector3 } | null = null;

/**
 * The stage in 3D: every strip a glowing tube, its LEDs' live colors mixed as on a real cover,
 * floating in the dark. Drag to orbit, scroll to zoom, right-drag to pan.
 */
export function Stage3D({
  strips,
  objects,
  catalogs,
  live,
  stageId,
  fitCount
}: {
  strips: PlacedDevice[];
  objects: StageObject[];
  catalogs: Map<string, WledCatalog>;
  live: { current: Map<string, Frame> };
  /** The stage shown: another one's camera is not taken over. */
  stageId?: string;
  /** Bumped by the Fit button: aim the camera at the strips again. */
  fitCount: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  /**
   * `fitted`: aimed at the strips in their real length, or moved by the user since.
   * Per scene, as React's dev double-mount builds the scene twice.
   */
  const sceneRef = useRef<{
    scene: THREE.Scene;
    fit: (box: THREE.Box3) => void;
    fitted: boolean;
    /** Moved by the user since it was last aimed: kept when the page is left. */
    moved: boolean;
  } | null>(null);
  const ledsRef = useRef<{
    mesh: THREE.InstancedMesh;
    leds: { deviceId: string; led: number }[];
    runs: number[];
    /** Linear r, g, b per LED: as sent, and as mixed on the tube's cover. */
    light: Float32Array;
    mixed: Float32Array;
    /** Draws the tubes with this radius (m). */
    resize: (radius: number) => void;
  } | null>(null);

  const stageIdRef = useRef(stageId);
  stageIdRef.current = stageId;

  // renderer, camera, bloom and the frame loop: once
  useEffect(() => {
    const container = containerRef.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x000000);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 200);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;

    const composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.2, 0.3, 0.15);
    // glow by the brightest channel: by luminance, blue stayed dull where pink as bright glowed
    bloom.materialHighPassFilter.fragmentShader = glowByBrightest(
      bloom.materialHighPassFilter.fragmentShader
    );
    composer.addPass(bloom);
    composer.addPass(new ShaderPass(COLOR_TRUE_OUTPUT));

    const fit = (box: THREE.Box3) => {
      const center = box.getCenter(new THREE.Vector3());
      // from the front, a little above: the strips as the crowd sees them
      const back = new THREE.Vector3(0, 0.3, 0.7).normalize();
      const right = new THREE.Vector3(1, 0, 0);
      const up = new THREE.Vector3().crossVectors(back, right);
      const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / FIT_MARGIN;
      // as near as every corner still shows, the ones towards the camera too
      let distance = 1;
      for (const x of [box.min.x, box.max.x])
        for (const y of [box.min.y, box.max.y])
          for (const z of [box.min.z, box.max.z]) {
            const p = new THREE.Vector3(x, y, z).sub(center);
            const beside = Math.max(Math.abs(p.dot(right)) / camera.aspect, Math.abs(p.dot(up)));
            distance = Math.max(distance, p.dot(back) + beside / tan);
          }
      controls.target.copy(center);
      camera.position.copy(center).addScaledVector(back, distance);
      controls.update();
    };
    const view = { scene, fit, fitted: false, moved: false };
    sceneRef.current = view;
    if (leftCamera?.stageId === stageId && leftCamera) {
      camera.position.copy(leftCamera.position);
      controls.target.copy(leftCamera.target);
      controls.update();
      view.fitted = true;
    }
    controls.addEventListener("start", () => (view.fitted = view.moved = true));

    const resize = () => {
      const { clientWidth: w, clientHeight: h } = container;
      if (!w || !h) return;
      renderer.setSize(w, h);
      composer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();

    const color = new THREE.Color();
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const leds = ledsRef.current;
      if (leds) {
        const { mesh, light, mixed } = leds;
        const distance = camera.position.distanceTo(controls.target);
        const pxSize =
          (2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) /
          renderer.domElement.height;
        leds.resize(Math.max(TUBE_RADIUS, (pxSize * MIN_TUBE_PX) / 2));
        for (let n = 0; n < leds.leds.length; n++) {
          const { deviceId, led } = leds.leds[n];
          const rgb = live.current.get(deviceId)?.rgb;
          const ledCount = stripLedCount(catalogsRef.current.get(deviceId));
          // a long strip's live view arrives downsampled: each frame pixel covers several LEDs
          const pixels = rgb ? rgb.length / 3 : 0;
          const p = pixels < ledCount ? Math.floor((led * pixels) / ledCount) : led;
          const r = rgb?.[p * 3] ?? 0;
          const g = rgb?.[p * 3 + 1] ?? 0;
          const b = rgb?.[p * 3 + 2] ?? 0;
          color.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace).toArray(light, n * 3);
        }
        mixInTube(light, leds.runs, mixed);
        for (let n = 0; n < leds.leds.length; n++)
          mesh.setColorAt(
            n,
            color
              .fromArray(mixed, n * 3)
              .multiplyScalar(HDR_BOOST)
              .add(LED_OFF)
          );
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
      controls.update();
      composer.render();
    };
    raf = requestAnimationFrame(tick);

    return () => {
      if (view.moved)
        leftCamera = {
          stageId: stageIdRef.current,
          position: camera.position.clone(),
          target: controls.target.clone()
        };
      cancelAnimationFrame(raf);
      observer.disconnect();
      controls.dispose();
      composer.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      sceneRef.current = null;
    };
  }, []);

  const catalogsRef = useRef(catalogs);
  catalogsRef.current = catalogs;

  // the tubes: rebuilt when the layout changes (not on every re-render); the camera fits the first one of each scene
  const layout = strips.map((s) => ({
    id: s.id,
    x: s.x,
    y: s.y,
    rotation: s.rotation,
    flip: s.flip,
    ledCount: stripLedCount(catalogs.get(s.id))
  }));
  /** Until its LED count has come, a strip is drawn at a default length. */
  const lengthsKnown = strips.length > 0 && strips.every((s) => catalogs.has(s.id));
  const layoutKey = JSON.stringify([layout, objects]);
  useEffect(() => {
    const view = sceneRef.current;
    if (!view) return;
    const leds = ledPositions3D(layout, objects);
    const mesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(TUBE_RADIUS, 24, 16),
      new THREE.MeshBasicMaterial({ toneMapped: false }),
      Math.max(1, leds.length)
    );
    mesh.count = leds.length;
    leds.forEach((_, n) => mesh.setColorAt(n, LED_OFF));
    let drawn = 0;
    const resize = (radius: number) => {
      if (Math.abs(radius - drawn) <= drawn * 0.05) return;
      drawn = radius;
      const scale = radius / TUBE_RADIUS;
      const m = new THREE.Matrix4().makeScale(scale, scale, scale);
      leds.forEach((l, n) => {
        // plan x/y become the floor's x/z
        m.setPosition(l.x / PX_PER_M, l.height / PX_PER_M, l.y / PX_PER_M);
        mesh.setMatrixAt(n, m);
      });
      mesh.instanceMatrix.needsUpdate = true;
    };
    resize(TUBE_RADIUS);
    mesh.computeBoundingSphere();
    view.scene.add(mesh);
    ledsRef.current = {
      mesh,
      leds,
      runs: tubeRuns(leds),
      light: new Float32Array(leds.length * 3),
      mixed: new Float32Array(leds.length * 3),
      resize
    };
    if (!view.fitted && leds.length) {
      view.fitted = lengthsKnown;
      view.fit(new THREE.Box3().setFromObject(mesh));
    }
    return () => {
      view.scene.remove(mesh);
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
      ledsRef.current = null;
    };
  }, [layoutKey]);

  // not on opening: a new scene is aimed at its strips anyway, or keeps the camera left
  const lastFit = useRef(fitCount);
  useEffect(() => {
    const view = sceneRef.current;
    const shown = ledsRef.current;
    if (fitCount === lastFit.current || !view || !shown) return;
    lastFit.current = fitCount;
    leftCamera = null;
    view.moved = false;
    // an empty stage: aimed at its first strip once that is added
    view.fitted = lengthsKnown;
    if (shown.leds.length) view.fit(new THREE.Box3().setFromObject(shown.mesh));
  }, [fitCount]);

  return <div ref={containerRef} className="absolute inset-0" />;
}

import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { ORB_SPEAK_EVENT } from '@/components/orbSignal';
import {
  SPIKE_COUNT,
  dropletVertexShader,
  dustFragmentShader,
  dustVertexShader,
  haloFragmentShader,
  haloVertexShader,
  orbVertexShader,
  surfaceFragmentShader,
} from '@/components/orbShaders';

/**
 * Full-page WebGL background: a liquid, iridescent "AI orb" that reshapes
 * itself as the visitor scrolls through the page sections.
 *
 *   0 orb      (home)        – liquid voice orb; ripples when the hero "speaks"
 *   1 ring     (about)       – the orb punches through into a torus
 *   2 crystal  (skills)      – a multi-faceted quartz crystal
 *   3 wave     (projects)    – a liquid ribbon rippling like a sound wave
 *   4 ferro    (experience)  – ferrofluid spikes that reach for the pointer
 *   5 orb      (contact)     – back to the calm orb, ready to talk
 *
 * The pointer pulls the liquid toward it, three droplets orbit the
 * sculpture, and a soft halo plus drifting dust give it depth.
 */

const SECTION_SHAPES: Array<[id: string, shape: number]> = [
  ['home', 0],
  ['about', 1],
  ['skills', 2],
  ['projects', 3],
  ['experience', 4],
  ['achievements', 4],
  ['contact', 5],
];
/** shape shown on pages without sections (project pages, 404) */
const PAGE_SHAPE = 0;

// per-shape presentation, indexed by shape
const TILT_X = [0, 1.0, 0.1, 0.38, 0.2, 0];
const TILT_Z = [0, 0.24, -0.14, -0.08, 0.1, 0];
const SPIN = [0.1, 0.22, 0.32, 0, 0.07, 0.1];
/** rough radius of each shape, so the pointer pull starts at its surface */
const RADIUS = [1.5, 1.55, 1.4, 0.8, 1.35, 1.5];
/** sideways nudge on wide screens: the long ribbon needs room to the left */
const SHIFT_X = [0, 0, 0, -1.2, 0, 0];
/** the ribbon (shape 3) reads best side-on, so it stops spinning and faces the viewer */
const RIBBON = 3;

const DROPLETS = [
  { radius: 2.15, speed: 0.32, incline: 0.45, node: 0.3, size: 0.12, phase: 0 },
  { radius: 2.45, speed: -0.24, incline: -0.6, node: 1.9, size: 0.075, phase: 2.1 },
  { radius: 2.3, speed: 0.19, incline: 0.2, node: 3.6, size: 0.15, phase: 4.2 },
];

const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const ORIGIN_2D = new THREE.Vector2(0, 0);

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);

/** value of a per-shape table at a fractional morph position */
function sampleTable(table: number[], morph: number) {
  const i = Math.min(Math.floor(morph), table.length - 2);
  const f = THREE.MathUtils.smoothstep(morph - i, 0, 1);
  return table[i] + (table[i + 1] - table[i]) * f;
}

/** (u, v) grid that the vertex shader turns into the sculpture */
function buildGrid(nu: number, nv: number) {
  const count = (nu + 1) * (nv + 1);
  const uv = new Float32Array(count * 2);
  for (let j = 0, k = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++, k++) {
      uv[k * 2] = i / nu;
      uv[k * 2 + 1] = j / nv;
    }
  }
  const index = new Uint32Array(nu * nv * 6);
  for (let j = 0, t = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++, t += 6) {
      const a = j * (nu + 1) + i;
      const b = a + 1;
      const c = a + nu + 1;
      const d = c + 1;
      // wound so the outside of every shape faces the camera
      index[t] = a;
      index[t + 1] = c;
      index[t + 2] = b;
      index[t + 3] = b;
      index[t + 4] = c;
      index[t + 5] = d;
    }
  }
  const geometry = new THREE.BufferGeometry();
  // positions come from the shader; three still expects the attribute
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return geometry;
}

function fibonacciSphere(n: number) {
  const golden = Math.PI * (3 - Math.sqrt(5));
  return Array.from({ length: n }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    return new THREE.Vector3(Math.cos(i * golden) * r, y, Math.sin(i * golden) * r);
  });
}

function supportsWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return Boolean(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

export function OrbScene() {
  const mountRef = useRef<HTMLDivElement>(null);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    if (!supportsWebGL()) {
      setFallback(true);
      return;
    }

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const isSmall = window.matchMedia('(max-width: 768px)').matches;
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const lite = isSmall || coarse;
    const pixelRatio = Math.min(window.devicePixelRatio, lite ? 1.5 : 2);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: pixelRatio < 2,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setFallback(true);
      return;
    }
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setClearColor(0x000000, 0);
    const canvas = renderer.domElement;
    mount.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 100);
    camera.position.set(0, 0, 7.5);

    const time = { value: 0 };
    const voice = { value: 0 };

    // ---- the sculpture -----------------------------------------------------
    const NU = lite ? 180 : 320;
    const NV = lite ? 90 : 162; // ≡ 2 (mod 4) keeps grid rows off the exact poles
    const orbUniforms = {
      uTime: time,
      uVoice: voice,
      uGlow: { value: 1 },
      uMorph: { value: 0 },
      uWobble: { value: 0.5 },
      uPull: { value: 0 },
      uPullPoint: { value: new THREE.Vector3(0, 0, 50) },
      uViewDir: { value: new THREE.Vector3(0, 0, 1) },
      uStep: { value: new THREE.Vector2(0.5 / NU, 0.5 / NV) },
      uSpikes: { value: fibonacciSphere(SPIKE_COUNT) },
      uSpikeRot: { value: new THREE.Matrix3() },
    };
    const orbGeometry = buildGrid(NU, NV);
    const orbMaterial = new THREE.ShaderMaterial({
      vertexShader: orbVertexShader,
      fragmentShader: surfaceFragmentShader,
      uniforms: orbUniforms,
      defines: { SPIKES: SPIKE_COUNT },
    });
    const orb = new THREE.Mesh(orbGeometry, orbMaterial);
    orb.frustumCulled = false; // the shader moves every vertex

    const rig = new THREE.Group(); // where the sculpture sits on screen
    const tilt = new THREE.Group(); // per-shape presentation + pointer parallax
    const spinner = new THREE.Group(); // slow continuous spin
    spinner.add(orb);
    tilt.add(spinner);
    rig.add(tilt);
    scene.add(rig);

    // ---- halo --------------------------------------------------------------
    const haloUniforms = { uSize: { value: 3.4 }, uIntensity: { value: 0.6 }, uTime: time };
    const haloGeometry = new THREE.PlaneGeometry(2, 2);
    const haloMaterial = new THREE.ShaderMaterial({
      vertexShader: haloVertexShader,
      fragmentShader: haloFragmentShader,
      uniforms: haloUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const halo = new THREE.Mesh(haloGeometry, haloMaterial);
    halo.frustumCulled = false;
    rig.add(halo);

    // ---- orbiting droplets -------------------------------------------------
    const dropletGeometry = new THREE.SphereGeometry(1, lite ? 24 : 40, lite ? 16 : 28);
    const droplets = DROPLETS.map((cfg, i) => {
      const material = new THREE.ShaderMaterial({
        vertexShader: dropletVertexShader,
        fragmentShader: surfaceFragmentShader,
        uniforms: { uTime: time, uVoice: voice, uGlow: { value: 0.6 }, uSeed: { value: i * 1.7 + 0.4 } },
      });
      const mesh = new THREE.Mesh(dropletGeometry, material);
      mesh.scale.setScalar(cfg.size);
      rig.add(mesh);
      return { mesh, material, cfg };
    });

    // ---- drifting dust -----------------------------------------------------
    const DUST = lite ? 260 : 600;
    const dustPos = new Float32Array(DUST * 3);
    for (let i = 0; i < DUST; i++) {
      dustPos[i * 3] = THREE.MathUtils.randFloat(-13, 13);
      dustPos[i * 3 + 1] = THREE.MathUtils.randFloat(-9, 9);
      dustPos[i * 3 + 2] = THREE.MathUtils.randFloat(-12, 1.5);
    }
    const dustRand = new Float32Array(DUST * 4);
    for (let i = 0; i < dustRand.length; i++) dustRand[i] = Math.random();
    const dustGeometry = new THREE.BufferGeometry();
    dustGeometry.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
    dustGeometry.setAttribute('aRand', new THREE.BufferAttribute(dustRand, 4));
    const dustUniforms = { uTime: time, uScroll: { value: 0 }, uPixelRatio: { value: pixelRatio } };
    const dustMaterial = new THREE.ShaderMaterial({
      vertexShader: dustVertexShader,
      fragmentShader: dustFragmentShader,
      uniforms: dustUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const dust = new THREE.Points(dustGeometry, dustMaterial);
    dust.frustumCulled = false;
    scene.add(dust);

    // ---- scroll → shape mapping -------------------------------------------
    let sections: Array<{ top: number; height: number; shape: number }> = [];
    const measure = () => {
      sections = SECTION_SHAPES.flatMap(([id, shape]) => {
        const el = document.getElementById(id);
        if (!el) return [];
        const rect = el.getBoundingClientRect();
        return [{ top: rect.top + window.scrollY, height: rect.height, shape }];
      });
    };
    const targetMorph = () => {
      if (sections.length === 0) return PAGE_SHAPE;
      const marker = window.scrollY + window.innerHeight * 0.5;
      let idx = 0;
      for (let i = 0; i < sections.length; i++) if (sections[i].top <= marker) idx = i;
      const cur = sections[idx];
      const next = sections[idx + 1];
      if (!next) return cur.shape;
      const frac = (marker - cur.top) / cur.height;
      const t = THREE.MathUtils.smoothstep(frac, 0.6, 1.0);
      return cur.shape + (next.shape - cur.shape) * t;
    };

    // ---- input -------------------------------------------------------------
    const pointer = new THREE.Vector2(9, 9); // NDC; 9 means "no pointer"
    const parallax = new THREE.Vector2(0, 0);
    const onPointerMove = (e: PointerEvent) => {
      pointer.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
    };
    const onPointerLeave = () => pointer.set(9, 9);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('pointerleave', onPointerLeave);
    if (coarse) {
      // a touch that turns into a scroll ends with pointercancel, not pointerup
      window.addEventListener('pointerup', onPointerLeave, { passive: true });
      window.addEventListener('pointercancel', onPointerLeave, { passive: true });
    }

    const clock = new THREE.Clock();
    let speakAt = -100;
    const onSpeak = () => {
      speakAt = clock.elapsedTime;
    };
    window.addEventListener(ORB_SPEAK_EVENT, onSpeak);

    const onResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      measure();
    };
    window.addEventListener('resize', onResize);
    const ro = new ResizeObserver(() => measure());
    ro.observe(document.body);
    measure();
    // route changes swap the sections without resizing the window
    const remeasure = window.setInterval(measure, 700);

    // ---- loop --------------------------------------------------------------
    let morph = targetMorph();
    let wobble = 0.5;
    let spin = 0;
    let pull = 0;
    let opacity = -1;
    const pullPos = new THREE.Vector3(0, 0, 50);
    const pullVel = new THREE.Vector3();
    const pullGoal = new THREE.Vector3(0, 0, 50);
    const rayDir = new THREE.Vector3();
    const tmp = new THREE.Vector3();
    const spikeAxis = new THREE.Vector3(0.3, 1, 0.2).normalize();
    const spikeRot = new THREE.Matrix4();
    let raf = 0;
    let running = true;

    const frame = () => {
      if (!running) return;
      const dt = Math.min(clock.getDelta(), 0.05);
      const t = clock.elapsedTime;
      if (!reduceMotion) time.value = t;

      // morph toward the section in view; the liquid sloshes harder when moving fast
      const prev = morph;
      morph += (targetMorph() - morph) * (reduceMotion ? 1 : 1 - Math.pow(0.02, dt));
      const speed = Math.abs(morph - prev) / Math.max(dt, 1e-3);
      wobble += (Math.min(0.5 + speed * 0.8, 2) - wobble) * (1 - Math.pow(0.1, dt));
      orbUniforms.uMorph.value = morph;
      orbUniforms.uWobble.value = wobble;

      // voice envelope: rises over ~0.3 s, fades over ~1.5 s
      const vx = (t - speakAt) / 0.28;
      voice.value = reduceMotion || vx <= 0 ? 0 : vx * Math.exp(1 - vx);

      // composition: beside the hero text on desktop, above it on phones
      const w = window.innerWidth;
      const wide = w >= 1024;
      const onPage = sections.length === 0;
      const heroW = onPage ? 0 : clamp01(1 - morph);
      const contactW = onPage ? 0 : clamp01(morph - 4);
      const midW = 1 - heroW - contactW;
      let x: number;
      let y: number;
      let scale: number;
      let alpha: number;
      if (onPage) {
        x = wide ? 3.1 : 1.15;
        y = wide ? -0.2 : 0.4;
        scale = wide ? 1.1 : 0.85;
        alpha = wide ? 0.32 : 0.26;
      } else if (wide) {
        const fit = THREE.MathUtils.clamp(0.62 + (w / window.innerHeight - 1.2) * 0.75, 0.72, 1);
        x = heroW * 2.15 + midW * 2.75 + contactW * 2.45 + sampleTable(SHIFT_X, morph);
        y = 0;
        scale = fit * (heroW + midW * 1.05 + contactW * 0.95);
        alpha = heroW + midW * 0.55 + contactW * 0.7;
      } else {
        // phones: above the headline in the hero, then peeking in from the right behind the text
        x = midW * 1.15 + contactW * 0.8;
        y = heroW * 1.75 + contactW * 0.5;
        scale = heroW * 0.68 + midW * 0.85 + contactW * 0.75;
        alpha = heroW * 0.95 + midW * 0.26 + contactW * 0.32;
      }
      rig.position.set(x, y, 0);
      rig.scale.setScalar(scale);
      if (Math.abs(alpha - opacity) > 0.004) {
        opacity = alpha;
        canvas.style.opacity = alpha.toFixed(3);
      }

      // presentation: per-shape tilt and spin, plus a little pointer parallax
      const hasPointer = pointer.x < 5;
      parallax.lerp(hasPointer ? pointer : ORIGIN_2D, 1 - Math.pow(0.05, dt));
      const ribbonW = clamp01(1 - Math.abs(morph - RIBBON));
      if (!reduceMotion) spin += dt * sampleTable(SPIN, morph);
      // settle on the nearest half turn so the ribbon is seen side-on, then let it sway
      spin += (Math.round(spin / Math.PI) * Math.PI - spin) * ribbonW * (1 - Math.pow(0.1, dt));
      spinner.rotation.y = spin + Math.sin(time.value * 0.35) * 0.22 * ribbonW;
      tilt.rotation.set(sampleTable(TILT_X, morph) - parallax.y * 0.22, parallax.x * 0.3, sampleTable(TILT_Z, morph));
      scene.updateMatrixWorld();

      // pointer pull: a springy point just in front of the surface under the pointer
      if (hasPointer) {
        rayDir.set(pointer.x, pointer.y, 0.5).unproject(camera).sub(camera.position).normalize();
        tmp.copy(rig.position).sub(camera.position);
        pullGoal.copy(camera.position).addScaledVector(rayDir, tmp.dot(rayDir));
        const rho = pullGoal.distanceTo(rig.position);
        const radius = sampleTable(RADIUS, morph) * scale;
        const front = Math.sqrt(Math.max(radius * radius - rho * rho, 0));
        pullGoal.addScaledVector(rayDir, -(front + 0.35 * scale));
        if (pull < 0.01) {
          pullPos.copy(pullGoal);
          pullVel.set(0, 0, 0);
        }
      }
      pull += ((hasPointer ? 1 : 0) - pull) * (1 - Math.pow(0.08, dt));
      if (reduceMotion) {
        pullPos.copy(pullGoal);
      } else {
        // damped spring, so the bulge lags behind and wobbles like a liquid
        tmp.copy(pullGoal).sub(pullPos).multiplyScalar(90).addScaledVector(pullVel, -13);
        pullVel.addScaledVector(tmp, dt);
        pullPos.addScaledVector(pullVel, dt);
      }
      orbUniforms.uPull.value = pull;
      orb.worldToLocal(orbUniforms.uPullPoint.value.copy(pullPos));
      orb.worldToLocal(orbUniforms.uViewDir.value.copy(camera.position)).normalize();
      orbUniforms.uSpikeRot.value.setFromMatrix4(spikeRot.makeRotationAxis(spikeAxis, time.value * 0.06));

      haloUniforms.uSize.value = 3.4 * scale;
      haloUniforms.uIntensity.value = (0.5 + 0.35 * voice.value) * (onPage ? 0.6 : 0.55 + 0.45 * heroW);

      for (const d of droplets) {
        const a = d.cfg.phase + time.value * d.cfg.speed;
        d.mesh.position
          .set(Math.cos(a) * d.cfg.radius, 0, Math.sin(a) * d.cfg.radius)
          .applyAxisAngle(X_AXIS, d.cfg.incline)
          .applyAxisAngle(Y_AXIS, d.cfg.node);
      }

      dustUniforms.uScroll.value = window.scrollY * 0.0015;

      renderer.render(scene, camera);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    const onVisibility = () => {
      if (document.hidden) {
        running = false;
        cancelAnimationFrame(raf);
      } else if (!running) {
        running = true;
        clock.getDelta();
        raf = requestAnimationFrame(frame);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      running = false;
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('pointerup', onPointerLeave);
      window.removeEventListener('pointercancel', onPointerLeave);
      window.removeEventListener(ORB_SPEAK_EVENT, onSpeak);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      ro.disconnect();
      window.clearInterval(remeasure);
      orbGeometry.dispose();
      orbMaterial.dispose();
      haloGeometry.dispose();
      haloMaterial.dispose();
      dropletGeometry.dispose();
      droplets.forEach((d) => d.material.dispose());
      dustGeometry.dispose();
      dustMaterial.dispose();
      renderer.dispose();
      canvas.remove();
    };
  }, []);

  return (
    <div ref={mountRef} aria-hidden="true" className="pointer-events-none fixed inset-0 z-0">
      {fallback ? <div className="orb-fallback" /> : null}
    </div>
  );
}

/**
 * GLSL for the liquid orb background (see OrbScene.tsx).
 *
 * The sculpture is a single (u, v) grid. The vertex shader turns each grid
 * point into a position on one of six shapes, blends the two shapes either
 * side of `uMorph`, adds liquid motion and the pointer's pull, then takes the
 * normal from finite differences of that final surface.
 *
 * Every shape uses the same tube-style layout around the y axis:
 *   theta = 2π·u  (around the axis)    phi = 2π·v  (around the tube)
 *   o = cos(phi)·D(theta) + sin(phi)·Y (the "outward" direction)
 * The orb is that tube with a ring radius of zero, which covers the sphere
 * twice: the second pass is wound inside-out and culled. That shared layout
 * is what lets the orb open smoothly into a ring and close back again.
 */

export const SPIKE_COUNT = 40;

const NOISE = /* glsl */ `
  // 3D simplex noise: Ashima Arts / Stefan Gustavson (MIT)
  vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
  vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

  float snoise(vec3 v) {
    const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
    const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
    vec3 i = floor(v + dot(v, C.yyy));
    vec3 x0 = v - i + dot(i, C.xxx);
    vec3 g = step(x0.yzx, x0.xyz);
    vec3 l = 1.0 - g;
    vec3 i1 = min(g.xyz, l.zxy);
    vec3 i2 = max(g.xyz, l.zxy);
    vec3 x1 = x0 - i1 + C.xxx;
    vec3 x2 = x0 - i2 + C.yyy;
    vec3 x3 = x0 - D.yyy;
    i = mod289(i);
    vec4 p = permute(permute(permute(
              i.z + vec4(0.0, i1.z, i2.z, 1.0))
            + i.y + vec4(0.0, i1.y, i2.y, 1.0))
            + i.x + vec4(0.0, i1.x, i2.x, 1.0));
    float n_ = 0.142857142857;
    vec3 ns = n_ * D.wyz - D.xzx;
    vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
    vec4 x_ = floor(j * ns.z);
    vec4 y_ = floor(j - 7.0 * x_);
    vec4 x = x_ * ns.x + ns.yyyy;
    vec4 y = y_ * ns.x + ns.yyyy;
    vec4 h = 1.0 - abs(x) - abs(y);
    vec4 b0 = vec4(x.xy, y.xy);
    vec4 b1 = vec4(x.zw, y.zw);
    vec4 s0 = floor(b0) * 2.0 + 1.0;
    vec4 s1 = floor(b1) * 2.0 + 1.0;
    vec4 sh = -step(h, vec4(0.0));
    vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
    vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
    vec3 p0 = vec3(a0.xy, h.x);
    vec3 p1 = vec3(a0.zw, h.y);
    vec3 p2 = vec3(a1.xy, h.z);
    vec3 p3 = vec3(a1.zw, h.w);
    vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
    p0 *= norm.x;
    p1 *= norm.y;
    p2 *= norm.z;
    p3 *= norm.w;
    vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
    m = m * m;
    return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
  }
`;

export const orbVertexShader = /* glsl */ `
  uniform float uTime;
  uniform float uMorph;
  uniform float uVoice;
  uniform float uWobble;
  uniform float uPull;
  uniform vec3 uPullPoint;
  uniform vec3 uViewDir;
  uniform vec2 uStep;
  uniform vec3 uSpikes[SPIKES];
  uniform mat3 uSpikeRot;

  varying vec3 vNormal;
  varying vec3 vWorldPos;
  varying vec3 vLocal;
  varying float vDisp;
  varying float vFacet;

  #define TAU 6.283185307179586
  #define PI 3.141592653589793

  ${NOISE}

  // support function of a regular hexagon (apothem 1) in the xz plane
  float hexSupport(vec2 q) {
    q = abs(q);
    return max(q.y, dot(q, vec2(0.8660254, 0.5)));
  }

  // Position of grid point uv on shape id. Also returns:
  //   o    – direction the liquid noise pushes along (roughly outward)
  //   k    – (liquid noise, pointer pull, voice, facets) for this shape
  //   side – how far the undeformed point sits from the y axis toward D.
  //          Negative means it lies past the axis: the orb's second, culled
  //          covering, or the hidden inner lobe while the orb opens into a ring.
  vec3 shapePos(int id, vec2 uv, out vec3 o, out vec4 k, out float side) {
    float th = TAU * uv.x;
    float ph = TAU * uv.y;
    vec3 D = vec3(cos(th), 0.0, sin(th));
    float cp = cos(ph);
    o = cp * D + vec3(0.0, sin(ph), 0.0);

    if (id == 1) {
      // ring: the orb punched through into a torus
      k = vec4(0.6, 0.9, 0.0, 0.0);
      side = 1.18 + 0.47 * cp;
      return 1.18 * D + 0.47 * o;
    }
    if (id == 2) {
      // crystal: hexagonal prism with pyramid caps, cut from the sphere radially
      k = vec4(0.0, 0.3, 0.0, 1.0);
      float hx = hexSupport(o.xz);
      float rho = 1.0 / max(hx / 0.86, hx * 0.5 / 0.86 + abs(o.y) / 1.62);
      side = rho * cp;
      return rho * o;
    }
    if (id == 3) {
      // wave: a long liquid ribbon that ripples like a sound wave and twists as it flows
      k = vec4(0.15, 0.8, 0.0, 0.0);
      const vec3 E = vec3(2.3, 0.2, 0.6);
      vec3 e = E * o;
      side = cp * (E.x * D.x * D.x + E.z * D.z * D.z);
      o = normalize(o / E);
      float calm = smoothstep(2.3, 0.5, abs(e.x));
      float tw = 0.5 * sin(e.x * 0.8 - uTime * 0.7);
      float c = cos(tw);
      float s = sin(tw);
      e.yz = vec2(c * e.y - s * e.z, s * e.y + c * e.z);
      e.y += (0.36 * sin(e.x * 2.4 - uTime * 2.4) + 0.08 * sin(e.x * 5.7 + uTime * 3.1)) * mix(0.35, 1.0, calm);
      return e;
    }
    if (id == 4) {
      // ferrofluid: spikes that stretch toward the pointer like a magnet
      k = vec4(0.15, 0.45, 0.0, 0.0);
      vec3 q = uSpikeRot * o;
      float s = -1.0;
      for (int i = 0; i < SPIKES; i++) s = max(s, dot(q, uSpikes[i]));
      float spike = pow(max(1.0 - acos(clamp(s, -1.0, 1.0)) / 0.3, 0.0), 2.0);
      vec3 toPull = uPullPoint - 1.2 * o;
      float magnet = uPull * exp(-dot(toPull, toPull) * 0.9);
      float r = 1.2 + 0.55 * spike * (1.0 + 1.3 * magnet);
      side = r * cp;
      return r * o;
    }
    // 0 and 5: the liquid orb
    k = vec4(1.0, 1.0, 1.0, 0.0);
    side = 1.5 * cp;
    return 1.5 * o;
  }

  vec3 surface(vec2 uv, out float side, out float disp, out float facet) {
    float m = clamp(uMorph, 0.0, 5.0);
    float fi = min(floor(m), 4.0);
    float f = m - fi;
    f = f * f * (3.0 - 2.0 * f);

    vec3 oa;
    vec4 ka;
    vec3 p = shapePos(int(fi), uv, oa, ka, side);
    vec3 o = oa;
    vec4 k = ka;
    if (f > 0.0005) {
      vec3 ob;
      vec4 kb;
      float sideB;
      vec3 pb = shapePos(int(fi) + 1, uv, ob, kb, sideB);
      p = mix(p, pb, f);
      o = mix(oa, ob, f);
      float ol = length(o);
      o = ol > 1e-4 ? o / ol : oa;
      k = mix(ka, kb, f);
      side = mix(side, sideB, f);
    }

    // slow liquid flow + finer surface ripples; extra slosh mid-morph
    float flow = snoise(p * 0.7 + vec3(0.0, uTime * 0.14, uTime * 0.08)) * 0.085
               + snoise(p * 1.9 + vec3(uTime * 0.25, 0.0, -uTime * 0.18)) * 0.016;
    float amp = k.x + sin(PI * f) * uWobble * 1.8;

    // "speaking": rings travel outward from the point facing the viewer
    float c = dot(normalize(p), uViewDir);
    float voice = uVoice * k.z;
    float ripple = sin(c * 15.0 + uTime * 8.0) * smoothstep(-0.1, 0.85, c) * 0.065 + 0.055;

    float d = flow * amp + voice * ripple;
    p += o * d;

    // magnetic pull toward the pointer
    vec3 toM = uPullPoint - p;
    p += toM * (uPull * k.y * 0.55 * exp(-dot(toM, toM) * 1.5));

    disp = d;
    facet = k.w;
    return p;
  }

  void main() {
    float side;
    float disp;
    float facet;
    vec3 p = surface(uv, side, disp, facet);

    float s2;
    float d2;
    float f2;
    vec3 pu = surface(uv + vec2(uStep.x, 0.0), s2, d2, f2);
    vec3 pv = surface(uv + vec2(0.0, uStep.y), s2, d2, f2);
    // The grid is wound so the visible side faces against du × dv, except on
    // the inside-out covering past the axis. Fixing the sign this way keeps
    // the orb's poles (where the two coverings meet) shaded correctly.
    vec3 n = cross(pu - p, pv - p);
    float nl = length(n);
    n = nl > 1e-12 ? n / nl : normalize(p);
    if (side >= 0.0) n = -n;

    vec4 wp = modelMatrix * vec4(p, 1.0);
    vWorldPos = wp.xyz;
    vNormal = normalize(mat3(modelMatrix) * n);
    vLocal = p;
    vDisp = disp;
    vFacet = facet;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

/** Small liquid droplets that orbit the main sculpture. */
export const dropletVertexShader = /* glsl */ `
  uniform float uTime;
  uniform float uSeed;

  varying vec3 vNormal;
  varying vec3 vWorldPos;
  varying vec3 vLocal;
  varying float vDisp;
  varying float vFacet;

  void main() {
    float w = sin(uTime * 2.3 + uSeed * 7.0 + position.y * 3.0) * 0.05
            + sin(uTime * 1.7 + uSeed * 3.0 + position.x * 2.5) * 0.04;
    vec3 p = position * (1.0 + w);
    vec4 wp = modelMatrix * vec4(p, 1.0);
    vWorldPos = wp.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    vLocal = p * 2.0 + uSeed;
    vDisp = w;
    vFacet = 0.0;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

/**
 * Shared surface shading: liquid chrome reflecting a procedural studio,
 * with thin-film iridescence in the brand colours (indigo, cyan, violet,
 * fuchsia), a coloured rim and a faint inner glow that brightens with voice.
 */
export const surfaceFragmentShader = /* glsl */ `
  uniform float uTime;
  uniform float uVoice;
  uniform float uGlow;

  varying vec3 vNormal;
  varying vec3 vWorldPos;
  varying vec3 vLocal;
  varying float vDisp;
  varying float vFacet;

  // brand colours, linear space
  const vec3 INDIGO = vec3(0.125, 0.133, 0.879);
  const vec3 CYAN = vec3(0.016, 0.651, 0.855);
  const vec3 VIOLET = vec3(0.258, 0.107, 0.922);
  const vec3 FUCHSIA = vec3(0.807, 0.191, 0.947);

  vec3 palette(float x) {
    x = fract(x) * 4.0;
    vec3 c = mix(INDIGO, CYAN, smoothstep(0.0, 1.0, x));
    c = mix(c, VIOLET, smoothstep(1.0, 2.0, x));
    c = mix(c, FUCHSIA, smoothstep(2.0, 3.0, x));
    return mix(c, INDIGO, smoothstep(3.0, 4.0, x));
  }

  // soft rectangular light panel seen in direction dir
  float panel(vec3 r, vec3 dir, vec2 size, float soft) {
    vec3 right = normalize(cross(dir, vec3(0.0, 1.0, 0.0)));
    vec3 up = cross(right, dir);
    float z = dot(r, dir);
    vec2 q = vec2(dot(r, right), dot(r, up)) / max(z, 1e-3);
    vec2 d = abs(q) - size;
    float sd = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
    return (1.0 - smoothstep(-soft, soft, sd)) * step(0.0, z);
  }

  // a dark photo studio: key panel, overhead softbox, a tall strip light,
  // a faint horizon and coloured rim lights behind the subject
  vec3 studio(vec3 r) {
    float y = r.y;
    vec3 col = mix(vec3(0.006, 0.007, 0.018), vec3(0.016, 0.019, 0.052), smoothstep(0.0, 1.0, y));
    col = mix(vec3(0.011, 0.011, 0.02), col, smoothstep(-0.12, 0.04, y));
    col += vec3(0.30, 0.36, 0.80) * exp(-y * y * 140.0) * 0.4;
    col += vec3(1.0, 0.98, 0.95) * 5.0 * panel(r, normalize(vec3(-0.5, 0.55, 0.65)), vec2(0.48, 0.26), 0.11);
    col += vec3(0.85, 0.9, 1.0) * 1.6 * panel(r, normalize(vec3(0.15, 1.0, 0.1)), vec2(0.7, 0.45), 0.14);
    col += vec3(0.8, 0.88, 1.0) * 2.2 * panel(r, normalize(vec3(0.92, 0.02, 0.38)), vec2(0.075, 0.9), 0.05);
    col += CYAN * 3.0 * pow(max(dot(r, normalize(vec3(-1.0, 0.25, -0.4))), 0.0), 8.0);
    col += FUCHSIA * 2.6 * pow(max(dot(r, normalize(vec3(1.0, -0.2, -0.4))), 0.0), 8.0);
    col += VIOLET * 0.35 * pow(max(-y, 0.0), 3.0);
    return col;
  }

  vec3 aces(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  }

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  void main() {
    vec3 N = normalize(vNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float ndv = dot(N, V);
    // interpolated normals can tip past the silhouette: bend them back
    if (ndv < 0.02) {
      N = normalize(N + V * (0.02 - ndv));
      ndv = dot(N, V);
    }
    ndv = clamp(ndv, 0.0, 1.0);
    vec3 R = reflect(-V, N);
    float fres = pow(1.0 - ndv, 5.0);

    // thin-film iridescence: hue follows view angle, surface flow and time
    float film = (1.0 - ndv) * 1.1 + vDisp * 2.0 + dot(vLocal, vec3(0.07, 0.1, -0.05))
               + uTime * 0.03 + vFacet * dot(R, vec3(0.6, 0.9, 0.3)) * 0.8;
    vec3 irid = palette(film);

    // tinted metal: Schlick fresnel with an iridescent base reflectance
    vec3 F0 = mix(vec3(0.5), irid, 0.6);
    vec3 col = studio(R) * (F0 + (1.0 - F0) * fres);
    // gems also catch light from inside
    col += studio(vec3(-R.x, R.y, -R.z)) * palette(film + 0.5) * 0.35 * vFacet;
    // coloured rim, and a faint inner energy that brightens while the orb "speaks"
    col += irid * pow(1.0 - ndv, 4.0) * 0.55;
    col += palette(film + 0.35) * pow(ndv, 3.0) * (0.02 + 0.22 * uVoice) * uGlow;

    col = aces(col);
    col = pow(col, vec3(1.0 / 2.2));
    col += (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
    gl_FragColor = vec4(col, 1.0);
  }
`;

/** Soft halo behind the sculpture (camera-facing quad, additive). */
export const haloVertexShader = /* glsl */ `
  uniform float uSize;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    mv.xy += position.xy * uSize;
    mv.z -= 1.6;
    gl_Position = projectionMatrix * mv;
  }
`;

export const haloFragmentShader = /* glsl */ `
  uniform float uIntensity;
  uniform float uTime;
  varying vec2 vUv;

  void main() {
    vec2 q = vUv - 0.5;
    float d = length(q) * 2.0;
    float a = exp(-d * d * 4.0) * (1.0 - smoothstep(0.75, 1.0, d));
    float ang = atan(q.y, q.x);
    vec3 indigo = vec3(0.39, 0.40, 0.95);
    vec3 cyan = vec3(0.13, 0.83, 0.93);
    vec3 pink = vec3(0.91, 0.47, 0.98);
    vec3 col = mix(indigo, cyan, 0.5 + 0.5 * sin(ang + uTime * 0.2));
    col = mix(col, pink, 0.3 + 0.3 * sin(ang * 2.0 - uTime * 0.15));
    gl_FragColor = vec4(col, a * uIntensity);
  }
`;

/** Drifting dust for depth. */
export const dustVertexShader = /* glsl */ `
  attribute vec4 aRand;
  uniform float uTime;
  uniform float uScroll;
  uniform float uPixelRatio;
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    vec3 p = position;
    p.y = mod(p.y + uScroll + 9.0, 18.0) - 9.0;
    p.x += sin(uTime * 0.1 + aRand.x * 6.2831) * 0.3;
    p.y += cos(uTime * 0.13 + aRand.y * 6.2831) * 0.2;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = (1.5 + aRand.z * 3.0) * uPixelRatio * (6.0 / -mv.z);
    vAlpha = (0.25 + 0.5 * aRand.w) * (0.6 + 0.4 * sin(uTime * (0.5 + aRand.x) + aRand.y * 20.0));
    vColor = mix(vec3(0.55, 0.58, 1.0), vec3(0.6, 0.95, 1.0), aRand.y);
  }
`;

export const dustFragmentShader = /* glsl */ `
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, 0.0, d);
    gl_FragColor = vec4(vColor, a * a * vAlpha);
  }
`;

// Claele avatar: a hollow, ear-less head that talks.
// Two looks:
//  - 'ghost' (default): the head is a dense cloud of pale points sampled over its
//    surface, a quiet, low-contrast hologram. The points follow the mouth shapes.
//  - 'matrix': a glossy green hologram surface with falling code.
// Light comes from inside the head through the empty eye sockets and the mouth.
// The mouth follows ElevenLabs speech: per-character timings when the agent
// sends them, the live output volume and spectrum otherwise.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { VisemeTrack, MORPHS } from './visemes.js';

const GREEN = new THREE.Color(0.32, 1.0, 0.62);
const clamp01 = (x) => Math.min(1, Math.max(0, x));

// ---------- glyph atlas (8x8 cells) for the falling code ----------
function glyphAtlas() {
  const N = 8, S = 64, c = document.createElement('canvas');
  c.width = c.height = N * S;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `600 ${S * 0.72}px "SF Mono", Menlo, Consolas, "Courier New", monospace`;
  const set = '0123456789ZXCVBNMLKJHGFDSAQWERTYUIOP=+*<>:|¦¬ç∑ΔΞΠΣΦΨΩλμξ#%&$@'.split('');
  for (let i = 0; i < N * N; i++) {
    const x = (i % N) * S + S / 2, y = Math.floor(i / N) * S + S / 2;
    g.save(); g.translate(x, y); if (i % 3 === 0) g.scale(-1, 1); // mirrored, like the films' code
    g.fillText(set[i % set.length], 0, 2); g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.anisotropy = 4;
  return t;
}

// ---------- remove the ears: press them into the skull, then smooth ----------
// Works in a normalized space derived from the head's bounding box.
function sculptHead(src) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', src.attributes.position.clone());
  geo.setIndex(src.index.clone());
  geo.morphAttributes.position = src.morphAttributes.position.map((a) => a.clone());
  geo.morphTargetsRelative = src.morphTargetsRelative;
  const g = mergeVertices(geo, 1e-3);
  const pos = g.attributes.position, idx = g.index;
  // base-mesh bounds only (three's computeBoundingBox also counts the morph targets)
  const bb = new THREE.Box3().setFromBufferAttribute(pos);
  // model-space box of the original FaceCap head (x, y, z)
  const W0 = [-1.149, -1.455, -1.851], W1 = [1.1577, 1.8723, 1.1693];
  // raw Y runs downwards in this file (the node transform flips it), so Y is mirrored here
  const FLIP = [false, true, false];
  const frac = (q, k) => { const f = (q - bb.min.getComponent(k)) / (bb.max.getComponent(k) - bb.min.getComponent(k)); return FLIP[k] ? 1 - f : f; };
  const to = (q, k) => W0[k] + frac(q, k) * (W1[k] - W0[k]);
  const from = (w, k) => { let f = (w - W0[k]) / (W1[k] - W0[k]); if (FLIP[k]) f = 1 - f; return bb.min.getComponent(k) + f * (bb.max.getComponent(k) - bb.min.getComponent(k)); };
  const RX = 0.95, YC = 0.25, RY = 1.55, ZC = -0.35, RZ = 1.45;
  const wgt = new Float32Array(pos.count);
  const ramp = (a, b, x) => clamp01((x - a) / (b - a));
  for (let i = 0; i < pos.count; i++) {
    const x = to(pos.getX(i), 0), y = to(pos.getY(i), 1), z = to(pos.getZ(i), 2);
    const w = ramp(0.55, 0.72, Math.abs(x)) * ramp(0.6, 0.35, z) * ramp(-1.1, -0.8, z) * ramp(-1.1, -0.85, y) * ramp(0.95, 0.7, y);
    if (w <= 0) continue;
    wgt[i] = w;
    const lim = RX * Math.sqrt(Math.max(0.05, 1 - ((y - YC) / RY) ** 2 - ((z - ZC) / RZ) ** 2));
    if (Math.abs(x) > lim) pos.setX(i, from(Math.sign(x) * (lim + (Math.abs(x) - lim) * (1 - w)), 0));
  }
  const nb = Array.from({ length: pos.count }, () => []);
  for (let i = 0; i < idx.count; i += 3) {
    const a = idx.getX(i), b = idx.getX(i + 1), c = idx.getX(i + 2);
    nb[a].push(b, c); nb[b].push(a, c); nb[c].push(a, b);
  }
  const arr = pos.array;
  for (let it = 0; it < 20; it++) for (const lam of [0.5, -0.52]) {
    const tmp = Float32Array.from(arr);
    for (let i = 0; i < pos.count; i++) {
      if (!wgt[i]) continue;
      let sx = 0, sy = 0, sz = 0; const n = nb[i].length;
      for (const j of nb[i]) { sx += arr[j * 3]; sy += arr[j * 3 + 1]; sz += arr[j * 3 + 2]; }
      const L = lam * wgt[i];
      tmp[i * 3] += L * (sx / n - arr[i * 3]); tmp[i * 3 + 1] += L * (sy / n - arr[i * 3 + 1]); tmp[i * 3 + 2] += L * (sz / n - arr[i * 3 + 2]);
    }
    arr.set(tmp);
  }
  g.computeVertexNormals();
  g.setAttribute('ear', new THREE.BufferAttribute(wgt, 1));
  // mark the mouth cavity (everything behind the lips) so it can glow like the eyes
  const inMouth = (x, y) => Math.abs(x) < 0.3 && y > -0.7 && y < -0.25;
  let lipZ = -Infinity;
  for (let i = 0; i < pos.count; i++) { const x = to(pos.getX(i), 0), y = to(pos.getY(i), 1); if (inMouth(x, y)) lipZ = Math.max(lipZ, to(pos.getZ(i), 2)); }
  const cav = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const x = to(pos.getX(i), 0), y = to(pos.getY(i), 1), z = to(pos.getZ(i), 2);
    if (inMouth(x, y) && z > lipZ - 0.9) cav[i] = clamp01((lipZ - 0.06 - z) / 0.06);
  }
  g.setAttribute('cavity', new THREE.BufferAttribute(cav, 1));
  g.userData.baseBox = new THREE.Box3().setFromBufferAttribute(pos);
  return g;
}

// ---------- hologram surface ----------
function hologramMaterial(uniforms) {
  const m = new THREE.MeshStandardMaterial({ color: 0x0c2418, roughness: 0.12, metalness: 0.85 });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = 'varying vec3 vP; varying float vCav; attribute float cavity;\nuniform vec3 uCenter; uniform float uScale;\n' + sh.vertexShader.replace(
      '#include <project_vertex>', '#include <project_vertex>\n vP = (transformed - uCenter) * uScale; vCav = cavity;');
    sh.fragmentShader = `
      varying vec3 vP; varying float vCav;
      uniform vec3 uInner;
      uniform float uTime, uGlow, uRain, uSpeak, uRainAmt;
      uniform vec3 uColor;
      uniform sampler2D uGlyphs;
      float h11(float x){ return fract(sin(x*127.1)*43758.5453); }
      float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
    ` + sh.fragmentShader.replace('#include <opaque_fragment>', `
      vec3 V = normalize(vViewPosition);
      float fr = pow(1.0 - abs(dot(V, normal)), 2.4);
      // falling code wrapped around the head
      // planar projection from the front: columns fall straight down, as on a screen
      vec2 gc = vec2(vP.x * 13.0, vP.y * 10.0);
      vec2 cell = floor(gc); vec2 f = fract(gc);
      float hc = h11(cell.x);
      float spd = (0.55 + hc * 1.1) * uRain;
      float ph = fract(-cell.y * 0.021 + uTime * spd * 0.16 + hc * 9.0);
      float trail = pow(ph, 7.0);
      float lead = smoothstep(0.965, 1.0, ph);
      float gi = floor(h21(cell + floor(uTime * (1.5 + hc * 5.0))) * 64.0);
      vec2 guv = (vec2(mod(gi, 8.0), floor(gi / 8.0)) + vec2(f.x, 1.0 - f.y) * 0.86 + 0.07) / 8.0;
      float glyph = texture2D(uGlyphs, guv).r;
      float facing = clamp(abs(dot(V, normal)), 0.0, 1.0);
      float rain = uRainAmt * glyph * (trail * 0.6 + lead * 1.4) * smoothstep(0.15, 0.6, facing);
      // scan sweep + fine scanlines
      float sweep = exp(-pow((fract(vP.y * 0.22 - uTime * 0.11) - 0.5) * 16.0, 2.0));
      float lines = 0.88 + 0.12 * sin(gl_FragCoord.y * 2.2);
      vec3 col = outgoingLight * 0.55;
      col += uColor * fr * (0.45 + 0.7 * uGlow);
      col += mix(uColor, vec3(0.85, 1.0, 0.9), lead) * rain * (0.5 + 0.45 * uGlow);
      col += uColor * sweep * 0.22 * (0.6 + uGlow);
      col *= lines;
      col = mix(col, uInner, smoothstep(0.0, 0.35, vCav)); // the light inside, seen through the mouth
      outgoingLight = col;
      #include <opaque_fragment>`);
  };
  return m;
}

// ---------- ghost look: the head as a cloud of points ----------
const GHOST = {
  base: new THREE.Color(0.26, 0.45, 0.48),   // pale, desaturated teal-grey
  high: new THREE.Color(0.60, 0.80, 0.83),   // almost white, a breath of cyan
  inner: new THREE.Color(0.50, 0.72, 0.74),  // the light inside the head
};
const DELTA_W = 1024; // width of the per-vertex morph texture

/** How many points this device should draw (the cloud is built once at this size). */
function pointBudget() {
  const ua = navigator.userAgent || '';
  const touch = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(ua));
  const mem = navigator.deviceMemory || 4, cores = navigator.hardwareConcurrency || 4;
  if (!touch) return cores >= 8 ? 110000 : 80000;
  if (mem <= 2 || cores <= 4) return 36000;
  return 60000;
}

/** Per-vertex convexity in -1..1 (ridges > 0, hollows < 0): lets the brow, nose and lips catch the light. */
function convexity(g) {
  const P = g.attributes.position.array, N = g.attributes.normal.array, I = g.index.array, V = P.length / 3;
  const sum = new Float64Array(V * 3), cnt = new Uint32Array(V), elen = new Float64Array(V);
  const add = (i, j) => {
    for (let k = 0; k < 3; k++) sum[i * 3 + k] += P[j * 3 + k];
    elen[i] += Math.hypot(P[j * 3] - P[i * 3], P[j * 3 + 1] - P[i * 3 + 1], P[j * 3 + 2] - P[i * 3 + 2]); cnt[i]++;
  };
  for (let t = 0; t < I.length; t += 3) { const a = I[t], b = I[t + 1], c = I[t + 2]; add(a, b); add(a, c); add(b, a); add(b, c); add(c, a); add(c, b); }
  let K = new Float32Array(V);
  for (let i = 0; i < V; i++) {
    if (!cnt[i]) continue;
    let d = 0;
    for (let k = 0; k < 3; k++) d += (P[i * 3 + k] - sum[i * 3 + k] / cnt[i]) * N[i * 3 + k];
    K[i] = d / (elen[i] / cnt[i]);
  }
  // smooth twice over the neighbours, then squash
  for (let it = 0; it < 2; it++) {
    const S = new Float32Array(V), n = new Uint32Array(V);
    for (let t = 0; t < I.length; t += 3) for (const [a, b] of [[I[t], I[t + 1]], [I[t + 1], I[t + 2]], [I[t + 2], I[t]]]) { S[a] += K[b]; S[b] += K[a]; n[a]++; n[b]++; }
    for (let i = 0; i < V; i++) S[i] = n[i] ? 0.5 * K[i] + 0.5 * S[i] / n[i] : K[i];
    K = S;
  }
  for (let i = 0; i < V; i++) K[i] = Math.tanh(K[i] * 6.0);
  return K;
}

// Even, area-weighted sample of the surface: every triangle gets its share of
// points (the fraction left over is drawn at random), spread inside it with a
// low-discrepancy sequence, so the cloud has no clumps and holes. The points are
// shuffled afterwards: any prefix of the list is then still an even sample.
// Each point remembers its triangle and barycentric weights so it can follow the
// morph targets on the GPU.
function sampleSurface(g, count) {
  const P = g.attributes.position.array, N = g.attributes.normal.array, C = g.attributes.cavity.array, I = g.index.array;
  const T = I.length / 3, area = new Float64Array(T);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  let tot = 0;
  for (let t = 0; t < T; t++) {
    a.fromArray(P, I[t * 3] * 3); b.fromArray(P, I[t * 3 + 1] * 3); c.fromArray(P, I[t * 3 + 2] * 3);
    tot += area[t] = e1.subVectors(b, a).cross(e2.subVectors(c, a)).length() * 0.5;
  }
  // points per triangle
  const per = new Uint32Array(T);
  let n = 0;
  for (let t = 0; t < T; t++) { const x = area[t] / tot * count; per[t] = Math.floor(x) + (Math.random() < x - Math.floor(x) ? 1 : 0); n += per[t]; }
  count = n;
  const order = new Uint32Array(count);
  for (let i = 0; i < count; i++) order[i] = i;
  for (let i = count - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const k = order[i]; order[i] = order[j]; order[j] = k; }

  const K = convexity(g);
  const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3), tri = new Uint16Array(count * 3);
  const bary = new Float32Array(count * 2), info = new Float32Array(count * 3), curv = new Float32Array(count);
  const p = new THREE.Vector3(), q = new THREE.Vector3(), nn = new THREE.Vector3(), tmp = new THREE.Vector3(), nk = new THREE.Vector3();
  const G = 1.32471795724474602596, A1 = 1 / G, A2 = 1 / (G * G); // R2 sequence
  let o = 0;
  for (let t = 0; t < T; t++) {
    const v = [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
    const r0 = Math.random(), r1 = Math.random(), jit = 0.5 / Math.sqrt(per[t] * 2 + 1);
    for (let k = 0; k < per[t]; k++) {
      let x = (r0 + (k + 1) * A1 + (Math.random() - 0.5) * jit + 1) % 1, y = (r1 + (k + 1) * A2 + (Math.random() - 0.5) * jit + 1) % 1;
      if (x + y > 1) { x = 1 - x; y = 1 - y; }
      const w = [1 - x - y, x, y];
      p.set(0, 0, 0); nn.set(0, 0, 0);
      for (let m = 0; m < 3; m++) { p.addScaledVector(tmp.fromArray(P, v[m] * 3), w[m]); nn.addScaledVector(tmp.fromArray(N, v[m] * 3), w[m]); }
      // Phong tessellation: bend the flat triangle towards the vertex normals, so the
      // low-poly facets don't show in the cloud
      q.set(0, 0, 0);
      for (let m = 0; m < 3; m++) {
        tmp.fromArray(P, v[m] * 3); nk.fromArray(N, v[m] * 3);
        const d = tmp.subVectors(p, tmp).dot(nk);
        q.addScaledVector(p, w[m]).addScaledVector(nk, -d * w[m]);
      }
      p.lerp(q, 0.7);
      nn.normalize();
      const i = order[o++];
      p.toArray(pos, i * 3); nn.toArray(nor, i * 3);
      tri.set(v, i * 3); bary[i * 2] = w[1]; bary[i * 2 + 1] = w[2];
      info[i * 3] = Math.random();                                       // seed
      info[i * 3 + 1] = w[0] * C[v[0]] + w[1] * C[v[1]] + w[2] * C[v[2]]; // mouth cavity
      curv[i] = w[0] * K[v[0]] + w[1] * K[v[1]] + w[2] * K[v[2]];
    }
  }
  return { count, pos, nor, tri, bary, info, curv };
}

/** Sparse view of the morph targets: per target, the vertices it moves and by how much. */
function sparseMorphs(g) {
  const V = g.attributes.position.count, mob = new Float32Array(V);
  const targets = g.morphAttributes.position.map((attr) => {
    const A = attr.array, idx = [], d = [];
    for (let v = 0; v < V; v++) {
      const x = A[v * 3], y = A[v * 3 + 1], z = A[v * 3 + 2], l = Math.hypot(x, y, z);
      if (l < 1e-5) continue;
      idx.push(v); d.push(x, y, z); mob[v] = Math.max(mob[v], l);
    }
    return { idx: Uint32Array.from(idx), d: Float32Array.from(d) };
  });
  return { V, targets, mob };
}

const GHOST_VERT = /* glsl */`
  attribute vec3 aTri;   // the three vertices of the source triangle
  attribute vec2 aBary;  // barycentric weights of vertices 2 and 3
  attribute vec3 aInfo;  // seed, mouth cavity, how much the mouth shapes move it (0..1)
  attribute float aCurv; // convexity: ridges > 0, hollows < 0
  uniform sampler2D uDelta; // current morph offset of every mesh vertex
  uniform float uMorphOn, uPhase, uGlow, uSize, uLift, uDrift, uBand, uSpeak, uFade;
  uniform vec3 uCenter, uBase, uHigh, uInner;
  uniform float uScale;
  varying vec3 vCol;
  vec3 delta(float i) { int k = int(i + 0.5); return texelFetch(uDelta, ivec2(k % ${DELTA_W}, k / ${DELTA_W}), 0).xyz; }
  void main() {
    vec3 p = position;
    float mob = aInfo.z;
    if (uMorphOn > 0.5 && mob > 0.0) {
      float b0 = 1.0 - aBary.x - aBary.y;
      p += b0 * delta(aTri.x) + aBary.x * delta(aTri.y) + aBary.y * delta(aTri.z);
    }
    float s = aInfo.x;
    float ph = uPhase + s * 6.2831853;
    // each point breathes slowly in and out of the surface
    p += normal * (uLift + uDrift * (0.5 + 0.5 * sin(ph * 0.43 + s * 51.0)));
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;

    vec3 n = normalize(normalMatrix * normal);
    vec3 v = normalize(-mv.xyz);
    float facing = clamp(dot(n, v), 0.0, 1.0);
    float key = clamp(dot(n, normalize(vec3(-0.35, 0.5, 0.8))), 0.0, 1.0);
    float fill = clamp(dot(n, normalize(vec3(0.6, -0.1, 0.5))), 0.0, 1.0);
    float rim = pow(1.0 - facing, 2.5);
    vec3 h = (position - uCenter) * uScale;        // head-normalized, y in about -1.65..1.65
    // shimmer: most points breathe gently, a few of them sparkle
    float sp = step(0.93, fract(s * 91.7));
    float tw = mix(0.78 + 0.22 * sin(ph * 1.7 + s * 23.0), 0.5 + 0.9 * pow(0.5 + 0.5 * sin(ph * 2.3 + s * 37.0), 6.0), sp);
    float band = exp(-pow((h.y - uBand) * 3.5, 2.0));  // slow, faint scan band
    float light = (0.22 + 0.62 * pow(key, 1.5) + 0.14 * fill) * (1.0 + 0.55 * aCurv);
    // points crowd together where the surface turns away; thin them out there,
    // keeping only a soft rim, so the outline doesn't turn into a bright line
    float lum = light * (0.18 + 0.82 * facing) + 0.07 * rim;
    lum = lum * tw * (0.72 + 0.28 * uGlow) + band * 0.3 * (0.6 + 0.5 * uGlow) * facing;
    lum += uSpeak * mob * 0.18 * tw;                // the mouth glows a little as it speaks
    lum *= smoothstep(-1.62, -1.0, h.y);            // dissolve towards the neck
    vec3 col = mix(uBase, uHigh, clamp(pow(key, 1.5) * 0.7 + band * 0.5, 0.0, 1.0)) * lum;
    col = mix(col, uInner * (0.1 + 0.12 * uGlow), smoothstep(0.0, 0.6, aInfo.y));
    vCol = col * uFade;
    gl_PointSize = uSize * (0.8 + 0.4 * fract(s * 7.13));
  }`;

const GHOST_FRAG = /* glsl */`
  varying vec3 vCol;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = exp(-d * d * 14.0) * step(d, 0.5);
    gl_FragColor = vec4(vCol, a);
  }`;

export class ClaeleAvatar {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ modelUrl?: string, look?: 'ghost' | 'matrix', points?: number }} [opts]
   *   look: 'ghost' (default), a quiet cloud of points; 'matrix', the green code hologram.
   *   points: override the number of points of the ghost look (picked per device otherwise).
   */
  constructor(canvas, { modelUrl = 'avatar/claele-head.glb', modelData = null, look = 'ghost', points } = {}) {
    this.modelData = modelData; // optional ArrayBuffer of the .glb, for self-contained pages
    this.canvas = canvas;
    this.modelUrl = modelUrl;
    this.look = look === 'matrix' ? 'matrix' : 'ghost';
    this.pointCount = points || 0;
    this.mode = 'idle';
    this.track = new VisemeTrack();
    this.conv = null;
    this.vol = 0;
    this.levelSource = null; // optional () => ({ volume, freq }) for demos
    this.weights = Object.fromEntries(MORPHS.map((m) => [m, 0]));
    this.glow = 0.3;
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  async init() {
    const ghost = this.look === 'ghost';
    const r = this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: !ghost, powerPreference: 'high-performance' });
    this.pixelRatio = Math.min(devicePixelRatio || 1, 2);
    r.setPixelRatio(this.pixelRatio);
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.0;
    r.outputColorSpace = THREE.SRGBColorSpace;

    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(0x000000);
    const cam = this.camera = new THREE.PerspectiveCamera(24, 1, 0.1, 100);
    cam.position.set(0, 0.1, 5.7); cam.lookAt(0, 0.0, 0);

    const gltf = this.modelData
      ? await new GLTFLoader().parseAsync(this.modelData, '')
      : await new GLTFLoader().loadAsync(this.modelUrl);
    let head = null;
    gltf.scene.traverse((o) => { if (o.isMesh && o.morphTargetDictionary) head = o; });
    const names = { ...head.morphTargetDictionary }; // updateMorphTargets() would lose the names
    head.geometry = sculptHead(head.geometry);
    head.updateMorphTargets();
    head.morphTargetDictionary = names;
    this.head = head;
    const bb = head.geometry.userData.baseBox;
    this.center = bb.getCenter(new THREE.Vector3());
    this.normScale = 3.3 / (bb.max.y - bb.min.y);

    const rig = this.rig = new THREE.Group();
    const holder = new THREE.Group(); holder.add(gltf.scene); rig.add(holder);
    scene.add(rig);
    gltf.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(head);
    const s = 2.35 / box.getSize(new THREE.Vector3()).y;
    holder.scale.setScalar(s);
    holder.position.copy(box.getCenter(new THREE.Vector3()).multiplyScalar(-s));

    if (ghost) this._initGhost(); else this._initMatrix();
    this.dust = this._dust(ghost);
    scene.add(this.dust);

    // the ghost is made of soft points: no MSAA needed, which saves a lot of bandwidth on tablets
    const rt = new THREE.WebGLRenderTarget(1, 1, { samples: ghost ? 0 : 4, type: THREE.HalfFloatType });
    this.composer = new EffectComposer(r, rt);
    this.composer.addPass(new RenderPass(scene, cam));
    this.bloom = ghost ? new UnrealBloomPass(new THREE.Vector2(1, 1), 0.3, 0.75, 0.05) : new UnrealBloomPass(new THREE.Vector2(1, 1), 0.5, 0.4, 0.62);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this._resize();
    new ResizeObserver(() => this._resize()).observe(this.canvas);
    this.clock = new THREE.Clock();
    this.t = 0;
    const loop = () => { this.frame(); this._raf = requestAnimationFrame(loop); };
    loop();
    return this;
  }

  _initMatrix() {
    const scene = this.scene, head = this.head;
    scene.environment = new THREE.PMREMGenerator(this.renderer).fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.35;
    const key = new THREE.DirectionalLight(0xcffff0, 1.4); key.position.set(-2.5, 2.5, 3.5); scene.add(key);
    const rim = new THREE.DirectionalLight(0x7dffb8, 2.2); rim.position.set(3, 1.5, -3); scene.add(rim);
    const rim2 = new THREE.DirectionalLight(0x7dffb8, 1.4); rim2.position.set(-3, 1, -2.5); scene.add(rim2);

    this.uniforms = {
      uTime: { value: 0 }, uGlow: { value: 0.3 }, uRain: { value: 1 }, uSpeak: { value: 0 }, uRainAmt: { value: 1 },
      uColor: { value: GREEN.clone() }, uGlyphs: { value: glyphAtlas() },
      uCenter: { value: this.center.clone() }, uScale: { value: this.normScale }, uInner: { value: new THREE.Color(1, 1, 1) },
    };
    head.material = hologramMaterial(this.uniforms);

    // the light inside the head, seen through the eye sockets and the mouth
    this.innerMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.BackSide });
    this._addInner();
    this.glowLight = new THREE.PointLight(GREEN, 3, 4, 1.5); this.glowLight.position.set(0, 0.35, 0.4); this.rig.add(this.glowLight);
  }

  _addInner() {
    const inner = new THREE.Mesh(this.head.geometry, this.innerMat);
    inner.morphTargetInfluences = this.head.morphTargetInfluences;
    inner.morphTargetDictionary = this.head.morphTargetDictionary;
    this.head.add(inner);
  }

  _initGhost() {
    const head = this.head, g = head.geometry;
    const H = 3.3 / this.normScale; // head height in model units
    this.uniforms = {
      uTime: { value: 0 }, uPhase: { value: 0 }, uGlow: { value: 0.3 }, uSpeak: { value: 0 }, uBand: { value: -3 },
      uMorphOn: { value: 0 }, uDelta: { value: null }, uFade: { value: 1 }, uVeil: { value: 0.04 },
      uSize: { value: 2 }, uLift: { value: 0.004 * H }, uDrift: { value: 0.006 * H },
      uCenter: { value: this.center.clone() }, uScale: { value: this.normScale },
      uBase: { value: GHOST.base.clone() }, uHigh: { value: GHOST.high.clone() }, uInner: { value: GHOST.inner.clone() },
    };
    const u = this.uniforms;

    // the head itself is invisible: it only hides the points on the far side and
    // lets the light inside show through the mouth as a soft haze
    head.material = new THREE.MeshBasicMaterial({ color: 0x000000, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 });
    head.material.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { uInner: u.uInner, uGlow: u.uGlow, uBase: u.uBase, uVeil: u.uVeil });
      sh.vertexShader = 'attribute float cavity; varying float vCav; varying vec3 vN; varying vec3 vV;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vCav = cavity;')
        .replace('#include <project_vertex>', '#include <project_vertex>\n vN = normalize(normalMatrix * normal); vV = -mvPosition.xyz;');
      // a barely-there veil between the points softens the grain; the mouth's inside glows faintly
      sh.fragmentShader = 'varying float vCav; varying vec3 vN; varying vec3 vV; uniform vec3 uInner, uBase; uniform float uGlow, uVeil;\n' + sh.fragmentShader.replace('#include <opaque_fragment>',
        `float f = clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0);
        outgoingLight = uBase * uVeil * (0.35 + 0.65 * f) + uInner * smoothstep(0.0, 0.6, vCav) * (0.015 + 0.035 * min(uGlow, 1.2));
        #include <opaque_fragment>`);
    };
    // the light inside: only through the eyes and the mouth, not through the folds left by the ears
    this.innerMat = new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.BackSide });
    this.innerMat.onBeforeCompile = (sh) => {
      sh.vertexShader = 'attribute float ear; attribute float cavity; varying float vEar; varying float vCav;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vEar = ear; vCav = cavity;');
      sh.fragmentShader = 'varying float vEar; varying float vCav;\n' + sh.fragmentShader.replace('#include <opaque_fragment>',
        'outgoingLight *= (1.0 - smoothstep(0.0, 0.15, vEar)) * (1.0 - 0.6 * smoothstep(0.0, 0.5, vCav));\n#include <opaque_fragment>');
    };
    this._addInner();

    // morph targets: blended on the CPU per mesh vertex (a few thousand, only the ones
    // that move), uploaded as a small texture; every point reads its 3 corners
    const sm = this.morph = sparseMorphs(g);
    const rows = Math.ceil(sm.V / DELTA_W);
    const tex = new THREE.DataTexture(new Float32Array(DELTA_W * rows * 4), DELTA_W, rows, THREE.RGBAFormat, THREE.FloatType);
    tex.needsUpdate = true;
    u.uDelta.value = tex;
    let mobMax = 1e-6; for (let v = 0; v < sm.V; v++) mobMax = Math.max(mobMax, sm.mob[v]);

    const S = sampleSurface(g, this.pointCount || pointBudget());
    const count = this.pointCount = S.count;
    for (let i = 0; i < count; i++) {
      const m = Math.max(sm.mob[S.tri[i * 3]], sm.mob[S.tri[i * 3 + 1]], sm.mob[S.tri[i * 3 + 2]]);
      S.info[i * 3 + 2] = m > 0 ? Math.max(1e-3, Math.min(1, m / (mobMax * 0.5))) : 0;
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(S.pos, 3));
    pg.setAttribute('normal', new THREE.BufferAttribute(S.nor, 3));
    pg.setAttribute('aTri', new THREE.BufferAttribute(S.tri, 3));
    pg.setAttribute('aBary', new THREE.BufferAttribute(S.bary, 2));
    pg.setAttribute('aInfo', new THREE.BufferAttribute(S.info, 3));
    pg.setAttribute('aCurv', new THREE.BufferAttribute(S.curv, 1));
    pg.boundingSphere = new THREE.Sphere(this.center.clone(), H); // morphs and drift stay well inside
    const mat = new THREE.ShaderMaterial({
      uniforms: u, vertexShader: GHOST_VERT, fragmentShader: GHOST_FRAG,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const cloud = this.cloud = new THREE.Points(pg, mat);
    cloud.frustumCulled = false;
    head.add(cloud);
    this.drawCount = count;
    this._perf = { n: 0, sum: 0, skip: 90 };
    this._sizePoints();
  }

  // point size follows the density on screen, so the head keeps the same look
  // whatever the canvas size, pixel ratio and number of points
  _sizePoints() {
    if (!this.cloud) return;
    const hPx = (this.canvas.clientHeight || 500) * this.pixelRatio;
    const spacing = (hPx * 0.62) / Math.sqrt(this.drawCount * 0.5); // ~ px between neighbours on the face
    this.uniforms.uSize.value = Math.max(1.0, Math.min(4.5 * this.pixelRatio, spacing * 1.05));
    // fewer points: each one a little brighter, so the head stays equally bright
    this.uniforms.uFade.value = Math.min(1.6, Math.sqrt(90000 / this.drawCount)) * 0.82;
  }

  // If the device can't hold the frame rate, draw fewer points (a prefix of the
  // shuffled cloud is still a uniform sample). One-way, at most a few steps.
  _adapt(rawDt) {
    const pf = this._perf;
    if (!pf || this.reduced || document.hidden || rawDt > 0.25) return;
    if (pf.skip > 0) { pf.skip--; return; }
    pf.sum += rawDt; pf.n++;
    if (pf.n < 120) return;
    const avg = pf.sum / pf.n; pf.sum = 0; pf.n = 0;
    if (avg > 1 / 45 && this.drawCount > 24000) {
      this.drawCount = Math.max(24000, Math.round(this.drawCount * 0.7));
      this.cloud.geometry.setDrawRange(0, this.drawCount);
      if (this.drawCount <= 30000 && this.pixelRatio > 1.25) { this.pixelRatio = 1.25; this.renderer.setPixelRatio(1.25); this._resize(); }
      this._sizePoints();
      pf.skip = 60;
    }
  }

  _dust(ghost) {
    const N = ghost ? 500 : 700, p = new Float32Array(N * 3), seed = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const a = Math.random() * Math.PI * 2, rr = 1.25 + Math.random() * 1.1;
      p.set([Math.cos(a) * rr, (Math.random() - 0.5) * 3.6, Math.sin(a) * rr * 0.7 - 0.2], i * 3); seed[i] = Math.random();
    }
    const dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.BufferAttribute(p, 3));
    dg.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
    const color = ghost ? { value: GHOST.base.clone().multiplyScalar(0.7) } : this.uniforms.uColor;
    return new THREE.Points(dg, new THREE.ShaderMaterial({
      uniforms: { uTime: this.uniforms.uTime, uGlow: this.uniforms.uGlow, uColor: color },
      vertexShader: `attribute float seed; uniform float uTime; varying float vA;
        void main(){ vec3 q = position; q.y = mod(q.y + uTime * (0.05 + seed * 0.12) + 1.8, 3.6) - 1.8;
          vA = (0.25 + 0.75 * seed) * smoothstep(1.8, 1.0, abs(q.y));
          vec4 mv = modelViewMatrix * vec4(q, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = (1.0 + seed * 2.2) * (6.0 / -mv.z) * ${this.pixelRatio.toFixed(1)}; }`,
      fragmentShader: `uniform vec3 uColor; uniform float uGlow; varying float vA;
        void main(){ float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.0, d) * vA * (0.25 + 0.35 * uGlow); gl_FragColor = vec4(uColor * a, a); }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
  }

  _resize() {
    const w = this.canvas.clientWidth || 1, h = this.canvas.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    this._sizePoints();
  }

  /** 'idle' | 'connecting' | 'listening' | 'speaking' */
  setMode(mode) { this.mode = mode; if (mode !== 'speaking') this.track.clear(); }
  attach(conversation) { this.conv = conversation; }
  detach() { this.conv = null; this.track.clear(); this.setMode('idle'); }
  /** From ElevenLabs onAudioAlignmentPlayback: the chunk starts playing now. */
  onAlignment(alignment) { this.track.push(alignment, performance.now()); }
  interrupt() { this.track.clear(); }

  _levels() {
    if (this.levelSource) return this.levelSource();
    if (!this.conv) return { volume: 0, freq: null };
    let volume = 0, freq = null;
    try { volume = this.conv.getOutputVolume(); freq = this.conv.getOutputByteFrequencyData(); } catch (e) {}
    return { volume, freq };
  }

  // blend the active mouth shapes into one offset per mesh vertex: O(moving vertices), not O(points)
  _updateDeltas() {
    const sm = this.morph, infl = this.head.morphTargetInfluences, tex = this.uniforms.uDelta.value, D = tex.image.data;
    let any = false;
    for (let t = 0; t < sm.targets.length; t++) if (infl[t] > 1e-4) { any = true; break; }
    if (!any && !sm.dirty) { this.uniforms.uMorphOn.value = 0; return; }
    D.fill(0);
    for (let t = 0; t < sm.targets.length; t++) {
      const w = infl[t]; if (w <= 1e-4) continue;
      const { idx, d } = sm.targets[t];
      for (let j = 0; j < idx.length; j++) { const o = idx[j] * 4; D[o] += w * d[j * 3]; D[o + 1] += w * d[j * 3 + 1]; D[o + 2] += w * d[j * 3 + 2]; }
    }
    tex.needsUpdate = true;
    sm.dirty = any; // one more upload of zeros after the mouth comes to rest
    this.uniforms.uMorphOn.value = any ? 1 : 0;
  }

  frame() {
    const rawDt = this.clock.getDelta();
    const dt = Math.min(0.05, rawDt);
    this.t += this.reduced ? 0 : dt;
    const t = this.t, now = performance.now();
    const { volume, freq } = this._levels();
    const target = clamp01(volume * 2.2);
    this.vol += (target - this.vol) * (1 - Math.exp(-dt / (target > this.vol ? 0.03 : 0.09)));
    const speaking = this.mode === 'speaking' || this.vol > 0.04;

    // mouth
    let w = this.track.sample(now);
    if (w) {
      const amp = this.levelSource || this.conv ? 0.5 + 0.6 * clamp01(this.vol * 1.6) : 1;
      for (const k of ['jawOpen', 'mouthLowerDown_L', 'mouthLowerDown_R']) w[k] = (w[k] || 0) * amp;
    } else if (speaking && this.vol > 0.02) {
      // no timings: open with loudness, shape from the spectrum
      let lo = 0, hi = 0;
      if (freq && freq.length) {
        const n = freq.length;
        for (let i = 2; i < n * 0.12; i++) lo += freq[i];
        for (let i = Math.floor(n * 0.25); i < n * 0.6; i++) hi += freq[i];
        lo /= n * 0.1; hi /= n * 0.35;
      }
      const bright = clamp01((hi - lo * 0.35) / 60);
      w = {
        jawOpen: 0.5 * this.vol, mouthFunnel: 0.35 * this.vol * (1 - bright), mouthPucker: 0.2 * this.vol * (1 - bright),
        mouthStretch_L: 0.4 * this.vol * bright, mouthStretch_R: 0.4 * this.vol * bright,
      };
    } else w = {};
    const infl = this.head.morphTargetInfluences, dict = this.head.morphTargetDictionary;
    for (const m of MORPHS) {
      const tgt = w[m] || 0, cur = this.weights[m];
      this.weights[m] = cur + (tgt - cur) * (1 - Math.exp(-dt / (tgt > cur ? 0.04 : 0.07)));
      if (dict[m] !== undefined) infl[dict[m]] = this.weights[m];
    }
    infl[dict.browInnerUp] = Math.max(infl[dict.browInnerUp], 0.25 * this.vol);

    // light follows the state
    let gTarget;
    if (this.mode === 'connecting') gTarget = 0.55 + 0.35 * Math.sin(t * 5);
    else if (this.mode === 'listening') gTarget = 0.6 + 0.08 * Math.sin(t * 1.4);
    else if (speaking) gTarget = 0.7 + 0.8 * this.vol;
    else gTarget = 0.32 + 0.06 * Math.sin(t * 0.9);
    this.glow += (gTarget - this.glow) * (1 - Math.exp(-dt / 0.08));
    const u = this.uniforms;
    u.uTime.value = t; u.uGlow.value = this.glow;

    if (this.look === 'ghost') this._frameGhost(dt, rawDt, speaking);
    else this._frameMatrix(dt, speaking);

    // gentle presence: drift, plus small nods while speaking
    this.rig.rotation.y = Math.sin(t * 0.27) * 0.09 + Math.sin(t * 0.61) * 0.025;
    this.rig.rotation.x = 0.03 + Math.sin(t * 0.33) * 0.025 + this.vol * 0.04 * Math.sin(t * 7.0);
    this.rig.position.y = Math.sin(t * 0.8) * 0.02;
    this.dust.rotation.y = t * 0.02;

    this.composer.render(dt);
  }

  _frameMatrix(dt, speaking) {
    const u = this.uniforms;
    u.uRain.value += ((speaking ? 1.8 : this.mode === 'idle' ? 0.7 : 1.1) - u.uRain.value) * (1 - Math.exp(-dt / 0.5));
    this.innerMat.color.copy(GREEN).lerp(new THREE.Color(1, 1, 1), 0.45).multiplyScalar(0.5 + 1.3 * this.glow);
    u.uInner.value.copy(this.innerMat.color);
    this.glowLight.intensity = 0.8 + 2.5 * this.glow;
    this.bloom.strength = 0.35 + 0.35 * this.glow;
  }

  _frameGhost(dt, rawDt, speaking) {
    const u = this.uniforms, step = this.reduced ? 0 : dt;
    // shimmer runs faster while she listens and speaks; integrate the phase so speed changes stay smooth
    const rate = this.mode === 'connecting' ? 1.6 : speaking ? 1.25 + 0.8 * this.vol : this.mode === 'listening' ? 0.9 : 0.55;
    u.uPhase.value += step * rate;
    // a faint band drifts up the head every ~9 s (more often while connecting)
    this._band = ((this._band ?? 0.6) + step * (this.mode === 'connecting' ? 0.32 : 0.11)) % 1;
    u.uBand.value = this.reduced ? -3 : -2.2 + this._band * 4.4;
    u.uSpeak.value += ((speaking ? this.vol : 0) - u.uSpeak.value) * (1 - Math.exp(-dt / 0.06));
    this.innerMat.color.copy(GHOST.inner).multiplyScalar(0.04 + 0.08 * Math.min(this.glow, 1.2));
    this.bloom.strength = 0.2 + 0.08 * Math.min(this.glow, 1.5);
    this._updateDeltas();
    this._adapt(rawDt);
  }
}

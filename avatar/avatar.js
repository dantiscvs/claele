// Claele avatar: a hollow, ear-less head rendered as a polished digital hologram.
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

export class ClaeleAvatar {
  constructor(canvas, { modelUrl = 'avatar/claele-head.glb' } = {}) {
    this.canvas = canvas;
    this.modelUrl = modelUrl;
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
    const r = this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.0;
    r.outputColorSpace = THREE.SRGBColorSpace;

    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(0x000000);
    scene.environment = new THREE.PMREMGenerator(r).fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.35;
    const cam = this.camera = new THREE.PerspectiveCamera(24, 1, 0.1, 100);
    cam.position.set(0, 0.1, 5.7); cam.lookAt(0, 0.0, 0);

    const key = new THREE.DirectionalLight(0xcffff0, 1.4); key.position.set(-2.5, 2.5, 3.5); scene.add(key);
    const rim = new THREE.DirectionalLight(0x7dffb8, 2.2); rim.position.set(3, 1.5, -3); scene.add(rim);
    const rim2 = new THREE.DirectionalLight(0x7dffb8, 1.4); rim2.position.set(-3, 1, -2.5); scene.add(rim2);

    this.uniforms = {
      uTime: { value: 0 }, uGlow: { value: 0.3 }, uRain: { value: 1 }, uSpeak: { value: 0 }, uRainAmt: { value: 1 },
      uColor: { value: GREEN.clone() }, uGlyphs: { value: glyphAtlas() },
      uCenter: { value: new THREE.Vector3() }, uScale: { value: 1 }, uInner: { value: new THREE.Color(1, 1, 1) },
    };

    const gltf = await new GLTFLoader().loadAsync(this.modelUrl);
    let head = null;
    gltf.scene.traverse((o) => { if (o.isMesh && o.morphTargetDictionary) head = o; });
    const names = { ...head.morphTargetDictionary }; // updateMorphTargets() would lose the names
    head.geometry = sculptHead(head.geometry);
    head.updateMorphTargets();
    head.morphTargetDictionary = names;
    const bb = head.geometry.userData.baseBox;
    this.uniforms.uCenter.value.copy(bb.getCenter(new THREE.Vector3()));
    this.uniforms.uScale.value = 3.3 / (bb.max.y - bb.min.y);
    head.material = hologramMaterial(this.uniforms);
    this.head = head;

    // the light inside the head, seen through the eye sockets and the mouth
    this.innerMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.BackSide });
    const inner = new THREE.Mesh(head.geometry, this.innerMat);
    inner.morphTargetInfluences = head.morphTargetInfluences;
    inner.morphTargetDictionary = head.morphTargetDictionary;
    head.add(inner);

    const rig = this.rig = new THREE.Group();
    const holder = new THREE.Group(); holder.add(gltf.scene); rig.add(holder);
    scene.add(rig);
    gltf.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(head);
    const s = 2.35 / box.getSize(new THREE.Vector3()).y;
    holder.scale.setScalar(s);
    holder.position.copy(box.getCenter(new THREE.Vector3()).multiplyScalar(-s));
    this.glowLight = new THREE.PointLight(GREEN, 3, 4, 1.5); this.glowLight.position.set(0, 0.35, 0.4); rig.add(this.glowLight);

    // drifting data dust
    const N = 700, p = new Float32Array(N * 3), seed = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const a = Math.random() * Math.PI * 2, rr = 1.25 + Math.random() * 1.1;
      p.set([Math.cos(a) * rr, (Math.random() - 0.5) * 3.6, Math.sin(a) * rr * 0.7 - 0.2], i * 3); seed[i] = Math.random();
    }
    const dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.BufferAttribute(p, 3));
    dg.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
    this.dust = new THREE.Points(dg, new THREE.ShaderMaterial({
      uniforms: { uTime: this.uniforms.uTime, uGlow: this.uniforms.uGlow, uColor: this.uniforms.uColor },
      vertexShader: `attribute float seed; uniform float uTime; varying float vA;
        void main(){ vec3 q = position; q.y = mod(q.y + uTime * (0.05 + seed * 0.12) + 1.8, 3.6) - 1.8;
          vA = (0.25 + 0.75 * seed) * smoothstep(1.8, 1.0, abs(q.y));
          vec4 mv = modelViewMatrix * vec4(q, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = (1.0 + seed * 2.2) * (6.0 / -mv.z) * ${(Math.min(devicePixelRatio || 1, 2)).toFixed(1)}; }`,
      fragmentShader: `uniform vec3 uColor; uniform float uGlow; varying float vA;
        void main(){ float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.0, d) * vA * (0.25 + 0.35 * uGlow); gl_FragColor = vec4(uColor * a, a); }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    scene.add(this.dust);

    const rt = new THREE.WebGLRenderTarget(1, 1, { samples: 4, type: THREE.HalfFloatType });
    this.composer = new EffectComposer(r, rt);
    this.composer.addPass(new RenderPass(scene, cam));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.5, 0.4, 0.62);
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

  _resize() {
    const w = this.canvas.clientWidth || 1, h = this.canvas.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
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

  frame() {
    const dt = Math.min(0.05, this.clock.getDelta());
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

    // light and code rain follow the state
    let gTarget;
    if (this.mode === 'connecting') gTarget = 0.55 + 0.35 * Math.sin(t * 5);
    else if (this.mode === 'listening') gTarget = 0.6 + 0.08 * Math.sin(t * 1.4);
    else if (speaking) gTarget = 0.7 + 0.8 * this.vol;
    else gTarget = 0.32 + 0.06 * Math.sin(t * 0.9);
    this.glow += (gTarget - this.glow) * (1 - Math.exp(-dt / 0.08));
    const u = this.uniforms;
    u.uTime.value = t; u.uGlow.value = this.glow;
    u.uRain.value += ((speaking ? 1.8 : this.mode === 'idle' ? 0.7 : 1.1) - u.uRain.value) * (1 - Math.exp(-dt / 0.5));
    this.innerMat.color.copy(GREEN).lerp(new THREE.Color(1, 1, 1), 0.45).multiplyScalar(0.5 + 1.3 * this.glow);
    u.uInner.value.copy(this.innerMat.color);
    this.glowLight.intensity = 0.8 + 2.5 * this.glow;
    this.bloom.strength = 0.35 + 0.35 * this.glow;

    // gentle presence: drift, plus small nods while speaking
    this.rig.rotation.y = Math.sin(t * 0.27) * 0.09 + Math.sin(t * 0.61) * 0.025;
    this.rig.rotation.x = 0.03 + Math.sin(t * 0.33) * 0.025 + this.vol * 0.04 * Math.sin(t * 7.0);
    this.rig.position.y = Math.sin(t * 0.8) * 0.02;
    this.dust.rotation.y = t * 0.02;

    this.composer.render(dt);
  }
}

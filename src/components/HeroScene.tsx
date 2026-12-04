import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { heroFlag } from '@/lib/heroFlags';
import { BOAT, SCENES, SCENE_AIR, SCENE_FOCUS, SCENE_ORDER, SCENE_RATIO, loadImage, sceneSources, type HeroLayer, type SceneId } from '@/lib/heroScenes';
import {
  CAMERA_HEIGHT,
  DOLLY_MAX,
  FIXATION_Z,
  HORIZON_Y,
  K,
  SWAY_X,
  SWAY_Y,
  VANISH_X,
  dollyScale,
  lateralShift,
  rockingShift,
  verticalShift,
} from '@/lib/parallaxModel';

/**
 * The whole scene is drawn in ONE WebGL canvas. Stacking a dozen scaled, translated DOM layers
 * made Chromium drop compositor tiles while scrolling (solid orange rectangles flashing, from the
 * sky behind showing through); a single canvas has no per-layer tiles to lose.
 */

const VERT = `
attribute vec2 p;            // 0..1, y down
uniform vec4 rect;           // left, top, width, height (scene shares)
uniform vec2 vp;             // vanishing point (scene shares)
uniform float sc;            // dolly scale about the vanishing point
uniform vec2 off;            // translation (scene shares)
uniform vec4 view;           // scene -> clip: scale x, scale y, bias x, bias y
varying vec2 v;              // y up, as the texture is uploaded flipped
void main() {
  vec2 s = vec2(rect.x + p.x * rect.z, rect.y + p.y * rect.w);
  s = vp + (s - vp) * sc + off;
  gl_Position = vec4(s.x * view.x + view.z, s.y * view.y + view.w, 0.0, 1.0);
  v = vec2(p.x, 1.0 - p.y);
}`;

const NOISE = `
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1.,0.)), f.x), mix(hash(i+vec2(0.,1.)), hash(i+vec2(1.,1.)), f.x), f.y);
}
float fbm(vec2 p){ return noise(p)*0.55 + noise(p*2.03+7.1)*0.3 + noise(p*4.1+3.7)*0.15; }`;

/**
 * Scene change: an incoming layer does not fade uniformly, it condenses out of the mist through a soft
 * screen-space noise mask (the same mask for every layer, so the planes stay coherent).
 */
const REVEAL = `
uniform float fade;          // 1 = fully there
uniform vec2 res;
float reveal(float time){
  if (fade >= 0.999) return 1.0;
  float n = fbm(gl_FragCoord.xy / res.y * 3.2 + vec2(time*0.04, 0.0));
  return smoothstep(n - 0.2, n + 0.2, fade*1.4 - 0.2);
}`;

const FRAG_IMAGE = `
precision mediump float;
varying vec2 v;
uniform sampler2D tex;
uniform float time;
uniform vec3 tint;
${NOISE}
${REVEAL}
void main() {
  vec4 c = texture2D(tex, v);
  c.rgb *= tint;
  gl_FragColor = c * reveal(time);
}`;

const FRAG_FX = `
precision mediump float;
varying vec2 v;
uniform sampler2D tex;
uniform float time;
uniform float amp, speed, glint, persp, pulse;
uniform float ground;      // 1 = ground plane seen from a moving camera (water)
uniform vec3 cam;          // camera pose: right, up, forward (metres)
uniform vec4 geo;          // K (focal/width), eye height, fixation depth, layer height / scene width
uniform vec2 freq;
${NOISE}
${REVEAL}
void main(){
  float near = 1.0 - v.y;
  float k = mix(1.0, 0.2 + 1.8*near, persp);
  float t = time*speed;
  vec2 q = v*freq;
  vec2 d = vec2(fbm(q + vec2(t, 0.0)), fbm(q + vec2(5.2, 1.3) - vec2(0.0, t))) - 0.5;
  vec2 base = v;
  if (ground > 0.5) {
    // Ground plane: depth Z = f*H/r, so 1/Z grows linearly with the distance r below the horizon.
    float rn = max((1.0 - v.y)*geo.w, 0.0005);
    float src = rn * geo.y / (geo.y + cam.y);
    src = src / (1.0 + cam.z * src / (geo.x*geo.y));
    float du = cam.x * (geo.x/geo.z - rn/geo.y);
    base = vec2(v.x - du, 1.0 - src/geo.w);
  }
  vec2 uv = base + d*amp*k;
  vec4 c = texture2D(tex, clamp(uv, 0.002, 0.998));
  float lum = dot(c.rgb, vec3(0.299,0.587,0.114));
  float g = fbm(v*vec2(freq.x*7.0, freq.y*16.0) + vec2(t*2.0, -t));
  float sp = smoothstep(0.64, 0.92, g) * smoothstep(0.32, 0.75, lum) * glint * k;
  c.rgb += vec3(1.0, 0.84, 0.58) * sp * c.a;
  c.rgb *= 1.0 + pulse*(sin(time*speed*1.7)*0.5 + 0.5);
  gl_FragColor = c * reveal(time);
}`;

/** Full-screen pass, drawn between the scenery and the boat. */
const VERT_AIR = `
attribute vec2 p;
uniform vec4 view;
varying vec2 s;              // scene coordinates (shares, y down)
void main() {
  vec2 c = vec2(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0);
  gl_Position = vec4(c, 0.0, 1.0);
  s = vec2((c.x - view.z) / view.x, (c.y - view.w) / view.y);
}`;

/**
 * Air: a warm glow around the sun and along the horizon (light scattering in the haze), and during a scene
 * change a drifting mist veil, denser on the water, that the boat glides through. Premultiplied output:
 * with no veil it is purely additive.
 */
const FRAG_AIR = `
precision mediump float;
varying vec2 s;
uniform float time, veil, ratio, horizon, sunAmt;
uniform vec2 sun;
uniform vec3 sunCol, fogCol;
${NOISE}
void main(){
  vec2 d = (s - sun) * vec2(1.0, ratio);
  float r = length(d);
  float glow = sunAmt * (0.35*exp(-r*14.0) + 0.2*exp(-r*3.5));
  glow += sunAmt * 0.16 * exp(-pow((s.y - horizon)/0.05, 2.0)) * exp(-abs(s.x - sun.x)*2.5);
  float v = 0.0;
  if (veil > 0.001) {
    float n = fbm(vec2(s.x*2.6 + time*0.06, s.y*5.0 - time*0.015));
    float n2 = fbm(vec2(s.x*7.0 - time*0.1, s.y*12.0 + time*0.02));
    float dens = mix(0.75, 1.0, smoothstep(0.15, horizon + 0.15, s.y));
    v = clamp(veil * dens * (0.45 + 0.75*n + 0.2*n2), 0.0, 0.94);
  }
  gl_FragColor = vec4(fogCol*v + sunCol*glow*(1.0 - v), v);
}`;

interface FxParams {
  amp: number;
  freq: [number, number];
  speed: number;
  glint: number;
  persp: number;
  pulse: number;
}
const WATER: FxParams = { amp: 0.012, freq: [5, 9], speed: 0.16, glint: 0.55, persp: 1, pulse: 0.02 };
const SKY: FxParams = { amp: 0.006, freq: [1.6, 1.1], speed: 0.05, glint: 0, persp: 0, pulse: 0.025 };

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, source);
  gl.compileShader(s);
  return s;
}

function program(gl: WebGLRenderingContext, frag: string, vert = VERT): WebGLProgram | null {
  const prog = gl.createProgram()!;
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, vert));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, frag));
  gl.bindAttribLocation(prog, 0, 'p');
  gl.linkProgram(prog);
  return gl.getProgramParameter(prog, gl.LINK_STATUS) ? prog : null;
}

interface Props {
  className?: string;
  scene: SceneId;
  /** Called once every scene is uploaded to the GPU: switching is then instant. */
  onAllReady?: () => void;
}

/** Length of the journey between two scenes, seconds (Hero.tsx times the copy and the button on it). */
export const TRAVEL = 2.4;
/** Extra forward travel of the outgoing scene, and how far back the incoming one starts, metres. */
const PUSH_OUT = 6;
const PULL_IN = 3;
const ease = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (t: number) => Math.min(Math.max(t, 0), 1);
/** Mist density over the journey: rises, peaks mid-way, clears. */
const veilAt = (t: number) => 0.9 * Math.pow(Math.sin(Math.PI * clamp01(t)), 1.5);
/** Far planes condense out of the mist first, near ones last. */
const revealDelay = (l: HeroLayer) => 0.3 * (l.kind === 'water' ? 0.35 : clamp01(1 - Math.log(l.z) / Math.log(5000)));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerp3 = (a: number[], b: number[], t: number) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

function HeroScene({ className, scene, onAllReady }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [fallback, setFallback] = useState(false);
  // Read by the render loop, so changing scene never re-creates the GL context or the textures.
  const target = useRef<SceneId>(scene);
  const onReadyRef = useRef(onAllReady);
  const switchTo = useRef<(id: SceneId) => void>(() => undefined);
  onReadyRef.current = onAllReady;

  useEffect(() => {
    target.current = scene;
    switchTo.current(scene);
  }, [scene]);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const host = el.parentElement as HTMLElement;
    const gl = el.getContext('webgl', { alpha: false, antialias: false, premultipliedAlpha: true });
    const progImage = gl && program(gl, FRAG_IMAGE);
    const progFx = gl && program(gl, FRAG_FX);
    const progAir = gl && program(gl, FRAG_AIR, VERT_AIR);
    if (!gl || !progImage || !progFx || !progAir) {
      setFallback(true);
      return;
    }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const fine = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // textures are uploaded premultiplied
    gl.clearColor(0.11, 0.094, 0.251, 1);

    const uni = (p: WebGLProgram, name: string) => gl.getUniformLocation(p, name);
    const common = (p: WebGLProgram) => ({
      rect: uni(p, 'rect'),
      vp: uni(p, 'vp'),
      sc: uni(p, 'sc'),
      off: uni(p, 'off'),
      view: uni(p, 'view'),
      tex: uni(p, 'tex'),
      fade: uni(p, 'fade'),
      res: uni(p, 'res'),
      time: uni(p, 'time'),
    });
    const locImage = { ...common(progImage), tint: uni(progImage, 'tint') };
    const locAir = {
      view: uni(progAir, 'view'),
      time: uni(progAir, 'time'),
      veil: uni(progAir, 'veil'),
      ratio: uni(progAir, 'ratio'),
      horizon: uni(progAir, 'horizon'),
      sunAmt: uni(progAir, 'sunAmt'),
      sun: uni(progAir, 'sun'),
      sunCol: uni(progAir, 'sunCol'),
      fogCol: uni(progAir, 'fogCol'),
    };
    const locFx = {
      ...common(progFx),
      amp: uni(progFx, 'amp'),
      speed: uni(progFx, 'speed'),
      glint: uni(progFx, 'glint'),
      persp: uni(progFx, 'persp'),
      pulse: uni(progFx, 'pulse'),
      ground: uni(progFx, 'ground'),
      cam: uni(progFx, 'cam'),
      geo: uni(progFx, 'geo'),
      freq: uni(progFx, 'freq'),
    };

    const textures = new Map<string, WebGLTexture>();
    let ready = false;
    let cancelled = false;
    // Scene state: `from` is non-null during a cross-fade. Every scene is uploaded ahead of time,
    // so a switch only changes which textures are drawn: no loading, no pop-in.
    let shown: SceneId = target.current;
    let from: SceneId | null = null;
    let fadeStart = -1;
    let pending: SceneId | null = null;
    const loaded = new Set<SceneId>();

    const dpr = Math.min(window.devicePixelRatio || 1, (navigator.hardwareConcurrency ?? 8) <= 4 ? 1 : 1.5);
    let cw = 1;
    let ch = 1;
    const resize = () => {
      cw = Math.max(1, Math.round(host.clientWidth * dpr));
      ch = Math.max(1, Math.round(host.clientHeight * dpr));
      el.width = cw;
      el.height = ch;
      gl.viewport(0, 0, cw, ch);
    };
    resize();
    const ro = new ResizeObserver(() => {
      resize();
      draw(last);
    });
    ro.observe(host);

    // Camera state: mouse = head sway, scroll = forward glide, both eased.
    let tx = 0;
    let ty = 0;
    let mx = 0;
    let my = 0;
    let last = 0;
    // Without a mouse the scene still lives: a slow idle sway, replaced by the real tilt of the phone when it reports one.
    let idle = fine ? 0 : 1; // weight of the idle sway
    let lastMove = -100;
    let tilt = false;

    const draw = (time: number) => {
      if (!ready) return;
      last = time;
      const hostH = host.offsetHeight;
      const sy = window.scrollY;

      if (fine) idle += ((time - lastMove > 4 ? 1 : 0) - idle) * 0.02; // mouse at rest: the sway takes over
      const sway = tilt ? 0 : idle;
      mx += (tx + sway * 0.3 * Math.sin(time * 0.37) - mx) * 0.07;
      my += (ty + sway * 0.14 * Math.sin(time * 0.53 + 1) - my) * 0.07;
      const dx = mx * 2 * SWAY_X;
      const dy = -my * 2 * SWAY_Y;
      const dz = DOLLY_MAX * Math.min(sy / hostH, 1.1);

      // Journey between two scenes: t runs 0 -> 1 over TRAVEL seconds.
      let t = 1;
      if (from) {
        if (fadeStart < 0) fadeStart = time;
        t = clamp01((time - fadeStart) / (TRAVEL * (heroFlag('slow') ? 6 : 1))); // ?hero=slow to inspect the journey
        if (t >= 1) from = null;
      }
      const e = ease(t);
      const airFrom = SCENE_AIR[from ?? shown];
      const airTo = SCENE_AIR[shown];

      // The scene covers the canvas with a 10 % overscan, centred.
      const Ws = Math.max(1.1 * cw, 1.1 * ch * (1920 / 1072));
      const Hs = Ws * SCENE_RATIO;
      // A screen narrower than the scene shows a slice of it: centre the slice on the scene's landmark.
      const half = cw / (2 * Ws);
      const fx = Math.min(Math.max(lerp(SCENE_FOCUS[from ?? shown], SCENE_FOCUS[shown], e), half), 1 - half);
      const view: [number, number, number, number] = [(2 * Ws) / cw, (-2 * Hs) / ch, (-2 * Ws * fx) / cw, Hs / ch];

      // [layer, reveal, extra forward travel]: the outgoing world keeps gliding toward the camera while the
      // incoming one comes from a little further back, so the boat seems to travel from one river to the next.
      const stack: Array<[HeroLayer, number, number]> = [];
      if (from) SCENES[from].forEach((l) => stack.push([l, 1, PUSH_OUT * e]));
      SCENES[shown].forEach((l) => {
        const reveal = from ? ease(clamp01((t - 0.3 - revealDelay(l)) / 0.45)) : 1;
        stack.push([l, reveal, from ? -PULL_IN * (1 - e) : 0]);
      });

      gl.clear(gl.COLOR_BUFFER_BIT);
      let unit = 0;
      const drawLayer = (layer: HeroLayer, fade: number, travel: number, tint: number[]) => {
        const tex = textures.get(layer.src);
        if (!tex) return;
        const z = dz + travel;
        let offU = 0;
        let offV = 0;
        let sc = 1;
        if (layer.kind !== 'water') {
          offU = lateralShift(dx, layer.z);
          offV = layer.id === 'boat'
            ? verticalShift(dy, layer.z) / SCENE_RATIO
            : (verticalShift(dy, layer.z) + rockingShift(time, layer.z)) / SCENE_RATIO;
          if (layer.id !== 'boat') sc = heroFlag('noscale') ? 1 : dollyScale(layer.z, z);
        }
        const loc = layer.kind === 'image' ? locImage : locFx;
        const u = unit++ % 8;
        gl.useProgram(layer.kind === 'image' ? progImage : progFx);
        gl.activeTexture(gl.TEXTURE0 + u);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(loc.tex, u);
        gl.uniform4f(loc.rect, layer.rect[0], layer.rect[1], layer.rect[2], layer.rect[3]);
        gl.uniform2f(loc.vp, VANISH_X, HORIZON_Y);
        gl.uniform1f(loc.fade, fade);
        gl.uniform2f(loc.res, cw, ch);
        gl.uniform1f(loc.time, time);
        gl.uniform1f(loc.sc, sc);
        gl.uniform2f(loc.off, offU, offV);
        gl.uniform4f(loc.view, view[0], view[1], view[2], view[3]);
        if (layer.kind === 'image') {
          gl.uniform3f(locImage.tint, tint[0], tint[1], tint[2]);
        } else {
          const p = layer.kind === 'water' ? WATER : SKY;
          gl.uniform1f(locFx.amp, p.amp);
          gl.uniform1f(locFx.speed, p.speed);
          gl.uniform1f(locFx.glint, p.glint);
          gl.uniform1f(locFx.persp, p.persp);
          gl.uniform1f(locFx.pulse, p.pulse);
          gl.uniform2f(locFx.freq, p.freq[0], p.freq[1]);
          gl.uniform1f(locFx.ground, layer.kind === 'water' ? 1 : 0);
          // The ground-plane mapping only holds for a camera in front of its rest position.
          gl.uniform3f(locFx.cam, dx, dy, Math.max(z, 0));
          gl.uniform4f(locFx.geo, K, CAMERA_HEIGHT, FIXATION_Z, (1 - HORIZON_Y) * SCENE_RATIO);
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      };
      const white = [1, 1, 1];
      stack.forEach(([layer, fade, travel]) => drawLayer(layer, fade, travel, white));

      // Air between the world and the boat: sun glow, and the mist of the journey.
      gl.useProgram(progAir);
      const sun = lerp3(airFrom.sun, airTo.sun, e);
      const sunCol = lerp3(airFrom.sunColor, airTo.sunColor, e);
      const fogCol = lerp3(airFrom.fog, airTo.fog, e);
      gl.uniform4f(locAir.view, view[0], view[1], view[2], view[3]);
      gl.uniform1f(locAir.time, time);
      gl.uniform1f(locAir.veil, from ? veilAt(t) : 0);
      gl.uniform1f(locAir.ratio, SCENE_RATIO);
      gl.uniform1f(locAir.horizon, HORIZON_Y);
      gl.uniform1f(locAir.sunAmt, lerp(airFrom.sunAmount, airTo.sunAmount, e));
      gl.uniform2f(locAir.sun, sun[0], sun[1]);
      gl.uniform3f(locAir.sunCol, sunCol[0], sunCol[1], sunCol[2]);
      gl.uniform3f(locAir.fogCol, fogCol[0], fogCol[1], fogCol[2]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // The boat stays put while the world changes around it, taking on each scene's light.
      drawLayer(BOAT, 1, 0, lerp3(airFrom.boatTint, airTo.boatTint, e));
    };

    const tick = () => {
      if (window.scrollY > host.offsetHeight * 1.1 || document.hidden) return;
      draw(gsap.ticker.time);
    };

    const onMove = (e: PointerEvent) => {
      tx = e.clientX / window.innerWidth - 0.5;
      ty = e.clientY / window.innerHeight - 0.5;
    };
    const onPointerMove = (e: PointerEvent) => {
      lastMove = last;
      idle = 0;
      onMove(e);
    };
    if (fine && !reduced) host.addEventListener('pointermove', onPointerMove);

    // Phones: tilt the device to look around (Android reports it freely; iOS asks once, from a tap).
    const onTilt = (e: DeviceOrientationEvent) => {
      if (e.gamma == null) return;
      tilt = true;
      tx = Math.max(-0.5, Math.min(0.5, e.gamma / 40));
      ty = Math.max(-0.5, Math.min(0.5, ((e.beta ?? 45) - 45) / 70));
    };
    const Orient = window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> } | undefined;
    const askTilt = () => {
      Orient?.requestPermission?.()
        .then((r) => r === 'granted' && window.addEventListener('deviceorientation', onTilt))
        .catch(() => undefined);
    };
    if (!fine && !reduced) {
      if (Orient?.requestPermission) host.addEventListener('touchend', askTilt, { once: true });
      else window.addEventListener('deviceorientation', onTilt);
    }

    const onLost = (e: Event) => {
      e.preventDefault();
      setFallback(true);
    };
    el.addEventListener('webglcontextlost', onLost);

    const upload = (src: string, img: HTMLImageElement) => {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      textures.set(src, tex);
    };

    const apply = (id: SceneId) => {
      if (id === shown || !loaded.has(id)) {
        pending = id === shown ? null : id;
        return;
      }
      pending = null;
      from = reduced ? null : shown;
      fadeStart = -1;
      shown = id;
      if (reduced) draw(last);
    };
    switchTo.current = apply;

    // 1. the first scene and the boat: the canvas stays hidden until they are all there.
    const first = shown;
    Promise.all([...sceneSources(first), BOAT.src].map((src) => loadImage(src).then((img) => [src, img] as const)))
      .then((imgs) => {
        if (cancelled) return;
        imgs.forEach(([src, img]) => upload(src, img));
        loaded.add(first);
        ready = true;
        draw(0);
        el.style.visibility = 'visible'; // everything at once, no partial pop-in
        if (!reduced) gsap.ticker.add(tick);
        // 2. the other scenes, once the browser is idle, one texture per frame so no frame is dropped.
        const rest = SCENE_ORDER.filter((id) => id !== first);
        const warm = async () => {
          for (const id of rest) {
            const srcs = sceneSources(id);
            const decoded = await Promise.all(srcs.map((src) => loadImage(src)));
            for (let i = 0; i < srcs.length; i++) {
              if (cancelled) return;
              await new Promise((r) => requestAnimationFrame(r));
              upload(srcs[i], decoded[i]);
            }
            loaded.add(id);
            if (pending === id) apply(id);
          }
          if (!cancelled) onReadyRef.current?.();
        };
        const idle = (window as unknown as { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback;
        if (idle) idle(() => void warm());
        else window.setTimeout(() => void warm(), 300);
      })
      .catch(() => setFallback(true));

    return () => {
      cancelled = true;
      gsap.ticker.remove(tick);
      ro.disconnect();
      host.removeEventListener('pointermove', onPointerMove);
      host.removeEventListener('touchend', askTilt);
      window.removeEventListener('deviceorientation', onTilt);
      el.removeEventListener('webglcontextlost', onLost);
      // No loseContext(): React StrictMode remounts reuse this canvas and a lost context cannot be recreated.
      switchTo.current = () => undefined;
      textures.forEach((t) => gl.deleteTexture(t));
      gl.deleteProgram(progImage);
      gl.deleteProgram(progFx);
      gl.deleteProgram(progAir);
      gl.deleteBuffer(quad);
    };
  }, []);

  if (fallback) {
    // No WebGL: a static, flat stack of the same layers.
    return (
      <div className={className} aria-hidden="true">
        {[...SCENES[scene], BOAT].map((l) => (
          <img
            key={l.id}
            src={l.src}
            alt=""
            draggable={false}
            className="absolute left-1/2 w-[110%] -translate-x-1/2 select-none"
            style={{ top: `${l.rect[1] * 100}%`, height: `${l.rect[3] * 100}%` }}
          />
        ))}
      </div>
    );
  }
  return <canvas ref={canvas} className={className} style={{ visibility: 'hidden' }} aria-hidden="true" />;
}

export default HeroScene;

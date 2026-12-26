import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { TrackedFace } from '../types';
import { RawFaceDetection, updateTrackedFaces } from '../hooks/useSpatialFaceTracker';
import { HandTips, Pt, Quad, QuadTracker, quadFromHands, pointInQuad } from './quad';
import { Detector } from './detector';
import { Pose, glide } from './glide';
import { BuiltinKind, HeadRig, addCharacterLights, buildBuiltinHead } from './rig';
import {
  BUILTIN_CHARACTERS,
  CharacterDef,
  getCharacterBlob,
  listCharacters,
} from './characters';
import { describeFace, warmUp, listEnrolments, match } from './recognise';

export interface Person {
  faceId: string;
  name: string | null;
  characterId: string | null;
  box: { x: number; y: number; width: number; height: number };
}

export type CompositorMode = 'window' | 'stay';

/** What one video frame produced, in normalised camera coordinates. */
export interface FrameDetections {
  faces: RawFaceDetection[];
  hands: HandTips[];
}

const BUILTIN_IDS: Record<string, BuiltinKind> = { fox: 'fox', bunny: 'bunny' };
/** Recognition runs at most this often for one face. */
const RECOGNISE_INTERVAL_MS = 1000;
/** Crop around the face (as a multiple of the face box) given to the recogniser. */
const RECOGNISE_CROP_FACTOR = 1.8;

/** How long a hidden face may stay away and still get its character back. */
const RETURN_MS = 10_000;

interface FaceState {
  faceId: string;
  characterId: string | null;
  /** True once the person (or the page) picked a character by hand. Recognition then never overrides it. */
  manual: boolean;
  /** True when the current character came from recognition, so it can be cleared again. */
  recognisedCharacter: boolean;
  name: string | null;
  stayed: boolean;
  lastRecogniseAt: number;
  inflight: boolean;
}

/** A user character loaded from IndexedDB, ready to be turned into a head. */
type LoadedAsset =
  | { kind: 'glb'; def: CharacterDef; scene: THREE.Group }
  | { kind: 'image'; def: CharacterDef; texture: THREE.Texture; aspect: number };

interface FaceRig {
  key: string;
  rig: HeadRig;
  /** Images follow the head's position, scale and roll only: they have no jaw or blink. */
  rollOnly: boolean;
}

export class Compositor {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly gl: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.OrthographicCamera;
  private source: HTMLVideoElement | HTMLCanvasElement | null = null;
  private mode: CompositorMode = 'window';
  private running = false;
  private raf = 0;
  private nextFaceId = { current: 1 };
  private tracks: TrackedFace[] = [];
  private faceStates = new Map<string, FaceState>();
  private rigs = new Map<string, FaceRig>();
  private assets = new Map<string, Promise<LoadedAsset>>();
  private assetDefs = new Map<string, CharacterDef>();
  private assetErrors = new Map<string, string>();
  private quadTracker = new QuadTracker();
  private listeners = new Set<(people: Person[]) => void>();
  private detectors: Detector<unknown>[] = [];
  /** Newest finds, waiting for the next picture. Null means nothing new. */
  private newFaces: RawFaceDetection[] | null = null;
  private newHands: HandTips[] | null = null;
  private rawQuad: Quad | null = null;
  private departed: { characterId: string; name: string | null; at: number } | null = null;
  private poses = new Map<string, Pose>();
  private lastDrawAt = 0;
  private syntheticSource: ((nowMs: number) => FrameDetections) | null = null;
  private stats = { frames: 0, lastFpsAt: 0, fps: 0 };
  private cropCanvas = document.createElement('canvas');

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas is not available');
    this.ctx = ctx;
    const glCanvas = document.createElement('canvas');
    this.gl = new THREE.WebGLRenderer({
      canvas: glCanvas,
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
    });
    this.gl.setClearColor(0x000000, 0);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1000, 1000);
    this.camera.position.set(0, 0, 10);
    addCharacterLights(this.scene);
  }

  async start(source: HTMLVideoElement | HTMLCanvasElement): Promise<void> {
    this.source = source;
    if (source instanceof HTMLVideoElement) {
      this.canvas.width = source.videoWidth || 640;
      this.canvas.height = source.videoHeight || 480;
    } else {
      this.canvas.width = source.width;
      this.canvas.height = source.height;
    }
    if (!this.syntheticSource && source instanceof HTMLVideoElement) {
      await this.loadDetectors(source);
      if (this.source !== source) return;
    }
    this.gl.setSize(this.canvas.width, this.canvas.height, false);
    this.running = true;
    this.stats.lastFpsAt = performance.now();
    this.loop();
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.detectors.forEach((d) => d.stop());
    this.detectors = [];
    this.newFaces = null;
    this.newHands = null;
    this.rawQuad = null;
    this.source = null;
  }

  setMode(m: CompositorMode): void {
    this.mode = m;
    this.faceStates.forEach((s) => (s.stayed = false));
  }

  /**
   * Picks the character for a face by hand. This choice is kept: recognition never overrides it.
   * Any character id works, including user characters added to IndexedDB.
   */
  setCharacterFor(faceId: string, characterId: string | null): void {
    const st = this.stateFor(faceId);
    st.characterId = characterId;
    st.manual = true;
    st.recognisedCharacter = false;
    this.dropRig(faceId);
    if (characterId !== null) void this.assetFor(characterId);
  }

  onPeople(cb: (people: Person[]) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  captureStream(fps: number): MediaStream {
    return this.canvas.captureStream(fps);
  }

  /** Measured composed frames per second (updated about once a second). */
  get fps(): number {
    return this.stats.fps;
  }

  /** Why a user character could not be loaded, if it failed. */
  characterError(characterId: string): string | null {
    return this.assetErrors.get(characterId) ?? null;
  }

  /**
   * Takes face descriptors of one tracked face from the live source, for enrolment.
   * Resolves with `count` samples taken about `gapMs` apart. Rejects when the face is not
   * seen clearly enough within the time limit.
   */
  async collectSamples(faceId: string, count = 5, gapMs = 400): Promise<number[][]> {
    const samples: number[][] = [];
    // Loading comes first, so that a slow first start does not use up the time to see the face.
    await warmUp();
    const deadline = performance.now() + 15000;
    while (samples.length < count) {
      if (performance.now() > deadline) {
        throw new Error('Could not see your face clearly. Face the camera with good light and try again.');
      }
      const track = this.tracks.find((t) => t.id === faceId);
      if (track && this.source) {
        const crop = this.cropFace(track);
        const vector = crop ? await describeFace(crop) : null;
        if (vector) samples.push(vector);
      }
      await new Promise((r) => setTimeout(r, gapMs));
    }
    return samples;
  }

  /**
   * TEST HOOK ONLY. Replaces MediaPipe with synthetic per-frame detections so a browser
   * test can feed known hands and a known face. Pass null to restore the real detectors.
   */
  setSyntheticDetectionsForTest(source: ((nowMs: number) => FrameDetections) | null): void {
    this.syntheticSource = source;
  }

  /** Frees what a lost face used. A choice made by hand is kept for a while in case the face returns. */
  private forgetFace(id: string, now: number): void {
    const st = this.faceStates.get(id);
    if (st?.manual && st.characterId) this.departed = { characterId: st.characterId, name: st.name, at: now };
    this.poses.delete(id);
    this.faceStates.delete(id);
    this.dropRig(id);
  }

  /**
   * A face that was hidden for a moment comes back as a new one. With one person in the picture
   * it is safe to give the earlier choice back. With two it could go to the wrong one.
   */
  private takeBack(now: number): { characterId: string; name: string | null } | null {
    const d = this.departed;
    this.departed = null;
    return d && this.tracks.length === 1 && now - d.at < RETURN_MS ? d : null;
  }

  private stateFor(faceId: string, now = performance.now()): FaceState {
    let st = this.faceStates.get(faceId);
    if (!st) {
      const back = this.takeBack(now);
      st = {
        faceId,
        characterId: back?.characterId ?? null,
        manual: back !== null,
        recognisedCharacter: false,
        name: back?.name ?? null,
        stayed: false,
        lastRecogniseAt: -Infinity,
        inflight: false,
      };
      this.faceStates.set(faceId, st);
    }
    return st;
  }

  private dropRig(faceId: string): void {
    const old = this.rigs.get(faceId);
    if (old) {
      old.rig.dispose();
      this.rigs.delete(faceId);
    }
  }

  private async loadDetectors(video: HTMLVideoElement): Promise<void> {
    const faces = new Detector<RawFaceDetection>('faces', (found) => {
      this.newFaces = found;
      this.drawWhenHidden();
    });
    const hands = new Detector<HandTips>('hands', (found) => {
      this.newHands = found;
    });
    this.detectors = [faces, hands] as Detector<unknown>[];
    await Promise.all(this.detectors.map((d) => d.load()));
    this.detectors.forEach((d) => d.watch(video));
  }

  /** A page in the background gets no animation frames, but a call must keep moving. */
  private drawWhenHidden(): void {
    if (this.running && document.hidden) this.draw();
  }

  private loop = (): void => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.loop);
    this.draw();
  };

  private draw(): void {
    const now = performance.now();
    if (this.syntheticSource) {
      const made = this.syntheticSource(now);
      this.newFaces = made.faces;
      this.newHands = made.hands;
    }
    if (this.newFaces) {
      this.tracks = updateTrackedFaces(
        this.tracks,
        this.newFaces,
        null,
        () => undefined,
        this.nextFaceId,
        now,
        { width: this.canvas.width, height: this.canvas.height }
      );
      this.newFaces = null;
    }
    if (this.newHands) {
      this.rawQuad = quadFromHands(this.newHands, this.canvas.width / Math.max(this.canvas.height, 1));
      this.newHands = null;
    }
    // Between two finds the last corners stay the target, so the window glides instead of stopping.
    this.compose(this.quadTracker.update(this.rawQuad, now), now);
    this.updateStats(now);
  }

  private updateStats(now: number): void {
    this.stats.frames++;
    if (now - this.stats.lastFpsAt >= 1000) {
      this.stats.fps = (this.stats.frames * 1000) / (now - this.stats.lastFpsAt);
      this.stats.frames = 0;
      this.stats.lastFpsAt = now;
    }
  }

  private compose(quad: Quad | null, now: number): void {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!this.source) return;

    // 1. The camera (or test) picture, unchanged.
    ctx.drawImage(this.source, 0, 0, W, H);

    const people: Person[] = [];
    const elapsed = now - this.lastDrawAt;
    this.lastDrawAt = now;
    for (const id of this.poses.keys()) if (!this.tracks.some((t) => t.id === id)) this.forgetFace(id, now);
    for (const found of this.tracks) {
      const st = this.stateFor(found.id, now);
      const pose = glide(this.poses.get(found.id), found, elapsed);
      this.poses.set(found.id, pose);
      const track: TrackedFace = { ...found, ...pose };
      const cx = track.center.x;
      const cy = track.center.y;
      const box = { x: track.box.xMin, y: track.box.yMin, width: track.box.width, height: track.box.height };
      this.maybeRecognise(found, st, now);
      people.push({ faceId: track.id, name: st.name, characterId: st.characterId, box });

      const inside = quad ? pointInQuad({ x: cx, y: cy }, quad) : false;
      if (this.mode === 'stay' && inside) st.stayed = true;
      const replace = st.characterId !== null && (this.mode === 'stay' ? st.stayed : quad !== null);
      if (!replace || !st.characterId) continue;

      const headPx = { x: cx * W, y: cy * H };
      const radius = ((box.width * W) / 1.75) * 1.3;
      const clipQuad = this.mode === 'window' ? quad : null;
      this.drawHead(track, st.characterId, headPx, radius, clipQuad, W, H);
    }
    this.emitPeople(people);

    // 2. Window outline and fingertip dots.
    if (quad) this.drawWindowOverlay(quad, W, H);
  }

  /** Copies the face area (with some margin) from the source into a reusable canvas. */
  private cropFace(track: TrackedFace): HTMLCanvasElement | null {
    const src = this.source;
    if (!src) return null;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const b = track.box;
    const cx = (b.xMin + b.width / 2) * W;
    const cy = (b.yMin + b.height / 2) * H;
    const side = Math.max(b.width * W, b.height * H) * RECOGNISE_CROP_FACTOR;
    const sx = Math.max(0, cx - side / 2);
    const sy = Math.max(0, cy - side / 2);
    const sw = Math.min(W - sx, side);
    const sh = Math.min(H - sy, side);
    if (sw <= 1 || sh <= 1) return null;
    const out = Math.min(320, Math.round(sw));
    this.cropCanvas.width = out;
    this.cropCanvas.height = Math.round((out * sh) / sw);
    const cctx = this.cropCanvas.getContext('2d');
    if (!cctx) return null;
    cctx.drawImage(src, sx, sy, sw, sh, 0, 0, this.cropCanvas.width, this.cropCanvas.height);
    return this.cropCanvas;
  }

  /**
   * Recognition for one unnamed face, at most once per second. Runs in the background so the
   * picture never waits for it. A choice made by hand is never overwritten.
   */
  private maybeRecognise(track: TrackedFace, st: FaceState, now: number): void {
    if (st.manual || st.inflight || now - st.lastRecogniseAt < RECOGNISE_INTERVAL_MS) return;
    st.lastRecogniseAt = now;
    st.inflight = true;
    void (async () => {
      try {
        const enrolled = await listEnrolments();
        if (enrolled.length === 0) return;
        const crop = this.cropFace(track);
        const vector = crop ? await describeFace(crop) : null;
        if (st.manual) return;
        const result = vector ? await match(vector) : null;
        if (result) {
          st.name = result.name;
          st.characterId = result.characterId;
          st.recognisedCharacter = true;
          void this.assetFor(result.characterId);
        } else {
          st.name = null;
          if (st.recognisedCharacter) {
            st.characterId = null;
            st.recognisedCharacter = false;
          }
        }
      } catch (err) {
        this.assetErrors.set('recognition', err instanceof Error ? err.message : String(err));
      } finally {
        st.inflight = false;
      }
    })();
  }

  /** Returns the loaded asset for a character, or null while it loads (or if it cannot load). */
  private assetFor(characterId: string): Promise<LoadedAsset> | null {
    if (BUILTIN_IDS[characterId]) return null;
    let p = this.assets.get(characterId);
    if (!p) {
      p = this.loadAsset(characterId).catch((err) => {
        this.assets.delete(characterId);
        this.assetErrors.set(characterId, err instanceof Error ? err.message : String(err));
        throw err;
      });
      this.assets.set(characterId, p);
      p.catch(() => undefined);
    }
    return p;
  }

  private async loadAsset(characterId: string): Promise<LoadedAsset> {
    const defs = await listCharacters();
    const def = defs.find((d) => d.id === characterId);
    if (!def) throw new Error('This character was removed.');
    this.assetDefs.set(characterId, def);
    const blob = await getCharacterBlob(characterId);
    if (!blob) throw new Error('The character file is missing from this device.');
    if (def.kind === 'glb') {
      const gltf = await new GLTFLoader().parseAsync(await blob.arrayBuffer(), '');
      return { kind: 'glb', def, scene: gltf.scene };
    }
    const bitmap = await createImageBitmap(blob);
    const texture = new THREE.Texture(bitmap as unknown as HTMLImageElement);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    return { kind: 'image', def, texture, aspect: bitmap.width / Math.max(bitmap.height, 1) };
  }

  private clipTo(quad: Quad | null, W: number, H: number): void {
    if (!quad) return;
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(quad[0].x * W, quad[0].y * H);
    for (let i = 1; i < 4; i++) ctx.lineTo(quad[i].x * W, quad[i].y * H);
    ctx.closePath();
    ctx.clip();
  }

  private drawHead(
    track: TrackedFace,
    characterId: string,
    head: { x: number; y: number },
    radius: number,
    clip: Quad | null,
    W: number,
    H: number
  ): void {
    const ctx = this.ctx;
    // Cover the person's own head with a blurred copy of the same area, under the character.
    ctx.save();
    this.clipTo(clip, W, H);
    ctx.beginPath();
    ctx.ellipse(head.x, head.y, radius * 1.25, radius * 1.32, 0, 0, Math.PI * 2);
    ctx.clip();
    ctx.filter = 'blur(10px)';
    const sx = Math.max(0, head.x - radius * 1.6);
    const sy = Math.max(0, head.y - radius * 1.7);
    const sw = Math.min(W - sx, radius * 3.2);
    const sh = Math.min(H - sy, radius * 3.4);
    if (this.source && sw > 0 && sh > 0) {
      ctx.drawImage(this.source, sx, sy, sw, sh, sx, sy, sw, sh);
    }
    ctx.filter = 'none';
    ctx.restore();

    // Character: rendered into the WebGL layer, then placed under the same clip.
    const faceRig = this.rigFor(track.id, characterId);
    if (!faceRig) return;
    const def = this.defFor(characterId);
    const scale = radius * def.scale;
    const { root } = faceRig.rig;
    root.position.set(head.x - W / 2, -(head.y - H / 2) - def.offsetY * radius, 0);
    root.scale.setScalar(scale);
    const r = track.rotation;
    if (faceRig.rollOnly) {
      root.rotation.set(0, 0, -r.roll);
    } else {
      root.rotation.set(r.pitch, r.yaw, -r.roll);
    }
    const bs = track.blendshapes ?? {};
    faceRig.rig.update({
      jawOpen: bs['jawOpen'] ?? 0,
      // The picture is not mirrored: the person's right eye is on the left of it.
      blinkL: bs['eyeBlinkRight'] ?? 0,
      blinkR: bs['eyeBlinkLeft'] ?? 0,
      browUp: bs['browInnerUp'] ?? 0,
    });
    this.camera.left = -W / 2;
    this.camera.right = W / 2;
    this.camera.top = H / 2;
    this.camera.bottom = -H / 2;
    this.camera.updateProjectionMatrix();
    this.scene.add(root);
    if (this.gl.domElement.width !== W || this.gl.domElement.height !== H) this.gl.setSize(W, H, false);
    this.gl.clear();
    this.gl.render(this.scene, this.camera);
    this.scene.remove(root);

    ctx.save();
    this.clipTo(clip, W, H);
    ctx.drawImage(this.gl.domElement, 0, 0, W, H);
    ctx.restore();
  }

  private defFor(characterId: string): CharacterDef {
    const builtin = BUILTIN_CHARACTERS.find((c) => c.id === characterId);
    if (builtin) return builtin;
    return this.assetDefs.get(characterId) ?? { id: characterId, name: characterId, kind: 'image', scale: 1, offsetY: 0, accent: '#7c83ff' };
  }

  /** The head rig for a face and character, or null while a user character is still loading. */
  private rigFor(faceId: string, characterId: string): FaceRig | null {
    const key = `${faceId}:${characterId}`;
    const existing = this.rigs.get(faceId);
    if (existing && existing.key === key) return existing;
    this.dropRig(faceId);

    const builtin = BUILTIN_IDS[characterId];
    if (builtin) {
      const rig = buildBuiltinHead(builtin);
      const rec: FaceRig = { key, rig, rollOnly: false };
      this.rigs.set(faceId, rec);
      return rec;
    }
    // User characters: load first, then build. Nothing is drawn for a face until then.
    const cached = this.assetReady(characterId);
    if (!cached) return null;
    const rec: FaceRig = { key, rig: buildAssetRig(cached), rollOnly: cached.kind === 'image' };
    this.rigs.set(faceId, rec);
    return rec;
  }

  private readyAssets = new Map<string, LoadedAsset>();

  private assetReady(characterId: string): LoadedAsset | null {
    const ready = this.readyAssets.get(characterId);
    if (ready) return ready;
    const p = this.assets.get(characterId);
    if (!p) {
      void this.assetFor(characterId);
      return null;
    }
    void p.then((a) => this.readyAssets.set(characterId, a)).catch(() => undefined);
    return null;
  }

  private drawWindowOverlay(quad: Quad, W: number, H: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(quad[0].x * W, quad[0].y * H);
    for (let i = 1; i < 4; i++) ctx.lineTo(quad[i].x * W, quad[i].y * H);
    ctx.closePath();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(235, 238, 255, 0.85)';
    ctx.stroke();
    ctx.fillStyle = 'rgba(235, 238, 255, 0.95)';
    for (const p of quad as Pt[]) {
      ctx.beginPath();
      ctx.arc(p.x * W, p.y * H, 4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private emitPeople(people: Person[]): void {
    for (const cb of this.listeners) cb(people);
  }
}

/** Turns a loaded user character into a head rig. Glb is fitted to a 2-unit head; images are a flat plane. */
function buildAssetRig(asset: LoadedAsset): HeadRig {
  const root = new THREE.Group();
  if (asset.kind === 'glb') {
    const obj = asset.scene.clone(true);
    const box = new THREE.Box3().setFromObject(obj);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1e-6);
    const s = 2 / maxDim;
    obj.scale.setScalar(s);
    obj.position.set(-center.x * s, -center.y * s, -center.z * s);
    root.add(obj);
    return { root, update: () => undefined, dispose: () => undefined };
  }
  const w = asset.aspect >= 1 ? 2 : 2 * asset.aspect;
  const h = asset.aspect >= 1 ? 2 / asset.aspect : 2;
  const geo = new THREE.PlaneGeometry(w, h);
  const mat = new THREE.MeshBasicMaterial({ map: asset.texture, transparent: true, depthWrite: false });
  root.add(new THREE.Mesh(geo, mat));
  return {
    root,
    update: () => undefined,
    dispose: () => {
      geo.dispose();
      mat.dispose();
    },
  };
}

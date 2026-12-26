import type { DetectorKind, DetectorRequest } from './detector.worker';

/** Width of the picture the detectors see. The models work on far smaller crops anyway. */
const DETECT_WIDTH = 640;

/** Runs one MediaPipe detector beside the page, so that the picture never waits for it. */
export class Detector<T> {
  private worker: Worker | null = null;
  private timer = 0;
  private lastTime = 0;

  constructor(
    private readonly kind: DetectorKind,
    private readonly onFound: (found: T[]) => void
  ) {}

  /** Loads the model. Rejects with a readable error when that fails. */
  load(): Promise<void> {
    const worker = new Worker(new URL('./detector.worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    return new Promise((resolve, reject) => {
      worker.onerror = (e) => reject(new Error(e.message || `The ${this.kind} detector could not start`));
      worker.onmessage = (e: MessageEvent<{ type: string; message?: string }>) => {
        if (e.data.type === 'ready') resolve();
        else reject(new Error(e.data.message ?? `The ${this.kind} detector could not start`));
      };
      this.send({ type: 'init', kind: this.kind });
    });
  }

  /** Looks at the newest picture again and again, one at a time. */
  watch(video: HTMLVideoElement): void {
    const worker = this.worker;
    if (!worker) return;
    let shown = -1;
    const next = async () => {
      if (this.worker !== worker) return;
      if (video.readyState < 2 || video.currentTime === shown) {
        this.timer = window.setTimeout(next, 8);
        return;
      }
      shown = video.currentTime;
      try {
        const width = Math.min(DETECT_WIDTH, video.videoWidth);
        const height = Math.round((width * video.videoHeight) / video.videoWidth);
        const frame = await createImageBitmap(video, { resizeWidth: width, resizeHeight: height });
        this.lastTime = Math.max(this.lastTime + 1, performance.now());
        this.send({ type: 'frame', frame, time: this.lastTime }, [frame]);
      } catch {
        // The camera was just switched or stopped: try again with the next picture.
        this.timer = window.setTimeout(next, 100);
      }
    };
    worker.onmessage = (e: MessageEvent<{ type: string; found?: T[]; message?: string }>) => {
      if (e.data.type === 'found') this.onFound(e.data.found ?? []);
      else console.warn(`[${this.kind}]`, e.data.message);
      void next();
    };
    void next();
  }

  stop(): void {
    window.clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = null;
  }

  private send(msg: DetectorRequest, transfer: Transferable[] = []): void {
    this.worker?.postMessage(msg, transfer);
  }
}

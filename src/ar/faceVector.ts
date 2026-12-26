/** Turns a face picture into its 128 numbers, in a background worker on this device. */
let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (v: number[] | null) => void; reject: (e: Error) => void }>();

function failAll(message: string): void {
  waiting.forEach((w) => w.reject(new Error(message)));
  waiting.clear();
  worker?.terminate();
  worker = null;
}

function ask(picture: ImageBitmap | null): Promise<number[] | null> {
  if (!worker) {
    worker = new Worker(new URL('./recognise.worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = (e) => failAll(e.message || 'Recognition could not start.');
    worker.onmessage = (e: MessageEvent<{ id: number; vector?: number[] | null; error?: string }>) => {
      const w = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      if (e.data.error) w?.reject(new Error(e.data.error));
      else w?.resolve(e.data.vector ?? null);
    };
  }
  const id = nextId++;
  const target = worker;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    target.postMessage({ id, picture }, picture ? [picture] : []);
  });
}

/** Loads the models ahead of the first face. */
export async function warmUp(): Promise<void> {
  await ask(null);
}

/** The 128 numbers of the one face in the picture, or null when no face is clear enough. */
export async function describeFace(input: HTMLCanvasElement | HTMLVideoElement): Promise<number[] | null> {
  return ask(await createImageBitmap(input));
}

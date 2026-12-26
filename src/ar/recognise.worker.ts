/// <reference lib="webworker" />
import * as faceapi from '@vladmandic/face-api';

const MODELS = '/models/face-api';
const scope = self as unknown as DedicatedWorkerGlobalScope;

interface TfBackend {
  setBackend(name: string): Promise<boolean>;
  ready(): Promise<void>;
}

/** face-api expects a page. This gives it the same things from the worker. */
function prepare(): void {
  const none = class {};
  faceapi.env.setEnv({
    Canvas: OffscreenCanvas,
    CanvasRenderingContext2D: OffscreenCanvasRenderingContext2D,
    Image: none,
    ImageData,
    Video: none,
    createCanvasElement: () => new OffscreenCanvas(1, 1),
    createImageElement: () => new none(),
    createVideoElement: () => new none(),
    fetch: (url: string, init?: RequestInit) => fetch(url, init),
    readFile: () => Promise.reject(new Error('not available')),
  } as unknown as Parameters<typeof faceapi.env.setEnv>[0]);
}

let ready: Promise<void> | null = null;

function load(): Promise<void> {
  ready ??= (async () => {
    prepare();
    const tf = faceapi.tf as unknown as TfBackend;
    // The processor needs no long start. The graphics chip would first compile for many seconds.
    await tf.setBackend(new URLSearchParams(scope.location.search).get('backend') ?? 'cpu');
    await tf.ready();
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(MODELS),
      faceapi.nets.faceLandmark68TinyNet.loadFromUri(MODELS),
      faceapi.nets.faceRecognitionNet.loadFromUri(MODELS),
    ]);
  })().catch((err) => {
    ready = null;
    throw err;
  });
  return ready;
}

scope.onmessage = async (event: MessageEvent<{ id: number; picture: ImageBitmap | null }>) => {
  const { id, picture } = event.data;
  try {
    await load();
    let vector: number[] | null = null;
    if (picture) {
      const canvas = new OffscreenCanvas(picture.width, picture.height);
      canvas.getContext('2d')?.drawImage(picture, 0, 0);
      picture.close();
      const found = await faceapi
        .detectSingleFace(
          canvas as unknown as HTMLCanvasElement,
          new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.5 })
        )
        .withFaceLandmarks(true)
        .withFaceDescriptor();
      vector = found ? Array.from(found.descriptor) : null;
    }
    scope.postMessage({ id, vector });
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};

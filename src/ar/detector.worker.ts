/// <reference lib="webworker" />
import { FaceLandmarker, FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

export type DetectorKind = 'hands' | 'faces';
export type DetectorRequest = { type: 'init'; kind: DetectorKind } | { type: 'frame'; frame: ImageBitmap; time: number };

const scope = self as unknown as DedicatedWorkerGlobalScope & { import?: (url: string) => Promise<void> };

// MediaPipe starts its runtime with importScripts, which module workers do not have.
// It then falls back to this function. The script comes from our own server only.
scope.import = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url}`);
  (0, eval)(await res.text());
};

let detect: ((frame: ImageBitmap, time: number) => unknown) | null = null;

async function init(kind: DetectorKind): Promise<void> {
  const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
  if (kind === 'hands') {
    const hands = await HandLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: '/mediapipe/models/hand_landmarker.task', delegate: 'GPU' },
      runningMode: 'VIDEO',
      // The window needs one pair. While both are followed, the slow search for new hands is skipped.
      numHands: 2,
      minHandDetectionConfidence: 0.45,
      minHandPresenceConfidence: 0.45,
      minTrackingConfidence: 0.45,
    });
    detect = (frame, time) => {
      const r = hands.detectForVideo(frame, time);
      return r.landmarks
        .filter((lms) => lms.length > 8)
        .map((lms, i) => ({
          thumb: { x: lms[4].x, y: lms[4].y },
          index: { x: lms[8].x, y: lms[8].y },
          handedness: r.handedness[i]?.[0]?.categoryName,
        }));
    };
    return;
  }
  const faces = await FaceLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: '/mediapipe/models/face_landmarker.task', delegate: 'GPU' },
    outputFaceBlendshapes: true,
    runningMode: 'VIDEO',
    numFaces: 2,
    minFaceDetectionConfidence: 0.45,
    minFacePresenceConfidence: 0.45,
    minTrackingConfidence: 0.45,
  });
  detect = (frame, time) => {
    const r = faces.detectForVideo(frame, time);
    return r.faceLandmarks.map((landmarks, i) => ({
      landmarks,
      blendshapes: Object.fromEntries((r.faceBlendshapes?.[i]?.categories ?? []).map((c) => [c.categoryName, c.score])),
    }));
  };
}

scope.onmessage = async (event: MessageEvent<DetectorRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'init') {
      await init(msg.kind);
      scope.postMessage({ type: 'ready' });
    } else {
      const found = detect ? detect(msg.frame, msg.time) : [];
      msg.frame.close();
      scope.postMessage({ type: 'found', found });
    }
  } catch (err) {
    scope.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};

import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import {
  createDefaultPortraitLandmarks,
  landmarksFromMediaPipePose,
  type BodyLandmarks,
} from '@cinelan/image-engine';

let landmarkerPromise: Promise<PoseLandmarker | null> | null = null;

async function getPoseLandmarker(): Promise<PoseLandmarker | null> {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      try {
        const vision = await FilesetResolver.forVisionTasks(
          'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/wasm'
        );
        return await PoseLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath:
              'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
            delegate: 'GPU',
          },
          runningMode: 'IMAGE',
          numPoses: 1,
        });
      } catch {
        // Offline LAN or blocked CDN — gracefully fall back to portrait default anchors
        return null;
      }
    })();
  }
  return landmarkerPromise;
}

export interface PoseDetectionResult {
  landmarks: BodyLandmarks;
  detectedByAi: boolean;
  message: string;
}

/**
 * Runs open-source MediaPipe Pose 33-point skeleton detection on a static portrait canvas.
 * Falls back cleanly to centered portrait anchors when offline or if no full-body pose is found.
 */
export async function detectPortraitBodyLandmarks(
  sourceCanvas: HTMLCanvasElement
): Promise<PoseDetectionResult> {
  const detector = await getPoseLandmarker();
  if (!detector) {
    return {
      landmarks: createDefaultPortraitLandmarks(),
      detectedByAi: false,
      message: '当前为离线环境或模型未加载，已使用默认人像腰腿锚点（可手动微调）。',
    };
  }

  try {
    const res = detector.detect(sourceCanvas);
    const pose = res.landmarks?.[0];
    if (!pose || pose.length < 29) {
      return {
        landmarks: createDefaultPortraitLandmarks(),
        detectedByAi: false,
        message: '未检测到完整站姿骨骼，已使用默认人像腰腿锚点。',
      };
    }

    const mapped = landmarksFromMediaPipePose(pose);
    return {
      landmarks: mapped,
      detectedByAi: true,
      message: `MediaPipe Pose 识别成功：腰部 Y=${Math.round(mapped.waistY * 100)}%，髋部 Y=${Math.round(mapped.hipY * 100)}%，脚踝 Y=${Math.round(mapped.ankleY * 100)}%`,
    };
  } catch {
    return {
      landmarks: createDefaultPortraitLandmarks(),
      detectedByAi: false,
      message: '骨骼推理失败，已回退到默认人像腰腿锚点。',
    };
  }
}

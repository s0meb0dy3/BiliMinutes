// 在侧栏本地跑 MediaPipe 人脸检测：对采样帧检测人脸、裁 128×128 头像、在整图上画框+编号。
// 只在扩展里做图像处理，服务端不引任何图像库。
const vendorUrl = (file) => new URL(`../../vendor/mediapipe/${file}`, import.meta.url).href;

let detectorPromise;
function loadDetector() {
  detectorPromise ??= import("../../vendor/mediapipe/vision_bundle.mjs")
    .then(({ FaceDetector }) =>
      FaceDetector.createFromOptions(
        {
          wasmLoaderPath: vendorUrl("vision_wasm_internal.js"),
          wasmBinaryPath: vendorUrl("vision_wasm_internal.wasm"),
        },
        {
          baseOptions: { modelAssetPath: vendorUrl("blaze_face_short_range.tflite"), delegate: "CPU" },
          runningMode: "IMAGE",
          minDetectionConfidence: 0.5,
        },
      ),
    )
    .catch((err) => {
      detectorPromise = undefined;
      throw err;
    });
  return detectorPromise;
}

// 跨多次采帧全局递增，保证候选编号不重复
let candidateSeq = 0;

const clamp = (v) => Math.min(1, Math.max(0, v));

function decode(dataUrl) {
  const img = new Image();
  img.src = dataUrl;
  return img.decode().then(() => img);
}

// 把人脸框向外扩成正方形（留一点肩膀），返回归一化框
function expandedFaceBox([x, y, w, h], padding = 2.2) {
  const side = Math.min(1, Math.max(w, h) * padding);
  const cx = x + w / 2;
  const cy = y + h / 2 + h * 0.15;
  const left = clamp(cx - side / 2);
  const top = clamp(cy - side / 2);
  return [clamp(left), clamp(top), Math.min(side, 1 - left), Math.min(side, 1 - top)];
}

// 从整图裁出 128×128 头像，返回 base64（无前缀）
function cropAvatar(image, box) {
  const [x, y, w, h] = expandedFaceBox(box);
  const left = Math.floor(x * image.naturalWidth);
  const top = Math.floor(y * image.naturalHeight);
  const width = Math.ceil((x + w) * image.naturalWidth) - left;
  const height = Math.ceil((y + h) * image.naturalHeight) - top;
  if (width <= 0 || height <= 0) throw new Error("无效的人脸区域");
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  canvas.getContext("2d").drawImage(image, left, top, width, height, 0, 0, 128, 128);
  return canvas.toDataURL("image/jpeg", 0.9).split(",")[1];
}

// 在整图上给每张脸画框 + 编号，返回 base64（无前缀）
function annotate(image, faces) {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  ctx.lineWidth = Math.max(2, Math.round(canvas.width / 320));
  ctx.font = `${Math.max(14, Math.round(canvas.width / 40))}px sans-serif`;
  ctx.textBaseline = "top";
  for (const { candidateId, box } of faces) {
    const [x, y, w, h] = box;
    const px = x * canvas.width;
    const py = y * canvas.height;
    const pw = w * canvas.width;
    const ph = h * canvas.height;
    ctx.strokeStyle = "#4f9fd0";
    ctx.strokeRect(px, py, pw, ph);
    const label = candidateId;
    const tw = ctx.measureText(label).width;
    const th = parseInt(ctx.font, 10);
    ctx.fillStyle = "rgba(79,159,208,0.9)";
    ctx.fillRect(px, Math.max(0, py - th - 2), tw + 8, th + 4);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(label, px + 4, Math.max(0, py - th - 1));
  }
  return canvas.toDataURL("image/jpeg", 0.8).split(",")[1];
}

// 输入 [{ timeMs, dataUrl }]，输出 { frames:[{ timeMs, image, faces:[{candidateId,box,score,avatar}] }] }
export async function detectAndCrop(frames) {
  const detector = await loadDetector();
  const withFaces = [];
  for (const f of frames) {
    if (!f?.dataUrl) continue;
    let image;
    try {
      image = await decode(f.dataUrl);
    } catch {
      continue;
    }
    const detections = detector.detect(image).detections || [];
    const faces = [];
    for (const det of detections) {
      const bb = det.boundingBox;
      if (!bb) continue;
      const x = clamp(bb.originX / image.naturalWidth);
      const y = clamp(bb.originY / image.naturalHeight);
      const r = clamp((bb.originX + bb.width) / image.naturalWidth);
      const b = clamp((bb.originY + bb.height) / image.naturalHeight);
      if (r <= x || b <= y) continue;
      faces.push({ box: [x, y, r - x, b - y], score: det.categories?.[0]?.score ?? 1 });
    }
    if (faces.length) withFaces.push({ timeMs: f.timeMs, image, faces });
  }

  // 从有脸的帧里挑最多 3 张：首 / 中 / 尾
  let picked;
  if (withFaces.length <= 3) picked = withFaces;
  else picked = [withFaces[0], withFaces[Math.floor((withFaces.length - 1) / 2)], withFaces[withFaces.length - 1]];

  const out = [];
  for (const frame of picked) {
    const faces = [];
    for (const face of frame.faces) {
      const candidateId = `c${++candidateSeq}`;
      let avatar;
      try {
        avatar = cropAvatar(frame.image, face.box);
      } catch {
        continue;
      }
      faces.push({ candidateId, box: face.box, score: face.score, avatar });
    }
    if (!faces.length) continue;
    out.push({ timeMs: frame.timeMs, image: annotate(frame.image, faces), faces });
  }
  return { frames: out };
}

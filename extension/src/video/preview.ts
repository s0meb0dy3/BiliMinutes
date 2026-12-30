// B 站的进度条预览由按时间排列的拼图和一份秒级时间表组成。
interface VideoShot {
  image: string[];
  index: number[];
  img_x_len: number;
  img_y_len: number;
  img_x_size: number;
  img_y_size: number;
}

interface Tile {
  ms: number;
  sheet: number;
  x: number;
  y: number;
}

interface ChapterRange {
  ms: number;
  endMs: number;
}

export function chapterFrames(shot: VideoShot, chapters: ChapterRange[], pointTimes: number[] = []): Tile[][] {
  const { index, img_x_len: columns, img_y_len: rows } = shot;
  // [0, 0, 5, ...] 的首项是占位，第二个 0 才对应第一格。帧间距并不固定。
  const times = index[0] === 0 && index[1] === 0 ? index.slice(1) : index;
  const tiles = times.map((sec, k) => ({
    ms: sec * 1000,
    sheet: Math.floor(k / (columns * rows)),
    x: (k % columns) * shot.img_x_size,
    y: (Math.floor(k / columns) % rows) * shot.img_y_size,
  }));

  // 最后一帧常早于视频结尾，末章也用阅读页的实际时间范围。
  return chapters.map(({ ms: start, endMs: end }) => {
    const inside = tiles.filter(tile => tile.ms >= start && tile.ms < end);
    if (!inside.length) return [];
    // 优先取本章第一条看点原句中间的画面，过暗时在同一张拼图上换个位置。
    const nearest = (target: number) => inside.reduce((a, b) =>
      Math.abs(a.ms - target) <= Math.abs(b.ms - target) ? a : b);
    const third = (end - start) / 3;
    const target = pointTimes.find(ms => ms >= start && ms < end) ?? start + third;
    const first = nearest(target);
    const other = nearest(target < (start + end) / 2 ? end - third : start + third);
    return other !== first && other.sheet === first.sheet ? [first, other] : [first];
  });
}

// 使用会话自己的分 P，切换浏览器标签不会影响正在阅读的总结。
async function getShots(key: string, chapters: ChapterRange[], pointTimes: number[], signal: AbortSignal) {
  const [bvid, cid] = key.split(':');
  const query = new URLSearchParams({ bvid, cid, index: '1' });
  const response = await fetch(`https://api.bilibili.com/x/player/videoshot?${query}`, { credentials: 'omit', signal });
  const { code, data } = await response.json();
  if (code !== 0 || !data?.index?.length || !data.image?.length) return;
  const shot: VideoShot = data;
  return { shot, frames: chapterFrames(shot, chapters, pointTimes) };
}

// 只检查裁好的小图，跳过近乎全黑的过场画面。
function tooDark(ctx: CanvasRenderingContext2D) {
  const { width, height } = ctx.canvas;
  const { data } = ctx.getImageData(0, 0, width, height);
  let total = 0;
  for (let i = 0; i < data.length; i += 4) total += data[i] + data[i + 1] + data[i + 2];
  return total / (width * height * 3) < 25;
}

async function loadSheet(path: string, signal: AbortSignal) {
  const url = new URL(path, 'https://api.bilibili.com');
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.hdslb.com')) return;
  const response = await fetch(url, {
    credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  if (response.ok) return createImageBitmap(await response.blob());
}

function drawPreview(canvas: HTMLCanvasElement, bitmap: ImageBitmap, shot: VideoShot, tiles: Tile[]) {
  const ctx = canvas.getContext('2d')!;
  for (const { x, y } of tiles) {
    ctx.drawImage(bitmap, x, y, shot.img_x_size, shot.img_y_size, 0, 0, canvas.width, canvas.height);
    if (!tooDark(ctx)) {
      canvas.dataset.ready = '';
      return;
    }
  }
}

export function observePreviews(key: string, chapters: ChapterRange[], pointTimes: number[], canvases: HTMLCanvasElement[]) {
  const controller = new AbortController();
  const { signal } = controller;
  const visible = new Set<Element>();
  let loading = false;
  let previews: { shot: VideoShot; frames: Tile[][] } | undefined;
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) visible.add(entry.target);
      else visible.delete(entry.target);
    }
    if (visible.size && !loading) void render();
  });

  // 只在章节进入视野时取图。拼图逐张解码，同一张上的章节一起裁好。
  async function render() {
    loading = true;
    previews ??= await getShots(key, chapters, pointTimes, signal).catch(() => undefined);
    if (!previews || signal.aborted) return observer.disconnect();
    const { shot, frames } = previews;
    while (visible.size && !signal.aborted) {
      const first = canvases.findIndex(canvas => visible.has(canvas));
      const sheet = frames[first][0]?.sheet;
      const group = frames.flatMap((tiles, i) => tiles[0]?.sheet === sheet ? [i] : []);
      for (const i of group) {
        observer.unobserve(canvases[i]);
        visible.delete(canvases[i]);
      }
      if (sheet === undefined) continue;
      // 配图失败只保留时间，不影响文字、跳转和其他章节。
      const bitmap = await loadSheet(shot.image[sheet], signal).catch(() => undefined);
      if (!bitmap) continue;
      try {
        if (signal.aborted) return;
        for (const i of group) drawPreview(canvases[i], bitmap, shot, frames[i]);
      } finally {
        bitmap.close();
      }
    }
    loading = false;
  }

  canvases.forEach(canvas => observer.observe(canvas));
  return () => {
    observer.disconnect();
    controller.abort();
    for (const canvas of canvases) delete canvas.dataset.ready;
  };
}

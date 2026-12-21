// 段落化：存储是句子级 cue，展示时按「说话人轮次」分段，同一个人较长的发言再按约 250 字合并（整句不切）。
import type { Cue } from '../types';
const charCount = (text: string) => Array.from(text).length;

function speakerTurns(cues: Cue[]) {
  const turns: Cue[][] = [];
  for (const cue of cues) {
    const last = turns.at(-1);
    if (last && last[0].speakerId === cue.speakerId) last.push(cue);
    else turns.push([cue]);
  }
  return turns;
}

export function paragraphize(cues: Cue[], { targetChars = 250 } = {}) {
  const paragraphs: { id: string; speakerId: string; startMs: number; endMs: number; cues: Cue[] }[] = [];
  for (const turn of speakerTurns(cues)) {
    let group: Cue[] = [];
    let count = 0;
    let endMs = 0;
    const flush = () => {
      if (!group.length) return;
      paragraphs.push({
        id: `p${paragraphs.length + 1}`,
        speakerId: group[0].speakerId,
        startMs: group[0].startMs,
        endMs,
        cues: group,
      });
      group = [];
      count = 0;
      endMs = 0;
    };
    for (const cue of turn) {
      const size = charCount(cue.text);
      // 超过目标字数、或加进来会更远离目标时，先收一段
      if (group.length && (count >= targetChars || Math.abs(count + size - targetChars) > Math.abs(count - targetChars))) flush();
      group.push(cue);
      count += size;
      if (cue.endMs > endMs) endMs = cue.endMs;
    }
    flush();
  }
  return paragraphs;
}

// 播放到 timeMs 时命中的句子 id；在句子之间的空隙返回 null（不 highlighted）
export function activeCueAt(cues: Cue[], timeMs: number) {
  let low = 0;
  let high = cues.length - 1;
  let candidate = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (cues[mid].startMs <= timeMs) {
      candidate = mid;
      low = mid + 1;
    } else high = mid - 1;
  }
  if (candidate < 0) return null;
  const cue = cues[candidate];
  return timeMs < cue.endMs ? String(cue.id) : null;
}

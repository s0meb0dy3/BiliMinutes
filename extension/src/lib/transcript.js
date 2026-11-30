// 段落化：存储是句子级 cue，展示时按「说话人轮次」分段，同一个人较长的发言再按约 250 字合并（整句不切）。
const charCount = (text) => Array.from(text).length;

function speakerTurns(cues) {
  const turns = [];
  for (const cue of cues) {
    if (!turns.length || turns.at(-1)[0].speakerId !== cue.speakerId) turns.push([]);
    turns.at(-1).push(cue);
  }
  return turns;
}

export function paragraphize(cues, { targetChars = 250 } = {}) {
  const paragraphs = [];
  for (const turn of speakerTurns(cues)) {
    let group = [];
    let count = 0;
    const flush = () => {
      if (!group.length) return;
      paragraphs.push({
        id: `p${paragraphs.length + 1}`,
        speakerId: group[0].speakerId,
        startMs: group[0].startMs,
        endMs: Math.max(...group.map((c) => c.endMs)),
        cues: group,
      });
      group = [];
      count = 0;
    };
    for (const cue of turn) {
      const size = charCount(cue.text);
      // 超过目标字数、或加进来会更远离目标时，先收一段
      if (group.length && (count >= targetChars || Math.abs(count + size - targetChars) > Math.abs(count - targetChars))) flush();
      group.push(cue);
      count += size;
    }
    flush();
  }
  return paragraphs;
}

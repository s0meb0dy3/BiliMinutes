export type Frame = { timeMs: number; preview: string };
export type Step = { name: string; text: string; pending: boolean; failed: boolean };
export type AnswerPart = { text: string; ids: string[] };
export type Turn = {
  question: string;
  steps: Step[];
  ids: Set<string>;
  frames: Frame[];
  parts: AnswerPart[];
  error: string;
};

const actions: Record<string, string> = {
  search_transcript: '搜索逐字稿', read_transcript: '阅读上下文', transcribe: '获取逐字稿',
  get_video_info: '查看视频资料', web_search: '联网搜索', upload: '获取音频',
  get_playback_context: '查看播放位置', inspect_video: '查看视频画面',
};

export function createTurn(question: string): Turn {
  return { question, steps: [], ids: new Set(), frames: [], parts: [], error: '' };
}

export function startStep(turn: Turn, name: string) {
  turn.steps.push({ name, text: actions[name] ?? '查阅资料', pending: true, failed: false });
  return turn.steps.at(-1)!;
}

// 实时流和历史回放使用同一套去重规则。失败的查阅不计入回答依据。
export function finishStep(turn: Turn, step: Step, label?: string, ids: string[] = [], failed = false, frames: Frame[] = []) {
  step.pending = false;
  step.failed = failed;
  step.text = failed ? `${step.text}未成功` : label || step.text;
  if (failed) return;
  for (const id of ids) turn.ids.add(id);
  for (const frame of frames) {
    if (frame.preview && !turn.frames.some(item => item.timeMs === frame.timeMs)) turn.frames.push(frame);
  }
}

// 每段文字只能引用生成之前已经读到的原文，不能事后补授权。
export function appendText(turn: Turn, text: string, newPart: boolean) {
  if (!text) return;
  const last = turn.parts.at(-1);
  if (!last || newPart) turn.parts.push({ text, ids: [...turn.ids] });
  else last.text += text;
}

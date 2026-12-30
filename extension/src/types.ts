export interface User { id: string; email: string }
export type View = 'chat' | 'transcript' | 'summary';
export interface Conversation {
  id: string;
  title: string;
  videoId: string;
  videoKey: string;
  videoTitle: string;
  videoPart: string;
}
export interface Video {
  status: string;
  analysisStatus: 'idle' | 'running' | 'failed' | 'ready';
  hasTranscript: boolean;
  summary: string | null;
  summaryFocus?: string | null;
  highlights?: { text: string; cueId: string }[] | null;
  durationMs?: number;
  chapters?: { title: string; cueId: string }[] | null;
  error: string | null;
}
export interface Cue {
  id: string;
  speakerId: string;
  text: string;
  startMs: number;
  endMs: number;
}
export interface Quote { text: string; cueIds: string[]; startMs: number }
export type Labels = Record<string, string>;
export type Speakers = Record<string, { name: string; avatar: string; named: boolean }>;
export interface Transcript {
  cues: Cue[];
  speakers: Labels;
  avatars: Labels;
  translations: Record<string, Labels>;
}
export interface MediaRequest {
  videoId: string;
  videoKey: string;
  requestId: string;
}

export function formatTime(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':');
}

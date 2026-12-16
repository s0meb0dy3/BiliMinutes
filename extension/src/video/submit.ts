import { apiJson } from '../api';

// 扩展仅在服务端无法核验时查询游客接口。不发送 Cookie、签名音轨地址或其他分 P。
async function guestData(path: string) {
  const response = await fetch(`https://api.bilibili.com/x/${path}`, { credentials: 'omit', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`无法确认游客播放权限（HTTP ${response.status}）`);
  const result = await response.json();
  if (result.code !== 0 || !result.data) throw new Error('游客无法获取这段视频');
  return result.data;
}

export async function submitVideo(key: string, signal: AbortSignal) {
  const context = { key };
  try {
    return await apiJson('/videos', { method: 'POST', body: { context }, signal });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'guest_check_required')) throw error;
  }
  const [bvid, cid] = key.split(':');
  const view = await guestData(`web-interface/view?bvid=${bvid}`);
  const page = view.pages.find((part: { cid: number }) => String(part.cid) === cid);
  if (!page || view.bvid !== bvid) throw new Error('分 P 与当前视频不一致');
  const audio = await guestData(`player/playurl?bvid=${bvid}&cid=${cid}&fnval=4048&qn=80`);
  const guest = {
    view: { bvid, title: view.title, desc: view.desc, state: view.state, rights: view.rights,
      owner: { name: view.owner.name, mid: view.owner.mid }, pages: [page] },
    play: { hasAudio: !!audio.dash?.audio?.length, preview: !!audio.is_preview, timelength: audio.timelength },
  };
  return apiJson('/videos', { method: 'POST', body: { context, guest }, signal });
}

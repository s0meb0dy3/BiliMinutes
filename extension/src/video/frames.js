// 人物分析与私人问答都从游客视频流采帧，不读取或操作用户的播放器。
export async function captureFrames(tabId, videoKey, times, width) {
  const [response] = await chrome.scripting.executeScript({
    target: { tabId }, world: 'MAIN', args: [videoKey, times, width],
    func: async (expectedKey, points, maxWidth) => {
      const [bvid, cid] = expectedKey.split(':');
      function checkPage() {
        const video = window.__INITIAL_STATE__?.videoData;
        const part = Number(new URL(location.href).searchParams.get('p') || 1);
        const page = video?.pages?.find(item => item.page === part);
        if (location.pathname.split('/')[2] !== bvid || video?.bvid !== bvid || String(page?.cid) !== cid) {
          throw new Error('页面视频已切换');
        }
      }

      // 不挂载到 DOM；每个请求独享解码器，避免多个采集任务互相跳转。
      const decoder = document.createElement('video');
      decoder.crossOrigin = 'anonymous';
      decoder.preload = 'metadata';
      decoder.muted = true;
      const deadline = AbortSignal.timeout(24000);
      function wait(event) {
        return new Promise((resolve, reject) => {
          const listeners = new AbortController();
          const options = { signal: listeners.signal };
          function stop() {
            listeners.abort();
            reject(new Error('独立视频流加载失败或超时'));
          }
          decoder.addEventListener(event, () => { listeners.abort(); resolve(); }, options);
          decoder.addEventListener('error', stop, options);
          deadline.addEventListener('abort', stop, options);
        });
      }
      try {
        checkPage();
        const params = new URLSearchParams({ bvid, cid, fnval: '4048', qn: '80' });
        const result = await fetch(`https://api.bilibili.com/x/player/playurl?${params}`, {
          credentials: 'omit', signal: deadline,
        });
        const { data } = await result.json();
        const tracks = (data?.dash?.video ?? []).filter(item => decoder.canPlayType(`video/mp4; codecs="${item.codecs}"`));
        const distance = item => Math.abs(item.width - maxWidth) + (item.codecs.startsWith('avc1') ? 0 : 100);
        const track = tracks.sort((left, right) => distance(left) - distance(right))[0];
        if (!track || data.is_preview) throw new Error('没有可用的公开视频流');
        const metadata = wait('loadedmetadata');
        decoder.src = track.baseUrl || track.base_url;
        await metadata;
        const canvas = document.createElement('canvas');
        canvas.width = Math.min(maxWidth, decoder.videoWidth);
        canvas.height = Math.round(canvas.width * decoder.videoHeight / decoder.videoWidth);
        const paint = canvas.getContext('2d');
        const frames = [];
        for (const ms of points) {
          if (ms < 0 || ms > decoder.duration * 1000 + 100) continue;
          const ready = wait('seeked');
          decoder.currentTime = Math.min(ms / 1000, Math.max(0, decoder.duration - 0.05));
          await ready;
          checkPage();
          paint.drawImage(decoder, 0, 0, canvas.width, canvas.height);
          frames.push({ timeMs: Math.round(decoder.currentTime * 1000), dataUrl: canvas.toDataURL('image/jpeg', 0.82) });
        }
        if (!frames.length) throw new Error('采帧时间超出视频范围');
        return { frames };
      } catch (error) {
        return { error: error.message };
      } finally {
        decoder.removeAttribute('src');
        decoder.load();
      }
    },
  });
  if (!response?.result?.frames) throw new Error(response?.result?.error || '采帧失败');
  return response.result.frames;
}

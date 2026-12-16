export function videoUrlFor(videoKey, part) {
  const bvid = String(videoKey ?? "").split(":")[0];
  return bvid ? `https://www.bilibili.com/video/${bvid}${part > 1 ? `?p=${Number(part)}` : ""}` : null;
}

// 会话里的视频信息转成阅读视图需要的结构
export function videoFromConversation(conversation) {
  if (!conversation?.videoId) return null;
  return {
    videoId: conversation.videoId,
    videoKey: conversation.videoKey ?? null,
    videoTitle: conversation.videoTitle || "该视频",
    sourceUrl: videoUrlFor(conversation.videoKey, conversation.videoPart),
  };
}

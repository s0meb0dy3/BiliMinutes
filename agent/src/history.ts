// 归一化对话历史：保证 toolResult 紧跟在发起对应 toolCall 的 assistant 之后。
// 目的：避免 OpenAI 兼容接口报 “tool message 必须响应前面的 tool_calls”。
// - 丢弃没有对应 assistant toolCall 的“野” toolResult；
// - 去掉没有结果的 toolCall（连同空 assistant 一起丢弃）。
// 历史本来就正确时，这个函数基本是恒等变换。
export function normalizeHistory(rows: { content: any }[]): any[] {
  const msgs = rows.map((r) => r.content);

  // toolCallId → toolResult 消息
  const results = new Map<string, any>();
  for (const m of msgs) {
    if (m?.role === "toolResult" && m.toolCallId) results.set(m.toolCallId, m);
  }

  const out: any[] = [];
  for (const m of msgs) {
    if (!m) continue;
    // toolResult 统一挂到 assistant 后面输出，这里跳过
    if (m.role === "toolResult") continue;
    // 空 assistant（通常是被打断/报错的残留）丢弃
    if (m.role === "assistant" && Array.isArray(m.content) && m.content.length === 0) continue;

    const calls = m.role === "assistant" && Array.isArray(m.content)
      ? m.content.filter((b: any) => b.type === "toolCall")
      : [];
    if (calls.length) {
      const answered = calls.filter((b: any) => results.has(b.id));
      if (!answered.length) {
        // 没有任何结果：去掉 toolCall，只保留文本/思考
        const kept = m.content.filter((b: any) => b.type !== "toolCall");
        if (kept.length) out.push({ ...m, content: kept });
        continue;
      }
      const keptIds = new Set(answered.map((b: any) => b.id));
      out.push({ ...m, content: m.content.filter((b: any) => b.type !== "toolCall" || keptIds.has(b.id)) });
      for (const call of answered) out.push(results.get(call.id));
      continue;
    }
    out.push(m);
  }
  return out;
}

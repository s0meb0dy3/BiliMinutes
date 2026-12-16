import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { readFileSync } from "node:fs";
import { LangfuseSpanProcessor } from "@langfuse/otel";
import { propagateAttributes, startActiveObservation, startObservation, type LangfuseSpan, type LangfuseTool, type LangfuseAgent } from "@langfuse/tracing";
import type { AgentTool, StreamFn } from "@earendil-works/pi-agent-core";

let provider: NodeTracerProvider | undefined;

// 只在服务启动时启用；独立脚本和未配置密钥的本地开发不发送数据。
export function initTracing() {
  if (!process.env.LANGFUSE_PUBLIC_KEY || !process.env.LANGFUSE_SECRET_KEY) return;
  const environment = process.env.LANGFUSE_TRACING_ENVIRONMENT || "development";
  const release = process.env.LANGFUSE_RELEASE || JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  const processor = new LangfuseSpanProcessor({ mediaUploadEnabled: true, environment, release });
  provider = new NodeTracerProvider({ spanProcessors: [processor] });
  provider.register();
  console.log(`Langfuse 已启用：${environment} · ${release}`);
}
export async function shutdownTracing() {
  await provider?.forceFlush();
  await provider?.shutdown();
}

// 单次 agent 运行内的可变追踪状态：当前回合 span、当前 generation、是否已记录首 token。
// createAgent 每请求新建一份，随 tracedTools/tracedStream/事件订阅共享，避免并发串味。
export interface TraceTurnState {
  currentTurn?: LangfuseSpan;
  currentGeneration?: any;   // LangfuseGeneration（类型在 SDK 里按 asType 收窄，这里简化）
  generationStarted?: boolean;
}
export function createTraceTurnState(): TraceTurnState {
  return { generationStarted: false };
}

const businessTags = { "chat.turn": "chat", "video.analyze": "analysis", "video.translate": "translation" };

export function traceRun<T>(
  name: keyof typeof businessTags,
  input: unknown,
  ids: { videoId?: string | null; sessionId?: string; userId?: string; metadata?: Record<string, unknown> },
  run: () => Promise<T>,
) {
  if (!provider) return run();
  // 固定带上 videoId，再合并调用方补充的字段（route/model 等）。
  const metadata = { ...(ids.videoId ? { videoId: ids.videoId } : {}), ...(ids.metadata ?? {}) };
  return propagateAttributes({ traceName: name, tags: [businessTags[name]], userId: ids.userId, sessionId: ids.sessionId, metadata }, () =>
    step(name, input, run, "agent"));
}

// 统一的观测封装：有 parent 时手动挂到它下面（让工具落进当前回合），否则用上下文自动挂载。
async function step<T>(
  name: string,
  input: unknown,
  run: () => Promise<T>,
  kind: "agent" | "tool" | "span",
  output: (result: T) => unknown = result => result,
  parent?: LangfuseSpan,
) {
  if (!provider) return run();
  const asType = kind === "agent" ? "agent" : kind === "tool" ? "tool" : "span";

  // 手动创建为 parent 的子观测：parent.startObservation 不会切 active context，故需自己 end()。
  if (parent) {
    const span = parent.startObservation(name, { input } as any, { asType } as any);
    try {
      const result = await run();
      span.update({ output: output(result) } as any);
      return result;
    } catch (err) {
      span.update({ level: "ERROR", statusMessage: String(err) } as any);
      throw err;
    } finally {
      span.end();
    }
  }

  const record = async (span: LangfuseSpan | LangfuseTool | LangfuseAgent) => {
    span.update({ input });
    try {
      const result = await run();
      span.update({ output: output(result) });
      return result;
    } catch (err) {
      span.update({ level: "ERROR", statusMessage: String(err) });
      throw err;
    }
  };
  if (kind === "agent") return startActiveObservation(name, record, { asType: "agent" });
  if (kind === "tool") return startActiveObservation(name, record, { asType: "tool" });
  return startActiveObservation(name, record);
}

export function traceStep<T>(name: string, input: unknown, run: () => Promise<T>) { return step(name, input, run, "span"); }

export function tracedTools(tools: AgentTool[], state?: TraceTurnState): AgentTool[] {
  if (!provider) return tools;
  return tools.map(tool => ({ ...tool, execute: async (...args) => {
    // 仅在工具实际执行时加标签，避免把所有支持看图的问答都算成视觉请求。
    const vision = tool.name === "inspect_video" || tool.name === "inspect_faces";
    // 若在某个回合内，工具挂到该回合 chain 下；否则退回 agent 上下文。
    // 仅日志使用 data URI；模型仍收到 pi 原生的图片块。
    const execute = () => step(tool.name, { toolCallId: args[0], arguments: args[1] }, () => tool.execute(...args), "tool", raw => ({ ...raw,
      content: raw.content.map(block => block.type === "image" ? { type: "image_url", image_url: { url: `data:${block.mimeType};base64,${block.data}` } } : block) }), state?.currentTurn);
    return vision ? propagateAttributes({ tags: ["vision"] }, execute) : execute();
  } }));
}

export function tracedStream(stream: StreamFn, state?: TraceTurnState): StreamFn {
  if (!provider) return stream;
  return async (model, context, options) => {
    const attrs: any = { model: model.id };
    // 把能拿到的采样参数一并报上去，便于在 Langfuse 里区分不同调用。
    const modelParameters: Record<string, unknown> = {};
    const opts = options as any;
    if (opts?.temperature !== undefined) modelParameters.temperature = opts.temperature;
    if (opts?.maxTokens !== undefined) modelParameters.maxTokens = opts.maxTokens;
    if (opts?.reasoning !== undefined) modelParameters.reasoning = opts.reasoning;
    if (Object.keys(modelParameters).length) attrs.modelParameters = modelParameters;

    // 有当前回合则挂到回合 chain 下，否则挂到当前 active context（agent）。
    const parent = state?.currentTurn;
    const generation: any = parent
      ? parent.startObservation("llm-call", attrs, { asType: "generation" })
      : startObservation("llm-call", attrs, { asType: "generation" });
    if (state) { state.currentGeneration = generation; state.generationStarted = false; }

    try {
      const events = await stream(model, context, { ...options, onPayload: async (payload, selectedModel) => {
        const modified = await options?.onPayload?.(payload, selectedModel);
        generation.update({ input: modified ?? payload });
        return modified;
      } });
      // result() 监听最终消息，不消费发给聊天界面的流。
      void events.result().then(message => {
        const { input, output, cacheRead, cacheWrite, totalTokens, cost } = message.usage;
        generation.update({
          // usage 各桶互斥：pi-ai 的 input 已剔除 cache，cacheRead/cacheWrite 单独成桶。
          usageDetails: { input, output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite, total: totalTokens },
          // pi-ai 已按模型目录价算好美元成本，直接上报；Langfuse 不再依赖其内置价格库。
          ...(cost ? { costDetails: { input: cost.input, output: cost.output, cache_read_input_tokens: cost.cacheRead, cache_creation_input_tokens: cost.cacheWrite, total: cost.total } } : {}),
          output: message.content,
          ...(message.errorMessage ? { level: "ERROR", statusMessage: message.errorMessage } : {}),
        });
      }).catch(err => generation.update({ level: "ERROR", statusMessage: String(err) })).finally(() => generation.end());
      return events;
    } catch (err) {
      generation.update({ level: "ERROR", statusMessage: String(err) }).end();
      throw err;
    }
  };
}

// 订阅 agent 事件：维护「回合」层级（每个回合 = 一次模型调用 + 其工具），并记录 TTFT。
export function subscribeTraceTurns(agent: { subscribe: (listener: (event: any) => void | Promise<void>) => unknown }, state: TraceTurnState) {
  if (!provider) return;
  let turnIndex = 0;
  agent.subscribe((event: any) => {
    if (event.type === "turn_start") {
      turnIndex += 1;
      state.currentGeneration = undefined;
      state.generationStarted = false;
      // 此刻 active context 就是 traceRun 里的 agent span，故回合 span 挂在 agent 下。
      state.currentTurn = startObservation(`turn-${turnIndex}`, {}, { asType: "chain" }) as any;
    } else if (event.type === "message_update") {
      // 首个内容增量即首 token，记录 TTFT（completionStartTime）。
      // 兼容 *_start 与 *_delta 两种事件形态，取最先到达的一个。
      const ev = event.assistantMessageEvent;
      const firstTokenTypes = ["text_start", "thinking_start", "toolcall_start", "text_delta", "thinking_delta", "toolcall_delta"];
      if (!state.generationStarted && state.currentGeneration && firstTokenTypes.includes(ev.type)) {
        state.currentGeneration.update({ completionStartTime: new Date().toISOString() });
        state.generationStarted = true;
      }
    } else if (event.type === "turn_end" || event.type === "agent_end") {
      // 回合结束；agent_end 兜底处理异常中断时未关闭的回合 span。
      (state.currentTurn as any)?.end();
      state.currentTurn = undefined;
      state.currentGeneration = undefined;
    }
  });
}

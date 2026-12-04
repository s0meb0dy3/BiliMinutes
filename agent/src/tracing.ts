import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { LangfuseSpanProcessor } from "@langfuse/otel";
import { propagateAttributes, startActiveObservation, startObservation, type LangfuseSpan, type LangfuseTool, type LangfuseAgent } from "@langfuse/tracing";
import type { AgentTool, StreamFn } from "@earendil-works/pi-agent-core";

let provider: NodeTracerProvider | undefined;

// 只在服务启动时启用；独立脚本和未配置密钥的本地开发不发送数据。
export function initTracing() {
  if (!process.env.LANGFUSE_PUBLIC_KEY || !process.env.LANGFUSE_SECRET_KEY) return;
  provider = new NodeTracerProvider({ spanProcessors: [new LangfuseSpanProcessor({ mediaUploadEnabled: true })] });
  provider.register();
}
export async function shutdownTracing() {
  await provider?.forceFlush();
  await provider?.shutdown();
}

export function traceRun<T>(name: string, input: unknown, ids: { videoId?: string | null; sessionId?: string; userId?: string }, run: () => Promise<T>) {
  if (!provider) return run();
  return propagateAttributes({ traceName: name, userId: ids.userId, sessionId: ids.sessionId, metadata: ids.videoId ? { videoId: ids.videoId } : {} }, () =>
    step(name, input, run, "agent"));
}

async function step<T>(name: string, input: unknown, run: () => Promise<T>, kind: "agent" | "tool" | "span", output: (result: T) => unknown = result => result) {
  if (!provider) return run();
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

export function tracedTools(tools: AgentTool[]): AgentTool[] {
  if (!provider) return tools;
  return tools.map(tool => ({ ...tool, execute: async (...args) => {
    // 仅日志使用 data URI；模型仍收到 pi 原生的图片块。
    return step(tool.name, { toolCallId: args[0], arguments: args[1] }, () => tool.execute(...args), "tool", raw => ({ ...raw,
      content: raw.content.map(block => block.type === "image" ? { type: "image_url", image_url: { url: `data:${block.mimeType};base64,${block.data}` } } : block) }));
  } }));
}

export function tracedStream(stream: StreamFn): StreamFn {
  if (!provider) return stream;
  return async (model, context, options) => {
    const generation = startObservation(model.id, { model: model.id }, { asType: "generation" });
    try {
      const events = await stream(model, context, { ...options, onPayload: async (payload, selectedModel) => {
        const modified = await options?.onPayload?.(payload, selectedModel);
        generation.update({ input: modified ?? payload });
        return modified;
      } });
      // result() 监听最终消息，不消费发给聊天界面的流。
      void events.result().then(message => {
        const { input, output, cacheRead, cacheWrite, totalTokens } = message.usage;
        generation.update({ output: message.content, usageDetails: { input, output, cacheRead, cacheWrite, total: totalTokens },
          ...(message.errorMessage ? { level: "ERROR", statusMessage: message.errorMessage } : {}) });
      }).catch(err => generation.update({ level: "ERROR", statusMessage: String(err) })).finally(() => generation.end());
      return events;
    } catch (err) {
      generation.update({ level: "ERROR", statusMessage: String(err) }).end();
      throw err;
    }
  };
}

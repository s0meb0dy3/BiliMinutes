// 创建 Agent：模型 + 工具 + 提示词。默认是通用助手；视频会话可传入自定义提示词与工具。
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { createModels } from "@earendil-works/pi-ai";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { tools as defaultTools } from "./tools.ts";
import { tracedTools, tracedStream } from "./tracing.ts";

const DEFAULT_SYSTEM_PROMPT =
  "你是一个简洁的中文助手。需要最新信息或不确定时调用 web_search 联网搜索。";

export interface CreateAgentOptions {
  systemPrompt?: string;
  tools?: AgentTool[];
  thinkingLevel?: any;
}

export function createAgent(messages: any[] = [], options: CreateAgentOptions = {}): Agent {
  // 注册 DeepSeek provider；密钥由 pi-ai 自动从环境变量 DEEPSEEK_API_KEY 读取。
  const models = createModels();
  models.setProvider(deepseekProvider());
  const model = models.getModel("deepseek", "deepseek-flash")!;

  return new Agent({
    initialState: {
      systemPrompt: options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT,
      model,
      tools: tracedTools(options.tools ?? defaultTools),
      thinkingLevel: options.thinkingLevel ?? "high",
      messages,   // 历史消息（完整消息对象数组），用于恢复上下文
    },
    streamFn: tracedStream(models.streamSimple.bind(models)),
  });
}

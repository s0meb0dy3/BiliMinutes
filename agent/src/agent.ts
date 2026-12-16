// 创建 Agent：模型 + 工具 + 提示词。默认是通用助手；视频会话可传入自定义提示词与工具。
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { models, taskModels } from "./ai/models.ts";
import { tools as defaultTools } from "./chat/tools.ts";
import { tracedTools, tracedStream, createTraceTurnState, subscribeTraceTurns } from "./tracing.ts";

const DEFAULT_SYSTEM_PROMPT =
  "你是一个简洁的中文助手。需要最新信息或不确定时调用 web_search 联网搜索。";

export interface CreateAgentOptions {
  systemPrompt?: string;
  tools?: AgentTool[];
  thinkingLevel?: any;
}

export function createAgent(task: "chat" | "analysis", messages: any[] = [], options: CreateAgentOptions = {}): Agent {
  const model = taskModels[task];

  // 每次 createAgent 新建一份追踪状态：回合 span 与 generation 由它共享。
  const turnState = createTraceTurnState();
  const agent = new Agent({
    initialState: {
      systemPrompt: options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT,
      model,
      tools: tracedTools(options.tools ?? defaultTools, turnState),
      thinkingLevel: options.thinkingLevel ?? (model.reasoning ? "high" : "off"),
      messages,   // 历史消息（完整消息对象数组），用于恢复上下文
    },
    streamFn: tracedStream(models.streamSimple.bind(models), turnState),
  });
  // 订阅自己发出的事件，维护「回合」层级并记录 TTFT（未启用追踪时为空操作）。
  subscribeTraceTurns(agent, turnState);
  return agent;
}

import { createModels } from "@earendil-works/pi-ai";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { parseModel } from "../config.ts";

// 只注册项目接入的服务商。模型目录和请求协议由 pi-ai 维护。
export const models = createModels();
models.setProvider(deepseekProvider());
models.setProvider(openaiProvider());

export function selectModels(env: NodeJS.ProcessEnv) {
  function select(name: string) {
    const { provider, id } = parseModel(name, env[name] ?? "deepseek:deepseek-flash");
    const model = models.getModel(provider, id);
    if (!model) throw new Error(`${name} 未接入该模型：${provider}:${id}`);
    return model;
  }

  const chat = select("CHAT_MODEL");
  const analysis = select("ANALYSIS_MODEL");
  const translation = select("TRANSLATION_MODEL");
  if (!analysis.input.includes("image")) throw new Error("ANALYSIS_MODEL 必须支持图片输入，才能识别人物");
  return { chat, analysis, translation };
}

// 进程启动时确定选型，运行期间不会因为配置变化切换到另一模型。
export const taskModels = selectModels(process.env);

export function checkModelKeys() {
  for (const model of Object.values(taskModels)) {
    const key = `${model.provider.toUpperCase()}_API_KEY`;
    if (!process.env[key]?.trim()) throw new Error(`未配置 ${key}`);
  }
}

// 翻译是一次普通模型调用，不需要 Agent。两种 API 的 JSON 输出参数不同。
export async function generateTranslation(systemPrompt: string, input: string) {
  const model = taskModels.translation;
  const response = await models.completeSimple(model, {
    systemPrompt,
    messages: [{ role: "user", content: input, timestamp: Date.now() }],
  }, {
    maxTokens: 8192,
    onPayload(payload) {
      const format = { type: "json_object" };
      Object.assign(payload as object, model.api === "openai-responses"
        ? { text: { format } }
        : { response_format: format });
    },
  });
  if (response.errorMessage) throw new Error(response.errorMessage);
  return response.content.filter(block => block.type === "text").map(block => block.text).join("");
}

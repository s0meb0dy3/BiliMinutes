import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const config = parseEnv(readFileSync(process.env.BILI_TEST_ENV, 'utf8'));
for (const name of ['DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'BAILIAN_API_KEY', 'BAILIAN_MODEL',
  'CHAT_MODEL', 'ANALYSIS_MODEL', 'TRANSLATION_MODEL', 'ASR_MODEL',
  'LANGFUSE_BASE_URL', 'LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY', 'LANGFUSE_RELEASE']) {
  if (config[name]) process.env[name] = config[name];
}
// 测试进程复用开发项目密钥，但绝不沿用开发环境标签。
process.env.LANGFUSE_TRACING_ENVIRONMENT = 'e2e';

// 仅 412 测试替换后端的 B 站请求，扩展、模型和 ASR 仍走真实服务。
const realFetch = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(input.url ?? input);
  if (process.env.E2E_MODE === '412' && url.hostname === 'api.bilibili.com') return Promise.resolve(new Response('', { status: 412 }));
  if (url.pathname.endsWith('/asr/transcription')) console.log('E2E ASR');
  if (['api.deepseek.com', 'api.openai.com'].includes(url.hostname)) console.log('E2E LLM');
  return realFetch(input, options);
};

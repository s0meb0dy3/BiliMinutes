// 仅 412 测试替换后端的 B 站请求，扩展、模型和 ASR 仍走真实服务。
const realFetch = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(input.url ?? input);
  if (process.env.E2E_MODE === '412' && url.hostname === 'api.bilibili.com') return Promise.resolve(new Response('', { status: 412 }));
  if (url.pathname.endsWith('/asr/transcription')) console.log('E2E ASR');
  if (['api.deepseek.com', 'api.openai.com'].includes(url.hostname)) console.log('E2E LLM');
  return realFetch(input, options);
};

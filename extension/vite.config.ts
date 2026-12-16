import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode }) => {
  // 地址、目录和权限同源生成，不从项目根目录读取后端环境变量。
  const targets = {
    development: { label: 'DEV', dir: 'extension-local', api: 'http://127.0.0.1:3100' },
    e2e: { label: 'E2E', dir: 'extension-e2e', api: 'http://127.0.0.1:3101' },
    production: { label: '', dir: 'extension', api: loadEnv(mode, '.', 'VITE_API_BASE').VITE_API_BASE || 'https://minutes.peteryao.cn/api' },
  };
  const target = targets[mode as keyof typeof targets];
  if (!target) throw new Error(`未知构建环境：${mode}`);
  const api = new URL(target.api);
  if (!target.label && api.protocol !== 'https:') throw new Error('正式版需要 HTTPS 后端');
  const outDir = `../dist/${target.dir}`;
  return {
  define: { 'import.meta.env.VITE_API_BASE': JSON.stringify(target.api.replace(/\/$/, '')) },
  base: './',
  plugins: [vue(), tailwindcss(), {
    name: 'extension-assets',
    buildStart() {
      for (const file of ['manifest.json', 'background.js', 'icons', 'vendor']) this.addWatchFile(file);
    },
    // MV3 后台、图标和 MediaPipe 文件保持原始路径，不交给打包器转换。
    writeBundle() {
      const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
      if (target.label) manifest.name += ` ${target.label}`;
      manifest.action.default_title = `打开 ${manifest.name}`;
      manifest.host_permissions.push(`${api.protocol}//${api.hostname}/*`);
      writeFileSync(`${outDir}/manifest.json`, JSON.stringify(manifest, null, 2));
      for (const file of ['background.js', 'icons', 'vendor']) {
        cpSync(file, `${outDir}/${file}`, { recursive: true });
      }
    },
  }],
  build: {
    outDir, emptyOutDir: true, target: 'chrome116',
    rollupOptions: { input: 'sidepanel.html' },
  },
  };
});

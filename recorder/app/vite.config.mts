import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwind from '@tailwindcss/vite';

// The recorder app. `npm run dev` serves it with hot reload and proxies the API to a running
// record.py (SHOW_AND_TELL_PORT, default 47615); `npm run build` writes ../dist, which record.py
// serves (SHOW_AND_TELL_UI=vue), so people using the skill never need Node.
const api = `http://127.0.0.1:${process.env.SHOW_AND_TELL_PORT || 47615}`;
export default defineConfig({
  root: import.meta.dirname,
  base: '/',
  plugins: [vue({ template: { compilerOptions: { isCustomElement: (tag) => tag === 'ui-button' || tag.startsWith('st-') } } }), tailwind()],
  build: { outDir: '../dist', emptyOutDir: true, sourcemap: true, target: 'es2022' },
  server: {
    port: 5173,
    proxy: Object.fromEntries(['/api', '/canvas', '/media', '/kit.js', '/vendor', '/claude-spark.png', '/settings'].map((p) => [p, { target: api, changeOrigin: false }])),
  },
});

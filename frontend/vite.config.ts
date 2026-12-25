import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/** The first screen may load this much, compressed. A build that needs more fails. */
const FIRST_LOAD_KB = { js: 230, css: 25 };
const sizeLimit = (): Plugin => ({
  name: 'size-limit',
  generateBundle(_, bundle) {
    const size = { js: 0, css: 0 };
    const seen = new Set<string>();
    const zip = (x: string | Uint8Array) => gzipSync(x).length / 1024;
    const add = (name: string) => {
      const part = bundle[name];
      if (!part || seen.has(name)) return;
      seen.add(name);
      if (part.type === 'asset') {
        size.css += zip(part.source);
        return;
      }
      size.js += zip(part.code);
      part.imports.forEach(add);
      part.viteMetadata?.importedCss.forEach(add);
    };
    for (const part of Object.values(bundle)) if (part.type === 'chunk' && part.isEntry) add(part.fileName);
    const text = `First load, compressed: ${size.js.toFixed(0)} of ${FIRST_LOAD_KB.js} KB scripts, ${size.css.toFixed(0)} of ${FIRST_LOAD_KB.css} KB styles`;
    if (size.js > FIRST_LOAD_KB.js || size.css > FIRST_LOAD_KB.css)
      this.error(`${text}. Load the new part later with lazy(), or drop it.`);
    this.info(text);
  },
});

export default defineConfig({
  plugins: [react(), sizeLimit()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  css: { preprocessorOptions: { scss: { additionalData: "@use '@/styles/mixins' as *;\n" } } },
  server: { port: 5173, strictPort: true },
  build: { sourcemap: false, assetsInlineLimit: 0, chunkSizeWarningLimit: 800 },
  test: {
    environment: 'jsdom',
    pool: 'threads',
    maxWorkers: '50%',
    testTimeout: 15_000,
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.{ts,tsx}'],
    css: { modules: { classNameStrategy: 'non-scoped' } },
  },
});

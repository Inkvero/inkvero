import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type UserConfig } from 'vite';

// The packages are resolved from source, so the app always matches the working tree without building them first.
// The runtime files (pdf.js worker and data, fonts, OCR) are copied into public/inkvero/ by the predev / prebuild
// scripts, which is what a host application does with `npx inkvero-copy-assets`.
const src = (p: string) => fileURLToPath(new URL('../../packages/' + p, import.meta.url));

const config: UserConfig = defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^@inkvero\/pdf-editor\/style\.css$/, replacement: src('pdf-editor/src/styles/index.css') },
      { find: /^@inkvero\/pdf-viewer\/style\.css$/, replacement: src('pdf-viewer/src/styles/index.css') },
      { find: /^@inkvero\/pdf-editor$/, replacement: src('pdf-editor/src/index.ts') },
      { find: /^@inkvero\/pdf-viewer$/, replacement: src('pdf-viewer/src/index.ts') },
    ],
  },
  // imported lazily by the editor; listed so the dev server does not reload the page the first time they are used
  optimizeDeps: { include: ['tesseract.js', '@pdf-lib/fontkit', 'node-forge'] },
});

export default config;

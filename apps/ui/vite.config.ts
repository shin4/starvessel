import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'exclude-diagnostics',
      apply: 'build',
      generateBundle(_, bundle) {
        for (const output of Object.values(bundle)) {
          if (output.type !== 'chunk') continue;
          if (output.moduleIds.some((id) => /[\\/](fixture-client|M0SpikePanel|useFpsMeter|m0Spike)\.tsx?$/.test(id))
            || /m0Spike|m0-spike-panel|start-stress-btn|sk-demo-|starvessel-csp-probe/.test(output.code)) {
            this.error('Desktop builds must not include fixtures or verification tools.');
          }
        }
      },
    },
  ],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: '127.0.0.1',
  },
  preview: {
    port: 1420,
    strictPort: true,
    host: '127.0.0.1',
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/__tests__/setup.ts'],
    include: ['src/__tests__/**/*.test.{ts,tsx}'],
  },
});

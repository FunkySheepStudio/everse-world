import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  server: {
    host: '0.0.0.0',
    proxy: {
      '/api/overpass': {
        target: 'http://127.0.0.1:12345',
        rewrite: path => path.replace(/^\/api\/overpass/, '/api/interpreter')
      }
    }
  },
  preview: { host: '0.0.0.0' },
  optimizeDeps: {
    include: ['three', 'three/webgpu', 'three/tsl']
  },
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('index.html', import.meta.url)),
        benchmark: fileURLToPath(new URL('webgpu-benchmark.html', import.meta.url))
      }
    }
  }
});

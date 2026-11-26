import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    proxy: {
      '/api/overpass': {
        target: 'http://127.0.0.1:12345',
        changeOrigin: true,
        rewrite: path => path.replace(/^\/api\/overpass/, '/api/interpreter')
      }
    }
  }
});

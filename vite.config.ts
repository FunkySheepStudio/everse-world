import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '0.0.0.0',
    proxy: {
      '/api/overpass': {
        target: 'http://127.0.0.1:12345',
        changeOrigin: true,
        rewrite: path => path.replace(/^\/api\/overpass/, '/api/interpreter')
      }
    }
  }
});

import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(() => {
    return {
      server: {
        port: 3000,
        host: '0.0.0.0',
        allowedHosts: ['.ngrok-free.app', 'ngrok-free.app'],
        watch: {
          // E2E recordings are written here while dev server runs — watching
          // them crashes vite's fs watcher on Windows (EBUSY).
          ignored: ['**/playwright-videos/**'],
        },
        proxy: {
          '/api': {
            target: 'http://localhost:3006',
            changeOrigin: true,
            secure: false,
          },
        },
      },
      plugins: [react()],
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});

import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';

// Tauri expects a fixed port (devUrl in src-tauri/tauri.conf.json).
export default defineConfig({
  plugins: [tailwindcss(), solid()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: { target: 'chrome120' },
});

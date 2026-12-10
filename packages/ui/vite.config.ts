import solid from '@solidjs/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

// Tauri expects a fixed port (devUrl in src-tauri/tauri.conf.json), optionally overridden
// via VITE_PORT for side-by-side isolated dev instances.
const port = Number(process.env.VITE_PORT ?? 1420);

export default defineConfig({
  plugins: [tailwindcss(), solid()],
  clearScreen: false,
  server: { port, strictPort: true },
  build: { target: 'chrome120' },
});

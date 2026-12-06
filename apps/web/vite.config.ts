import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    // ESP32 Flash 有限，建置時留意體積
    reportCompressedSize: true,
    chunkSizeWarningLimit: 400,
  },
});

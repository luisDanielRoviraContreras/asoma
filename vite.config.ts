import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

// La misma interfaz para la ventana de escritorio y para los invitados que entran desde el navegador.
export default defineConfig({
  plugins: [vue()],
  clearScreen: false,
  server: {
    port: 5174,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
    // Para probar como invitado en http://localhost:5174/r/<sala> con la app o `examples/servidor` en marcha.
    proxy: { '/ws': { target: 'ws://127.0.0.1:47600', ws: true } },
  },
  build: { target: ['es2022', 'safari16', 'chrome110', 'firefox115'], sourcemap: false },
})

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Variables (en app/.env.local, que no se sube a git):
 *   DOMO_URL=https://domo.tu-dominio.com   la app publicada: de ahí se toma el video (go2rtc) en desarrollo
 *   DOMO_API=…        (opcional) usar la API de otro lado en vez del backend local (127.0.0.1:8091)
 *   DOMO_GO2RTC=…     (opcional) go2rtc directo, p. ej. http://127.0.0.1:11984 con un túnel ssh
 *
 * La casa del modelo 3D: si existe src/modelo/data-local/ (la tuya, fuera de git) se usa esa;
 * si no, la de ejemplo de src/modelo/data-ejemplo/.
 */
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), 'DOMO_'), ...process.env };
  const local = fileURLToPath(new URL('./src/modelo/data-local', import.meta.url));
  const ejemplo = fileURLToPath(new URL('./src/modelo/data-ejemplo', import.meta.url));
  const go2rtc = env.DOMO_GO2RTC ?? env.DOMO_URL ?? 'http://127.0.0.1:1984';

  return {
    plugins: [react()],
    resolve: { alias: { '@casa': existsSync(local) ? local : ejemplo } },
    server: {
      port: 5180,
      host: true,
      proxy: {
        '/api': env.DOMO_API ? { target: env.DOMO_API, changeOrigin: true, secure: true } : 'http://127.0.0.1:8091',
        '/go2rtc': { target: go2rtc, changeOrigin: true, ws: true, secure: true },
      },
    },
  };
});

import express from 'express';
import compression from 'compression';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handlePowerAutomateProxy } from './api/power-automate-proxy';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const nginxPort = process.env.NGINX_PORT ? Number(process.env.NGINX_PORT) : null;
const envPort = process.env.PORT ? Number(process.env.PORT) : null;
const defaultPort = Number(process.env.DEFAULT_APP_PORT || 3000);
const PORT = envPort && envPort !== nginxPort ? envPort : defaultPort;
const isProduction = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  // ضغط gzip للملفات النصية (JS/CSS/HTML/SVG) — كان السيرفر بيبعت الحزم
  // خام (حزمة الدخول لوحدها 1MB+) فكان أول تحميل تقيل على الموبايل.
  app.use(compression({ threshold: 1024 }));
  app.use(express.json({ limit: '15mb' }));

  app.post('/api/power-automate-proxy', async (req, res) => {
    await handlePowerAutomateProxy(req, res);
  });

  if (isProduction) {
    const distDir = path.resolve(__dirname, 'dist');
    // ملفات assets أسماؤها فيها hash للمحتوى، فتخزينها سنة كاملة آمن:
    // المتصفح ما يعيدش تنزيل نفس الملف مع كل فتح، والنسخة الجديدة اسم جديد.
    // index.html وsw.js يفضلوا بدون كاش طويل عشان التحديث يوصل.
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true' || Boolean(process.env.NGINX_PORT);
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ...(hmrDisabled ? { hmr: false } : {}),
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

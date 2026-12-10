import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type AiEngineId,
  getConfiguredEngines,
} from './src/server/aiProviders.ts';
import {
  runMaritimeIntelligenceSearch,
  verifyEmailsWithWebSearch,
} from './src/server/maritimeSearch.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'marsa-maritime-intel' });
});

app.get('/api/engines', (_req, res) => {
  res.json({ configured: getConfiguredEngines() });
});

app.post('/api/maritime/search', async (req, res) => {
  try {
    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    const queryType =
      req.body?.queryType === 'vessel' || req.body?.queryType === 'company'
        ? req.body.queryType
        : 'auto';
    const engines = Array.isArray(req.body?.engines)
      ? (req.body.engines as AiEngineId[])
      : undefined;

    if (!query || query.length < 2) {
      res.status(400).json({
        error: 'يرجى إدخال اسم سفينة أو شركة ملاحة بحرية لا يقل عن حرفين.',
      });
      return;
    }

    if (query.length > 180) {
      res.status(400).json({
        error: 'نص البحث طويل جداً. يرجى إدخال اسم السفينة أو الشركة بشكل مختصر.',
      });
      return;
    }

    const result = await runMaritimeIntelligenceSearch({
      query,
      queryType,
      engines,
    });
    res.json(result);
  } catch (err: unknown) {
    const errorObj = err as { status?: number; message?: string };
    const status = typeof errorObj?.status === 'number' ? errorObj.status : 500;
    const rawMessage = errorObj?.message || 'Unexpected error during maritime search';
    console.error('[Maritime Search Error]', rawMessage);

    let userMessage = rawMessage;
    if (status === 403 || rawMessage.includes('API_KEY_INVALID') || rawMessage.includes('PERMISSION_DENIED')) {
      userMessage = 'يرجى التحقق من صلاحية مفتاح API في لوحة الإعدادات (Settings > Secrets).';
    } else if (status === 429 || rawMessage.includes('RESOURCE_EXHAUSTED')) {
      userMessage = 'تم تجاوز حد الطلبات المؤقت لمحرك البحث الذكي. يرجى الانتظار لحظات والمحاولة مجدداً.';
    } else if (status === 503 || rawMessage.includes('UNAVAILABLE') || rawMessage.includes('high demand')) {
      userMessage = 'محرك البحث يشهد ضغطاً مؤقتاً، يرجى إعادة المحاولة بعد لحظات.';
    }

    res.status(status >= 400 && status < 600 ? status : 500).json({
      error: userMessage,
      details: rawMessage,
    });
  }
});

app.post('/api/email/verify-batch', async (req, res) => {
  try {
    const emailsInput = Array.isArray(req.body?.emails) ? req.body.emails : [];
    const targetDomain =
      typeof req.body?.targetDomain === 'string' ? req.body.targetDomain.trim() : undefined;
    const includeWebCheck = Boolean(req.body?.includeWebCheck);

    const emails = emailsInput
      .filter((item: unknown): item is string => typeof item === 'string')
      .map((s: string) => s.trim())
      .filter(Boolean);

    if (emails.length === 0) {
      res.status(400).json({
        error: 'يرجى إدخال عنوان بريد إلكتروني واحد على الأقل للفحص.',
      });
      return;
    }

    const data = await verifyEmailsWithWebSearch({
      emails,
      targetDomain,
      includeWebCheck,
    });
    res.json(data);
  } catch (err: unknown) {
    const errorObj = err as { message?: string };
    console.error('[Batch Verify Error]', errorObj?.message);
    res.status(500).json({
      error: errorObj?.message || 'فشل فحص البريد الإلكتروني',
    });
  }
});

async function startServer() {
  const distDir = path.resolve(__dirname, 'dist');
  const isProd =
    process.env.NODE_ENV === 'production' ||
    (process.env.npm_lifecycle_event === 'start' && fs.existsSync(distDir));

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Marsa Maritime Intel server running on http://0.0.0.0:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  startServer();
}

export default app;

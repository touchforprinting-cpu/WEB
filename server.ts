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
  diagnoseB2bProviders,
  getConfiguredB2bProviders,
} from './src/server/b2bProviders.ts';
import {
  extractDomainEmailsAndPhones,
  findPersonCorporateEmail,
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
  res.json({
    configured: getConfiguredEngines(),
    b2bProviders: getConfiguredB2bProviders(),
  });
});

app.get('/api/b2b/diagnostics', async (req, res) => {
  try {
    const rawDomain =
      typeof req.query?.domain === 'string' && req.query.domain.trim()
        ? req.query.domain.trim()
        : 'oldendorff.com';
    if (!/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(rawDomain)) {
      res.status(400).json({ error: 'Invalid domain parameter' });
      return;
    }
    const items = await diagnoseB2bProviders(rawDomain);
    res.json({ domain: rawDomain, providers: items });
  } catch {
    res.status(500).json({ error: 'Diagnostics check failed' });
  }
});

const ALLOWED_DEPARTMENTS = new Set([
  'all',
  'management',
  'ship_owner',
  'ship_management',
  'technical',
  'catering',
  'procurement',
  'chartering',
  'operations',
  'crewing',
  'general',
]);

app.post('/api/maritime/search', async (req, res) => {
  try {
    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    const queryType =
      req.body?.queryType === 'vessel' || req.body?.queryType === 'company'
        ? req.body.queryType
        : 'auto';
    const rawDept = typeof req.body?.targetDepartment === 'string' ? req.body.targetDepartment.trim() : 'all';
    const targetDepartment = ALLOWED_DEPARTMENTS.has(rawDept) ? rawDept : 'all';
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
      targetDepartment: targetDepartment as Parameters<typeof runMaritimeIntelligenceSearch>[0]['targetDepartment'],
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

app.post('/api/email/find-person', async (req, res) => {
  try {
    const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
    const companyOrDomain =
      typeof req.body?.companyOrDomain === 'string' ? req.body.companyOrDomain.trim() : '';
    const role = typeof req.body?.role === 'string' ? req.body.role.trim() : undefined;

    if (!fullName || fullName.length < 3 || !companyOrDomain || companyOrDomain.length < 2) {
      res.status(400).json({
        error: 'يرجى إدخال الاسم الكامل واسم الشركة أو النطاق (Domain).',
      });
      return;
    }

    const data = await findPersonCorporateEmail({
      fullName,
      companyOrDomain,
      role,
    });
    res.json(data);
  } catch (err: unknown) {
    const errorObj = err as { message?: string };
    console.error('[Person Finder Error]', errorObj?.message);
    res.status(500).json({
      error: errorObj?.message || 'فشل البحث عن بريد الموظف',
    });
  }
});

app.post('/api/domain/extract', async (req, res) => {
  try {
    const rawDomain = typeof req.body?.domain === 'string' ? req.body.domain.trim() : '';
    const normalized = rawDomain
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .split('/')[0]
      .split(':')[0]
      .trim();

    if (
      !normalized ||
      normalized.length > 253 ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(
        normalized
      )
    ) {
      res.status(400).json({
        error: 'يرجى إدخال نطاق (Domain) صالح مثل: oldendorff.com أو bahri.sa',
      });
      return;
    }

    const data = await extractDomainEmailsAndPhones(normalized);
    res.json(data);
  } catch (err: unknown) {
    const errorObj = err as { message?: string };
    console.error('[Domain Extract Error]', errorObj?.message);
    const msg = errorObj?.message || 'فشل استخراج الإيميلات وأرقام الهاتف من النطاق.';
    res.status(/صالح|valid/i.test(msg) ? 400 : 500).json({ error: msg });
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

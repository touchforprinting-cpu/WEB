import dns from 'node:dns/promises';
import net from 'node:net';
import zlib from 'node:zlib';
import type {
  EmailVerificationResult,
  SmtpProbeStatus,
  VerificationVerdict,
} from '../types/maritime.ts';

const EMAIL_REGEX =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

const HTML_EMAIL_EXTRACT_REGEX =
  /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g;

const FREE_PROVIDERS = new Set([
  'gmail.com',
  'yahoo.com',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'aol.com',
  'icloud.com',
  'me.com',
  'proton.me',
  'protonmail.com',
  'yandex.com',
  'mail.ru',
  'gmx.com',
]);

const DISPOSABLE_PROVIDERS = new Set([
  'mailinator.com',
  'guerrillamail.com',
  'tempmail.com',
  '10minutemail.com',
  'throwawaymail.com',
  'yopmail.com',
  'sharklasers.com',
  'trashmail.com',
  'getnada.com',
  'temp-mail.org',
]);

const ROLE_PREFIXES = new Set([
  'info',
  'contact',
  'office',
  'admin',
  'support',
  'sales',
  'chartering',
  'operations',
  'ops',
  'technical',
  'tech',
  'crewing',
  'crew',
  'manning',
  'fleet',
  'purchasing',
  'procurement',
  'supply',
  'spares',
  'vetting',
  'hseq',
  'qhsse',
  'safety',
  'dpa',
  'cso',
  'bunkers',
  'bunkering',
  'agency',
  'port',
  'commercial',
  'marine',
  'maritime',
  'hr',
  'jobs',
  'careers',
  'press',
  'media',
  'legal',
  'claims',
  'insurance',
  'finance',
  'accounts',
  'invoicing',
  'catering',
  'provisions',
  'victualling',
  'shipmanagement',
  'ism',
  'owner',
  'owners',
  'ownership',
  'technicaldept',
]);

const IGNORED_NOISE_DOMAINS = [
  'example.com',
  'sentry.io',
  'wixpress.com',
  'w3.org',
  'schema.org',
  'cloudflare.com',
  'yourdomain.com',
  'domain.com',
];

export interface DomainHealthInfo {
  domain: string;
  hasMxRecords: boolean;
  mxRecords: Array<{ exchange: string; priority: number }>;
  mailProvider: string;
  hasSpf: boolean;
  hasDmarc: boolean;
}

const domainCache = new Map<string, Promise<DomainHealthInfo>>();

export function detectMailProvider(mxHosts: string[]): string {
  const joined = mxHosts.join(' ').toLowerCase();
  if (!joined) return 'None';
  if (joined.includes('protection.outlook.com') || joined.includes('outlook.com')) {
    return 'Microsoft 365';
  }
  if (joined.includes('google.com') || joined.includes('googlemail.com') || joined.includes('aspmx.l.google.com')) {
    return 'Google Workspace';
  }
  if (joined.includes('mimecast.com')) return 'Mimecast Security';
  if (joined.includes('pphosted.com') || joined.includes('proofpoint.com')) {
    return 'Proofpoint';
  }
  if (joined.includes('iphmx.com')) return 'Cisco Secure Email';
  if (joined.includes('barracudanetworks.com')) return 'Barracuda';
  if (joined.includes('zoho.com') || joined.includes('zoho.eu')) return 'Zoho Mail';
  if (joined.includes('messagelabs.com') || joined.includes('symantec')) {
    return 'Broadcom / Symantec';
  }
  if (joined.includes('secureserver.net')) return 'GoDaddy / SecureServer';
  return mxHosts[0];
}

export function inspectDomainHealth(rawDomain: string): Promise<DomainHealthInfo> {
  const domain = rawDomain.trim().toLowerCase().replace(/^www\./, '');
  const existing = domainCache.get(domain);
  if (existing) return existing;

  const task = (async (): Promise<DomainHealthInfo> => {
    let mxRecords: Array<{ exchange: string; priority: number }> = [];
    try {
      const resolved = await Promise.race([
        dns.resolveMx(domain),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('DNS MX timeout')), 3500)
        ),
      ]);
      mxRecords = resolved
        .map((r) => ({ exchange: r.exchange.toLowerCase(), priority: r.priority }))
        .sort((a, b) => a.priority - b.priority);
    } catch {
      mxRecords = [];
    }

    let hasSpf = false;
    try {
      const txtRecords = await Promise.race([
        dns.resolveTxt(domain),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('DNS TXT timeout')), 3000)
        ),
      ]);
      hasSpf = txtRecords.some((chunks) =>
        chunks.join('').toLowerCase().includes('v=spf1')
      );
    } catch {
      hasSpf = false;
    }

    let hasDmarc = false;
    try {
      const dmarcRecords = await Promise.race([
        dns.resolveTxt(`_dmarc.${domain}`),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('DNS DMARC timeout')), 3000)
        ),
      ]);
      hasDmarc = dmarcRecords.some((chunks) =>
        chunks.join('').toLowerCase().includes('v=dmarc1')
      );
    } catch {
      hasDmarc = false;
    }

    return {
      domain,
      hasMxRecords: mxRecords.length > 0,
      mxRecords,
      mailProvider: detectMailProvider(mxRecords.map((m) => m.exchange)),
      hasSpf,
      hasDmarc,
    };
  })();

  domainCache.set(domain, task);
  return task;
}

let port25BlockedUntil = 0;

async function probeSmtpAddress(
  mxHost: string,
  targetEmail: string
): Promise<{ status: SmtpProbeStatus; message: string }> {
  if (Date.now() < port25BlockedUntil) {
    return {
      status: 'port_blocked',
      message: 'Outbound port 25 restricted on host network',
    };
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (status: SmtpProbeStatus, message: string) => {
      if (settled) return;
      settled = true;
      if (status === 'port_blocked') {
        port25BlockedUntil = Date.now() + 5 * 60 * 1000;
      }
      try {
        socket.destroy();
      } catch {
        // ignore cleanup error
      }
      resolve({ status, message });
    };

    const socket = net.createConnection({ host: mxHost, port: 25 });
    socket.setTimeout(1600);

    let step = 0;
    let buffer = '';

    const sendLine = (line: string) => {
      try {
        socket.write(`${line}\r\n`);
      } catch {
        finish('port_blocked', 'Failed to write to SMTP socket');
      }
    };

    socket.on('timeout', () => {
      finish('port_blocked', 'Outbound port 25 timed out (restricted by host network)');
    });

    socket.on('error', (err: NodeJS.ErrnoException) => {
      if (
        err.code === 'ECONNREFUSED' ||
        err.code === 'EACCES' ||
        err.code === 'ENETUNREACH' ||
        err.code === 'ETIMEDOUT'
      ) {
        finish('port_blocked', `Port 25 unreachable (${err.code})`);
      } else {
        finish('timeout', err.message || 'SMTP connection error');
      }
    });

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line || /^\d{3}-/.test(line)) continue;
        const codeMatch = line.match(/^(\d{3})\s/);
        if (!codeMatch) continue;
        const code = Number(codeMatch[1]);

        if (step === 0) {
          if (code === 220) {
            step = 1;
            sendLine('EHLO verifier.marsamaritime.local');
          } else {
            finish('port_blocked', `Unexpected SMTP greeting: ${line}`);
          }
        } else if (step === 1) {
          if (code >= 200 && code < 300) {
            step = 2;
            sendLine('MAIL FROM:<verify@marsamaritime.local>');
          } else {
            finish('port_blocked', `EHLO rejected: ${line}`);
          }
        } else if (step === 2) {
          if (code >= 200 && code < 300) {
            step = 3;
            sendLine(`RCPT TO:<${targetEmail}>`);
          } else {
            finish('port_blocked', `MAIL FROM rejected: ${line}`);
          }
        } else if (step === 3) {
          sendLine('QUIT');
          if (code >= 200 && code < 300) {
            finish('accepted', `SMTP 250 OK: ${line}`);
          } else if (code === 550 || code === 551 || code === 553 || code === 554) {
            finish('rejected', `SMTP ${code}: Mailbox rejected by mail server`);
          } else {
            finish('port_blocked', `SMTP ${code}: ${line}`);
          }
        }
      }
    });
  });
}

async function runSmtpCheckWithCatchAll(
  mxHost: string,
  email: string,
  domain: string
): Promise<{ status: SmtpProbeStatus; message: string }> {
  const realProbe = await probeSmtpAddress(mxHost, email);
  if (realProbe.status !== 'accepted') {
    return realProbe;
  }

  // Probe a clearly non-existent mailbox on the same domain to detect Catch-All servers
  const randomLocal = `mx-catchall-check-${Math.floor(Math.random() * 900000 + 100000)}`;
  const catchAllProbe = await probeSmtpAddress(mxHost, `${randomLocal}@${domain}`);
  if (catchAllProbe.status === 'accepted') {
    return {
      status: 'catch_all',
      message: 'Mail server accepts all recipients (Catch-All enabled)',
    };
  }
  return realProbe;
}

export async function verifySingleEmail(options: {
  email: string;
  targetDomain?: string | null;
  foundOnOfficialSite?: boolean;
  citedInWebSearch?: boolean;
  isInferredPattern?: boolean;
  skipSmtp?: boolean;
}): Promise<EmailVerificationResult> {
  const email = options.email.trim().toLowerCase();
  const checkedAt = new Date().toISOString();
  const syntaxValid = EMAIL_REGEX.test(email);

  if (!syntaxValid) {
    return {
      email,
      domain: email.split('@')[1] ?? '',
      syntaxValid: false,
      isFreeProvider: false,
      isDisposable: false,
      isRoleBased: false,
      hasMxRecords: false,
      mxRecords: [],
      mailProvider: 'None',
      hasSpf: false,
      hasDmarc: false,
      smtpStatus: 'not_checked',
      smtpMessage: 'Invalid email syntax',
      foundOnOfficialSite: false,
      citedInWebSearch: false,
      matchesTargetDomain: false,
      verdict: 'invalid',
      confidenceScore: 0,
      checksSummaryAr: 'صيغة البريد الإلكتروني غير صحيحة تقنياً.',
      checksSummaryEn: 'Invalid RFC email address syntax.',
      checkedAt,
    };
  }

  const [localPart, domain] = email.split('@');
  const cleanTarget = (options.targetDomain ?? '')
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0];

  const isFreeProvider = FREE_PROVIDERS.has(domain);
  const isDisposable = DISPOSABLE_PROVIDERS.has(domain);
  const baseLocal = localPart.split('+')[0].split('.')[0];
  const isRoleBased = ROLE_PREFIXES.has(localPart) || ROLE_PREFIXES.has(baseLocal);

  const matchesTargetDomain = Boolean(
    cleanTarget &&
      (domain === cleanTarget ||
        domain.endsWith(`.${cleanTarget}`) ||
        cleanTarget.endsWith(`.${domain}`))
  );

  const health = await inspectDomainHealth(domain);

  let smtpStatus: SmtpProbeStatus = 'not_checked';
  let smtpMessage = 'Skipped';

  if (!options.skipSmtp && health.hasMxRecords && !isDisposable) {
    const primaryMx = health.mxRecords[0]?.exchange;
    if (primaryMx) {
      const probe = await runSmtpCheckWithCatchAll(primaryMx, email, domain);
      smtpStatus = probe.status;
      smtpMessage = probe.message;
    }
  } else if (!health.hasMxRecords) {
    smtpMessage = 'No MX records found for domain';
  }

  const foundOnOfficialSite = Boolean(options.foundOnOfficialSite);
  const citedInWebSearch = Boolean(options.citedInWebSearch);
  const isInferred = Boolean(options.isInferredPattern);

  let verdict: VerificationVerdict;
  let checksSummaryAr: string;
  let checksSummaryEn: string;

  if (isDisposable || !health.hasMxRecords || smtpStatus === 'rejected') {
    verdict = 'invalid';
    checksSummaryAr = !health.hasMxRecords
      ? `النطاق (${domain}) لا يمتلك سجلات بريد MX نشطة ولا يستقبل رسائل.`
      : smtpStatus === 'rejected'
        ? `خادم البريد (${health.mailProvider}) رفض عنوان البريد (550 Mailbox Unavailable).`
        : 'نطاق بريد مؤقت وغير صالح للتواصل المؤسسي.';
    checksSummaryEn = !health.hasMxRecords
      ? `Domain (${domain}) has no active MX mail servers.`
      : smtpStatus === 'rejected'
        ? `Mail server (${health.mailProvider}) rejected the recipient (550).`
        : 'Disposable email provider detected.';
  } else if (
    smtpStatus === 'accepted' &&
    (foundOnOfficialSite || citedInWebSearch || matchesTargetDomain)
  ) {
    verdict = 'verified_real';
    checksSummaryAr = `تم التحقق عبر خادم البريد (${health.mailProvider}) وسجلات DNS/MX${
      foundOnOfficialSite ? ' ومطابقته مباشرة داخل الموقع الرسمي للشركة' : ''
    }.`;
    checksSummaryEn = `Verified via live SMTP & DNS MX (${health.mailProvider})${
      foundOnOfficialSite ? ' and confirmed on official website' : ''
    }.`;
  } else if (foundOnOfficialSite) {
    verdict = 'verified_real';
    checksSummaryAr = `عنوان حقيقي منشور مباشرة على الموقع الرسمي للشركة، ونطاقه نشط (${health.mailProvider}${
      health.hasSpf ? ' + SPF' : ''
    }${health.hasDmarc ? ' + DMARC' : ''}).`;
    checksSummaryEn = `Directly published on official company website with active mail servers (${health.mailProvider}).`;
  } else if (citedInWebSearch && !isInferred) {
    verdict = 'domain_active_cited';
    checksSummaryAr = `مذكور في مصادر ويب بحرية عامة، والنطاق يملك خوادم بريد حقيقية (${health.mailProvider}${
      health.hasSpf ? ' + SPF' : ''
    }).`;
    checksSummaryEn = `Cited in live maritime web sources with active corporate MX (${health.mailProvider}).`;
  } else if (smtpStatus === 'accepted') {
    verdict = 'verified_real';
    checksSummaryAr = `خادم البريد (${health.mailProvider}) أكد قبول العنوان فعلياً عبر بروتوكول SMTP.`;
    checksSummaryEn = `Mail server (${health.mailProvider}) accepted the mailbox via SMTP.`;
  } else {
    verdict = 'pattern_unverified';
    checksSummaryAr =
      smtpStatus === 'catch_all'
        ? `النطاق نشط (${health.mailProvider}) لكنه يستخدم ميزة Catch-All، ولم يُعثر على البريد منشوراً علناً.`
        : `النطاق يمتلك خوادم بريد نشطة (${health.mailProvider})، لكن هذا العنوان تحديداً غير مؤكد بظهور علني مباشر.`;
    checksSummaryEn =
      smtpStatus === 'catch_all'
        ? `Active domain (${health.mailProvider}) uses Catch-All; address not directly cited online.`
        : `Active mail server (${health.mailProvider}), but this specific address lacks direct public citation.`;
  }

  let confidenceScore = 0;
  if (verdict !== 'invalid') {
    confidenceScore = 44;
    if (health.hasMxRecords) confidenceScore += 10;
    if (health.hasSpf) confidenceScore += 4;
    if (health.hasDmarc) confidenceScore += 4;
    if (matchesTargetDomain && !isFreeProvider) confidenceScore += 6;
    if (foundOnOfficialSite) confidenceScore += 22;
    else if (citedInWebSearch && !isInferred) confidenceScore += 14;
    if (smtpStatus === 'accepted') confidenceScore += 14;
    else if (smtpStatus === 'catch_all') confidenceScore += 4;
    else if (smtpStatus === 'port_blocked') confidenceScore += 2;

    if (verdict === 'pattern_unverified') {
      confidenceScore = Math.min(confidenceScore, 64);
    } else if (verdict === 'domain_active_cited') {
      confidenceScore = Math.max(74, Math.min(confidenceScore, 89));
    } else if (verdict === 'verified_real') {
      confidenceScore = 100;
    }
  } else {
    confidenceScore = smtpStatus === 'rejected' ? 8 : 0;
  }

  return {
    email,
    domain,
    syntaxValid,
    isFreeProvider,
    isDisposable,
    isRoleBased,
    hasMxRecords: health.hasMxRecords,
    mxRecords: health.mxRecords,
    mailProvider: health.mailProvider,
    hasSpf: health.hasSpf,
    hasDmarc: health.hasDmarc,
    smtpStatus,
    smtpMessage,
    foundOnOfficialSite,
    citedInWebSearch,
    matchesTargetDomain,
    verdict,
    confidenceScore,
    checksSummaryAr,
    checksSummaryEn,
    checkedAt,
  };
}

function isCleanExtractedEmail(email: string): boolean {
  const lower = email.toLowerCase();
  if (/%/.test(lower)) return false;
  const [local, domain] = lower.split('@');
  if (!local || !domain) return false;
  if (!/^[a-z0-9]/.test(local)) return false;
  if (/^u00(3e|3c|26|22|27)/i.test(local)) return false;
  if (!EMAIL_REGEX.test(lower)) return false;
  if (IGNORED_NOISE_DOMAINS.some((noise) => domain.includes(noise))) return false;
  if (/\.(png|jpg|jpeg|gif|svg|webp|css|js|woff|woff2)$/i.test(lower)) return false;
  if (/@[0-9]+x\./i.test(lower)) return false;
  return true;
}

function decodeCfEmail(hex: string): string | null {
  try {
    if (!hex || hex.length < 4) return null;
    const key = parseInt(hex.slice(0, 2), 16);
    if (Number.isNaN(key)) return null;
    let out = '';
    for (let i = 2; i < hex.length; i += 2) {
      const byte = parseInt(hex.slice(i, i + 2), 16);
      if (Number.isNaN(byte)) return null;
      out += String.fromCharCode(byte ^ key);
    }
    return out.toLowerCase();
  } catch {
    return null;
  }
}

export function extractEmailsFromHtml(rawHtml: string): string[] {
  const found = new Set<string>();
  const html = rawHtml
    .replace(/\\u003c|\\u003e|\\u0026|\\u0022|\\u0027|&lt;|&gt;/gi, ' ')
    .replace(/\\u0040|&#64;|&#x40;|&commat;/gi, '@')
    .replace(/&#46;|&#x2e;/gi, '.')
    .replace(/\s*\[at\]\s*|\s*\(at\)\s*/gi, '@')
    .replace(/\s*\[dot\]\s*|\s*\(dot\)\s*/gi, '.');

  const cfMatches = [
    ...html.matchAll(/data-cfemail=["']([0-9a-fA-F]+)["']/g),
    ...html.matchAll(/\/cdn-cgi\/l\/email-protection#([0-9a-fA-F]+)/g),
  ];
  for (const m of cfMatches) {
    const decoded = decodeCfEmail(m[1]);
    if (decoded && isCleanExtractedEmail(decoded)) {
      found.add(decoded);
    }
  }

  const mailtoMatches = html.match(/mailto:([^"'>?\s\\]+)/gi) ?? [];
  for (const m of mailtoMatches) {
    const raw = m.replace(/^mailto:/i, '').trim();
    let cleaned = raw.toLowerCase();
    try {
      cleaned = decodeURIComponent(raw).trim().toLowerCase();
    } catch {
      // keep raw lowercased value if percent-encoding is malformed
    }
    if (isCleanExtractedEmail(cleaned)) {
      found.add(cleaned);
    }
  }

  const plainMatches = html.match(HTML_EMAIL_EXTRACT_REGEX) ?? [];
  for (const candidate of plainMatches) {
    const cleaned = candidate.replace(/^u00(3e|3c|26|22|27)/i, '').trim().toLowerCase();
    if (isCleanExtractedEmail(cleaned)) {
      found.add(cleaned);
    }
  }

  return Array.from(found);
}

export interface EmailSignatureContext {
  email: string;
  signatureSnippet: string;
  phones: string[];
  extractedName?: string;
  extractedRole?: string;
  pageUrl: string;
}

const LABELED_PHONE_RE =
  /(?:Tel|Telephone|Phone|Ph|Mob|Mobile|Direct|Direct\s*Line|Cell|Office|WhatsApp|T|M|D)\s*[:.#-]?\s*(\+?[0-9][0-9\s().\-\/]{6,22}[0-9])/gi;
const INTL_PHONE_RE =
  /(\+[1-9][0-9]{0,2}[\s().-]*(?:\(?[0-9]{1,5}\)?[\s().-]*){2,5}[0-9]{2,5})/g;
const TEL_HREF_RE = /tel:(\+?[0-9][0-9\s().\-\/]{6,22}[0-9])/gi;

function isPlausiblePhoneNumber(raw: string): boolean {
  const cleaned = raw.trim();
  if (!cleaned) return false;
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(cleaned)) return false;
  if (/^(?:19|20)\d{2}\s*[-–]\s*(?:19|20)\d{2}$/.test(cleaned)) return false;
  if (/^IMO\b/i.test(cleaned)) return false;
  const digits = cleaned.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 16) return false;
  if (/^(\d)\1{5,}$/.test(digits)) return false;
  if (!cleaned.startsWith('+') && digits.length === 7) return false; // avoid bare 7-digit IMO/ID numbers without country/area framing
  return true;
}

function normalizePhone(raw: string): string {
  return raw.replace(/\s+/g, ' ').replace(/^[.:;\s-]+|[.,;\s-]+$/g, '').trim();
}

export function extractPhoneNumbersFromText(text: string): string[] {
  const found = new Set<string>();
  const addCandidate = (cand: string) => {
    const norm = normalizePhone(cand);
    if (isPlausiblePhoneNumber(norm)) {
      found.add(norm);
    }
  };

  for (const m of text.matchAll(TEL_HREF_RE)) {
    if (m[1]) addCandidate(m[1]);
  }
  for (const m of text.matchAll(LABELED_PHONE_RE)) {
    if (m[1]) addCandidate(m[1]);
  }
  for (const m of text.matchAll(INTL_PHONE_RE)) {
    if (m[1]) addCandidate(m[1]);
  }

  return Array.from(found).slice(0, 8);
}

function decodeBasicEntities(input: string): string {
  return input
    .replace(/\\u003c|\\u003e|\\u0026|\\u0022|\\u0027/gi, ' ')
    .replace(/\\u0040|&#64;|&#x40;|&commat;/gi, '@')
    .replace(/&#46;|&#x2e;/gi, '.')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s*\[at\]\s*|\s*\(at\)\s*/gi, '@')
    .replace(/\s*\[dot\]\s*|\s*\(dot\)\s*/gi, '.');
}

function htmlToStructuredLines(rawHtml: string): string[] {
  // Replace tel: href anchors with visible text so phone links stay attached to nearby emails
  const withTel = rawHtml.replace(
    /href=["']tel:([^"']+)["']/gi,
    (_m, num) => `>Tel: ${num}<`
  );
  const withBlocks = decodeBasicEntities(withTel)
    .replace(/<script[\s\S]*?<\/script>/gi, '\n')
    .replace(/<style[\s\S]*?<\/style>/gi, '\n')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '\n')
    .replace(/<\/?(?:br|p|div|li|tr|td|th|h[1-6]|section|article|address|footer|header|blockquote)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  return withBlocks
    .split(/\r?\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length >= 2 && line.length <= 280);
}

const ROLE_HINT_RE =
  /\b(ceo|cfo|coo|cto|director|manager|head of|superintendent|officer|captain|capt\.|master|coordinator|executive|president|vp|vice president|chartering|procurement|purchasing|supply|operations|technical|crewing|manning|dpa|marine|fleet|broker|agent|contact|desk|catering|provisions|victualling|steward|ship\s*management|ship\s*owner|shipowner|ism)\b/i;

function inferNameAndRoleFromLines(
  nearbyLines: string[],
  email: string
): { extractedName?: string; extractedRole?: string } {
  let extractedName: string | undefined;
  let extractedRole: string | undefined;

  for (const line of nearbyLines) {
    const clean = line
      .replace(email, '')
      .replace(/^(?:e-?mail|mail|contact|to|from)\s*[:\-]?\s*/i, '')
      .trim();
    if (!clean || clean.length < 3 || clean.length > 75) continue;
    if (/^(?:tel|phone|mob|mobile|fax|http|www\.|copyright|all rights|cookie)/i.test(clean)) {
      continue;
    }

    if (!extractedRole && ROLE_HINT_RE.test(clean)) {
      extractedRole = clean;
      continue;
    }

    if (
      !extractedName &&
      /^(?:Capt\.?\s+|Eng\.?\s+|Dr\.?\s+|Mr\.?\s+|Ms\.?\s+)?[A-Z][a-zA-Z.'-]+(?:\s+[A-Z][a-zA-Z.'-]+){1,3}$/.test(
        clean
      ) &&
      !ROLE_HINT_RE.test(clean)
    ) {
      extractedName = clean;
    }
  }

  return { extractedName, extractedRole };
}

export function extractEmailContextsFromLines(
  lines: string[],
  pageUrl: string
): EmailSignatureContext[] {
  const contexts = new Map<string, EmailSignatureContext>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const matches = line.match(HTML_EMAIL_EXTRACT_REGEX) ?? [];
    for (const candidate of matches) {
      const cleaned = candidate.replace(/^u00(3e|3c|26|22|27)/i, '').trim().toLowerCase();
      if (!isCleanExtractedEmail(cleaned)) continue;

      const start = Math.max(0, i - 3);
      const end = Math.min(lines.length, i + 4);
      const windowLines = lines
        .slice(start, end)
        .filter((l) => !/cookie|privacy policy|terms of use|all rights reserved/i.test(l));

      const signatureSnippet = windowLines.join('\n').slice(0, 380).trim();
      const phones = extractPhoneNumbersFromText(signatureSnippet);
      const { extractedName, extractedRole } = inferNameAndRoleFromLines(
        windowLines,
        cleaned
      );

      const existing = contexts.get(cleaned);
      const score =
        (phones.length > 0 ? 3 : 0) +
        (extractedName ? 2 : 0) +
        (extractedRole ? 2 : 0) +
        Math.min(2, Math.floor(signatureSnippet.length / 80));
      const prevScore = existing
        ? (existing.phones.length > 0 ? 3 : 0) +
          (existing.extractedName ? 2 : 0) +
          (existing.extractedRole ? 2 : 0) +
          Math.min(2, Math.floor(existing.signatureSnippet.length / 80))
        : -1;

      if (!existing || score > prevScore) {
        contexts.set(cleaned, {
          email: cleaned,
          signatureSnippet,
          phones,
          extractedName,
          extractedRole,
          pageUrl,
        });
      }
    }
  }

  return Array.from(contexts.values());
}

export function extractEmailContextsFromHtml(
  rawHtml: string,
  pageUrl: string
): { contexts: EmailSignatureContext[]; jsonLdPhones: string[] } {
  const lines = htmlToStructuredLines(rawHtml);
  const contexts = extractEmailContextsFromLines(lines, pageUrl);

  // Also parse <script type="application/ld+json"> for structured corporate email & telephone ContactPoints
  const jsonLdPhones: string[] = [];
  const ldBlocks = [
    ...rawHtml.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi),
  ];
  for (const block of ldBlocks) {
    try {
      const jsonText = block[1].trim();
      for (const phoneMatch of jsonText.matchAll(/"telephone"\s*:\s*"([^"]+)"/gi)) {
        const norm = normalizePhone(phoneMatch[1]);
        if (isPlausiblePhoneNumber(norm)) jsonLdPhones.push(norm);
      }
      for (const emailMatch of jsonText.matchAll(/"email"\s*:\s*"([^"]+)"/gi)) {
        const cleaned = emailMatch[1].replace(/^mailto:/i, '').trim().toLowerCase();
        if (isCleanExtractedEmail(cleaned) && !contexts.some((c) => c.email === cleaned)) {
          contexts.push({
            email: cleaned,
            signatureSnippet: [
              cleaned,
              ...jsonLdPhones.slice(0, 2).map((p) => `Tel: ${p}`),
            ].join('\n'),
            phones: jsonLdPhones.slice(0, 2),
            pageUrl,
          });
        }
      }
    } catch {
      // ignore invalid JSON-LD
    }
  }

  return { contexts, jsonLdPhones: Array.from(new Set(jsonLdPhones)) };
}

export function extractEmailContextsFromText(
  text: string,
  sourceUrl: string
): EmailSignatureContext[] {
  const lines = text
    .split(/\r?\n|(?:\s*\|\s*)|(?:\s+—\s+)|(?:\s{2,})/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 2 && l.length <= 280);
  return extractEmailContextsFromLines(lines, sourceUrl);
}

function extractPageTitleAndDescription(rawHtml: string): string {
  const titleMatch = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '';
  const descMatch =
    rawHtml.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)?.[1] ??
    rawHtml.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i)?.[1] ??
    rawHtml.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i)?.[1] ??
    '';
  return [titleMatch, descMatch]
    .map((s) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' — ');
}

function htmlToCleanText(rawHtml: string): string {
  return rawHtml
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTextFromPdfBuffer(buf: Buffer): string {
  const chunks: string[] = [];
  const latin = buf.toString('latin1');

  // Extract explicit mailto / URI annotations in PDF objects
  for (const m of latin.matchAll(/\/URI\s*\(([^)]{4,180})\)/gi)) {
    chunks.push(m[1]);
  }

  // Extract readable ASCII text fragments directly
  const asciiMatches = latin.match(/[A-Za-z0-9@._+:/()\-,\s]{6,200}/g) ?? [];
  chunks.push(...asciiMatches.slice(0, 400));

  // Inflate FlateDecode compressed PDF content streams to read embedded text
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let count = 0;
  for (const match of latin.matchAll(streamRegex)) {
    if (count >= 25) break;
    count++;
    const rawStream = match[1];
    if (!rawStream || rawStream.length > 350_000) continue;
    try {
      const startOffset = latin.indexOf(rawStream, match.index);
      if (startOffset < 0) continue;
      const inflated = zlib.inflateSync(
        buf.subarray(startOffset, startOffset + rawStream.length)
      );
      const text = inflated.toString('utf8');
      const readable = text.match(/[A-Za-z0-9@._+:/()\-,\s]{4,200}/g) ?? [];
      chunks.push(...readable.slice(0, 150));
    } catch {
      // ignore non-deflate or malformed PDF streams
    }
  }

  return chunks.join('\n').slice(0, 120_000);
}

function parseVcardToHtmlAndContext(
  vcfText: string,
  pageUrl: string
): { html: string; context?: EmailSignatureContext } {
  const fn = vcfText.match(/^FN[^:]*:(.+)$/im)?.[1]?.trim();
  const title = vcfText.match(/^TITLE[^:]*:(.+)$/im)?.[1]?.trim();
  const org = vcfText.match(/^ORG[^:]*:(.+)$/im)?.[1]?.replace(/;/g, ' ').trim();
  const emails = [...vcfText.matchAll(/^EMAIL[^:]*:([^\r\n]+)$/gim)]
    .map((m) => m[1].trim().toLowerCase())
    .filter((e) => isCleanExtractedEmail(e));
  const phones = [...vcfText.matchAll(/^TEL[^:]*:([^\r\n]+)$/gim)]
    .map((m) => normalizePhone(m[1]))
    .filter((p) => isPlausiblePhoneNumber(p));

  const primaryEmail = emails[0];
  const snippetLines = [
    fn,
    title,
    org,
    primaryEmail,
    ...phones.slice(0, 2).map((p) => `Tel: ${p}`),
  ].filter((v): v is string => Boolean(v));

  const html = `<pre>${snippetLines.join('\n')}</pre>`;
  if (!primaryEmail) return { html };

  return {
    html,
    context: {
      email: primaryEmail,
      signatureSnippet: snippetLines.join('\n'),
      phones: phones.slice(0, 3),
      extractedName: fn,
      extractedRole: title,
      pageUrl,
    },
  };
}

async function fetchHtmlPage(url: string): Promise<{
  finalUrl: string;
  html: string;
  vcardContext?: EmailSignatureContext;
  isPdf?: boolean;
} | null> {
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(4000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept:
          'text/html,application/xhtml+xml,application/xml;q=0.9,application/pdf;q=0.8,text/vcard;q=0.8,*/*;q=0.5',
        'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
      },
    });
    if (!res.ok) return null;
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    const finalUrl = res.url || url;

    if (contentType.includes('application/pdf') || /\.pdf(\?|$)/i.test(finalUrl)) {
      const arrayBuf = await res.arrayBuffer();
      if (arrayBuf.byteLength > 2_600_000) return null;
      const pdfText = extractTextFromPdfBuffer(Buffer.from(arrayBuf));
      return { finalUrl, html: pdfText, isPdf: true };
    }

    if (
      contentType.includes('vcard') ||
      contentType.includes('x-vcard') ||
      /\.vcf(\?|$)/i.test(finalUrl)
    ) {
      const vcfText = await res.text();
      const parsed = parseVcardToHtmlAndContext(vcfText, finalUrl);
      return { finalUrl, html: parsed.html, vcardContext: parsed.context };
    }

    if (!contentType.includes('text/html') && !contentType.includes('text/plain')) {
      return null;
    }
    const html = await res.text();
    return { finalUrl, html };
  } catch {
    return null;
  }
}

async function discoverRobotsAndWellKnown(origin: string): Promise<{
  sitemaps: string[];
  emails: string[];
  crawledUrls: string[];
}> {
  const sitemaps: string[] = [];
  const emails = new Set<string>();
  const crawledUrls: string[] = [];

  await Promise.allSettled([
    (async () => {
      const res = await fetch(`${origin}/robots.txt`, {
        signal: AbortSignal.timeout(2500),
        headers: { 'User-Agent': 'Mozilla/5.0' },
      });
      if (!res.ok) return;
      const text = await res.text();
      for (const m of text.matchAll(/^Sitemap:\s*(https?:\/\/\S+)/gim)) {
        sitemaps.push(m[1].trim());
      }
    })(),
    (async () => {
      for (const path of ['/.well-known/security.txt', '/security.txt', '/humans.txt']) {
        const res = await fetch(`${origin}${path}`, {
          signal: AbortSignal.timeout(2200),
          headers: { 'User-Agent': 'Mozilla/5.0' },
        });
        if (!res.ok) continue;
        const ct = (res.headers.get('content-type') ?? '').toLowerCase();
        if (!ct.includes('text/plain')) continue;
        const text = await res.text();
        if (text.length > 20_000) continue;
        const extracted = extractEmailsFromHtml(text);
        if (extracted.length > 0) {
          crawledUrls.push(`${origin}${path}`);
          for (const e of extracted) emails.add(e);
        }
      }
    })(),
  ]);

  return { sitemaps, emails: Array.from(emails), crawledUrls };
}

async function discoverUrlsFromSitemap(
  origin: string,
  extraSitemapUrls: string[] = []
): Promise<string[]> {
  const discovered: string[] = [];
  const relevantPattern =
    /contact|legal|imprint|impressum|procure|purchas|suppl|vendor|isupplier|manage|exec|leader|board|director|officer|team|global-network|office|charter|ship-management|fleet|investor|media|press|about|\.pdf|\.vcf/i;

  const sitemapRoots = Array.from(
    new Set([`${origin}/sitemap.xml`, ...extraSitemapUrls])
  ).slice(0, 3);

  await Promise.allSettled(
    sitemapRoots.map(async (sitemapUrl) => {
      try {
        const res = await fetch(sitemapUrl, {
          signal: AbortSignal.timeout(3000),
          headers: { 'User-Agent': 'Mozilla/5.0' },
        });
        if (!res.ok) return;
        const xml = await res.text();
        const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/gi)].map((m) => m[1].trim());

        const subSitemaps = locs.filter((u) => u.endsWith('.xml'));
        const directUrls = locs.filter((u) => !u.endsWith('.xml') && relevantPattern.test(u));
        discovered.push(...directUrls.slice(0, 12));

        if (subSitemaps.length > 0 && discovered.length < 10) {
          const priorityMaps = subSitemaps
            .filter((u) => /page|legal|main|corporate|about|contact|en/i.test(u))
            .slice(0, 2);
          await Promise.allSettled(
            priorityMaps.map(async (subUrl) => {
              const subRes = await fetch(subUrl, {
                signal: AbortSignal.timeout(2500),
                headers: { 'User-Agent': 'Mozilla/5.0' },
              });
              if (!subRes.ok) return;
              const subXml = await subRes.text();
              const subLocs = [...subXml.matchAll(/<loc>([^<]+)<\/loc>/gi)]
                .map((m) => m[1].trim())
                .filter((u) => !u.endsWith('.xml') && relevantPattern.test(u));
              discovered.push(...subLocs.slice(0, 8));
            })
          );
        }
      } catch {
        // ignore missing sitemap
      }
    })
  );

  return Array.from(new Set(discovered)).slice(0, 14);
}

export async function crawlCompanyWebsiteForEmails(websiteUrl: string): Promise<{
  emails: string[];
  emailSignatures: Record<string, EmailSignatureContext>;
  sitePhones: string[];
  crawledPages: string[];
  pageTextHighlights: string;
  finalWebsiteUrl: string | null;
  siteSummary: string | null;
}> {
  let baseUrl: URL;
  try {
    const normalized = /^https?:\/\//i.test(websiteUrl)
      ? websiteUrl
      : `https://${websiteUrl}`;
    baseUrl = new URL(normalized);
  } catch {
    return {
      emails: [],
      emailSignatures: {},
      sitePhones: [],
      crawledPages: [],
      pageTextHighlights: '',
      finalWebsiteUrl: null,
      siteSummary: null,
    };
  }

  const foundEmails = new Set<string>();
  const emailSignatures = new Map<string, EmailSignatureContext>();
  const sitePhones = new Set<string>();
  const crawledPages: string[] = [];
  const textSnippets: string[] = [];

  const absorbPageExtraction = (html: string, pageUrl: string) => {
    for (const email of extractEmailsFromHtml(html)) {
      foundEmails.add(email);
    }
    const { contexts, jsonLdPhones } = extractEmailContextsFromHtml(html, pageUrl);
    for (const p of jsonLdPhones) {
      sitePhones.add(p);
    }
    for (const ctx of contexts) {
      foundEmails.add(ctx.email);
      for (const p of ctx.phones) sitePhones.add(p);
      const prev = emailSignatures.get(ctx.email);
      if (!prev || ctx.phones.length > prev.phones.length || ctx.signatureSnippet.length > prev.signatureSnippet.length) {
        emailSignatures.set(ctx.email, ctx);
      }
    }
  };

  // 1. Fetch entry page (try www. fallback if bare origin fails)
  let homePage = await fetchHtmlPage(baseUrl.href);
  if (!homePage && baseUrl.pathname !== '/') {
    homePage = await fetchHtmlPage(baseUrl.origin);
  }
  if (!homePage && !baseUrl.hostname.startsWith('www.')) {
    const wwwOrigin = `${baseUrl.protocol}//www.${baseUrl.hostname}`;
    homePage = await fetchHtmlPage(wwwOrigin);
    if (homePage) {
      baseUrl = new URL(wwwOrigin);
    }
  }

  const activeOrigin = homePage ? new URL(homePage.finalUrl).origin : baseUrl.origin;
  const robotsInfo = await discoverRobotsAndWellKnown(activeOrigin);
  for (const e of robotsInfo.emails) foundEmails.add(e);
  for (const u of robotsInfo.crawledUrls) crawledPages.push(u);

  const sitemapUrls = await discoverUrlsFromSitemap(activeOrigin, robotsInfo.sitemaps);

  const targetUrls = new Set<string>(sitemapUrls);
  const fallbackPaths = [
    '/contact',
    '/contact-us',
    '/legal',
    '/imprint',
    '/about',
    '/about-us',
    '/procurement',
    '/purchasing',
    '/suppliers',
    '/management',
    '/leadership',
    '/offices',
    '/chartering',
    '/catering',
    '/provisions',
    '/ship-management',
    '/fleet-management',
    '/technical',
    '/owners',
    '/en/contact-us',
  ];
  for (const p of fallbackPaths) {
    targetUrls.add(new URL(p, activeOrigin).toString());
  }

  let siteSummary: string | null = null;

  if (homePage) {
    crawledPages.push(homePage.finalUrl);
    siteSummary = extractPageTitleAndDescription(homePage.html) || null;
    absorbPageExtraction(homePage.html, homePage.finalUrl);
    const homeClean = htmlToCleanText(homePage.html);
    for (const p of extractPhoneNumbersFromText(homeClean)) {
      sitePhones.add(p);
    }
    if (homeClean.length > 80) {
      textSnippets.push(`[Page: ${homePage.finalUrl}]\n${homeClean.slice(0, 2000)}`);
    }

    const homeOrigin = new URL(homePage.finalUrl).origin;
    const hrefMatches = [...homePage.html.matchAll(/href=["']([^"'#]+)["']/gi)].map(
      (m) => m[1]
    );
    let addedDynamic = 0;
    for (const href of hrefMatches) {
      if (addedDynamic >= 14) break;
      const isDocCard = /\.(pdf|vcf)(\?|$)/i.test(href);
      if (
        !isDocCard &&
        !/contact|imprint|impressum|legal|procure|purchas|suppl|vendor|office|location|team|leadership|management|board|about|charter|crew|fleet|press|media|catering|provision|technical|owner|ism/i.test(
          href
        )
      ) {
        continue;
      }
      try {
        const resolved = new URL(href, homePage.finalUrl);
        if (
          resolved.hostname.replace(/^www\./, '') ===
            new URL(homeOrigin).hostname.replace(/^www\./, '') ||
          resolved.origin === homeOrigin
        ) {
          targetUrls.add(resolved.toString());
          addedDynamic++;
        }
      } catch {
        // ignore invalid href
      }
    }
  }

  // 2. Crawl discovered + sitemap + fallback subpages + PDF/vCard assets in parallel
  const subUrls = Array.from(targetUrls).slice(0, 18);
  await Promise.allSettled(
    subUrls.map(async (url) => {
      const page = await fetchHtmlPage(url);
      if (!page) return;
      crawledPages.push(page.finalUrl);
      if (page.vcardContext) {
        foundEmails.add(page.vcardContext.email);
        for (const p of page.vcardContext.phones) sitePhones.add(p);
        emailSignatures.set(page.vcardContext.email, page.vcardContext);
      }
      absorbPageExtraction(page.html, page.finalUrl);
      const cleanText = page.isPdf ? page.html : htmlToCleanText(page.html);
      for (const p of extractPhoneNumbersFromText(cleanText)) {
        sitePhones.add(p);
      }
      if (cleanText.length > 80 && textSnippets.join('\n').length < 18000) {
        textSnippets.push(`[Page: ${page.finalUrl}]\n${cleanText.slice(0, 2200)}`);
      }
    })
  );

  return {
    emails: Array.from(foundEmails).slice(0, 60),
    emailSignatures: Object.fromEntries(emailSignatures),
    sitePhones: Array.from(sitePhones).slice(0, 14),
    crawledPages: Array.from(new Set(crawledPages)),
    pageTextHighlights: textSnippets.join('\n\n').slice(0, 18000),
    finalWebsiteUrl: homePage?.finalUrl ?? null,
    siteSummary,
  };
}

export async function fetchRdapDomainIntel(domain: string): Promise<{
  emails: string[];
  phones: string[];
  registrar?: string;
  orgName?: string;
  sourceUrl: string;
}> {
  const cleanDomain = domain.trim().toLowerCase().replace(/^www\./, '');
  const sourceUrl = `https://rdap.org/domain/${encodeURIComponent(cleanDomain)}`;
  try {
    const res = await fetch(sourceUrl, {
      signal: AbortSignal.timeout(3000),
      headers: { Accept: 'application/rdap+json, application/json' },
    });
    if (!res.ok) return { emails: [], phones: [], sourceUrl };
    const json = (await res.json()) as {
      entities?: Array<{
        roles?: string[];
        vcardArray?: [string, Array<[string, Record<string, unknown>, string, unknown]>];
        entities?: Array<{
          roles?: string[];
          vcardArray?: [string, Array<[string, Record<string, unknown>, string, unknown]>];
        }>;
      }>;
    };

    const emails = new Set<string>();
    const phones = new Set<string>();
    let registrar: string | undefined;
    let orgName: string | undefined;

    const parseEntities = (ents: typeof json.entities) => {
      for (const ent of ents ?? []) {
        const roles = ent.roles ?? [];
        const vcard = ent.vcardArray?.[1] ?? [];
        for (const prop of vcard) {
          const propName = prop[0]?.toLowerCase();
          const val = typeof prop[3] === 'string' ? prop[3].trim() : '';
          if (!val) continue;
          if (propName === 'fn') {
            if (roles.includes('registrar') && !registrar) registrar = val;
            if ((roles.includes('registrant') || roles.includes('administrative')) && !orgName) {
              orgName = val;
            }
          } else if (propName === 'email') {
            const clean = val.toLowerCase();
            if (isCleanExtractedEmail(clean) && clean.endsWith(cleanDomain)) {
              emails.add(clean);
            }
          } else if (propName === 'tel') {
            const norm = normalizePhone(val.replace(/^tel:/i, ''));
            if (isPlausiblePhoneNumber(norm)) phones.add(norm);
          }
        }
        if (ent.entities) parseEntities(ent.entities);
      }
    };

    parseEntities(json.entities);
    return {
      emails: Array.from(emails),
      phones: Array.from(phones),
      registrar,
      orgName,
      sourceUrl,
    };
  } catch {
    return { emails: [], phones: [], sourceUrl };
  }
}

export async function fetchCrtShSubdomains(domain: string): Promise<string[]> {
  const cleanDomain = domain.trim().toLowerCase().replace(/^www\./, '');
  try {
    const res = await fetch(
      `https://crt.sh/?q=${encodeURIComponent(`%.${cleanDomain}`)}&output=json`,
      {
        signal: AbortSignal.timeout(3200),
        headers: { 'User-Agent': 'MarsaMaritimeIntel/1.0' },
      }
    );
    if (!res.ok) return [];
    const rows = (await res.json()) as Array<{ name_value?: string }>;
    const subs = new Set<string>();
    for (const row of rows.slice(0, 120)) {
      const names = (row.name_value ?? '').split(/\s+/);
      for (const raw of names) {
        const host = raw.trim().toLowerCase().replace(/^\*\./, '');
        if (
          host &&
          host !== cleanDomain &&
          host !== `www.${cleanDomain}` &&
          host.endsWith(`.${cleanDomain}`) &&
          !/cpanel|webdisk|autodiscover|cpcontacts|cpcalendars/.test(host)
        ) {
          subs.add(host);
        }
      }
    }

    const priorityRe = /procure|purchas|suppl|vendor|portal|charter|ops|fleet|mail|crew|contact|careers/i;
    return Array.from(subs)
      .sort((a, b) => Number(priorityRe.test(b)) - Number(priorityRe.test(a)))
      .slice(0, 8);
  } catch {
    return [];
  }
}

export async function fetchWaybackDomainIntel(domain: string): Promise<{
  emails: string[];
  signatures: EmailSignatureContext[];
  phones: string[];
  archivedUrls: string[];
}> {
  const cleanDomain = domain.trim().toLowerCase().replace(/^www\./, '');
  try {
    const cdxUrl = `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(
      `${cleanDomain}/*`
    )}&output=json&fl=original,timestamp,mimetype&filter=statuscode:200&collapse=urlkey&limit=40`;
    const res = await fetch(cdxUrl, {
      signal: AbortSignal.timeout(3400),
      headers: { 'User-Agent': 'MarsaMaritimeIntel/1.0' },
    });
    if (!res.ok) return { emails: [], signatures: [], phones: [], archivedUrls: [] };
    const rows = (await res.json()) as string[][];
    if (!Array.isArray(rows) || rows.length <= 1) {
      return { emails: [], signatures: [], phones: [], archivedUrls: [] };
    }

    const candidates = rows
      .slice(1)
      .map(([original, timestamp, mimetype]) => ({ original, timestamp, mimetype }))
      .filter((r) =>
        /contact|procure|purchas|suppl|charter|team|about|imprint|impressum|legal|\.pdf/i.test(
          r.original
        )
      )
      .slice(0, 2);

    const emails = new Set<string>();
    const signatures: EmailSignatureContext[] = [];
    const phones = new Set<string>();
    const archivedUrls: string[] = [];

    await Promise.allSettled(
      candidates.map(async (item) => {
        const snapUrl = `https://web.archive.org/web/${item.timestamp}id_/${item.original}`;
        const page = await fetchHtmlPage(snapUrl);
        if (!page) return;
        archivedUrls.push(`https://web.archive.org/web/${item.timestamp}/${item.original}`);
        for (const e of extractEmailsFromHtml(page.html)) {
          if (e.endsWith(cleanDomain)) emails.add(e);
        }
        const { contexts, jsonLdPhones } = extractEmailContextsFromHtml(
          page.html,
          archivedUrls[archivedUrls.length - 1]
        );
        for (const p of jsonLdPhones) phones.add(p);
        for (const ctx of contexts) {
          if (ctx.email.endsWith(cleanDomain)) {
            emails.add(ctx.email);
            signatures.push(ctx);
            for (const p of ctx.phones) phones.add(p);
          }
        }
      })
    );

    return {
      emails: Array.from(emails),
      signatures,
      phones: Array.from(phones),
      archivedUrls,
    };
  } catch {
    return { emails: [], signatures: [], phones: [], archivedUrls: [] };
  }
}

export type CorporatePatternId =
  | 'first.last'
  | 'flast'
  | 'f.last'
  | 'first_last'
  | 'firstlast'
  | 'first';

export function detectCorporateEmailPattern(
  observedEmails: string[],
  targetDomain?: string | null
): { patternId: CorporatePatternId; patternDisplay: string } | null {
  const cleanDomain = (targetDomain ?? '').toLowerCase().replace(/^www\./, '');
  const counts: Record<CorporatePatternId, number> = {
    'first.last': 0,
    flast: 0,
    'f.last': 0,
    first_last: 0,
    firstlast: 0,
    first: 0,
  };

  for (const raw of observedEmails) {
    const email = raw.trim().toLowerCase();
    const [local, dom] = email.split('@');
    if (!local || !dom) continue;
    if (cleanDomain && dom !== cleanDomain && !dom.endsWith(`.${cleanDomain}`)) {
      continue;
    }
    const base = local.split('+')[0];
    if (ROLE_PREFIXES.has(base) || ROLE_PREFIXES.has(base.split('.')[0])) {
      continue;
    }

    if (/^[a-z]{2,}\.[a-z]{2,}$/.test(base)) {
      counts['first.last'] += 3;
    } else if (/^[a-z]\.[a-z]{2,}$/.test(base)) {
      counts['f.last'] += 3;
    } else if (/^[a-z]{2,}_[a-z]{2,}$/.test(base)) {
      counts['first_last'] += 3;
    } else if (/^[a-z]{4,18}$/.test(base)) {
      // Ambiguous between flast / firstlast / first; slight bump for flast when >= 6 chars
      if (base.length >= 6) counts.flast += 1;
    }
  }

  const best = (Object.entries(counts) as Array<[CorporatePatternId, number]>).sort(
    (a, b) => b[1] - a[1]
  )[0];
  if (!best || best[1] <= 0) return null;

  const domSuffix = cleanDomain ? `@${cleanDomain}` : '@company.com';
  return {
    patternId: best[0],
    patternDisplay: `${best[0]}${domSuffix}`,
  };
}

export function generatePersonEmailPermutations(
  fullName: string,
  domain: string,
  preferredPattern?: CorporatePatternId | string | null
): string[] {
  const cleanDomain = domain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0];
  if (!cleanDomain || !cleanDomain.includes('.')) return [];

  const cleanedName = fullName
    .replace(/^(?:mr|ms|mrs|dr|eng|capt|captain)\.?\s+/i, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z\s-]/g, ' ')
    .trim()
    .toLowerCase();

  const parts = cleanedName.split(/\s+/).filter((p) => p.length >= 1);
  if (parts.length === 0) return [];

  const first = parts[0];
  const last = parts.length > 1 ? parts[parts.length - 1] : '';

  const mapPattern = (id: CorporatePatternId): string | null => {
    if (!last) return id === 'first' ? `${first}@${cleanDomain}` : null;
    switch (id) {
      case 'first.last':
        return `${first}.${last}@${cleanDomain}`;
      case 'flast':
        return `${first[0]}${last}@${cleanDomain}`;
      case 'f.last':
        return `${first[0]}.${last}@${cleanDomain}`;
      case 'first_last':
        return `${first}_${last}@${cleanDomain}`;
      case 'firstlast':
        return `${first}${last}@${cleanDomain}`;
      case 'first':
        return `${first}@${cleanDomain}`;
    }
  };

  const order: CorporatePatternId[] = [
    'first.last',
    'flast',
    'f.last',
    'first_last',
    'firstlast',
    'first',
  ];

  const hintLower = (preferredPattern ?? '').toLowerCase();
  const hintedId = order.find((id) => hintLower.includes(id));
  if (hintedId) {
    order.sort((a, b) => (a === hintedId ? -1 : b === hintedId ? 1 : 0));
  }

  const out: string[] = [];
  for (const id of order) {
    const email = mapPattern(id);
    if (email && !out.includes(email)) out.push(email);
  }
  return out;
}

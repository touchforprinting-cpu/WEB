import dns from 'node:dns/promises';
import net from 'node:net';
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

async function fetchHtmlPage(url: string): Promise<{ finalUrl: string; html: string } | null> {
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(3800),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
      },
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('text/html') && !contentType.includes('text/plain')) {
      return null;
    }
    const html = await res.text();
    return { finalUrl: res.url || url, html };
  } catch {
    return null;
  }
}

async function discoverUrlsFromSitemap(origin: string): Promise<string[]> {
  const discovered: string[] = [];
  const relevantPattern =
    /contact|legal|imprint|impressum|procure|purchas|suppl|vendor|isupplier|manage|exec|leader|board|director|officer|team|global-network|office|charter|ship-management|fleet|investor|media|press|about/i;

  try {
    const res = await fetch(`${origin}/sitemap.xml`, {
      signal: AbortSignal.timeout(3000),
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/gi)].map((m) => m[1].trim());

    const subSitemaps = locs.filter((u) => u.endsWith('.xml'));
    const directUrls = locs.filter((u) => !u.endsWith('.xml') && relevantPattern.test(u));
    discovered.push(...directUrls.slice(0, 12));

    if (subSitemaps.length > 0 && discovered.length < 8) {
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
  return Array.from(new Set(discovered)).slice(0, 12);
}

export async function crawlCompanyWebsiteForEmails(websiteUrl: string): Promise<{
  emails: string[];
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
      crawledPages: [],
      pageTextHighlights: '',
      finalWebsiteUrl: null,
      siteSummary: null,
    };
  }

  const foundEmails = new Set<string>();
  const crawledPages: string[] = [];
  const textSnippets: string[] = [];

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
  const sitemapUrls = await discoverUrlsFromSitemap(activeOrigin);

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
    '/en/contact-us',
  ];
  for (const p of fallbackPaths) {
    targetUrls.add(new URL(p, activeOrigin).toString());
  }

  let siteSummary: string | null = null;

  if (homePage) {
    crawledPages.push(homePage.finalUrl);
    siteSummary = extractPageTitleAndDescription(homePage.html) || null;
    for (const email of extractEmailsFromHtml(homePage.html)) {
      foundEmails.add(email);
    }
    const homeClean = htmlToCleanText(homePage.html);
    if (homeClean.length > 80) {
      textSnippets.push(`[Page: ${homePage.finalUrl}]\n${homeClean.slice(0, 2000)}`);
    }

    const homeOrigin = new URL(homePage.finalUrl).origin;
    const hrefMatches = [...homePage.html.matchAll(/href=["']([^"'#]+)["']/gi)].map(
      (m) => m[1]
    );
    let addedDynamic = 0;
    for (const href of hrefMatches) {
      if (addedDynamic >= 10) break;
      if (
        !/contact|imprint|impressum|legal|procure|purchas|suppl|vendor|office|location|team|leadership|management|board|about|charter|crew|fleet|press|media/i.test(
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

  // 2. Crawl discovered + sitemap + fallback subpages in parallel
  const subUrls = Array.from(targetUrls).slice(0, 16);
  await Promise.allSettled(
    subUrls.map(async (url) => {
      const page = await fetchHtmlPage(url);
      if (!page) return;
      crawledPages.push(page.finalUrl);
      for (const email of extractEmailsFromHtml(page.html)) {
        foundEmails.add(email);
      }
      const cleanText = htmlToCleanText(page.html);
      if (cleanText.length > 80 && textSnippets.join('\n').length < 18000) {
        textSnippets.push(`[Page: ${page.finalUrl}]\n${cleanText.slice(0, 2200)}`);
      }
    })
  );

  return {
    emails: Array.from(foundEmails).slice(0, 50),
    crawledPages: Array.from(new Set(crawledPages)),
    pageTextHighlights: textSnippets.join('\n\n').slice(0, 18000),
    finalWebsiteUrl: homePage?.finalUrl ?? null,
    siteSummary,
  };
}

import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import crypto from 'node:crypto';
import type {
  DomainExtractedEntry,
  DomainExtractResponse,
  GroundingSource,
  MaritimeContact,
  MaritimeDepartment,
  MaritimeSearchResponse,
  VesselDetails,
} from '../types/maritime.ts';
import {
  type AiEngineId,
  querySecondaryEngines,
} from './aiProviders.ts';
import {
  type B2bDomainEnrichmentResult,
  fetchAllB2bDomainIntel,
  findPersonViaB2bProviders,
  verifyEmailViaB2bProviders,
} from './b2bProviders.ts';
import {
  crawlCompanyWebsiteForEmails,
  detectCorporateEmailPattern,
  type EmailSignatureContext,
  extractEmailContextsFromText,
  extractEmailsFromHtml,
  extractPhoneNumbersFromText,
  fetchCrtShSubdomains,
  fetchRdapDomainIntel,
  fetchWaybackDomainIntel,
  generatePersonEmailPermutations,
  inspectDomainHealth,
  verifySingleEmail,
} from './verifier.ts';
import {
  analyzeAisBehavior,
  fetchDatalasticVesselIntel,
  fetchUkCompaniesHouseIntel,
  fetchVesselClassComplianceOsint,
  screenMaritimeSanctions,
  type UkCompaniesHouseResult,
  type VesselClassComplianceResult,
} from './lloydsIntel.ts';

let gemini4CooldownUntil = 0;

const AGGREGATOR_OR_NON_CORP_RE =
  /equasis|marinetraffic|vesselfinder|magicport|shipnext|myshiptracking|fleetmon|balticshipping|maritime-database|shipspotting|vesseltracker|scheepvaartwest|trusteddocks|ship-technology|marinelink|maritime-executive|safety4sea|seanews|hellenicshippingnews|freightwaves|cargonews|portnews|linkedin|wikipedia|wikidata|wikimedia|gleif|bloomberg|reuters|tradewindsnews|lloydslist|seatrade-maritime|gcaptain|splash247|offshore-energy|rivieramm|marineinsight|google\.|youtube\.|facebook\.|instagram\.|twitter\.|x\.com|pinterest\.|bing\.|duckduckgo\.|yahoo\.|zoominfo|rocketreach|apollo\.io|lusha|signalhire|dnb\.com|opencorporates|craft\.co|hugedomains|godaddy|bbc\.|nytimes\.|forbes\.|ft\.com|wsj\.|archive\.org|doi\.org|tandfonline|sciencedirect|springer|wiley\.com|jstor\.org|ncbi\.nlm|researchgate|skyscanner|expedia|booking\.com|tripadvisor|amazon\.|ebay\.|alibaba|topazlabs|swolkov|imo\.im/i;

function normalizeAscii(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function classifyEmailDept(local: string): MaritimeContact['department'] {
  if (/catering|provision|victual|galley|steward/i.test(local)) return 'catering';
  if (/ship.?manage|shipmanagement|\bism\b|fleet.?manage/i.test(local)) return 'ship_management';
  if (/ship.?owner|owners?\b|principal|ownership/i.test(local)) return 'ship_owner';
  if (/charter|commerc|fixture/i.test(local)) return 'chartering';
  if (/ops|operat|voyage|port/i.test(local)) return 'operations';
  if (/tech|fleet|super|safety|hseq|vet/i.test(local)) return 'technical';
  if (/crew|manning|hr|recruit|cadet/i.test(local)) return 'crewing';
  if (/purchas|procure|supply|spare|bunker|vendor|psm/i.test(local)) return 'procurement';
  if (/exec|ceo|director|manage|board|presid/i.test(local)) return 'management';
  return 'general';
}

const GENERIC_COMPANY_TOKENS = new Set([
  'the',
  'and',
  'for',
  'shipping',
  'maritime',
  'marine',
  'logistics',
  'offshore',
  'energy',
  'company',
  'group',
  'international',
  'global',
  'world',
  'services',
  'service',
  'solutions',
  'limited',
  'ltd',
  'fze',
  'fzco',
  'llc',
  'inc',
  'corp',
  'corporation',
  'carriers',
  'carrier',
  'lines',
  'line',
  'mcv',
  'ber',
  'pte',
  'gmbh',
  'aps',
  'srl',
  'spa',
  'official',
  'website',
  'imo',
  'mmsi',
]);

function isDomainRelevantToHints(domain: string, hints: string[]): boolean {
  const cleanDomain = domain.toLowerCase().replace(/^www\./, '');
  const rootLabel = cleanDomain.split('.')[0];
  if (rootLabel.length < 2) return false;

  const tokens = new Set<string>();
  for (const hint of hints) {
    const ascii = normalizeAscii(hint).toLowerCase();
    for (const part of ascii.split(/[^a-z0-9]+/)) {
      if (part.length >= 3 && !/^\d+$/.test(part) && !GENERIC_COMPANY_TOKENS.has(part)) {
        tokens.add(part);
      }
    }
    if (/\bp\s*&\s*o\b|\bp\s+o\b/i.test(ascii)) {
      tokens.add('pomaritime');
      tokens.add('dpworld');
    }
  }

  if (tokens.size === 0) return true;
  for (const t of tokens) {
    if (cleanDomain.includes(t) || t.includes(rootLabel)) return true;
  }
  return false;
}

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#0183;|&#183;/gi, '·')
    .replace(/&#32;/gi, ' ');
}

function extractGroundingSources(response: unknown): GroundingSource[] {
  const r = response as {
    candidates?: Array<{
      groundingMetadata?: {
        groundingChunks?: Array<{
          web?: { uri?: string; title?: string };
        }>;
      };
    }>;
  };
  const chunks = r?.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const seen = new Set<string>();
  const sources: GroundingSource[] = [];

  for (const chunk of chunks) {
    const uri = chunk.web?.uri?.trim();
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    sources.push({
      url: uri,
      title: chunk.web?.title?.trim() || uri,
    });
  }
  return sources;
}

function extractDomainFromUrl(url?: string | null): string | null {
  if (!url) return null;
  try {
    const normalized = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    const parsed = new URL(normalized);
    return parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    const cleaned = url
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .split('/')[0];
    return cleaned.includes('.') ? cleaned : null;
  }
}

function isCorporateCandidateUrl(url?: string | null): boolean {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  const domain = extractDomainFromUrl(url);
  if (!domain) return false;
  if (AGGREGATOR_OR_NON_CORP_RE.test(domain)) return false;
  if (/\.(pdf|jpg|jpeg|png|svg|xml|zip)$/i.test(url)) return false;
  return true;
}

function cleanCompanyLegalName(rawName: string): string {
  return rawName
    .replace(/&/g, ' ')
    .replace(/\b(FZE|FZCO|LLC|LTD|LIMITED|MCV|INC|CORP|CORPORATION|GMBH|SA|AG|BV|NV|PLC|PTE|AS|APS|CO|BER|SP ZOO)\b/gi, ' ')
    .replace(/[-,/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectWebsiteFromResearch(
  text: string,
  sources: GroundingSource[]
): { websiteUrl: string | null; domain: string | null } {
  const explicitMatch = text.match(
    /OFFICIAL_WEBSITE:\s*(https?:\/\/[^\s\])"'>]+|[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i
  );
  if (explicitMatch?.[1]) {
    const raw = explicitMatch[1].trim();
    const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    if (isCorporateCandidateUrl(candidate) && !/unknown|none|n\/a/i.test(raw)) {
      const domain = extractDomainFromUrl(candidate);
      if (domain) {
        return {
          websiteUrl: candidate,
          domain,
        };
      }
    }
  }

  for (const src of sources) {
    if (isCorporateCandidateUrl(src.url)) {
      const d = extractDomainFromUrl(src.url);
      if (d) {
        return { websiteUrl: `https://${d}`, domain: d };
      }
    }
  }

  return { websiteUrl: null, domain: null };
}

function decodeBingTargetUrl(rawHref: string): string | null {
  const decodedHref = decodeHtmlEntities(rawHref);
  if (!/^https?:\/\//i.test(decodedHref)) return null;
  if (decodedHref.includes('bing.com/ck/a')) {
    const uParam = decodedHref.match(/[?&]u=([^&]+)/)?.[1];
    if (uParam && uParam.startsWith('a1')) {
      try {
        const b64 = uParam.slice(2).replace(/-/g, '+').replace(/_/g, '/');
        const target = Buffer.from(b64, 'base64').toString('utf8');
        if (/^https?:\/\//i.test(target)) return target;
      } catch {
        // ignore decode error
      }
    }
    return null;
  }
  if (/^https?:\/\/r\.bing\.com\//i.test(decodedHref)) return null;
  return decodedHref;
}

interface BingResultItem {
  url: string;
  title: string;
  snippet: string;
}

async function fetchBingWebSearch(searchQuery: string): Promise<{
  results: BingResultItem[];
  emails: string[];
  signatures: EmailSignatureContext[];
  phones: string[];
  summary: string;
}> {
  try {
    const sanitized = searchQuery.replace(/&/g, ' ').replace(/\s+/g, ' ').trim();
    const url = `https://www.bing.com/search?q=${encodeURIComponent(sanitized)}`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(4200),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    if (!res.ok) return { results: [], emails: [], signatures: [], phones: [], summary: '' };

    const html = await res.text();
    const results: BingResultItem[] = [];
    const foundEmails = new Set<string>();
    const signatures: EmailSignatureContext[] = [];
    const foundPhones = new Set<string>();

    const blocks = [...html.matchAll(/<li class="b_algo"[\s\S]*?<\/li>/g)];
    for (const blockMatch of blocks.slice(0, 8)) {
      const block = blockMatch[0];
      const hrefRaw = block.match(/<a[^>]+href="(https?:\/\/[^"]+)"/i)?.[1];
      const targetUrl = hrefRaw ? decodeBingTargetUrl(hrefRaw) : null;
      const titleRaw = block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i)?.[1] ?? '';
      const title = decodeHtmlEntities(titleRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      const snippetRaw =
        block.match(/<div class="b_caption"[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] ??
        block.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] ??
        '';
      const snippet = decodeHtmlEntities(
        snippetRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      );

      const combinedText = `${title}\n${snippet}`;
      for (const e of extractEmailsFromHtml(combinedText)) {
        if (!/bing\.com|microsoft\.com|msn\.com|live\.com/i.test(e)) {
          foundEmails.add(e);
        }
      }
      for (const p of extractPhoneNumbersFromText(combinedText)) {
        foundPhones.add(p);
      }
      const snippetContexts = extractEmailContextsFromText(
        combinedText,
        targetUrl || url
      ).filter((ctx) => !/bing\.com|microsoft\.com|msn\.com|live\.com/i.test(ctx.email));
      signatures.push(...snippetContexts);

      if (targetUrl && title) {
        results.push({ url: targetUrl, title, snippet });
      }
    }

    const summary = results
      .map((r) => `- ${r.title} (${r.url})\n  ${r.snippet}`)
      .join('\n');

    return {
      results,
      emails: Array.from(foundEmails),
      signatures,
      phones: Array.from(foundPhones),
      summary,
    };
  } catch {
    return { results: [], emails: [], signatures: [], phones: [], summary: '' };
  }
}

async function fetchDuckDuckGoSearch(searchQuery: string): Promise<{
  results: BingResultItem[];
  emails: string[];
  signatures: EmailSignatureContext[];
  phones: string[];
  summary: string;
}> {
  try {
    const sanitized = searchQuery.replace(/&/g, ' ').replace(/\s+/g, ' ').trim();
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(sanitized)}`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(4000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    if (!res.ok) return { results: [], emails: [], signatures: [], phones: [], summary: '' };

    const html = await res.text();
    const results: BingResultItem[] = [];
    const foundEmails = new Set<string>();
    const signatures: EmailSignatureContext[] = [];
    const foundPhones = new Set<string>();

    const blocks = [...html.matchAll(/<div class="result[\s\S]*?<\/div>\s*<\/div>/gi)];
    for (const blockMatch of blocks.slice(0, 8)) {
      const block = blockMatch[0];
      const hrefRaw = block.match(/class="result__a"[^>]+href="([^"]+)"/i)?.[1];
      let targetUrl = hrefRaw ? decodeHtmlEntities(hrefRaw) : null;
      if (targetUrl && targetUrl.includes('uddg=')) {
        const u = targetUrl.match(/[?&]uddg=([^&]+)/)?.[1];
        if (u) {
          try {
            targetUrl = decodeURIComponent(u);
          } catch {
            // keep raw
          }
        }
      }
      if (targetUrl && targetUrl.startsWith('//')) targetUrl = `https:${targetUrl}`;
      const titleRaw = block.match(/class="result__a"[^>]*>([\s\S]*?)<\/a>/i)?.[1] ?? '';
      const title = decodeHtmlEntities(titleRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      const snippetRaw = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/i)?.[1] ?? '';
      const snippet = decodeHtmlEntities(snippetRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

      const combinedText = `${title}\n${snippet}`;
      for (const e of extractEmailsFromHtml(combinedText)) {
        if (!/duckduckgo\.com/i.test(e)) {
          foundEmails.add(e);
        }
      }
      for (const p of extractPhoneNumbersFromText(combinedText)) {
        foundPhones.add(p);
      }
      const snippetContexts = extractEmailContextsFromText(
        combinedText,
        targetUrl || url
      ).filter((ctx) => !/duckduckgo\.com/i.test(ctx.email));
      signatures.push(...snippetContexts);

      if (targetUrl && /^https?:\/\//i.test(targetUrl) && title) {
        results.push({ url: targetUrl, title, snippet });
      }
    }

    const summary = results
      .map((r) => `- ${r.title} (${r.url})\n  ${r.snippet}`)
      .join('\n');

    return {
      results,
      emails: Array.from(foundEmails),
      signatures,
      phones: Array.from(foundPhones),
      summary,
    };
  } catch {
    return { results: [], emails: [], signatures: [], phones: [], summary: '' };
  }
}

async function fetchVesselFinderIntel(query: string): Promise<{
  summary: string;
  sources: GroundingSource[];
  vesselFacts: Partial<VesselDetails>;
}> {
  const vesselFacts: Partial<VesselDetails> = {};
  try {
    const cleanQ = normalizeAscii(query).replace(/^imo\s*/i, '').trim();
    const searchUrl = `https://www.vesselfinder.com/vessels?name=${encodeURIComponent(cleanQ)}`;
    const res = await fetch(searchUrl, {
      signal: AbortSignal.timeout(4000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
    });
    if (!res.ok) return { summary: '', sources: [], vesselFacts };
    const html = await res.text();
    const detailMatches = [...html.matchAll(/href="(\/vessels\/details\/[0-9]+)"/g)].map(
      (m) => m[1]
    );
    const uniquePath = detailMatches[0];
    const sources: GroundingSource[] = [{ title: `VesselFinder: ${query}`, url: searchUrl }];

    if (!uniquePath) {
      return { summary: '', sources: [], vesselFacts };
    }

    const detailUrl = `https://www.vesselfinder.com${uniquePath}`;
    const detRes = await fetch(detailUrl, {
      signal: AbortSignal.timeout(4000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
    });
    if (!detRes.ok) return { summary: '', sources, vesselFacts };

    const detHtml = await detRes.text();
    sources.unshift({
      title: `VesselFinder Details (${uniquePath.split('/').pop()})`,
      url: detailUrl,
    });
    const cleanText = decodeHtmlEntities(
      detHtml
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    );

    const imo = cleanText.match(/IMO number\s+([0-9]{7})/i)?.[1];
    const name = cleanText.match(/Vessel Name\s+([A-Z0-9\s-]{2,40}?)\s+Ship Type/i)?.[1]?.trim();
    const type = cleanText.match(/Ship Type\s+([A-Za-z0-9\s/-]{2,40}?)\s+Flag/i)?.[1]?.trim();
    const flag = cleanText.match(/Flag\s+([A-Za-z\s]{2,35}?)\s+Year of Build/i)?.[1]?.trim();
    const buildYear = cleanText.match(/Year of Build\s+([0-9]{4})/i)?.[1];
    const dwt = cleanText.match(/Deadweight \(t\)\s+([0-9,]+)/i)?.[1];
    const gt = cleanText.match(/Gross Tonnage\s+([0-9,]+)/i)?.[1];
    const mmsi = detHtml.match(/MMSI\s*[:<>/tdh\s"]*\b([0-9]{9})\b/i)?.[1];
    const callSign = cleanText.match(/Callsign\s+([A-Z0-9]{3,10})\b/i)?.[1];
    const dimMatch = cleanText.match(/Length \/ Beam\s+([0-9.]+\s*\/\s*[0-9.]+\s*m)/i)?.[1];
    const aisPosMatch = cleanText.match(/The current position of [^.]+ is (?:at|in)\s+([^.]+?)\s+reported\s+([^.]+?)\s+by AIS/i);
    const destEtaMatch = cleanText.match(
      /Destination\s+([A-Za-z0-9,.\s()-]{2,55}?)\s+ETA:\s*([A-Za-z]{3}\s+\d{1,2},\s+\d{2}:\d{2}|-)/i
    );
    const lastPortMatch = cleanText.match(
      /Last Port\s+([A-Za-z0-9,.\s()-]{2,55}?)\s+ATD:\s*([A-Za-z]{3}\s+\d{1,2},\s+\d{2}:\d{2}(?:\s+UTC)?)/i
    );
    const speedMatch = cleanText.match(/sailing at a speed of\s+([0-9.]+\s*knots)/i)?.[1];
    const draughtMatch = cleanText.match(/Current draught\s+([0-9.]+\s*m)/i)?.[1];

    if (name) vesselFacts.vesselName = name;
    if (imo) vesselFacts.imoNumber = imo;
    if (mmsi) vesselFacts.mmsi = mmsi;
    if (callSign) vesselFacts.callSign = callSign;
    if (type) vesselFacts.vesselType = type;
    if (flag) vesselFacts.flag = flag;
    if (buildYear) vesselFacts.buildYear = buildYear;
    if (dwt) vesselFacts.dwt = `${dwt} t`;
    if (gt) vesselFacts.grossTonnage = gt;
    if (dimMatch) vesselFacts.dimensions = dimMatch.replace('/', '×').trim();
    if (aisPosMatch?.[1]) vesselFacts.aisPosition = aisPosMatch[1].trim();
    if (aisPosMatch?.[2]) vesselFacts.aisLastReport = aisPosMatch[2].trim();
    if (destEtaMatch?.[1]) vesselFacts.destination = destEtaMatch[1].trim();
    if (destEtaMatch?.[2] && !/^-/.test(destEtaMatch[2].trim())) vesselFacts.eta = destEtaMatch[2].trim();
    if (lastPortMatch?.[1]) {
      vesselFacts.lastPort = lastPortMatch[2]
        ? `${lastPortMatch[1].trim()} (${lastPortMatch[2].trim()})`
        : lastPortMatch[1].trim();
    }
    const speedParts = [speedMatch, draughtMatch].filter(Boolean);
    if (speedParts.length) vesselFacts.speedDraught = speedParts.join(' · ');

    return {
      summary: `[VesselFinder Live AIS & Record: ${detailUrl}]\n${cleanText.slice(0, 2600)}`,
      sources,
      vesselFacts,
    };
  } catch {
    return { summary: '', sources: [], vesselFacts };
  }
}

interface MagicPortCompanyContact {
  name: string;
  role: string;
  department: MaritimeDepartment;
  email: string;
  sourceUrl: string;
  sourceNote: string;
}

interface MagicPortCompanyIntelResult {
  summary: string;
  companyPatch: {
    companyName?: string | null;
    companyImo?: string | null;
    officialWebsite?: string | null;
    headquarters?: string | null;
    country?: string | null;
    fleetSummary?: string | null;
    maritimeSector?: string | null;
    sanctionsScreening?: string | null;
    overviewEn?: string | null;
  };
  contacts: MagicPortCompanyContact[];
  source: GroundingSource | null;
}

function scoreMagicPortCompanySlug(url: string, queryTerm: string): number {
  const slug = url.split('/').pop()?.toLowerCase() ?? '';
  const queryTokens = normalizeAscii(queryTerm)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 1 && !GENERIC_COMPANY_TOKENS.has(t));

  let score = 0;
  for (const token of queryTokens) {
    if (slug === token) score += 20;
    else if (slug.startsWith(`${token}-`) || slug.includes(`-${token}-`)) score += 10;
    else if (token.length >= 2 && slug.includes(token)) score += 6;
  }
  if (/(^|-)(ship-management|carriers|maritime|management|tankers|bulk)(-|$)/i.test(slug)) {
    score += 2;
  }
  if (/(development|holding|investment)/i.test(slug)) {
    score -= 2;
  }
  score -= slug.length * 0.02;
  return score;
}

async function fetchMagicPortVesselIntel(
  query: string,
  imoHint?: string | null
): Promise<{
  summary: string;
  vesselFacts: Partial<VesselDetails>;
  ownerManagerLinks: string[];
  emails: string[];
  source: GroundingSource | null;
}> {
  const vesselFacts: Partial<VesselDetails> = {};
  try {
    const searchTerm = (imoHint || normalizeAscii(query).replace(/^imo\s*/i, '')).trim();
    const searchUrl = `https://magicport.ai/vessels?search=${encodeURIComponent(searchTerm)}`;
    const searchRes = await fetch(searchUrl, {
      signal: AbortSignal.timeout(4500),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
    });
    if (!searchRes.ok) {
      return { summary: '', vesselFacts, ownerManagerLinks: [], emails: [], source: null };
    }
    const searchHtml = await searchRes.text();
    const linkMatches = [
      ...searchHtml.matchAll(/href="(https:\/\/magicport\.ai\/vessels\/[^"]+)"/gi),
    ]
      .map((m) => m[1])
      .filter((u) => u.includes('mmsi-') || u.includes('imo-'));

    const magicPortUrl = linkMatches[0];
    if (!magicPortUrl) {
      return { summary: '', vesselFacts, ownerManagerLinks: [], emails: [], source: null };
    }

    const res = await fetch(magicPortUrl, {
      signal: AbortSignal.timeout(4500),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
    });
    if (!res.ok) {
      return { summary: '', vesselFacts, ownerManagerLinks: [], emails: [], source: null };
    }
    const html = await res.text();
    const cleanBody = decodeHtmlEntities(
      html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
    );

    const ownerManagerLinks = Array.from(
      new Set(
        [...html.matchAll(/href="(https:\/\/magicport\.ai\/owners-managers\/[^"?#]+)"/gi)].map(
          (m) => m[1]
        )
      )
    );

    const emails = extractEmailsFromHtml(html).filter(
      (e) => !/@magicport\.ai$/i.test(e) && !/example\.com/i.test(e)
    );

    const ownerMatch = cleanBody.match(
      /(?:^|[."]\s+)([A-Z0-9][A-Z0-9&,'()\/ -]{2,80}?)\s+is the registered owner of\s+([A-Z0-9 -]{2,50})/i
    );
    const commMatch = cleanBody.match(
      /(?:^|[."]\s+)([A-Z0-9][A-Z0-9&,'()\/ -]{2,80}?)\s+is the commercial manager of\s+([A-Z0-9 -]{2,50})/i
    );
    const ismMatch = cleanBody.match(
      /(?:^|[."]\s+)([A-Z0-9][A-Z0-9&,'()\/ -]{2,80}?)\s+is the ISM manager of\s+([A-Z0-9 -]{2,50})/i
    );
    const imoMatch = cleanBody.match(/\bIMO\s*([0-9]{7})\b/i);
    const mmsiMatch = cleanBody.match(/\bMMSI\s*([0-9]{9})\b/i);
    const callSignMatch = cleanBody.match(/call sign\s+([A-Z0-9]{3,10})\b/i);
    const flagMatch =
      cleanBody.match(/sailing under the flag of\s+([A-Z][A-Za-z\s-]{2,35}?)(?:\.|,|\s+and|\s+is|\s+with)/i) ||
      cleanBody.match(/\bFlag\s+([A-Z][A-Za-z\s-]{2,35}?)(?:\s+Vessel Type|\s+IMO|\s+MMSI|\.|,)/i);
    const typeMatch =
      cleanBody.match(/classified as a[n]?\s+([a-zA-Z0-9\s/-]{3,40}?)(?:\.|,|\s+built|\s+with|\s+under|\s+sailing)/i) ||
      cleanBody.match(/\bShip Type\s+([A-Za-z0-9\s/-]{3,40}?)(?:\s+IMO|\s+Flag|\.|,)/i);
    const builtMatch =
      cleanBody.match(/built in\s+(\d{4})\b/i) ||
      cleanBody.match(/\bYear of Build\s+(\d{4})\b/i);
    const gtMatch = cleanBody.match(/Gross Tonnage\s+([0-9,]+)/i);
    const dwtMatch = cleanBody.match(/Deadweight\s+([0-9,]+\s*t)/i);
    const loaMatch = cleanBody.match(/Length overall \(LOA\)\s+([0-9.]+\s*m)/i);
    const beamMatch = cleanBody.match(/Beam\s+([0-9.]+\s*m)/i);
    const destMatch = cleanBody.match(/en route to\s+([A-Z0-9\s()-]{2,50}?)\s*(?:\.|$)/i);
    const titleName = html.match(/<title>([^<(]+)/i)?.[1]?.trim();

    let sanctionsStatus: string | null = null;
    if (/is currently not sanctioned/i.test(cleanBody)) {
      sanctionsStatus = 'Not Sanctioned (300+ Global Watchlists Clear)';
    } else if (/is sanctioned|sanctioned vessel|OFAC/i.test(cleanBody)) {
      sanctionsStatus = 'Sanctions Alert Flagged (Verify Watchlist)';
    }

    const portsMatch = cleanBody.match(
      /In the last 12 months, the vessel has visited\s+([^.]+?)\.\s+Full port call history/i
    );
    const portCallHistory = portsMatch?.[1]
      ? portsMatch[1]
          .split(/\s*,\s*(?=[A-Z]{2,})|\s+and\s+/)
          .map((s) => s.trim())
          .filter((s) => /\([A-Z]{5}\)/.test(s) || s.length > 3)
          .slice(0, 8)
      : [];

    if (titleName) vesselFacts.vesselName = titleName;
    if (imoMatch?.[1]) vesselFacts.imoNumber = imoMatch[1];
    if (mmsiMatch?.[1]) vesselFacts.mmsi = mmsiMatch[1];
    if (callSignMatch?.[1]) vesselFacts.callSign = callSignMatch[1];
    if (flagMatch?.[1]) vesselFacts.flag = flagMatch[1].trim();
    if (typeMatch?.[1]) vesselFacts.vesselType = typeMatch[1].trim();
    if (builtMatch?.[1]) vesselFacts.buildYear = builtMatch[1];
    if (gtMatch?.[1]) vesselFacts.grossTonnage = gtMatch[1];
    if (dwtMatch?.[1]) vesselFacts.dwt = dwtMatch[1];
    if (loaMatch?.[1] && beamMatch?.[1]) {
      vesselFacts.dimensions = `${loaMatch[1].trim()} × ${beamMatch[1].trim()}`;
    }
    if (destMatch?.[1]) vesselFacts.destination = destMatch[1].trim();
    if (sanctionsStatus) vesselFacts.sanctionsStatus = sanctionsStatus;
    if (portCallHistory.length) vesselFacts.portCallHistory = portCallHistory;
    if (ownerMatch?.[1]) vesselFacts.registeredOwner = ownerMatch[1].trim();
    if (commMatch?.[1]) vesselFacts.commercialOperator = commMatch[1].trim();
    if (ismMatch?.[1]) vesselFacts.ismManager = ismMatch[1].trim();

    const summaryLines = [
      ownerMatch ? `Registered Owner: ${ownerMatch[1].trim()}` : '',
      commMatch ? `Commercial Manager / Operator: ${commMatch[1].trim()}` : '',
      ismMatch ? `ISM / Technical Manager: ${ismMatch[1].trim()}` : '',
      vesselFacts.flag ? `Flag: ${vesselFacts.flag}` : '',
      vesselFacts.vesselType ? `Vessel Type: ${vesselFacts.vesselType}` : '',
      sanctionsStatus ? `Sanctions Screening: ${sanctionsStatus}` : '',
      portCallHistory.length ? `Recent Port Calls (12m): ${portCallHistory.join('; ')}` : '',
    ].filter(Boolean);

    return {
      summary: summaryLines.length
        ? `[MagicPort Vessel Ownership & Sanctions Registry: ${magicPortUrl}]\n${summaryLines.join('\n')}`
        : '',
      vesselFacts,
      ownerManagerLinks,
      emails,
      source: {
        title: `MagicPort Registry (${vesselFacts.vesselName || 'Vessel Ownership & Sanctions'})`,
        url: magicPortUrl,
      },
    };
  } catch {
    return { summary: '', vesselFacts, ownerManagerLinks: [], emails: [], source: null };
  }
}

async function fetchMagicPortCompanyIntel(
  queryOrName: string,
  directUrl?: string | null
): Promise<MagicPortCompanyIntelResult> {
  const empty: MagicPortCompanyIntelResult = {
    summary: '',
    companyPatch: {},
    contacts: [],
    source: null,
  };
  try {
    let targetCompanyUrl =
      directUrl && /^https:\/\/magicport\.ai\/owners-managers\/[^/]+\/[^/]+/i.test(directUrl)
        ? directUrl
        : null;

    if (!targetCompanyUrl) {
      const normalizedQuery = normalizeAscii(queryOrName)
        .replace(/\./g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const cleanedQuery = cleanCompanyLegalName(queryOrName)
        .replace(/\./g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      const searchCandidates = Array.from(
        new Set([normalizedQuery, cleanedQuery].filter((t) => t.length >= 2))
      );

      for (const term of searchCandidates) {
        const searchUrl = `https://magicport.ai/owners-managers?search=${encodeURIComponent(term)}`;
        const searchRes = await fetch(searchUrl, {
          signal: AbortSignal.timeout(4500),
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          },
        });
        if (!searchRes.ok) continue;
        const searchHtml = await searchRes.text();
        const foundLinks = Array.from(
          new Set(
            [
              ...searchHtml.matchAll(
                /href="(https:\/\/magicport\.ai\/owners-managers\/[a-z0-9-]+\/[a-z0-9-]+)"/gi
              ),
            ].map((m) => m[1])
          )
        );
        if (foundLinks.length > 0) {
          foundLinks.sort(
            (a, b) => scoreMagicPortCompanySlug(b, queryOrName) - scoreMagicPortCompanySlug(a, queryOrName)
          );
          targetCompanyUrl = foundLinks[0];
          break;
        }
      }
    }

    if (!targetCompanyUrl) return empty;

    const res = await fetch(targetCompanyUrl, {
      signal: AbortSignal.timeout(4500),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
    });
    if (!res.ok) return empty;
    const html = await res.text();

    // Parse JSON-LD @graph Organization schema embedded on MagicPort owners-managers pages
    let orgNode: Record<string, unknown> | null = null;
    const jsonLdMatches = [
      ...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi),
    ];
    for (const match of jsonLdMatches) {
      try {
        const rawJson = JSON.parse(match[1].trim()) as Record<string, unknown>;
        const graph = Array.isArray(rawJson['@graph'])
          ? (rawJson['@graph'] as Array<Record<string, unknown>>)
          : [rawJson];
        const foundOrg = graph.find((node) => {
          const t = node['@type'];
          return t === 'Organization' || (Array.isArray(t) && t.includes('Organization'));
        });
        if (foundOrg) {
          orgNode = foundOrg;
          break;
        }
      } catch {
        // Ignore malformed JSON-LD blocks
      }
    }

    const companyName =
      typeof orgNode?.name === 'string' ? decodeHtmlEntities(orgNode.name).trim() : null;
    const companyImo =
      orgNode?.identifier !== undefined && orgNode?.identifier !== null
        ? String(orgNode.identifier).trim()
        : null;

    const addrObj =
      orgNode?.address && typeof orgNode.address === 'object'
        ? (orgNode.address as Record<string, unknown>)
        : null;
    const headquarters =
      typeof addrObj?.streetAddress === 'string'
        ? decodeHtmlEntities(addrObj.streetAddress).trim().replace(/\.$/, '')
        : null;
    const country =
      typeof addrObj?.addressCountry === 'string'
        ? decodeHtmlEntities(addrObj.addressCountry).trim()
        : null;

    let officialWebsite: string | null = null;
    const rawSameAs = orgNode?.sameAs;
    const sameAsList = Array.isArray(rawSameAs)
      ? rawSameAs.filter((v): v is string => typeof v === 'string')
      : typeof rawSameAs === 'string'
        ? [rawSameAs]
        : [];
    for (const candidate of sameAsList) {
      const normalizedUrl = /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`;
      if (isCorporateCandidateUrl(normalizedUrl)) {
        officialWebsite = normalizedUrl;
        break;
      }
    }

    const vesselCountNum =
      typeof orgNode?.numberOfVehicles === 'number'
        ? orgNode.numberOfVehicles
        : typeof orgNode?.numberOfVehicles === 'string' && /^\d+$/.test(orgNode.numberOfVehicles)
          ? Number(orgNode.numberOfVehicles)
          : null;

    const contacts: MagicPortCompanyContact[] = [];
    const seenEmails = new Set<string>();
    const rawEmailList = Array.isArray(orgNode?.email)
      ? orgNode.email.filter((e): e is string => typeof e === 'string')
      : typeof orgNode?.email === 'string'
        ? [orgNode.email]
        : [];

    for (const rawEntry of rawEmailList) {
      const m = decodeHtmlEntities(rawEntry).match(
        /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})(?:\s*\(([^)]+)\))?/
      );
      if (!m) continue;
      const email = m[1].trim().toLowerCase();
      if (/@magicport\.ai$/i.test(email) || seenEmails.has(email)) continue;
      seenEmails.add(email);

      const details = m[2]?.trim();
      if (details) {
        const parts = details.split(',').map((p) => p.trim()).filter(Boolean);
        const personName = parts[0] || `${email.split('@')[0]}@`;
        const personRole = parts.slice(1).join(', ') || 'Maritime Operations / Management';
        contacts.push({
          name: personName,
          role: personRole,
          department: classifyEmailDept(`${personRole} ${email.split('@')[0]}`),
          email,
          sourceUrl: targetCompanyUrl,
          sourceNote: `Published on MagicPort Company Registry (${companyName || 'Owners & Managers'})`,
        });
      } else {
        const local = email.split('@')[0];
        contacts.push({
          name: `${local}@`,
          role: `MagicPort Listed Maritime Desk (${local})`,
          department: classifyEmailDept(local),
          email,
          sourceUrl: targetCompanyUrl,
          sourceNote: `Published on MagicPort Company Registry (${companyName || 'Owners & Managers'})`,
        });
      }
    }

    const htmlEmails = extractEmailsFromHtml(html);
    for (const he of htmlEmails) {
      const lower = he.toLowerCase();
      if (/@magicport\.ai$/i.test(lower) || /example\.com/i.test(lower) || seenEmails.has(lower)) {
        continue;
      }
      seenEmails.add(lower);
      const local = lower.split('@')[0];
      contacts.push({
        name: `${local}@`,
        role: `MagicPort Listed Maritime Desk (${local})`,
        department: classifyEmailDept(local),
        email: lower,
        sourceUrl: targetCompanyUrl,
        sourceNote: `Published on MagicPort Company Registry (${companyName || 'Owners & Managers'})`,
      });
    }

    const cleanBody = decodeHtmlEntities(
      html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
    );

    const dwtMatch =
      cleanBody.match(/combined deadweight tonnage(?:\s*\(DWT\))? of\s+([0-9,]+)\s*(?:DWT|metric tons|t)/i) ||
      cleanBody.match(/([0-9,]{4,})\s*DWT\b/i);
    const bodyVesselCountMatch =
      cleanBody.match(/(?:manages|operates|fleet of)\s+(?:a fleet of\s+)?([0-9,]+)\s+vessels?/i);
    const vesselCountStr = vesselCountNum
      ? `${vesselCountNum} vessels`
      : bodyVesselCountMatch?.[1]
        ? `${bodyVesselCountMatch[1]} vessels`
        : null;

    const compRawMatch = cleanBody.match(
      /((?:Bulk Carrier|Container Ship|Crude Oil Tanker|Chemical\/Oil Products Tanker|Oil Products Tanker|General Cargo|LNG Tanker|LPG Tanker|Ro-Ro|Offshore|Tug)(?:\s+[A-Za-z0-9/&-]+){0,3}\s+\d+(?:\.\d+)?%(?:\s*,?\s*(?:Bulk Carrier|Container Ship|Crude Oil Tanker|Chemical\/Oil Products Tanker|Oil Products Tanker|General Cargo|LNG Tanker|LPG Tanker|Ro-Ro|Offshore|Tug|Other)(?:\s+[A-Za-z0-9/&-]+){0,3}\s+\d+(?:\.\d+)?%)*)/i
    );
    const portsCountMatch = cleanBody.match(/Active in\s+([0-9,]+)\s+ports/i);
    const topPortsMatch = cleanBody.match(
      /(?:top visited ports|most visited ports|frequently visits)[^.]{0,30}(?:include|:)\s*([^.]{5,220})/i
    );
    const sanctionsMatch = cleanBody.match(
      /Based on MagicPort's screening against 300\+ international sanctions watchlists,[^.]{10,240}\./i
    );

    const rolesDetected: string[] = [];
    if (/\bISM Manager\b/i.test(cleanBody)) rolesDetected.push('ISM Manager');
    if (/\bRegistered Owner\b/i.test(cleanBody)) rolesDetected.push('Registered Owner');
    if (/\bCommercial Manager\b/i.test(cleanBody)) rolesDetected.push('Commercial Manager');

    const fleetCompClean = compRawMatch?.[1]
      ? compRawMatch[1].replace(/\s+/g, ' ').trim().slice(0, 100)
      : null;
    const fleetParts = [vesselCountStr, dwtMatch?.[1] ? `${dwtMatch[1]} DWT` : null, fleetCompClean].filter(
      (v): v is string => Boolean(v)
    );
    const fleetSummary = fleetParts.length > 0 ? fleetParts.join(' · ') : null;

    let maritimeSector: string | null = null;
    if (fleetCompClean) {
      const topType = fleetCompClean.match(
        /(Bulk Carrier|Container Ship|Crude Oil Tanker|Chemical\/Oil Products Tanker|Oil Products Tanker|General Cargo|LNG Tanker|LPG Tanker|Ro-Ro|Offshore)/i
      )?.[1];
      if (topType) maritimeSector = `${topType} Operations & Fleet Management`;
    }

    let sanctionsScreening: string | null = null;
    if (sanctionsMatch?.[0]) {
      const sText = sanctionsMatch[0];
      const isNotSanctioned = /\bnot sanctioned\b/i.test(sText);
      const isActivelySanctioned = !isNotSanctioned && /\b(?:is|currently)\s+sanctioned\b/i.test(sText);
      const isElevatedRisk = /\belevated risk\b|\bhigh risk\b/i.test(sText);
      if (isActivelySanctioned) {
        sanctionsScreening = `ALERT (MagicPort): ${sText}`;
      } else if (isElevatedRisk) {
        sanctionsScreening = 'Not Sanctioned (MagicPort: Elevated Risk)';
      } else {
        sanctionsScreening = 'Clear on MagicPort 300+ Global Watchlists';
      }
    }

    const overviewSentences = [
      companyName
        ? `${companyName}${rolesDetected.length ? ` (${rolesDetected.join(', ')})` : ''}${
            country ? ` based in ${country}` : ''
          }`
        : null,
      fleetSummary ? `operates ${fleetSummary}` : null,
      portsCountMatch?.[1] ? `with fleet activity across ${portsCountMatch[1]} global ports` : null,
    ].filter(Boolean);
    const overviewEn =
      overviewSentences.length > 0 ? `${overviewSentences.join(' ')}.` : null;

    const summaryLines = [
      companyName ? `Official Legal Name: ${companyName}` : '',
      companyImo ? `Company IMO: ${companyImo}` : '',
      officialWebsite ? `Official Website (MagicPort): ${officialWebsite}` : '',
      headquarters || country ? `Headquarters: ${[headquarters, country].filter(Boolean).join(', ')}` : '',
      rolesDetected.length ? `Maritime Roles: ${rolesDetected.join(', ')}` : '',
      fleetSummary ? `Fleet Summary: ${fleetSummary}` : '',
      portsCountMatch?.[1] ? `Active Ports: ${portsCountMatch[1]} ports` : '',
      topPortsMatch?.[1] ? `Top Visited Ports: ${topPortsMatch[1].trim()}` : '',
      sanctionsMatch?.[0] ? `Sanctions Screening: ${sanctionsMatch[0]}` : '',
      contacts.length
        ? `Published Contacts: ${contacts.map((c) => `${c.email} (${c.name} - ${c.role})`).join('; ')}`
        : '',
    ].filter(Boolean);

    return {
      summary: summaryLines.length
        ? `[MagicPort Company & Fleet Registry: ${targetCompanyUrl}]\n${summaryLines.join('\n')}`
        : '',
      companyPatch: {
        companyName,
        companyImo,
        officialWebsite,
        headquarters,
        country,
        fleetSummary,
        maritimeSector,
        sanctionsScreening,
        overviewEn,
      },
      contacts,
      source: {
        title: `MagicPort Company Registry (${companyName || queryOrName})`,
        url: targetCompanyUrl,
      },
    };
  } catch {
    return empty;
  }
}

async function fetchMyShipTrackingIntel(
  query: string,
  imoHint?: string | null
): Promise<{
  summary: string;
  vesselFacts: Partial<VesselDetails>;
  source: GroundingSource | null;
}> {
  const vesselFacts: Partial<VesselDetails> = {};
  try {
    const searchTerm = (imoHint || normalizeAscii(query).replace(/^imo\s*/i, '')).trim();
    const searchUrl = `https://www.myshiptracking.com/vessels?name=${encodeURIComponent(searchTerm)}`;
    const searchRes = await fetch(searchUrl, {
      signal: AbortSignal.timeout(4000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
    });
    if (!searchRes.ok) return { summary: '', vesselFacts, source: null };
    const searchHtml = await searchRes.text();
    const vesselPath = searchHtml.match(/href="(\/vessels\/[^"]+imo-[0-9]{7}[^"]*)"/i)?.[1];
    if (!vesselPath) return { summary: '', vesselFacts, source: null };

    const detailUrl = `https://www.myshiptracking.com${vesselPath}`;
    const detRes = await fetch(detailUrl, {
      signal: AbortSignal.timeout(4000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
    });
    if (!detRes.ok) return { summary: '', vesselFacts, source: null };
    const detHtml = await detRes.text();
    const clean = decodeHtmlEntities(
      detHtml
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
    );

    const imo = clean.match(/\bIMO\s+([0-9]{7})\b/i)?.[1];
    const mmsi = clean.match(/\bMMSI\s+([0-9]{9})\b/i)?.[1];
    const callSign = clean.match(/\bCall Sign\s+([A-Z0-9]{3,10})\b/i)?.[1];
    const flag = clean.match(/\bFlag\s+([A-Za-z\s]{2,30}?)\s+Call Sign/i)?.[1]?.trim();
    const size = clean.match(/\bSize\s+([0-9]+\s*x\s*[0-9]+\s*m)/i)?.[1];
    const owner = clean.match(/\bOwner\s+([A-Za-z0-9&.,'() -]{3,70}?)\s+(?:Current Trip|Last|Photo)/i)?.[1]?.trim();

    if (imo) vesselFacts.imoNumber = imo;
    if (mmsi) vesselFacts.mmsi = mmsi;
    if (callSign) vesselFacts.callSign = callSign;
    if (flag) vesselFacts.flag = flag;
    if (size) vesselFacts.dimensions = size.replace(/\s*x\s*/i, ' × ');
    if (owner && !/^(---|-|N\/A)$/i.test(owner)) vesselFacts.registeredOwner = owner;

    return {
      summary: `[MyShipTracking Live AIS: ${detailUrl}]\n${clean.slice(0, 1400)}`,
      vesselFacts,
      source: {
        title: `MyShipTracking AIS (${imo ? `IMO ${imo}` : query})`,
        url: detailUrl,
      },
    };
  } catch {
    return { summary: '', vesselFacts, source: null };
  }
}

async function fetchWikipediaAndWikidataIntel(query: string): Promise<{
  summary: string;
  officialWebsite: string | null;
  sources: GroundingSource[];
}> {
  const sources: GroundingSource[] = [];
  let officialWebsite: string | null = null;
  const parts: string[] = [];

  const MARITIME_TEXT_RE =
    /\b(shipping|maritime|ship|vessel|fleet|tanker|carrier|container|offshore|logistics|navigation|naval|freight|cargo|bulk)\b/i;

  const queryWiki = async (term: string) => {
    const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(
      term
    )}&gsrlimit=4&prop=extracts|extlinks|pageprops&exintro=1&explaintext=1&ellimit=25&format=json`;

    const wikiRes = await fetch(wikiUrl, {
      signal: AbortSignal.timeout(3800),
      headers: {
        'User-Agent': 'MarsaMaritimeIntel/1.0 (https://marsa-maritime.vercel.app)',
      },
    });
    if (!wikiRes.ok) return [];
    const wikiJson = (await wikiRes.json()) as {
      query?: {
        pages?: Record<
          string,
          {
            pageid: number;
            title: string;
            index?: number;
            extract?: string;
            extlinks?: Array<{ '*'?: string }>;
            pageprops?: { wikibase_item?: string };
          }
        >;
      };
    };
    return Object.values(wikiJson.query?.pages ?? {}).sort(
      (a, b) => (a.index ?? 99) - (b.index ?? 99)
    );
  };

  try {
    let pages = await queryWiki(query);
    let top =
      pages.find(
        (p) =>
          p.extract &&
          MARITIME_TEXT_RE.test(`${p.title} ${p.extract}`) &&
          !/disambiguation|surname|given name/i.test(p.extract)
      ) ?? null;

    if (!top) {
      const shippingPages = await queryWiki(`${query} shipping company`);
      top =
        shippingPages.find(
          (p) =>
            p.extract &&
            MARITIME_TEXT_RE.test(`${p.title} ${p.extract}`) &&
            !/disambiguation|surname|given name/i.test(p.extract)
        ) ??
        shippingPages[0] ??
        pages[0];
    }

    if (top?.title && !/may refer to:|surname|given name/i.test(top.extract || '')) {
      const pageUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(
        top.title.replace(/ /g, '_')
      )}`;
      sources.push({ title: `Wikipedia: ${top.title}`, url: pageUrl });
      if (top.extract) {
        parts.push(`[Wikipedia: ${top.title}]\n${top.extract.slice(0, 1800)}`);
      }

      // Check Wikidata P856 first (authoritative official website property)
      const qid = top.pageprops?.wikibase_item;
      if (qid) {
        try {
          const wdRes = await fetch(
            `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qid}&props=claims|descriptions&languages=en&format=json`,
            {
              signal: AbortSignal.timeout(3200),
              headers: {
                'User-Agent': 'MarsaMaritimeIntel/1.0 (https://marsa-maritime.vercel.app)',
              },
            }
          );
          if (wdRes.ok) {
            const wdJson = (await wdRes.json()) as {
              entities?: Record<
                string,
                {
                  descriptions?: { en?: { value?: string } };
                  claims?: Record<
                    string,
                    Array<{ mainsnak?: { datavalue?: { value?: unknown } } }>
                  >;
                }
              >;
            };
            const entity = wdJson.entities?.[qid];
            const p856 = entity?.claims?.P856?.[0]?.mainsnak?.datavalue?.value;
            if (typeof p856 === 'string' && isCorporateCandidateUrl(p856)) {
              officialWebsite = p856;
              sources.push({ title: `${top.title} Official Website`, url: p856 });
            }
            if (entity?.descriptions?.en?.value) {
              parts.push(`[Wikidata ${qid}]: ${top.title} — ${entity.descriptions.en.value}`);
            }
          }
        } catch {
          // ignore Wikidata timeout
        }
      }

      // Fallback to Wikipedia extlinks ONLY if domain clearly matches the company/page title
      if (!officialWebsite && top.extlinks?.length) {
        for (const link of top.extlinks) {
          const u = link['*'];
          if (!u || !isCorporateCandidateUrl(u)) continue;
          const domain = extractDomainFromUrl(u);
          if (!domain) continue;
          if (isDomainRelevantToHints(domain, [top.title, query])) {
            officialWebsite = `https://${domain}`;
            sources.push({ title: `${top.title} Official Site`, url: officialWebsite });
            break;
          }
        }
      }
    }
  } catch {
    // ignore Wikipedia timeout
  }

  return {
    summary: parts.join('\n\n'),
    officialWebsite,
    sources,
  };
}

async function fetchGleifIntel(query: string): Promise<{
  summary: string;
  sources: GroundingSource[];
  hqCity?: string;
  country?: string;
  legalName?: string;
  leiCode?: string;
  directParentName?: string;
  ultimateParentName?: string;
}> {
  try {
    const url = `https://api.gleif.org/api/v1/lei-records?filter[entity.legalName]=${encodeURIComponent(
      query
    )}&page[size]=6`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(3500),
      headers: { Accept: 'application/vnd.api+json' },
    });
    if (!res.ok) return { summary: '', sources: [] };
    const json = (await res.json()) as {
      data?: Array<{
        id: string;
        attributes?: {
          entity?: {
            legalName?: { name?: string };
            headquartersAddress?: { city?: string; country?: string };
          };
        };
      }>;
    };
    const records = json.data ?? [];
    const rec =
      records.find((r) =>
        /shipping|maritime|marine|transport|logistics|carriers|navigation|tanker|offshore|line|ltd|fze|aps|gmbh|inc|plc|llc|sa\b/i.test(
          r.attributes?.entity?.legalName?.name ?? ''
        )
      ) ?? records[0];
    if (!rec?.attributes?.entity) return { summary: '', sources: [] };
    const ent = rec.attributes.entity;

    // Fetch Level-2 Direct Parent & Ultimate Beneficial Parent from GLEIF (Lloyd's-style ownership hierarchy)
    const fetchParentName = async (rel: 'direct-parent' | 'ultimate-parent') => {
      try {
        const pRes = await fetch(`https://api.gleif.org/api/v1/lei-records/${rec.id}/${rel}`, {
          signal: AbortSignal.timeout(2500),
          headers: { Accept: 'application/vnd.api+json' },
        });
        if (!pRes.ok) return undefined;
        const pJson = (await pRes.json()) as {
          data?: {
            attributes?: {
              entity?: { legalName?: { name?: string } };
            };
          };
        };
        return pJson.data?.attributes?.entity?.legalName?.name;
      } catch {
        return undefined;
      }
    };

    const [directParentName, ultimateParentName] = await Promise.all([
      fetchParentName('direct-parent'),
      fetchParentName('ultimate-parent'),
    ]);

    const parentNotes = [
      directParentName ? `Direct Parent: ${directParentName}` : '',
      ultimateParentName ? `Ultimate Beneficial Parent: ${ultimateParentName}` : '',
    ]
      .filter(Boolean)
      .join(', ');

    return {
      summary: `[GLEIF Multi-Tier Ownership Registry]: Legal Name: ${
        ent.legalName?.name ?? query
      }, HQ: ${ent.headquartersAddress?.city ?? ''}, ${
        ent.headquartersAddress?.country ?? ''
      }, LEI: ${rec.id}${parentNotes ? `, ${parentNotes}` : ''}`,
      sources: [
        {
          title: `GLEIF LEI & Ownership Record (${rec.id})`,
          url: `https://search.gleif.org/#/record/${rec.id}`,
        },
      ],
      hqCity: ent.headquartersAddress?.city,
      country: ent.headquartersAddress?.country,
      legalName: ent.legalName?.name,
      leiCode: rec.id,
      directParentName,
      ultimateParentName,
    };
  } catch {
    return { summary: '', sources: [] };
  }
}

const DEPT_SEARCH_KEYWORDS: Record<MaritimeDepartment, string> = {
  management: '"managing director" OR CEO OR executive OR director',
  ship_owner: '"ship owner" OR "registered owner" OR shipowner OR owner OR principal',
  ship_management: '"ship management" OR "ISM manager" OR "fleet management" OR "vessel manager"',
  technical: '"technical" OR "technical department" OR "technical superintendent" OR "fleet manager"',
  catering: 'catering OR provisions OR victualling OR galley OR steward',
  procurement: 'procurement OR purchasing OR "supply chain" OR spares',
  chartering: 'chartering OR commercial OR fixtures OR broker',
  operations: 'operations OR "fleet operations" OR "port operations"',
  crewing: 'crewing OR manning OR "crew manager" OR seafarer',
  general: 'contact OR info OR headquarters',
};

export async function runMaritimeIntelligenceSearch(params: {
  query: string;
  queryType: 'auto' | 'vessel' | 'company';
  targetDepartment?: MaritimeDepartment | 'all';
  engines?: AiEngineId[];
}): Promise<MaritimeSearchResponse> {
  const ai = getAiClient();
  const query = params.query.trim();
  const targetDepartment = params.targetDepartment && params.targetDepartment !== 'all' ? params.targetDepartment : null;
  const activeEngines: string[] = [];

  const focusHint = targetDepartment
    ? `\n   - SPECIAL FOCUS DEPARTMENT REQUESTED BY USER: **${targetDepartment.replace('_', ' ').toUpperCase()}** (${DEPT_SEARCH_KEYWORDS[targetDepartment]}). Prioritize finding emails and leaders in this department.`
    : '';

  const stage1Prompt = `
You are a senior Maritime Intelligence & Corporate Verification Analyst.
Investigate this maritime target (type hint: ${params.queryType}): "${query}"

Tasks:
1. Determine if "${query}" is a specific vessel (ship/tanker/bulker/container/offshore) or a shipping/maritime company.
2. If it is a vessel:
   - Identify IMO number, MMSI, Flag, Vessel Type, Build Year, DWT, Registered Owner, ISM/Technical Manager, and Commercial Operator.
   - Focus contact discovery on the primary ISM Manager / Technical Manager / Commercial Operator / Ship's Owner.
3. Identify the primary shipping company's official corporate website URL, headquarters, fleet summary, maritime sector, and standard corporate email format (e.g. first.last@domain.com, flast@domain.com).
   On the very first line of your response, write:
   OFFICIAL_WEBSITE: <url>
4. PRIORITIZE finding emails and leaders for:
   - **Catering & Provisions** (catering@, provisions@, Catering Manager, Provisions / Victualling Buyer).
   - **Ship Management / ISM Management** (shipmanagement@, ism@, Ship Management Director, Fleet Manager).
   - **Technical Dept. & Marine Superintendents** (technical@, tech@, Technical Manager, Technical Superintendent, Fleet Director).
   - **Ship's Owner / Registered Owner** (owner@, owners@, Ship Owner, Managing Owner, Principal).
   - **Procurement / Purchasing / Supply Chain / Technical Spares** (purchasing@, procurement@, supply@, spares@, Head of Procurement, Purchasing Manager).
   - **Executive Management, Chartering, Operations, & Crewing** desks.${focusHint}
5. List any exact publicly observed emails AND the full names/titles of real leaders across these departments.
`.trim();

  const tryGemini4 = Date.now() >= gemini4CooldownUntil;

  const geminiPromise = (async () => {
    if (!ai) {
      return {
        text: '',
        sources: [] as GroundingSource[],
        usedGrounding: false,
        engineLabel: 'Live Maritime Registries',
      };
    }

    if (tryGemini4) {
      try {
        const res = await Promise.race([
          ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: stage1Prompt,
            config: {
              tools: [{ googleSearch: {} }],
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            },
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Gemini 4 grounding timeout')), 5500)
          ),
        ]);
        return {
          text: res.text ?? '',
          sources: extractGroundingSources(res),
          usedGrounding: true,
          engineLabel: 'Gemini Search',
        };
      } catch {
        gemini4CooldownUntil = Date.now() + 2 * 60 * 1000;
      }
    }

    try {
      const res = await Promise.race([
        ai.models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents: stage1Prompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Gemini flash timeout')), 5000)
        ),
      ]);
      if (res.text) {
        return {
          text: res.text,
          sources: [] as GroundingSource[],
          usedGrounding: false,
          engineLabel: 'Gemini AI',
        };
      }
    } catch {
      // Fall through gracefully to live maritime registries + Bing web search
    }

    return {
      text: '',
      sources: [] as GroundingSource[],
      usedGrounding: false,
      engineLabel: 'Live Maritime Registries',
    };
  })();

  // Phase 1A: Run Gemini, secondary AI, VesselFinder, MagicPort, Bing Web Search, Wikipedia/Wikidata, and GLEIF in parallel
  const bingVesselOrCompanyPromise =
    params.queryType === 'company'
      ? fetchBingWebSearch(`${normalizeAscii(query)} shipping maritime official website email`)
      : fetchBingWebSearch(`${normalizeAscii(query)} vessel owner manager`);

  const deptQueryBoost = targetDepartment ? ` ${DEPT_SEARCH_KEYWORDS[targetDepartment]}` : '';
  const bingCompanyExtraPromise =
    params.queryType === 'vessel'
      ? Promise.resolve({ results: [], emails: [], signatures: [], phones: [], summary: '' })
      : fetchBingWebSearch(
          `${normalizeAscii(query)} ${
            targetDepartment
              ? DEPT_SEARCH_KEYWORDS[targetDepartment]
              : 'catering OR "ship management" OR technical OR owner OR procurement OR chartering'
          } email contact`
        );

  const bingLinkedInLeadershipPromise =
    params.queryType === 'vessel'
      ? Promise.resolve({ results: [], emails: [], signatures: [], phones: [], summary: '' })
      : fetchBingWebSearch(
          `site:linkedin.com/in/ "${normalizeAscii(query)}" (${
            targetDepartment
              ? DEPT_SEARCH_KEYWORDS[targetDepartment]
              : 'catering OR "ship management" OR technical OR owner OR procurement OR purchasing OR chartering OR "fleet"'
          })${deptQueryBoost ? '' : ''}`
        );

  const [
    geminiResult,
    secondaryResults,
    vfIntel,
    magicPortIntel,
    magicPortCompanyPrimary,
    mstIntel,
    wikiIntelRaw,
    gleifIntel,
    ukChIntelPrimary,
    bingPrimary,
    bingExtra,
    bingLinkedIn,
  ] = await Promise.all([
    geminiPromise,
    querySecondaryEngines(stage1Prompt, params.engines),
    params.queryType === 'company'
      ? Promise.resolve({
          summary: '',
          sources: [] as GroundingSource[],
          vesselFacts: {} as Partial<VesselDetails>,
        })
      : fetchVesselFinderIntel(query),
    params.queryType === 'company'
      ? Promise.resolve({
          summary: '',
          vesselFacts: {} as Partial<VesselDetails>,
          ownerManagerLinks: [] as string[],
          emails: [] as string[],
          source: null as GroundingSource | null,
        })
      : fetchMagicPortVesselIntel(query),
    params.queryType === 'vessel'
      ? Promise.resolve<MagicPortCompanyIntelResult>({
          summary: '',
          companyPatch: {},
          contacts: [],
          source: null,
        })
      : fetchMagicPortCompanyIntel(query),
    params.queryType === 'company'
      ? Promise.resolve({
          summary: '',
          vesselFacts: {} as Partial<VesselDetails>,
          source: null as GroundingSource | null,
        })
      : fetchMyShipTrackingIntel(query),
    params.queryType === 'vessel'
      ? Promise.resolve({
          summary: '',
          officialWebsite: null as string | null,
          sources: [] as GroundingSource[],
        })
      : fetchWikipediaAndWikidataIntel(query),
    fetchGleifIntel(query),
    params.queryType === 'vessel'
      ? Promise.resolve<UkCompaniesHouseResult>({
          officers: [],
          beneficialOwners: [],
          source: null,
        })
      : fetchUkCompaniesHouseIntel(query),
    bingVesselOrCompanyPromise,
    bingCompanyExtraPromise,
    bingLinkedInLeadershipPromise,
  ]);

  // Guard against unrelated Wikipedia matches when VesselFinder, MagicPort, or MyShipTracking confirmed this query is a vessel
  const isConfirmedVessel = Boolean(
    vfIntel.vesselFacts.imoNumber ||
      magicPortIntel.vesselFacts.imoNumber ||
      magicPortIntel.vesselFacts.registeredOwner ||
      mstIntel.vesselFacts.imoNumber ||
      params.queryType === 'vessel'
  );
  const wikiIntel =
    isConfirmedVessel &&
    wikiIntelRaw.summary &&
    !/ship|vessel|carrier|tanker|container|shipping|maritime|imo\s*[0-9]{7}/i.test(
      wikiIntelRaw.summary
    )
      ? { summary: '', officialWebsite: null, sources: [] as GroundingSource[] }
      : wikiIntelRaw;

  activeEngines.push(geminiResult.engineLabel);
  if (
    bingPrimary.results.length > 0 ||
    vfIntel.summary ||
    magicPortIntel.summary ||
    magicPortCompanyPrimary.summary ||
    mstIntel.summary
  ) {
    activeEngines.push('Live AIS & Maritime Registries');
  }
  for (const sec of secondaryResults) {
    activeEngines.push(sec.label);
  }

  // Merge factual vessel metadata from VesselFinder + MagicPort + MyShipTracking
  const mergedVesselFacts: Partial<VesselDetails> = {
    vesselName:
      vfIntel.vesselFacts.vesselName ||
      magicPortIntel.vesselFacts.vesselName ||
      mstIntel.vesselFacts.vesselName ||
      undefined,
    imoNumber:
      vfIntel.vesselFacts.imoNumber ||
      magicPortIntel.vesselFacts.imoNumber ||
      mstIntel.vesselFacts.imoNumber,
    mmsi:
      vfIntel.vesselFacts.mmsi ||
      magicPortIntel.vesselFacts.mmsi ||
      mstIntel.vesselFacts.mmsi,
    callSign:
      vfIntel.vesselFacts.callSign ||
      magicPortIntel.vesselFacts.callSign ||
      mstIntel.vesselFacts.callSign,
    flag:
      vfIntel.vesselFacts.flag ||
      magicPortIntel.vesselFacts.flag ||
      mstIntel.vesselFacts.flag,
    vesselType: vfIntel.vesselFacts.vesselType || magicPortIntel.vesselFacts.vesselType,
    buildYear: vfIntel.vesselFacts.buildYear || magicPortIntel.vesselFacts.buildYear,
    dwt: vfIntel.vesselFacts.dwt || magicPortIntel.vesselFacts.dwt,
    grossTonnage:
      vfIntel.vesselFacts.grossTonnage || magicPortIntel.vesselFacts.grossTonnage,
    dimensions:
      vfIntel.vesselFacts.dimensions ||
      magicPortIntel.vesselFacts.dimensions ||
      mstIntel.vesselFacts.dimensions,
    registeredOwner:
      magicPortIntel.vesselFacts.registeredOwner ||
      vfIntel.vesselFacts.registeredOwner ||
      mstIntel.vesselFacts.registeredOwner,
    ismManager:
      magicPortIntel.vesselFacts.ismManager || vfIntel.vesselFacts.ismManager,
    commercialOperator:
      magicPortIntel.vesselFacts.commercialOperator ||
      vfIntel.vesselFacts.commercialOperator,
    aisPosition: vfIntel.vesselFacts.aisPosition,
    aisLastReport: vfIntel.vesselFacts.aisLastReport,
    destination: vfIntel.vesselFacts.destination || magicPortIntel.vesselFacts.destination,
    eta: vfIntel.vesselFacts.eta,
    lastPort: vfIntel.vesselFacts.lastPort,
    speedDraught: vfIntel.vesselFacts.speedDraught,
    sanctionsStatus: magicPortIntel.vesselFacts.sanctionsStatus,
    portCallHistory: magicPortIntel.vesselFacts.portCallHistory,
  };

  // Multi-Tier Corporate Hierarchy: resolve GLEIF LEI + UK Companies House PSC/Directors + MagicPort Company Page for Owner / Manager
  const ownerLookupTarget =
    mergedVesselFacts.registeredOwner || mergedVesselFacts.ismManager || mergedVesselFacts.commercialOperator;
  const preferredMagicPortOperatorName =
    mergedVesselFacts.ismManager ||
    mergedVesselFacts.commercialOperator ||
    mergedVesselFacts.registeredOwner ||
    query;
  const bestMagicPortOperatorUrl =
    magicPortIntel.ownerManagerLinks.length > 0
      ? [...magicPortIntel.ownerManagerLinks].sort(
          (a, b) =>
            scoreMagicPortCompanySlug(b, preferredMagicPortOperatorName) -
            scoreMagicPortCompanySlug(a, preferredMagicPortOperatorName)
        )[0]
      : null;

  const [ownerGleifIntel, ownerUkChIntel, ownerMagicPortCompany] = await Promise.all([
    ownerLookupTarget && !gleifIntel.leiCode
      ? fetchGleifIntel(cleanCompanyLegalName(ownerLookupTarget))
      : Promise.resolve(null),
    ownerLookupTarget && !ukChIntelPrimary.companyNumber
      ? fetchUkCompaniesHouseIntel(cleanCompanyLegalName(ownerLookupTarget))
      : Promise.resolve(null),
    !magicPortCompanyPrimary.summary && (bestMagicPortOperatorUrl || ownerLookupTarget)
      ? fetchMagicPortCompanyIntel(
          cleanCompanyLegalName(preferredMagicPortOperatorName),
          bestMagicPortOperatorUrl
        )
      : Promise.resolve(null),
  ]);
  const effectiveGleif = gleifIntel.leiCode ? gleifIntel : (ownerGleifIntel ?? gleifIntel);
  const effectiveUkCh = ukChIntelPrimary.companyNumber
    ? ukChIntelPrimary
    : (ownerUkChIntel ?? ukChIntelPrimary);
  const effectiveMagicPortCompany = magicPortCompanyPrimary.summary
    ? magicPortCompanyPrimary
    : (ownerMagicPortCompany ?? magicPortCompanyPrimary);

  if (effectiveGleif.ultimateParentName || effectiveGleif.directParentName) {
    mergedVesselFacts.beneficialOwner =
      effectiveGleif.ultimateParentName || effectiveGleif.directParentName || undefined;
  } else if (effectiveUkCh.beneficialOwners.length > 0) {
    mergedVesselFacts.beneficialOwner = effectiveUkCh.beneficialOwners[0];
  }

  const combinedResearchText = [
    geminiResult.text,
    ...secondaryResults.map((s) => `\n=== ${s.label.toUpperCase()} ===\n${s.text}`),
  ]
    .filter(Boolean)
    .join('\n\n');

  const allSourcesMap = new Map<string, GroundingSource>();
  for (const s of [
    ...geminiResult.sources,
    ...vfIntel.sources,
    ...(magicPortIntel.source ? [magicPortIntel.source] : []),
    ...(effectiveMagicPortCompany.source ? [effectiveMagicPortCompany.source] : []),
    ...(mstIntel.source ? [mstIntel.source] : []),
    ...wikiIntel.sources,
    ...effectiveGleif.sources,
    ...(effectiveUkCh.source ? [effectiveUkCh.source] : []),
    ...bingPrimary.results.slice(0, 4).map((r) => ({ title: r.title, url: r.url })),
    ...bingExtra.results.slice(0, 3).map((r) => ({ title: r.title, url: r.url })),
  ]) {
    allSourcesMap.set(s.url, s);
  }

  const knownVesselCompanies = [
    mergedVesselFacts.ismManager,
    mergedVesselFacts.commercialOperator,
    mergedVesselFacts.registeredOwner,
    effectiveMagicPortCompany.companyPatch.companyName,
  ].filter((v): v is string => Boolean(v));

  const operatorHints =
    knownVesselCompanies.length > 0 ? knownVesselCompanies : [query];

  let detected = detectWebsiteFromResearch(
    combinedResearchText,
    Array.from(allSourcesMap.values())
  );
  if (
    detected.domain &&
    !geminiResult.usedGrounding &&
    !isDomainRelevantToHints(detected.domain, operatorHints)
  ) {
    detected = { websiteUrl: null, domain: null };
  }

  let resolvedWebsite =
    detected.websiteUrl ||
    wikiIntel.officialWebsite ||
    effectiveMagicPortCompany.companyPatch.officialWebsite ||
    null;
  let resolvedDomain =
    detected.domain ||
    extractDomainFromUrl(wikiIntel.officialWebsite) ||
    extractDomainFromUrl(effectiveMagicPortCompany.companyPatch.officialWebsite);

  // Phase 1C: Vessel-to-Operator Official Website Bridge!
  // Check both ISM Manager and Commercial Operator via Wikipedia/Wikidata + Bing so any subsidiary/acquisition resolves accurately
  const primaryOperatorRaw =
    mergedVesselFacts.ismManager ||
    mergedVesselFacts.commercialOperator ||
    mergedVesselFacts.registeredOwner ||
    null;

  const operatorCandidates = Array.from(
    new Set(
      [
        mergedVesselFacts.ismManager,
        mergedVesselFacts.commercialOperator,
        mergedVesselFacts.registeredOwner,
      ]
        .filter((v): v is string => Boolean(v))
        .map((v) => cleanCompanyLegalName(v))
        .filter((v) => v.length >= 3)
    )
  ).slice(0, 2);

  let operatorWikiIntel = { summary: '', officialWebsite: null as string | null, sources: [] as GroundingSource[] };
  let operatorBing = {
    results: [] as BingResultItem[],
    emails: [] as string[],
    signatures: [] as EmailSignatureContext[],
    phones: [] as string[],
    summary: '',
  };

  if (!resolvedWebsite && operatorCandidates.length > 0) {
    const lookups = await Promise.all(
      operatorCandidates.map(async (cleanOp) => {
        const [opWiki, opBing] = await Promise.all([
          fetchWikipediaAndWikidataIntel(cleanOp),
          fetchBingWebSearch(`${cleanOp} shipping maritime official website`),
        ]);
        return { cleanOp, opWiki, opBing };
      })
    );

    for (const item of lookups) {
      if (item.opWiki.summary) {
        operatorWikiIntel.summary = [operatorWikiIntel.summary, item.opWiki.summary]
          .filter(Boolean)
          .join('\n\n');
      }
      operatorWikiIntel.sources.push(...item.opWiki.sources);
      operatorBing.results.push(...item.opBing.results);
      operatorBing.emails.push(...item.opBing.emails);
      operatorBing.signatures.push(...item.opBing.signatures);
      operatorBing.phones.push(...item.opBing.phones);
      if (item.opBing.summary) {
        operatorBing.summary = [operatorBing.summary, item.opBing.summary]
          .filter(Boolean)
          .join('\n');
      }

      for (const s of [
        ...item.opWiki.sources,
        ...item.opBing.results.slice(0, 4).map((r) => ({ title: r.title, url: r.url })),
      ]) {
        allSourcesMap.set(s.url, s);
      }

      if (!resolvedWebsite) {
        const bingRelevant = item.opBing.results.find((r) => {
          if (!isCorporateCandidateUrl(r.url)) return false;
          const d = extractDomainFromUrl(r.url);
          return d ? isDomainRelevantToHints(d, [item.cleanOp, ...operatorHints]) : false;
        })?.url;

        const opCandidate = item.opWiki.officialWebsite || bingRelevant || null;
        if (opCandidate) {
          operatorWikiIntel.officialWebsite = opCandidate;
          resolvedWebsite = opCandidate;
          resolvedDomain = extractDomainFromUrl(opCandidate);
        }
      }
    }
  }

  // Step 2: Multi-engine Live Website Crawl + PDF/vCard + DNS + RDAP + crt.sh + Wayback + Bing + DuckDuckGo + B2B + Lloyd's Compliance & AIS
  const [
    crawlResult,
    domainHealth,
    domainEmailSearch,
    signatureEmailSearch,
    ddgDomainSearch,
    rdapIntel,
    crtSubdomains,
    waybackIntel,
    initialB2bIntel,
    classComplianceIntel,
    datalasticPatch,
    sanctionsResult,
  ] = await Promise.all([
    resolvedWebsite
      ? crawlCompanyWebsiteForEmails(resolvedWebsite)
      : Promise.resolve({
          emails: [],
          emailSignatures: {} as Record<string, EmailSignatureContext>,
          sitePhones: [] as string[],
          crawledPages: [],
          pageTextHighlights: '',
          finalWebsiteUrl: null,
          siteSummary: null,
        }),
    resolvedDomain ? inspectDomainHealth(resolvedDomain) : Promise.resolve(null),
    resolvedDomain
      ? fetchBingWebSearch(
          `"@${resolvedDomain}" ${
            targetDepartment
              ? DEPT_SEARCH_KEYWORDS[targetDepartment]
              : 'catering OR "ship management" OR technical OR owner OR procurement OR chartering'
          } email`
        )
      : Promise.resolve({ results: [], emails: [], signatures: [], phones: [], summary: '' }),
    resolvedDomain
      ? fetchBingWebSearch(`"@${resolvedDomain}" "Tel" OR "Mobile" OR "Direct" OR "Regards" OR filetype:pdf`)
      : Promise.resolve({ results: [], emails: [], signatures: [], phones: [], summary: '' }),
    resolvedDomain
      ? fetchDuckDuckGoSearch(`"@${resolvedDomain}"`)
      : Promise.resolve({ results: [], emails: [], signatures: [], phones: [], summary: '' }),
    resolvedDomain
      ? fetchRdapDomainIntel(resolvedDomain)
      : Promise.resolve({
          emails: [] as string[],
          phones: [] as string[],
          orgName: undefined as string | undefined,
          sourceUrl: '',
        }),
    resolvedDomain ? fetchCrtShSubdomains(resolvedDomain) : Promise.resolve([]),
    resolvedDomain
      ? fetchWaybackDomainIntel(resolvedDomain)
      : Promise.resolve({ emails: [], signatures: [], phones: [], archivedUrls: [] }),
    resolvedDomain
      ? fetchAllB2bDomainIntel(resolvedDomain, targetDepartment ?? 'all')
      : Promise.resolve<B2bDomainEnrichmentResult>({
          contacts: [],
          companyPatch: {},
          activeProviders: [],
          sources: [],
        }),
    isConfirmedVessel
      ? fetchVesselClassComplianceOsint(
          mergedVesselFacts.imoNumber,
          mergedVesselFacts.vesselName || query
        )
      : Promise.resolve<VesselClassComplianceResult>({ sources: [] }),
    isConfirmedVessel
      ? fetchDatalasticVesselIntel(
          mergedVesselFacts.imoNumber,
          mergedVesselFacts.vesselName || query
        )
      : Promise.resolve(null),
    screenMaritimeSanctions({
      imoNumber: mergedVesselFacts.imoNumber,
      vesselName: mergedVesselFacts.vesselName || (isConfirmedVessel ? query : null),
      entities: [
        query,
        effectiveMagicPortCompany.companyPatch.companyName,
        mergedVesselFacts.registeredOwner,
        mergedVesselFacts.ismManager,
        mergedVesselFacts.commercialOperator,
        effectiveGleif.ultimateParentName,
        effectiveGleif.directParentName,
        ...effectiveUkCh.beneficialOwners,
      ],
      magicPortSanctions:
        mergedVesselFacts.sanctionsStatus ||
        effectiveMagicPortCompany.companyPatch.sanctionsScreening,
    }),
  ]);

  if (datalasticPatch) {
    mergedVesselFacts.imoNumber = mergedVesselFacts.imoNumber || datalasticPatch.imoNumber;
    mergedVesselFacts.mmsi = mergedVesselFacts.mmsi || datalasticPatch.mmsi;
    mergedVesselFacts.callSign = mergedVesselFacts.callSign || datalasticPatch.callSign;
    mergedVesselFacts.vesselName = mergedVesselFacts.vesselName || datalasticPatch.vesselName;
    mergedVesselFacts.flag = mergedVesselFacts.flag || datalasticPatch.flag;
    mergedVesselFacts.vesselType = mergedVesselFacts.vesselType || datalasticPatch.vesselType;
    mergedVesselFacts.buildYear = mergedVesselFacts.buildYear || datalasticPatch.buildYear;
    mergedVesselFacts.dwt = mergedVesselFacts.dwt || datalasticPatch.dwt;
    mergedVesselFacts.grossTonnage =
      mergedVesselFacts.grossTonnage || datalasticPatch.grossTonnage;
    mergedVesselFacts.dimensions = mergedVesselFacts.dimensions || datalasticPatch.dimensions;
    mergedVesselFacts.aisPosition = mergedVesselFacts.aisPosition || datalasticPatch.aisPosition;
    mergedVesselFacts.destination = mergedVesselFacts.destination || datalasticPatch.destination;
    mergedVesselFacts.eta = mergedVesselFacts.eta || datalasticPatch.eta;
    mergedVesselFacts.speedDraught =
      mergedVesselFacts.speedDraught || datalasticPatch.speedDraught;
  }

  for (const s of [...classComplianceIntel.sources, ...sanctionsResult.sources]) {
    allSourcesMap.set(s.url, s);
  }

  const aisBehavior = analyzeAisBehavior({
    aisLastReport: mergedVesselFacts.aisLastReport,
    destination: mergedVesselFacts.destination,
    speedDraught: mergedVesselFacts.speedDraught,
    sanctionsStatus: sanctionsResult.summaryEn,
  });

  // Handle corporate domain redirects (e.g. pomaritime.com -> dpworld.com)
  const redirectedDomain = extractDomainFromUrl(crawlResult.finalWebsiteUrl);
  const effectiveWebsite = crawlResult.finalWebsiteUrl || resolvedWebsite;
  const effectiveDomain =
    (redirectedDomain && !AGGREGATOR_OR_NON_CORP_RE.test(redirectedDomain)
      ? redirectedDomain
      : resolvedDomain) || resolvedDomain;

  const effectiveDomainHealth =
    effectiveDomain && effectiveDomain !== resolvedDomain
      ? await inspectDomainHealth(effectiveDomain)
      : domainHealth;

  const signatureMap = new Map<string, EmailSignatureContext>(
    Object.entries(crawlResult.emailSignatures)
  );
  const absorbSignatureContexts = (items: EmailSignatureContext[]) => {
    for (const ctx of items) {
      const key = ctx.email.toLowerCase();
      const prev = signatureMap.get(key);
      if (
        !prev ||
        ctx.phones.length > prev.phones.length ||
        ctx.signatureSnippet.length > prev.signatureSnippet.length
      ) {
        signatureMap.set(key, ctx);
      }
    }
  };

  absorbSignatureContexts([
    ...bingPrimary.signatures,
    ...bingExtra.signatures,
    ...operatorBing.signatures,
    ...domainEmailSearch.signatures,
    ...signatureEmailSearch.signatures,
    ...ddgDomainSearch.signatures,
    ...waybackIntel.signatures,
  ]);

  const webObservedEmails = new Set<string>([
    ...bingPrimary.emails,
    ...bingExtra.emails,
    ...operatorBing.emails,
    ...domainEmailSearch.emails,
    ...signatureEmailSearch.emails,
    ...ddgDomainSearch.emails,
    ...rdapIntel.emails,
    ...waybackIntel.emails,
    ...magicPortIntel.emails,
    ...effectiveMagicPortCompany.contacts.map((c) => c.email),
  ]);
  for (const s of [
    ...domainEmailSearch.results.slice(0, 3),
    ...signatureEmailSearch.results.slice(0, 3),
    ...ddgDomainSearch.results.slice(0, 2),
  ]) {
    allSourcesMap.set(s.url, { title: s.title, url: s.url });
  }
  if (rdapIntel.sourceUrl && (rdapIntel.emails.length > 0 || rdapIntel.orgName)) {
    allSourcesMap.set(rdapIntel.sourceUrl, {
      title: `RDAP Registry (${effectiveDomain || resolvedDomain})`,
      url: rdapIntel.sourceUrl,
    });
  }
  for (const archUrl of waybackIntel.archivedUrls) {
    allSourcesMap.set(archUrl, { title: 'Wayback Historical Archive', url: archUrl });
  }

  const groundingSources = Array.from(allSourcesMap.values()).slice(0, 24);

  const signatureHighlightsText = Array.from(signatureMap.values())
    .slice(0, 12)
    .map(
      (s) =>
        `Email: ${s.email}${s.phones.length ? ` | Phones: ${s.phones.join(', ')}` : ''}\nSource: ${s.pageUrl}\nSignature Block:\n${s.signatureSnippet}`
    )
    .join('\n---\n');

  // Step 3: Structured Synthesis via Gemini (gracefully falls back if Gemini is unavailable/503)
  const synthesisPrompt = `
Synthesize all maritime intelligence below into clean, structured JSON.

Target query: "${query}"
Detected official website: "${effectiveWebsite || 'Unknown'}"
Detected official domain: "${effectiveDomain || 'Unknown'}"

=== MULTI-ENGINE AI RESEARCH ===
${combinedResearchText || 'None (use live registries below)'}
${vfIntel.summary ? `\n=== VESSELFINDER LIVE RECORD ===\n${vfIntel.summary}` : ''}
${magicPortIntel.summary ? `\n=== MAGICPORT VESSEL OWNERSHIP & SANCTIONS REGISTRY ===\n${magicPortIntel.summary}` : ''}
${effectiveMagicPortCompany.summary ? `\n=== MAGICPORT COMPANY & FLEET REGISTRY ===\n${effectiveMagicPortCompany.summary}` : ''}
${mstIntel.summary ? `\n=== MYSHIPTRACKING LIVE AIS ===\n${mstIntel.summary}` : ''}
${wikiIntel.summary ? `\n=== WIKIPEDIA / WIKIDATA ===\n${wikiIntel.summary}` : ''}
${operatorWikiIntel.summary ? `\n=== OPERATOR WIKIPEDIA / WIKIDATA ===\n${operatorWikiIntel.summary}` : ''}
${effectiveGleif.summary ? `\n=== GLEIF CORPORATE & BENEFICIAL OWNERSHIP REGISTRY ===\n${effectiveGleif.summary}` : ''}
${bingPrimary.summary ? `\n=== LIVE WEB SEARCH SNIPPETS ===\n${bingPrimary.summary}` : ''}
${operatorBing.summary ? `\n=== OPERATOR WEB SNIPPETS ===\n${operatorBing.summary}` : ''}
${signatureEmailSearch.summary ? `\n=== DOMAIN SIGNATURE & CORRESPONDENCE CITATIONS ===\n${signatureEmailSearch.summary}` : ''}

=== DIRECT LIVE WEBSITE CRAWL & EXTRACTED SIGNATURES ===
Crawled pages: ${crawlResult.crawledPages.join(', ') || 'None'}
Observed emails on site: ${crawlResult.emails.join(', ') || 'None'}
Observed emails in live web snippets: ${Array.from(webObservedEmails).join(', ') || 'None'}
Observed corporate phones: ${crawlResult.sitePhones.join(', ') || 'None'}
Site summary: ${crawlResult.siteSummary || 'None'}
Extracted Email Signatures & Contact Blocks:
${signatureHighlightsText || 'None'}
Live page text (contact/team/leadership/about/procurement):
${crawlResult.pageTextHighlights || 'None'}

=== CITATION URLS ===
${groundingSources.map((s) => `- ${s.title}: ${s.url}`).join('\n')}

CRITICAL RULES:
1. Include ALL real emails observed in the Direct Live Website Crawl and Live Web Snippets.
2. Extract ALL named Executive Management & Procurement/Purchasing leaders mentioned in the Live Website Crawl text or research.
3. Attach exact observed \`phone\` and \`emailSignature\` ONLY when genuinely present in the crawled HTML, JSON-LD, signature blocks, or web snippets above. NEVER fabricate or guess phone numbers or email signatures.
4. If an executive/manager's exact email was NOT observed verbatim on the website, set \`email: null\` and \`isInferredPattern: false\`, AND fill \`corporateEmailPattern\` (e.g. "first.last@${effectiveDomain || 'domain.com'}") so the verification engine can derive and check their corporate pattern separately!
5. Provide accurate Arabic translations alongside English maritime terms (\`overviewAr\`, \`overviewEn\`, \`roleAr\`, \`nameAr\`, \`companyNameAr\`).
6. Classify every contact's \`department\` accurately: 'management' | 'ship_owner' | 'ship_management' | 'technical' | 'catering' | 'procurement' | 'chartering' | 'operations' | 'crewing' | 'general'.
`.trim();

  const runSynthesis = (modelName: string, level: ThinkingLevel) => {
    if (!ai) return Promise.reject(new Error('No AI client'));
    return Promise.race([
      ai.models.generateContent({
        model: modelName,
        contents: synthesisPrompt,
        config: {
          responseMimeType: 'application/json',
          thinkingConfig: { thinkingLevel: level },
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              queryType: { type: Type.STRING, enum: ['vessel', 'company'] },
              vessel: {
                type: Type.OBJECT,
                nullable: true,
                properties: {
                  vesselName: { type: Type.STRING },
                  imoNumber: { type: Type.STRING, nullable: true },
                  mmsi: { type: Type.STRING, nullable: true },
                  callSign: { type: Type.STRING, nullable: true },
                  flag: { type: Type.STRING, nullable: true },
                  vesselType: { type: Type.STRING, nullable: true },
                  buildYear: { type: Type.STRING, nullable: true },
                  dwt: { type: Type.STRING, nullable: true },
                  grossTonnage: { type: Type.STRING, nullable: true },
                  registeredOwner: { type: Type.STRING, nullable: true },
                  beneficialOwner: { type: Type.STRING, nullable: true },
                  ismManager: { type: Type.STRING, nullable: true },
                  commercialOperator: { type: Type.STRING, nullable: true },
                  classSociety: { type: Type.STRING, nullable: true },
                },
                required: ['vesselName'],
              },
              company: {
                type: Type.OBJECT,
                properties: {
                  companyName: { type: Type.STRING },
                  companyNameAr: { type: Type.STRING, nullable: true },
                  officialWebsite: { type: Type.STRING, nullable: true },
                  officialDomain: { type: Type.STRING, nullable: true },
                  headquarters: { type: Type.STRING, nullable: true },
                  country: { type: Type.STRING, nullable: true },
                  fleetSummary: { type: Type.STRING, nullable: true },
                  maritimeSector: { type: Type.STRING, nullable: true },
                  corporateEmailPattern: { type: Type.STRING, nullable: true },
                  overviewAr: { type: Type.STRING, nullable: true },
                  overviewEn: { type: Type.STRING, nullable: true },
                },
                required: ['companyName'],
              },
              contacts: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    name: { type: Type.STRING },
                    nameAr: { type: Type.STRING, nullable: true },
                    role: { type: Type.STRING },
                    roleAr: { type: Type.STRING, nullable: true },
                    department: {
                      type: Type.STRING,
                      enum: [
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
                      ],
                    },
                    email: { type: Type.STRING, nullable: true },
                    isInferredPattern: { type: Type.BOOLEAN },
                    phone: { type: Type.STRING, nullable: true },
                    emailSignature: { type: Type.STRING, nullable: true },
                    linkedinOrProfileUrl: { type: Type.STRING, nullable: true },
                    sourceUrl: { type: Type.STRING, nullable: true },
                    sourceNote: { type: Type.STRING, nullable: true },
                  },
                  required: ['name', 'role', 'department', 'isInferredPattern'],
                },
              },
            },
            required: ['queryType', 'company', 'contacts'],
          },
        },
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Synthesis timeout')), 6500)
      ),
    ]);
  };

  let synthesisText = '{}';
  if (ai) {
    const synthesisAttempts: Array<{ model: string; level: ThinkingLevel }> = [
      { model: 'gemini-3.5-flash-lite', level: ThinkingLevel.MINIMAL },
      { model: 'gemini-4-hydrogen', level: ThinkingLevel.LOW },
    ];
    for (const attempt of synthesisAttempts) {
      try {
        const res = await runSynthesis(attempt.model, attempt.level);
        if (res.text && res.text.trim().length > 2) {
          synthesisText = res.text;
          break;
        }
      } catch {
        await new Promise((r) => setTimeout(r, 400));
      }
    }
  }

  let parsed: {
    queryType?: 'vessel' | 'company';
    vessel?: MaritimeSearchResponse['vessel'];
    company?: MaritimeSearchResponse['company'];
    contacts?: Array<Omit<MaritimeContact, 'id' | 'verification'>>;
  } = {};
  try {
    parsed = JSON.parse(synthesisText);
  } catch {
    parsed = {};
  }

  // Merge authoritative live registry vessel facts into parsed.vessel (or construct from live data)
  const hasAnyVesselFacts = Boolean(
    mergedVesselFacts.imoNumber ||
      mergedVesselFacts.mmsi ||
      mergedVesselFacts.registeredOwner ||
      mergedVesselFacts.ismManager ||
      mergedVesselFacts.commercialOperator ||
      params.queryType === 'vessel'
  );

  if (parsed.vessel || hasAnyVesselFacts) {
    const resolvedOwner =
      parsed.vessel?.registeredOwner || mergedVesselFacts.registeredOwner || null;
    const resolvedIsm =
      parsed.vessel?.ismManager || mergedVesselFacts.ismManager || null;
    const resolvedOp =
      parsed.vessel?.commercialOperator || mergedVesselFacts.commercialOperator || null;
    const resolvedUbo =
      mergedVesselFacts.beneficialOwner || parsed.vessel?.beneficialOwner || null;

    const ownershipChain = Array.from(
      new Set(
        [
          resolvedOwner ? `Registered Owner: ${resolvedOwner}` : null,
          resolvedIsm ? `ISM Technical Manager: ${resolvedIsm}` : null,
          resolvedOp ? `Commercial Operator: ${resolvedOp}` : null,
          resolvedUbo ? `Ultimate Parent / UBO: ${resolvedUbo}` : null,
          effectiveUkCh.beneficialOwners.length > 0
            ? `UK PSC: ${effectiveUkCh.beneficialOwners.join(', ')}`
            : null,
        ].filter((v): v is string => Boolean(v))
      )
    );

    parsed.vessel = {
      vesselName:
        parsed.vessel?.vesselName ||
        mergedVesselFacts.vesselName ||
        query,
      imoNumber: parsed.vessel?.imoNumber || mergedVesselFacts.imoNumber || null,
      mmsi: parsed.vessel?.mmsi || mergedVesselFacts.mmsi || null,
      callSign: mergedVesselFacts.callSign || parsed.vessel?.callSign || null,
      flag: parsed.vessel?.flag || mergedVesselFacts.flag || null,
      vesselType: parsed.vessel?.vesselType || mergedVesselFacts.vesselType || null,
      buildYear: parsed.vessel?.buildYear || mergedVesselFacts.buildYear || null,
      dwt: parsed.vessel?.dwt || mergedVesselFacts.dwt || null,
      grossTonnage: mergedVesselFacts.grossTonnage || parsed.vessel?.grossTonnage || null,
      dimensions: mergedVesselFacts.dimensions || null,
      registeredOwner: resolvedOwner,
      beneficialOwner: resolvedUbo,
      ismManager: resolvedIsm,
      commercialOperator: resolvedOp,
      classSociety:
        classComplianceIntel.classSociety || parsed.vessel?.classSociety || null,
      piClub: classComplianceIntel.piClub || null,
      shipbuilder: classComplianceIntel.shipbuilder || null,
      pscSummary: classComplianceIntel.pscSummary || null,
      aisPosition: mergedVesselFacts.aisPosition || null,
      aisLastReport: mergedVesselFacts.aisLastReport || null,
      aisRiskStatus:
        isConfirmedVessel || mergedVesselFacts.aisLastReport ? aisBehavior.status : null,
      aisRiskNoteAr:
        isConfirmedVessel || mergedVesselFacts.aisLastReport ? aisBehavior.noteAr : null,
      aisRiskNoteEn:
        isConfirmedVessel || mergedVesselFacts.aisLastReport ? aisBehavior.noteEn : null,
      destination: mergedVesselFacts.destination || null,
      eta: mergedVesselFacts.eta || null,
      lastPort: mergedVesselFacts.lastPort || null,
      speedDraught: mergedVesselFacts.speedDraught || null,
      sanctionsStatus: sanctionsResult.summaryEn,
      portCallHistory: mergedVesselFacts.portCallHistory ?? [],
      ownershipChain,
    };
  }

  // Rich Deterministic Fallback if Gemini JSON Synthesis failed OR omitted key overview fields
  if (!parsed.company?.companyName) {
    const inferredCompanyName =
      effectiveMagicPortCompany.companyPatch.companyName ||
      primaryOperatorRaw ||
      effectiveGleif.legalName ||
      (effectiveDomain ? effectiveDomain.split('.')[0].toUpperCase() : query);

    parsed.queryType = parsed.vessel ? 'vessel' : 'company';
    parsed.company = {
      companyName: inferredCompanyName,
      officialWebsite:
        effectiveWebsite || effectiveMagicPortCompany.companyPatch.officialWebsite || null,
      officialDomain:
        effectiveDomain ||
        extractDomainFromUrl(effectiveMagicPortCompany.companyPatch.officialWebsite),
      headquarters:
        effectiveMagicPortCompany.companyPatch.headquarters || effectiveGleif.hqCity || null,
      country:
        effectiveMagicPortCompany.companyPatch.country || effectiveGleif.country || null,
      fleetSummary: effectiveMagicPortCompany.companyPatch.fleetSummary || null,
      maritimeSector:
        effectiveMagicPortCompany.companyPatch.maritimeSector ||
        parsed.vessel?.vesselType ||
        'Maritime Shipping & Fleet Operations',
    };
  }

  if (!parsed.company.overviewEn) {
    const wikiExtractEn =
      effectiveMagicPortCompany.companyPatch.overviewEn ||
      operatorWikiIntel.summary ||
      wikiIntel.summary ||
      crawlResult.siteSummary ||
      bingPrimary.results[0]?.snippet ||
      '';
    const cleanOverviewEn = wikiExtractEn
      .replace(/\[[^\]]+\]\s*/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 460);
    parsed.company.overviewEn = cleanOverviewEn || null;
  }

  if (!parsed.company.overviewAr) {
    const vesselSummaryAr = parsed.vessel
      ? `سفينة ${parsed.vessel.vesselName}${
          parsed.vessel.imoNumber ? ` (IMO ${parsed.vessel.imoNumber})` : ''
        }${parsed.vessel.vesselType ? ` من نوع ${parsed.vessel.vesselType}` : ''}${
          parsed.vessel.flag ? ` ترفع علم ${parsed.vessel.flag}` : ''
        }${parsed.company.companyName ? `، وترتبط تشغيلها وإدارتها بشركة ${parsed.company.companyName}` : ''}. `
      : `${parsed.company.companyName} — شركة عاملة في قطاع الملاحة والخدمات البحرية. `;

    const domainHintAr =
      extractDomainFromUrl(parsed.company.officialDomain) || effectiveDomain;
    const siteNoteAr = domainHintAr
      ? `تم مطابقة النطاق الرسمي (${domainHintAr}) وفحص خوادم البريد واستخراج عناوين التواصل المباشرة من الموقع والسجلات البحرية.`
      : `تم استخلاص البيانات من السجلات البحرية المباشرة ونتائج البحث الموثقة.`;
    parsed.company.overviewAr = `${vesselSummaryAr}${siteNoteAr}`;
  }

  const rawContacts = parsed.contacts ?? [];
  const searchCorpusLower = `${combinedResearchText}\n${crawlResult.pageTextHighlights}\n${bingPrimary.summary}\n${bingExtra.summary}\n${domainEmailSearch.summary}\n${signatureEmailSearch.summary}`.toLowerCase();

  const synthesizedDomain =
    extractDomainFromUrl(parsed.company?.officialDomain) ||
    extractDomainFromUrl(parsed.company?.officialWebsite);
  const finalOfficialDomain =
    (synthesizedDomain && !AGGREGATOR_OR_NON_CORP_RE.test(synthesizedDomain)
      ? synthesizedDomain
      : null) || effectiveDomain;

  let activeCrawlResult = crawlResult;
  let finalWebsiteAligned = effectiveWebsite;
  let b2bIntel = initialB2bIntel;
  if (
    finalOfficialDomain &&
    finalOfficialDomain !== effectiveDomain &&
    !AGGREGATOR_OR_NON_CORP_RE.test(finalOfficialDomain)
  ) {
    finalWebsiteAligned = `https://www.${finalOfficialDomain}`;
    const [reCrawl, reBing, reSigBing, reB2b] = await Promise.all([
      crawlCompanyWebsiteForEmails(finalWebsiteAligned),
      fetchBingWebSearch(
        `"@${finalOfficialDomain}" ${
          targetDepartment
            ? DEPT_SEARCH_KEYWORDS[targetDepartment]
            : 'catering OR "ship management" OR technical OR owner OR procurement OR chartering'
        } email`
      ),
      fetchBingWebSearch(`"@${finalOfficialDomain}" "Tel" OR "Mobile" OR "Direct" OR "Regards" OR filetype:pdf`),
      fetchAllB2bDomainIntel(finalOfficialDomain, targetDepartment ?? 'all'),
    ]);
    if (reCrawl.emails.length > 0 || reCrawl.crawledPages.length > 0) {
      activeCrawlResult = reCrawl;
      if (reCrawl.finalWebsiteUrl) {
        finalWebsiteAligned = reCrawl.finalWebsiteUrl;
      }
      absorbSignatureContexts(Object.values(reCrawl.emailSignatures));
    }
    if (reB2b.contacts.length > 0 || reB2b.activeProviders.length > 0) {
      b2bIntel = reB2b;
    }
    for (const e of [...reBing.emails, ...reSigBing.emails]) {
      webObservedEmails.add(e);
    }
    absorbSignatureContexts([...reBing.signatures, ...reSigBing.signatures]);
  } else if (finalOfficialDomain && !resolvedDomain) {
    b2bIntel = await fetchAllB2bDomainIntel(finalOfficialDomain, targetDepartment ?? 'all');
  }

  for (const s of b2bIntel.sources) {
    allSourcesMap.set(s.url, s);
  }

  const crawlEmailSet = new Set(activeCrawlResult.emails.map((e) => e.toLowerCase()));

  const finalDomainHealth =
    finalOfficialDomain && finalOfficialDomain !== effectiveDomain
      ? await inspectDomainHealth(finalOfficialDomain)
      : effectiveDomainHealth;

  const existingEmailSet = new Set(
    rawContacts
      .map((c) => c.email?.trim().toLowerCase())
      .filter((e): e is string => Boolean(e))
  );

  // Add all directly crawled emails from official website HTML (with signature & phone context when captured)
  for (const crawledEmail of activeCrawlResult.emails) {
    if (!existingEmailSet.has(crawledEmail)) {
      const local = crawledEmail.split('@')[0];
      const sig = signatureMap.get(crawledEmail.toLowerCase());
      rawContacts.push({
        name: sig?.extractedName || `${local}@`,
        nameAr: sig?.extractedName ? sig.extractedName : `مكتب ${local}`,
        role: sig?.extractedRole || `Published Company Desk (${local})`,
        roleAr: sig?.extractedRole
          ? sig.extractedRole
          : `بريد منشور مباشرة على الموقع الرسمي (${local})`,
        department: classifyEmailDept(local),
        email: crawledEmail,
        isInferredPattern: false,
        phone: sig?.phones?.[0] ?? null,
        directPhone: sig?.phones?.[0] ?? null,
        emailSignature: sig?.signatureSnippet ?? null,
        sourceUrl: sig?.pageUrl ?? finalWebsiteAligned ?? parsed.company?.officialWebsite ?? resolvedWebsite,
        sourceNote: sig?.signatureSnippet
          ? 'Extracted with live page signature/contact block'
          : 'Extracted directly from live company website HTML',
      });
      existingEmailSet.add(crawledEmail);
    }
  }

  // Add any real emails observed in live Bing/public correspondence snippets matching the target domain
  for (const webEmail of webObservedEmails) {
    const emailDomain = webEmail.split('@')[1] ?? '';
    const matchesCorp =
      finalOfficialDomain &&
      (emailDomain === finalOfficialDomain ||
        emailDomain.endsWith(`.${finalOfficialDomain}`) ||
        (resolvedDomain && emailDomain === resolvedDomain));
    if (matchesCorp && !existingEmailSet.has(webEmail)) {
      const local = webEmail.split('@')[0];
      const sig = signatureMap.get(webEmail.toLowerCase());
      rawContacts.push({
        name: sig?.extractedName || `${local}@`,
        nameAr: sig?.extractedName ? sig.extractedName : `مكتب ${local}`,
        role: sig?.extractedRole || `Cited Maritime Desk (${local})`,
        roleAr: sig?.extractedRole
          ? sig.extractedRole
          : `بريد منشور في نتائج ومراسلات الويب العامة (${local})`,
        department: classifyEmailDept(local),
        email: webEmail,
        isInferredPattern: false,
        phone: sig?.phones?.[0] ?? null,
        directPhone: sig?.phones?.[0] ?? null,
        emailSignature: sig?.signatureSnippet ?? null,
        sourceUrl: sig?.pageUrl ?? effectiveWebsite ?? resolvedWebsite,
        sourceNote: sig?.signatureSnippet
          ? 'Observed publicly with correspondence signature block'
          : 'Observed publicly in live web search citations',
      });
      existingEmailSet.add(webEmail);
    }
  }

  // Merge B2B Provider contacts (Apollo.io, Hunter.io, Prospeo.io)
  const b2bObservedEmails = new Set<string>();
  const b2bVerifiedEmails = new Set<string>();
  for (const b2bContact of b2bIntel.contacts) {
    if (b2bContact.email) {
      b2bObservedEmails.add(b2bContact.email);
      if (b2bContact.verified) b2bVerifiedEmails.add(b2bContact.email);
    }

    const matchingByName = rawContacts.find(
      (rc) =>
        rc.name &&
        b2bContact.name &&
        !b2bContact.name.includes('@') &&
        rc.name.trim().toLowerCase() === b2bContact.name.trim().toLowerCase()
    );

    if (matchingByName) {
      if (!matchingByName.email && b2bContact.email && !existingEmailSet.has(b2bContact.email)) {
        matchingByName.email = b2bContact.email;
        matchingByName.isInferredPattern = false;
        existingEmailSet.add(b2bContact.email);
      }
      matchingByName.phone = matchingByName.phone || b2bContact.phone || null;
      matchingByName.directPhone = matchingByName.directPhone || b2bContact.directPhone || null;
      matchingByName.linkedinOrProfileUrl =
        matchingByName.linkedinOrProfileUrl || b2bContact.linkedinUrl || null;
      matchingByName.sourceNote = b2bContact.sourceNote;
    } else if (!b2bContact.email || !existingEmailSet.has(b2bContact.email)) {
      rawContacts.push({
        name: b2bContact.name,
        role: b2bContact.role,
        department: b2bContact.department,
        email: b2bContact.email,
        isInferredPattern: false,
        phone: b2bContact.phone ?? null,
        directPhone: b2bContact.directPhone ?? null,
        linkedinOrProfileUrl: b2bContact.linkedinUrl ?? null,
        sourceUrl: b2bContact.sourceUrl ?? finalWebsiteAligned ?? resolvedWebsite,
        sourceNote: b2bContact.sourceNote,
      });
      if (b2bContact.email) existingEmailSet.add(b2bContact.email);
    }
  }

  // Merge MagicPort Registry contacts (published operations/management emails & direct contact persons)
  for (const mpContact of effectiveMagicPortCompany.contacts) {
    if (!existingEmailSet.has(mpContact.email)) {
      rawContacts.push({
        name: mpContact.name,
        role: mpContact.role,
        department: mpContact.department,
        email: mpContact.email,
        isInferredPattern: false,
        sourceUrl: mpContact.sourceUrl,
        sourceNote: mpContact.sourceNote,
      });
      existingEmailSet.add(mpContact.email);
    }
  }

  // Auto-detect corporate pattern from real observed emails (GetProspect-style pattern inference)
  const observedPatternMatch = detectCorporateEmailPattern(
    [...activeCrawlResult.emails, ...Array.from(webObservedEmails), ...Array.from(b2bObservedEmails)],
    finalOfficialDomain
  );
  const resolvedCorporatePattern =
    b2bIntel.companyPatch.corporateEmailPattern ||
    observedPatternMatch?.patternDisplay ||
    parsed.company?.corporateEmailPattern ||
    (finalOfficialDomain ? `first.last@${finalOfficialDomain}` : null);

  // Add named maritime leaders discovered via LinkedIn search citations (if not already listed)
  const existingNamesSet = new Set(
    rawContacts.map((c) => c.name.trim().toLowerCase()).filter(Boolean)
  );
  for (const liItem of bingLinkedIn.results.slice(0, 5)) {
    if (!/linkedin\.com\/in\//i.test(liItem.url)) continue;
    const parts = liItem.title.replace(/\s*\|\s*LinkedIn.*$/i, '').split(/\s+-\s+/);
    const personName = parts[0]?.trim();
    const personRole = parts[1]?.trim() || 'Maritime Executive / Manager';
    if (
      personName &&
      /^[A-Za-z][A-Za-z.'-]+\s+[A-Za-z.'-]+/.test(personName) &&
      !existingNamesSet.has(personName.toLowerCase())
    ) {
      rawContacts.push({
        name: personName,
        role: personRole,
        department: classifyEmailDept(`${personName} ${personRole}`),
        email: null,
        isInferredPattern: true,
        linkedinOrProfileUrl: liItem.url,
        sourceUrl: liItem.url,
        sourceNote: 'Public leadership profile cited via LinkedIn search',
      });
      existingNamesSet.add(personName.toLowerCase());
    }
  }

  // Add verified active Directors / Officers from UK Companies House statutory registry
  for (const officer of effectiveUkCh.officers) {
    if (!existingNamesSet.has(officer.name.toLowerCase())) {
      rawContacts.push({
        name: officer.name,
        role: officer.role,
        department: classifyEmailDept(officer.role),
        email: null,
        isInferredPattern: true,
        sourceUrl: effectiveUkCh.companyUrl ?? null,
        sourceNote: `UK Companies House Registry (${effectiveUkCh.companyNumber})`,
      });
      existingNamesSet.add(officer.name.toLowerCase());
    }
  }

  // Derive pattern-based corporate emails for named executives discovered via Crawl/LinkedIn/AI (GetProspect-style)
  if (finalOfficialDomain) {
    for (const c of rawContacts) {
      if (!c.email && c.name && !c.name.includes('@')) {
        const candidates = generatePersonEmailPermutations(
          c.name,
          finalOfficialDomain,
          resolvedCorporatePattern
        );
        if (candidates[0] && !existingEmailSet.has(candidates[0])) {
          c.email = candidates[0];
          c.isInferredPattern = true;
          c.sourceNote = c.sourceNote
            ? `${c.sourceNote} · Corporate Pattern (${resolvedCorporatePattern})`
            : `Derived via corporate pattern (${resolvedCorporatePattern})`;
          existingEmailSet.add(candidates[0]);
        }
      }
    }

    // Ensure key maritime & procurement department mailboxes on the verified official corporate domain
    const priorityDesks: Array<{
      local: string;
      name: string;
      nameAr: string;
      role: string;
      roleAr: string;
      department: MaritimeContact['department'];
    }> = [
      {
        local: 'catering',
        name: 'Catering & Provisions Desk',
        nameAr: 'قسم الإعاشة والتموين البحري',
        role: 'Catering, Provisions & Ship Victualling',
        roleAr: 'تموين السفن والإعاشة والمواد الغذائية',
        department: 'catering',
      },
      {
        local: 'shipmanagement',
        name: 'Ship Management & ISM Desk',
        nameAr: 'إدارة السفن والعمليات الفنية (ISM)',
        role: 'Ship Management & Fleet Administration',
        roleAr: 'إدارة السفن والإشراف البحري',
        department: 'ship_management',
      },
      {
        local: 'technical',
        name: 'Technical Dept. & Fleet Superintendents',
        nameAr: 'القسم الفني وإدارة الأسطول',
        role: 'Technical Department / Fleet Superintendents',
        roleAr: 'القسم الفني والهندسي وصيانة الأسطول',
        department: 'technical',
      },
      {
        local: 'owners',
        name: "Ship's Owner / Principal Desk",
        nameAr: 'مكتب مالك السفينة والملاك',
        role: "Ship's Owner / Registered Principal",
        roleAr: 'مكتب ملاك السفن والإدارة المالكة',
        department: 'ship_owner',
      },
      {
        local: 'procurement',
        name: 'Procurement & Purchasing Desk',
        nameAr: 'إدارة المشتريات والتوريد البحري',
        role: 'Head of Procurement / Supply Chain',
        roleAr: 'المشتريات الفنية وقطع الغيار والتوريدات',
        department: 'procurement',
      },
      {
        local: 'purchasing',
        name: 'Purchasing Department',
        nameAr: 'قسم المشتريات',
        role: 'Marine Purchasing & Spares',
        roleAr: 'مشتريات السفن والمعدات البحرية',
        department: 'procurement',
      },
      {
        local: 'supply',
        name: 'Marine Supply & Spares',
        nameAr: 'التوريد والإمداد البحري',
        role: 'Ship Supply & Vendors',
        roleAr: 'توريد السفن والموردين',
        department: 'procurement',
      },
      {
        local: 'chartering',
        name: 'Chartering & Commercial Desk',
        nameAr: 'التأجير والعمليات التجارية',
        role: 'Chartering & Fixtures',
        roleAr: 'التأجير البحري والعقود التجارية',
        department: 'chartering',
      },
      {
        local: 'operations',
        name: 'Fleet Operations Center',
        nameAr: 'عمليات الأسطول والموانئ',
        role: 'Operations & Voyage Control',
        roleAr: 'إدارة العمليات البحرية وحركة السفن',
        department: 'operations',
      },
      {
        local: 'crewing',
        name: 'Crewing & Marine Personnel',
        nameAr: 'شؤون الأطقم والبحارة',
        role: 'Crewing & Seafarer Manning',
        roleAr: 'توظيف وإدارة الأطقم البحرية',
        department: 'crewing',
      },
      {
        local: 'info',
        name: 'General Corporate & Management Desk',
        nameAr: 'الإدارة العامة والتواصل المؤسسي',
        role: 'Corporate Headquarters',
        roleAr: 'المكتب الرئيسي والإدارة العامة',
        department: 'general',
      },
    ];

    for (const desk of priorityDesks) {
      const addr = `${desk.local}@${finalOfficialDomain}`;
      if (!existingEmailSet.has(addr)) {
        rawContacts.push({
          name: desk.name,
          nameAr: desk.nameAr,
          role: desk.role,
          roleAr: desk.roleAr,
          department: desk.department,
          email: addr,
          isInferredPattern: true,
          sourceUrl: finalWebsiteAligned ?? resolvedWebsite,
          sourceNote: 'Corporate maritime desk pattern on official domain',
        });
        existingEmailSet.add(addr);
      }
    }
  }

  const primarySitePhone =
    activeCrawlResult.sitePhones[0] ??
    b2bIntel.companyPatch.phone ??
    rdapIntel.phones[0] ??
    waybackIntel.phones[0] ??
    null;

  const providerLabelMap = {
    apollo: 'Apollo.io',
    hunter: 'Hunter.io',
    prospeo: 'Prospeo.io',
  } as const;
  for (const prov of b2bIntel.activeProviders) {
    activeEngines.push(providerLabelMap[prov]);
  }

  const osintToolsUsed = [
    ...b2bIntel.activeProviders.map((p) => providerLabelMap[p]),
    ...(vfIntel.summary ? ['VesselFinder Live AIS'] : []),
    ...(magicPortIntel.summary ? ['MagicPort Ownership & Sanctions'] : []),
    ...(effectiveMagicPortCompany.summary ? ['MagicPort Company & Fleet Registry'] : []),
    ...(mstIntel.summary ? ['MyShipTracking AIS'] : []),
    ...(datalasticPatch ? ['Datalastic Live AIS'] : []),
    ...(isConfirmedVessel || mergedVesselFacts.aisLastReport
      ? ['AIS Behavioral & Dark-Period Analyzer']
      : []),
    ...sanctionsResult.toolsUsed,
    ...(effectiveGleif.leiCode ? ['GLEIF Multi-Tier Ownership'] : []),
    ...(effectiveUkCh.companyNumber ? ['UK Companies House PSC & Directors'] : []),
    ...(classComplianceIntel.sources.length > 0 ? ['IACS Class, P&I & PSC Registry OSINT'] : []),
    'Website & Sitemap Crawler',
    'PDF / vCard Extractor',
    'DNS MX / SPF / DMARC + SMTP Probe',
    'Signature & Phone Context Parser',
    ...(rdapIntel.emails.length || rdapIntel.orgName ? ['RDAP / WHOIS Registry'] : []),
    ...(crtSubdomains.length ? ['crt.sh Subdomain Discovery'] : []),
    ...(waybackIntel.archivedUrls.length ? ['Wayback Machine Archive'] : []),
    ...(ddgDomainSearch.results.length ? ['DuckDuckGo OSINT'] : []),
    ...(bingLinkedIn.results.length ? ['LinkedIn Leadership Search'] : []),
  ];

  const verifiedContacts: MaritimeContact[] = await Promise.all(
    rawContacts.map(async (c) => {
      const emailClean = c.email?.trim().toLowerCase() || null;
      const sig = emailClean ? signatureMap.get(emailClean) : undefined;
      let verification = null;

      if (emailClean) {
        const isOnSite = crawlEmailSet.has(emailClean) || b2bVerifiedEmails.has(emailClean);
        const isCited =
          isOnSite ||
          webObservedEmails.has(emailClean) ||
          b2bObservedEmails.has(emailClean) ||
          Boolean(sig) ||
          (geminiResult.usedGrounding && searchCorpusLower.includes(emailClean));

        verification = await verifySingleEmail({
          email: emailClean,
          targetDomain: finalOfficialDomain,
          foundOnOfficialSite: isOnSite,
          citedInWebSearch: isCited,
          isInferredPattern: c.isInferredPattern && !isOnSite && !isCited,
        });

        if (verification && sig?.signatureSnippet && typeof verification.confidenceScore === 'number') {
          verification.confidenceScore = Math.min(100, verification.confidenceScore + 3);
        }
      }

      const directPhone = c.directPhone ?? sig?.phones?.[0] ?? null;
      const resolvedPhone =
        c.phone ||
        directPhone ||
        (!c.isInferredPattern || c.department === 'general' ? primarySitePhone : null) ||
        null;
      const resolvedSignature = c.emailSignature || sig?.signatureSnippet || null;
      const resolvedSourceUrl = c.sourceUrl || sig?.pageUrl || null;
      const confidenceScore =
        verification?.confidenceScore ?? (emailClean ? 50 : 20);

      return {
        id: crypto.randomUUID(),
        name: c.name,
        nameAr: c.nameAr ?? undefined,
        role: c.role,
        roleAr: c.roleAr ?? undefined,
        department: c.department,
        email: emailClean,
        isInferredPattern: Boolean(
          c.isInferredPattern &&
            !(emailClean && (crawlEmailSet.has(emailClean) || webObservedEmails.has(emailClean)))
        ),
        phone: resolvedPhone,
        directPhone,
        emailSignature: resolvedSignature,
        confidenceScore,
        linkedinOrProfileUrl: c.linkedinOrProfileUrl ?? null,
        sourceUrl: resolvedSourceUrl,
        sourceNote: c.sourceNote ?? null,
        verification,
      };
    })
  );

  const verdictRank: Record<string, number> = {
    verified_real: 0,
    domain_active_cited: 1,
    pattern_unverified: 2,
    invalid: 3,
  };
  verifiedContacts.sort((a, b) => {
    if (targetDepartment) {
      const aMatch = a.department === targetDepartment ? 0 : 1;
      const bMatch = b.department === targetDepartment ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
    }
    const rankA = a.verification ? (verdictRank[a.verification.verdict] ?? 4) : 5;
    const rankB = b.verification ? (verdictRank[b.verification.verdict] ?? 4) : 5;
    if (rankA !== rankB) return rankA - rankB;
    return (b.confidenceScore ?? 0) - (a.confidenceScore ?? 0);
  });

  return {
    query,
    queryType: parsed.queryType ?? (parsed.vessel ? 'vessel' : 'company'),
    vessel: parsed.vessel ?? null,
    company: {
      companyName:
        parsed.company?.companyName ||
        effectiveMagicPortCompany.companyPatch.companyName ||
        b2bIntel.companyPatch.companyName ||
        query,
      companyNameAr: parsed.company?.companyNameAr ?? null,
      officialWebsite:
        finalWebsiteAligned ??
        parsed.company?.officialWebsite ??
        effectiveMagicPortCompany.companyPatch.officialWebsite ??
        resolvedWebsite,
      officialDomain: finalOfficialDomain,
      headquarters:
        parsed.company?.headquarters ??
        effectiveMagicPortCompany.companyPatch.headquarters ??
        b2bIntel.companyPatch.headquarters ??
        effectiveGleif.hqCity ??
        null,
      country:
        parsed.company?.country ??
        effectiveMagicPortCompany.companyPatch.country ??
        b2bIntel.companyPatch.country ??
        effectiveGleif.country ??
        null,
      fleetSummary:
        parsed.company?.fleetSummary ??
        effectiveMagicPortCompany.companyPatch.fleetSummary ??
        null,
      maritimeSector:
        parsed.company?.maritimeSector ??
        effectiveMagicPortCompany.companyPatch.maritimeSector ??
        null,
      corporateEmailPattern: resolvedCorporatePattern,
      leiCode: effectiveGleif.leiCode ?? null,
      parentGroup:
        effectiveGleif.ultimateParentName ||
        effectiveGleif.directParentName ||
        effectiveUkCh.beneficialOwners[0] ||
        null,
      ukCompanyNumber: effectiveUkCh.companyNumber ?? null,
      beneficialOwners:
        effectiveUkCh.beneficialOwners.length > 0
          ? effectiveUkCh.beneficialOwners
          : undefined,
      sanctionsScreening:
        effectiveMagicPortCompany.companyPatch.sanctionsScreening &&
        /^ALERT/i.test(effectiveMagicPortCompany.companyPatch.sanctionsScreening) &&
        !/^ALERT/i.test(sanctionsResult.summaryEn)
          ? `${effectiveMagicPortCompany.companyPatch.sanctionsScreening} | ${sanctionsResult.summaryEn}`
          : effectiveMagicPortCompany.companyPatch.sanctionsScreening &&
              /Elevated Risk/i.test(effectiveMagicPortCompany.companyPatch.sanctionsScreening) &&
              !/^ALERT/i.test(sanctionsResult.summaryEn)
            ? `${sanctionsResult.summaryEn} · MagicPort: Elevated Risk`
            : sanctionsResult.summaryEn,
      overviewAr: parsed.company?.overviewAr ?? null,
      overviewEn:
        parsed.company?.overviewEn ??
        effectiveMagicPortCompany.companyPatch.overviewEn ??
        b2bIntel.companyPatch.overviewEn ??
        null,
    },
    contacts: verifiedContacts,
    directCrawlEmails: activeCrawlResult.emails,
    crawledPages: activeCrawlResult.crawledPages,
    groundingSources: Array.from(allSourcesMap.values()).slice(0, 26),
    domainHealth: finalDomainHealth
      ? {
          domain: finalDomainHealth.domain,
          hasMxRecords: finalDomainHealth.hasMxRecords,
          mailProvider: finalDomainHealth.mailProvider,
          hasSpf: finalDomainHealth.hasSpf,
          hasDmarc: finalDomainHealth.hasDmarc,
          mxHosts: finalDomainHealth.mxRecords.map((m) => `${m.priority} ${m.exchange}`),
        }
      : null,
    activeEngines,
    subdomains: crtSubdomains,
    osintToolsUsed,
    searchedAt: new Date().toISOString(),
  };
}

export async function verifyEmailsWithWebSearch(params: {
  emails: string[];
  targetDomain?: string;
  includeWebCheck: boolean;
}) {
  const uniqueEmails = Array.from(
    new Set(
      params.emails
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e.length > 3)
    )
  ).slice(0, 25);

  const webCitedSet = new Set<string>();
  const siteMatchedSet = new Set<string>();
  const webSources: GroundingSource[] = [];

  if (params.includeWebCheck && uniqueEmails.length > 0) {
    let usedGrounding = false;
    const ai = getAiClient();
    if (ai && Date.now() >= gemini4CooldownUntil) {
      try {
        const response = await Promise.race([
          ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: `Check via Google Search which of the following email addresses actually appear publicly online. List ONLY the exact email addresses found.\n\nEmails:\n${uniqueEmails.join('\n')}`,
            config: {
              tools: [{ googleSearch: {} }],
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            },
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('timeout')), 6000)
          ),
        ]);
        const text = (response.text ?? '').toLowerCase();
        for (const email of uniqueEmails) {
          if (text.includes(email)) {
            webCitedSet.add(email);
          }
        }
        webSources.push(...extractGroundingSources(response));
        usedGrounding = true;
      } catch {
        gemini4CooldownUntil = Date.now() + 2 * 60 * 1000;
      }
    }

    if (!usedGrounding) {
      const domainsToCheck = Array.from(
        new Set(
          uniqueEmails
            .map((e) => e.split('@')[1])
            .filter(
              (d) =>
                d &&
                !/^(gmail|yahoo|hotmail|outlook|live|icloud|aol)\./i.test(d)
            )
        )
      ).slice(0, 4);

      await Promise.all(
        domainsToCheck.map(async (domain) => {
          const [crawled, bingRes] = await Promise.all([
            crawlCompanyWebsiteForEmails(`https://${domain}`),
            fetchBingWebSearch(`"@${domain}"`),
          ]);
          for (const found of crawled.emails) {
            siteMatchedSet.add(found.toLowerCase());
          }
          for (const found of bingRes.emails) {
            webCitedSet.add(found.toLowerCase());
          }
          for (const page of crawled.crawledPages.slice(0, 2)) {
            webSources.push({ title: `${domain} (Live Page)`, url: page });
          }
        })
      );
    }
  }

  const b2bVerifiedSet = new Set<string>();
  await Promise.all(
    uniqueEmails.slice(0, 5).map(async (email) => {
      const signals = await verifyEmailViaB2bProviders(email);
      if (signals.some((s) => s.valid)) {
        b2bVerifiedSet.add(email);
      }
    })
  );

  const results = await Promise.all(
    uniqueEmails.map((email) =>
      verifySingleEmail({
        email,
        targetDomain: params.targetDomain,
        foundOnOfficialSite: siteMatchedSet.has(email) || b2bVerifiedSet.has(email),
        citedInWebSearch: webCitedSet.has(email) || siteMatchedSet.has(email) || b2bVerifiedSet.has(email),
      })
    )
  );

  return {
    results,
    webSources: webSources.slice(0, 10),
  };
}

export async function findPersonCorporateEmail(params: {
  fullName: string;
  companyOrDomain: string;
  role?: string;
}) {
  const fullName = params.fullName.trim();
  const rawTarget = params.companyOrDomain.trim();
  let resolvedDomain: string | null = null;

  const domainCandidate = rawTarget
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0];

  if (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domainCandidate)) {
    resolvedDomain = domainCandidate;
  } else {
    const [wikiRes, bingCompany] = await Promise.all([
      fetchWikipediaAndWikidataIntel(rawTarget),
      fetchBingWebSearch(`${normalizeAscii(rawTarget)} shipping maritime official website`),
    ]);
    resolvedDomain =
      extractDomainFromUrl(wikiRes.officialWebsite) ||
      bingCompany.results
        .filter((r) => isCorporateCandidateUrl(r.url))
        .map((r) => extractDomainFromUrl(r.url))
        .find((d): d is string => Boolean(d && isDomainRelevantToHints(d, [rawTarget]))) ||
      null;
  }

  const webSources: GroundingSource[] = [];
  if (!resolvedDomain) {
    return {
      fullName,
      companyOrDomain: rawTarget,
      resolvedDomain: null,
      detectedPattern: null,
      bestEmail: null,
      candidates: [],
      emailSignature: null,
      directPhone: null,
      linkedinProfileUrl: null,
      webSources,
    };
  }

  const [crawled, domainBing, personBing, linkedInBing, personDdg, waybackRes, b2bPersonRes] =
    await Promise.all([
      crawlCompanyWebsiteForEmails(`https://${resolvedDomain}`),
      fetchBingWebSearch(
        `"@${resolvedDomain}" "Tel" OR "Mobile" OR "Regards" OR procurement OR chartering`
      ),
      fetchBingWebSearch(
        `"${normalizeAscii(fullName)}" "@${resolvedDomain}" OR "${resolvedDomain}"`
      ),
      fetchBingWebSearch(
        `site:linkedin.com/in/ "${normalizeAscii(fullName)}" "${normalizeAscii(rawTarget)}"`
      ),
      fetchDuckDuckGoSearch(`"${normalizeAscii(fullName)}" "@${resolvedDomain}"`),
      fetchWaybackDomainIntel(resolvedDomain),
      findPersonViaB2bProviders(fullName, resolvedDomain),
    ]);

  const b2bPersonEmails = b2bPersonRes.contacts
    .map((c) => c.email)
    .filter((e): e is string => Boolean(e));
  const b2bPersonVerified = new Set(
    b2bPersonRes.contacts
      .filter((c) => c.email && c.verified)
      .map((c) => c.email as string)
  );

  const observedPool = Array.from(
    new Set([
      ...b2bPersonEmails,
      ...crawled.emails,
      ...domainBing.emails,
      ...personBing.emails,
      ...personDdg.emails,
      ...waybackRes.emails,
    ])
  ).map((e) => e.toLowerCase());

  const detectedPatternObj = detectCorporateEmailPattern(observedPool, resolvedDomain);
  const permutations = generatePersonEmailPermutations(
    fullName,
    resolvedDomain,
    detectedPatternObj?.patternId
  );

  const nameTokens = normalizeAscii(fullName)
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  const directMatchedEmails = observedPool.filter((e) => {
    const local = e.split('@')[0] ?? '';
    return nameTokens.length >= 2 && nameTokens.every((tok) => local.includes(tok));
  });

  const allCandidates = Array.from(
    new Set([...b2bPersonEmails, ...directMatchedEmails, ...permutations])
  ).slice(0, 6);

  const siteEmailSet = new Set([
    ...crawled.emails.map((e) => e.toLowerCase()),
    ...Array.from(b2bPersonVerified),
  ]);
  const webEmailSet = new Set(
    [
      ...b2bPersonEmails,
      ...domainBing.emails,
      ...personBing.emails,
      ...personDdg.emails,
      ...waybackRes.emails,
    ].map((e) => e.toLowerCase())
  );

  const verifiedCandidates = await Promise.all(
    allCandidates.map(async (email) => {
      const b2bSignals =
        b2bPersonVerified.has(email) ? [] : await verifyEmailViaB2bProviders(email);
      const isB2bValid = b2bPersonVerified.has(email) || b2bSignals.some((s) => s.valid);
      return verifySingleEmail({
        email,
        targetDomain: resolvedDomain,
        foundOnOfficialSite: siteEmailSet.has(email) || isB2bValid,
        citedInWebSearch: webEmailSet.has(email) || siteEmailSet.has(email) || isB2bValid,
        isInferredPattern: !siteEmailSet.has(email) && !webEmailSet.has(email) && !isB2bValid,
      });
    })
  );

  const sigMap = new Map<string, EmailSignatureContext>(
    Object.entries(crawled.emailSignatures)
  );
  for (const sig of [
    ...domainBing.signatures,
    ...personBing.signatures,
    ...personDdg.signatures,
    ...waybackRes.signatures,
  ]) {
    if (!sigMap.has(sig.email)) sigMap.set(sig.email, sig);
  }

  for (const r of [
    ...personBing.results.slice(0, 3),
    ...domainBing.results.slice(0, 2),
    ...personDdg.results.slice(0, 2),
  ]) {
    webSources.push({ title: r.title, url: r.url });
  }
  for (const c of b2bPersonRes.contacts) {
    if (c.sourceUrl) {
      webSources.push({ title: `${c.provider.toUpperCase()} Match (${c.email})`, url: c.sourceUrl });
    }
  }
  for (const page of crawled.crawledPages.slice(0, 2)) {
    webSources.push({ title: `${resolvedDomain} (Official Site)`, url: page });
  }
  for (const archUrl of waybackRes.archivedUrls.slice(0, 2)) {
    webSources.push({ title: 'Wayback Archive Snapshot', url: archUrl });
  }

  verifiedCandidates.sort((a, b) => (b.confidenceScore ?? 0) - (a.confidenceScore ?? 0));
  const bestEmail = verifiedCandidates[0] ?? null;
  const matchedSig = bestEmail ? sigMap.get(bestEmail.email) : undefined;
  const b2bPhone = b2bPersonRes.contacts.find((c) => c.directPhone || c.phone);
  const b2bLinkedin = b2bPersonRes.contacts.find((c) => c.linkedinUrl)?.linkedinUrl;
  const linkedinProfileUrl =
    b2bLinkedin ??
    linkedInBing.results.find((r) => /linkedin\.com\/in\//i.test(r.url))?.url ??
    null;

  return {
    fullName,
    companyOrDomain: rawTarget,
    resolvedDomain,
    detectedPattern: detectedPatternObj?.patternDisplay ?? null,
    bestEmail,
    candidates: verifiedCandidates,
    emailSignature: matchedSig?.signatureSnippet ?? null,
    directPhone:
      b2bPhone?.directPhone ??
      b2bPhone?.phone ??
      matchedSig?.phones?.[0] ??
      crawled.sitePhones[0] ??
      waybackRes.phones[0] ??
      null,
    linkedinProfileUrl,
    webSources: webSources.slice(0, 10),
  };
}

function isUnsafeHostOrIp(host: string): boolean {
  const lower = host.toLowerCase();
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.arpa') ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(lower) ||
    lower.includes(':')
  ) {
    return true;
  }
  return false;
}

export async function extractDomainEmailsAndPhones(
  rawDomain: string
): Promise<DomainExtractResponse> {
  const cleanDomain = rawDomain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .split(':')[0]
    .trim();

  if (
    !cleanDomain ||
    cleanDomain.length > 253 ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(
      cleanDomain
    ) ||
    isUnsafeHostOrIp(cleanDomain)
  ) {
    throw new Error('يرجى إدخال نطاق إنترنت صالح (مثال: oldendorff.com).');
  }

  const [
    crawl,
    domainHealth,
    b2bIntel,
    bingPhoneSearch,
    bingDeptSearch,
    ddgSearch,
    rdapIntel,
    waybackIntel,
    crtSubdomains,
  ] = await Promise.all([
    crawlCompanyWebsiteForEmails(`https://${cleanDomain}`),
    inspectDomainHealth(cleanDomain),
    fetchAllB2bDomainIntel(cleanDomain, 'all'),
    fetchBingWebSearch(
      `"@${cleanDomain}" ("Tel" OR "Phone" OR "Mob" OR "Mobile" OR "Direct" OR "Fax" OR "+")`
    ),
    fetchBingWebSearch(
      `"@${cleanDomain}" (catering OR procurement OR chartering OR technical OR management OR operations OR info) email`
    ),
    fetchDuckDuckGoSearch(`"@${cleanDomain}"`),
    fetchRdapDomainIntel(cleanDomain),
    fetchWaybackDomainIntel(cleanDomain),
    fetchCrtShSubdomains(cleanDomain),
  ]);

  const redirectedHost = extractDomainFromUrl(crawl.finalWebsiteUrl);
  const effectiveDomains = new Set<string>([cleanDomain]);
  if (redirectedHost && !AGGREGATOR_OR_NON_CORP_RE.test(redirectedHost)) {
    effectiveDomains.add(redirectedHost);
  }

  const matchesTargetDomain = (email: string) => {
    const dom = email.split('@')[1]?.toLowerCase() ?? '';
    for (const target of effectiveDomains) {
      if (dom === target || dom.endsWith(`.${target}`)) return true;
    }
    return false;
  };

  // Merge signature / phone contexts by email
  const sigMap = new Map<string, EmailSignatureContext>(
    Object.entries(crawl.emailSignatures)
  );
  for (const sig of [
    ...bingPhoneSearch.signatures,
    ...bingDeptSearch.signatures,
    ...ddgSearch.signatures,
    ...waybackIntel.signatures,
  ]) {
    const key = sig.email.toLowerCase();
    const prev = sigMap.get(key);
    if (
      !prev ||
      sig.phones.length > prev.phones.length ||
      sig.signatureSnippet.length > prev.signatureSnippet.length
    ) {
      sigMap.set(key, {
        ...sig,
        phones: Array.from(new Set([...(prev?.phones ?? []), ...sig.phones])),
      });
    } else if (sig.phones.length > 0) {
      prev.phones = Array.from(new Set([...prev.phones, ...sig.phones]));
    }
  }

  const b2bByEmail = new Map<
    string,
    (typeof b2bIntel.contacts)[number]
  >();
  for (const c of b2bIntel.contacts) {
    if (!c.email) continue;
    const key = c.email.trim().toLowerCase();
    if (!b2bByEmail.has(key)) b2bByEmail.set(key, c);
  }

  const siteEmailSet = new Set(
    crawl.emails.map((e) => e.trim().toLowerCase()).filter(matchesTargetDomain)
  );
  const webEmailSet = new Set(
    [
      ...bingPhoneSearch.emails,
      ...bingDeptSearch.emails,
      ...ddgSearch.emails,
      ...rdapIntel.emails,
      ...waybackIntel.emails,
    ]
      .map((e) => e.trim().toLowerCase())
      .filter(matchesTargetDomain)
  );

  const allEmails = Array.from(
    new Set([
      ...Array.from(b2bByEmail.keys()).filter(matchesTargetDomain),
      ...Array.from(siteEmailSet),
      ...Array.from(sigMap.keys()).filter(matchesTargetDomain),
      ...Array.from(webEmailSet),
    ])
  ).slice(0, 45);

  const dedupeValidPhones = (rawList: Array<string | null | undefined>): string[] => {
    const byKey = new Map<string, string>();
    for (const raw of rawList) {
      if (!raw) continue;
      const trimmed = raw.trim();
      if (trimmed.length < 6 || /[*xX]{3,}/.test(trimmed)) continue;
      const digits = trimmed.replace(/\(\s*0\s*\)/g, '').replace(/\D/g, '');
      if (digits.length < 7) continue;
      const key = digits.slice(-9);
      const prev = byKey.get(key);
      if (!prev || (!prev.startsWith('+') && trimmed.startsWith('+'))) {
        byKey.set(key, trimmed);
      }
    }
    return Array.from(byKey.values());
  };

  const rawEntries = allEmails.map((email) => {
    const b2b = b2bByEmail.get(email);
    const sig = sigMap.get(email);
    const pairedPhones = dedupeValidPhones([
      b2b?.directPhone,
      b2b?.phone,
      ...(sig?.phones ?? []),
    ]);
    const isOnSite = siteEmailSet.has(email) || Boolean(b2b?.verified);
    const isCited = isOnSite || webEmailSet.has(email) || Boolean(sig) || Boolean(b2b);

    let sourceLabel = 'Web OSINT Search';
    if (b2b && siteEmailSet.has(email)) {
      sourceLabel = `${b2b.provider.toUpperCase()} + Official Site`;
    } else if (b2b) {
      sourceLabel = `${b2b.provider.toUpperCase()} B2B`;
    } else if (siteEmailSet.has(email)) {
      sourceLabel = sig?.pageUrl?.toLowerCase().endsWith('.pdf')
        ? 'Official PDF Document'
        : sig?.pageUrl?.toLowerCase().endsWith('.vcf')
          ? 'Official vCard'
          : 'Official Website Crawl';
    } else if (waybackIntel.emails.includes(email)) {
      sourceLabel = 'Wayback Archive';
    } else if (rdapIntel.emails.includes(email)) {
      sourceLabel = 'RDAP / WHOIS';
    }

    const localPart = email.split('@')[0] ?? '';
    const deptHint = `${localPart} ${b2b?.role ?? ''}`;

    return {
      email,
      b2b,
      sig,
      pairedPhones,
      isOnSite,
      isCited,
      sourceLabel,
      department: b2b?.department ?? classifyEmailDept(deptHint),
    };
  });

  const entries: DomainExtractedEntry[] = await Promise.all(
    rawEntries.map(async (item) => {
      const verification = await verifySingleEmail({
        email: item.email,
        targetDomain: cleanDomain,
        foundOnOfficialSite: item.isOnSite,
        citedInWebSearch: item.isCited,
        isInferredPattern: !item.isOnSite && !item.isCited,
      });

      return {
        email: item.email,
        name: item.b2b?.name ?? null,
        role: item.b2b?.role ?? null,
        department: item.department,
        phones: item.pairedPhones,
        directPhone: item.pairedPhones[0] ?? null,
        emailSignature: item.sig?.signatureSnippet ?? null,
        sourceUrl: item.b2b?.sourceUrl ?? item.sig?.pageUrl ?? null,
        sourceLabel: item.sourceLabel,
        verification,
      };
    })
  );

  entries.sort((a, b) => {
    const phoneDiff = (b.phones.length > 0 ? 1 : 0) - (a.phones.length > 0 ? 1 : 0);
    if (phoneDiff !== 0) return phoneDiff;
    const scoreA = a.verification?.confidenceScore ?? 0;
    const scoreB = b.verification?.confidenceScore ?? 0;
    return scoreB - scoreA;
  });

  const patternObj = detectCorporateEmailPattern(allEmails, cleanDomain);
  const domainPhones = dedupeValidPhones([
    ...entries.flatMap((e) => e.phones),
    ...crawl.sitePhones,
    b2bIntel.companyPatch.phone,
    ...rdapIntel.phones,
    ...waybackIntel.phones,
  ]).slice(0, 20);

  const sourcesMap = new Map<string, GroundingSource>();
  for (const p of crawl.crawledPages.slice(0, 6)) {
    sourcesMap.set(p, { title: `${cleanDomain} (Official Page)`, url: p });
  }
  for (const s of b2bIntel.sources) {
    sourcesMap.set(s.url, s);
  }
  for (const r of [
    ...bingPhoneSearch.results.slice(0, 4),
    ...bingDeptSearch.results.slice(0, 3),
    ...ddgSearch.results.slice(0, 2),
  ]) {
    sourcesMap.set(r.url, { title: r.title, url: r.url });
  }
  if (rdapIntel.sourceUrl && (rdapIntel.emails.length > 0 || rdapIntel.phones.length > 0)) {
    sourcesMap.set(rdapIntel.sourceUrl, {
      title: `RDAP Registry (${cleanDomain})`,
      url: rdapIntel.sourceUrl,
    });
  }
  for (const arch of waybackIntel.archivedUrls) {
    sourcesMap.set(arch, { title: 'Wayback Historical Archive', url: arch });
  }

  const providerLabelMap = {
    apollo: 'Apollo.io',
    hunter: 'Hunter.io',
    prospeo: 'Prospeo.io',
  } as const;

  const toolsUsed = [
    ...b2bIntel.activeProviders.map((p) => providerLabelMap[p]),
    'Website & Sitemap Crawler',
    'Signature & Phone Context Parser',
    'DNS MX / SPF / DMARC + SMTP Probe',
    ...(bingPhoneSearch.results.length || bingDeptSearch.results.length
      ? ['Bing Phone & Email OSINT']
      : []),
    ...(ddgSearch.results.length ? ['DuckDuckGo OSINT'] : []),
    ...(rdapIntel.emails.length || rdapIntel.phones.length ? ['RDAP / WHOIS Registry'] : []),
    ...(waybackIntel.archivedUrls.length ? ['Wayback Machine Archive'] : []),
    ...(crtSubdomains.length ? ['crt.sh Subdomain Discovery'] : []),
  ];

  return {
    domain: cleanDomain,
    companyName:
      b2bIntel.companyPatch.companyName || rdapIntel.orgName || crawl.siteSummary || null,
    corporateEmailPattern:
      b2bIntel.companyPatch.corporateEmailPattern || patternObj?.patternDisplay || null,
    domainPhones,
    domainHealth: {
      domain: domainHealth.domain,
      hasMxRecords: domainHealth.hasMxRecords,
      mailProvider: domainHealth.mailProvider,
      hasSpf: domainHealth.hasSpf,
      hasDmarc: domainHealth.hasDmarc,
      mxHosts: domainHealth.mxRecords.map((m) => `${m.priority} ${m.exchange}`),
    },
    entries,
    crawledPages: crawl.crawledPages,
    subdomains: crtSubdomains,
    sources: Array.from(sourcesMap.values()).slice(0, 20),
    toolsUsed,
  };
}

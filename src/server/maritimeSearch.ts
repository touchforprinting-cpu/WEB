import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import crypto from 'node:crypto';
import type {
  GroundingSource,
  MaritimeContact,
  MaritimeSearchResponse,
} from '../types/maritime.ts';
import {
  type AiEngineId,
  querySecondaryEngines,
} from './aiProviders.ts';
import {
  crawlCompanyWebsiteForEmails,
  inspectDomainHealth,
  verifySingleEmail,
} from './verifier.ts';

let gemini4CooldownUntil = 0;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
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

function detectWebsiteFromResearch(
  text: string,
  sources: GroundingSource[]
): { websiteUrl: string | null; domain: string | null } {
  const explicitMatch = text.match(
    /OFFICIAL_WEBSITE:\s*(https?:\/\/[^\s\])"'>]+|[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i
  );
  if (explicitMatch?.[1]) {
    const raw = explicitMatch[1].trim();
    if (
      !/equasis|marinetraffic|vesselfinder|linkedin|wikipedia|bloomberg|facebook|unknown|none|n\/a/i.test(
        raw
      )
    ) {
      const domain = extractDomainFromUrl(raw);
      if (domain) {
        return {
          websiteUrl: /^https?:\/\//i.test(raw) ? raw : `https://${domain}`,
          domain,
        };
      }
    }
  }

  const aggregators =
    /equasis|marinetraffic|vesselfinder|myshiptracking|fleetmon|linkedin|wikipedia|wikidata|gleif|bloomberg|reuters|tradewindsnews|lloydslist|google\.|youtube\./i;
  for (const src of sources) {
    const d = extractDomainFromUrl(src.url);
    if (d && !aggregators.test(d)) {
      return { websiteUrl: `https://${d}`, domain: d };
    }
  }

  return { websiteUrl: null, domain: null };
}

async function fetchVesselFinderIntel(query: string): Promise<{
  summary: string;
  sources: GroundingSource[];
}> {
  try {
    const cleanQ = query.replace(/^imo\s*/i, '').trim();
    const searchUrl = `https://www.vesselfinder.com/vessels?name=${encodeURIComponent(cleanQ)}`;
    const res = await fetch(searchUrl, {
      signal: AbortSignal.timeout(4500),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
    });
    if (!res.ok) return { summary: '', sources: [] };
    const html = await res.text();
    const detailMatches = [...html.matchAll(/href="(\/vessels\/details\/[0-9]+)"/g)].map(
      (m) => m[1]
    );
    const uniquePath = detailMatches[0];
    const sources: GroundingSource[] = [{ title: `VesselFinder: ${query}`, url: searchUrl }];

    if (!uniquePath) {
      return { summary: '', sources: [] };
    }

    const detailUrl = `https://www.vesselfinder.com${uniquePath}`;
    const detRes = await fetch(detailUrl, {
      signal: AbortSignal.timeout(4500),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
    });
    if (!detRes.ok) return { summary: '', sources };

    const detHtml = await detRes.text();
    sources.unshift({
      title: `VesselFinder Details (${uniquePath.split('/').pop()})`,
      url: detailUrl,
    });
    const cleanText = detHtml
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    return {
      summary: `[VesselFinder Live Record: ${detailUrl}]\n${cleanText.slice(0, 2600)}`,
      sources,
    };
  } catch {
    return { summary: '', sources: [] };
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

  try {
    const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      query
    )}&srlimit=2&format=json`;
    const wikiRes = await fetch(wikiUrl, {
      signal: AbortSignal.timeout(4000),
      headers: { 'User-Agent': 'MarsaMaritimeIntel/1.0' },
    });
    if (wikiRes.ok) {
      const wikiJson = (await wikiRes.json()) as {
        query?: { search?: Array<{ title: string; pageid: number; snippet: string }> };
      };
      const top = wikiJson.query?.search?.[0];
      if (top) {
        const pageUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(
          top.title.replace(/ /g, '_')
        )}`;
        sources.push({ title: `Wikipedia: ${top.title}`, url: pageUrl });
        const extractUrl = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&pageids=${top.pageid}&format=json`;
        const extRes = await fetch(extractUrl, {
          signal: AbortSignal.timeout(4000),
          headers: { 'User-Agent': 'MarsaMaritimeIntel/1.0' },
        });
        if (extRes.ok) {
          const extJson = (await extRes.json()) as {
            query?: { pages?: Record<string, { extract?: string }> };
          };
          const extract = extJson.query?.pages?.[String(top.pageid)]?.extract ?? '';
          if (extract) {
            parts.push(`[Wikipedia: ${top.title}]\n${extract.slice(0, 1800)}`);
          }
        }
      }
    }
  } catch {
    // ignore Wikipedia timeout
  }

  try {
    const wdSearchUrl = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(
      query
    )}&language=en&limit=2&format=json`;
    const wdRes = await fetch(wdSearchUrl, {
      signal: AbortSignal.timeout(4000),
      headers: { 'User-Agent': 'MarsaMaritimeIntel/1.0' },
    });
    if (wdRes.ok) {
      const wdJson = (await wdRes.json()) as {
        search?: Array<{ id: string; label?: string; description?: string }>;
      };
      const entity = wdJson.search?.[0];
      if (entity?.id) {
        const entUrl = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${entity.id}&props=claims|descriptions&languages=en&format=json`;
        const entRes = await fetch(entUrl, {
          signal: AbortSignal.timeout(4000),
          headers: { 'User-Agent': 'MarsaMaritimeIntel/1.0' },
        });
        if (entRes.ok) {
          const entJson = (await entRes.json()) as {
            entities?: Record<
              string,
              {
                claims?: Record<
                  string,
                  Array<{ mainsnak?: { datavalue?: { value?: unknown } } }>
                >;
              }
            >;
          };
          const claims = entJson.entities?.[entity.id]?.claims;
          const p856 = claims?.P856?.[0]?.mainsnak?.datavalue?.value;
          if (typeof p856 === 'string' && p856.startsWith('http')) {
            officialWebsite = p856;
            sources.push({
              title: `${entity.label || query} Official Website`,
              url: p856,
            });
          }
          if (entity.description) {
            parts.push(`[Wikidata ${entity.id}]: ${entity.label} — ${entity.description}`);
          }
        }
      }
    }
  } catch {
    // ignore Wikidata timeout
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
}> {
  try {
    const url = `https://api.gleif.org/api/v1/lei-records?filter[entity.legalName]=${encodeURIComponent(
      query
    )}&page[size]=2`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(4000),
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
    const rec = json.data?.[0];
    if (!rec?.attributes?.entity) return { summary: '', sources: [] };
    const ent = rec.attributes.entity;
    return {
      summary: `[GLEIF Legal Entity Registry]: Legal Name: ${
        ent.legalName?.name ?? query
      }, HQ: ${ent.headquartersAddress?.city ?? ''}, ${
        ent.headquartersAddress?.country ?? ''
      }, LEI: ${rec.id}`,
      sources: [
        {
          title: `GLEIF LEI Record (${rec.id})`,
          url: `https://search.gleif.org/#/record/${rec.id}`,
        },
      ],
    };
  } catch {
    return { summary: '', sources: [] };
  }
}

export async function runMaritimeIntelligenceSearch(params: {
  query: string;
  queryType: 'auto' | 'vessel' | 'company';
  engines?: AiEngineId[];
}): Promise<MaritimeSearchResponse> {
  const ai = getAiClient();
  const query = params.query.trim();
  const activeEngines: string[] = [];

  const stage1Prompt = `
You are a senior Maritime Intelligence & Corporate Verification Analyst.
Investigate this maritime target (type hint: ${params.queryType}): "${query}"

Tasks:
1. Determine if "${query}" is a specific vessel (ship/tanker/bulker/container/offshore) or a shipping/maritime company.
2. If it is a vessel:
   - Identify IMO number, MMSI, Flag, Vessel Type, Build Year, DWT, Registered Owner, ISM/Technical Manager, and Commercial Operator.
   - Focus contact discovery on the primary ISM Manager / Technical Manager / Commercial Operator (and mention the Registered Owner).
3. Identify the primary shipping company's official corporate website URL, headquarters, fleet summary, maritime sector, and standard corporate email format (e.g. first.last@domain.com, flast@domain.com).
   On the very first line of your response, write:
   OFFICIAL_WEBSITE: <url>
4. PRIORITIZE finding emails and leaders for:
   - **Procurement / Purchasing / Supply Chain / Technical Spares** (purchasing@, procurement@, supply@, spares@, Head of Procurement, Purchasing Manager, Supply Chain Director).
   - **Executive Management & Fleet Leadership** (CEO, Managing Director, CFO, Fleet Director, Technical Director, Marine Superintendent, DPA).
   - **Chartering, Operations, & Crewing** desks.
5. List any exact publicly observed emails AND the full names/titles of real Executive Management & Procurement leaders at the company.
`.trim();

  // Run live maritime registries + secondary configured AI engines (ChatGPT/Claude/DeepSeek) + Gemini IN PARALLEL
  const tryGemini4 = Date.now() >= gemini4CooldownUntil;

  const geminiPromise = (async () => {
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
            setTimeout(() => reject(new Error('Gemini 4 grounding timeout')), 5000)
          ),
        ]);
        return {
          text: res.text ?? '',
          sources: extractGroundingSources(res),
          usedGrounding: true,
          engineLabel: 'Gemini Search',
        };
      } catch {
        gemini4CooldownUntil = Date.now() + 15 * 60 * 1000;
      }
    }

    const fallbackModels = ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'] as const;
    for (const modelName of fallbackModels) {
      try {
        const res = await ai.models.generateContent({
          model: modelName,
          contents: stage1Prompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          },
        });
        return {
          text: res.text ?? '',
          sources: [] as GroundingSource[],
          usedGrounding: false,
          engineLabel: 'Gemini AI',
        };
      } catch {
        await new Promise((r) => setTimeout(r, 700));
      }
    }

    return {
      text: '',
      sources: [] as GroundingSource[],
      usedGrounding: false,
      engineLabel: 'Live Maritime Registries',
    };
  })();

  const [geminiResult, secondaryResults, vfIntel, wikiIntel, gleifIntel] =
    await Promise.all([
      geminiPromise,
      querySecondaryEngines(stage1Prompt, params.engines),
      params.queryType === 'company'
        ? Promise.resolve({ summary: '', sources: [] })
        : fetchVesselFinderIntel(query),
      fetchWikipediaAndWikidataIntel(query),
      fetchGleifIntel(query),
    ]);

  activeEngines.push(geminiResult.engineLabel);
  for (const sec of secondaryResults) {
    activeEngines.push(sec.label);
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
    ...wikiIntel.sources,
    ...gleifIntel.sources,
  ]) {
    allSourcesMap.set(s.url, s);
  }
  const groundingSources = Array.from(allSourcesMap.values()).slice(0, 20);

  const detected = detectWebsiteFromResearch(combinedResearchText, groundingSources);
  const resolvedWebsite = detected.websiteUrl || wikiIntel.officialWebsite;
  const resolvedDomain =
    detected.domain || extractDomainFromUrl(wikiIntel.officialWebsite);

  // Step 2: Live official website HTML crawl + real DNS MX/SPF/DMARC lookup
  const [crawlResult, domainHealth] = await Promise.all([
    resolvedWebsite
      ? crawlCompanyWebsiteForEmails(resolvedWebsite)
      : Promise.resolve({ emails: [], crawledPages: [], pageTextHighlights: '' }),
    resolvedDomain ? inspectDomainHealth(resolvedDomain) : Promise.resolve(null),
  ]);

  // Step 3: Structured Synthesis via fast reliable gemini-3.5-flash-lite (with fallback)
  const synthesisPrompt = `
Synthesize all maritime intelligence below into clean, structured JSON.

Target query: "${query}"
Detected official website: "${resolvedWebsite || 'Unknown'}"
Detected official domain: "${resolvedDomain || 'Unknown'}"

=== MULTI-ENGINE AI RESEARCH ===
${combinedResearchText}
${vfIntel.summary ? `\n=== VESSELFINDER LIVE RECORD ===\n${vfIntel.summary}` : ''}
${wikiIntel.summary ? `\n=== WIKIPEDIA / WIKIDATA ===\n${wikiIntel.summary}` : ''}
${gleifIntel.summary ? `\n=== GLEIF CORPORATE REGISTRY ===\n${gleifIntel.summary}` : ''}

=== DIRECT LIVE WEBSITE CRAWL (Extracted directly from company HTML) ===
Crawled pages: ${crawlResult.crawledPages.join(', ') || 'None'}
Observed emails on site: ${crawlResult.emails.join(', ') || 'None'}
Live page text (contact/team/leadership/about/procurement):
${crawlResult.pageTextHighlights || 'None'}

=== CITATION URLS ===
${groundingSources.map((s) => `- ${s.title}: ${s.url}`).join('\n')}

CRITICAL RULES:
1. Include ALL real emails observed in the Direct Live Website Crawl and research.
2. Extract ALL named Executive Management & Procurement/Purchasing leaders mentioned in the Live Website Crawl text or research (e.g. CEO, CFO, President, Head of Procurement, Purchasing Manager, Technical Director, Fleet Manager, Chartering Manager).
3. If an executive/manager's exact email was NOT observed verbatim on the website, set \`email: null\` and \`isInferredPattern: false\`, AND fill \`corporateEmailPattern\` (e.g. "first.last@${resolvedDomain || 'domain.com'}") so the verification engine can derive and check their corporate pattern separately!
4. Provide accurate Arabic translations alongside English maritime terms (\`overviewAr\`, \`overviewEn\`, \`roleAr\`, \`nameAr\`, \`companyNameAr\`).
5. Classify every contact's \`department\` accurately: 'management' | 'chartering' | 'operations' | 'technical' | 'crewing' | 'procurement' | 'general'.
`.trim();

  const runSynthesis = (modelName: string) =>
    ai.models.generateContent({
      model: modelName,
      contents: synthesisPrompt,
      config: {
        responseMimeType: 'application/json',
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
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
                flag: { type: Type.STRING, nullable: true },
                vesselType: { type: Type.STRING, nullable: true },
                buildYear: { type: Type.STRING, nullable: true },
                dwt: { type: Type.STRING, nullable: true },
                registeredOwner: { type: Type.STRING, nullable: true },
                ismManager: { type: Type.STRING, nullable: true },
                commercialOperator: { type: Type.STRING, nullable: true },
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
                      'chartering',
                      'operations',
                      'technical',
                      'crewing',
                      'procurement',
                      'general',
                    ],
                  },
                  email: { type: Type.STRING, nullable: true },
                  isInferredPattern: { type: Type.BOOLEAN },
                  phone: { type: Type.STRING, nullable: true },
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
    });

  let synthesisText = '{}';
  for (const modelName of ['gemini-3.5-flash-lite', 'gemini-4-hydrogen']) {
    try {
      const res = await runSynthesis(modelName);
      if (res.text) {
        synthesisText = res.text;
        break;
      }
    } catch {
      await new Promise((r) => setTimeout(r, 700));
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

  const rawContacts = parsed.contacts ?? [];
  const crawlEmailSet = new Set(crawlResult.emails.map((e) => e.toLowerCase()));
  const searchCorpusLower = `${combinedResearchText}\n${crawlResult.pageTextHighlights}`.toLowerCase();

  const finalOfficialDomain =
    extractDomainFromUrl(parsed.company?.officialDomain) ||
    extractDomainFromUrl(parsed.company?.officialWebsite) ||
    resolvedDomain;

  const finalDomainHealth =
    finalOfficialDomain && finalOfficialDomain !== resolvedDomain
      ? await inspectDomainHealth(finalOfficialDomain)
      : domainHealth;

  const existingEmailSet = new Set(
    rawContacts
      .map((c) => c.email?.trim().toLowerCase())
      .filter((e): e is string => Boolean(e))
  );

  for (const crawledEmail of crawlResult.emails) {
    if (!existingEmailSet.has(crawledEmail)) {
      const local = crawledEmail.split('@')[0];
      let dept: MaritimeContact['department'] = 'general';
      if (/charter|commerc|fixture/i.test(local)) dept = 'chartering';
      else if (/ops|operat|voyage|port/i.test(local)) dept = 'operations';
      else if (/tech|fleet|super|safety|hseq|vet/i.test(local)) dept = 'technical';
      else if (/crew|manning|hr|recruit|cadet/i.test(local)) dept = 'crewing';
      else if (/purchas|procure|supply|spare|bunker|vendor/i.test(local)) dept = 'procurement';

      rawContacts.push({
        name: `${local}@`,
        nameAr: `مكتب ${local}`,
        role: `Published Company Desk (${local})`,
        roleAr: `بريد قسم منشور على الموقع الرسمي (${local})`,
        department: dept,
        email: crawledEmail,
        isInferredPattern: false,
        sourceUrl: parsed.company?.officialWebsite ?? resolvedWebsite,
        sourceNote: 'Extracted directly from live company website HTML',
      });
      existingEmailSet.add(crawledEmail);
    }
  }

  // Enrich Management & Procurement contacts with corporate pattern emails when the domain has verified active MX
  if (finalOfficialDomain && finalDomainHealth?.hasMxRecords) {
    const patternHint = (parsed.company?.corporateEmailPattern || '').toLowerCase();
    const buildExecEmail = (fullName: string): string | null => {
      const cleaned = fullName
        .replace(/^(mr\.|ms\.|mrs\.|dr\.|eng\.|capt\.|captain)\s+/i, '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z\s-]/g, ' ')
        .trim()
        .toLowerCase();
      const parts = cleaned.split(/\s+/).filter((p) => p.length > 1);
      if (parts.length < 2) return null;
      const first = parts[0];
      const last = parts[parts.length - 1];
      if (patternHint.includes('flast') || patternHint.includes('firstinitial')) {
        return `${first[0]}${last}@${finalOfficialDomain}`;
      }
      if (patternHint.includes('f.last')) {
        return `${first[0]}.${last}@${finalOfficialDomain}`;
      }
      return `${first}.${last}@${finalOfficialDomain}`;
    };

    for (const contact of rawContacts) {
      if (!contact.email && contact.name) {
        const candidate = buildExecEmail(contact.name);
        if (candidate && !existingEmailSet.has(candidate)) {
          contact.email = candidate;
          contact.isInferredPattern = true;
          contact.sourceNote =
            contact.sourceNote ||
            `Corporate pattern derived from verified name (${finalOfficialDomain})`;
          existingEmailSet.add(candidate);
        }
      }
    }

    // Ensure essential Procurement & Management desks are checked on the active corporate domain
    const priorityDesks: Array<{
      local: string;
      name: string;
      nameAr: string;
      role: string;
      roleAr: string;
      department: MaritimeContact['department'];
    }> = [
      {
        local: 'procurement',
        name: 'Procurement Department',
        nameAr: 'إدارة المشتريات والتوريد',
        role: 'Procurement & Marine Purchasing Desk',
        roleAr: 'مكتب المشتريات والتوريدات البحرية',
        department: 'procurement',
      },
      {
        local: 'purchasing',
        name: 'Purchasing & Spares Desk',
        nameAr: 'قسم المشتريات وقطع الغيار',
        role: 'Technical Purchasing & Spares',
        roleAr: 'مشتريات السفن وقطع الغيار',
        department: 'procurement',
      },
      {
        local: 'supply',
        name: 'Supply Chain & Vendors Desk',
        nameAr: 'إدارة سلاسل الإمداد والموردين',
        role: 'Vendor & Supply Management',
        roleAr: 'شؤون الموردين والتوريد',
        department: 'procurement',
      },
      {
        local: 'management',
        name: 'Executive Management Office',
        nameAr: 'مكتب الإدارة العليا',
        role: 'Executive Management Desk',
        roleAr: 'الإدارة التنفيذية',
        department: 'management',
      },
      {
        local: 'technical',
        name: 'Technical & Fleet Management',
        nameAr: 'الإدارة الفنية والأسطول',
        role: 'Fleet Technical & Superintendents',
        roleAr: 'الإدارة الفنية والمشرفون البحريون',
        department: 'technical',
      },
      {
        local: 'chartering',
        name: 'Chartering Desk',
        nameAr: 'إدارة التأجير التجاري',
        role: 'Commercial & Chartering',
        roleAr: 'التأجير والعمليات التجارية',
        department: 'chartering',
      },
      {
        local: 'info',
        name: 'Corporate Head Office',
        nameAr: 'الإدارة العامة والاستعلامات',
        role: 'General Corporate Desk',
        roleAr: 'البريد الرئيسي للشركة',
        department: 'general',
      },
    ];

    for (const desk of priorityDesks) {
      const deskEmail = `${desk.local}@${finalOfficialDomain}`;
      if (!existingEmailSet.has(deskEmail)) {
        rawContacts.push({
          name: desk.name,
          nameAr: desk.nameAr,
          role: desk.role,
          roleAr: desk.roleAr,
          department: desk.department,
          email: deskEmail,
          isInferredPattern: true,
          sourceUrl: parsed.company?.officialWebsite ?? resolvedWebsite,
          sourceNote: `Standard ${desk.department} corporate desk on active MX domain`,
        });
        existingEmailSet.add(deskEmail);
      }
    }
  }

  const verifiedContacts: MaritimeContact[] = await Promise.all(
    rawContacts.map(async (c) => {
      const emailClean = c.email?.trim().toLowerCase() || null;
      let verification = null;

      if (emailClean) {
        verification = await verifySingleEmail({
          email: emailClean,
          targetDomain: finalOfficialDomain,
          foundOnOfficialSite: crawlEmailSet.has(emailClean),
          citedInWebSearch:
            (geminiResult.usedGrounding && searchCorpusLower.includes(emailClean)) ||
            crawlEmailSet.has(emailClean),
          isInferredPattern: c.isInferredPattern,
        });
      }

      return {
        id: crypto.randomUUID(),
        name: c.name,
        nameAr: c.nameAr ?? undefined,
        role: c.role,
        roleAr: c.roleAr ?? undefined,
        department: c.department,
        email: emailClean,
        isInferredPattern: Boolean(c.isInferredPattern),
        phone: c.phone ?? null,
        linkedinOrProfileUrl: c.linkedinOrProfileUrl ?? null,
        sourceUrl: c.sourceUrl ?? null,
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
    const rankA = a.verification ? (verdictRank[a.verification.verdict] ?? 4) : 5;
    const rankB = b.verification ? (verdictRank[b.verification.verdict] ?? 4) : 5;
    return rankA - rankB;
  });

  return {
    query,
    queryType: parsed.queryType ?? (parsed.vessel ? 'vessel' : 'company'),
    vessel: parsed.vessel ?? null,
    company: {
      companyName: parsed.company?.companyName || query,
      companyNameAr: parsed.company?.companyNameAr ?? null,
      officialWebsite: parsed.company?.officialWebsite ?? resolvedWebsite,
      officialDomain: finalOfficialDomain,
      headquarters: parsed.company?.headquarters ?? null,
      country: parsed.company?.country ?? null,
      fleetSummary: parsed.company?.fleetSummary ?? null,
      maritimeSector: parsed.company?.maritimeSector ?? null,
      corporateEmailPattern: parsed.company?.corporateEmailPattern ?? null,
      overviewAr: parsed.company?.overviewAr ?? null,
      overviewEn: parsed.company?.overviewEn ?? null,
    },
    contacts: verifiedContacts,
    directCrawlEmails: crawlResult.emails,
    crawledPages: crawlResult.crawledPages,
    groundingSources,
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
    if (Date.now() >= gemini4CooldownUntil) {
      try {
        const ai = getAiClient();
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
            setTimeout(() => reject(new Error('timeout')), 6500)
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
          const crawled = await crawlCompanyWebsiteForEmails(`https://${domain}`);
          for (const found of crawled.emails) {
            siteMatchedSet.add(found.toLowerCase());
          }
          for (const page of crawled.crawledPages.slice(0, 2)) {
            webSources.push({ title: `${domain} (Live Page)`, url: page });
          }
        })
      );
    }
  }

  const results = await Promise.all(
    uniqueEmails.map((email) =>
      verifySingleEmail({
        email,
        targetDomain: params.targetDomain,
        foundOnOfficialSite: siteMatchedSet.has(email),
        citedInWebSearch: webCitedSet.has(email) || siteMatchedSet.has(email),
      })
    )
  );

  return {
    results,
    webSources: webSources.slice(0, 10),
  };
}

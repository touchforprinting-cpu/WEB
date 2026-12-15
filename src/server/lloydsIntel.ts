import type { GroundingSource } from '../types/maritime.ts';

export interface SanctionsScreeningResult {
  status: 'clear' | 'flagged';
  summaryEn: string;
  matchedLists: string[];
  matchedPrograms: string[];
  sources: GroundingSource[];
  toolsUsed: string[];
}

export interface UkCompaniesHouseResult {
  companyName?: string;
  companyNumber?: string;
  companyUrl?: string;
  officers: Array<{ name: string; role: string }>;
  beneficialOwners: string[];
  source: GroundingSource | null;
}

export interface VesselClassComplianceResult {
  classSociety?: string | null;
  piClub?: string | null;
  shipbuilder?: string | null;
  pscSummary?: string | null;
  sources: GroundingSource[];
}

export interface DatalasticVesselPatch {
  imoNumber?: string;
  mmsi?: string;
  callSign?: string;
  vesselName?: string;
  flag?: string;
  vesselType?: string;
  buildYear?: string;
  dwt?: string;
  grossTonnage?: string;
  dimensions?: string;
  aisPosition?: string;
  destination?: string;
  eta?: string;
  speedDraught?: string;
}

interface OfacEntry {
  nameUpper: string;
  type: string;
  program: string;
  remarks: string;
  imo?: string;
}

const SANCTIONS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

let ofacCache: { fetchedAt: number; entries: OfacEntry[]; byImo: Map<string, OfacEntry> } | null = null;
let unCache: { fetchedAt: number; textUpper: string } | null = null;

function cleanEnvKey(raw?: string): string {
  if (!raw) return '';
  return raw.trim().replace(/^['"]+|['"]+$/g, '').trim();
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur.trim());
  return fields;
}

async function getOfacSdnIndex(): Promise<{
  entries: OfacEntry[];
  byImo: Map<string, OfacEntry>;
} | null> {
  if (ofacCache && Date.now() - ofacCache.fetchedAt < SANCTIONS_CACHE_TTL_MS) {
    return ofacCache;
  }
  try {
    const res = await fetch('https://www.treasury.gov/ofac/downloads/sdn.csv', {
      signal: AbortSignal.timeout(4800),
      headers: { 'User-Agent': 'MarsaMaritimeIntel/1.0' },
    });
    if (!res.ok) return ofacCache;
    const csv = await res.text();
    const entries: OfacEntry[] = [];
    const byImo = new Map<string, OfacEntry>();

    for (const rawLine of csv.split(/\r?\n/)) {
      if (!rawLine || rawLine.length < 8) continue;
      const cols = parseCsvLine(rawLine);
      const rawName = (cols[1] ?? '').trim();
      if (!rawName || rawName === '-0-') continue;
      const type = (cols[2] ?? '').trim().toLowerCase();
      const program = (cols[3] ?? '').replace(/-0-/g, '').trim();
      const remarks = (cols[11] ?? '').replace(/-0-/g, '').trim();
      const imo = remarks.match(/\bIMO\s*([0-9]{7})\b/i)?.[1];
      const entry: OfacEntry = {
        nameUpper: rawName.toUpperCase(),
        type,
        program,
        remarks,
        imo,
      };
      entries.push(entry);
      if (imo) byImo.set(imo, entry);
    }

    ofacCache = { fetchedAt: Date.now(), entries, byImo };
    return ofacCache;
  } catch {
    return ofacCache;
  }
}

async function getUnSanctionsText(): Promise<string | null> {
  if (unCache && Date.now() - unCache.fetchedAt < SANCTIONS_CACHE_TTL_MS) {
    return unCache.textUpper;
  }
  try {
    const res = await fetch('https://scsanctions.un.org/resources/xml/en/consolidated.xml', {
      signal: AbortSignal.timeout(4500),
      headers: { 'User-Agent': 'MarsaMaritimeIntel/1.0' },
    });
    if (!res.ok) return unCache?.textUpper ?? null;
    const xml = await res.text();
    const textUpper = xml.toUpperCase();
    unCache = { fetchedAt: Date.now(), textUpper };
    return textUpper;
  } catch {
    return unCache?.textUpper ?? null;
  }
}

function normalizeCorporateTokens(name: string): string {
  return name
    .toUpperCase()
    .replace(/\b(LTD|LIMITED|LLC|INC|CORP|CORPORATION|GMBH|SA|SRL|BV|NV|PLC|PTE|FZE|FZCO|CO|KG|APS|AS)\b/g, ' ')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function screenMaritimeSanctions(params: {
  imoNumber?: string | null;
  vesselName?: string | null;
  entities: Array<string | null | undefined>;
  magicPortSanctions?: string | null;
}): Promise<SanctionsScreeningResult> {
  const matchedLists: string[] = [];
  const matchedPrograms = new Set<string>();
  const toolsUsed: string[] = [];
  const sources: GroundingSource[] = [];

  const cleanImo = params.imoNumber?.replace(/\D/g, '') || null;
  const candidateNames = Array.from(
    new Set(
      [params.vesselName, ...params.entities]
        .map((v) => v?.trim())
        .filter((v): v is string => Boolean(v && v.length >= 3))
    )
  );

  const openSanctionsKey = cleanEnvKey(process.env.OPENSANCTIONS_API_KEY);

  const [ofacIndex, unUpper, openSanctionsMatch] = await Promise.all([
    getOfacSdnIndex(),
    getUnSanctionsText(),
    openSanctionsKey && (cleanImo || candidateNames[0])
      ? (async () => {
          try {
            const q = cleanImo ? `IMO ${cleanImo}` : candidateNames[0];
            const res = await fetch(
              `https://api.opensanctions.org/search/default?q=${encodeURIComponent(q)}&limit=3`,
              {
                signal: AbortSignal.timeout(3500),
                headers: { Authorization: `ApiKey ${openSanctionsKey}` },
              }
            );
            if (!res.ok) return null;
            const json = (await res.json()) as {
              results?: Array<{ caption?: string; topics?: string[]; datasets?: string[] }>;
            };
            const hit = (json.results ?? []).find((r) =>
              (r.topics ?? []).some((t) => /sanction|crime|wanted/i.test(t))
            );
            return hit ?? null;
          } catch {
            return null;
          }
        })()
      : Promise.resolve(null),
  ]);

  if (ofacIndex) {
    toolsUsed.push('US Treasury OFAC SDN');
    sources.push({
      title: 'US Treasury OFAC SDN Sanctions Feed',
      url: 'https://sanctionssearch.ofac.treas.gov/',
    });

    if (cleanImo && ofacIndex.byImo.has(cleanImo)) {
      const hit = ofacIndex.byImo.get(cleanImo)!;
      matchedLists.push('US OFAC SDN (IMO Match)');
      if (hit.program) matchedPrograms.add(hit.program);
    }

    for (const rawTarget of candidateNames) {
      const targetNorm = normalizeCorporateTokens(rawTarget);
      if (targetNorm.length < 5) continue;
      for (const entry of ofacIndex.entries) {
        if (entry.type === 'individual') continue;
        const entryNorm = normalizeCorporateTokens(entry.nameUpper);
        if (
          entryNorm.length >= 5 &&
          (entryNorm === targetNorm ||
            (targetNorm.length >= 8 &&
              (entryNorm.includes(targetNorm) || targetNorm.includes(entryNorm))))
        ) {
          matchedLists.push(`US OFAC SDN (${entry.nameUpper})`);
          if (entry.program) matchedPrograms.add(entry.program);
          break;
        }
      }
    }
  }

  if (unUpper) {
    toolsUsed.push('UN Security Council Sanctions');
    sources.push({
      title: 'UN Security Council Consolidated Sanctions List',
      url: 'https://www.un.org/securitycouncil/content/un-sc-consolidated-list',
    });

    if (cleanImo && new RegExp(`IMO\\s*:?\\s*${cleanImo}`).test(unUpper)) {
      matchedLists.push('UN Security Council (IMO Match)');
    } else {
      for (const rawTarget of candidateNames) {
        const norm = normalizeCorporateTokens(rawTarget);
        if (norm.length >= 8 && unUpper.includes(`>${norm}<`)) {
          matchedLists.push(`UN Security Council (${rawTarget})`);
        }
      }
    }
  }

  if (openSanctionsKey) {
    toolsUsed.push('OpenSanctions API');
    if (openSanctionsMatch) {
      matchedLists.push(`OpenSanctions (${openSanctionsMatch.caption || 'Match'})`);
      for (const ds of openSanctionsMatch.datasets ?? []) matchedPrograms.add(ds);
    }
  }

  if (params.magicPortSanctions && /flagged|sanctioned vessel/i.test(params.magicPortSanctions)) {
    matchedLists.push('Global Watchlists (300+ Lists)');
  }

  const uniqueLists = Array.from(new Set(matchedLists));
  const uniquePrograms = Array.from(matchedPrograms);

  if (uniqueLists.length > 0) {
    return {
      status: 'flagged',
      summaryEn: `ALERT: Matched in ${uniqueLists.join(', ')}${
        uniquePrograms.length ? ` [${uniquePrograms.join(', ')}]` : ''
      }`,
      matchedLists: uniqueLists,
      matchedPrograms: uniquePrograms,
      sources,
      toolsUsed,
    };
  }

  const activeWatchlistNote = params.magicPortSanctions
    ? 'Clear (OFAC SDN + UN + 300+ Global Watchlists)'
    : toolsUsed.length > 0
      ? `Clear (${toolsUsed.join(' + ')})`
      : 'Not checked';

  return {
    status: 'clear',
    summaryEn: activeWatchlistNote,
    matchedLists: [],
    matchedPrograms: [],
    sources,
    toolsUsed,
  };
}

export function analyzeAisBehavior(params: {
  aisLastReport?: string | null;
  destination?: string | null;
  speedDraught?: string | null;
  sanctionsStatus?: string | null;
}): {
  status: 'active' | 'delayed' | 'dark_alert' | 'unknown';
  noteAr: string;
  noteEn: string;
} {
  const report = (params.aisLastReport ?? '').trim().toLowerCase();
  if (!report) {
    return {
      status: 'unknown',
      noteAr: 'لا يتوفر طابع زمني مباشر لآخر إشارة AIS حالياً',
      noteEn: 'No live AIS timestamp available',
    };
  }

  if (/out of coverage|lost|offline/i.test(report)) {
    return {
      status: 'dark_alert',
      noteAr: 'تنبيه: السفينة خارج تغطية AIS أو متوقفة الإشارة',
      noteEn: 'Alert: Vessel out of AIS coverage / signal dark',
    };
  }

  const minMatch = report.match(/(\d+)\s*min/);
  const hourMatch = report.match(/(\d+)\s*hour/);
  const dayMatch = report.match(/(\d+)\s*day/);
  const weekMatch = report.match(/(\d+)\s*week/);
  const monthMatch = report.match(/(\d+)\s*month/);

  let ageHours = 0;
  if (minMatch) ageHours = Number(minMatch[1]) / 60;
  else if (hourMatch) ageHours = Number(hourMatch[1]);
  else if (dayMatch) ageHours = Number(dayMatch[1]) * 24;
  else if (weekMatch) ageHours = Number(weekMatch[1]) * 24 * 7;
  else if (monthMatch) ageHours = Number(monthMatch[1]) * 24 * 30;
  else if (/just now|sec/i.test(report)) ageHours = 0.05;

  const isDark = ageHours >= 72;
  const isDelayed = ageHours >= 24 && ageHours < 72;

  if (isDark) {
    return {
      status: 'dark_alert',
      noteAr: `تنبيه فجوة تتبع AIS (${params.aisLastReport}) — يتطلب مراجعة سجل الإبحار`,
      noteEn: `AIS gap alert (${params.aisLastReport}) — review dark period / satellite track`,
    };
  }
  if (isDelayed) {
    return {
      status: 'delayed',
      noteAr: `تأخر نسبي في إشارة AIS (${params.aisLastReport})`,
      noteEn: `Moderate AIS latency (${params.aisLastReport})`,
    };
  }

  const destNote =
    params.destination && /for order|tbn|unknown/i.test(params.destination)
      ? ' · وجهة مفتوحة (For Orders)'
      : '';

  return {
    status: 'active',
    noteAr: `إشارة AIS نشطة ومستقرة (${params.aisLastReport})${destNote}`,
    noteEn: `Live AIS signal active (${params.aisLastReport})`,
  };
}

export async function fetchUkCompaniesHouseIntel(
  companyName: string
): Promise<UkCompaniesHouseResult> {
  const cleanName = companyName.trim();
  if (!cleanName || cleanName.length < 3) {
    return { officers: [], beneficialOwners: [], source: null };
  }

  try {
    const searchUrl = `https://find-and-update.company-information.service.gov.uk/search/companies?q=${encodeURIComponent(
      cleanName
    )}`;
    const searchRes = await fetch(searchUrl, {
      signal: AbortSignal.timeout(3200),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
    });
    if (!searchRes.ok) return { officers: [], beneficialOwners: [], source: null };
    const searchHtml = await searchRes.text();

    const firstMatch = searchHtml.match(
      /href="(\/company\/([A-Z0-9]{6,10}))"[^>]*>([^<]+)<\/a>/i
    );
    if (!firstMatch) return { officers: [], beneficialOwners: [], source: null };

    const companyPath = firstMatch[1];
    const companyNumber = firstMatch[2];
    const matchedName = firstMatch[3].replace(/\s+/g, ' ').trim();
    const companyUrl = `https://find-and-update.company-information.service.gov.uk${companyPath}`;

    // Verify strong company name relevance (avoid false UK matches for foreign vessel SPVs)
    const queryWords = normalizeCorporateTokens(cleanName)
      .split(/\s+/)
      .filter((w) => w.length >= 3);
    const matchedTokens = normalizeCorporateTokens(matchedName).split(/\s+/).filter(Boolean);
    const matchedSet = new Set(matchedTokens);
    const overlapCount = queryWords.filter((w) => matchedSet.has(w)).length;
    const isStrongMatch =
      queryWords.length >= 2
        ? overlapCount >= 2 && overlapCount >= Math.ceil(queryWords.length * 0.65)
        : overlapCount === 1 && matchedTokens.length <= 4;
    if (!isStrongMatch) {
      return { officers: [], beneficialOwners: [], source: null };
    }

    const [offRes, pscRes] = await Promise.all([
      fetch(`${companyUrl}/officers`, {
        signal: AbortSignal.timeout(3000),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
      }).catch(() => null),
      fetch(`${companyUrl}/persons-with-significant-control`, {
        signal: AbortSignal.timeout(3000),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
      }).catch(() => null),
    ]);

    const officers: Array<{ name: string; role: string }> = [];
    if (offRes?.ok) {
      const offHtml = await offRes.text();
      const blocks = offHtml.split(/<div class="appointment-/i).slice(1, 10);
      for (const blk of blocks) {
        if (/Resigned on|ceased-tag/i.test(blk)) continue;
        const nameRaw = blk.match(/<a[^>]+href="\/officers\/[^"]+"[^>]*>([^<]+)<\/a>/i)?.[1];
        const roleRaw = blk.match(/Role[\s\S]{0,220}?<dd[^>]*>([\s\S]*?)<\/dd>/i)?.[1];
        if (!nameRaw) continue;
        // Convert "SURNAME, First Middle" -> "First Middle Surname"
        let formattedName = nameRaw.replace(/\s+/g, ' ').trim();
        if (formattedName.includes(',')) {
          const [last, first] = formattedName.split(',').map((s) => s.trim());
          if (first && last) {
            const titleLast = last.charAt(0).toUpperCase() + last.slice(1).toLowerCase();
            formattedName = `${first} ${titleLast}`;
          }
        }
        const role = roleRaw
          ? roleRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
          : 'Company Director';
        officers.push({ name: formattedName, role });
      }
    }

    const beneficialOwners: string[] = [];
    if (pscRes?.ok) {
      const pscHtml = await pscRes.text();
      const blocks = pscHtml.split(/<div class="appointment-/i).slice(1, 8);
      for (const blk of blocks) {
        if (/Ceased on|ceased-tag/i.test(blk)) continue;
        const pscHeadingRaw =
          blk.match(/<span\s+id="psc-name-\d+"[^>]*>([\s\S]*?)<\/span>\s*<\/span>/i)?.[1] ||
          blk.match(/<span\s+id="psc-name-\d+"[^>]*>([\s\S]*?)<\/span>/i)?.[1] ||
          blk.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i)?.[1];
        const pscName = pscHeadingRaw
          ?.replace(/<span[^>]*status-tag[^>]*>[\s\S]*?<\/span>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\b(Active|Ceased)\b/gi, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (
          pscName &&
          pscName.length >= 3 &&
          !/verification\s+requirements|identity\s+verification|persons\s+with\s+significant/i.test(
            pscName
          )
        ) {
          beneficialOwners.push(pscName);
        }
      }
    }

    return {
      companyName: matchedName,
      companyNumber,
      companyUrl,
      officers: officers.slice(0, 6),
      beneficialOwners: Array.from(new Set(beneficialOwners)).slice(0, 5),
      source: {
        title: `UK Companies House (${matchedName} · ${companyNumber})`,
        url: companyUrl,
      },
    };
  } catch {
    return { officers: [], beneficialOwners: [], source: null };
  }
}

export async function fetchVesselClassComplianceOsint(
  imoNumber?: string | null,
  vesselName?: string | null
): Promise<VesselClassComplianceResult> {
  const cleanImo = imoNumber?.replace(/\D/g, '') || null;
  if (!cleanImo && !vesselName) return { sources: [] };

  const target = cleanImo ? `"IMO ${cleanImo}"` : `"${vesselName}"`;
  const searchQuery = `${target} ("Lloyd's Register" OR DNV OR "Bureau Veritas" OR ClassNK OR ABS OR RINA OR "P&I" OR Gard OR Skuld OR NorthStandard OR "Paris MOU" OR "Tokyo MOU" OR Equasis OR shipyard)`;

  try {
    const res = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(searchQuery)}`, {
      signal: AbortSignal.timeout(4000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    if (!res.ok) return { sources: [] };
    const html = await res.text();
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ');

    const classPatterns: Array<[RegExp, string]> = [
      [/\bDNV(?:\s+GL)?\b/i, 'DNV'],
      [/\bLloyd'?s\s+Register\b/i, "Lloyd's Register (LR)"],
      [/\bBureau\s+Veritas\b/i, 'Bureau Veritas (BV)'],
      [/\bAmerican\s+Bureau\s+of\s+Shipping\b|\bABS\b/, 'ABS'],
      [/\bClassNK\b|\bNippon\s+Kaiji\b/i, 'ClassNK'],
      [/\bRINA\b/, 'RINA'],
      [/\bKorean\s+Register\b/i, 'Korean Register (KR)'],
      [/\bChina\s+Classification\s+Society\b/i, 'CCS'],
    ];
    let classSociety: string | null = null;
    for (const [re, label] of classPatterns) {
      if (re.test(text)) {
        classSociety = label;
        break;
      }
    }

    const piPatterns: Array<[RegExp, string]> = [
      [/\bGard\s+(?:P&I|AS)?\b/i, 'Gard P&I'],
      [/\bSkuld\b/i, 'Skuld P&I'],
      [/\bNorthStandard\b|\bNorth\s+of\s+England\b/i, 'NorthStandard P&I'],
      [/\bSteamship\s+Mutual\b/i, 'Steamship Mutual P&I'],
      [/\bUK\s+P&I\b/i, 'UK P&I Club'],
      [/\bWest\s+of\s+England\b/i, 'West of England P&I'],
      [/\bBritannia\s+(?:P&I|Steam)\b/i, 'Britannia P&I'],
      [/\bJapan\s+P&I\b/i, 'Japan P&I Club'],
      [/\bLondon\s+P&I\b/i, 'London P&I Club'],
      [/\bSwedish\s+Club\b/i, 'The Swedish Club'],
    ];
    let piClub: string | null = null;
    for (const [re, label] of piPatterns) {
      if (re.test(text)) {
        piClub = label;
        break;
      }
    }

    const builderMatch = text.match(
      /\b(Samsung\s+Heavy\s+Industries|Hyundai\s+Heavy\s+Industries|Daewoo\s+Shipbuilding|Hanwha\s+Ocean|Imabari\s+Shipbuilding|CSBC|Hudong-Zhonghua|Jiangnan\s+Shipyard|Fincantieri|Meyer\s+Werft|Damen\s+Shipyards|Tsuneishi|Oshima\s+Shipbuilding|Namura\s+Shipbuilding|Yangzijiang)\b/i
    );
    const shipbuilder = builderMatch?.[1] ?? null;

    const pscSignals: string[] = [];
    if (/Paris\s+MOU/i.test(text)) pscSignals.push('Paris MOU');
    if (/Tokyo\s+MOU/i.test(text)) pscSignals.push('Tokyo MOU');
    if (/USCG/i.test(text)) pscSignals.push('USCG');
    if (/Equasis/i.test(text)) pscSignals.push('Equasis');
    const hasDetentionMention = /\bdetained\b|\bdetention\b/i.test(text);
    const pscSummary = pscSignals.length
      ? `${pscSignals.join(' · ')}${hasDetentionMention ? ' (Detention Record Cited)' : ' (Inspected / Indexed)'}`
      : null;

    const sources: GroundingSource[] = [];
    if (classSociety || piClub || pscSummary || shipbuilder) {
      sources.push({
        title: `Maritime Class, P&I & PSC Registry (${cleanImo ? `IMO ${cleanImo}` : vesselName})`,
        url: `https://www.bing.com/search?q=${encodeURIComponent(searchQuery)}`,
      });
    }

    return { classSociety, piClub, shipbuilder, pscSummary, sources };
  } catch {
    return { sources: [] };
  }
}

export async function fetchDatalasticVesselIntel(
  imoNumber?: string | null,
  vesselName?: string | null
): Promise<DatalasticVesselPatch | null> {
  const apiKey = cleanEnvKey(process.env.DATALASTIC_API_KEY);
  const cleanImo = imoNumber?.replace(/\D/g, '') || null;
  if (!apiKey || (!cleanImo && !vesselName)) return null;

  try {
    const param = cleanImo
      ? `imo=${encodeURIComponent(cleanImo)}`
      : `name=${encodeURIComponent(vesselName!)}`;
    const res = await fetch(
      `https://api.datalastic.com/api/v0/vessel_pro?api-key=${encodeURIComponent(apiKey)}&${param}`,
      { signal: AbortSignal.timeout(4500) }
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: {
        imo?: string;
        mmsi?: string;
        callsign?: string;
        name?: string;
        country_iso?: string;
        type?: string;
        year_built?: number;
        deadweight?: number;
        gross_tonnage?: number;
        length?: number;
        breadth?: number;
        lat?: number;
        lon?: number;
        speed?: number;
        draught?: number;
        destination?: string;
        eta_UTC?: string;
      };
    };
    const d = json.data;
    if (!d) return null;

    return {
      imoNumber: d.imo || undefined,
      mmsi: d.mmsi || undefined,
      callSign: d.callsign || undefined,
      vesselName: d.name || undefined,
      flag: d.country_iso || undefined,
      vesselType: d.type || undefined,
      buildYear: d.year_built ? String(d.year_built) : undefined,
      dwt: d.deadweight ? `${d.deadweight} t` : undefined,
      grossTonnage: d.gross_tonnage ? String(d.gross_tonnage) : undefined,
      dimensions: d.length && d.breadth ? `${d.length} × ${d.breadth} m` : undefined,
      aisPosition:
        typeof d.lat === 'number' && typeof d.lon === 'number'
          ? `${d.lat.toFixed(3)}, ${d.lon.toFixed(3)}`
          : undefined,
      destination: d.destination || undefined,
      eta: d.eta_UTC || undefined,
      speedDraught:
        [
          typeof d.speed === 'number' ? `${d.speed} kn` : null,
          typeof d.draught === 'number' ? `${d.draught} m` : null,
        ]
          .filter(Boolean)
          .join(' · ') || undefined,
    };
  } catch {
    return null;
  }
}

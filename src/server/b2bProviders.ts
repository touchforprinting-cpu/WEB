import type { MaritimeContact, MaritimeDepartment } from '../types/maritime.ts';

export type B2bProviderId = 'apollo' | 'hunter' | 'prospeo';

export interface B2bDiscoveredContact {
  name: string;
  role: string;
  department: MaritimeContact['department'];
  email: string | null;
  phone?: string | null;
  directPhone?: string | null;
  linkedinUrl?: string | null;
  sourceUrl?: string | null;
  sourceNote: string;
  confidence?: number;
  verified?: boolean;
  provider: B2bProviderId;
}

export interface B2bDomainEnrichmentResult {
  contacts: B2bDiscoveredContact[];
  companyPatch: {
    companyName?: string;
    officialWebsite?: string;
    headquarters?: string;
    country?: string;
    overviewEn?: string;
    corporateEmailPattern?: string;
    phone?: string;
  };
  activeProviders: B2bProviderId[];
  sources: Array<{ title: string; url: string }>;
}

export interface B2bPersonLookupResult {
  contacts: B2bDiscoveredContact[];
  activeProviders: B2bProviderId[];
}

export interface B2bEmailVerificationSignal {
  provider: B2bProviderId;
  valid: boolean;
  deliverable: boolean;
  score?: number;
}

export interface B2bDiagnosticItem {
  provider: B2bProviderId;
  configured: boolean;
  ok: boolean;
  status: number | null;
  message: string;
  contactsFound: number;
}

function cleanEnvKey(raw?: string): string {
  if (!raw) return '';
  return raw.trim().replace(/^['"]+|['"]+$/g, '').trim();
}

export function getConfiguredB2bProviders(): B2bProviderId[] {
  const configured: B2bProviderId[] = [];
  if (cleanEnvKey(process.env.APOLLO_API_KEY)) configured.push('apollo');
  if (cleanEnvKey(process.env.HUNTER_API_KEY)) configured.push('hunter');
  if (cleanEnvKey(process.env.PROSPEO_API_KEY)) configured.push('prospeo');
  return configured;
}

function sanitizeDomain(rawDomain: string): string {
  return rawDomain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0];
}

function splitNameParts(fullName: string): { firstName: string; lastName: string } {
  const cleaned = fullName
    .replace(/^(?:mr|ms|mrs|dr|eng|capt|captain)\.?\s+/i, '')
    .trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  return {
    firstName: parts[0] ?? '',
    lastName: parts.length > 1 ? parts.slice(1).join(' ') : '',
  };
}

function classifyDepartment(text: string): MaritimeContact['department'] {
  if (/catering|provision|victual|galley|steward|mess\b|food\s*supply/i.test(text)) return 'catering';
  if (/ship\s*management|vessel\s*management|\bism\b|fleet\s*management|ship\s*manager/i.test(text)) {
    return 'ship_management';
  }
  if (/ship.?owner|registered\s*owner|vessel\s*owner|\bowner\b|principal/i.test(text)) {
    return 'ship_owner';
  }
  if (/charter|commerc|fixture|broker/i.test(text)) return 'chartering';
  if (/ops|operat|voyage|port|dispatch/i.test(text)) return 'operations';
  if (/tech|fleet|super|safety|hseq|vet|engine|marine/i.test(text)) return 'technical';
  if (/crew|manning|hr|recruit|cadet|seafar/i.test(text)) return 'crewing';
  if (/purchas|procure|supply|spare|bunker|vendor|sourc/i.test(text)) return 'procurement';
  if (/exec|ceo|cfo|coo|director|manage|board|presid|vp|head/i.test(text)) return 'management';
  return 'general';
}

function normalizeHunterPattern(pattern: string | null | undefined, domain: string): string | undefined {
  if (!pattern) return undefined;
  const normalized = pattern
    .replace(/\{first\}/gi, 'first')
    .replace(/\{last\}/gi, 'last')
    .replace(/\{f\}/gi, 'f')
    .replace(/\{l\}/gi, 'l')
    .trim();
  if (!normalized) return undefined;
  return normalized.includes('@') ? normalized : `${normalized}@${domain}`;
}

let apolloPeopleBlocked = false;
let hunterInvalidKeyCache = '';

export async function fetchApolloDomainContacts(domain: string): Promise<{
  contacts: B2bDiscoveredContact[];
  companyPatch: B2bDomainEnrichmentResult['companyPatch'];
  active: boolean;
  status: number | null;
  errorMessage?: string;
}> {
  const apiKey = cleanEnvKey(process.env.APOLLO_API_KEY);
  const cleanDomain = sanitizeDomain(domain);
  if (!apiKey || !cleanDomain) {
    return { contacts: [], companyPatch: {}, active: false, status: null, errorMessage: 'Missing key' };
  }

  const contacts: B2bDiscoveredContact[] = [];
  const companyPatch: B2bDomainEnrichmentResult['companyPatch'] = {};

  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-cache',
    'x-api-key': apiKey,
  };

  try {
    const orgRes = await fetch(
      `https://api.apollo.io/api/v1/organizations/enrich?domain=${encodeURIComponent(cleanDomain)}`,
      {
        method: 'GET',
        signal: AbortSignal.timeout(5500),
        headers,
      }
    ).catch(() => null);

    let peopleRes: Response | null = null;
    if (!apolloPeopleBlocked) {
      peopleRes = await fetch('https://api.apollo.io/api/v1/mixed_people/api_search', {
        method: 'POST',
        signal: AbortSignal.timeout(5500),
        headers,
        body: JSON.stringify({
          q_organization_domains_list: [cleanDomain],
          page: 1,
          per_page: 25,
          person_titles: [
            'Procurement',
            'Purchasing',
            'Supply Chain',
            'Catering',
            'Provisions',
            'Ship Management',
            'ISM Manager',
            'Technical',
            'Technical Department',
            'Fleet',
            'Superintendent',
            'Ship Owner',
            'Owner',
            'Chartering',
            'Operations',
            'Crewing',
            'Managing Director',
            'Director',
            'CEO',
          ],
        }),
      }).catch(() => null);

      if (peopleRes?.status === 403 || peopleRes?.status === 401) {
        apolloPeopleBlocked = true;
      }
    }

    const status: number | null = orgRes?.status ?? peopleRes?.status ?? null;
    let errorMessage: string | undefined;

    if (orgRes?.ok) {
      const orgJson = (await orgRes.json()) as {
        organization?: {
          name?: string;
          website_url?: string;
          city?: string;
          country?: string;
          short_description?: string;
          phone?: string;
        };
      };
      const org = orgJson.organization;
      if (org) {
        if (org.name) companyPatch.companyName = org.name;
        if (org.website_url) companyPatch.officialWebsite = org.website_url;
        if (org.city) companyPatch.headquarters = org.city;
        if (org.country) companyPatch.country = org.country;
        if (org.short_description) companyPatch.overviewEn = org.short_description;
        if (org.phone) companyPatch.phone = org.phone;
      }
    }

    if (peopleRes && !peopleRes.ok) {
      const errBody = await peopleRes.text().catch(() => '');
      errorMessage = errBody.slice(0, 180) || `HTTP ${peopleRes.status}`;
    }

    if (peopleRes?.ok) {
      const peopleJson = (await peopleRes.json()) as {
        people?: Array<{
          id?: string;
          name?: string;
          first_name?: string;
          last_name?: string;
          last_name_obfuscated?: string;
          title?: string;
          email?: string;
          email_status?: string;
          linkedin_url?: string;
          phone_numbers?: Array<{ sanitized_number?: string; raw_number?: string }>;
        }>;
      };

      const rawPeople = peopleJson.people ?? [];
      // If api_search returned person IDs without emails, enrich top 4 via bulk_match
      const idsToReveal = rawPeople
        .filter((p) => p.id && (!p.email || /email_not_unlocked/i.test(p.email)))
        .slice(0, 4)
        .map((p) => p.id as string);

      const enrichedById = new Map<
        string,
        {
          name?: string;
          title?: string;
          email?: string;
          email_status?: string;
          linkedin_url?: string;
          phone_numbers?: Array<{ sanitized_number?: string; raw_number?: string }>;
        }
      >();

      if (idsToReveal.length > 0) {
        try {
          const bulkRes = await fetch('https://api.apollo.io/api/v1/people/bulk_match', {
            method: 'POST',
            signal: AbortSignal.timeout(5500),
            headers,
            body: JSON.stringify({
              reveal_personal_emails: false,
              details: idsToReveal.map((id) => ({ id })),
            }),
          });
          if (bulkRes.ok) {
            const bulkJson = (await bulkRes.json()) as {
              matches?: Array<{
                id?: string;
                name?: string;
                title?: string;
                email?: string;
                email_status?: string;
                linkedin_url?: string;
                phone_numbers?: Array<{ sanitized_number?: string; raw_number?: string }>;
              }>;
            };
            for (const m of bulkJson.matches ?? []) {
              if (m?.id) enrichedById.set(m.id, m);
            }
          }
        } catch {
          // keep search results even if bulk_match fails on free tier
        }
      }

      for (const p of rawPeople) {
        const enriched = p.id ? enrichedById.get(p.id) : undefined;
        const fullName =
          enriched?.name?.trim() ||
          p.name?.trim() ||
          [p.first_name, p.last_name].filter(Boolean).join(' ').trim();
        const role = enriched?.title?.trim() || p.title?.trim() || 'Maritime Executive';
        const rawEmail = (enriched?.email || p.email || '').trim().toLowerCase();
        const email = rawEmail && !/email_not_unlocked/i.test(rawEmail) ? rawEmail : null;
        const phone =
          enriched?.phone_numbers?.[0]?.sanitized_number ||
          enriched?.phone_numbers?.[0]?.raw_number ||
          p.phone_numbers?.[0]?.sanitized_number ||
          p.phone_numbers?.[0]?.raw_number ||
          null;
        const linkedinUrl = enriched?.linkedin_url || p.linkedin_url || null;
        const emailStatus = enriched?.email_status || p.email_status;

        if (!fullName && !email) continue;
        contacts.push({
          name: fullName || email || 'Apollo Contact',
          role,
          department: classifyDepartment(`${fullName} ${role} ${email ?? ''}`),
          email,
          phone,
          directPhone: phone,
          linkedinUrl,
          sourceUrl: linkedinUrl ?? `https://${cleanDomain}`,
          sourceNote: 'Discovered via Apollo.io B2B Intelligence',
          verified: emailStatus === 'verified',
          confidence: emailStatus === 'verified' ? 96 : email ? 80 : 40,
          provider: 'apollo',
        });
      }
    }

    return {
      contacts,
      companyPatch,
      active: Boolean(orgRes?.ok || peopleRes?.ok),
      status,
      errorMessage,
    };
  } catch (err) {
    return {
      contacts,
      companyPatch,
      active: false,
      status: null,
      errorMessage: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export async function fetchApolloPersonMatch(
  fullName: string,
  domain: string
): Promise<B2bDiscoveredContact | null> {
  const apiKey = cleanEnvKey(process.env.APOLLO_API_KEY);
  const cleanDomain = sanitizeDomain(domain);
  const { firstName, lastName } = splitNameParts(fullName);
  if (!apiKey || !cleanDomain || !firstName || apolloPeopleBlocked) return null;

  try {
    const res = await fetch('https://api.apollo.io/api/v1/people/match', {
      method: 'POST',
      signal: AbortSignal.timeout(5500),
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache',
        'x-api-key': apiKey,
      },
      body: JSON.stringify({
        first_name: firstName,
        last_name: lastName,
        domain: cleanDomain,
        reveal_personal_emails: false,
      }),
    });
    if (res.status === 403 || res.status === 401) {
      apolloPeopleBlocked = true;
    }
    if (!res.ok) return null;
    const data = (await res.json()) as {
      person?: {
        name?: string;
        title?: string;
        email?: string;
        email_status?: string;
        linkedin_url?: string;
        phone_numbers?: Array<{ sanitized_number?: string; raw_number?: string }>;
      };
    };
    const p = data.person;
    if (!p?.email || /email_not_unlocked/i.test(p.email)) return null;
    const phone =
      p.phone_numbers?.[0]?.sanitized_number || p.phone_numbers?.[0]?.raw_number || null;

    return {
      name: p.name?.trim() || fullName,
      role: p.title?.trim() || 'Corporate Contact',
      department: classifyDepartment(`${fullName} ${p.title ?? ''}`),
      email: p.email.trim().toLowerCase(),
      phone,
      directPhone: phone,
      linkedinUrl: p.linkedin_url ?? null,
      sourceUrl: p.linkedin_url ?? `https://${cleanDomain}`,
      sourceNote: 'Matched via Apollo.io Person Enrichment',
      verified: p.email_status === 'verified',
      confidence: p.email_status === 'verified' ? 96 : 82,
      provider: 'apollo',
    };
  } catch {
    return null;
  }
}

export async function fetchHunterDomainContacts(domain: string): Promise<{
  contacts: B2bDiscoveredContact[];
  companyPatch: B2bDomainEnrichmentResult['companyPatch'];
  sources: Array<{ title: string; url: string }>;
  active: boolean;
  status: number | null;
  errorMessage?: string;
}> {
  const apiKey = cleanEnvKey(process.env.HUNTER_API_KEY);
  const cleanDomain = sanitizeDomain(domain);
  if (!apiKey || !cleanDomain) {
    return {
      contacts: [],
      companyPatch: {},
      sources: [],
      active: false,
      status: null,
      errorMessage: 'Missing key',
    };
  }
  if (hunterInvalidKeyCache === apiKey) {
    return {
      contacts: [],
      companyPatch: {},
      sources: [],
      active: false,
      status: 401,
      errorMessage: 'Invalid API key',
    };
  }

  try {
    // limit=10 works on both Free and Paid Hunter plans without HTTP 400
    const url = `https://api.hunter.io/v2/domain-search?domain=${encodeURIComponent(
      cleanDomain
    )}&limit=10&api_key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) {
      if (res.status === 401) {
        hunterInvalidKeyCache = apiKey;
      }
      const errJson = (await res.json().catch(() => null)) as {
        errors?: Array<{ details?: string }>;
      } | null;
      return {
        contacts: [],
        companyPatch: {},
        sources: [],
        active: false,
        status: res.status,
        errorMessage: errJson?.errors?.[0]?.details || `HTTP ${res.status}`,
      };
    }

    const json = (await res.json()) as {
      data?: {
        organization?: string;
        pattern?: string;
        country?: string;
        city?: string;
        description?: string;
        emails?: Array<{
          value?: string;
          confidence?: number;
          first_name?: string;
          last_name?: string;
          position?: string;
          department?: string;
          linkedin?: string;
          phone_number?: string;
          verification?: { status?: string };
          sources?: Array<{ uri?: string }>;
        }>;
      };
    };

    const d = json.data;
    if (!d) {
      return { contacts: [], companyPatch: {}, sources: [], active: false, status: res.status };
    }

    const companyPatch: B2bDomainEnrichmentResult['companyPatch'] = {
      companyName: d.organization || undefined,
      country: d.country || undefined,
      headquarters: d.city || undefined,
      overviewEn: d.description || undefined,
      corporateEmailPattern: normalizeHunterPattern(d.pattern, cleanDomain),
    };

    const sources: Array<{ title: string; url: string }> = [];
    const contacts: B2bDiscoveredContact[] = [];

    for (const item of d.emails ?? []) {
      const email = item.value?.trim().toLowerCase();
      if (!email) continue;
      const fullName =
        [item.first_name, item.last_name].filter(Boolean).join(' ').trim() ||
        `${email.split('@')[0]}@`;
      const role = item.position?.trim() || item.department?.trim() || 'Corporate Contact';
      const sourceUri = item.sources?.[0]?.uri ?? null;
      if (sourceUri && sources.length < 6) {
        sources.push({ title: `Hunter Citation (${email})`, url: sourceUri });
      }
      const isVerified =
        item.verification?.status === 'valid' || (item.confidence ?? 0) >= 88;

      contacts.push({
        name: fullName,
        role,
        department: classifyDepartment(`${fullName} ${role} ${email}`),
        email,
        phone: item.phone_number ?? null,
        directPhone: item.phone_number ?? null,
        linkedinUrl: item.linkedin ?? null,
        sourceUrl: sourceUri ?? item.linkedin ?? `https://${cleanDomain}`,
        sourceNote: 'Discovered via Hunter.io Domain Intelligence',
        confidence: item.confidence ?? (isVerified ? 92 : 78),
        verified: isVerified,
        provider: 'hunter',
      });
    }

    return { contacts, companyPatch, sources, active: true, status: res.status };
  } catch (err) {
    return {
      contacts: [],
      companyPatch: {},
      sources: [],
      active: false,
      status: null,
      errorMessage: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export async function fetchHunterPersonEmail(
  fullName: string,
  domain: string
): Promise<B2bDiscoveredContact | null> {
  const apiKey = cleanEnvKey(process.env.HUNTER_API_KEY);
  const cleanDomain = sanitizeDomain(domain);
  const { firstName, lastName } = splitNameParts(fullName);
  if (!apiKey || !cleanDomain || !firstName || !lastName || hunterInvalidKeyCache === apiKey) {
    return null;
  }

  try {
    const url = `https://api.hunter.io/v2/email-finder?domain=${encodeURIComponent(
      cleanDomain
    )}&first_name=${encodeURIComponent(firstName)}&last_name=${encodeURIComponent(
      lastName
    )}&api_key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5500) });
    if (res.status === 401) hunterInvalidKeyCache = apiKey;
    if (!res.ok) return null;

    const json = (await res.json()) as {
      data?: {
        email?: string;
        score?: number;
        position?: string;
        linkedin_url?: string;
        phone_number?: string;
        verification?: { status?: string };
        sources?: Array<{ uri?: string }>;
      };
    };
    const d = json.data;
    if (!d?.email) return null;

    return {
      name: fullName,
      role: d.position?.trim() || 'Corporate Contact',
      department: classifyDepartment(`${fullName} ${d.position ?? ''}`),
      email: d.email.trim().toLowerCase(),
      phone: d.phone_number ?? null,
      directPhone: d.phone_number ?? null,
      linkedinUrl: d.linkedin_url ?? null,
      sourceUrl: d.sources?.[0]?.uri ?? d.linkedin_url ?? `https://${cleanDomain}`,
      sourceNote: 'Found via Hunter.io Email Finder',
      confidence: d.score ?? 85,
      verified: d.verification?.status === 'valid' || (d.score ?? 0) >= 88,
      provider: 'hunter',
    };
  } catch {
    return null;
  }
}

export async function verifyEmailWithHunter(
  email: string
): Promise<B2bEmailVerificationSignal | null> {
  const apiKey = cleanEnvKey(process.env.HUNTER_API_KEY);
  if (!apiKey || hunterInvalidKeyCache === apiKey) return null;

  try {
    const url = `https://api.hunter.io/v2/email-verifier?email=${encodeURIComponent(
      email
    )}&api_key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (res.status === 401) hunterInvalidKeyCache = apiKey;
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: { status?: string; result?: string; score?: number };
    };
    const status = json.data?.status ?? json.data?.result ?? '';
    return {
      provider: 'hunter',
      valid: status === 'valid' || status === 'deliverable',
      deliverable: status !== 'invalid' && status !== 'undeliverable',
      score: json.data?.score,
    };
  } catch {
    return null;
  }
}

export async function fetchProspeoDomainContacts(
  domain: string,
  targetDepartment?: MaritimeDepartment | 'all'
): Promise<{
  contacts: B2bDiscoveredContact[];
  companyPatch: B2bDomainEnrichmentResult['companyPatch'];
  sources: Array<{ title: string; url: string }>;
  active: boolean;
  status: number | null;
  errorMessage?: string;
}> {
  const apiKey = cleanEnvKey(process.env.PROSPEO_API_KEY);
  const cleanDomain = sanitizeDomain(domain);
  if (!apiKey || !cleanDomain) {
    return { contacts: [], companyPatch: {}, sources: [], active: false, status: null, errorMessage: 'Missing key' };
  }

  try {
    const [searchRes, companyRes] = await Promise.all([
      fetch('https://api.prospeo.io/search-person', {
        method: 'POST',
        signal: AbortSignal.timeout(6500),
        headers: {
          'Content-Type': 'application/json',
          'X-KEY': apiKey,
        },
        body: JSON.stringify({
          page: 1,
          filters: {
            company: {
              websites: {
                include: [cleanDomain],
              },
            },
          },
        }),
      }).catch(() => null),
      fetch('https://api.prospeo.io/enrich-company', {
        method: 'POST',
        signal: AbortSignal.timeout(5500),
        headers: {
          'Content-Type': 'application/json',
          'X-KEY': apiKey,
        },
        body: JSON.stringify({
          data: {
            company_website: cleanDomain,
          },
        }),
      }).catch(() => null),
    ]);

    const status = searchRes?.status ?? companyRes?.status ?? null;
    const companyPatch: B2bDomainEnrichmentResult['companyPatch'] = {};
    const contacts: B2bDiscoveredContact[] = [];
    const sources: Array<{ title: string; url: string }> = [];

    if (companyRes?.ok) {
      const compJson = (await companyRes.json()) as {
        error?: boolean;
        company?: {
          name?: string;
          website?: string;
          description?: string;
          location?: { city?: string; country?: string };
        };
      };
      if (!compJson.error && compJson.company) {
        if (compJson.company.name) companyPatch.companyName = compJson.company.name;
        if (compJson.company.website) companyPatch.officialWebsite = compJson.company.website;
        if (compJson.company.description) companyPatch.overviewEn = compJson.company.description;
        if (compJson.company.location?.city) companyPatch.headquarters = compJson.company.location.city;
        if (compJson.company.location?.country) companyPatch.country = compJson.company.location.country;
      }
    }

    let errorMessage: string | undefined;
    if (searchRes && !searchRes.ok) {
      const errBody = await searchRes.text().catch(() => '');
      errorMessage = errBody.slice(0, 180) || `HTTP ${searchRes.status}`;
    }

    if (searchRes?.ok) {
      const searchJson = (await searchRes.json()) as {
        error?: boolean;
        error_code?: string;
        results?: Array<{
          person?: {
            person_id?: string;
            full_name?: string;
            first_name?: string;
            last_name?: string;
            current_job_title?: string;
            linkedin_url?: string;
          };
        }>;
      };

      if (searchJson.error) {
        errorMessage = searchJson.error_code || 'Prospeo search error';
      } else {
        const people = (searchJson.results ?? [])
          .map((r) => r.person)
          .filter((p): p is NonNullable<typeof p> => Boolean(p?.person_id || p?.full_name));

        // Prioritize selected department and key maritime roles for email reveal (max 3 credits per search)
        const priorityScore = (title = '') => {
          let score = 0;
          if (targetDepartment && targetDepartment !== 'all' && classifyDepartment(title) === targetDepartment) {
            score += 5;
          }
          if (/procure|purchas|supply|spare|catering|provision/i.test(title)) score += 3;
          else if (/ship\s*management|\bism\b|technical|fleet|superintendent|ship.?owner|owner|charter/i.test(title)) score += 2;
          else if (/director|ceo|head|manager|vp/i.test(title)) score += 1;
          return score;
        };

        const sortedPeople = [...people].sort(
          (a, b) => priorityScore(b.current_job_title) - priorityScore(a.current_job_title)
        );

        const topToEnrich = sortedPeople.filter((p) => p.person_id).slice(0, 3);
        const enrichedMap = new Map<
          string,
          { email?: string; verified?: boolean; phone?: string | null }
        >();

        await Promise.allSettled(
          topToEnrich.map(async (p) => {
            if (!p.person_id) return;
            const enrichRes = await fetch('https://api.prospeo.io/enrich-person', {
              method: 'POST',
              signal: AbortSignal.timeout(5000),
              headers: {
                'Content-Type': 'application/json',
                'X-KEY': apiKey,
              },
              body: JSON.stringify({
                only_verified_email: false,
                enrich_mobile: false,
                data: { person_id: p.person_id },
              }),
            });
            if (!enrichRes.ok) return;
            const enrichJson = (await enrichRes.json()) as {
              error?: boolean;
              person?: {
                email?: { email?: string; status?: string };
                mobile?: { mobile?: string };
              };
            };
            const em = enrichJson.person?.email?.email?.trim().toLowerCase();
            if (em) {
              enrichedMap.set(p.person_id, {
                email: em,
                verified: enrichJson.person?.email?.status === 'VERIFIED',
                phone: enrichJson.person?.mobile?.mobile ?? null,
              });
            }
          })
        );

        for (const p of sortedPeople.slice(0, 18)) {
          const fullName =
            p.full_name?.trim() ||
            [p.first_name, p.last_name].filter(Boolean).join(' ').trim();
          const role = p.current_job_title?.trim() || 'Corporate Executive';
          const enriched = p.person_id ? enrichedMap.get(p.person_id) : undefined;
          const email = enriched?.email ?? null;
          if (!fullName && !email) continue;

          contacts.push({
            name: fullName || email || 'Prospeo Contact',
            role,
            department: classifyDepartment(`${fullName} ${role} ${email ?? ''}`),
            email,
            phone: enriched?.phone ?? null,
            directPhone: enriched?.phone ?? null,
            linkedinUrl: p.linkedin_url ?? null,
            sourceUrl: p.linkedin_url ?? `https://${cleanDomain}`,
            sourceNote: email
              ? 'Discovered & enriched via Prospeo.io'
              : 'Discovered via Prospeo.io People Search',
            verified: enriched?.verified ?? false,
            confidence: enriched?.verified ? 95 : email ? 80 : 40,
            provider: 'prospeo',
          });
        }
      }
    }

    return {
      contacts,
      companyPatch,
      sources,
      active: Boolean((searchRes?.ok || companyRes?.ok) && !errorMessage),
      status,
      errorMessage,
    };
  } catch (err) {
    return {
      contacts: [],
      companyPatch: {},
      sources: [],
      active: false,
      status: null,
      errorMessage: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export async function fetchProspeoPersonEmail(
  fullName: string,
  domain: string
): Promise<B2bDiscoveredContact | null> {
  const apiKey = cleanEnvKey(process.env.PROSPEO_API_KEY);
  const cleanDomain = sanitizeDomain(domain);
  const { firstName, lastName } = splitNameParts(fullName);
  if (!apiKey || !cleanDomain || !firstName) return null;

  try {
    const res = await fetch('https://api.prospeo.io/enrich-person', {
      method: 'POST',
      signal: AbortSignal.timeout(5500),
      headers: {
        'Content-Type': 'application/json',
        'X-KEY': apiKey,
      },
      body: JSON.stringify({
        only_verified_email: false,
        enrich_mobile: false,
        data: lastName
          ? { first_name: firstName, last_name: lastName, company_website: cleanDomain }
          : { full_name: fullName, company_website: cleanDomain },
      }),
    });
    if (!res.ok) return null;

    const json = (await res.json()) as {
      error?: boolean;
      person?: {
        full_name?: string;
        current_job_title?: string;
        linkedin_url?: string;
        email?: { email?: string; status?: string };
      };
    };
    const email = json.person?.email?.email?.trim().toLowerCase();
    if (json.error || !email) return null;

    const isValid = json.person?.email?.status === 'VERIFIED';
    return {
      name: json.person?.full_name || fullName,
      role: json.person?.current_job_title || 'Corporate Contact',
      department: classifyDepartment(`${fullName} ${json.person?.current_job_title ?? ''}`),
      email,
      linkedinUrl: json.person?.linkedin_url ?? null,
      sourceUrl: json.person?.linkedin_url ?? `https://${cleanDomain}`,
      sourceNote: 'Found via Prospeo.io Person Enrichment',
      verified: isValid,
      confidence: isValid ? 95 : 80,
      provider: 'prospeo',
    };
  } catch {
    return null;
  }
}

export async function verifyEmailWithProspeo(
  email: string
): Promise<B2bEmailVerificationSignal | null> {
  const apiKey = cleanEnvKey(process.env.PROSPEO_API_KEY);
  if (!apiKey) return null;

  try {
    const res = await fetch('https://api.prospeo.io/email-verifier', {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
      headers: {
        'Content-Type': 'application/json',
        'X-KEY': apiKey,
      },
      body: JSON.stringify({ email }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      error?: boolean;
      response?: { email_status?: string };
    };
    if (json.error) return null;
    const status = (json.response?.email_status ?? '').toUpperCase();
    return {
      provider: 'prospeo',
      valid: status === 'VALID' || status === 'VERIFIED',
      deliverable: status !== 'INVALID',
      score: status === 'VALID' || status === 'VERIFIED' ? 98 : status === 'CATCH_ALL' ? 72 : 10,
    };
  } catch {
    return null;
  }
}

export async function fetchAllB2bDomainIntel(
  domain: string,
  targetDepartment?: MaritimeDepartment | 'all'
): Promise<B2bDomainEnrichmentResult> {
  const cleanDomain = sanitizeDomain(domain);
  if (!cleanDomain) {
    return { contacts: [], companyPatch: {}, activeProviders: [], sources: [] };
  }

  const [prospeoRes, apolloRes, hunterRes] = await Promise.all([
    fetchProspeoDomainContacts(cleanDomain, targetDepartment),
    fetchApolloDomainContacts(cleanDomain),
    fetchHunterDomainContacts(cleanDomain),
  ]);

  const activeProviders: B2bProviderId[] = [];
  if (prospeoRes.active) activeProviders.push('prospeo');
  if (apolloRes.active) activeProviders.push('apollo');
  if (hunterRes.active) activeProviders.push('hunter');

  const mergedByEmail = new Map<string, B2bDiscoveredContact>();
  const namelessList: B2bDiscoveredContact[] = [];

  for (const item of [
    ...prospeoRes.contacts,
    ...apolloRes.contacts,
    ...hunterRes.contacts,
  ]) {
    if (!item.email) {
      namelessList.push(item);
      continue;
    }
    const existing = mergedByEmail.get(item.email);
    if (!existing) {
      mergedByEmail.set(item.email, item);
    } else {
      mergedByEmail.set(item.email, {
        ...existing,
        name:
          existing.name.includes('@') && !item.name.includes('@')
            ? item.name
            : existing.name,
        role:
          existing.role === 'Corporate Contact' && item.role !== 'Corporate Contact'
            ? item.role
            : existing.role,
        phone: existing.phone || item.phone,
        directPhone: existing.directPhone || item.directPhone,
        linkedinUrl: existing.linkedinUrl || item.linkedinUrl,
        verified: Boolean(existing.verified || item.verified),
        confidence: Math.max(existing.confidence ?? 0, item.confidence ?? 0),
        sourceNote: existing.sourceNote.includes(item.provider)
          ? existing.sourceNote
          : `${existing.sourceNote} + ${item.provider}`,
      });
    }
  }

  const companyPatch: B2bDomainEnrichmentResult['companyPatch'] = {
    companyName:
      prospeoRes.companyPatch.companyName ||
      apolloRes.companyPatch.companyName ||
      hunterRes.companyPatch.companyName,
    officialWebsite:
      prospeoRes.companyPatch.officialWebsite || apolloRes.companyPatch.officialWebsite,
    headquarters:
      prospeoRes.companyPatch.headquarters ||
      apolloRes.companyPatch.headquarters ||
      hunterRes.companyPatch.headquarters,
    country:
      prospeoRes.companyPatch.country ||
      apolloRes.companyPatch.country ||
      hunterRes.companyPatch.country,
    overviewEn:
      prospeoRes.companyPatch.overviewEn ||
      apolloRes.companyPatch.overviewEn ||
      hunterRes.companyPatch.overviewEn,
    corporateEmailPattern: hunterRes.companyPatch.corporateEmailPattern,
    phone: apolloRes.companyPatch.phone,
  };

  return {
    contacts: [...Array.from(mergedByEmail.values()), ...namelessList],
    companyPatch,
    activeProviders,
    sources: [...prospeoRes.sources, ...hunterRes.sources].slice(0, 10),
  };
}

export async function findPersonViaB2bProviders(
  fullName: string,
  domain: string
): Promise<B2bPersonLookupResult> {
  const cleanDomain = sanitizeDomain(domain);
  if (!cleanDomain) return { contacts: [], activeProviders: [] };

  const [prospeoHit, apolloHit, hunterHit] = await Promise.all([
    fetchProspeoPersonEmail(fullName, cleanDomain),
    fetchApolloPersonMatch(fullName, cleanDomain),
    fetchHunterPersonEmail(fullName, cleanDomain),
  ]);

  const contacts: B2bDiscoveredContact[] = [];
  const activeProviders: B2bProviderId[] = [];
  if (prospeoHit) {
    contacts.push(prospeoHit);
    activeProviders.push('prospeo');
  }
  if (apolloHit) {
    contacts.push(apolloHit);
    activeProviders.push('apollo');
  }
  if (hunterHit) {
    contacts.push(hunterHit);
    activeProviders.push('hunter');
  }

  return { contacts, activeProviders };
}

export async function verifyEmailViaB2bProviders(
  email: string
): Promise<B2bEmailVerificationSignal[]> {
  const results = await Promise.all([
    verifyEmailWithProspeo(email),
    verifyEmailWithHunter(email),
  ]);
  return results.filter((r): r is B2bEmailVerificationSignal => Boolean(r));
}

export async function diagnoseB2bProviders(domain = 'oldendorff.com'): Promise<B2bDiagnosticItem[]> {
  const cleanDomain = sanitizeDomain(domain) || 'oldendorff.com';
  const [prospeo, apollo, hunter] = await Promise.all([
    fetchProspeoDomainContacts(cleanDomain),
    fetchApolloDomainContacts(cleanDomain),
    fetchHunterDomainContacts(cleanDomain),
  ]);

  return [
    {
      provider: 'prospeo',
      configured: Boolean(cleanEnvKey(process.env.PROSPEO_API_KEY)),
      ok: prospeo.active,
      status: prospeo.status,
      message: prospeo.active ? 'Connected' : prospeo.errorMessage || 'Error',
      contactsFound: prospeo.contacts.length,
    },
    {
      provider: 'apollo',
      configured: Boolean(cleanEnvKey(process.env.APOLLO_API_KEY)),
      ok: apollo.active,
      status: apollo.status,
      message: apollo.active ? 'Connected' : apollo.errorMessage || 'Error',
      contactsFound: apollo.contacts.length,
    },
    {
      provider: 'hunter',
      configured: Boolean(cleanEnvKey(process.env.HUNTER_API_KEY)),
      ok: hunter.active,
      status: hunter.status,
      message: hunter.active ? 'Connected' : hunter.errorMessage || 'Error',
      contactsFound: hunter.contacts.length,
    },
  ];
}

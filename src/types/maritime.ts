export type VerificationVerdict =
  | 'verified_real'
  | 'domain_active_cited'
  | 'pattern_unverified'
  | 'invalid';

export type SmtpProbeStatus =
  | 'accepted'
  | 'rejected'
  | 'catch_all'
  | 'port_blocked'
  | 'timeout'
  | 'not_checked';

export interface EmailVerificationResult {
  email: string;
  domain: string;
  syntaxValid: boolean;
  isFreeProvider: boolean;
  isDisposable: boolean;
  isRoleBased: boolean;
  hasMxRecords: boolean;
  mxRecords: Array<{ exchange: string; priority: number }>;
  mailProvider: string;
  hasSpf: boolean;
  hasDmarc: boolean;
  smtpStatus: SmtpProbeStatus;
  smtpMessage: string;
  foundOnOfficialSite: boolean;
  citedInWebSearch: boolean;
  matchesTargetDomain: boolean;
  verdict: VerificationVerdict;
  confidenceScore?: number;
  checksSummaryAr: string;
  checksSummaryEn: string;
  checkedAt: string;
}

export type MaritimeDepartment =
  | 'management'
  | 'ship_owner'
  | 'ship_management'
  | 'technical'
  | 'catering'
  | 'procurement'
  | 'chartering'
  | 'operations'
  | 'crewing'
  | 'general';

export interface MaritimeContact {
  id: string;
  name: string;
  nameAr?: string;
  role: string;
  roleAr?: string;
  department: MaritimeDepartment;
  email: string | null;
  isInferredPattern: boolean;
  phone?: string | null;
  directPhone?: string | null;
  emailSignature?: string | null;
  confidenceScore?: number;
  linkedinOrProfileUrl?: string | null;
  sourceUrl?: string | null;
  sourceNote?: string | null;
  verification?: EmailVerificationResult | null;
}

export interface VesselDetails {
  vesselName: string;
  imoNumber?: string | null;
  mmsi?: string | null;
  callSign?: string | null;
  flag?: string | null;
  vesselType?: string | null;
  buildYear?: string | null;
  dwt?: string | null;
  grossTonnage?: string | null;
  dimensions?: string | null;
  registeredOwner?: string | null;
  beneficialOwner?: string | null;
  ismManager?: string | null;
  commercialOperator?: string | null;
  classSociety?: string | null;
  piClub?: string | null;
  shipbuilder?: string | null;
  pscSummary?: string | null;
  aisPosition?: string | null;
  aisLastReport?: string | null;
  aisRiskStatus?: 'active' | 'delayed' | 'dark_alert' | 'unknown' | null;
  aisRiskNoteAr?: string | null;
  aisRiskNoteEn?: string | null;
  destination?: string | null;
  eta?: string | null;
  lastPort?: string | null;
  speedDraught?: string | null;
  sanctionsStatus?: string | null;
  portCallHistory?: string[];
  ownershipChain?: string[];
}

export interface CompanyDetails {
  companyName: string;
  companyNameAr?: string | null;
  officialWebsite?: string | null;
  officialDomain?: string | null;
  headquarters?: string | null;
  country?: string | null;
  fleetSummary?: string | null;
  maritimeSector?: string | null;
  corporateEmailPattern?: string | null;
  leiCode?: string | null;
  parentGroup?: string | null;
  ukCompanyNumber?: string | null;
  beneficialOwners?: string[];
  sanctionsScreening?: string | null;
  overviewAr?: string | null;
  overviewEn?: string | null;
}

export interface GroundingSource {
  title: string;
  url: string;
}

export interface MaritimeSearchResponse {
  query: string;
  queryType: 'vessel' | 'company';
  vessel?: VesselDetails | null;
  company: CompanyDetails;
  contacts: MaritimeContact[];
  directCrawlEmails: string[];
  crawledPages: string[];
  groundingSources: GroundingSource[];
  domainHealth?: {
    domain: string;
    hasMxRecords: boolean;
    mailProvider: string;
    hasSpf: boolean;
    hasDmarc: boolean;
    mxHosts: string[];
  } | null;
  activeEngines?: string[];
  subdomains?: string[];
  osintToolsUsed?: string[];
  searchedAt: string;
}

export interface SavedDirectoryEntry {
  id: string;
  savedAt: string;
  result: MaritimeSearchResponse;
}

export interface PersonFinderResponse {
  fullName: string;
  companyOrDomain: string;
  resolvedDomain: string | null;
  detectedPattern: string | null;
  bestEmail: EmailVerificationResult | null;
  candidates: EmailVerificationResult[];
  emailSignature: string | null;
  directPhone: string | null;
  linkedinProfileUrl: string | null;
  webSources: GroundingSource[];
}

export interface DomainExtractedEntry {
  email: string;
  name?: string | null;
  role?: string | null;
  department: MaritimeDepartment;
  phones: string[];
  directPhone?: string | null;
  emailSignature?: string | null;
  sourceUrl?: string | null;
  sourceLabel: string;
  verification: EmailVerificationResult | null;
}

export interface DomainExtractResponse {
  domain: string;
  companyName?: string | null;
  corporateEmailPattern?: string | null;
  domainPhones: string[];
  domainHealth?: {
    domain: string;
    hasMxRecords: boolean;
    mailProvider: string;
    hasSpf: boolean;
    hasDmarc: boolean;
    mxHosts: string[];
  } | null;
  entries: DomainExtractedEntry[];
  crawledPages: string[];
  subdomains: string[];
  sources: GroundingSource[];
  toolsUsed: string[];
}

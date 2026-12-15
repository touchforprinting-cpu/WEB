import type {
  DomainExtractResponse,
  EmailVerificationResult,
  MaritimeSearchResponse,
} from '../types/maritime';

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportMaritimeResultCsv(result: MaritimeSearchResponse) {
  const headers = [
    'Company',
    'Vessel',
    'IMO',
    'Name',
    'Role',
    'Department',
    'Email',
    'Phone',
    'Direct Phone',
    'Confidence Score',
    'Email Signature',
    'Verdict',
    'Mail Provider',
    'MX Active',
    'SPF',
    'DMARC',
    'Found On Official Site',
    'Cited In Web Search',
    'SMTP Status',
    'Source URL',
    'Call Sign',
    'Beneficial Owner / Parent',
    'Sanctions Status',
    'AIS Destination',
    'AIS Risk Status',
    'Class Society',
    'P&I Club',
    'Shipbuilder',
    'PSC Summary',
  ];

  const rows = result.contacts.map((c) => [
    result.company.companyName,
    result.vessel?.vesselName ?? '',
    result.vessel?.imoNumber ?? '',
    c.name,
    c.role,
    c.department,
    c.email ?? '',
    c.phone ?? '',
    c.directPhone ?? '',
    c.confidenceScore ?? c.verification?.confidenceScore ?? '',
    c.emailSignature ?? '',
    c.verification?.verdict ?? (c.email ? 'unchecked' : 'no_public_email'),
    c.verification?.mailProvider ?? '',
    c.verification?.hasMxRecords ?? '',
    c.verification?.hasSpf ?? '',
    c.verification?.hasDmarc ?? '',
    c.verification?.foundOnOfficialSite ?? '',
    c.verification?.citedInWebSearch ?? '',
    c.verification?.smtpStatus ?? '',
    c.sourceUrl ?? '',
    result.vessel?.callSign ?? '',
    result.vessel?.beneficialOwner ?? result.company.parentGroup ?? '',
    result.vessel?.sanctionsStatus ?? result.company.sanctionsScreening ?? '',
    result.vessel?.destination ?? '',
    result.vessel?.aisRiskNoteEn ?? '',
    result.vessel?.classSociety ?? '',
    result.vessel?.piClub ?? '',
    result.vessel?.shipbuilder ?? '',
    result.vessel?.pscSummary ?? '',
  ]);

  const csvContent =
    '\uFEFF' +
    [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const safeName = result.company.companyName
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06FF]+/gi, '-')
    .slice(0, 40);
  link.href = url;
  link.download = `marsa-${safeName || 'maritime'}-contacts.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function exportVerificationBatchCsv(results: EmailVerificationResult[]) {
  const headers = [
    'Email',
    'Domain',
    'Verdict',
    'Confidence Score',
    'Syntax Valid',
    'MX Active',
    'Mail Provider',
    'SPF',
    'DMARC',
    'SMTP Status',
    'SMTP Message',
    'Cited In Web Search',
    'Role Based',
    'Free Provider',
    'Disposable',
    'Summary',
  ];

  const rows = results.map((r) => [
    r.email,
    r.domain,
    r.verdict,
    r.confidenceScore ?? '',
    r.syntaxValid,
    r.hasMxRecords,
    r.mailProvider,
    r.hasSpf,
    r.hasDmarc,
    r.smtpStatus,
    r.smtpMessage,
    r.citedInWebSearch,
    r.isRoleBased,
    r.isFreeProvider,
    r.isDisposable,
    r.checksSummaryEn,
  ]);

  const csvContent =
    '\uFEFF' +
    [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `marsa-email-verification-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function exportDomainExtractCsv(data: DomainExtractResponse) {
  const headers = [
    'Domain',
    'Company',
    'Email',
    'Paired Phones',
    'Direct Phone',
    'Contact Name',
    'Role',
    'Department',
    'Verdict',
    'Confidence Score',
    'Source Label',
    'Source URL',
    'Email Signature',
  ];

  const rows = data.entries.map((entry) => [
    data.domain,
    data.companyName ?? '',
    entry.email,
    entry.phones.join(' | '),
    entry.directPhone ?? '',
    entry.name ?? '',
    entry.role ?? '',
    entry.department,
    entry.verification?.verdict ?? '',
    entry.verification?.confidenceScore ?? '',
    entry.sourceLabel,
    entry.sourceUrl ?? '',
    entry.emailSignature ?? '',
  ]);

  const csvContent =
    '\uFEFF' +
    [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const safeDomain = data.domain.replace(/[^a-z0-9.-]+/gi, '-');
  link.href = url;
  link.download = `marsa-${safeDomain}-emails-phones.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

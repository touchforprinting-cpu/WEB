import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Globe,
  Loader2,
  Phone,
  SearchCheck,
  ShieldAlert,
  Upload,
  UserSearch,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type {
  DomainExtractedEntry,
  DomainExtractResponse,
  EmailVerificationResult,
  GroundingSource,
  PersonFinderResponse,
} from '../types/maritime';
import { exportDomainExtractCsv, exportVerificationBatchCsv } from '../utils/csvExport';
import { VerificationDetailModal } from './ContactDetailModal';
import { VerificationStatus } from './VerificationBadge';

export type VerifierMode = 'domain' | 'person' | 'bulk';

interface DirectVerifierViewProps {
  lang: 'ar' | 'en';
  isMobile?: boolean;
  contained?: boolean;
  activeTab?: VerifierMode;
  onTabChange?: (next: VerifierMode) => void;
}

export function DirectVerifierView({
  lang,
  isMobile = false,
  contained = false,
  activeTab,
  onTabChange,
}: DirectVerifierViewProps) {
  const [internalMode, setInternalMode] = useState<VerifierMode>('domain');
  const mode = activeTab ?? internalMode;
  const setMode = (next: VerifierMode) => {
    setInternalMode(next);
    onTabChange?.(next);
  };

  // Domain Extractor state
  const [domainInput, setDomainInput] = useState('');
  const [domainLoading, setDomainLoading] = useState(false);
  const [domainError, setDomainError] = useState<string | null>(null);
  const [domainResult, setDomainResult] = useState<DomainExtractResponse | null>(null);
  const [domainFilterText, setDomainFilterText] = useState('');
  const [pairedPhonesOnly, setPairedPhonesOnly] = useState(false);

  // Bulk Verifier state
  const [rawEmails, setRawEmails] = useState('');
  const [targetDomain, setTargetDomain] = useState('');
  const [includeWebCheck, setIncludeWebCheck] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<EmailVerificationResult[]>([]);
  const [webSources, setWebSources] = useState<GroundingSource[]>([]);

  // Person Finder (GetProspect-style) state
  const [personName, setPersonName] = useState('');
  const [personCompany, setPersonCompany] = useState('');
  const [personLoading, setPersonLoading] = useState(false);
  const [personError, setPersonError] = useState<string | null>(null);
  const [personResult, setPersonResult] = useState<PersonFinderResponse | null>(null);
  const [copiedEmail, setCopiedEmail] = useState<string | null>(null);

  const [selectedVerification, setSelectedVerification] =
    useState<EmailVerificationResult | null>(null);
  const [selectedExtra, setSelectedExtra] = useState<{
    name?: string;
    phone?: string | null;
    directPhone?: string | null;
    emailSignature?: string | null;
    sourceUrl?: string | null;
  }>({});
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleCopyEmail = async (email: string) => {
    try {
      await navigator.clipboard.writeText(email);
      setCopiedEmail(email);
      setTimeout(() => setCopiedEmail((prev) => (prev === email ? null : prev)), 1500);
    } catch {
      // ignore clipboard error
    }
  };

  const executeDomainExtract = async (rawDomain: string) => {
    const clean = rawDomain.trim();
    if (!clean) {
      setDomainError(
        lang === 'ar'
          ? 'يرجى إدخال النطاق (Domain) مثل: oldendorff.com أو bahri.sa'
          : 'Please enter a valid corporate domain (e.g. oldendorff.com).'
      );
      return;
    }

    setDomainInput(clean);
    setDomainLoading(true);
    setDomainError(null);
    setDomainFilterText('');
    setPairedPhonesOnly(false);

    try {
      const res = await fetch('/api/domain/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain: clean }),
      });
      const rawText = await res.text();
      let data: { error?: string } & Partial<DomainExtractResponse> = {};
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(
          lang === 'ar'
            ? 'تعذر قراءة استجابة الخادم. يرجى المحاولة مجدداً.'
            : 'Invalid server response. Please try again.'
        );
      }
      if (!res.ok) {
        throw new Error(data.error || 'Domain extraction failed');
      }
      setDomainResult(data as DomainExtractResponse);
    } catch (err: unknown) {
      setDomainError(err instanceof Error ? err.message : 'Domain extraction failed');
    } finally {
      setDomainLoading(false);
    }
  };

  const handleDomainSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    executeDomainExtract(domainInput);
  };

  const filteredDomainEntries = useMemo(() => {
    if (!domainResult) return [] as DomainExtractedEntry[];
    const term = domainFilterText.trim().toLowerCase();
    return domainResult.entries.filter((entry) => {
      if (pairedPhonesOnly && entry.phones.length === 0) return false;
      if (!term) return true;
      return (
        entry.email.toLowerCase().includes(term) ||
        (entry.name ?? '').toLowerCase().includes(term) ||
        (entry.role ?? '').toLowerCase().includes(term) ||
        entry.department.toLowerCase().includes(term) ||
        entry.phones.some((p) => p.toLowerCase().includes(term))
      );
    });
  }, [domainResult, domainFilterText, pairedPhonesOnly]);

  const pairedCount = useMemo(
    () => (domainResult ? domainResult.entries.filter((e) => e.phones.length > 0).length : 0),
    [domainResult]
  );

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      const extracted = content.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g) ?? [];
      const unique = Array.from(new Set(extracted.map((x) => x.toLowerCase()))).slice(0, 25);
      if (unique.length > 0) {
        setRawEmails(unique.join('\n'));
        setError(null);
      } else {
        setError(
          lang === 'ar'
            ? 'لم يتم العثور على عناوين بريد صالحة داخل الملف.'
            : 'No valid email addresses found in the uploaded file.'
        );
      }
    } finally {
      e.target.value = '';
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = rawEmails
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (parsed.length === 0) {
      setError(
        lang === 'ar'
          ? 'يرجى إدخال إيميل واحد على الأقل للفحص.'
          : 'Please enter at least one email address to verify.'
      );
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/email/verify-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          emails: parsed,
          targetDomain: targetDomain.trim() || undefined,
          includeWebCheck,
        }),
      });
      const rawText = await res.text();
      let data: {
        error?: string;
        results?: EmailVerificationResult[];
        webSources?: GroundingSource[];
      } = {};
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(
          lang === 'ar'
            ? 'تعذر قراءة استجابة الخادم. يرجى المحاولة مجدداً.'
            : 'Invalid server response. Please try again.'
        );
      }
      if (!res.ok) {
        throw new Error(data.error || 'Verification failed');
      }
      setResults(data.results ?? []);
      setWebSources(data.webSources ?? []);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Verification failed';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handlePersonSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!personName.trim() || !personCompany.trim()) {
      setPersonError(
        lang === 'ar'
          ? 'يرجى إدخال الاسم الكامل للموظف واسم الشركة أو النطاق.'
          : 'Please enter both the person full name and company or domain.'
      );
      return;
    }

    setPersonLoading(true);
    setPersonError(null);
    try {
      const res = await fetch('/api/email/find-person', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: personName.trim(),
          companyOrDomain: personCompany.trim(),
        }),
      });
      const rawText = await res.text();
      let data: { error?: string } & Partial<PersonFinderResponse> = {};
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(
          lang === 'ar'
            ? 'تعذر قراءة استجابة الخادم. يرجى المحاولة مجدداً.'
            : 'Invalid server response. Please try again.'
        );
      }
      if (!res.ok) {
        throw new Error(data.error || 'Person lookup failed');
      }
      setPersonResult(data as PersonFinderResponse);
    } catch (err: unknown) {
      setPersonError(err instanceof Error ? err.message : 'Person lookup failed');
    } finally {
      setPersonLoading(false);
    }
  };

  const loadSampleBatch = () => {
    setRawEmails(
      'chartering@oldendorff.com\ninfo@bahri.sa\nsales@maersk.com\ninvalid-test@nonexistent-maritime-domain-998.com'
    );
    setTargetDomain('oldendorff.com');
  };

  const loadSamplePerson = () => {
    setPersonName('Patrick Adamson');
    setPersonCompany('oldendorff.com');
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200">
          <div>
            <h2 className="text-lg sm:text-xl font-semibold text-slate-900">
              {lang === 'ar'
                ? 'مستخرج الدومين وباحث الإيميلات والأرقام المباشرة'
                : 'Domain Email & Phone Extractor · Email Verifier'}
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 mt-1 max-w-2xl leading-relaxed">
              {lang === 'ar'
                ? 'أدخل أي دومين شركة لاستخراج كل الإيميلات المنشورة وأرقام الهواتف المباشرة المرتبطة بكل إيميل مع الفحص التقني الكامل، أو ابحث بالاسم وافحص القوائم.'
                : 'Enter any corporate domain to extract all discovered emails paired with their direct phone numbers, or search executives by name and bulk-verify lists.'}
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md max-w-full overflow-x-auto no-scrollbar shrink-0">
            <button
              type="button"
              onClick={() => setMode('domain')}
              className={`min-h-[38px] sm:min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                mode === 'domain'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              <span>{lang === 'ar' ? 'استخراج بالدومين' : 'Domain Extractor'}</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('person')}
              className={`min-h-[38px] sm:min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                mode === 'person'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <UserSearch className="w-3.5 h-3.5" />
              <span>{lang === 'ar' ? 'بحث بالاسم والشركة' : 'Person Finder'}</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('bulk')}
              className={`min-h-[38px] sm:min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                mode === 'bulk'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <SearchCheck className="w-3.5 h-3.5" />
              <span>{lang === 'ar' ? 'فحص قائمة إيميلات' : 'Bulk Verifier'}</span>
            </button>
          </div>
        </div>

        {mode === 'domain' && (
          <form onSubmit={handleDomainSubmit} className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
              <span>
                {lang === 'ar'
                  ? 'أدخل دومين الموقع وسيمسح النظام الصفحات الرسمية، التوقيعات، ملفات PDF، وقواعد البيانات لاستخراج الإيميلات وأرقام التليفون المرتبطة بها.'
                  : 'Enter any domain to crawl official pages, signatures, PDFs, RDAP, Wayback, and B2B indexes for emails and paired phone numbers.'}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-slate-400">
                  {lang === 'ar' ? 'أمثلة سريعة:' : 'Try:'}
                </span>
                {['oldendorff.com', 'bahri.sa', 'zodiac-maritime.com'].map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    disabled={domainLoading}
                    onClick={() => executeDomainExtract(ex)}
                    className="px-2.5 py-1 text-xs font-mono text-cyan-900 bg-cyan-50 border border-cyan-200 hover:bg-cyan-100 rounded transition-colors"
                    dir="ltr"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>

            <div className={`flex gap-3 ${isMobile ? 'flex-col' : 'flex-col sm:flex-row'}`}>
              <div className="relative flex-1">
                <Globe className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={domainInput}
                  onChange={(e) => setDomainInput(e.target.value)}
                  dir="ltr"
                  placeholder="e.g. oldendorff.com or https://www.bahri.sa"
                  className="w-full h-11 ps-10 pe-4 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-800/20 focus:border-cyan-800"
                />
              </div>
              <button
                type="submit"
                disabled={domainLoading || !domainInput.trim()}
                className="h-11 inline-flex items-center justify-center gap-2 px-6 py-2 text-sm font-semibold text-white bg-cyan-900 hover:bg-cyan-950 disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                {domainLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{lang === 'ar' ? 'جاري المسح والاستخراج...' : 'Extracting...'}</span>
                  </>
                ) : (
                  <>
                    <Globe className="w-4 h-4" />
                    <span>
                      {lang === 'ar' ? 'استخراج الإيميلات والأرقام' : 'Extract Emails & Phones'}
                    </span>
                  </>
                )}
              </button>
            </div>

            {domainError && (
              <div className="flex items-center gap-2 p-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-md">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>{domainError}</span>
              </div>
            )}
          </form>
        )}

        {mode === 'person' && (
          <form onSubmit={handlePersonSearch} className="space-y-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <p className="text-xs text-slate-600">
                {lang === 'ar'
                  ? 'أدخل الاسم الكامل واسم الشركة أو النطاق لاكتشاف صيغة البريد المؤسسي واختبار كل الاحتمالات تقنياً.'
                  : 'Enter a full name and company name or domain to resolve corporate email patterns and test deliverability.'}
              </p>
              <button
                type="button"
                onClick={loadSamplePerson}
                className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
              >
                {lang === 'ar' ? 'تعبئة مثال تجريبي' : 'Load sample'}
              </button>
            </div>

            <div className={`grid gap-3.5 ${isMobile ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-3'}`}>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  {lang === 'ar' ? 'الاسم الكامل (إنجليزي)' : 'Full Name'}
                </label>
                <input
                  type="text"
                  value={personName}
                  onChange={(e) => setPersonName(e.target.value)}
                  dir="ltr"
                  placeholder="e.g. Patrick Adamson"
                  className="w-full min-h-[44px] sm:min-h-[40px] px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-800/20 focus:border-cyan-800"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  {lang === 'ar' ? 'الدومين أو اسم الشركة' : 'Company or Domain'}
                </label>
                <input
                  type="text"
                  value={personCompany}
                  onChange={(e) => setPersonCompany(e.target.value)}
                  dir="ltr"
                  placeholder="e.g. oldendorff.com or Bahri"
                  className="w-full min-h-[44px] sm:min-h-[40px] px-3.5 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-800/20 focus:border-cyan-800"
                />
              </div>

              <div className="flex items-end">
                <button
                  type="submit"
                  disabled={personLoading}
                  className="w-full h-11 sm:h-10 inline-flex items-center justify-center gap-2 px-5 py-2 text-sm font-semibold text-white bg-cyan-900 hover:bg-cyan-950 disabled:opacity-60 rounded-md transition-colors whitespace-nowrap"
                >
                  {personLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{lang === 'ar' ? 'جاري الاكتشاف...' : 'Finding...'}</span>
                    </>
                  ) : (
                    <>
                      <UserSearch className="w-4 h-4" />
                      <span>{lang === 'ar' ? 'استخراج البريد وفحصه' : 'Find & Verify Email'}</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {personError && (
              <div className="flex items-center gap-2 p-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-md">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>{personError}</span>
              </div>
            )}
          </form>
        )}

        {mode === 'bulk' && (
          <form onSubmit={handleVerify} className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.txt"
                  onChange={handleCsvUpload}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-cyan-900 bg-cyan-50 border border-cyan-200 hover:bg-cyan-100 rounded-md transition-colors whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{lang === 'ar' ? 'استيراد ملف CSV / TXT' : 'Import CSV / TXT'}</span>
                </button>
                <button
                  type="button"
                  onClick={loadSampleBatch}
                  className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
                >
                  {lang === 'ar' ? 'تعبئة أمثلة للفحص' : 'Load sample emails'}
                </button>
              </div>
            </div>

            <div className={`grid gap-4 ${isMobile ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-3'}`}>
              <div className={isMobile ? '' : 'lg:col-span-2'}>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  {lang === 'ar'
                    ? 'عناوين البريد الإلكتروني (بريد في كل سطر أو مفصولة بفاصلة — حتى 25 بريداً)'
                    : 'Email Addresses (one per line or comma-separated — max 25)'}
                </label>
                <textarea
                  value={rawEmails}
                  onChange={(e) => setRawEmails(e.target.value)}
                  rows={5}
                  dir="ltr"
                  placeholder={'chartering@company.com\noperations@company.com'}
                  className="w-full px-3.5 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-800/20 focus:border-cyan-800"
                />
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    {lang === 'ar'
                      ? 'نطاق الشركة المستهدف (اختياري)'
                      : 'Target Company Domain (optional)'}
                  </label>
                  <input
                    type="text"
                    value={targetDomain}
                    onChange={(e) => setTargetDomain(e.target.value)}
                    dir="ltr"
                    placeholder="e.g. bahri.sa"
                    className="w-full min-h-[44px] sm:min-h-[40px] px-3.5 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-800/20 focus:border-cyan-800"
                  />
                </div>

                <label className="flex items-start gap-2.5 cursor-pointer select-none pt-1 min-h-[40px]">
                  <input
                    type="checkbox"
                    checked={includeWebCheck}
                    onChange={(e) => setIncludeWebCheck(e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded border-slate-300 text-cyan-800 focus:ring-cyan-800"
                  />
                  <span className="text-xs text-slate-700 leading-relaxed">
                    {lang === 'ar'
                      ? 'التحقق من الظهور العلني للبريد عبر محرك البحث الحقيقي'
                      : 'Verify public web presence via live search citations'}
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full h-12 sm:h-10 inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-cyan-900 hover:bg-cyan-950 disabled:opacity-60 rounded-md transition-colors whitespace-nowrap"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{lang === 'ar' ? 'جاري الفحص الحقيقي...' : 'Verifying...'}</span>
                    </>
                  ) : (
                    <>
                      <SearchCheck className="w-4 h-4" />
                      <span>{lang === 'ar' ? 'بدء الفحص الحقيقي' : 'Run Real Verification'}</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {error && (
              <div className="flex items-center gap-2 p-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-md">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}
          </form>
        )}
      </div>

      {/* Domain Extractor Results */}
      {mode === 'domain' && domainResult && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 sm:px-6 py-4 border-b border-slate-200 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base sm:text-lg font-semibold text-slate-900" dir="ltr">
                    {domainResult.domain}
                  </h3>
                  {domainResult.companyName && (
                    <span className="text-xs text-slate-600">
                      · {domainResult.companyName}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 mt-1">
                  <span className="font-semibold text-slate-800 tabular-nums">
                    {domainResult.entries.length}{' '}
                    {lang === 'ar' ? 'إيميل مستخرج' : 'emails found'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-semibold text-cyan-800 tabular-nums">
                    {pairedCount}{' '}
                    {lang === 'ar' ? 'مرتبط برقم هاتف مباشر' : 'paired with phone'}
                  </span>
                  {domainResult.corporateEmailPattern && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span dir="ltr">
                        {lang === 'ar' ? 'النمط: ' : 'Pattern: '}
                        <span className="font-mono text-slate-800">
                          {domainResult.corporateEmailPattern}
                        </span>
                      </span>
                    </>
                  )}
                  {domainResult.domainHealth?.hasMxRecords && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span dir="ltr">MX: {domainResult.domainHealth.mailProvider}</span>
                    </>
                  )}
                </div>
              </div>

              {domainResult.entries.length > 0 && (
                <button
                  type="button"
                  onClick={() => exportDomainExtractCsv(domainResult)}
                  className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{lang === 'ar' ? 'تصدير CSV' : 'Export CSV'}</span>
                </button>
              )}
            </div>

            {domainResult.domainPhones.length > 0 && (
              <div className="bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5 flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-slate-700 inline-flex items-center gap-1.5 me-1">
                  <Phone className="w-3.5 h-3.5 text-cyan-800" />
                  <span>
                    {lang === 'ar'
                      ? `أرقام الهواتف المكتشفة للدومين (${domainResult.domainPhones.length}):`
                      : `Domain Phone Numbers (${domainResult.domainPhones.length}):`}
                  </span>
                </span>
                {domainResult.domainPhones.map((phone) => (
                  <a
                    key={phone}
                    href={`tel:${phone.replace(/[^+\d]/g, '')}`}
                    className="font-mono font-medium text-cyan-900 bg-white border border-slate-200 hover:border-cyan-700 px-2 py-0.5 rounded tabular-nums"
                    dir="ltr"
                  >
                    {phone}
                  </a>
                ))}
              </div>
            )}

            {domainResult.entries.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPairedPhonesOnly(false)}
                    className={`min-h-[32px] px-2.5 py-1 text-xs font-medium rounded border transition-colors ${
                      !pairedPhonesOnly
                        ? 'bg-cyan-900 text-white border-cyan-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {lang === 'ar'
                      ? `الكل (${domainResult.entries.length})`
                      : `All (${domainResult.entries.length})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPairedPhonesOnly(true)}
                    className={`min-h-[32px] px-2.5 py-1 text-xs font-medium rounded border transition-colors ${
                      pairedPhonesOnly
                        ? 'bg-cyan-900 text-white border-cyan-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {lang === 'ar'
                      ? `برقم هاتف مرتبط (${pairedCount})`
                      : `With Paired Phone (${pairedCount})`}
                  </button>
                </div>

                <input
                  type="text"
                  value={domainFilterText}
                  onChange={(e) => setDomainFilterText(e.target.value)}
                  placeholder={
                    lang === 'ar'
                      ? 'تصفية بالإيميل أو الرقم أو الاسم...'
                      : 'Filter by email, phone, or name...'
                  }
                  className="w-full sm:w-64 min-h-[34px] px-3 py-1 text-xs bg-white border border-slate-200 rounded text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-cyan-800"
                />
              </div>
            )}
          </div>

          {filteredDomainEntries.length === 0 ? (
            <div className="p-6 text-sm text-slate-600 text-center">
              {domainResult.entries.length === 0
                ? lang === 'ar'
                  ? 'لم يتم العثور على إيميلات عامة منشورة لهذا النطاق، لكن يمكنك فحص الصيغ عبر البحث بالاسم والشركة.'
                  : 'No public emails found for this domain. Try Person Finder to test executive email patterns.'
                : lang === 'ar'
                  ? 'لا توجد نتائج مطابقة للتصفية الحالية.'
                  : 'No entries match the current filter.'}
            </div>
          ) : (
            <>
              {/* Mobile Cards */}
              <div className={isMobile ? 'divide-y divide-slate-200' : 'md:hidden divide-y divide-slate-200'}>
                {filteredDomainEntries.map((entry) => {
                  const mainFallbackPhone = domainResult.domainPhones[0] ?? null;
                  return (
                    <div key={entry.email} className="p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div
                            className="font-mono text-xs font-semibold text-slate-900 break-all"
                            dir="ltr"
                          >
                            {entry.email}
                          </div>
                          {(entry.name || entry.role) && (
                            <div className="text-xs text-slate-600 mt-0.5">
                              {[entry.name, entry.role].filter(Boolean).join(' · ')}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopyEmail(entry.email)}
                          className="shrink-0 min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 rounded"
                        >
                          {copiedEmail === entry.email ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>

                      <div className="text-xs space-y-1">
                        {entry.phones.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <Phone className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                            {entry.phones.map((ph) => (
                              <a
                                key={ph}
                                href={`tel:${ph.replace(/[^+\d]/g, '')}`}
                                className="font-mono font-semibold text-emerald-900 hover:underline tabular-nums"
                                dir="ltr"
                              >
                                {ph}
                              </a>
                            ))}
                            <span className="text-[11px] text-emerald-700">
                              ({lang === 'ar' ? 'مرتبط بالإيميل' : 'Paired'})
                            </span>
                          </div>
                        ) : mainFallbackPhone ? (
                          <div className="flex items-center gap-2 text-slate-500">
                            <Phone className="w-3.5 h-3.5 shrink-0" />
                            <a
                              href={`tel:${mainFallbackPhone.replace(/[^+\d]/g, '')}`}
                              className="font-mono hover:underline tabular-nums"
                              dir="ltr"
                            >
                              {mainFallbackPhone}
                            </a>
                            <span className="text-[11px]">
                              ({lang === 'ar' ? 'الخط العام' : 'Main Line'})
                            </span>
                          </div>
                        ) : (
                          <span className="text-slate-400">
                            {lang === 'ar' ? 'لا يوجد رقم هاتف مقترن' : 'No paired phone'}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        {entry.verification && (
                          <VerificationStatus
                            verdict={entry.verification.verdict}
                            confidenceScore={entry.verification.confidenceScore}
                            hasEmail
                            lang={lang}
                          />
                        )}
                        <div className="flex items-center gap-2 text-xs">
                          <span className="text-slate-500">{entry.sourceLabel}</span>
                          {entry.verification && (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedExtra({
                                  name: entry.name ?? undefined,
                                  phone: entry.phones[0] ?? domainResult.domainPhones[0] ?? null,
                                  directPhone: entry.directPhone ?? entry.phones[0] ?? null,
                                  emailSignature: entry.emailSignature,
                                  sourceUrl: entry.sourceUrl,
                                });
                                setSelectedVerification(entry.verification);
                              }}
                              className="text-cyan-800 hover:underline font-medium"
                            >
                              {lang === 'ar' ? 'التفاصيل' : 'Inspect'}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop Table */}
              <div className={isMobile ? 'hidden' : 'hidden md:block overflow-x-auto'}>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <th className="py-3 px-4 text-start">
                        {lang === 'ar' ? 'البريد الإلكتروني والاسم' : 'Email & Contact'}
                      </th>
                      <th className="py-3 px-4 text-start">
                        {lang === 'ar' ? 'أرقام الهاتف المرتبطة' : 'Associated Phones'}
                      </th>
                      <th className="py-3 px-4 text-start">
                        {lang === 'ar' ? 'المصدر' : 'Source'}
                      </th>
                      <th className="py-3 px-4 text-start">
                        {lang === 'ar' ? 'التحقق' : 'Verification'}
                      </th>
                      <th className="py-3 px-4 text-end">
                        {lang === 'ar' ? 'التفاصيل' : 'Details'}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredDomainEntries.map((entry) => {
                      const mainFallbackPhone = domainResult.domainPhones[0] ?? null;
                      return (
                        <tr key={entry.email} className="hover:bg-slate-50/80 transition-colors">
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2">
                              <span
                                className="font-mono text-xs font-semibold text-slate-900 break-all"
                                dir="ltr"
                              >
                                {entry.email}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCopyEmail(entry.email)}
                                className="text-slate-400 hover:text-slate-700 transition-colors"
                                title={lang === 'ar' ? 'نسخ الإيميل' : 'Copy email'}
                              >
                                {copiedEmail === entry.email ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                            {(entry.name || entry.role) && (
                              <div className="text-xs text-slate-500 mt-0.5">
                                {[entry.name, entry.role].filter(Boolean).join(' · ')}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-xs">
                            {entry.phones.length > 0 ? (
                              <div className="space-y-1">
                                {entry.phones.map((ph) => (
                                  <div key={ph} className="flex items-center gap-1.5">
                                    <Phone className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                                    <a
                                      href={`tel:${ph.replace(/[^+\d]/g, '')}`}
                                      className="font-mono font-semibold text-emerald-900 hover:underline tabular-nums"
                                      dir="ltr"
                                    >
                                      {ph}
                                    </a>
                                  </div>
                                ))}
                                <div className="text-[11px] text-emerald-700">
                                  {lang === 'ar' ? 'مرتبط مباشرة بالإيميل' : 'Paired with email'}
                                </div>
                              </div>
                            ) : mainFallbackPhone ? (
                              <div className="flex items-center gap-1.5 text-slate-500">
                                <Phone className="w-3.5 h-3.5 shrink-0" />
                                <a
                                  href={`tel:${mainFallbackPhone.replace(/[^+\d]/g, '')}`}
                                  className="font-mono hover:underline tabular-nums"
                                  dir="ltr"
                                >
                                  {mainFallbackPhone}
                                </a>
                                <span className="text-[11px]">
                                  ({lang === 'ar' ? 'الخط العام' : 'Main'})
                                </span>
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-600">
                            <div className="flex items-center gap-1.5">
                              <span>{entry.sourceLabel}</span>
                              {entry.sourceUrl && (
                                <a
                                  href={entry.sourceUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-cyan-800 hover:text-cyan-950"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            {entry.verification && (
                              <VerificationStatus
                                verdict={entry.verification.verdict}
                                confidenceScore={entry.verification.confidenceScore}
                                hasEmail
                                lang={lang}
                              />
                            )}
                          </td>
                          <td className="py-3 px-4 text-end">
                            {entry.verification && (
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedExtra({
                                    name: entry.name ?? undefined,
                                    phone: entry.phones[0] ?? domainResult.domainPhones[0] ?? null,
                                    directPhone: entry.directPhone ?? entry.phones[0] ?? null,
                                    emailSignature: entry.emailSignature,
                                    sourceUrl: entry.sourceUrl,
                                  });
                                  setSelectedVerification(entry.verification);
                                }}
                                className="text-xs font-medium text-cyan-800 hover:text-cyan-950 underline underline-offset-4 whitespace-nowrap"
                              >
                                {entry.emailSignature
                                  ? lang === 'ar'
                                    ? 'التوقيع والتقرير'
                                    : 'Signature & MX'
                                  : lang === 'ar'
                                    ? 'تقرير السيرفر'
                                    : 'Inspect'}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {(domainResult.sources.length > 0 || domainResult.toolsUsed.length > 0) && (
            <div className="px-4 sm:px-6 py-4 border-t border-slate-200 bg-slate-50 space-y-2 text-xs">
              {domainResult.toolsUsed.length > 0 && (
                <div className="text-slate-500" dir="ltr">
                  <span className="font-semibold text-slate-700 me-1.5">Tools:</span>
                  {domainResult.toolsUsed.join(' · ')}
                </div>
              )}
              {domainResult.sources.length > 0 && (
                <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                  {domainResult.sources.slice(0, 8).map((s) => (
                    <a
                      key={s.url}
                      href={s.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-cyan-800 hover:underline truncate max-w-xs"
                    >
                      {s.title}
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Person Finder Results */}
      {mode === 'person' && personResult && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm sm:text-base font-semibold text-slate-900">
                {personResult.fullName}
                {personResult.resolvedDomain && (
                  <span className="font-mono text-xs text-cyan-800 ms-2" dir="ltr">
                    @{personResult.resolvedDomain}
                  </span>
                )}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2">
                {personResult.detectedPattern ? (
                  <span dir="ltr">
                    {lang === 'ar' ? 'النمط المكتشف: ' : 'Detected pattern: '}
                    <span className="font-mono text-slate-800 font-medium">
                      {personResult.detectedPattern}
                    </span>
                  </span>
                ) : (
                  <span>
                    {lang === 'ar'
                      ? 'تم توليد الصيغ القياسية وفحصها تقنياً'
                      : 'Tested corporate permutations against MX/SMTP'}
                  </span>
                )}
              </p>
            </div>

            {personResult.linkedinProfileUrl && (
              <a
                href={personResult.linkedinProfileUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-cyan-800 hover:underline"
              >
                <span>LinkedIn</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>

          {!personResult.resolvedDomain ? (
            <div className="p-6 text-sm text-slate-600">
              {lang === 'ar'
                ? 'لم نتمكن من تحديد النطاق الرسمي (Domain) لهذه الشركة تلقائياً. جرب إدخال النطاق مباشرة مثل company.com.'
                : 'Could not resolve the corporate domain automatically. Try entering the exact domain (e.g. company.com).'}
            </div>
          ) : (
            <div className="p-4 sm:p-6 space-y-5">
              {personResult.bestEmail && (
                <div className="border border-emerald-200 bg-emerald-50/40 rounded-lg p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-emerald-900">
                      {lang === 'ar' ? 'أفضل بريد مرشح ومفحوص' : 'Best Verified Candidate'}
                    </span>
                    <VerificationStatus
                      verdict={personResult.bestEmail.verdict}
                      confidenceScore={personResult.bestEmail.confidenceScore}
                      hasEmail
                      lang={lang}
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-md px-3.5 py-2.5">
                    <span className="font-mono text-sm font-semibold text-slate-900 break-all" dir="ltr">
                      {personResult.bestEmail.email}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleCopyEmail(personResult.bestEmail!.email)}
                        className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded transition-colors"
                      >
                        {copiedEmail === personResult.bestEmail.email ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>{lang === 'ar' ? 'نسخ' : 'Copy'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedExtra({
                            name: personResult.fullName,
                            phone: personResult.directPhone,
                            emailSignature: personResult.emailSignature,
                          });
                          setSelectedVerification(personResult.bestEmail);
                        }}
                        className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-cyan-900 bg-cyan-50 border border-cyan-200 hover:bg-cyan-100 rounded transition-colors"
                      >
                        {lang === 'ar' ? 'تقرير السيرفر' : 'Inspect'}
                      </button>
                    </div>
                  </div>

                  {(personResult.directPhone || personResult.emailSignature) && (
                    <div className="space-y-2 pt-1">
                      {personResult.directPhone && (
                        <div className="flex items-center gap-2 text-xs">
                          <Phone className="w-3.5 h-3.5 text-cyan-800 shrink-0" />
                          <a
                            href={`tel:${personResult.directPhone.replace(/[^+\d]/g, '')}`}
                            className="font-mono font-semibold text-cyan-900 hover:underline tabular-nums"
                            dir="ltr"
                          >
                            {personResult.directPhone}
                          </a>
                        </div>
                      )}
                      {personResult.emailSignature && (
                        <div className="space-y-1">
                          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600">
                            <FileText className="w-3.5 h-3.5 text-cyan-800" />
                            <span>
                              {lang === 'ar' ? 'التوقيع المستخرج:' : 'Extracted Signature:'}
                            </span>
                          </div>
                          <pre
                            className="text-xs font-mono text-slate-700 bg-white border border-slate-200 rounded p-2.5 whitespace-pre-wrap break-words"
                            dir="ltr"
                          >
                            {personResult.emailSignature}
                          </pre>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {personResult.candidates.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-700">
                    {lang === 'ar'
                      ? 'جميع الصيغ المختبرة عبر DNS MX و SMTP:'
                      : 'All Tested Pattern Permutations:'}
                  </div>
                  <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
                    {personResult.candidates.map((cand) => (
                      <div
                        key={cand.email}
                        className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs hover:bg-slate-50"
                      >
                        <span className="font-mono font-medium text-slate-900 break-all" dir="ltr">
                          {cand.email}
                        </span>
                        <div className="flex items-center gap-3">
                          <VerificationStatus
                            verdict={cand.verdict}
                            confidenceScore={cand.confidenceScore}
                            hasEmail
                            lang={lang}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedExtra({ name: personResult.fullName });
                              setSelectedVerification(cand);
                            }}
                            className="text-cyan-800 hover:underline font-medium"
                          >
                            {lang === 'ar' ? 'فحص' : 'Inspect'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {personResult.webSources.length > 0 && (
                <div className="pt-2 border-t border-slate-200 text-xs">
                  <span className="font-semibold text-slate-700 block mb-1.5">
                    {lang === 'ar' ? 'مصادر البحث المرجعية:' : 'Reference Sources:'}
                  </span>
                  <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                    {personResult.webSources.map((s) => (
                      <a
                        key={s.url}
                        href={s.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-cyan-800 hover:underline truncate max-w-xs"
                      >
                        {s.title}
                      </a>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Bulk Verifier Results */}
      {mode === 'bulk' && results.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-200">
            <div className="flex items-center gap-3 text-sm">
              <span className="font-semibold text-slate-900">
                {lang === 'ar' ? 'نتائج الفحص الواقعي' : 'Verification Results'}
              </span>
              <span className="text-slate-400">·</span>
              <span className="text-xs text-slate-600 tabular-nums">
                {results.length} {lang === 'ar' ? 'إيميل' : 'checked'}
              </span>
            </div>

            <button
              type="button"
              onClick={() => exportVerificationBatchCsv(results)}
              className="min-h-[40px] sm:min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{lang === 'ar' ? 'تصدير CSV' : 'Export CSV'}</span>
            </button>
          </div>

          {/* Mobile Card List */}
          <div className={isMobile ? 'divide-y divide-slate-200' : 'md:hidden divide-y divide-slate-200'}>
            {results.map((item) => (
              <div key={item.email} className="p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="font-mono text-xs font-semibold text-slate-900 break-all" dir="ltr">
                    {item.email}
                  </div>
                  <VerificationStatus
                    verdict={item.verdict}
                    confidenceScore={item.confidenceScore}
                    hasEmail
                    lang={lang}
                  />
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 border border-slate-200 rounded-md p-2.5">
                  <div>
                    <div className="text-[11px] text-slate-500">
                      {lang === 'ar' ? 'مزود البريد (MX)' : 'Mail Provider'}
                    </div>
                    <div className="font-medium text-slate-800 truncate mt-0.5">
                      {item.hasMxRecords
                        ? item.mailProvider
                        : lang === 'ar'
                          ? 'لا يوجد MX'
                          : 'No MX'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">SPF / DMARC</div>
                    <div className="font-mono text-slate-800 tabular-nums mt-0.5">
                      {item.hasSpf ? 'SPF ✓' : 'SPF —'} · {item.hasDmarc ? 'DMARC ✓' : 'DMARC —'}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <div className="text-xs">
                    {item.citedInWebSearch ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{lang === 'ar' ? 'منشور علناً' : 'Cited'}</span>
                      </span>
                    ) : (
                      <span className="text-slate-400">
                        {lang === 'ar' ? 'غير مرصود بالويب' : 'Not cited'}
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setSelectedExtra({});
                      setSelectedVerification(item);
                    }}
                    className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-cyan-900 bg-cyan-50 border border-cyan-200 hover:bg-cyan-100 rounded-md transition-colors whitespace-nowrap"
                  >
                    {lang === 'ar' ? 'تقرير السيرفر' : 'Inspect'}
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Desktop Table */}
          <div className={isMobile ? 'hidden' : 'hidden md:block overflow-x-auto'}>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600 text-start">
                  <th className="py-3 px-4 text-start">{lang === 'ar' ? 'البريد الإلكتروني' : 'Email'}</th>
                  <th className="py-3 px-4 text-start">{lang === 'ar' ? 'الحالة النهائية' : 'Verdict'}</th>
                  <th className="py-3 px-4 text-start">{lang === 'ar' ? 'مزود البريد (MX)' : 'Mail Provider'}</th>
                  <th className="py-3 px-4 text-start">SPF / DMARC</th>
                  <th className="py-3 px-4 text-start">{lang === 'ar' ? 'الظهور العلني' : 'Web Presence'}</th>
                  <th className="py-3 px-4 text-end">{lang === 'ar' ? 'التفاصيل' : 'Details'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {results.map((item) => (
                  <tr key={item.email} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-4 font-mono text-xs text-slate-900" dir="ltr">
                      {item.email}
                    </td>
                    <td className="py-3 px-4">
                      <VerificationStatus
                        verdict={item.verdict}
                        confidenceScore={item.confidenceScore}
                        hasEmail
                        lang={lang}
                      />
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700">
                      {item.hasMxRecords ? item.mailProvider : (lang === 'ar' ? 'لا يوجد MX' : 'No MX')}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums">
                      {item.hasSpf ? 'SPF ✓' : 'SPF —'} · {item.hasDmarc ? 'DMARC ✓' : 'DMARC —'}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700">
                      {item.citedInWebSearch ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{lang === 'ar' ? 'منشور علناً' : 'Cited'}</span>
                        </span>
                      ) : (
                        <span className="text-slate-400">
                          {lang === 'ar' ? 'غير مرصود بالويب' : 'Not cited'}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-end">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedExtra({});
                          setSelectedVerification(item);
                        }}
                        className="text-xs font-medium text-cyan-800 hover:text-cyan-950 underline underline-offset-4 whitespace-nowrap"
                      >
                        {lang === 'ar' ? 'تقرير السيرفر' : 'Inspect'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {webSources.length > 0 && (
            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50">
              <p className="text-xs font-semibold text-slate-700 mb-2">
                {lang === 'ar' ? 'مصادر البحث المرجعية:' : 'Search Citation Sources:'}
              </p>
              <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
                {webSources.map((s) => (
                  <a
                    key={s.url}
                    href={s.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-cyan-800 hover:underline truncate max-w-xs"
                  >
                    {s.title}
                  </a>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <VerificationDetailModal
        verification={selectedVerification}
        contactName={selectedExtra.name}
        phone={selectedExtra.phone}
        directPhone={selectedExtra.directPhone}
        emailSignature={selectedExtra.emailSignature}
        sourceUrl={selectedExtra.sourceUrl}
        lang={lang}
        isMobile={isMobile}
        contained={contained}
        onClose={() => setSelectedVerification(null)}
      />
    </div>
  );
}

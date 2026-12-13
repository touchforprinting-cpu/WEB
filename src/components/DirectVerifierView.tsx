import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  Phone,
  SearchCheck,
  ShieldAlert,
  Upload,
  UserSearch,
} from 'lucide-react';
import { useRef, useState } from 'react';
import type {
  EmailVerificationResult,
  GroundingSource,
  PersonFinderResponse,
} from '../types/maritime';
import { exportVerificationBatchCsv } from '../utils/csvExport';
import { VerificationDetailModal } from './ContactDetailModal';
import { VerificationStatus } from './VerificationBadge';

interface DirectVerifierViewProps {
  lang: 'ar' | 'en';
  isMobile?: boolean;
  contained?: boolean;
}

type VerifierMode = 'bulk' | 'person';

export function DirectVerifierView({
  lang,
  isMobile = false,
  contained = false,
}: DirectVerifierViewProps) {
  const [mode, setMode] = useState<VerifierMode>('person');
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
    emailSignature?: string | null;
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
                ? 'باحث ومدقق الإيميلات المهنية (أسلوب GetProspect و Seamless)'
                : 'Corporate Email Finder & Deliverability Verifier'}
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 mt-1 max-w-2xl leading-relaxed">
              {lang === 'ar'
                ? 'ابحث عن بريد أي مدير أو مسؤول بالاسم والشركة مع كشف نمط الدومين والتوقيع والهاتف تلقائياً، أو افحص قوائم الإيميلات عبر MX وSMTP وCatch-All.'
                : 'Find any executive email by Name + Company/Domain with automatic pattern detection and signature capture, or bulk-verify lists via DNS MX, SMTP, and Catch-All detection.'}
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md max-w-full overflow-x-auto no-scrollbar shrink-0">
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
              <span>{lang === 'ar' ? 'بحث بالاسم والشركة' : 'Person Email Finder'}</span>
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
              <span>{lang === 'ar' ? 'فحص قائمة إيميلات' : 'Bulk Email Verifier'}</span>
            </button>
          </div>
        </div>

        {mode === 'person' ? (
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
        ) : (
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
        emailSignature={selectedExtra.emailSignature}
        lang={lang}
        isMobile={isMobile}
        contained={contained}
        onClose={() => setSelectedVerification(null)}
      />
    </div>
  );
}

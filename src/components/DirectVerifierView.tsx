import {
  CheckCircle2,
  Download,
  Loader2,
  SearchCheck,
  ShieldAlert,
} from 'lucide-react';
import { useState } from 'react';
import type { EmailVerificationResult, GroundingSource } from '../types/maritime';
import { exportVerificationBatchCsv } from '../utils/csvExport';
import { VerificationDetailModal } from './ContactDetailModal';
import { VerificationStatus } from './VerificationBadge';

interface DirectVerifierViewProps {
  lang: 'ar' | 'en';
  isMobile?: boolean;
  contained?: boolean;
}

export function DirectVerifierView({
  lang,
  isMobile = false,
  contained = false,
}: DirectVerifierViewProps) {
  const [rawEmails, setRawEmails] = useState('');
  const [targetDomain, setTargetDomain] = useState('');
  const [includeWebCheck, setIncludeWebCheck] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<EmailVerificationResult[]>([]);
  const [webSources, setWebSources] = useState<GroundingSource[]>([]);
  const [selectedVerification, setSelectedVerification] =
    useState<EmailVerificationResult | null>(null);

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

  const loadSampleBatch = () => {
    setRawEmails(
      'chartering@oldendorff.com\ninfo@bahri.sa\nsales@maersk.com\ninvalid-test@nonexistent-maritime-domain-998.com'
    );
    setTargetDomain('oldendorff.com');
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-4 sm:pb-5 border-b border-slate-200">
          <div>
            <h2 className="text-lg sm:text-xl font-semibold text-slate-900">
              {lang === 'ar'
                ? 'مدقق الإيميلات البحرية الفوري'
                : 'Direct Maritime Email Verifier'}
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 mt-1 max-w-2xl leading-relaxed">
              {lang === 'ar'
                ? 'الصق أي قائمة إيميلات لفحصها تقنياً عبر سجلات DNS MX وSPF وDMARC وبروتوكول SMTP، مع التحقق من وجودها العلني عبر محرك البحث.'
                : 'Paste any list of email addresses to validate RFC syntax, DNS MX/SPF/DMARC, live SMTP mail servers, and public web citations.'}
            </p>
          </div>
          <button
            type="button"
            onClick={loadSampleBatch}
            className="min-h-[44px] sm:min-h-[36px] px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            {lang === 'ar' ? 'تعبئة أمثلة للفحص' : 'Load sample emails'}
          </button>
        </div>

        <form onSubmit={handleVerify} className="pt-4 sm:pt-5 space-y-4">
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
                    ? 'التحقق من الظهور العلني للبريد عبر محرك بحث الذكاء الاصطناعي'
                    : 'Verify public web presence via AI search grounding'}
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
      </div>

      {results.length > 0 && (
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
                  <VerificationStatus verdict={item.verdict} hasEmail lang={lang} />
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
                    onClick={() => setSelectedVerification(item)}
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
                      <VerificationStatus verdict={item.verdict} hasEmail lang={lang} />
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
                        onClick={() => setSelectedVerification(item)}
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
        lang={lang}
        isMobile={isMobile}
        contained={contained}
        onClose={() => setSelectedVerification(null)}
      />
    </div>
  );
}

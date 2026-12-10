import { Anchor, ArrowUpLeft, Building2, Download, Search, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { MaritimeSearchResponse, SavedDirectoryEntry } from '../types/maritime';
import { exportMaritimeResultCsv } from '../utils/csvExport';

interface SavedDirectoryViewProps {
  entries: SavedDirectoryEntry[];
  lang: 'ar' | 'en';
  isMobile?: boolean;
  onOpenEntry: (result: MaritimeSearchResponse) => void;
  onDeleteEntry: (id: string) => void;
  onGoSearch: () => void;
}

export function SavedDirectoryView({
  entries,
  lang,
  isMobile = false,
  onOpenEntry,
  onDeleteEntry,
  onGoSearch,
}: SavedDirectoryViewProps) {
  const [filter, setFilter] = useState('');

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((entry) => {
      const r = entry.result;
      return (
        r.company.companyName.toLowerCase().includes(q) ||
        (r.vessel?.vesselName ?? '').toLowerCase().includes(q) ||
        (r.company.officialDomain ?? '').toLowerCase().includes(q) ||
        r.contacts.some((c) => (c.email ?? '').toLowerCase().includes(q))
      );
    });
  }, [entries, filter]);

  if (entries.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 sm:p-12 text-center space-y-4">
        <div className="w-11 h-11 mx-auto rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-500">
          <Building2 className="w-5 h-5" />
        </div>
        <div className="space-y-1 max-w-md mx-auto">
          <h3 className="text-base font-semibold text-slate-900">
            {lang === 'ar' ? 'السجل البحري المحفوظ فارغ حالياً' : 'Saved directory is empty'}
          </h3>
          <p className="text-sm text-slate-600">
            {lang === 'ar'
              ? 'ابحث عن أي سفينة أو شركة ملاحة بحرية ثم اضغط "حفظ في السجل" للاحتفاظ ببياناتها وإيميلاتها الموثقة هنا.'
              : 'Search for any vessel or shipping company and save verified contacts to build your private maritime directory.'}
          </p>
        </div>
        <button
          type="button"
          onClick={onGoSearch}
          className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-cyan-900 hover:bg-cyan-950 rounded-md transition-colors"
        >
          <Search className="w-4 h-4" />
          <span>{lang === 'ar' ? 'ابدأ البحث البحري' : 'Start Maritime Search'}</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 sm:gap-4 bg-white border border-slate-200 rounded-lg px-4 sm:px-5 py-4">
        <div>
          <h2 className="text-base sm:text-lg font-semibold text-slate-900">
            {lang === 'ar' ? 'السجل البحري الخاص المحفوظ' : 'Saved Maritime Directory'}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
            {entries.length} {lang === 'ar' ? 'شركة وسفينة محفوظة' : 'saved records'}
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={
              lang === 'ar' ? 'تصفية بالاسم أو النطاق أو الإيميل...' : 'Filter by name, domain, email...'
            }
            className="w-full min-h-[44px] sm:min-h-[38px] ps-9 pe-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:border-cyan-800"
          />
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {/* Mobile Card View */}
        <div className={isMobile ? 'divide-y divide-slate-200' : 'md:hidden divide-y divide-slate-200'}>
          {filtered.map((entry) => {
            const { result } = entry;
            const verifiedCount = result.contacts.filter(
              (c) =>
                c.verification?.verdict === 'verified_real' ||
                c.verification?.verdict === 'domain_active_cited'
            ).length;
            return (
              <div key={entry.id} className="p-4 space-y-3">
                <div className="flex items-start gap-2.5">
                  {result.vessel ? (
                    <Anchor className="w-4 h-4 text-cyan-800 shrink-0 mt-0.5" />
                  ) : (
                    <Building2 className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-sm text-slate-900 leading-snug">
                      {result.vessel ? `${result.vessel.vesselName} — ` : ''}
                      {result.company.companyName}
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      {result.company.headquarters || result.company.country || 'Maritime Entity'}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
                  <span className="font-mono text-slate-700 truncate" dir="ltr">
                    {result.company.officialDomain || '—'}
                  </span>
                  <span className="tabular-nums text-slate-600 shrink-0">
                    <strong className="text-emerald-700">{verifiedCount}</strong> / {result.contacts.length}{' '}
                    {lang === 'ar' ? 'موثق' : 'verified'}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <span className="text-[11px] text-slate-500 tabular-nums">
                    {new Date(entry.savedAt).toLocaleDateString(
                      lang === 'ar' ? 'ar-EG' : 'en-US'
                    )}
                  </span>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenEntry(result)}
                      className="min-h-[42px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-cyan-900 bg-cyan-50 border border-cyan-200 hover:bg-cyan-100 rounded-md transition-colors whitespace-nowrap"
                    >
                      <ArrowUpLeft className="w-3.5 h-3.5" />
                      <span>{lang === 'ar' ? 'فتح الملف' : 'Open'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => exportMaritimeResultCsv(result)}
                      className="min-w-[42px] min-h-[42px] inline-flex items-center justify-center text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
                      title="CSV"
                      aria-label="Export CSV"
                    >
                      <Download className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteEntry(entry.id)}
                      className="min-w-[42px] min-h-[42px] inline-flex items-center justify-center text-slate-500 hover:text-red-700 bg-slate-100 hover:bg-red-50 rounded-md transition-colors"
                      title={lang === 'ar' ? 'حذف' : 'Delete'}
                      aria-label={lang === 'ar' ? 'حذف' : 'Delete'}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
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
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600 text-start">
                <th className="py-3 px-4 text-start">{lang === 'ar' ? 'الشركة / السفينة' : 'Entity'}</th>
                <th className="py-3 px-4 text-start">{lang === 'ar' ? 'النطاق الرسمي' : 'Domain'}</th>
                <th className="py-3 px-4 text-start">{lang === 'ar' ? 'الإيميلات الموثقة' : 'Verified Emails'}</th>
                <th className="py-3 px-4 text-start">{lang === 'ar' ? 'تاريخ الحفظ' : 'Saved Date'}</th>
                <th className="py-3 px-4 text-end">{lang === 'ar' ? 'إجراءات' : 'Actions'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filtered.map((entry) => {
                const { result } = entry;
                const verifiedCount = result.contacts.filter(
                  (c) =>
                    c.verification?.verdict === 'verified_real' ||
                    c.verification?.verdict === 'domain_active_cited'
                ).length;
                return (
                  <tr key={entry.id} className="hover:bg-slate-50 transition-colors">
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-2.5">
                        {result.vessel ? (
                          <Anchor className="w-4 h-4 text-cyan-800 shrink-0" />
                        ) : (
                          <Building2 className="w-4 h-4 text-slate-600 shrink-0" />
                        )}
                        <div>
                          <div className="font-semibold text-slate-900">
                            {result.vessel ? `${result.vessel.vesselName} — ` : ''}
                            {result.company.companyName}
                          </div>
                          <div className="text-xs text-slate-500">
                            {result.company.headquarters || result.company.country || 'Maritime Entity'}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700" dir="ltr">
                      {result.company.officialDomain || '—'}
                    </td>
                    <td className="py-3.5 px-4 text-xs tabular-nums text-slate-700">
                      <span className="font-semibold text-emerald-700">{verifiedCount}</span>
                      {' / '}
                      <span>{result.contacts.length}</span>{' '}
                      <span className="text-slate-500">
                        {lang === 'ar' ? 'جهة اتصال' : 'contacts'}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-500 tabular-nums">
                      {new Date(entry.savedAt).toLocaleDateString(
                        lang === 'ar' ? 'ar-EG' : 'en-US'
                      )}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenEntry(result)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-cyan-900 bg-slate-100 hover:bg-slate-200 rounded transition-colors whitespace-nowrap"
                        >
                          <ArrowUpLeft className="w-3.5 h-3.5" />
                          <span>{lang === 'ar' ? 'فتح' : 'Open'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => exportMaritimeResultCsv(result)}
                          className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded transition-colors"
                          title="CSV"
                        >
                          <Download className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteEntry(entry.id)}
                          className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded transition-colors"
                          title={lang === 'ar' ? 'حذف' : 'Delete'}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

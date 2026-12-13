import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileText,
  Phone,
  Server,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { useState } from 'react';
import type { EmailVerificationResult } from '../types/maritime';
import { VerificationStatus } from './VerificationBadge';

interface VerificationDetailModalProps {
  verification: EmailVerificationResult | null;
  contactName?: string;
  phone?: string | null;
  directPhone?: string | null;
  emailSignature?: string | null;
  sourceUrl?: string | null;
  lang: 'ar' | 'en';
  isMobile?: boolean;
  contained?: boolean;
  onClose: () => void;
}

export function VerificationDetailModal({
  verification,
  contactName,
  phone,
  directPhone,
  emailSignature,
  sourceUrl,
  lang,
  isMobile = false,
  contained = false,
  onClose,
}: VerificationDetailModalProps) {
  const [copiedSig, setCopiedSig] = useState(false);
  if (!verification) return null;

  const smtpLabels: Record<string, { ar: string; en: string }> = {
    accepted: { ar: 'مقبول فعلياً (SMTP 250 OK)', en: 'Accepted (SMTP 250 OK)' },
    rejected: { ar: 'مرفوض من السيرفر (550)', en: 'Rejected by Server (550)' },
    catch_all: { ar: 'نطاق Catch-All (يقبل كل الأسماء)', en: 'Catch-All Mail Server' },
    port_blocked: {
      ar: 'منفذ 25 مقيد شبكياً (اعتماد الفحص على MX + SPF + المصادر الحية)',
      en: 'Port 25 restricted by cloud host (relied on MX + SPF + live citations)',
    },
    timeout: { ar: 'انتهت مهلة الاتصال بالخادم', en: 'SMTP connection timed out' },
    not_checked: { ar: 'لم يُفحص', en: 'Not checked' },
  };

  const smtpText =
    smtpLabels[verification.smtpStatus]?.[lang] ?? verification.smtpMessage;
  const displayPhone = directPhone || phone;

  const handleCopySignature = async () => {
    if (!emailSignature) return;
    try {
      await navigator.clipboard.writeText(emailSignature);
      setCopiedSig(true);
      setTimeout(() => setCopiedSig(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div
      className={`${contained ? 'absolute' : 'fixed'} inset-0 z-50 flex ${
        isMobile ? 'items-end justify-center p-0' : 'items-end sm:items-center justify-center p-0 sm:p-4'
      } bg-slate-950/55`}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className={`w-full max-w-xl bg-white border border-slate-200 ${
          isMobile ? 'rounded-t-2xl' : 'rounded-t-2xl sm:rounded-lg'
        } shadow-xl overflow-hidden pb-safe`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className={`${isMobile ? 'flex' : 'flex sm:hidden'} pt-2.5 pb-1 justify-center bg-slate-50`}>
          <span className="w-10 h-1 rounded-full bg-slate-300" aria-hidden="true" />
        </div>
        <div className="flex items-center justify-between px-4 sm:px-6 py-3 sm:py-4 border-b border-slate-200 bg-slate-50">
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-semibold text-slate-900 truncate">
              {lang === 'ar'
                ? 'تقرير التحقق والتوقيع المباشر'
                : 'Email Verification & Signature Report'}
            </h3>
            {contactName && (
              <p className="text-xs text-slate-500 mt-0.5 truncate">{contactName}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] -me-2 inline-flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 rounded-md transition-colors shrink-0"
            aria-label={lang === 'ar' ? 'إغلاق' : 'Close'}
          >
            <X className="w-5 h-5 sm:w-4 sm:h-4" />
          </button>
        </div>

        <div className="p-4 sm:p-6 space-y-4 sm:space-y-5 max-h-[82vh] sm:max-h-[80vh] overflow-y-auto">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
            <div className="font-mono text-xs sm:text-sm font-semibold text-slate-900 break-all" dir="ltr">
              {verification.email}
            </div>
            <VerificationStatus
              verdict={verification.verdict}
              confidenceScore={verification.confidenceScore}
              hasEmail
              lang={lang}
            />
          </div>

          {typeof verification.confidenceScore === 'number' && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-600">
                  {lang === 'ar' ? 'درجة الثقة والمطابقة الميدانية' : 'Confidence & Deliverability Score'}
                </span>
                <span className="font-mono font-bold text-slate-900 tabular-nums" dir="ltr">
                  {verification.confidenceScore}%
                </span>
              </div>
              <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${
                    verification.confidenceScore >= 85
                      ? 'bg-emerald-600'
                      : verification.confidenceScore >= 65
                        ? 'bg-sky-600'
                        : 'bg-amber-500'
                  }`}
                  style={{ width: `${Math.max(4, Math.min(100, verification.confidenceScore))}%` }}
                />
              </div>
            </div>
          )}

          <p className="text-sm text-slate-700 leading-relaxed">
            {lang === 'ar' ? verification.checksSummaryAr : verification.checksSummaryEn}
          </p>

          {(displayPhone || emailSignature) && (
            <div className="border border-cyan-200 bg-cyan-50/40 rounded-md p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-cyan-950">
                  <FileText className="w-4 h-4 text-cyan-800 shrink-0" />
                  <span>
                    {lang === 'ar'
                      ? 'توقيع المراسل والاتصال المباشر المستخرج'
                      : 'Extracted Email Signature & Direct Contact'}
                  </span>
                </div>
                {emailSignature && (
                  <button
                    type="button"
                    onClick={handleCopySignature}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-cyan-900 bg-white border border-cyan-200 hover:bg-cyan-50 rounded transition-colors shrink-0"
                  >
                    {copiedSig ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-600" />
                        <span>{lang === 'ar' ? 'تم النسخ' : 'Copied'}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>{lang === 'ar' ? 'نسخ التوقيع' : 'Copy'}</span>
                      </>
                    )}
                  </button>
                )}
              </div>

              {displayPhone && (
                <div className="flex items-center gap-2 text-xs">
                  <Phone className="w-3.5 h-3.5 text-cyan-800 shrink-0" />
                  <span className="text-slate-600">
                    {directPhone
                      ? lang === 'ar'
                        ? 'هاتف مباشر:'
                        : 'Direct Phone:'
                      : lang === 'ar'
                        ? 'الهاتف:'
                        : 'Phone:'}
                  </span>
                  <a
                    href={`tel:${displayPhone.replace(/[^+\d]/g, '')}`}
                    className="font-mono font-semibold text-cyan-900 hover:underline tabular-nums"
                    dir="ltr"
                  >
                    {displayPhone}
                  </a>
                </div>
              )}

              {emailSignature && (
                <pre
                  className="text-xs font-mono text-slate-800 bg-white border border-slate-200 rounded p-3 whitespace-pre-wrap break-words leading-relaxed"
                  dir="ltr"
                >
                  {emailSignature}
                </pre>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <CheckRow
              label={lang === 'ar' ? 'صيغة البريد (RFC)' : 'RFC Syntax'}
              ok={verification.syntaxValid}
              value={verification.syntaxValid ? (lang === 'ar' ? 'سليمة' : 'Valid') : (lang === 'ar' ? 'خاطئة' : 'Invalid')}
            />
            <CheckRow
              label={lang === 'ar' ? 'سجلات البريد (MX)' : 'MX Records'}
              ok={verification.hasMxRecords}
              value={verification.hasMxRecords ? verification.mailProvider : (lang === 'ar' ? 'غير موجودة' : 'None')}
            />
            <CheckRow
              label={lang === 'ar' ? 'سجل الحماية SPF' : 'SPF Policy'}
              ok={verification.hasSpf}
              value={verification.hasSpf ? (lang === 'ar' ? 'مُفعّل' : 'Configured') : (lang === 'ar' ? 'غير موجود' : 'Missing')}
            />
            <CheckRow
              label={lang === 'ar' ? 'سجل DMARC' : 'DMARC Policy'}
              ok={verification.hasDmarc}
              value={verification.hasDmarc ? (lang === 'ar' ? 'مُفعّل' : 'Configured') : (lang === 'ar' ? 'غير موجود' : 'Missing')}
            />
            <CheckRow
              label={lang === 'ar' ? 'منشور على الموقع الرسمي' : 'On Official Website'}
              ok={verification.foundOnOfficialSite}
              value={verification.foundOnOfficialSite ? (lang === 'ar' ? 'نعم (مطابق HTML)' : 'Yes (Direct HTML)') : (lang === 'ar' ? 'غير مرصود بالموقع' : 'Not matched on site')}
            />
            <CheckRow
              label={lang === 'ar' ? 'مذكور في نتائج البحث' : 'Cited in Search'}
              ok={verification.citedInWebSearch}
              value={verification.citedInWebSearch ? (lang === 'ar' ? 'مؤكد بالبحث الحي' : 'Cited online') : (lang === 'ar' ? 'غير مذكور' : 'Not cited')}
            />
            <CheckRow
              label={lang === 'ar' ? 'تطابق النطاق المؤسسي' : 'Corporate Domain Match'}
              ok={verification.matchesTargetDomain && !verification.isFreeProvider}
              value={
                verification.isFreeProvider
                  ? (lang === 'ar' ? 'بريد مجاني عام' : 'Free webmail')
                  : verification.matchesTargetDomain
                    ? (lang === 'ar' ? 'مطابق للشركة' : 'Matches company')
                    : verification.domain
              }
            />
            <CheckRow
              label={lang === 'ar' ? 'نوع الحساب' : 'Mailbox Type'}
              ok={!verification.isDisposable}
              value={
                verification.isDisposable
                  ? (lang === 'ar' ? 'بريد مؤقت' : 'Disposable')
                  : verification.isRoleBased
                    ? (lang === 'ar' ? 'بريد قسم رسمي' : 'Department / Role')
                    : (lang === 'ar' ? 'بريد شخصي / موظف' : 'Personal / Named')
              }
            />
          </div>

          <div className="border-t border-slate-200 pt-4 space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
              <ShieldCheck className="w-4 h-4 text-cyan-800" />
              <span>{lang === 'ar' ? 'فحص خادم الاستقبال (SMTP Probe)' : 'SMTP Server Probe'}</span>
            </div>
            <p className="text-xs text-slate-600">{smtpText}</p>
          </div>

          {verification.mxRecords.length > 0 && (
            <div className="border-t border-slate-200 pt-4 space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                <Server className="w-4 h-4 text-cyan-800" />
                <span>{lang === 'ar' ? 'خوادم البريد المستلمة (DNS MX)' : 'Resolved DNS MX Hosts'}</span>
              </div>
              <div className="space-y-1 font-mono text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded p-3" dir="ltr">
                {verification.mxRecords.slice(0, 5).map((mx) => (
                  <div key={`${mx.priority}-${mx.exchange}`} className="flex justify-between gap-4">
                    <span className="truncate">{mx.exchange}</span>
                    <span className="text-slate-400 shrink-0">PRI {mx.priority}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {sourceUrl && (
            <div className="border-t border-slate-200 pt-4">
              <a
                href={sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-cyan-800 hover:text-cyan-950 underline underline-offset-4"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{lang === 'ar' ? 'فتح المصدر الأصلي للتحقق' : 'Open original citation source'}</span>
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function CheckRow({
  label,
  ok,
  value,
}: {
  label: string;
  ok: boolean;
  value: string;
}) {
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 border border-slate-200 rounded">
      <span className="text-slate-600">{label}</span>
      <span className="inline-flex items-center gap-1 font-medium text-slate-900 text-end">
        {ok ? (
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
        ) : (
          <XCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        )}
        <span className="truncate max-w-[150px]">{value}</span>
      </span>
    </div>
  );
}

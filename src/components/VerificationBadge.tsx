import {
  AlertTriangle,
  CheckCircle2,
  Globe,
  HelpCircle,
  XCircle,
} from 'lucide-react';
import type { VerificationVerdict } from '../types/maritime';

interface VerificationStatusProps {
  verdict?: VerificationVerdict | null;
  hasEmail: boolean;
  confidenceScore?: number;
  lang: 'ar' | 'en';
}

export function VerificationStatus({
  verdict,
  hasEmail,
  confidenceScore,
  lang,
}: VerificationStatusProps) {
  const scoreSuffix =
    typeof confidenceScore === 'number' ? (
      <span className="font-mono text-[11px] tabular-nums opacity-80" dir="ltr">
        · {confidenceScore}%
      </span>
    ) : null;

  if (!hasEmail) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 whitespace-nowrap">
        <HelpCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        <span>{lang === 'ar' ? 'لا يوجد بريد منشور علناً' : 'No public email'}</span>
      </span>
    );
  }

  switch (verdict) {
    case 'verified_real':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{lang === 'ar' ? 'موثق وحقيقي' : 'Verified Real'}</span>
          {scoreSuffix}
        </span>
      );
    case 'domain_active_cited':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-700 whitespace-nowrap">
          <Globe className="w-4 h-4 text-sky-600 shrink-0" />
          <span>{lang === 'ar' ? 'نطاق نشط ومذكور علناً' : 'Active & Cited'}</span>
          {scoreSuffix}
        </span>
      );
    case 'pattern_unverified':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>{lang === 'ar' ? 'صيغة قياسية · خادم البريد نشط' : 'Pattern · Active MX'}</span>
          {scoreSuffix}
        </span>
      );
    case 'invalid':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 whitespace-nowrap">
          <XCircle className="w-4 h-4 text-red-600 shrink-0" />
          <span>{lang === 'ar' ? 'غير صالح أو لا يستقبل' : 'Invalid / Bounced'}</span>
          {scoreSuffix}
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap">
          <HelpCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span>{lang === 'ar' ? 'قيد المراجعة' : 'Pending'}</span>
        </span>
      );
  }
}

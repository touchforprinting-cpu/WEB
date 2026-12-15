import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import {
  ArrowUpLeft,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  LogIn,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  BOOTSTRAP_OWNER_EMAILS,
  db,
  emailToDocId,
  handleFirestoreError,
  OperationType,
  sanitizeDocId,
  signInWithGoogle,
  stripUndefined,
} from '../firebase';
import type {
  EmailVerificationResult,
  MaritimeContact,
  MaritimeSearchResponse,
  SavedDirectoryEntry,
} from '../types/maritime';

export interface SiteSettingsConfig {
  siteNameAr: string;
  siteNameEn: string;
  heroTitleAr: string;
  heroTitleEn: string;
  heroSubtitleAr: string;
  heroSubtitleEn: string;
  presetQueries: string[];
}

export interface AdminMemberRecord {
  id: string;
  email: string;
  role: 'owner' | 'admin';
  displayName?: string;
}

interface OwnerControlCenterProps {
  lang: 'ar' | 'en';
  user: User | null;
  userRole: 'owner' | 'admin' | 'viewer';
  settings: SiteSettingsConfig;
  entries: SavedDirectoryEntry[];
  onSettingsUpdated: (next: SiteSettingsConfig) => void;
  onEntrySaved: () => void;
  onOpenEntry: (result: MaritimeSearchResponse) => void;
  onDeleteEntry: (id: string) => void;
}

export function OwnerControlCenter({
  lang,
  user,
  userRole,
  settings,
  entries,
  onSettingsUpdated,
  onEntrySaved,
  onOpenEntry,
  onDeleteEntry,
}: OwnerControlCenterProps) {
  const [formSettings, setFormSettings] = useState<SiteSettingsConfig>(settings);
  const [newPreset, setNewPreset] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsSavedMsg, setSettingsSavedMsg] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const [admins, setAdmins] = useState<AdminMemberRecord[]>([]);
  const [loadingAdmins, setLoadingAdmins] = useState(false);
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminName, setNewAdminName] = useState('');
  const [newAdminRole, setNewAdminRole] = useState<'owner' | 'admin'>('owner');
  const [adminActionLoading, setAdminActionLoading] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);

  // Manual Company / Procurement Contact Builder
  const [customCompany, setCustomCompany] = useState('');
  const [customDomain, setCustomDomain] = useState('');
  const [customVessel, setCustomVessel] = useState('');
  const [customImo, setCustomImo] = useState('');
  const [customContactName, setCustomContactName] = useState('');
  const [customContactRole, setCustomContactRole] = useState('');
  const [customContactDept, setCustomContactDept] =
    useState<MaritimeContact['department']>('procurement');
  const [customContactEmail, setCustomContactEmail] = useState('');
  const [savingEntry, setSavingEntry] = useState(false);
  const [entryFeedback, setEntryFeedback] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    setFormSettings(settings);
  }, [settings]);

  const loadAdmins = async () => {
    if (!user || (userRole !== 'owner' && userRole !== 'admin')) return;
    setLoadingAdmins(true);
    try {
      const snap = await getDocs(queryLimitAdmins());
      const rows: AdminMemberRecord[] = snap.docs.map((d) => {
        const data = d.data() as {
          email?: string;
          role?: 'owner' | 'admin';
          displayName?: string;
        };
        return {
          id: d.id,
          email: data.email || d.id,
          role: data.role === 'owner' ? 'owner' : 'admin',
          displayName: data.displayName,
        };
      });
      setAdmins(rows);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'admins');
    } finally {
      setLoadingAdmins(false);
    }
  };

  function queryLimitAdmins() {
    return query(collection(db, 'admins'), limit(50));
  }

  useEffect(() => {
    if (user && (userRole === 'owner' || userRole === 'admin')) {
      loadAdmins();
    }
  }, [user, userRole]);

  const handleSignIn = async () => {
    try {
      await signInWithGoogle();
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : 'Sign-in failed');
    }
  };

  if (!user) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-5 sm:p-10 max-w-xl mx-auto text-center space-y-5">
        <div className="w-12 h-12 mx-auto rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center text-cyan-900">
          <ShieldCheck className="w-6 h-6" />
        </div>
        <div className="space-y-2">
          <p className="text-xs font-semibold text-cyan-800">
            {lang === 'ar'
              ? 'إدارة خاصة · شركة ليوبارد مارين'
              : 'Private Supervision · Leopard Marine'}
          </p>
          <h2 className="text-lg sm:text-xl font-bold text-slate-900">
            {lang === 'ar' ? 'بوابة تحكم المالك والمشرفين' : 'Owner & Admin Control Center'}
          </h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            {lang === 'ar'
              ? 'سجّل الدخول بحساب جوجل المصرّح له للوصول إلى كافة صلاحيات المالك: تعديل إعدادات الموقع، إدارة الصلاحيات، وإضافة وتعديل بيانات الشركات والإيميلات.'
              : 'Sign in with your authorized Google account to manage site configuration, access roles, and custom maritime directory entries.'}
          </p>
        </div>
        <button
          type="button"
          onClick={handleSignIn}
          className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-cyan-900 hover:bg-cyan-950 rounded-md transition-colors"
        >
          <LogIn className="w-4 h-4" />
          <span>{lang === 'ar' ? 'تسجيل الدخول بحساب Google' : 'Sign in with Google'}</span>
        </button>
        {settingsError && (
          <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2">
            {settingsError}
          </p>
        )}
      </div>
    );
  }

  if (userRole === 'viewer') {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 sm:p-8 max-w-xl mx-auto text-center space-y-3">
        <h2 className="text-lg font-semibold text-slate-900">
          {lang === 'ar' ? 'الحساب مسجل كعضو عادي' : 'Standard Member Access'}
        </h2>
        <p className="text-sm text-slate-600 leading-relaxed">
          {lang === 'ar'
            ? `الحساب الحالي (${user.email}) لا يملك صلاحية المالك أو المشرف. يرجى تسجيل الدخول بحساب المالك المصرّح له أو طلب الصلاحية من إدارة شركة ليوبارد مارين.`
            : `Signed in as ${user.email}. Owner or Admin role is required to modify site settings.`}
        </p>
      </div>
    );
  }

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (userRole !== 'owner') return;

    const cleanPresets = formSettings.presetQueries
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 12);

    const payload = {
      siteNameAr: formSettings.siteNameAr.trim().slice(0, 100) || 'مرسى البحرية',
      siteNameEn: formSettings.siteNameEn.trim().slice(0, 100) || 'Marsa Maritime',
      heroTitleAr:
        formSettings.heroTitleAr.trim().slice(0, 200) ||
        'محرك الاستخبارات البحرية والتحقق من الإيميلات',
      heroTitleEn:
        formSettings.heroTitleEn.trim().slice(0, 200) ||
        'Maritime Fleet & Corporate Email Intelligence',
      heroSubtitleAr: formSettings.heroSubtitleAr.trim().slice(0, 400),
      heroSubtitleEn: formSettings.heroSubtitleEn.trim().slice(0, 400),
      presetQueries: cleanPresets,
      updatedBy: user.uid,
      updatedAt: serverTimestamp(),
    };

    setSavingSettings(true);
    setSettingsError(null);
    setSettingsSavedMsg(false);
    try {
      await setDoc(doc(db, 'appSettings', 'main'), payload);
      onSettingsUpdated({
        siteNameAr: payload.siteNameAr,
        siteNameEn: payload.siteNameEn,
        heroTitleAr: payload.heroTitleAr,
        heroTitleEn: payload.heroTitleEn,
        heroSubtitleAr: payload.heroSubtitleAr,
        heroSubtitleEn: payload.heroSubtitleEn,
        presetQueries: payload.presetQueries,
      });
      setSettingsSavedMsg(true);
      setTimeout(() => setSettingsSavedMsg(false), 2500);
    } catch (err) {
      setSettingsError(
        err instanceof Error ? err.message : 'Failed to save site settings'
      );
      handleFirestoreError(err, OperationType.WRITE, 'appSettings/main');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleAddAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (userRole !== 'owner') return;
    const emailClean = newAdminEmail.trim().toLowerCase();
    if (!emailClean || !emailClean.includes('@')) {
      setAdminError(
        lang === 'ar' ? 'يرجى إدخال بريد إلكتروني صحيح.' : 'Please enter a valid email.'
      );
      return;
    }

    const docId = emailToDocId(emailClean);
    setAdminActionLoading(true);
    setAdminError(null);
    try {
      await setDoc(doc(db, 'admins', docId), {
        email: emailClean,
        role: newAdminRole,
        displayName: newAdminName.trim().slice(0, 120),
        addedBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setNewAdminEmail('');
      setNewAdminName('');
      await loadAdmins();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'Failed to add admin');
      handleFirestoreError(err, OperationType.CREATE, `admins/${docId}`);
    } finally {
      setAdminActionLoading(false);
    }
  };

  const handleRemoveAdmin = async (adminId: string) => {
    if (userRole !== 'owner') return;
    setAdminActionLoading(true);
    try {
      await deleteDoc(doc(db, 'admins', adminId));
      setAdmins((prev) => prev.filter((a) => a.id !== adminId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `admins/${adminId}`);
    } finally {
      setAdminActionLoading(false);
    }
  };

  const handleSaveCustomEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const companyName = customCompany.trim().slice(0, 200);
    const domain = customDomain
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .split('/')[0]
      .slice(0, 160);
    const emailClean = customContactEmail.trim().toLowerCase();

    if (!companyName) return;

    setSavingEntry(true);
    setEntryFeedback(null);
    try {
      let verification: EmailVerificationResult | null = null;
      if (emailClean) {
        const res = await fetch('/api/email/verify-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            emails: [emailClean],
            targetDomain: domain || undefined,
            includeWebCheck: false,
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as { results?: EmailVerificationResult[] };
          verification = data.results?.[0] ?? null;
        }
      }

      const contact: MaritimeContact = {
        id: sanitizeDocId(`c_${Date.now()}`),
        name: customContactName.trim() || `${customContactDept} Desk`,
        role: customContactRole.trim() || 'Procurement / Management',
        department: customContactDept,
        email: emailClean || null,
        isInferredPattern: false,
        sourceNote: lang === 'ar' ? 'مضاف من لوحة تحكم المالك' : 'Added by Site Owner',
        verification,
      };

      const entryResult: MaritimeSearchResponse = {
        query: customVessel.trim() || companyName,
        queryType: customVessel.trim() ? 'vessel' : 'company',
        vessel: customVessel.trim()
          ? {
              vesselName: customVessel.trim().slice(0, 160),
              imoNumber: customImo.trim().slice(0, 40) || null,
            }
          : null,
        company: {
          companyName,
          officialDomain: domain || null,
          officialWebsite: domain ? `https://${domain}` : null,
        },
        contacts: [contact],
        directCrawlEmails: emailClean ? [emailClean] : [],
        crawledPages: [],
        groundingSources: [],
        searchedAt: new Date().toISOString(),
      };

      const entryId = sanitizeDocId(
        `${companyName.slice(0, 32)}_${Date.now()}`
      );
      await setDoc(doc(db, 'directoryEntries', entryId), {
        ownerUid: user.uid,
        companyName,
        officialDomain: domain,
        vesselName: customVessel.trim().slice(0, 160),
        imoNumber: customImo.trim().slice(0, 40),
        query: entryResult.query,
        queryType: entryResult.queryType,
        result: stripUndefined(entryResult),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      setCustomCompany('');
      setCustomDomain('');
      setCustomVessel('');
      setCustomImo('');
      setCustomContactName('');
      setCustomContactRole('');
      setCustomContactEmail('');
      setEntryFeedback(
        lang === 'ar'
          ? 'تم فحص البريد وحفظ السجل في قاعدة البيانات السحابية بنجاح.'
          : 'Verified and saved entry to cloud directory.'
      );
      onEntrySaved();
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'directoryEntries');
    } finally {
      setSavingEntry(false);
    }
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Owner Status Header */}
      <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700">
            <UserCheck className="w-4 h-4 shrink-0" />
            <span>
              {userRole === 'owner'
                ? lang === 'ar'
                  ? 'صلاحية المالك الكاملة مفعّلة'
                  : 'Full Owner Access Active'
                : lang === 'ar'
                  ? 'صلاحية مشرف السجل'
                  : 'Admin Access Active'}
            </span>
          </div>
          <h2 className="text-lg sm:text-xl font-bold text-slate-900">
            {lang === 'ar'
              ? 'مركز تحكم المالك · شركة ليوبارد مارين'
              : 'Owner Control Center · Leopard Marine'}
          </h2>
          <p className="text-xs text-slate-500 font-mono truncate" dir="ltr">
            {user.email}
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            navigator.clipboard
              ?.writeText(window.location.origin)
              .then(() => {
                setCopiedLink(true);
                setTimeout(() => setCopiedLink(false), 2000);
              })
              .catch(() => {});
          }}
          className="min-h-[42px] sm:min-h-[36px] inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-300 rounded-md transition-colors whitespace-nowrap shrink-0"
        >
          {copiedLink ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-600" />
              <span>{lang === 'ar' ? 'تم نسخ رابط الموقع' : 'Link Copied'}</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>{lang === 'ar' ? 'نسخ رابط الموقع المباشر' : 'Copy Live Site URL'}</span>
            </>
          )}
        </button>
      </section>

      {/* 1. Site Branding & Presets (Owners Only) */}
      {userRole === 'owner' && (
        <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-5">
          <div className="border-b border-slate-200 pb-4">
            <h3 className="text-base font-semibold text-slate-900">
              {lang === 'ar'
                ? '01. إعدادات الموقع وهوية المنصة والاختصارات'
                : '01. Site Branding & Quick Search Presets'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {lang === 'ar'
                ? 'أي تعديل هنا يُحفظ مباشرة ويُطبَّق فوراً على واجهة الموقع للجميع.'
                : 'Changes here persist to Firestore and update the live site immediately.'}
            </p>
          </div>

          <form onSubmit={handleSaveSettings} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {lang === 'ar' ? 'اسم الموقع (عربي)' : 'Site Name (Arabic)'}
                </label>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={formSettings.siteNameAr}
                  onChange={(e) =>
                    setFormSettings((p) => ({ ...p, siteNameAr: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-cyan-800"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {lang === 'ar' ? 'اسم الموقع (إنجليزي)' : 'Site Name (English)'}
                </label>
                <input
                  type="text"
                  required
                  maxLength={100}
                  dir="ltr"
                  value={formSettings.siteNameEn}
                  onChange={(e) =>
                    setFormSettings((p) => ({ ...p, siteNameEn: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-cyan-800"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {lang === 'ar' ? 'العنوان الرئيسي (عربي)' : 'Hero Title (Arabic)'}
                </label>
                <input
                  type="text"
                  required
                  maxLength={200}
                  value={formSettings.heroTitleAr}
                  onChange={(e) =>
                    setFormSettings((p) => ({ ...p, heroTitleAr: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-cyan-800"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {lang === 'ar' ? 'العنوان الرئيسي (إنجليزي)' : 'Hero Title (English)'}
                </label>
                <input
                  type="text"
                  required
                  maxLength={200}
                  dir="ltr"
                  value={formSettings.heroTitleEn}
                  onChange={(e) =>
                    setFormSettings((p) => ({ ...p, heroTitleEn: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-cyan-800"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {lang === 'ar' ? 'الوصف الفرعي (عربي)' : 'Hero Subtitle (Arabic)'}
                </label>
                <input
                  type="text"
                  maxLength={400}
                  value={formSettings.heroSubtitleAr}
                  onChange={(e) =>
                    setFormSettings((p) => ({ ...p, heroSubtitleAr: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-cyan-800"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {lang === 'ar' ? 'الوصف الفرعي (إنجليزي)' : 'Hero Subtitle (English)'}
                </label>
                <input
                  type="text"
                  maxLength={400}
                  dir="ltr"
                  value={formSettings.heroSubtitleEn}
                  onChange={(e) =>
                    setFormSettings((p) => ({ ...p, heroSubtitleEn: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-cyan-800"
                />
              </div>
            </div>

            <div className="space-y-2 pt-2">
              <label className="block text-xs font-medium text-slate-700">
                {lang === 'ar'
                  ? 'الشركات والسفن السريعة في القائمة الجانبية (حد أقصى 12)'
                  : 'Sidebar Quick Maritime Lookups (max 12)'}
              </label>
              <div className="flex flex-wrap gap-2">
                {formSettings.presetQueries.map((item) => (
                  <span
                    key={item}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs bg-slate-100 border border-slate-200 rounded text-slate-800"
                  >
                    <span>{item}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setFormSettings((p) => ({
                          ...p,
                          presetQueries: p.presetQueries.filter((q) => q !== item),
                        }))
                      }
                      className="text-slate-400 hover:text-red-600"
                      aria-label="Remove preset"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
              {formSettings.presetQueries.length < 12 && (
                <div className="flex gap-2 max-w-sm">
                  <input
                    type="text"
                    value={newPreset}
                    onChange={(e) => setNewPreset(e.target.value)}
                    placeholder={
                      lang === 'ar' ? 'أضف شركة أو سفينة...' : 'Add company or vessel...'
                    }
                    className="flex-1 min-h-[42px] sm:min-h-[36px] px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const val = newPreset.trim();
                      if (val && !formSettings.presetQueries.includes(val)) {
                        setFormSettings((p) => ({
                          ...p,
                          presetQueries: [...p.presetQueries, val].slice(0, 12),
                        }));
                        setNewPreset('');
                      }
                    }}
                    className="min-w-[42px] min-h-[42px] sm:min-w-[36px] sm:min-h-[36px] inline-flex items-center justify-center px-3 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-md"
                    aria-label={lang === 'ar' ? 'إضافة' : 'Add'}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>

            {settingsError && (
              <p className="text-xs text-red-700">{settingsError}</p>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="submit"
                disabled={savingSettings}
                className="w-full sm:w-auto min-h-[44px] sm:min-h-[38px] inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-cyan-900 hover:bg-cyan-950 disabled:opacity-50 rounded-md transition-colors"
              >
                {savingSettings ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                <span>{lang === 'ar' ? 'حفظ إعدادات الموقع' : 'Save Site Settings'}</span>
              </button>
              {settingsSavedMsg && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{lang === 'ar' ? 'تم الحفظ وتطبيق التعديلات' : 'Saved'}</span>
                </span>
              )}
            </div>
          </form>
        </section>
      )}

      {/* 2. Owners & Admins Roster */}
      {userRole === 'owner' && (
        <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-5">
          <div className="border-b border-slate-200 pb-4">
            <h3 className="text-base font-semibold text-slate-900">
              {lang === 'ar'
                ? '02. الملاك والمشرفون المصرّح لهم بالتحكم الكامل'
                : '02. Site Owners & Admins Access Control'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {lang === 'ar'
                ? 'الحسابات الأساسية (Owners) لها تحكم مطلق دائم، ويمكنك إضافة أو إزالة أي حسابات إضافية هنا.'
                : 'Primary bootstrapped owners always hold full control; add or manage additional owners or admins below.'}
            </p>
          </div>

          <div className="space-y-2 text-xs">
            {BOOTSTRAP_OWNER_EMAILS.map((email) => (
              <div
                key={email}
                className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded"
              >
                <span className="font-mono font-medium text-slate-900" dir="ltr">
                  {email}
                </span>
                <span className="font-semibold text-emerald-700">
                  {lang === 'ar' ? 'مالك أساسي (تحكم كامل)' : 'Primary Owner'}
                </span>
              </div>
            ))}

            {loadingAdmins ? (
              <div className="text-xs text-slate-400 py-2">
                {lang === 'ar' ? 'جاري تحميل المشرفين...' : 'Loading admins...'}
              </div>
            ) : (
              admins.map((admin) => (
                <div
                  key={admin.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white border border-slate-200 rounded"
                >
                  <div>
                    <div className="font-mono font-medium text-slate-900" dir="ltr">
                      {admin.email}
                    </div>
                    {admin.displayName && (
                      <div className="text-slate-500">{admin.displayName}</div>
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-medium text-cyan-900">
                      {admin.role === 'owner'
                        ? lang === 'ar'
                          ? 'مالك (تحكم كامل)'
                          : 'Owner'
                        : lang === 'ar'
                          ? 'مشرف'
                          : 'Admin'}
                    </span>
                    <button
                      type="button"
                      disabled={adminActionLoading}
                      onClick={() => handleRemoveAdmin(admin.id)}
                      className="p-1 text-slate-400 hover:text-red-600 rounded"
                      title={lang === 'ar' ? 'إزالة' : 'Remove'}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <form onSubmit={handleAddAdmin} className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-2">
            <input
              type="email"
              required
              dir="ltr"
              value={newAdminEmail}
              onChange={(e) => setNewAdminEmail(e.target.value)}
              placeholder="email@gmail.com"
              className="sm:col-span-2 min-h-[42px] sm:min-h-[38px] px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
            />
            <select
              value={newAdminRole}
              onChange={(e) => setNewAdminRole(e.target.value as 'owner' | 'admin')}
              className="min-h-[42px] sm:min-h-[38px] px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="owner">
                {lang === 'ar' ? 'مالك (تحكم كامل)' : 'Owner (Full Control)'}
              </option>
              <option value="admin">
                {lang === 'ar' ? 'مشرف سجل فقط' : 'Directory Admin'}
              </option>
            </select>
            <button
              type="submit"
              disabled={adminActionLoading}
              className="min-h-[44px] sm:min-h-[38px] inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-cyan-900 hover:bg-cyan-950 rounded-md transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{lang === 'ar' ? 'إضافة صلاحية' : 'Grant Access'}</span>
            </button>
          </form>
          {adminError && <p className="text-xs text-red-700">{adminError}</p>}
        </section>
      )}

      {/* 3. Add / Edit Custom Maritime Company & Procurement Contact */}
      <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4">
        <div className="border-b border-slate-200 pb-4">
          <h3 className="text-base font-semibold text-slate-900">
            {lang === 'ar'
              ? '03. إضافة شركة أو سفينة وإيميل إدارة/مشتريات مباشرة للسجل'
              : '03. Add Custom Company, Vessel & Verified Contact'}
          </h3>
        </div>

        <form onSubmit={handleSaveCustomEntry} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <input
              type="text"
              required
              value={customCompany}
              onChange={(e) => setCustomCompany(e.target.value)}
              placeholder={lang === 'ar' ? 'اسم الشركة الملاحية *' : 'Company Name *'}
              className="min-h-[42px] sm:min-h-[38px] px-3 py-2 border border-slate-300 rounded-md"
            />
            <input
              type="text"
              dir="ltr"
              value={customDomain}
              onChange={(e) => setCustomDomain(e.target.value)}
              placeholder="domain.com"
              className="min-h-[42px] sm:min-h-[38px] px-3 py-2 font-mono border border-slate-300 rounded-md"
            />
            <input
              type="text"
              value={customVessel}
              onChange={(e) => setCustomVessel(e.target.value)}
              placeholder={lang === 'ar' ? 'اسم السفينة (اختياري)' : 'Vessel Name (optional)'}
              className="min-h-[42px] sm:min-h-[38px] px-3 py-2 border border-slate-300 rounded-md"
            />
            <input
              type="text"
              dir="ltr"
              value={customImo}
              onChange={(e) => setCustomImo(e.target.value)}
              placeholder="IMO (optional)"
              className="min-h-[42px] sm:min-h-[38px] px-3 py-2 font-mono border border-slate-300 rounded-md"
            />
            <input
              type="text"
              value={customContactName}
              onChange={(e) => setCustomContactName(e.target.value)}
              placeholder={lang === 'ar' ? 'اسم المدير / المسؤول' : 'Contact Name'}
              className="min-h-[42px] sm:min-h-[38px] px-3 py-2 border border-slate-300 rounded-md"
            />
            <input
              type="text"
              value={customContactRole}
              onChange={(e) => setCustomContactRole(e.target.value)}
              placeholder={lang === 'ar' ? 'المنصب (مثل مدير المشتريات)' : 'Role / Title'}
              className="min-h-[42px] sm:min-h-[38px] px-3 py-2 border border-slate-300 rounded-md"
            />
            <select
              value={customContactDept}
              onChange={(e) =>
                setCustomContactDept(e.target.value as MaritimeContact['department'])
              }
              className="min-h-[42px] sm:min-h-[38px] px-3 py-2 border border-slate-300 rounded-md bg-white"
            >
              <option value="procurement">{lang === 'ar' ? 'المشتريات' : 'Procurement'}</option>
              <option value="management">{lang === 'ar' ? 'الإدارة العليا' : 'Management'}</option>
              <option value="ship_owner">{lang === 'ar' ? 'مالك السفينة' : "Ship's Owner"}</option>
              <option value="ship_management">{lang === 'ar' ? 'إدارة السفن' : 'Ship Management'}</option>
              <option value="technical">{lang === 'ar' ? 'القسم الفني' : 'Technical Dept.'}</option>
              <option value="catering">{lang === 'ar' ? 'الإعاشة والتموين' : 'Catering'}</option>
              <option value="chartering">{lang === 'ar' ? 'التأجير' : 'Chartering'}</option>
              <option value="operations">{lang === 'ar' ? 'العمليات' : 'Operations'}</option>
              <option value="crewing">{lang === 'ar' ? 'الأطقم' : 'Crewing'}</option>
              <option value="general">{lang === 'ar' ? 'عام' : 'General'}</option>
            </select>
            <input
              type="email"
              dir="ltr"
              value={customContactEmail}
              onChange={(e) => setCustomContactEmail(e.target.value)}
              placeholder="procurement@company.com"
              className="min-h-[42px] sm:min-h-[38px] px-3 py-2 font-mono border border-slate-300 rounded-md"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={savingEntry}
              className="w-full sm:w-auto min-h-[44px] sm:min-h-[38px] inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-cyan-900 hover:bg-cyan-950 disabled:opacity-50 rounded-md transition-colors"
            >
              {savingEntry ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Plus className="w-3.5 h-3.5" />
              )}
              <span>
                {lang === 'ar'
                  ? 'فحص البريد وحفظ في السجل السحابي'
                  : 'Verify & Save to Cloud Directory'}
              </span>
            </button>
            {entryFeedback && (
              <span className="text-xs font-medium text-emerald-700">{entryFeedback}</span>
            )}
          </div>
        </form>
      </section>

      {/* 4. Manage Cloud Directory Entries */}
      <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4">
        <div className="border-b border-slate-200 pb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              {lang === 'ar'
                ? '04. إدارة جميع الشركات والسفن المحفوظة في السجل السحابي'
                : '04. Manage Cloud Directory Records'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {entries.length} {lang === 'ar' ? 'سجل محفوظ' : 'records'}
            </p>
          </div>
        </div>

        {entries.length === 0 ? (
          <p className="text-xs text-slate-500">
            {lang === 'ar'
              ? 'لا توجد سجلات محفوظة حالياً في قاعدة البيانات.'
              : 'No records saved in the cloud directory yet.'}
          </p>
        ) : (
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {entries.map((entry) => (
              <div
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-slate-900 truncate">
                    {entry.result.vessel ? `${entry.result.vessel.vesselName} — ` : ''}
                    {entry.result.company.companyName}
                  </div>
                  <div className="text-slate-500 font-mono truncate" dir="ltr">
                    {entry.result.company.officialDomain || '—'} ·{' '}
                    {entry.result.contacts.length} contacts
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onOpenEntry(entry.result)}
                    className="min-h-[40px] sm:min-h-[32px] inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-cyan-900 bg-slate-100 hover:bg-slate-200 rounded transition-colors"
                  >
                    <ArrowUpLeft className="w-3.5 h-3.5" />
                    <span>{lang === 'ar' ? 'فتح' : 'Open'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteEntry(entry.id)}
                    className="min-w-[40px] min-h-[40px] sm:min-w-[32px] sm:min-h-[32px] inline-flex items-center justify-center p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded transition-colors"
                    title={lang === 'ar' ? 'حذف السجل' : 'Delete entry'}
                    aria-label={lang === 'ar' ? 'حذف السجل' : 'Delete entry'}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query as firestoreQuery,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import {
  Anchor,
  Bookmark,
  BookmarkCheck,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Globe,
  Info,
  Loader2,
  LogIn,
  LogOut,
  MailCheck,
  Menu,
  Monitor,
  Phone,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Ship,
  Smartphone,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { VerificationDetailModal } from './components/ContactDetailModal';
import { DirectVerifierView, type VerifierMode } from './components/DirectVerifierView';
import {
  OwnerControlCenter,
  type SiteSettingsConfig,
} from './components/OwnerControlCenter';
import { SavedDirectoryView } from './components/SavedDirectoryView';
import {
  auth,
  db,
  emailToDocId,
  handleFirestoreError,
  isBootstrappedOwnerEmail,
  OperationType,
  sanitizeDocId,
  signInWithGoogle,
  signOutAccount,
  stripUndefined,
  testFirestoreConnection,
} from './firebase';
import type {
  MaritimeContact,
  MaritimeDepartment,
  MaritimeSearchResponse,
  SavedDirectoryEntry,
} from './types/maritime';
import { exportMaritimeResultCsv } from './utils/csvExport';

type AppView = 'discover' | 'verify' | 'directory' | 'owner';
type QueryMode = 'auto' | 'vessel' | 'company';
type VerdictFilter = 'all' | 'mgmt_proc' | 'with_email';
type DepartmentFilter = 'all' | MaritimeDepartment;

const DIRECTORY_STORAGE_KEY = 'marsa_maritime_directory_v1';

const PRESET_QUERIES: Array<{ label: string; type: QueryMode; hintAr: string; hintEn: string }> = [
  { label: 'MSC Gülsün', type: 'vessel', hintAr: 'سفينة حاويات', hintEn: 'Container Vessel' },
  { label: 'Bahri', type: 'company', hintAr: 'شركة ملاحة', hintEn: 'Shipping Group' },
  { label: 'Oldendorff Carriers', type: 'company', hintAr: 'صب جاف', hintEn: 'Dry Bulk' },
  { label: 'Maersk', type: 'company', hintAr: 'خط ملاحي', hintEn: 'Container Line' },
  { label: 'CMA CGM', type: 'company', hintAr: 'خط ملاحي', hintEn: 'Container Line' },
  { label: 'V.Ships', type: 'company', hintAr: 'إدارة سفن', hintEn: 'Ship Management' },
];

const DEFAULT_SITE_SETTINGS: SiteSettingsConfig = {
  siteNameAr: 'مرسى البحرية',
  siteNameEn: 'Marsa Maritime',
  heroTitleAr: 'محرك الاستخبارات البحرية والتحقق من الإيميلات',
  heroTitleEn: 'Maritime Fleet & Corporate Email Intelligence',
  heroSubtitleAr:
    'أدخل اسم السفينة أو رقم IMO أو اسم شركة الملاحة لجلب إيميلات الأقسام والمديرين والتحقق من واقعيتها.',
  heroSubtitleEn:
    'Enter any vessel name, IMO number, or shipping company to discover verified corporate and leadership contacts.',
  presetQueries: PRESET_QUERIES.map((p) => p.label),
};

const DEPT_LABELS: Record<DepartmentFilter, { ar: string; en: string }> = {
  all: { ar: 'كل الأقسام', en: 'All Depts' },
  management: { ar: 'الإدارة العليا', en: 'Management' },
  ship_owner: { ar: 'مالك السفينة', en: "Ship's Owner" },
  ship_management: { ar: 'إدارة السفن', en: 'Ship Management' },
  technical: { ar: 'القسم الفني', en: 'Technical Dept.' },
  catering: { ar: 'الإعاشة والتموين', en: 'Catering' },
  procurement: { ar: 'المشتريات', en: 'Procurement' },
  chartering: { ar: 'التأجير', en: 'Chartering' },
  operations: { ar: 'العمليات', en: 'Operations' },
  crewing: { ar: 'الأطقم', en: 'Crewing' },
  general: { ar: 'عام / رسمي', en: 'General' },
};

function readLocalDirectory(): SavedDirectoryEntry[] {
  try {
    const raw = localStorage.getItem(DIRECTORY_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as SavedDirectoryEntry[]) : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [lang, setLang] = useState<'ar' | 'en'>('ar');
  const [view, setView] = useState<AppView>('discover');
  const [verifierTab, setVerifierTab] = useState<VerifierMode>('domain');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isSmallScreen, setIsSmallScreen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  const [mobilePreview, setMobilePreview] = useState(false);

  const isMobile = isSmallScreen || mobilePreview;
  const isContainedPreview = !isSmallScreen && mobilePreview;

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [userRole, setUserRole] = useState<'owner' | 'admin' | 'viewer'>('viewer');
  const [siteSettings, setSiteSettings] = useState<SiteSettingsConfig>(DEFAULT_SITE_SETTINGS);

  const [query, setQuery] = useState('');
  const [queryMode, setQueryMode] = useState<QueryMode>('auto');
  const [searchDepartment, setSearchDepartment] = useState<DepartmentFilter>('all');
  const [loading, setLoading] = useState(false);
  const [loadingStage, setLoadingStage] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MaritimeSearchResponse | null>(null);

  const [verdictFilter, setVerdictFilter] = useState<VerdictFilter>('all');
  const [deptFilter, setDeptFilter] = useState<DepartmentFilter>('all');
  const [contactSearch, setContactSearch] = useState('');
  const [copiedEmail, setCopiedEmail] = useState<string | null>(null);
  const [inspectedContact, setInspectedContact] = useState<MaritimeContact | null>(null);
  const [vesselImgError, setVesselImgError] = useState(false);

  const [savedEntries, setSavedEntries] = useState<SavedDirectoryEntry[]>(readLocalDirectory);

  const loadCloudDirectory = async (
    activeUser: User,
    role: 'owner' | 'admin' | 'viewer'
  ) => {
    try {
      const q =
        role === 'owner' || role === 'admin'
          ? firestoreQuery(
              collection(db, 'directoryEntries'),
              orderBy('updatedAt', 'desc'),
              limit(50)
            )
          : firestoreQuery(
              collection(db, 'directoryEntries'),
              where('ownerUid', '==', activeUser.uid),
              limit(50)
            );
      const snap = await getDocs(q);
      const rows: SavedDirectoryEntry[] = snap.docs
        .map((d) => {
          const data = d.data() as {
            result?: MaritimeSearchResponse;
            updatedAt?: { toDate?: () => Date };
          };
          if (!data.result) return null;
          const savedAt =
            data.updatedAt?.toDate?.()?.toISOString() ||
            data.result.searchedAt ||
            new Date().toISOString();
          return {
            id: d.id,
            savedAt,
            result: data.result,
          } satisfies SavedDirectoryEntry;
        })
        .filter((x): x is SavedDirectoryEntry => x !== null)
        .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
      setSavedEntries(rows);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'directoryEntries');
    }
  };

  useEffect(() => {
    testFirestoreConnection();
    getDoc(doc(db, 'appSettings', 'main'))
      .then((snap) => {
        if (snap.exists()) {
          const data = snap.data() as Partial<SiteSettingsConfig>;
          setSiteSettings((prev) => ({
            siteNameAr: data.siteNameAr || prev.siteNameAr,
            siteNameEn: data.siteNameEn || prev.siteNameEn,
            heroTitleAr: data.heroTitleAr || prev.heroTitleAr,
            heroTitleEn: data.heroTitleEn || prev.heroTitleEn,
            heroSubtitleAr: data.heroSubtitleAr ?? prev.heroSubtitleAr,
            heroSubtitleEn: data.heroSubtitleEn ?? prev.heroSubtitleEn,
            presetQueries:
              Array.isArray(data.presetQueries) && data.presetQueries.length > 0
                ? data.presetQueries
                : prev.presetQueries,
          }));
        }
      })
      .catch(() => {
        // Initial public settings load fallback
      });

    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      if (!nextUser) {
        setUser(null);
        setUserRole('viewer');
        setAuthReady(true);
        setSavedEntries(readLocalDirectory());
        return;
      }

      let resolvedRole: 'owner' | 'admin' | 'viewer' = 'viewer';
      if (nextUser.emailVerified && isBootstrappedOwnerEmail(nextUser.email)) {
        resolvedRole = 'owner';
      } else if (nextUser.emailVerified && nextUser.email) {
        try {
          const adminSnap = await getDoc(
            doc(db, 'admins', emailToDocId(nextUser.email))
          );
          if (adminSnap.exists()) {
            const adminData = adminSnap.data() as { role?: 'owner' | 'admin' };
            resolvedRole = adminData.role === 'owner' ? 'owner' : 'admin';
          }
        } catch {
          resolvedRole = 'viewer';
        }
      }

      setUser(nextUser);
      setUserRole(resolvedRole);
      setAuthReady(true);

      if (nextUser.emailVerified) {
        await loadCloudDirectory(nextUser, resolvedRole);
      }
    });

    return () => unsub();
  }, []);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const update = () => setIsSmallScreen(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.title = lang === 'ar' ? siteSettings.siteNameAr : siteSettings.siteNameEn;
  }, [lang, siteSettings.siteNameAr, siteSettings.siteNameEn]);

  useEffect(() => {
    if (user) return;
    try {
      localStorage.setItem(DIRECTORY_STORAGE_KEY, JSON.stringify(savedEntries));
    } catch {
      // ignore storage quota errors
    }
  }, [savedEntries, user]);

  useEffect(() => {
    if (!loading) {
      setLoadingStage(0);
      return;
    }
    const t1 = setTimeout(() => setLoadingStage(1), 2400);
    const t2 = setTimeout(() => setLoadingStage(2), 5200);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [loading]);

  const executeSearch = async (
    targetQuery: string,
    mode: QueryMode = queryMode,
    targetDept: DepartmentFilter = searchDepartment
  ) => {
    const trimmed = targetQuery.trim();
    if (!trimmed) return;

    setView('discover');
    setMobileMenuOpen(false);
    setQuery(trimmed);
    setQueryMode(mode);
    setSearchDepartment(targetDept);
    setLoading(true);
    setError(null);
    setVerdictFilter('all');
    setDeptFilter('all');
    setContactSearch('');

    try {
      const response = await fetch('/api/maritime/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: trimmed,
          queryType: mode,
          targetDepartment: targetDept,
        }),
      });
      const rawText = await response.text();
      let data: { error?: string } & Partial<MaritimeSearchResponse> = {};
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(
          lang === 'ar'
            ? 'استغرق الخادم وقتاً أطول من المعتاد. يرجى إعادة المحاولة.'
            : 'Server response timed out. Please try again.'
        );
      }
      if (!response.ok) {
        throw new Error(data.error || 'Search failed');
      }
      const typedResult = data as MaritimeSearchResponse;
      setResult(typedResult);
      if (
        targetDept !== 'all' &&
        Array.isArray(typedResult.contacts) &&
        typedResult.contacts.some((c) => c.department === targetDept)
      ) {
        setDeptFilter(targetDept);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unexpected search error';
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    executeSearch(query, queryMode, searchDepartment);
  };

  const handleCopyEmail = async (email: string) => {
    try {
      await navigator.clipboard.writeText(email);
      setCopiedEmail(email);
      setTimeout(() => setCopiedEmail((prev) => (prev === email ? null : prev)), 1500);
    } catch {
      // ignore clipboard denial
    }
  };

  const matchedSavedEntry = useMemo(() => {
    if (!result) return null;
    return (
      savedEntries.find(
        (e) =>
          e.result.company.companyName.toLowerCase() ===
            result.company.companyName.toLowerCase() &&
          (e.result.vessel?.vesselName ?? '') === (result.vessel?.vesselName ?? '')
      ) ?? null
    );
  }, [result, savedEntries]);

  const isCurrentSaved = Boolean(matchedSavedEntry);

  const handleToggleSave = async () => {
    if (!result) return;

    if (user && user.emailVerified) {
      if (matchedSavedEntry) {
        try {
          await deleteDoc(doc(db, 'directoryEntries', matchedSavedEntry.id));
          setSavedEntries((prev) =>
            prev.filter((item) => item.id !== matchedSavedEntry.id)
          );
        } catch (err) {
          handleFirestoreError(
            err,
            OperationType.DELETE,
            `directoryEntries/${matchedSavedEntry.id}`
          );
        }
        return;
      }

      const entryId = sanitizeDocId(
        `${result.company.companyName.slice(0, 32)}_${Date.now()}`
      );
      const cleanResult = stripUndefined(result);
      const safeCompany = result.company.companyName.trim().slice(0, 200) || 'Maritime Company';
      const safeQuery = (result.query || safeCompany).trim().slice(0, 200);
      const safeType: 'vessel' | 'company' =
        result.queryType === 'vessel' ? 'vessel' : 'company';

      try {
        await setDoc(doc(db, 'directoryEntries', entryId), {
          ownerUid: user.uid,
          companyName: safeCompany,
          officialDomain: (result.company.officialDomain ?? '').slice(0, 160),
          vesselName: (result.vessel?.vesselName ?? '').slice(0, 160),
          imoNumber: (result.vessel?.imoNumber ?? '').slice(0, 40),
          query: safeQuery,
          queryType: safeType,
          result: cleanResult,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setSavedEntries((prev) => [
          {
            id: entryId,
            savedAt: new Date().toISOString(),
            result: cleanResult,
          },
          ...prev,
        ]);
      } catch (err) {
        handleFirestoreError(
          err,
          OperationType.CREATE,
          `directoryEntries/${entryId}`
        );
      }
      return;
    }

    if (isCurrentSaved) {
      setSavedEntries((prev) =>
        prev.filter(
          (e) =>
            !(
              e.result.company.companyName.toLowerCase() ===
                result.company.companyName.toLowerCase() &&
              (e.result.vessel?.vesselName ?? '') === (result.vessel?.vesselName ?? '')
            )
        )
      );
      return;
    }
    const newEntry: SavedDirectoryEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      savedAt: new Date().toISOString(),
      result,
    };
    setSavedEntries((prev) => [newEntry, ...prev]);
  };

  const handleDeleteDirectoryEntry = async (id: string) => {
    if (user && user.emailVerified) {
      try {
        await deleteDoc(doc(db, 'directoryEntries', id));
        setSavedEntries((prev) => prev.filter((item) => item.id !== id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `directoryEntries/${id}`);
      }
      return;
    }
    setSavedEntries((prev) => prev.filter((item) => item.id !== id));
  };

  const filteredContacts = useMemo(() => {
    if (!result) return [];
    const textFilter = contactSearch.trim().toLowerCase();

    return result.contacts.filter((c) => {
      if (deptFilter !== 'all' && c.department !== deptFilter) return false;
      if (verdictFilter === 'mgmt_proc') {
        if (c.department !== 'management' && c.department !== 'procurement') return false;
      } else if (verdictFilter === 'with_email') {
        if (!c.email) return false;
      }

      if (!textFilter) return true;
      return (
        c.name.toLowerCase().includes(textFilter) ||
        (c.nameAr ?? '').toLowerCase().includes(textFilter) ||
        c.role.toLowerCase().includes(textFilter) ||
        (c.roleAr ?? '').toLowerCase().includes(textFilter) ||
        (c.email ?? '').toLowerCase().includes(textFilter) ||
        (c.phone ?? '').toLowerCase().includes(textFilter) ||
        (c.emailSignature ?? '').toLowerCase().includes(textFilter)
      );
    });
  }, [result, verdictFilter, deptFilter, contactSearch]);

  const stats = useMemo(() => {
    if (!result) return { total: 0, verified: 0, cited: 0, withEmail: 0, managers: 0 };
    const verified = result.contacts.filter(
      (c) => c.verification?.verdict === 'verified_real'
    ).length;
    const cited = result.contacts.filter(
      (c) =>
        c.verification?.verdict === 'verified_real' ||
        c.verification?.verdict === 'domain_active_cited'
    ).length;
    const withEmail = result.contacts.filter((c) => Boolean(c.email)).length;
    const managers = result.contacts.filter((c) => !c.verification?.isRoleBased).length;
    return {
      total: result.contacts.length,
      verified,
      cited,
      withEmail,
      managers,
    };
  }, [result]);

  const loadingMessages =
    lang === 'ar'
      ? [
          'جاري البحث عن السفينة أو الشركة في السجلات البحرية ومحرك البحث الذكي...',
          'جاري فحص الموقع الرسمي للشركة واستخراج الإيميلات وسجلات DNS MX وSPF وDMARC...',
          'جاري التحقق الفعلي من صحة الإيميلات ومطابقة المصادر...',
        ]
      : [
          'Resolving vessel or shipping company via AI search grounding...',
          'Crawling official website pages and resolving DNS MX / SPF / DMARC...',
          'Verifying discovered email addresses and matching source citations...',
        ];

  const appShell = (
    <div
      className={
        isContainedPreview
          ? 'h-full bg-slate-50 text-slate-900 flex flex-col overflow-hidden relative'
          : 'min-h-screen bg-slate-50 text-slate-900 flex flex-col overflow-x-hidden'
      }
    >
      {/* Top Bar Contract: compact 48px on mobile (<=15% sticky cap with bottom bar), 64px on desktop */}
      <header
        className={`sticky top-0 z-30 bg-white border-b border-slate-200 px-3 sm:px-6 ${
          isMobile ? 'h-12' : 'h-12 md:h-16'
        } flex items-center justify-between gap-3 md:gap-8 shrink-0`}
      >
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 shrink-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            className={`${
              isMobile ? 'inline-flex' : 'lg:hidden inline-flex'
            } min-w-[44px] min-h-[44px] -ms-2 items-center justify-center text-slate-600 hover:text-slate-900 rounded-md`}
            aria-label={lang === 'ar' ? 'القائمة' : 'Menu'}
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setView('discover');
            }}
            className="flex items-baseline gap-2 min-w-0 whitespace-nowrap shrink-0"
          >
            <span
              className={`${
                isMobile ? 'text-base' : 'text-base md:text-lg'
              } font-bold tracking-tight text-slate-900`}
            >
              {lang === 'ar' ? siteSettings.siteNameAr : siteSettings.siteNameEn}
            </span>
            {!isMobile && (
              <span className="hidden sm:inline text-xs font-medium text-cyan-800">
                · {lang === 'ar' ? 'ليوبارد مارين' : 'Leopard Marine'}
              </span>
            )}
          </a>
        </div>

        {!isMobile && (
          <nav className="hidden md:flex items-center gap-5 lg:gap-6 text-sm font-medium text-slate-600">
            <button
              type="button"
              onClick={() => setView('discover')}
              className={`hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 pb-0.5 ${
                view === 'discover' ? 'text-cyan-900 border-b-2 border-cyan-900' : ''
              }`}
            >
              {lang === 'ar' ? 'الاستكشاف البحري' : 'Discovery'}
            </button>
            <button
              type="button"
              onClick={() => setView('verify')}
              className={`hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 pb-0.5 ${
                view === 'verify' ? 'text-cyan-900 border-b-2 border-cyan-900' : ''
              }`}
            >
              {lang === 'ar' ? 'فحص الإيميلات' : 'Email Verifier'}
            </button>
            <button
              type="button"
              onClick={() => setView('directory')}
              className={`hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 pb-0.5 ${
                view === 'directory' ? 'text-cyan-900 border-b-2 border-cyan-900' : ''
              }`}
            >
              {lang === 'ar' ? 'السجل المحفوظ' : 'Saved Directory'}
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                setMobilePreview(true);
              }}
              className="inline-flex items-center gap-1.5 text-cyan-800 hover:text-cyan-950 transition-colors whitespace-nowrap shrink-0 pb-0.5"
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>{lang === 'ar' ? 'معاينة الموبايل' : 'Mobile Preview'}</span>
            </button>
          </nav>
        )}

        <div className="flex items-center shrink-0">
          {result && view === 'discover' ? (
            <button
              type="button"
              onClick={() => exportMaritimeResultCsv(result)}
              className="min-h-[36px] md:min-h-[38px] inline-flex items-center gap-1.5 px-3 sm:px-4 py-1.5 text-xs font-semibold text-white bg-cyan-900 hover:bg-cyan-950 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{lang === 'ar' ? 'تصدير CSV' : 'Export CSV'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setView(view === 'verify' ? 'discover' : 'verify')}
              className="min-h-[36px] md:min-h-[38px] px-3 sm:px-4 py-1.5 text-xs font-semibold text-white bg-cyan-900 hover:bg-cyan-950 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              {view === 'verify'
                ? lang === 'ar'
                  ? 'بحث عن شركة'
                  : 'Search Entity'
                : lang === 'ar'
                  ? 'فحص إيميل مباشر'
                  : 'Verify Emails'}
            </button>
          )}
        </div>
      </header>

      <div
        className={`flex-1 flex relative max-w-[1600px] w-full mx-auto ${
          isContainedPreview ? 'overflow-y-auto overflow-x-hidden' : ''
        }`}
      >
        {mobileMenuOpen && (
          <div
            className={`${
              isContainedPreview ? 'absolute' : 'fixed'
            } inset-0 z-40 bg-slate-950/40 backdrop-blur-[1px] ${isMobile ? '' : 'lg:hidden'}`}
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
        )}

        {/* Sidebar Navigation (Static on Desktop, Slide-Out Drawer on Mobile/Preview) */}
        <aside
          className={`${
            mobileMenuOpen
              ? `${
                  isContainedPreview ? 'absolute' : 'fixed'
                } inset-y-0 start-0 z-50 block w-72 max-w-[85%] shadow-2xl`
              : 'hidden'
          } ${
            isMobile ? '' : 'lg:block lg:static lg:w-64'
          } shrink-0 bg-white border-e border-slate-200 p-4 space-y-5 overflow-y-auto pb-safe`}
        >
          <div className={`${isMobile ? 'flex' : 'flex lg:hidden'} items-center justify-between pb-3 border-b border-slate-200`}>
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900 truncate">
                {lang === 'ar' ? siteSettings.siteNameAr : siteSettings.siteNameEn}
              </div>
              <div className="text-[11px] text-cyan-800 font-medium truncate">
                {lang === 'ar' ? 'تحت إشراف شركة ليوبارد مارين' : 'Supervised by Leopard Marine'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="min-w-[44px] min-h-[44px] -me-2 inline-flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-md"
              aria-label={lang === 'ar' ? 'إغلاق القائمة' : 'Close menu'}
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="space-y-1">
            <p className="px-2.5 text-xs font-semibold text-slate-400 mb-2">
              {lang === 'ar' ? 'مساحة العمل' : 'Workspace'}
            </p>
            <SidebarNavButton
              active={view === 'discover'}
              icon={<Ship className="w-4 h-4 shrink-0" />}
              label={lang === 'ar' ? 'بحث السفن والشركات' : 'Vessel & Company Intel'}
              onClick={() => {
                setView('discover');
                setMobileMenuOpen(false);
              }}
            />
            <SidebarNavButton
              active={view === 'verify' && verifierTab === 'domain'}
              icon={<Globe className="w-4 h-4 shrink-0" />}
              label={lang === 'ar' ? 'إيميلات وأرقام بالدومين' : 'Domain Emails & Phones'}
              onClick={() => {
                setVerifierTab('domain');
                setView('verify');
                setMobileMenuOpen(false);
              }}
            />
            <SidebarNavButton
              active={view === 'verify' && verifierTab !== 'domain'}
              icon={<MailCheck className="w-4 h-4 shrink-0" />}
              label={lang === 'ar' ? 'مدقق الإيميلات الفوري' : 'Direct Email Verifier'}
              onClick={() => {
                setVerifierTab('person');
                setView('verify');
                setMobileMenuOpen(false);
              }}
            />
            <SidebarNavButton
              active={view === 'directory'}
              icon={<Bookmark className="w-4 h-4 shrink-0" />}
              label={
                lang === 'ar'
                  ? `السجل المحفوظ · ${savedEntries.length}`
                  : `Saved Directory · ${savedEntries.length}`
              }
              onClick={() => {
                setView('directory');
                setMobileMenuOpen(false);
              }}
            />
            <SidebarNavButton
              active={view === 'owner'}
              icon={<ShieldCheck className="w-4 h-4 shrink-0" />}
              label={lang === 'ar' ? 'لوحة تحكم المالك' : 'Owner Control'}
              onClick={() => {
                setView('owner');
                setMobileMenuOpen(false);
              }}
            />
          </div>

          <div className="border-t border-slate-200 pt-5 space-y-2">
            <p className="px-2.5 text-xs font-semibold text-slate-400">
              {lang === 'ar' ? 'بحث سريع — أمثلة بحرية' : 'Quick Maritime Lookups'}
            </p>
            <div className="space-y-1">
              {siteSettings.presetQueries.map((label) => {
                const presetMeta = PRESET_QUERIES.find(
                  (p) => p.label.toLowerCase() === label.toLowerCase()
                );
                return (
                  <button
                    key={label}
                    type="button"
                    onClick={() => executeSearch(label, presetMeta?.type ?? 'auto')}
                    disabled={loading}
                    className="w-full min-h-[42px] lg:min-h-[34px] flex items-center justify-between gap-2 px-2.5 py-2 text-start text-xs rounded-md text-slate-700 hover:bg-slate-100 hover:text-slate-900 transition-colors disabled:opacity-50"
                  >
                    <span className="font-medium truncate">{label}</span>
                    <span className="text-[11px] text-slate-400 shrink-0">
                      {presetMeta
                        ? lang === 'ar'
                          ? presetMeta.hintAr
                          : presetMeta.hintEn
                        : lang === 'ar'
                          ? 'ملاحة'
                          : 'Maritime'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="border-t border-slate-200 pt-5 space-y-2">
            <p className="px-2.5 text-xs font-semibold text-slate-400">
              {lang === 'ar' ? 'لغة الواجهة' : 'Interface Language'}
            </p>
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => setLang('ar')}
                className={`min-h-[38px] lg:min-h-[32px] py-1.5 text-xs font-medium rounded transition-colors ${
                  lang === 'ar'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                العربية
              </button>
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`min-h-[38px] lg:min-h-[32px] py-1.5 text-xs font-medium rounded transition-colors ${
                  lang === 'en'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                English
              </button>
            </div>
          </div>

          {!isSmallScreen && (
            <div className="border-t border-slate-200 pt-5 space-y-2">
              <p className="px-2.5 text-xs font-semibold text-slate-400">
                {lang === 'ar' ? 'وضع العرض والمعاينة' : 'Display Mode'}
              </p>
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-md">
                <button
                  type="button"
                  onClick={() => {
                    setMobilePreview(false);
                    setMobileMenuOpen(false);
                  }}
                  className={`min-h-[36px] lg:min-h-[32px] inline-flex items-center justify-center gap-1 py-1.5 text-xs font-medium rounded transition-colors ${
                    !mobilePreview
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Monitor className="w-3.5 h-3.5" />
                  <span>{lang === 'ar' ? 'كمبيوتر' : 'Desktop'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobilePreview(true);
                    setMobileMenuOpen(false);
                  }}
                  className={`min-h-[36px] lg:min-h-[32px] inline-flex items-center justify-center gap-1 py-1.5 text-xs font-medium rounded transition-colors ${
                    mobilePreview
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>{lang === 'ar' ? 'موبايل' : 'Mobile'}</span>
                </button>
              </div>
            </div>
          )}

          {authReady && (
            <div className="border-t border-slate-200 pt-5 space-y-2.5">
              <p className="px-2.5 text-xs font-semibold text-slate-400">
                {lang === 'ar' ? 'حساب المالك والإدارة' : 'Owner & Account'}
              </p>
              {!user ? (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthError(null);
                      signInWithGoogle().catch((err) => {
                        setAuthError(
                          err instanceof Error ? err.message : 'Sign-in failed'
                        );
                      });
                    }}
                    className="w-full min-h-[42px] lg:min-h-[36px] flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-white bg-cyan-900 hover:bg-cyan-950 rounded-md transition-colors"
                  >
                    <LogIn className="w-3.5 h-3.5 shrink-0" />
                    <span>{lang === 'ar' ? 'دخول المالك (Google)' : 'Owner Sign In'}</span>
                  </button>
                  {authError && (
                    <p className="px-1 text-[11px] text-red-700 leading-snug">
                      {authError}
                    </p>
                  )}
                </div>
              ) : (
                <div className="px-2.5 py-2.5 bg-slate-50 border border-slate-200 rounded-md space-y-2">
                  <div className="text-[11px] font-mono text-slate-800 truncate" dir="ltr">
                    {user.email}
                  </div>
                  <div className="text-[11px] font-semibold text-emerald-700">
                    {userRole === 'owner'
                      ? lang === 'ar'
                        ? 'مالك الموقع · تحكم كامل'
                        : 'Owner · Full Control'
                      : userRole === 'admin'
                        ? lang === 'ar'
                          ? 'مشرف السجل'
                          : 'Admin'
                        : lang === 'ar'
                          ? 'عضو مسجل'
                          : 'Member'}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      signOutAccount().catch(() => {});
                    }}
                    className="w-full min-h-[38px] lg:min-h-[32px] inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded transition-colors"
                  >
                    <LogOut className="w-3 h-3" />
                    <span>{lang === 'ar' ? 'تسجيل الخروج' : 'Sign Out'}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="border-t border-slate-200 pt-4 px-2.5 space-y-1 text-[11px] text-slate-500">
            <div className="font-semibold text-slate-700">
              {lang === 'ar' ? 'شركة ليوبارد مارين' : 'Leopard Marine'}
            </div>
            <p className="leading-relaxed">
              {lang === 'ar'
                ? 'منصة استخبارات بحرية خاصة وتحت إشراف شركة ليوبارد مارين.'
                : 'Private platform under the supervision of Leopard Marine.'}
            </p>
          </div>
        </aside>

        {/* Main Content Area */}
        <main
          className={`flex-1 min-w-0 ${
            isContainedPreview
              ? 'p-3.5 pb-6 space-y-4'
              : 'p-3.5 sm:p-6 lg:p-8 pb-24 md:pb-8 space-y-5 sm:space-y-6'
          }`}
        >
          {view === 'verify' && (
            <DirectVerifierView
              lang={lang}
              isMobile={isMobile}
              contained={isContainedPreview}
              activeTab={verifierTab}
              onTabChange={setVerifierTab}
            />
          )}

          {view === 'directory' && (
            <SavedDirectoryView
              entries={savedEntries}
              lang={lang}
              isMobile={isMobile}
              onOpenEntry={(entryResult) => {
                setResult(entryResult);
                setQuery(entryResult.query);
                setView('discover');
              }}
              onDeleteEntry={handleDeleteDirectoryEntry}
              onGoSearch={() => setView('discover')}
            />
          )}

          {view === 'owner' && (
            <OwnerControlCenter
              lang={lang}
              user={user}
              userRole={userRole}
              settings={siteSettings}
              entries={savedEntries}
              onSettingsUpdated={(next) => setSiteSettings(next)}
              onEntrySaved={() => {
                if (user && user.emailVerified) {
                  loadCloudDirectory(user, userRole);
                }
              }}
              onOpenEntry={(entryResult) => {
                setResult(entryResult);
                setQuery(entryResult.query);
                setView('discover');
              }}
              onDeleteEntry={handleDeleteDirectoryEntry}
            />
          )}

          {view === 'discover' && (
            <>
              {/* Command Search Hero */}
              <section className="bg-slate-950 text-white border border-slate-800 rounded-lg p-4 sm:p-8 space-y-4 sm:space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-2 max-w-3xl">
                    <p className="text-xs font-medium text-cyan-300">
                      {lang === 'ar'
                        ? 'منصة خاصة · تحت إشراف شركة ليوبارد مارين'
                        : 'Private Maritime Platform · Supervised by Leopard Marine'}
                    </p>
                    <h1
                      className={`${
                        isMobile ? 'text-xl' : 'text-xl sm:text-3xl'
                      } font-bold text-white tracking-tight leading-snug`}
                      style={{ textWrap: 'balance', letterSpacing: '0.005em' }}
                    >
                      {lang === 'ar' ? siteSettings.heroTitleAr : siteSettings.heroTitleEn}
                    </h1>
                    <p className={`${isMobile ? 'text-xs' : 'text-xs sm:text-sm'} text-slate-300 leading-relaxed`}>
                      {lang === 'ar'
                        ? siteSettings.heroSubtitleAr || DEFAULT_SITE_SETTINGS.heroSubtitleAr
                        : siteSettings.heroSubtitleEn || DEFAULT_SITE_SETTINGS.heroSubtitleEn}
                    </p>
                  </div>

                  {/* Interactive Segmented Mode Selector */}
                  <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-md max-w-full overflow-x-auto no-scrollbar shrink-0">
                    {(
                      [
                        { id: 'auto', ar: 'كشف تلقائي', en: 'Auto' },
                        { id: 'vessel', ar: 'اسم سفينة / IMO', en: 'Vessel / IMO' },
                        { id: 'company', ar: 'شركة ملاحة', en: 'Company' },
                      ] as const
                    ).map((mode) => (
                      <button
                        key={mode.id}
                        type="button"
                        onClick={() => setQueryMode(mode.id)}
                        className={`min-h-[38px] sm:min-h-[32px] px-3 py-1.5 text-xs font-medium rounded transition-colors duration-150 whitespace-nowrap shrink-0 ${
                          queryMode === mode.id
                            ? 'bg-white text-slate-950'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {lang === 'ar' ? mode.ar : mode.en}
                      </button>
                    ))}
                  </div>
                </div>

                <form
                  onSubmit={handleFormSubmit}
                  className={`flex ${isMobile ? 'flex-col gap-2.5' : 'flex-col sm:flex-row gap-2.5 sm:gap-3'}`}
                >
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder={
                        lang === 'ar'
                          ? 'مثال: MSC Gülsün أو Bahri أو Maersk أو IMO 9839430...'
                          : 'e.g. MSC Gülsün, Bahri, Oldendorff Carriers, or IMO 9839430...'
                      }
                      className="w-full h-12 ps-10 pe-4 py-3 text-sm bg-white border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-400/50"
                    />
                  </div>
                  <select
                    value={searchDepartment}
                    onChange={(e) => setSearchDepartment(e.target.value as DepartmentFilter)}
                    aria-label={lang === 'ar' ? 'القسم المستهدف' : 'Target Department'}
                    className="h-12 px-3 py-2 text-xs sm:text-sm font-medium bg-white border border-slate-200 rounded-md text-slate-800 focus:outline-none focus:ring-2 focus:ring-cyan-400/50 shrink-0"
                  >
                    {(Object.keys(DEPT_LABELS) as DepartmentFilter[]).map((key) => (
                      <option key={key} value={key}>
                        {key === 'all'
                          ? lang === 'ar'
                            ? 'القسم: كل الأقسام'
                            : 'Dept: All'
                          : lang === 'ar'
                            ? DEPT_LABELS[key].ar
                            : DEPT_LABELS[key].en}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    disabled={loading || !query.trim()}
                    className="h-12 inline-flex items-center justify-center gap-2 px-6 py-3 text-sm font-semibold text-white bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 rounded-md transition-colors duration-150 whitespace-nowrap shrink-0"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>{lang === 'ar' ? 'جاري البحث والتحقق...' : 'Researching...'}</span>
                      </>
                    ) : (
                      <>
                        <Search className="w-4 h-4" />
                        <span>{lang === 'ar' ? 'بحث وتحقق' : 'Search & Verify'}</span>
                      </>
                    )}
                  </button>
                </form>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-slate-400 pt-1">
                  <span>{lang === 'ar' ? 'تجربة سريعة:' : 'Try now:'}</span>
                  {siteSettings.presetQueries.slice(0, 5).map((label, idx) => {
                    const presetMeta = PRESET_QUERIES.find(
                      (p) => p.label.toLowerCase() === label.toLowerCase()
                    );
                    return (
                      <span key={label} className="inline-flex items-center gap-3">
                        {idx > 0 && <span aria-hidden="true" className="text-slate-600">·</span>}
                        <button
                          type="button"
                          disabled={loading}
                          onClick={() => executeSearch(label, presetMeta?.type ?? 'auto')}
                          className="text-slate-200 hover:text-cyan-300 underline underline-offset-4 decoration-slate-700 hover:decoration-cyan-400 transition-colors duration-150 whitespace-nowrap"
                        >
                          {label}
                        </button>
                      </span>
                    );
                  })}
                </div>

                {error && (
                  <div className="flex items-center gap-2.5 p-3.5 text-sm text-red-200 bg-red-950/60 border border-red-800/80 rounded-md">
                    <ShieldAlert className="w-4 h-4 shrink-0" />
                    <span>{error}</span>
                  </div>
                )}
              </section>

              {/* Loading Skeleton State */}
              {loading && (
                <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-5">
                  <div className="flex items-center gap-3 text-sm font-medium text-cyan-900">
                    <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                    <span>{loadingMessages[loadingStage]}</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
                    {[1, 2, 3, 4].map((i) => (
                      <div key={i} className="h-16 bg-slate-100 rounded-md" />
                    ))}
                  </div>
                  <div className="space-y-2.5 pt-2">
                    {[1, 2, 3, 4, 5].map((i) => (
                      <div key={i} className="h-11 bg-slate-100 rounded-md" />
                    ))}
                  </div>
                </section>
              )}

              {/* Empty / Welcome Overview Split (when no search result yet) */}
              {!loading && !result && (
                <section className={`grid gap-5 items-stretch ${isMobile ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-12 sm:gap-6'}`}>
                  <div className={`${isMobile ? '' : 'lg:col-span-7 sm:p-8'} bg-white border border-slate-200 rounded-lg p-4 flex flex-col justify-between space-y-5 sm:space-y-6`}>
                    <div className="space-y-3">
                      <p className="text-xs font-semibold text-cyan-800">
                        {lang === 'ar'
                          ? 'تحقق متعدد الطبقات · بدون تخمين عشوائي'
                          : 'Multi-Layer Verification · Zero Guesswork'}
                      </p>
                      <h2
                        className={`${isMobile ? 'text-lg' : 'text-lg sm:text-2xl'} font-bold text-slate-900 leading-snug`}
                        style={{ textWrap: 'balance' }}
                      >
                        {lang === 'ar'
                          ? 'من اسم السفينة أو الشركة إلى إيميلات حقيقية ومفحوصة تقنياً'
                          : 'From Vessel Name or Fleet Operator to Verified Corporate Emails'}
                      </h2>
                      <p className="text-sm text-slate-600 leading-relaxed">
                        {lang === 'ar'
                          ? 'عند البحث عن سفينة، يربط النظام المركب تلقائياً بالمالك المسجل والمدير الفني (ISM Manager) والمشغل التجاري، ثم يمسح الموقع الرسمي ونتائج محرك البحث الحي ويفحص كل بريد عبر سجلات DNS وMX وخوادم SMTP.'
                          : 'When you query a vessel, Marsa resolves its Registered Owner, ISM/Technical Manager, and Commercial Operator, crawls live official contact pages, searches public maritime citations, and verifies each email via real DNS MX, SPF, DMARC, and SMTP checks.'}
                      </p>
                    </div>

                    <div className="divide-y divide-slate-100 border-t border-slate-200 text-xs">
                      {[
                        {
                          num: '01',
                          titleAr: 'ربط السفن بالمديرين',
                          titleEn: 'Vessel-to-Manager Resolution',
                          descAr: 'تحديد رقم IMO والعلم والشركة المشغلة والمدير الفني الفعلي.',
                          descEn: 'Resolves IMO, flag, registered owner, and ISM technical manager.',
                        },
                        {
                          num: '02',
                          titleAr: 'مسح مباشر للموقع الرسمي وخرائط الموقع',
                          titleEn: 'Live Official Site & Sitemap Crawl',
                          descAr: 'استخراج مباشر لإيميلات الإدارة والمشتريات والتأجير والأطقم.',
                          descEn: 'Extracts published management, procurement, chartering, and crewing desks.',
                        },
                        {
                          num: '03',
                          titleAr: 'فحص خادم البريد وسجلات MX',
                          titleEn: 'Real DNS MX & SMTP Probe',
                          descAr: 'التحقق من وجود خادم بريد حقيقي وسجلات SPF وDMARC.',
                          descEn: 'Checks live MX mail exchangers, SPF, DMARC, and SMTP status.',
                        },
                        {
                          num: '04',
                          titleAr: 'فصل الموثق عن الصيغ القياسية',
                          titleEn: 'Strict Citation Separation',
                          descAr: 'تمييز الإيميلات المنشورة علناً عن صيغ المراسلة المؤسسية النشطة.',
                          descEn: 'Clearly distinguishes published addresses from active corporate desk patterns.',
                        },
                      ].map((step) => (
                        <div key={step.num} className="py-3 flex items-baseline gap-3.5">
                          <span className="font-mono tabular-nums text-xs font-semibold text-cyan-800 shrink-0">
                            {step.num}.
                          </span>
                          <div className="space-y-0.5">
                            <div className="font-semibold text-slate-900">
                              {lang === 'ar' ? step.titleAr : step.titleEn}
                            </div>
                            <p className="text-slate-600">
                              {lang === 'ar' ? step.descAr : step.descEn}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className={`${isMobile ? 'min-h-[240px]' : 'lg:col-span-5 min-h-[280px]'} relative bg-slate-950 border border-slate-200 rounded-lg overflow-hidden flex flex-col`}>
                    {!vesselImgError ? (
                      <>
                        <img
                          src="/src/assets/images/maritime_cargo_vessel_1796756941607.jpg"
                          alt={
                            lang === 'ar'
                              ? 'سفينة شحن تجارية في عرض البحر'
                              : 'Commercial container ship navigating open ocean'
                          }
                          referrerPolicy="no-referrer"
                          onError={() => setVesselImgError(true)}
                          className="w-full h-72 lg:h-full object-cover"
                        />
                        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/90 via-slate-950/45 to-transparent p-6 pt-16 text-white">
                          <p className="text-xs text-cyan-200 font-medium">
                            {lang === 'ar'
                              ? 'قاعدة الاستخبارات البحرية · DNS MX & SMTP'
                              : 'Maritime Intelligence · DNS MX & SMTP'}
                          </p>
                          <p className="text-base font-semibold text-white mt-1 leading-snug">
                            {lang === 'ar'
                              ? 'وصول مباشر لإدارات المشتريات والتأجير والعمليات في شركات الشحن العالمية.'
                              : 'Direct verified access to procurement, chartering, and fleet operations desks.'}
                          </p>
                        </div>
                      </>
                    ) : (
                      <div className="w-full h-72 lg:h-full bg-gradient-to-br from-slate-900 to-cyan-950 flex flex-col items-center justify-center p-6 text-white gap-3">
                        <Anchor className="w-10 h-10 text-cyan-300" />
                        <span className="text-sm font-medium text-slate-200">
                          {lang === 'ar' ? 'استخبارات الأسطول البحري' : 'Maritime Fleet Intelligence'}
                        </span>
                      </div>
                    )}
                  </div>
                </section>
              )}

              {/* Populated Maritime Result View */}
              {!loading && result && (
                <div className="space-y-6">
                  {/* Company & Vessel Header Summary */}
                  <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-5">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <span>
                            {result.vessel
                              ? lang === 'ar'
                                ? 'ملف سفينة وشركة مشغلة'
                                : 'Vessel & Operator Intelligence'
                              : lang === 'ar'
                                ? 'ملف شركة ملاحة بحرية'
                                : 'Shipping Company Intelligence'}
                          </span>
                          {result.company.maritimeSector && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{result.company.maritimeSector}</span>
                            </>
                          )}
                          {(result.company.headquarters || result.company.country) && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>
                                {[result.company.headquarters, result.company.country]
                                  .filter(Boolean)
                                  .join(', ')}
                              </span>
                            </>
                          )}
                          {result.activeEngines && result.activeEngines.length > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span dir="ltr">{result.activeEngines.join(' + ')}</span>
                            </>
                          )}
                        </div>

                        <h2 className="text-lg sm:text-2xl font-bold text-slate-900">
                          {result.company.companyName}
                          {result.company.companyNameAr &&
                            result.company.companyNameAr !== result.company.companyName && (
                              <span className="text-slate-500 font-medium text-base sm:text-lg ms-2">
                                ({result.company.companyNameAr})
                              </span>
                            )}
                        </h2>

                        <div className="flex flex-wrap items-center gap-3 sm:gap-4 text-xs text-slate-600 pt-1">
                          {result.company.officialWebsite && (
                            <a
                              href={
                                /^https?:\/\//i.test(result.company.officialWebsite)
                                  ? result.company.officialWebsite
                                  : `https://${result.company.officialWebsite}`
                              }
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-mono text-cyan-800 hover:underline"
                              dir="ltr"
                            >
                              <Globe className="w-3.5 h-3.5" />
                              <span>{result.company.officialDomain || result.company.officialWebsite}</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                          {result.company.corporateEmailPattern && (
                            <span className="text-slate-500" dir="ltr">
                              {lang === 'ar' ? 'النمط المؤسسي: ' : 'Pattern: '}
                              <span className="font-mono text-slate-800">
                                {result.company.corporateEmailPattern}
                              </span>
                            </span>
                          )}
                          {result.company.fleetSummary && (
                            <span className="text-slate-500">
                              {lang === 'ar' ? 'الأسطول: ' : 'Fleet: '}
                              <span className="font-medium text-slate-800" dir="ltr">
                                {result.company.fleetSummary}
                              </span>
                            </span>
                          )}
                          {result.company.parentGroup && (
                            <span className="text-slate-500">
                              {lang === 'ar' ? 'المجموعة المالكة (UBO): ' : 'Parent Group: '}
                              <span className="font-medium text-slate-800">
                                {result.company.parentGroup}
                              </span>
                            </span>
                          )}
                          {result.company.beneficialOwners &&
                            result.company.beneficialOwners.length > 0 &&
                            result.company.beneficialOwners.join(', ') !==
                              result.company.parentGroup && (
                              <span className="text-slate-500">
                                {lang === 'ar' ? 'الملاك المستفيدون (PSC): ' : 'Beneficial Owners: '}
                                <span className="font-medium text-slate-800">
                                  {result.company.beneficialOwners.join(' · ')}
                                </span>
                              </span>
                            )}
                          {result.company.leiCode && (
                            <span className="text-slate-500 font-mono tabular-nums" dir="ltr">
                              LEI: {result.company.leiCode}
                            </span>
                          )}
                          {result.company.ukCompanyNumber && (
                            <span className="text-slate-500 font-mono tabular-nums" dir="ltr">
                              UK Co: {result.company.ukCompanyNumber}
                            </span>
                          )}
                          {result.company.sanctionsScreening &&
                            result.company.sanctionsScreening !== 'Not checked' && (
                              <span
                                className={
                                  /^ALERT/i.test(result.company.sanctionsScreening)
                                    ? 'font-semibold text-rose-700'
                                    : 'font-medium text-emerald-700'
                                }
                              >
                                {/^ALERT/i.test(result.company.sanctionsScreening)
                                  ? lang === 'ar'
                                    ? `تنبيه عقوبات: ${result.company.sanctionsScreening}`
                                    : result.company.sanctionsScreening
                                  : lang === 'ar'
                                    ? 'الفحص الأمني: سليمة (OFAC / UN)'
                                    : result.company.sanctionsScreening}
                              </span>
                            )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
                        <button
                          type="button"
                          onClick={handleToggleSave}
                          className={`w-full sm:w-auto min-h-[42px] sm:min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                            isCurrentSaved
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                              : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {isCurrentSaved ? (
                            <>
                              <BookmarkCheck className="w-3.5 h-3.5" />
                              <span>{lang === 'ar' ? 'محفوظ في السجل' : 'Saved'}</span>
                            </>
                          ) : (
                            <>
                              <Bookmark className="w-3.5 h-3.5" />
                              <span>{lang === 'ar' ? 'حفظ في السجل' : 'Save Record'}</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>

                    {(result.company.overviewAr || result.company.overviewEn) && (
                      <p className="text-sm text-slate-600 leading-relaxed max-w-4xl">
                        {lang === 'ar'
                          ? result.company.overviewAr || result.company.overviewEn
                          : result.company.overviewEn || result.company.overviewAr}
                      </p>
                    )}

                    {/* Vessel Technical Registry Grid (if vessel query) */}
                    {result.vessel && (
                      <div className="border-t border-slate-200 pt-4">
                        <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 mb-3">
                          <Anchor className="w-4 h-4 text-cyan-800" />
                          <span>
                            {lang === 'ar'
                              ? `بيانات السفينة والربط الإداري: ${result.vessel.vesselName}`
                              : `Vessel Registry & Management: ${result.vessel.vesselName}`}
                          </span>
                        </div>
                        <div className={`grid grid-cols-2 ${isMobile ? '' : 'sm:grid-cols-4'} gap-3 text-xs`}>
                          <MetricCell
                            label="IMO"
                            value={result.vessel.imoNumber || '—'}
                            mono
                          />
                          <MetricCell
                            label={lang === 'ar' ? 'نوع السفينة' : 'Vessel Type'}
                            value={result.vessel.vesselType || '—'}
                          />
                          <MetricCell
                            label={lang === 'ar' ? 'العلم' : 'Flag'}
                            value={result.vessel.flag || '—'}
                          />
                          <MetricCell
                            label="DWT / Build"
                            value={
                              [result.vessel.dwt, result.vessel.buildYear]
                                .filter(Boolean)
                                .join(' · ') || '—'
                            }
                            mono
                          />
                          <MetricCell
                            label={lang === 'ar' ? 'المالك المسجل' : 'Registered Owner'}
                            value={result.vessel.registeredOwner || '—'}
                          />
                          <MetricCell
                            label={lang === 'ar' ? 'المدير الفني (ISM)' : 'ISM / Tech Manager'}
                            value={result.vessel.ismManager || '—'}
                          />
                          <MetricCell
                            label={lang === 'ar' ? 'المشغل التجاري' : 'Commercial Operator'}
                            value={result.vessel.commercialOperator || '—'}
                          />
                          <MetricCell
                            label="MMSI"
                            value={result.vessel.mmsi || '—'}
                            mono
                          />
                          {(result.vessel.callSign || result.vessel.dimensions) && (
                            <MetricCell
                              label={lang === 'ar' ? 'إشارة النداء / الأبعاد' : 'Call Sign / Size'}
                              value={
                                [result.vessel.callSign, result.vessel.dimensions]
                                  .filter(Boolean)
                                  .join(' · ') || '—'
                              }
                              mono
                            />
                          )}
                          {result.vessel.grossTonnage && (
                            <MetricCell
                              label={lang === 'ar' ? 'الحمولة الإجمالية (GT)' : 'Gross Tonnage'}
                              value={result.vessel.grossTonnage}
                              mono
                            />
                          )}
                          {result.vessel.beneficialOwner && (
                            <MetricCell
                              label={lang === 'ar' ? 'المالك المستفيد (UBO)' : 'Beneficial Owner'}
                              value={result.vessel.beneficialOwner}
                            />
                          )}
                          {result.vessel.sanctionsStatus && (
                            <MetricCell
                              label={lang === 'ar' ? 'فحص العقوبات الدولية' : 'Sanctions Check'}
                              tone={
                                /^ALERT/i.test(result.vessel.sanctionsStatus)
                                  ? 'alert'
                                  : /clear|not sanctioned/i.test(result.vessel.sanctionsStatus)
                                    ? 'good'
                                    : 'default'
                              }
                              value={
                                /^ALERT/i.test(result.vessel.sanctionsStatus)
                                  ? result.vessel.sanctionsStatus
                                  : /clear|not sanctioned/i.test(result.vessel.sanctionsStatus)
                                    ? lang === 'ar'
                                      ? 'سليمة · غير مدرجة (OFAC / UN / قوائم دولية)'
                                      : result.vessel.sanctionsStatus
                                    : result.vessel.sanctionsStatus
                              }
                            />
                          )}
                          {(result.vessel.aisRiskNoteAr || result.vessel.aisRiskNoteEn) && (
                            <MetricCell
                              label={lang === 'ar' ? 'تحليل سلوك إشارة AIS' : 'AIS Behavioral Check'}
                              tone={
                                result.vessel.aisRiskStatus === 'dark_alert'
                                  ? 'alert'
                                  : result.vessel.aisRiskStatus === 'delayed'
                                    ? 'warn'
                                    : result.vessel.aisRiskStatus === 'active'
                                      ? 'good'
                                      : 'default'
                              }
                              value={
                                (lang === 'ar'
                                  ? result.vessel.aisRiskNoteAr || result.vessel.aisRiskNoteEn
                                  : result.vessel.aisRiskNoteEn || result.vessel.aisRiskNoteAr) ||
                                '—'
                              }
                            />
                          )}
                          {result.vessel.aisPosition && (
                            <MetricCell
                              label={lang === 'ar' ? 'الموقع الملاحي (AIS)' : 'AIS Position'}
                              value={
                                result.vessel.aisLastReport
                                  ? `${result.vessel.aisPosition} (${result.vessel.aisLastReport})`
                                  : result.vessel.aisPosition
                              }
                            />
                          )}
                          {result.vessel.destination && (
                            <MetricCell
                              label={lang === 'ar' ? 'الوجهة القادمة (ETA)' : 'Destination / ETA'}
                              value={
                                result.vessel.eta
                                  ? `${result.vessel.destination} · ${result.vessel.eta}`
                                  : result.vessel.destination
                              }
                            />
                          )}
                          {result.vessel.lastPort && (
                            <MetricCell
                              label={lang === 'ar' ? 'آخر ميناء مغادرة' : 'Last Port'}
                              value={result.vessel.lastPort}
                            />
                          )}
                          {result.vessel.speedDraught && (
                            <MetricCell
                              label={lang === 'ar' ? 'السرعة والغاطس' : 'Speed & Draught'}
                              value={result.vessel.speedDraught}
                              mono
                            />
                          )}
                          {result.vessel.classSociety && (
                            <MetricCell
                              label={lang === 'ar' ? 'هيئة التصنيف' : 'Class Society'}
                              value={result.vessel.classSociety}
                            />
                          )}
                          {result.vessel.piClub && (
                            <MetricCell
                              label={lang === 'ar' ? 'نادي التأمين (P&I Club)' : 'P&I Club'}
                              value={result.vessel.piClub}
                            />
                          )}
                          {result.vessel.shipbuilder && (
                            <MetricCell
                              label={lang === 'ar' ? 'حوض البناء' : 'Shipbuilder'}
                              value={result.vessel.shipbuilder}
                            />
                          )}
                          {result.vessel.pscSummary && (
                            <MetricCell
                              label={lang === 'ar' ? 'التفتيش البحري (PSC)' : 'PSC / MOU'}
                              value={result.vessel.pscSummary}
                            />
                          )}
                        </div>
                        {result.vessel.ownershipChain &&
                          result.vessel.ownershipChain.length > 0 && (
                            <div className="mt-3 px-3 py-2 bg-slate-50 border border-slate-200 rounded text-xs">
                              <span className="font-semibold text-slate-700 me-2">
                                {lang === 'ar'
                                  ? 'سلسلة الملكية والإدارة:'
                                  : 'Ownership & Management Chain:'}
                              </span>
                              <span className="text-slate-600" dir="ltr">
                                {result.vessel.ownershipChain.join('  →  ')}
                              </span>
                            </div>
                          )}
                        {result.vessel.portCallHistory &&
                          result.vessel.portCallHistory.length > 0 && (
                            <div className="mt-3 px-3 py-2 bg-slate-50 border border-slate-200 rounded text-xs">
                              <span className="font-semibold text-slate-700 me-2">
                                {lang === 'ar'
                                  ? 'سجل الموانئ الأخيرة (12 شهراً):'
                                  : 'Recent Port Calls (12m):'}
                              </span>
                              <span className="text-slate-600" dir="ltr">
                                {result.vessel.portCallHistory.join(' · ')}
                              </span>
                            </div>
                          )}
                      </div>
                    )}

                    {/* Live Mail Server & Verification KPI Strip */}
                    <div
                      className={`border border-slate-200 rounded-md bg-slate-50/70 grid grid-cols-2 ${
                        isMobile
                          ? 'divide-y divide-slate-200'
                          : 'sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x rtl:divide-x-reverse divide-slate-200'
                      } text-xs`}
                    >
                      <div className="p-3.5">
                        <div className="text-slate-500">
                          {lang === 'ar' ? 'خوادم البريد (DNS MX)' : 'Mail Infrastructure'}
                        </div>
                        <div className="font-semibold text-slate-900 mt-1 flex items-center gap-1.5">
                          <Server className="w-3.5 h-3.5 text-cyan-800 shrink-0" />
                          <span className="truncate">
                            {result.domainHealth?.hasMxRecords
                              ? result.domainHealth.mailProvider
                              : lang === 'ar'
                                ? 'غير متوفر / غير محدد'
                                : 'No MX / Unknown'}
                          </span>
                        </div>
                      </div>

                      <div className="p-3.5">
                        <div className="text-slate-500">
                          {lang === 'ar' ? 'حماية النطاق' : 'Domain Auth'}
                        </div>
                        <div className="font-mono font-semibold text-slate-900 mt-1 tabular-nums">
                          {result.domainHealth
                            ? `${result.domainHealth.hasSpf ? 'SPF ✓' : 'SPF —'} · ${
                                result.domainHealth.hasDmarc ? 'DMARC ✓' : 'DMARC —'
                              }`
                            : '—'}
                        </div>
                      </div>

                      <div className="p-3.5">
                        <div className="text-slate-500">
                          {lang === 'ar' ? 'الإيميلات المكتشفة' : 'Discovered Emails'}
                        </div>
                        <div className="text-sm font-bold text-emerald-700 mt-1 tabular-nums">
                          {stats.withEmail}{' '}
                          <span className="text-xs text-slate-500 font-normal">
                            {lang === 'ar' ? `من أصل ${stats.total}` : `of ${stats.total} contacts`}
                          </span>
                        </div>
                      </div>

                      <div className="p-3.5">
                        <div className="text-slate-500">
                          {lang === 'ar' ? 'صفحات الشركة المفحوصة' : 'Live Site Pages Crawled'}
                        </div>
                        <div className="text-sm font-bold text-slate-900 mt-1 tabular-nums">
                          {result.crawledPages.length}{' '}
                          <span className="text-xs text-slate-500 font-normal">
                            ({result.directCrawlEmails.length}{' '}
                            {lang === 'ar' ? 'إيميل مستخرج' : 'direct emails'})
                          </span>
                        </div>
                      </div>
                    </div>
                  </section>

                  {/* Contacts & Discovered Emails Grid */}
                  <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                    <div className="p-4 sm:p-5 border-b border-slate-200 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h3 className="text-base font-semibold text-slate-900">
                            {lang === 'ar'
                              ? 'جهات الاتصال والإيميلات المكتشفة'
                              : 'Discovered Contacts & Corporate Emails'}
                          </h3>
                          <p className="text-xs text-slate-500 mt-0.5">
                            {lang === 'ar'
                              ? 'تم استخراج الإيميلات من الموقع الرسمي وملفات PDF وبطاقات الاتصال وسجلات الأرشيف وأنماط النطاق.'
                              : 'Emails extracted from official pages, PDFs, vCards, archives, signatures, and corporate domain patterns.'}
                          </p>
                        </div>

                        <div className="relative w-full sm:w-64">
                          <Search className="w-3.5 h-3.5 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={contactSearch}
                            onChange={(e) => setContactSearch(e.target.value)}
                            placeholder={
                              lang === 'ar'
                                ? 'بحث في الأسماء أو الإيميلات...'
                                : 'Filter contacts or emails...'
                            }
                            className="w-full min-h-[42px] sm:min-h-[34px] ps-8 pe-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:border-cyan-800"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3">
                        {/* Verdict & Priority Filter Tabs */}
                        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md max-w-full overflow-x-auto no-scrollbar">
                          {(
                            [
                              { id: 'all', ar: 'الكل', en: 'All' },
                              { id: 'mgmt_proc', ar: 'الإدارة والمشتريات', en: 'Mgmt & Procurement' },
                              { id: 'with_email', ar: 'لديهم بريد إلكتروني', en: 'With Email' },
                            ] as const
                          ).map((tab) => (
                            <button
                              key={tab.id}
                              type="button"
                              onClick={() => setVerdictFilter(tab.id)}
                              className={`min-h-[36px] sm:min-h-[28px] px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                                verdictFilter === tab.id
                                  ? 'bg-white text-slate-900 shadow-xs'
                                  : 'text-slate-600 hover:text-slate-900'
                              }`}
                            >
                              {lang === 'ar' ? tab.ar : tab.en}
                            </button>
                          ))}
                        </div>

                        {/* Department Filter */}
                        <div className="flex items-center gap-2 w-full sm:w-auto">
                          <label className="text-xs text-slate-500 shrink-0">
                            {lang === 'ar' ? 'القسم:' : 'Dept:'}
                          </label>
                          <select
                            value={deptFilter}
                            onChange={(e) => setDeptFilter(e.target.value as DepartmentFilter)}
                            className="flex-1 sm:flex-initial min-h-[40px] sm:min-h-[32px] px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-800 focus:outline-none focus:border-cyan-800"
                          >
                            {(Object.keys(DEPT_LABELS) as DepartmentFilter[]).map((key) => (
                              <option key={key} value={key}>
                                {lang === 'ar' ? DEPT_LABELS[key].ar : DEPT_LABELS[key].en}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>

                    {filteredContacts.length === 0 ? (
                      <div className="p-10 text-center text-sm text-slate-500">
                        {lang === 'ar'
                          ? 'لا توجد نتائج مطابقة للتصفية الحالية.'
                          : 'No contacts match the current filters.'}
                      </div>
                    ) : (
                      <>
                        {/* Mobile Contact Card List */}
                        <div className={isMobile ? 'divide-y divide-slate-200' : 'md:hidden divide-y divide-slate-200'}>
                          {filteredContacts.map((contact) => {
                            const deptLabel =
                              DEPT_LABELS[contact.department]?.[lang] ?? contact.department;
                            return (
                              <div key={contact.id} className="p-4 space-y-3">
                                <div className="min-w-0">
                                  <div className="font-semibold text-sm text-slate-900 leading-snug">
                                    {lang === 'ar' && contact.nameAr
                                      ? `${contact.name} · ${contact.nameAr}`
                                      : contact.name}
                                  </div>
                                  <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-1.5">
                                    <span>
                                      {lang === 'ar' && contact.roleAr
                                        ? contact.roleAr
                                        : contact.role}
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    <span>{deptLabel}</span>
                                  </div>
                                </div>

                                {contact.email ? (
                                  <div
                                    className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-md ps-3 pe-1.5 py-1.5"
                                    dir="ltr"
                                  >
                                    <span className="font-mono text-xs font-medium text-slate-900 break-all">
                                      {contact.email}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleCopyEmail(contact.email!)}
                                      className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center text-slate-500 hover:text-slate-900 bg-white border border-slate-200 rounded transition-colors shrink-0"
                                      title={lang === 'ar' ? 'نسخ البريد' : 'Copy email'}
                                      aria-label={lang === 'ar' ? 'نسخ البريد' : 'Copy email'}
                                    >
                                      {copiedEmail === contact.email ? (
                                        <Check className="w-4 h-4 text-emerald-600" />
                                      ) : (
                                        <Copy className="w-4 h-4" />
                                      )}
                                    </button>
                                  </div>
                                ) : (
                                  <div className="text-xs text-slate-400 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
                                    {lang === 'ar'
                                      ? 'غير منشور علناً (حماية الخصوصية)'
                                      : 'Not publicly published'}
                                  </div>
                                )}

                                {contact.emailSignature && (
                                  <div className="bg-cyan-50/40 border border-cyan-200/80 rounded-md p-2.5 space-y-1">
                                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-cyan-950">
                                      <FileText className="w-3.5 h-3.5 text-cyan-800 shrink-0" />
                                      <span>
                                        {lang === 'ar'
                                          ? 'توقيع المراسل المستخرج:'
                                          : 'Extracted Email Signature:'}
                                      </span>
                                    </div>
                                    <pre
                                      className="text-[11px] font-mono text-slate-700 whitespace-pre-wrap break-words leading-relaxed max-h-24 overflow-hidden"
                                      dir="ltr"
                                    >
                                      {contact.emailSignature}
                                    </pre>
                                  </div>
                                )}

                                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                                    {(contact.directPhone || contact.phone) && (
                                      <a
                                        href={`tel:${(contact.directPhone || contact.phone || '').replace(/[^+\d]/g, '')}`}
                                        className="inline-flex items-center gap-1 font-mono font-medium text-cyan-900 hover:underline tabular-nums py-1"
                                        dir="ltr"
                                      >
                                        <Phone className="w-3 h-3 text-cyan-800 shrink-0" />
                                        <span>{contact.directPhone || contact.phone}</span>
                                      </a>
                                    )}
                                    {contact.sourceUrl && (
                                      <a
                                        href={contact.sourceUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 text-cyan-800 hover:underline whitespace-nowrap py-1"
                                      >
                                        <span>{lang === 'ar' ? 'المصدر' : 'Source'}</span>
                                        <ExternalLink className="w-3 h-3" />
                                      </a>
                                    )}
                                    {contact.linkedinOrProfileUrl && (
                                      <a
                                        href={contact.linkedinOrProfileUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 hover:underline whitespace-nowrap py-1"
                                      >
                                        <span>LinkedIn</span>
                                        <ExternalLink className="w-3 h-3" />
                                      </a>
                                    )}
                                    {!contact.sourceUrl &&
                                      !contact.linkedinOrProfileUrl &&
                                      !contact.phone &&
                                      !contact.directPhone &&
                                      contact.sourceNote && (
                                        <span className="text-slate-400">{contact.sourceNote}</span>
                                      )}
                                  </div>

                                  {(contact.emailSignature || contact.directPhone || contact.phone || contact.verification) && (
                                    <button
                                      type="button"
                                      onClick={() => setInspectedContact(contact)}
                                      className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-cyan-900 bg-cyan-50 border border-cyan-200 hover:bg-cyan-100 rounded-md transition-colors whitespace-nowrap"
                                    >
                                      {contact.emailSignature
                                        ? lang === 'ar'
                                          ? 'عرض التوقيع'
                                          : 'View Signature'
                                        : lang === 'ar'
                                          ? 'التفاصيل'
                                          : 'Details'}
                                    </button>
                                  )}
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
                              <th className="py-3 px-4 text-start">
                                {lang === 'ar' ? 'الاسم / المكتب والمنصب' : 'Name / Role'}
                              </th>
                              <th className="py-3 px-4 text-start">
                                {lang === 'ar' ? 'البريد الإلكتروني' : 'Email Address'}
                              </th>
                              <th className="py-3 px-4 text-start">
                                {lang === 'ar' ? 'الهاتف / المصدر' : 'Phone / Source'}
                              </th>
                              <th className="py-3 px-4 text-end">
                                {lang === 'ar' ? 'التفاصيل' : 'Details'}
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200">
                            {filteredContacts.map((contact) => {
                              const deptLabel =
                                DEPT_LABELS[contact.department]?.[lang] ?? contact.department;
                              return (
                                <tr
                                  key={contact.id}
                                  className="hover:bg-slate-50/80 transition-colors"
                                >
                                  <td className="py-3.5 px-4">
                                    <div className="font-semibold text-slate-900">
                                      {lang === 'ar' && contact.nameAr
                                        ? `${contact.name} · ${contact.nameAr}`
                                        : contact.name}
                                    </div>
                                    <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-1.5">
                                      <span>
                                        {lang === 'ar' && contact.roleAr
                                          ? contact.roleAr
                                          : contact.role}
                                      </span>
                                      <span aria-hidden="true">·</span>
                                      <span>{deptLabel}</span>
                                    </div>
                                  </td>

                                  <td className="py-3.5 px-4">
                                    {contact.email ? (
                                      <div className="flex items-center gap-2" dir="ltr">
                                        <span className="font-mono text-xs font-medium text-slate-900">
                                          {contact.email}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => handleCopyEmail(contact.email!)}
                                          className="p-1 text-slate-400 hover:text-slate-900 rounded transition-colors"
                                          title={lang === 'ar' ? 'نسخ البريد' : 'Copy email'}
                                        >
                                          {copiedEmail === contact.email ? (
                                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                                          ) : (
                                            <Copy className="w-3.5 h-3.5" />
                                          )}
                                        </button>
                                      </div>
                                    ) : (
                                      <span className="text-xs text-slate-400">
                                        {lang === 'ar'
                                          ? 'غير منشور علناً (حماية الخصوصية)'
                                          : 'Not publicly published'}
                                      </span>
                                    )}
                                  </td>

                                  <td className="py-3.5 px-4 text-xs text-slate-600">
                                    <div className="space-y-1">
                                      {(contact.directPhone || contact.phone) && (
                                        <div>
                                          <a
                                            href={`tel:${(contact.directPhone || contact.phone || '').replace(/[^+\d]/g, '')}`}
                                            className="inline-flex items-center gap-1 font-mono font-medium text-cyan-900 hover:underline tabular-nums"
                                            dir="ltr"
                                          >
                                            <Phone className="w-3 h-3 text-cyan-800 shrink-0" />
                                            <span>{contact.directPhone || contact.phone}</span>
                                          </a>
                                        </div>
                                      )}
                                      {contact.emailSignature && (
                                        <button
                                          type="button"
                                          onClick={() => setInspectedContact(contact)}
                                          className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-800 hover:underline whitespace-nowrap"
                                        >
                                          <FileText className="w-3 h-3 shrink-0" />
                                          <span>
                                            {lang === 'ar' ? 'توقيع المراسل متاح' : 'View signature'}
                                          </span>
                                        </button>
                                      )}
                                      <div className="flex items-center gap-3">
                                        {contact.sourceUrl && (
                                          <a
                                            href={contact.sourceUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="inline-flex items-center gap-1 text-cyan-800 hover:underline whitespace-nowrap"
                                          >
                                            <span>{lang === 'ar' ? 'المصدر' : 'Source'}</span>
                                            <ExternalLink className="w-3 h-3" />
                                          </a>
                                        )}
                                        {contact.linkedinOrProfileUrl && (
                                          <a
                                            href={contact.linkedinOrProfileUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 hover:underline whitespace-nowrap"
                                          >
                                            <span>LinkedIn</span>
                                            <ExternalLink className="w-3 h-3" />
                                          </a>
                                        )}
                                        {!contact.sourceUrl &&
                                          !contact.linkedinOrProfileUrl &&
                                          !contact.phone &&
                                          !contact.directPhone &&
                                          !contact.emailSignature && (
                                            <span className="text-slate-400">
                                              {contact.sourceNote || '—'}
                                            </span>
                                          )}
                                      </div>
                                    </div>
                                  </td>

                                  <td className="py-3.5 px-4 text-end">
                                    {contact.emailSignature || contact.directPhone || contact.phone || contact.verification ? (
                                      <button
                                        type="button"
                                        onClick={() => setInspectedContact(contact)}
                                        className="text-xs font-medium text-cyan-800 hover:text-cyan-950 underline underline-offset-4 whitespace-nowrap"
                                      >
                                        {contact.emailSignature
                                          ? lang === 'ar'
                                            ? 'عرض التوقيع'
                                            : 'View Signature'
                                          : lang === 'ar'
                                            ? 'التفاصيل'
                                            : 'Details'}
                                      </button>
                                    ) : (
                                      <span className="text-xs text-slate-300">—</span>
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
                  </section>

                  {/* Grounding Citations, OSINT Tools & Subdomains */}
                  {(result.groundingSources.length > 0 ||
                    result.crawledPages.length > 0 ||
                    (result.subdomains && result.subdomains.length > 0)) && (
                    <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                          <ShieldCheck className="w-4 h-4 text-cyan-800" />
                          <span>
                            {lang === 'ar'
                              ? 'الأدوات والمصادر الحية التي تم الاستناد إليها في البحث'
                              : 'Active Discovery Tools & Live Sources'}
                          </span>
                        </div>
                        {result.osintToolsUsed && result.osintToolsUsed.length > 0 && (
                          <div className="text-[11px] text-slate-500" dir="ltr">
                            {result.osintToolsUsed.join(' · ')}
                          </div>
                        )}
                      </div>

                      {result.subdomains && result.subdomains.length > 0 && (
                        <div className="bg-slate-50 border border-slate-200 rounded-md p-3 space-y-1.5 text-xs">
                          <div className="font-semibold text-slate-700">
                            {lang === 'ar'
                              ? 'النطاقات الفرعية المكتشفة للشركة (crt.sh):'
                              : 'Discovered Corporate Subdomains (crt.sh):'}
                          </div>
                          <div className="flex flex-wrap gap-2" dir="ltr">
                            {result.subdomains.map((sub) => (
                              <a
                                key={sub}
                                href={`https://${sub}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-mono text-cyan-900 hover:underline bg-white border border-slate-200 px-2 py-0.5 rounded"
                              >
                                {sub}
                              </a>
                            ))}
                          </div>
                        </div>
                      )}

                      {result.groundingSources.length > 0 && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
                          {result.groundingSources.map((src, idx) => (
                            <a
                              key={src.url}
                              href={src.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="min-h-[42px] flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 border border-slate-200 rounded hover:border-cyan-800/40 hover:bg-slate-100/70 transition-colors"
                            >
                              <span className="truncate text-slate-700 font-medium">
                                <span className="text-slate-400 tabular-nums me-1.5">
                                  {String(idx + 1).padStart(2, '0')}.
                                </span>
                                {src.title}
                              </span>
                              <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            </a>
                          ))}
                        </div>
                      )}

                      {result.crawledPages.length > 0 && (
                        <div className="pt-2 border-t border-slate-200 text-xs text-slate-500">
                          <span className="font-semibold text-slate-700">
                            {lang === 'ar' ? 'الصفحات الرسمية المفحوصة مباشرة: ' : 'Directly Crawled Pages: '}
                          </span>
                          <span className="font-mono break-all" dir="ltr">
                            {result.crawledPages.join(' · ')}
                          </span>
                        </div>
                      )}
                    </section>
                  )}
                </div>
              )}

              {/* Verification Methodology Section */}
              <section
                id="verification-methodology"
                className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-3"
              >
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <Info className="w-4 h-4 text-cyan-800" />
                  <span>
                    {lang === 'ar'
                      ? 'كيف نضمن واقعية الإيميلات وعدم اختلاق أي بيانات؟'
                      : 'How We Guarantee Real, Non-Fabricated Email Results'}
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  {lang === 'ar'
                    ? 'تجمع المنصة بين تقنيات الكشف المباشر على مواقع الشركات والوثائق العامة والنشرات البحرية لاستخراج الإيميلات وتوقيعات المراسلين وأرقام الهواتف الحقيقية، مع اكتشاف نمط الدومين المؤسسي (أسلوب GetProspect و Seamless.AI) وفحص كل بريد عبر DNS MX وSPF وDMARC وبروتوكول SMTP وCatch-All وحساب درجة ثقة رقمية دقيقة.'
                    : 'Marsa combines live official website and public document crawling to capture verbatim emails, email signatures, and direct phone numbers with automatic corporate pattern detection and multi-layer DNS MX, SPF, DMARC, SMTP, and Catch-All verification.'}
                </p>
              </section>
            </>
          )}

          {/* Private Supervision Footer */}
          <footer className="border-t border-slate-200 pt-4 pb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span>
              {lang === 'ar'
                ? 'منصة خاصة تحت إشراف شركة ليوبارد مارين'
                : 'Private Platform · Supervised by Leopard Marine'}
            </span>
            <span className="text-slate-400">
              {lang === 'ar' ? 'الاستخبارات البحرية والتحقق من البريد' : 'Maritime Fleet & Email Intelligence'}
            </span>
          </footer>
        </main>
      </div>

      {/* Dedicated Mobile Bottom Tab Bar (56px height, total mobile fixed chrome <= 15%) */}
      <nav
        aria-label={lang === 'ar' ? 'التنقل السريع للموبايل' : 'Mobile Navigation'}
        className={`${
          isContainedPreview
            ? 'shrink-0 bg-white border-t border-slate-200'
            : isMobile
              ? 'fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur border-t border-slate-200 pb-safe'
              : 'md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur border-t border-slate-200 pb-safe'
        }`}
      >
        <div className="grid grid-cols-4 h-14">
          <MobileTabButton
            active={view === 'discover'}
            icon={<Ship className="w-4 h-4 shrink-0" />}
            label={lang === 'ar' ? 'بحث' : 'Search'}
            onClick={() => {
              setView('discover');
              setMobileMenuOpen(false);
            }}
          />
          <MobileTabButton
            active={view === 'verify'}
            icon={<Globe className="w-4 h-4 shrink-0" />}
            label={lang === 'ar' ? 'دومين وفحص' : 'Domain'}
            onClick={() => {
              setVerifierTab('domain');
              setView('verify');
              setMobileMenuOpen(false);
            }}
          />
          <MobileTabButton
            active={view === 'directory'}
            icon={<Bookmark className="w-4 h-4 shrink-0" />}
            label={
              savedEntries.length > 0
                ? `${lang === 'ar' ? 'السجل' : 'Saved'} (${savedEntries.length})`
                : lang === 'ar'
                  ? 'السجل'
                  : 'Saved'
            }
            onClick={() => {
              setView('directory');
              setMobileMenuOpen(false);
            }}
          />
          <MobileTabButton
            active={view === 'owner'}
            icon={<ShieldCheck className="w-4 h-4 shrink-0" />}
            label={lang === 'ar' ? 'المالك' : 'Owner'}
            onClick={() => {
              setView('owner');
              setMobileMenuOpen(false);
            }}
          />
        </div>
      </nav>

      <VerificationDetailModal
        verification={inspectedContact?.verification ?? null}
        contactName={inspectedContact?.name}
        phone={inspectedContact?.phone}
        directPhone={inspectedContact?.directPhone}
        emailSignature={inspectedContact?.emailSignature}
        sourceUrl={inspectedContact?.sourceUrl}
        lang={lang}
        isMobile={isMobile}
        contained={isContainedPreview}
        onClose={() => setInspectedContact(null)}
      />
    </div>
  );

  if (isContainedPreview) {
    return (
      <div className="min-h-screen bg-slate-900 py-4 px-3 flex flex-col items-center justify-start">
        <div className="w-full max-w-[390px] mb-3 flex items-center justify-between gap-2 text-xs text-slate-200 px-1">
          <div className="flex items-center gap-2 min-w-0">
            <Smartphone className="w-4 h-4 text-cyan-400 shrink-0" />
            <span className="font-medium truncate">
              {lang === 'ar' ? 'معاينة واجهة الموبايل · 390px' : 'Mobile UI Preview · 390px'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setMobilePreview(false)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white text-slate-900 font-semibold rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
          >
            <Monitor className="w-3.5 h-3.5" />
            <span>{lang === 'ar' ? 'العودة للكمبيوتر' : 'Back to Desktop'}</span>
          </button>
        </div>

        <div className="w-full max-w-[390px] h-[780px] max-h-[calc(100vh-5rem)] bg-slate-50 text-slate-900 rounded-[28px] border-[6px] border-slate-800 shadow-2xl overflow-hidden flex flex-col relative">
          {appShell}
        </div>
      </div>
    );
  }

  return appShell;
}

function MobileTabButton({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
        active ? 'text-cyan-900 font-semibold' : 'text-slate-500 hover:text-slate-900'
      }`}
    >
      {icon}
      <span className="truncate max-w-full tabular-nums">{label}</span>
    </button>
  );
}

function SidebarNavButton({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full min-h-[42px] lg:min-h-[34px] flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
        active
          ? 'bg-cyan-900 text-white'
          : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
      }`}
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );
}

function MetricCell({
  label,
  value,
  mono = false,
  tone = 'default',
}: {
  label: string;
  value: string;
  mono?: boolean;
  tone?: 'default' | 'good' | 'warn' | 'alert';
}) {
  const containerClass =
    tone === 'alert'
      ? 'px-3 py-2 bg-rose-50 border border-rose-200 rounded'
      : tone === 'warn'
        ? 'px-3 py-2 bg-amber-50 border border-amber-200 rounded'
        : tone === 'good'
          ? 'px-3 py-2 bg-emerald-50/60 border border-emerald-200 rounded'
          : 'px-3 py-2 bg-slate-50 border border-slate-200 rounded';

  const valueClass =
    tone === 'alert'
      ? 'text-rose-800'
      : tone === 'warn'
        ? 'text-amber-900'
        : tone === 'good'
          ? 'text-emerald-900'
          : 'text-slate-900';

  return (
    <div className={containerClass} title={value}>
      <div className="text-[11px] text-slate-500">{label}</div>
      <div
        className={`text-xs font-semibold ${valueClass} mt-0.5 truncate ${
          mono ? 'font-mono tabular-nums' : ''
        }`}
      >
        {value}
      </div>
    </div>
  );
}

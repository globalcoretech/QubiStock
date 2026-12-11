import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AppSettings,
  DashboardStats,
  View,
  YesterdayComparison,
  TopReceivableParty,
  LowStockItem,
  BackupStatusInfo,
  SessionUser,
  NearExpiryBatchInfo,
  ExpiredBatchInfo,
  PosVoucherMode,
} from "../types";
import { Translations, Language } from "../i18n";
import { formatCurrency } from "../utils/formatters";
import { localTodayIso } from "../utils/dateUtils";
import {
  DuotoneReceipt,
  DuotoneTruck,
  DuotoneWarehouse,
  DuotoneBook,
  DuotoneChart,
  ArrowDownLeft,
  ArrowUpRight,
  AlertCircle,
  Plus,
  Users,
  Database,
} from "../components/icons";
import qubiIcon from "../assets/qubistock_icon.png";
import { Pagination } from "../components/Pagination";
import { AddPartyModal } from "../components/AddPartyModal";
import { WhatsAppLedgerModal } from "../components/WhatsAppLedgerModal";

interface DashboardViewProps {
  settings: AppSettings;
  refreshTrigger: number;
  onNavigate: (v: View) => void;
  onOpenPayment?: (partyId: number | null, type: "receipt" | "payment") => void;
  onOpenAddItem?: () => void;
  onSwitchPosVoucherMode?: (mode: PosVoucherMode) => void;
  onPrintInvoice?: (invNo: string, taxMode?: "with_tax" | "without_tax") => void;
  t: Translations;
  lang: Language;
  currentUser?: SessionUser | null;
}

export function DashboardView({
  settings,
  refreshTrigger,
  onNavigate,
  onOpenPayment,
  onOpenAddItem,
  onSwitchPosVoucherMode,
  t,
  lang,
  currentUser,
}: DashboardViewProps) {
  const [stats, setStats] = useState<DashboardStats>({
    today_sales: 0,
    today_purchases: 0,
    total_receivable: 0,
    total_payable: 0,
  });
  const [yesterdayComp, setYesterdayComp] = useState<YesterdayComparison | null>(null);
  const [topReceivables, setTopReceivables] = useState<TopReceivableParty[]>([]);
  const [lowStockItems, setLowStockItems] = useState<LowStockItem[]>([]);
  const [nearExpiryBatches, setNearExpiryBatches] = useState<NearExpiryBatchInfo[]>([]);
  const [expiredBatches, setExpiredBatches] = useState<ExpiredBatchInfo[]>([]);
  const [nearExpiryDays, setNearExpiryDays] = useState<30 | 60>(60);
  const [backupStatus, setBackupStatus] = useState<BackupStatusInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Tab, filter & pagination state for Attention section
  const [activeListTab, setActiveListTab] = useState<"receivables" | "low_stock" | "expiring_soon">("receivables");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(5);
  const [listSearch, setListSearch] = useState("");
  const [isAddPartyOpen, setIsAddPartyOpen] = useState(false);
  const [ledgerRemindParty, setLedgerRemindParty] = useState<{
    partyId: number;
    partyName: string;
    partyPhone?: string | null;
    balancePaise: number;
    overdueDays?: number;
  } | null>(null);

  const isBillBlocked =
    !settings.shopName?.trim() || (settings.isGstRegistered && !settings.gstin?.trim());

  const isStaff = currentUser?.role === "staff";

  const todayIso = localTodayIso();

  const loadAllData = async () => {
    if (!currentUser) {
      setLoadError(null);
      return;
    }
    const errors: string[] = [];

    try {
      const s = await invoke<DashboardStats>("get_dashboard_stats_cmd", { todayDate: todayIso });
      setStats(s);
    } catch (e: any) {
      console.error("get_dashboard_stats_cmd error:", e);
      errors.push(`Stats: ${typeof e === "string" ? e : e?.message || String(e)}`);
    }

    try {
      const comp = await invoke<YesterdayComparison>("get_yesterday_comparison_cmd", {
        todayDate: todayIso,
      });
      setYesterdayComp(comp);
    } catch (e: any) {
      console.error("get_yesterday_comparison_cmd error:", e);
      errors.push(`Comparison: ${typeof e === "string" ? e : e?.message || String(e)}`);
    }

    try {
      const rec = await invoke<TopReceivableParty[]>("get_top_receivables_cmd", {
        limit: 20,
        asOfDate: todayIso,
      });
      setTopReceivables(rec);
    } catch (e: any) {
      console.error("get_top_receivables_cmd error:", e);
      errors.push(`Receivables: ${typeof e === "string" ? e : e?.message || String(e)}`);
    }

    try {
      const low = await invoke<LowStockItem[]>("get_low_stock_items_cmd", {
        thresholdMilli: (settings.lowStockThreshold || 10) * 1000,
      });
      setLowStockItems(Array.isArray(low) ? low : []);
    } catch (e: any) {
      console.error("get_low_stock_items_cmd error:", e);
      errors.push(`Low Stock: ${typeof e === "string" ? e : e?.message || String(e)}`);
    }

    try {
      const [nearList, expList] = await Promise.all([
        invoke<NearExpiryBatchInfo[]>("get_near_expiry_batches_cmd", {
          daysAhead: nearExpiryDays,
          godownId: null,
          asOfDate: todayIso,
        }),
        invoke<ExpiredBatchInfo[]>("get_expired_batches_cmd", {
          asOfDate: todayIso,
          godownId: null,
        }),
      ]);
      setNearExpiryBatches(Array.isArray(nearList) ? nearList : []);
      setExpiredBatches(Array.isArray(expList) ? expList : []);
    } catch (e: any) {
      console.error("near/expired batches error:", e);
    }

    try {
      const bStatus = await invoke<BackupStatusInfo>("get_backup_status_cmd");
      setBackupStatus(bStatus);
    } catch (e: any) {
      console.error("get_backup_status_cmd error:", e);
      errors.push(`Backup: ${typeof e === "string" ? e : e?.message || String(e)}`);
    }

    setLoadError(errors.length > 0 ? errors.join(" | ") : null);
  };

  useEffect(() => {
    loadAllData();
    const handleFocus = () => {
      loadAllData();
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [refreshTrigger, currentUser, nearExpiryDays]);

  // Formatted date string in Hindi or English (Zero English in Hindi mode)
  const todayFormattedString = (() => {
    const now = new Date();
    const dateNum = now.getDate();
    const year = now.getFullYear();
    if (lang === "hi") {
      const hindiDays = ["रविवार", "सोमवार", "मंगलवार", "बुधवार", "गुरुवार", "शुक्रवार", "शनिवार"];
      const hindiMonths = [
        "जनवरी", "फ़रवरी", "मार्च", "अप्रैल", "मई", "जून",
        "जुलाई", "अगस्त", "सितंबर", "अक्टूबर", "नवंबर", "दिसंबर",
      ];
      return `${hindiDays[now.getDay()]}, ${dateNum} ${hindiMonths[now.getMonth()]} ${year}`;
    } else {
      const enDays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
      const enMonths = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December",
      ];
      return `${enDays[now.getDay()]}, ${dateNum} ${enMonths[now.getMonth()]} ${year}`;
    }
  })();

  const totalReceivable = stats.total_receivable;
  const totalPayable = stats.total_payable;

  // Filtered and paginated list items for Attention box
  const filteredReceivables = topReceivables.filter((p) =>
    p.name.toLowerCase().includes(listSearch.toLowerCase()),
  );
  const filteredLowStock = lowStockItems.filter((i) =>
    i.name.toLowerCase().includes(listSearch.toLowerCase()),
  );
  const filteredExpiring = [
    ...expiredBatches.map((b) => ({
      ...b,
      godown_name: "Godown",
      cost_paise: Math.round(((b.qty_base || 0) * (b.cost_per_base_unit || 0)) / 1000),
      days_left: -1,
      isExpiredRow: true,
    })),
    ...nearExpiryBatches.map((b) => ({ ...b, isExpiredRow: false })),
  ].filter(
    (b) =>
      b.item_name.toLowerCase().includes(listSearch.toLowerCase()) ||
      b.batch_no.toLowerCase().includes(listSearch.toLowerCase()),
  );

  const currentList =
    activeListTab === "receivables"
      ? filteredReceivables
      : activeListTab === "low_stock"
      ? filteredLowStock
      : filteredExpiring;
  const totalItems = currentList.length;
  const paginatedList = currentList.slice((page - 1) * pageSize, page * pageSize);

  return (
    <div className="h-full max-h-full flex flex-col justify-between overflow-hidden gap-2.5 text-slate-900 font-body select-none">
      {/* 1. Top Header: Bada Heading 'आज क्या करना है?' + Shop Name + Backup Chip */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-2.5 sm:p-3 px-4 flex items-center justify-between gap-3 flex-shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="p-1 rounded-xl bg-slate-50 border border-slate-100 flex-shrink-0">
            <img src={qubiIcon} alt="QubiStock" className="w-8 h-8 object-contain flex-shrink-0" />
          </div>
          <div className="min-w-0">
            <h1 className="font-serif text-lg sm:text-xl font-bold tracking-tight text-slate-900 flex items-center gap-2 truncate">
              <span>{lang === "hi" ? "आज क्या करना है?" : "What would you like to do today?"}</span>
            </h1>
            <p className="text-xs font-semibold text-slate-500 tracking-wide truncate flex items-center gap-1.5 mt-0.5">
              <span className="text-emerald-700 font-bold">{settings.shopName}</span>
              <span className="opacity-40">•</span>
              <span>{todayFormattedString}</span>
              <span className="opacity-40">•</span>
              <span className="text-emerald-800 font-serif font-bold">
                {lang === "hi" ? "डिजिटल बही-खाता" : "Digital Bahi-Khata"}
              </span>
            </p>
          </div>
        </div>

        {/* Right side: Backup status chip */}
        <div className="flex items-center gap-2 flex-shrink-0">
          {backupStatus && (
            <button
              type="button"
              onClick={() => {
                if (!isStaff) onNavigate("Backup");
              }}
              data-testid="dashboard-backup-status-chip"
              className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all hover:scale-105 active:scale-95 cursor-pointer shadow-2xs ${
                (backupStatus.isBackupRecent ?? backupStatus.is_recent)
                  ? "bg-emerald-50 text-emerald-800 border border-emerald-300"
                  : "bg-rose-50 text-rose-700 border border-rose-300"
              }`}
              title={lang === "hi" ? "बैकअप प्रबंधन" : "Backup Management"}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  (backupStatus.isBackupRecent ?? backupStatus.is_recent)
                    ? "bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.5)]"
                    : "bg-rose-500 animate-pulse"
                }`}
              />
              <span>
                {lang === "hi"
                  ? (backupStatus.isBackupRecent ?? backupStatus.is_recent)
                    ? "बैकअप सुरक्षित है ✓"
                    : "बैकअप लेना बाकी है!"
                  : (backupStatus.isBackupRecent ?? backupStatus.is_recent)
                  ? "Backup Up to Date ✓"
                  : "Backup Overdue!"}
              </span>
              {!backupStatus.secondaryFolder && (
                <span
                  data-testid="secondary-missing-dot"
                  className="w-2 h-2 rounded-full bg-amber-400 border border-amber-500 flex-shrink-0"
                  title={lang === "hi" ? "दूसरी जगह (पेनड्राइव) सेट नहीं है" : "Secondary backup not configured"}
                />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Red Warning Banner if last backup is older than 3 days */}
      {(backupStatus?.isOlderThan3Days || backupStatus?.is_older_than_3_days) && (
        <div
          data-testid="backup-overdue-banner"
          className="p-3 bg-rose-600 text-white rounded-xl shadow-sm flex items-center justify-between text-xs font-semibold flex-shrink-0"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertCircle size={20} className="text-white flex-shrink-0 animate-pulse" />
            <div>
              <span className="font-bold text-sm block">
                {lang === "hi"
                  ? "चेतावनी: आख़िरी बैकअप 3 दिन से पुराना है!"
                  : "Warning: Last backup is older than 3 days!"}
              </span>
              <span className="text-white/90 text-xs">
                {lang === "hi"
                  ? "डेटा सुरक्षित रखने और किसी भी नुकसान से बचने के लिए तुरंत नया बैकअप लें।"
                  : "Please take a backup immediately to prevent data loss."}
              </span>
            </div>
          </div>
          <button
            type="button"
            data-testid="backup-now-btn"
            onClick={() => onNavigate("Backup")}
            className="px-3.5 py-1.5 bg-white text-rose-700 hover:bg-rose-50 rounded-lg font-bold text-xs shadow-xs transition-colors cursor-pointer flex-shrink-0 ml-3"
          >
            {lang === "hi" ? "अभी बैकअप लें" : "Backup Now"}
          </button>
        </div>
      )}

      {/* Visible Error Banner if any dashboard invoke failed */}
      {loadError && (
        <div
          data-testid="dashboard-error-banner"
          className="p-2.5 bg-rose-50 border border-rose-300 rounded-xl text-rose-900 text-xs flex items-center justify-between shadow-2xs flex-shrink-0 animate-in fade-in"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle size={16} className="text-rose-600 flex-shrink-0" />
            <span className="font-semibold truncate">
              {lang === "hi" ? "डैशबोर्ड लोड करने में समस्या आई: " : "Dashboard load error: "}
              <span className="font-mono text-[11px] text-rose-800">{loadError}</span>
            </span>
          </div>
          <button
            type="button"
            onClick={() => loadAllData()}
            className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold transition-colors cursor-pointer flex-shrink-0 ml-2"
          >
            {lang === "hi" ? "पुनः प्रयास करें" : "Retry"}
          </button>
        </div>
      )}

      {/* Warning banner when shop info incomplete */}
      {isBillBlocked && (
        <div
          data-testid="dashboard-incomplete-shop-alert"
          className="p-2 bg-amber-50 border border-amber-300 rounded-xl text-amber-900 text-xs flex items-center justify-between shadow-2xs flex-shrink-0"
        >
          <div className="flex items-center gap-2">
            <AlertCircle size={16} className="text-amber-600 flex-shrink-0" />
            <span className="font-semibold">
              {lang === "hi" ? "पहले दुकान की जानकारी भरें" : "Fill shop details first"}
            </span>
            <span className="text-amber-700 hidden sm:inline">
              ({lang === "hi" ? "बिल बनाने के लिए दुकान का नाम और GSTIN आवश्यक है" : "Shop name and GSTIN required to create bills"})
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate("Settings")}
            className="px-2.5 py-0.5 bg-amber-700 hover:bg-amber-800 text-white rounded-lg text-xs font-bold transition-colors cursor-pointer"
          >
            {lang === "hi" ? "जानकारी भरें" : "Update Settings"}
          </button>
        </div>
      )}

      {/* 2. Exactly 6 Big Action Cards (2 rows x 3 columns, compact for 1366x768) */}
      <div className="grid grid-cols-3 gap-2 flex-shrink-0">
        {/* 1. बिल बनाओ (Sale) */}
        <button
          type="button"
          data-testid="dashboard-new-bill-btn"
          disabled={isBillBlocked}
          onClick={() => {
            if (isBillBlocked) return;
            onNavigate("Sale");
          }}
          className={`group p-2.5 rounded-2xl border transition-all flex items-center gap-3 text-left shadow-xs ${
            isBillBlocked
              ? "bg-slate-100 border-slate-200 opacity-60 cursor-not-allowed"
              : "bg-white hover:bg-emerald-50/30 border-slate-200/90 hover:border-emerald-500/60 hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 cursor-pointer"
          }`}
        >
          <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 border border-emerald-100/80 group-hover:bg-emerald-600 group-hover:text-white transition-all duration-200 flex items-center justify-center flex-shrink-0 shadow-2xs">
            <DuotoneReceipt size={22} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between">
              <span className="font-serif font-bold text-sm sm:text-base text-slate-900 group-hover:text-emerald-800 transition-colors truncate">
                {lang === "hi" ? "बिल बनाओ" : "Create Bill"}
              </span>
              <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200/80 text-slate-600 shadow-2xs">
                F8
              </span>
            </div>
            <p className="text-[11px] text-slate-500 font-medium truncate">
              {lang === "hi" ? "सामान बेचना" : "Sell goods (Sale)"}
            </p>
          </div>
        </button>

        {/* 2. माल आया (Purchase) */}
        <button
          type="button"
          data-testid="dashboard-stock-in-btn"
          onClick={() => onNavigate("Purchase")}
          className="group p-2.5 rounded-2xl border border-slate-200/90 bg-white hover:bg-blue-50/30 hover:border-blue-500/60 hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 transition-all duration-200 flex items-center gap-3 text-left shadow-xs cursor-pointer"
        >
          <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 border border-blue-100/80 group-hover:bg-blue-600 group-hover:text-white transition-all duration-200 flex items-center justify-center flex-shrink-0 shadow-2xs">
            <DuotoneTruck size={22} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between">
              <span className="font-serif font-bold text-sm sm:text-base text-slate-900 group-hover:text-blue-800 transition-colors truncate">
                {lang === "hi" ? "माल आया" : "Stock In"}
              </span>
              <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200/80 text-slate-600 shadow-2xs">
                F9
              </span>
            </div>
            <p className="text-[11px] text-slate-500 font-medium truncate">
              {lang === "hi" ? "सामान खरीदना" : "Buy goods (Purchase)"}
            </p>
          </div>
        </button>

        {/* 3. पैसा मिला (Receipt) */}
        <button
          type="button"
          data-testid="tile-payment-receipt"
          onClick={() => {
            if (onOpenPayment) onOpenPayment(null, "receipt");
            else onNavigate("Payment");
          }}
          className="group p-2.5 rounded-2xl border border-slate-200/90 bg-white hover:bg-teal-50/30 hover:border-teal-500/60 hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 transition-all duration-200 flex items-center gap-3 text-left shadow-xs cursor-pointer"
        >
          <div className="w-10 h-10 rounded-xl bg-teal-50 text-teal-600 border border-teal-100/80 group-hover:bg-teal-600 group-hover:text-white transition-all duration-200 flex items-center justify-center flex-shrink-0 shadow-2xs">
            <ArrowDownLeft size={22} strokeWidth={2.5} />
          </div>
          <div className="min-w-0 flex-1">
            <span className="font-serif font-bold text-sm sm:text-base text-slate-900 group-hover:text-teal-800 transition-colors block truncate">
              {lang === "hi" ? "पैसा मिला" : "Receive Money"}
            </span>
            <p className="text-[11px] text-slate-500 font-medium truncate">
              {lang === "hi" ? "ग्राहक से पैसा आया" : "Payment from customer"}
            </p>
          </div>
        </button>

        {/* 4. पैसा दिया (Payment) */}
        <button
          type="button"
          data-testid="tile-payment-send"
          onClick={() => {
            if (onOpenPayment) onOpenPayment(null, "payment");
            else onNavigate("Payment");
          }}
          className="group p-2.5 rounded-2xl border border-slate-200/90 bg-white hover:bg-amber-50/30 hover:border-amber-500/60 hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 transition-all duration-200 flex items-center gap-3 text-left shadow-xs cursor-pointer"
        >
          <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 border border-amber-100/80 group-hover:bg-amber-600 group-hover:text-white transition-all duration-200 flex items-center justify-center flex-shrink-0 shadow-2xs">
            <ArrowUpRight size={22} strokeWidth={2.5} />
          </div>
          <div className="min-w-0 flex-1">
            <span className="font-serif font-bold text-sm sm:text-base text-slate-900 group-hover:text-amber-800 transition-colors block truncate">
              {lang === "hi" ? "पैसा दिया" : "Pay Money"}
            </span>
            <p className="text-[11px] text-slate-500 font-medium truncate">
              {lang === "hi" ? "सप्लायर को पैसा दिया" : "Payment to supplier"}
            </p>
          </div>
        </button>

        {/* 5. स्टॉक देखो (Stock) */}
        <button
          type="button"
          data-testid="tile-stock"
          onClick={() => onNavigate("Stock")}
          className="group p-2.5 rounded-2xl border border-slate-200/90 bg-white hover:bg-purple-50/30 hover:border-purple-500/60 hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 transition-all duration-200 flex items-center gap-3 text-left shadow-xs cursor-pointer"
        >
          <div className="w-10 h-10 rounded-xl bg-purple-50 text-purple-600 border border-purple-100/80 group-hover:bg-purple-600 group-hover:text-white transition-all duration-200 flex items-center justify-center flex-shrink-0 shadow-2xs">
            <DuotoneWarehouse size={22} />
          </div>
          <div className="min-w-0 flex-1">
            <span className="font-serif font-bold text-sm sm:text-base text-slate-900 group-hover:text-purple-800 transition-colors block truncate">
              {lang === "hi" ? "स्टॉक देखो" : "View Stock"}
            </span>
            <p className="text-[11px] text-slate-500 font-medium truncate">
              {lang === "hi" ? "गोदाम में कितना माल है" : "Check item inventory"}
            </p>
          </div>
        </button>

        {/* 6. किससे कितना लेना है (Len-Den) */}
        <button
          type="button"
          data-testid="tile-lenden"
          onClick={() => onNavigate("Len-Den")}
          className="group p-2.5 rounded-2xl border border-slate-200/90 bg-white hover:bg-rose-50/30 hover:border-rose-500/60 hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 transition-all duration-200 flex items-center gap-3 text-left shadow-xs cursor-pointer"
        >
          <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 border border-rose-100/80 group-hover:bg-rose-600 group-hover:text-white transition-all duration-200 flex items-center justify-center flex-shrink-0 shadow-2xs">
            <DuotoneBook size={22} />
          </div>
          <div className="min-w-0 flex-1">
            <span className="font-serif font-bold text-sm sm:text-base text-slate-900 group-hover:text-rose-800 transition-colors block truncate">
              {lang === "hi" ? "किससे कितना लेना है" : "Who Owes What"}
            </span>
            <p className="text-[11px] text-slate-500 font-medium truncate">
              {lang === "hi" ? "उधारी व बाकी हिसाब" : "Customer balances & khata"}
            </p>
          </div>
        </button>
      </div>

      {/* 3. Compact Quick Action Strip: Returns (F4/F5), Write-Off (F6), Masters, Reports & Backup */}
      <div className="flex flex-wrap items-center gap-1.5 flex-shrink-0">
        <button
          type="button"
          data-testid="btn-sales-return"
          onClick={() => onSwitchPosVoucherMode?.("credit_note")}
          className="flex-1 min-w-[120px] py-1.5 px-2.5 rounded-xl border border-slate-200/90 bg-white hover:bg-emerald-50/60 text-slate-800 font-semibold text-[11px] shadow-2xs flex items-center justify-center gap-1.5 transition-all hover:border-emerald-300 cursor-pointer"
        >
          <span className="truncate">{lang === "hi" ? "बिक्री वापसी" : "Sales Return"}</span>
          <span className="text-[9px] font-mono font-bold px-1 py-0.2 rounded bg-slate-100 border border-slate-200 text-slate-600">F4</span>
        </button>

        <button
          type="button"
          data-testid="btn-purchase-return"
          onClick={() => onSwitchPosVoucherMode?.("debit_note")}
          className="flex-1 min-w-[130px] py-1.5 px-2.5 rounded-xl border border-slate-200/90 bg-white hover:bg-blue-50/60 text-slate-800 font-semibold text-[11px] shadow-2xs flex items-center justify-center gap-1.5 transition-all hover:border-blue-300 cursor-pointer"
        >
          <span className="truncate">{lang === "hi" ? "खरीद वापसी" : "Purchase Return"}</span>
          <span className="text-[9px] font-mono font-bold px-1 py-0.2 rounded bg-slate-100 border border-slate-200 text-slate-600">F5</span>
        </button>

        {!isStaff && (
          <button
            type="button"
            data-testid="btn-expiry-writeoff"
            onClick={() => onSwitchPosVoucherMode?.("expiry_writeoff")}
            className="flex-1 min-w-[125px] py-1.5 px-2.5 rounded-xl border border-slate-200/90 bg-white hover:bg-rose-50/60 text-slate-800 font-semibold text-[11px] shadow-2xs flex items-center justify-center gap-1.5 transition-all hover:border-rose-300 cursor-pointer"
          >
            <span className="truncate">{lang === "hi" ? "एक्सपायरी राइट-ऑफ" : "Expiry Write-Off"}</span>
            <span className="text-[9px] font-mono font-bold px-1 py-0.2 rounded bg-slate-100 border border-slate-200 text-slate-600">F6</span>
          </button>
        )}

        <button
          type="button"
          data-testid="btn-add-item"
          onClick={() => {
            if (onOpenAddItem) onOpenAddItem();
            else onNavigate("Items");
          }}
          className="flex-1 min-w-[115px] py-1.5 px-2.5 rounded-xl border border-slate-200/90 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-[11px] shadow-2xs flex items-center justify-center gap-1.5 transition-all hover:border-slate-300 cursor-pointer"
        >
          <Plus size={13} className="text-emerald-700 font-bold flex-shrink-0" />
          <span className="truncate">{lang === "hi" ? "नया सामान" : "New Item"}</span>
          <span className="text-[9px] font-mono font-bold px-1 py-0.2 rounded bg-slate-100 border border-slate-200 text-slate-600">F2</span>
        </button>

        <button
          type="button"
          data-testid="btn-add-party"
          onClick={() => setIsAddPartyOpen(true)}
          className="flex-1 min-w-[115px] py-1.5 px-2.5 rounded-xl border border-slate-200/90 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-[11px] shadow-2xs flex items-center justify-center gap-1.5 transition-all hover:border-slate-300 cursor-pointer"
        >
          <Users size={13} className="text-blue-700 font-bold flex-shrink-0" />
          <span className="truncate">
            {lang === "hi" ? "+ नई पार्टी" : "+ New Party"}
          </span>
        </button>

        <button
          type="button"
          data-testid="btn-view-reports"
          onClick={() => onNavigate("Reports")}
          className="flex-1 min-w-[95px] py-1.5 px-2.5 rounded-xl border border-slate-200/90 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-[11px] shadow-2xs flex items-center justify-center gap-1.5 transition-all hover:border-slate-300 cursor-pointer"
        >
          <DuotoneChart size={13} className="text-indigo-700 flex-shrink-0" />
          <span className="truncate">{lang === "hi" ? "रिपोर्ट" : "Reports"}</span>
        </button>

        {!isStaff && (
          <button
            type="button"
            data-testid="btn-take-backup"
            onClick={() => onNavigate("Backup")}
            className="flex-1 min-w-[95px] py-1.5 px-2.5 rounded-xl border border-slate-200/90 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-[11px] shadow-2xs flex items-center justify-center gap-1.5 transition-all hover:border-slate-300 cursor-pointer"
          >
            <Database size={13} className="text-amber-700 flex-shrink-0" />
            <span className="truncate">{lang === "hi" ? "बैकअप" : "Backup"}</span>
          </button>
        )}
      </div>

      {/* 4. Four Compact KPI Cards in 1 Row */}
      <div className="grid grid-cols-4 gap-2 flex-shrink-0">
        {/* Card 1: आज की बिक्री */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-2 px-3 shadow-xs flex flex-col justify-between hover:shadow-sm transition-shadow">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11px] font-bold text-slate-600 truncate">
              {lang === "hi" ? "आज की बिक्री" : "Today's Sales"}
            </span>
            <span className="w-2 h-2 rounded-full bg-emerald-500 flex-shrink-0" />
          </div>
          <div className="text-lg sm:text-xl font-serif font-black text-slate-900 num-tabular tracking-tight">
            {formatCurrency(stats.today_sales)}
          </div>
          <div className="text-[10px] text-slate-500 font-semibold truncate">
            {yesterdayComp && yesterdayComp.sales_growth_percent !== 0
              ? `${yesterdayComp.sales_growth_percent > 0 ? "+" : ""}${Math.abs(yesterdayComp.sales_growth_percent).toFixed(0)}% ${lang === "hi" ? "कल से" : "vs yesterday"}`
              : (lang === "hi" ? "नकद व उधार" : "Cash & Credit")}
          </div>
        </div>

        {/* Card 2: आज की खरीदी (माल आया) */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-2 px-3 shadow-xs flex flex-col justify-between hover:shadow-sm transition-shadow">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11px] font-bold text-slate-600 truncate">
              {lang === "hi" ? "आज की खरीदी (माल आया)" : "Today's Purchases"}
            </span>
            <span className="w-2 h-2 rounded-full bg-blue-500 flex-shrink-0" />
          </div>
          <div className="text-lg sm:text-xl font-serif font-black text-slate-900 num-tabular tracking-tight">
            {isStaff ? "••••••" : formatCurrency(stats.today_purchases)}
          </div>
          <div className="text-[10px] text-slate-500 font-semibold truncate">
            {isStaff
              ? (lang === "hi" ? "केवल व्यवस्थापक" : "Owner only")
              : (lang === "hi"
                  ? `कल: ${yesterdayComp ? formatCurrency(yesterdayComp.yesterday_purchases) : "₹0"}`
                  : `Yday: ${yesterdayComp ? formatCurrency(yesterdayComp.yesterday_purchases) : "₹0"}`)}
          </div>
        </div>

        {/* Card 3: बाज़ार से लेना है */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-2 px-3 shadow-xs flex flex-col justify-between hover:shadow-sm transition-shadow">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11px] font-bold text-slate-600 truncate">
              {lang === "hi" ? "बाज़ार से लेना है" : "To Collect"}
            </span>
            <span className="w-2 h-2 rounded-full bg-rose-500 flex-shrink-0" />
          </div>
          <div className="text-lg sm:text-xl font-serif font-black text-rose-600 num-tabular tracking-tight">
            {formatCurrency(totalReceivable)}
          </div>
          <div className="text-[10px] text-slate-500 font-semibold truncate">
            {topReceivables.length} {lang === "hi" ? "खाते बाकी" : "parties"}
          </div>
        </div>

        {/* Card 4: सप्लायर को देना है */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-2 px-3 shadow-xs flex flex-col justify-between hover:shadow-sm transition-shadow">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11px] font-bold text-slate-600 truncate">
              {lang === "hi" ? "सप्लायर को देना है" : "To Pay"}
            </span>
            <span className="w-2 h-2 rounded-full bg-amber-500 flex-shrink-0" />
          </div>
          <div className="text-lg sm:text-xl font-serif font-black text-amber-700 num-tabular tracking-tight">
            {formatCurrency(totalPayable)}
          </div>
          <div className="text-[10px] text-slate-500 font-semibold truncate">
            {lang === "hi" ? "सप्लायर बाकी" : "Supplier due"}
          </div>
        </div>
      </div>

      {/* 5. 'ध्यान दें' (Attention) Section with Tabs & Compact Table */}
      <div className="bg-white border border-slate-200/90 rounded-2xl shadow-xs flex flex-col min-h-0 flex-1 overflow-hidden">
        <div className="p-2 px-4 border-b border-slate-100 flex items-center justify-between gap-3 flex-shrink-0 bg-slate-50/50">
          <div className="flex items-center gap-3">
            <span className="font-serif font-bold text-xs text-slate-900 flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
              {lang === "hi" ? "ध्यान दें" : "Attention"}
            </span>
            <div className="flex items-center bg-slate-200/70 p-0.5 rounded-xl">
              <button
                type="button"
                onClick={() => {
                  setActiveListTab("receivables");
                  setPage(1);
                }}
                className={`px-3 py-1 text-[11px] font-bold rounded-lg transition-all cursor-pointer ${
                  activeListTab === "receivables"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {lang === "hi" ? "उधारी सूची (लेना है)" : "Receivables"} ({filteredReceivables.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveListTab("low_stock");
                  setPage(1);
                }}
                className={`px-3 py-1 text-[11px] font-bold rounded-lg transition-all cursor-pointer ${
                  activeListTab === "low_stock"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {lang === "hi" ? "कम स्टॉक" : "Low Stock"} ({filteredLowStock.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveListTab("expiring_soon");
                  setPage(1);
                }}
                className={`px-3 py-1 text-[11px] font-bold rounded-lg transition-all cursor-pointer ${
                  activeListTab === "expiring_soon"
                    ? "bg-white text-rose-700 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {lang === "hi" ? "जल्द एक्सपायर" : "Expiring Soon"} ({filteredExpiring.length})
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {activeListTab === "expiring_soon" && (
              <div className="flex items-center bg-slate-200/70 p-0.5 rounded-lg" data-testid="attention-expiry-window-toggle">
                {([30, 60] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => {
                      setNearExpiryDays(d);
                      setPage(1);
                    }}
                    className={`px-2 py-0.5 text-[10px] font-bold rounded-md cursor-pointer transition-all ${
                      nearExpiryDays === d
                        ? "bg-white text-slate-900 shadow-2xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {d}d
                  </button>
                ))}
              </div>
            )}
            <input
              type="text"
              placeholder={lang === "hi" ? "सूची में खोजें..." : "Filter..."}
              value={listSearch}
              onChange={(e) => {
                setListSearch(e.target.value);
                setPage(1);
              }}
              className="text-xs px-2.5 py-1 bg-white border border-slate-200 rounded-lg text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-emerald-600 w-36 sm:w-44 shadow-2xs"
            />
          </div>
        </div>

        {/* Table container with data-scroll="true" */}
        <div className="flex-1 min-h-0 overflow-y-auto" data-scroll="true">
          {activeListTab === "receivables" ? (
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-50/90 sticky top-0 border-b border-slate-200 text-slate-600 font-bold">
                <tr>
                  <th className="py-2 px-3.5">{lang === "hi" ? "पार्टी" : "Party"}</th>
                  <th className="py-2 px-3">{lang === "hi" ? "गांव / फोन" : "Village/Phone"}</th>
                  <th className="py-2 px-3.5 text-right">{lang === "hi" ? "बाकी रकम" : "Balance"}</th>
                  <th className="py-2 px-3 text-center">{lang === "hi" ? "स्थिति" : "Status"}</th>
                  <th className="py-2 px-3 text-right">{lang === "hi" ? "कार्रवाई" : "Actions"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paginatedList.length > 0 ? (
                  paginatedList.map((row: any) => (
                    <tr key={row.party_id} className="hover:bg-slate-50/60 transition-colors">
                      <td className="py-2 px-3.5 font-bold text-slate-900">
                        {row.name}
                      </td>
                      <td className="py-2 px-3 text-slate-500">
                        {row.village || row.phone || "-"}
                      </td>
                      <td className="py-2 px-3.5 text-right font-bold text-rose-600 num-tabular">
                        {formatCurrency(row.receivable_paise)}
                      </td>
                      <td className="py-2 px-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            row.oldest_debt_days >= 30
                              ? "bg-rose-100 text-rose-800 border border-rose-300"
                              : "bg-amber-100 text-amber-800 border border-amber-300"
                          }`}
                        >
                          {row.oldest_debt_days >= 30
                            ? lang === "hi"
                              ? "30+ दिन पुराना"
                              : "Overdue (30+ days)"
                            : `${row.oldest_debt_days} ${lang === "hi" ? "दिन" : "days"}`}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            data-testid={`dashboard-collect-btn-${row.party_id}`}
                            onClick={() => onOpenPayment?.(row.party_id, "receipt")}
                            className="px-2 py-0.5 rounded-lg bg-teal-50 hover:bg-teal-100 text-teal-700 border border-teal-200 text-[10px] font-bold cursor-pointer"
                          >
                            {lang === "hi" ? "वसूली" : "Collect"}
                          </button>
                          <button
                            type="button"
                            data-testid={`dashboard-remind-btn-${row.party_id}`}
                            onClick={() =>
                              setLedgerRemindParty({
                                partyId: row.party_id,
                                partyName: row.name,
                                partyPhone: row.phone,
                                balancePaise: row.receivable_paise,
                                overdueDays: row.oldest_debt_days,
                              })
                            }
                            className="px-2 py-0.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[10px] font-bold cursor-pointer"
                            title={lang === "hi" ? "WhatsApp पर उधारी व खाता PDF भेजें" : "Send WhatsApp Reminder & Ledger PDF"}
                          >
                            {lang === "hi" ? "📲 याद दिलाएं" : "📲 Remind"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={5} className="py-5 text-center text-slate-400">
                      {lang === "hi" ? "कोई उधारी बाकी नहीं है" : "No pending receivables"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          ) : activeListTab === "low_stock" ? (
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-50/90 sticky top-0 border-b border-slate-200 text-slate-600 font-bold">
                <tr>
                  <th className="py-2 px-3.5">{lang === "hi" ? "सामान" : "Item"}</th>
                  <th className="py-2 px-3">{lang === "hi" ? "गोदाम" : "Godown"}</th>
                  <th className="py-2 px-3.5 text-right">{lang === "hi" ? "उपलब्ध / न्यूनतम" : "Stock / Min"}</th>
                  <th className="py-2 px-3 text-center">{lang === "hi" ? "स्थिति" : "Status"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paginatedList.length > 0 ? (
                  paginatedList.map((row: any) => (
                    <tr key={row.item_id} className="hover:bg-slate-50/60 transition-colors">
                      <td className="py-2 px-3.5 font-bold text-slate-900">
                        {row.name}
                      </td>
                      <td className="py-2 px-3 text-slate-500">
                        {row.godown_name}
                      </td>
                      <td className="py-2 px-3.5 text-right font-bold text-amber-700 num-tabular">
                        {(row.current_stock_milli / 1000).toFixed(1)} / {(row.threshold_milli / 1000).toFixed(1)} {row.base_unit}
                      </td>
                      <td className="py-2 px-3 text-center">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          row.current_stock_milli <= 0
                            ? "bg-rose-100 text-rose-800 border-rose-300"
                            : "bg-amber-100 text-amber-800 border-amber-300"
                        }`}>
                          {row.current_stock_milli <= 0
                            ? (lang === "hi" ? "स्टॉक खत्म" : "Out of Stock")
                            : (lang === "hi" ? "कम स्टॉक" : "Low Stock")}
                        </span>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={4} className="py-5 text-center text-slate-400">
                      {lang === "hi" ? "सभी सामान पर्याप्त हैं" : "Stock is healthy"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-50/90 sticky top-0 border-b border-slate-200 text-slate-600 font-bold">
                <tr>
                  <th className="py-2 px-3.5">{lang === "hi" ? "सामान / बैच" : "Item / Batch"}</th>
                  <th className="py-2 px-3">{lang === "hi" ? "एक्सपायरी" : "Expiry"}</th>
                  <th className="py-2 px-3.5 text-right">{lang === "hi" ? "मात्रा" : "Qty"}</th>
                  <th className="py-2 px-3 text-right">{lang === "hi" ? "त्वरित कार्रवाई" : "Quick Action"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paginatedList.length > 0 ? (
                  paginatedList.map((row: any, idx: number) => (
                    <tr key={`${row.item_id}-${row.batch_no}-${idx}`} className="hover:bg-slate-50/60 transition-colors">
                      <td className="py-2 px-3.5">
                        <div className="font-bold text-slate-900">{row.item_name}</div>
                        <div className="text-[10px] font-mono text-slate-500">
                          Batch: <span className="font-bold text-slate-700">{row.batch_no}</span>
                        </div>
                      </td>
                      <td className="py-2 px-3">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold font-mono border ${
                          row.isExpiredRow || row.days_left < 0
                            ? "bg-rose-100 text-rose-800 border-rose-300"
                            : row.days_left <= 30
                            ? "bg-amber-100 text-amber-800 border-amber-300"
                            : "bg-slate-100 text-slate-700 border-slate-300"
                        }`}>
                          {row.expiry || "-"} ({row.isExpiredRow || row.days_left < 0
                            ? (lang === "hi" ? "एक्सपायर" : "Expired")
                            : `${row.days_left}d`})
                        </span>
                      </td>
                      <td className="py-2 px-3.5 text-right font-mono font-bold text-slate-800">
                        {(row.qty_base / 1000).toFixed(1)} {row.base_unit}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onSwitchPosVoucherMode?.("debit_note")}
                            className="px-2 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-[10px] font-bold cursor-pointer"
                            title="F5"
                          >
                            {lang === "hi" ? "वापसी (F5)" : "Return (F5)"}
                          </button>
                          {(row.isExpiredRow || row.days_left < 0) && !isStaff && (
                            <button
                              type="button"
                              onClick={() => onSwitchPosVoucherMode?.("expiry_writeoff")}
                              className="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[10px] font-bold cursor-pointer"
                              title="F6"
                            >
                              {lang === "hi" ? "राइट-ऑफ (F6)" : "Write-Off (F6)"}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={4} className="py-5 text-center text-slate-400">
                      {lang === "hi"
                        ? `अगले ${nearExpiryDays} दिनों में कोई बैच एक्सपायर नहीं हो रहा है`
                        : `No batches expiring within ${nearExpiryDays} days`}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>

        <Pagination
          currentPage={page}
          totalItems={totalItems}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          pageSizeOptions={[5, 10]}
          lang={lang}
          compact
        />
      </div>

      {/* Add Party Modal from Quick Action */}
      <AddPartyModal
        isOpen={isAddPartyOpen}
        onClose={() => setIsAddPartyOpen(false)}
        onSuccess={() => {
          setIsAddPartyOpen(false);
          loadAllData();
        }}
        defaultType="both"
        t={t}
      />

      <WhatsAppLedgerModal
        isOpen={Boolean(ledgerRemindParty)}
        onClose={() => setLedgerRemindParty(null)}
        partyId={ledgerRemindParty?.partyId ?? null}
        partyName={ledgerRemindParty?.partyName || ""}
        partyPhone={ledgerRemindParty?.partyPhone}
        balancePaise={ledgerRemindParty?.balancePaise || 0}
        overdueDays={ledgerRemindParty?.overdueDays}
        shopName={settings.shopName}
        shopPhone={settings.phone}
        shopAddress={settings.address}
        upiId={settings.upiId}
        lang={lang}
      />
    </div>
  );
}

import React, { useState, useEffect, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AppSettings, RegisterReport, View, DayBookPosVoucherEntry } from "../types";
import { Translations, Language } from "../i18n";
import { formatCurrency } from "../utils/formatters";
import { localTodayIso } from "../utils/dateUtils";
import { IndianDateInput } from "../components/IndianDateInput";

function formatShortDate(iso: string): string {
  if (!iso || !iso.includes("-")) return iso;
  const parts = iso.split("-");
  if (parts.length !== 3) return iso;
  return `${parts[2]}-${parts[1]}-${parts[0]}`;
}
import {
  BookOpen,
  Search,
  RefreshCw,
  Printer,
  Edit,
  AlertCircle,
} from "../components/icons";

export interface DayBookPaymentEntry {
  id: number;
  date: string;
  party_id: number;
  party_name: string;
  party_type: string;
  ref_id: string | null;
  debit: number;
  credit: number;
  payment_mode: string;
  remark: string | null;
}

export interface UnifiedDayBookRow {
  key: string;
  kind: "sale" | "purchase" | "receipt" | "payment" | "credit_note" | "debit_note" | "writeoff";
  date: string;
  refNo: string;
  partyName: string;
  paymentMode: string;
  amountPaise: number;
  paidPaise: number;
  remark?: string | null;
}

export interface DayBookViewProps {
  settings: AppSettings;
  refreshTrigger: number;
  onPrintInvoice: (invNo: string, taxMode?: "with_tax" | "without_tax", autoWhatsApp?: boolean) => void;
  onAlterInvoice: (invNo: string, type: "sale" | "purchase") => void;
  onNavigate: (view: View) => void;
  t: Translations;
  lang: Language;
}

type FilterType = "all" | "sale" | "purchase" | "receipt" | "payment" | "credit_note" | "debit_note" | "writeoff";

export const DayBookView: React.FC<DayBookViewProps> = ({
  settings,
  refreshTrigger,
  onPrintInvoice,
  onAlterInvoice,
  onNavigate,
  lang,
}) => {
  const today = localTodayIso();
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const [filterType, setFilterType] = useState<FilterType>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [salesEntries, setSalesEntries] = useState<RegisterReport["entries"]>([]);
  const [purchaseEntries, setPurchaseEntries] = useState<RegisterReport["entries"]>([]);
  const [paymentEntries, setPaymentEntries] = useState<DayBookPaymentEntry[]>([]);
  const [posVouchers, setPosVouchers] = useState<DayBookPosVoucherEntry[]>([]);

  const loadDayBook = async () => {
    setLoading(true);
    setError(null);
    try {
      const shopState = settings.stateCode || "23";
      const [salesRes, purchaseRes, payRes, posRes] = await Promise.all([
        invoke<RegisterReport>("get_sales_register_cmd", {
          fromDate,
          toDate,
          shopState,
        }),
        invoke<RegisterReport>("get_purchase_register_cmd", {
          fromDate,
          toDate,
          shopState,
        }),
        invoke<DayBookPaymentEntry[]>("get_daybook_payments_cmd", {
          fromDate,
          toDate,
        }).catch(() => [] as DayBookPaymentEntry[]),
        invoke<DayBookPosVoucherEntry[]>("get_daybook_pos_vouchers_cmd", {
          fromDate,
          toDate,
        }).catch(() => [] as DayBookPosVoucherEntry[]),
      ]);

      setSalesEntries(salesRes?.entries || []);
      setPurchaseEntries(purchaseRes?.entries || []);
      setPaymentEntries(payRes || []);
      setPosVouchers(posRes || []);
    } catch (err: any) {
      console.error("DayBook load failed:", err);
      setError(
        typeof err === "string"
          ? err
          : err?.message || (lang === "hi" ? "Day Book लोड करने में त्रुटि" : "Error loading Day Book")
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDayBook();
  }, [fromDate, toDate, refreshTrigger]);

  const applyPreset = (preset: "today" | "yesterday" | "7days" | "month") => {
    const now = new Date();
    const toIso = (d: Date) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      return `${y}-${m}-${day}`;
    };

    if (preset === "today") {
      const tStr = toIso(now);
      setFromDate(tStr);
      setToDate(tStr);
    } else if (preset === "yesterday") {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      const yStr = toIso(y);
      setFromDate(yStr);
      setToDate(yStr);
    } else if (preset === "7days") {
      const start = new Date(now);
      start.setDate(start.getDate() - 6);
      setFromDate(toIso(start));
      setToDate(toIso(now));
    } else if (preset === "month") {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      setFromDate(toIso(start));
      setToDate(toIso(now));
    }
  };

  const allRows: UnifiedDayBookRow[] = useMemo(() => {
    const list: UnifiedDayBookRow[] = [];

    for (const s of salesEntries) {
      if (s.status === "cancelled") continue;
      list.push({
        key: `sale-${s.invoice_no}`,
        kind: "sale",
        date: s.date,
        refNo: s.invoice_no,
        partyName: s.party_name,
        paymentMode: s.payment_mode,
        amountPaise: s.total,
        paidPaise: s.paid_amount,
      });
    }

    for (const p of purchaseEntries) {
      if (p.status === "cancelled") continue;
      list.push({
        key: `purchase-${p.invoice_no}`,
        kind: "purchase",
        date: p.date,
        refNo: p.supplier_invoice_no ? `${p.invoice_no} (${p.supplier_invoice_no})` : p.invoice_no,
        partyName: p.party_name,
        paymentMode: p.payment_mode,
        amountPaise: p.total,
        paidPaise: p.paid_amount,
      });
    }

    for (const pay of paymentEntries) {
      const isReceipt = pay.credit > 0;
      list.push({
        key: `pay-${pay.id}`,
        kind: isReceipt ? "receipt" : "payment",
        date: pay.date,
        refNo: pay.ref_id || `PAY-${pay.id}`,
        partyName: pay.party_name,
        paymentMode: pay.payment_mode,
        amountPaise: isReceipt ? pay.credit : pay.debit,
        paidPaise: isReceipt ? pay.credit : pay.debit,
        remark: pay.remark,
      });
    }

    for (const v of posVouchers) {
      list.push({
        key: `${v.kind}-${v.ref_no}`,
        kind: v.kind,
        date: v.date,
        refNo: v.ref_no,
        partyName: v.party_name,
        paymentMode: v.kind === "writeoff" ? "writeoff" : "adjustment",
        amountPaise: v.amount_paise,
        paidPaise: 0,
        remark: v.original_invoice_no
          ? `Orig: ${v.original_invoice_no}${v.reason ? ` • ${v.reason}` : ""}`
          : v.reason,
      });
    }

    return list.sort((a, b) => {
      if (b.date !== a.date) return b.date.localeCompare(a.date);
      return b.refNo.localeCompare(a.refNo);
    });
  }, [salesEntries, purchaseEntries, paymentEntries, posVouchers]);

  const totals = useMemo(() => {
    let saleTotal = 0;
    let purchaseTotal = 0;
    let moneyIn = 0;
    let moneyOut = 0;

    for (const r of allRows) {
      if (r.kind === "sale") {
        saleTotal += r.amountPaise;
        moneyIn += r.paidPaise;
      } else if (r.kind === "purchase") {
        purchaseTotal += r.amountPaise;
        moneyOut += r.paidPaise;
      } else if (r.kind === "receipt") {
        moneyIn += r.amountPaise;
      } else if (r.kind === "payment") {
        moneyOut += r.amountPaise;
      }
    }
    return { saleTotal, purchaseTotal, moneyIn, moneyOut };
  }, [allRows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allRows.filter((r) => {
      if (filterType === "sale" && r.kind !== "sale") return false;
      if (filterType === "purchase" && r.kind !== "purchase") return false;
      if (filterType === "receipt" && r.kind !== "receipt") return false;
      if (filterType === "payment" && r.kind !== "payment") return false;
      if (filterType === "credit_note" && r.kind !== "credit_note") return false;
      if (filterType === "debit_note" && r.kind !== "debit_note") return false;
      if (filterType === "writeoff" && r.kind !== "writeoff") return false;

      if (!q) return true;
      return (
        r.partyName.toLowerCase().includes(q) ||
        r.refNo.toLowerCase().includes(q) ||
        r.paymentMode.toLowerCase().includes(q) ||
        (r.remark && r.remark.toLowerCase().includes(q))
      );
    });
  }, [allRows, filterType, searchQuery]);

  const formatMode = (mode: string) => {
    const m = (mode || "").toLowerCase();
    if (m === "cash") return lang === "hi" ? "नकद (Cash)" : "Cash";
    if (m === "credit") return lang === "hi" ? "उधार (Credit)" : "Credit";
    if (m === "upi_bank" || m === "bank") return lang === "hi" ? "बैंक/UPI" : "Bank/UPI";
    return mode;
  };

  return (
    <div data-testid="daybook-view" className="h-full flex flex-col gap-3 overflow-hidden">
      {/* Header & Date Presets */}
      <div className="bg-surface border border-border rounded-panel p-3.5 shadow-2xs flex flex-wrap items-center justify-between gap-3 flex-shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-800 border border-emerald-200 flex items-center justify-center flex-shrink-0">
            <BookOpen size={20} />
          </div>
          <div>
            <h1 className="font-serif text-lg sm:text-xl font-bold text-ink leading-tight">
              {lang === "hi" ? "दैनिक बही (Day Book)" : "Day Book (Daily Transactions)"}
            </h1>
            <p className="text-xs text-muted">
              {lang === "hi"
                ? "सभी बिक्री, खरीद और पेमेंट एक जगह • तुरंत सुधार (Alter), प्रिंट या WhatsApp करें"
                : "All sales, purchases & payments in one place • 1-click Alter, Print or WhatsApp"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 bg-paper p-1 rounded-xl border border-border text-xs">
            <button
              type="button"
              onClick={() => applyPreset("today")}
              className="px-2.5 py-1 rounded-lg hover:bg-emerald-100 font-bold text-ink cursor-pointer transition-colors"
            >
              {lang === "hi" ? "आज" : "Today"}
            </button>
            <button
              type="button"
              onClick={() => applyPreset("yesterday")}
              className="px-2.5 py-1 rounded-lg hover:bg-emerald-100 font-bold text-ink cursor-pointer transition-colors"
            >
              {lang === "hi" ? "कल" : "Yesterday"}
            </button>
            <button
              type="button"
              onClick={() => applyPreset("7days")}
              className="px-2.5 py-1 rounded-lg hover:bg-emerald-100 font-bold text-ink cursor-pointer transition-colors"
            >
              {lang === "hi" ? "7 दिन" : "7 Days"}
            </button>
            <button
              type="button"
              onClick={() => applyPreset("month")}
              className="px-2.5 py-1 rounded-lg hover:bg-emerald-100 font-bold text-ink cursor-pointer transition-colors"
            >
              {lang === "hi" ? "इस माह" : "Month"}
            </button>
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            <IndianDateInput
              id="daybook-from-date"
              autoFocus
              value={fromDate}
              onChange={setFromDate}
              onEnterNext={() => document.getElementById("daybook-to-date")?.focus()}
              className="w-28 px-2 py-1.5 bg-paper border border-border rounded-lg font-mono font-bold text-ink focus:outline-none focus:ring-2 focus:ring-emerald-500 text-center"
            />
            <span className="text-muted font-bold">➔</span>
            <IndianDateInput
              id="daybook-to-date"
              value={toDate}
              onChange={setToDate}
              className="w-28 px-2 py-1.5 bg-paper border border-border rounded-lg font-mono font-bold text-ink focus:outline-none focus:ring-2 focus:ring-emerald-500 text-center"
            />
          </div>

          <button
            type="button"
            onClick={loadDayBook}
            disabled={loading}
            className="p-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 cursor-pointer transition-colors"
            title={lang === "hi" ? "ताज़ा करें" : "Refresh"}
          >
            <RefreshCw size={16} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 flex-shrink-0">
        <div className="bg-emerald-50/90 border border-emerald-200 rounded-xl p-3">
          <div className="text-[11px] font-bold text-emerald-800 uppercase">
            {lang === "hi" ? "कुल बिक्री (Sale)" : "Total Sale"}
          </div>
          <div className="text-xl font-bold font-mono text-emerald-950 mt-0.5">
            {formatCurrency(totals.saleTotal)}
          </div>
        </div>
        <div className="bg-amber-50/90 border border-amber-200 rounded-xl p-3">
          <div className="text-[11px] font-bold text-amber-800 uppercase">
            {lang === "hi" ? "कुल खरीद (Purchase)" : "Total Purchase"}
          </div>
          <div className="text-xl font-bold font-mono text-amber-950 mt-0.5">
            {formatCurrency(totals.purchaseTotal)}
          </div>
        </div>
        <div className="bg-teal-50/90 border border-teal-200 rounded-xl p-3">
          <div className="text-[11px] font-bold text-teal-800 uppercase">
            {lang === "hi" ? "पैसा मिला (Cash In)" : "Money Received"}
          </div>
          <div className="text-xl font-bold font-mono text-teal-950 mt-0.5">
            {formatCurrency(totals.moneyIn)}
          </div>
        </div>
        <div className="bg-rose-50/80 border border-rose-200 rounded-xl p-3">
          <div className="text-[11px] font-bold text-rose-800 uppercase">
            {lang === "hi" ? "पैसा दिया (Cash Out)" : "Money Paid"}
          </div>
          <div className="text-xl font-bold font-mono text-rose-950 mt-0.5">
            {formatCurrency(totals.moneyOut)}
          </div>
        </div>
      </div>

      {/* Filter Pills + Search */}
      <div className="bg-surface border border-border rounded-panel p-2.5 flex flex-wrap items-center justify-between gap-2.5 flex-shrink-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          {(
            [
              { id: "all", hi: "सभी (All)", en: "All" },
              { id: "sale", hi: "बिक्री (Sale)", en: "Sale" },
              { id: "purchase", hi: "खरीद (Purchase)", en: "Purchase" },
              { id: "credit_note", hi: "क्रेडिट नोट (CN)", en: "Credit Note" },
              { id: "debit_note", hi: "डेबिट नोट (DN)", en: "Debit Note" },
              { id: "writeoff", hi: "एक्सपायरी (EXP)", en: "Write-Off" },
              { id: "receipt", hi: "पैसा मिला (Receipt)", en: "Receipt (In)" },
              { id: "payment", hi: "पैसा दिया (Payment)", en: "Payment (Out)" },
            ] as const
          ).map((pill) => (
            <button
              key={pill.id}
              type="button"
              data-testid={`daybook-filter-${pill.id}`}
              onClick={() => setFilterType(pill.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                filterType === pill.id
                  ? "bg-emerald-700 text-white shadow-xs"
                  : "bg-paper border border-border text-ink hover:bg-emerald-50"
              }`}
            >
              {lang === "hi" ? pill.hi : pill.en}
            </button>
          ))}
        </div>

        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            type="text"
            data-testid="daybook-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              lang === "hi"
                ? "पार्टी का नाम या बिल नंबर खोजें..."
                : "Search party name or bill no..."
            }
            className="w-full pl-9 pr-3 py-1.5 bg-paper border border-border rounded-xl text-xs font-medium text-ink focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
          />
        </div>
      </div>

      {error && (
        <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center gap-2 flex-shrink-0">
          <AlertCircle size={16} className="text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {/* Unified Table */}
      <div className="flex-1 bg-surface border border-border rounded-panel overflow-hidden flex flex-col min-h-0 shadow-2xs">
        <div className="flex-1 overflow-auto">
          <table className="w-full text-left border-collapse text-xs sm:text-sm">
            <thead className="bg-slate-50 border-b border-border sticky top-0 z-10 text-[11px] uppercase tracking-wider text-muted font-bold">
              <tr>
                <th className="py-2.5 px-3">{lang === "hi" ? "तारीख" : "Date"}</th>
                <th className="py-2.5 px-3">{lang === "hi" ? "प्रकार" : "Type"}</th>
                <th className="py-2.5 px-3">{lang === "hi" ? "बिल / रेफ नं." : "Bill / Ref No"}</th>
                <th className="py-2.5 px-3">{lang === "hi" ? "पार्टी का नाम" : "Party Name"}</th>
                <th className="py-2.5 px-3">{lang === "hi" ? "माध्यम" : "Mode"}</th>
                <th className="py-2.5 px-3 text-right">{lang === "hi" ? "राशि" : "Amount"}</th>
                <th className="py-2.5 px-3 text-right">{lang === "hi" ? "त्वरित कार्य (Actions)" : "Quick Actions"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70">
              {loading && filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-muted text-sm">
                    {lang === "hi" ? "लोड हो रहा है..." : "Loading Day Book..."}
                  </td>
                </tr>
              ) : filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-muted text-sm">
                    {lang === "hi"
                      ? "इस अवधि में कोई लेन-देन नहीं मिला।"
                      : "No transactions found for this period."}
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => {
                  const badgeClass =
                    row.kind === "sale"
                      ? "bg-emerald-100 text-emerald-800 border-emerald-200"
                      : row.kind === "purchase"
                      ? "bg-amber-100 text-amber-800 border-amber-200"
                      : row.kind === "credit_note"
                      ? "bg-orange-100 text-orange-800 border-orange-200"
                      : row.kind === "debit_note"
                      ? "bg-indigo-100 text-indigo-800 border-indigo-200"
                      : row.kind === "writeoff"
                      ? "bg-red-100 text-red-800 border-red-200"
                      : row.kind === "receipt"
                      ? "bg-teal-100 text-teal-800 border-teal-200"
                      : "bg-rose-100 text-rose-800 border-rose-200";

                  const badgeLabel =
                    row.kind === "sale"
                      ? lang === "hi" ? "बिक्री (SALE)" : "SALE"
                      : row.kind === "purchase"
                      ? lang === "hi" ? "खरीद (PURCHASE)" : "PURCHASE"
                      : row.kind === "credit_note"
                      ? "CREDIT NOTE"
                      : row.kind === "debit_note"
                      ? "DEBIT NOTE"
                      : row.kind === "writeoff"
                      ? "EXPIRY WRITE-OFF"
                      : row.kind === "receipt"
                      ? lang === "hi" ? "पैसा मिला" : "RECEIPT"
                      : lang === "hi" ? "पैसा दिया" : "PAYMENT";

                  const invoiceNoOnly = row.refNo.split(" (")[0];

                  return (
                    <tr key={row.key} className="hover:bg-emerald-50/40 transition-colors">
                      <td className="py-2.5 px-3 font-mono text-xs text-muted whitespace-nowrap">
                        {formatShortDate(row.date)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${badgeClass}`}>
                          {badgeLabel}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono font-bold text-ink whitespace-nowrap">
                        {row.refNo}
                      </td>
                      <td className="py-2.5 px-3 font-semibold text-ink">
                        <div>{row.partyName}</div>
                        {row.remark && (
                          <div className="text-[11px] text-muted font-normal truncate max-w-xs">
                            {row.remark}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-muted whitespace-nowrap">
                        {formatMode(row.paymentMode)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-ink whitespace-nowrap">
                        {formatCurrency(row.amountPaise)}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {(row.kind === "sale" || row.kind === "purchase") && (
                            <button
                              type="button"
                              data-testid={`daybook-alter-${invoiceNoOnly}`}
                              onClick={() => onAlterInvoice(invoiceNoOnly, row.kind as "sale" | "purchase")}
                              className="px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 text-xs font-bold inline-flex items-center gap-1 cursor-pointer transition-colors"
                              title={lang === "hi" ? "इस बिल में बदलाव करें" : "Alter this bill"}
                            >
                              <Edit size={13} />
                              <span>{lang === "hi" ? "सुधारें" : "Alter"}</span>
                            </button>
                          )}

                          {(row.kind === "sale" || row.kind === "credit_note" || row.kind === "debit_note") && (
                            <>
                              <button
                                type="button"
                                data-testid={`daybook-print-${invoiceNoOnly}`}
                                onClick={() => onPrintInvoice(invoiceNoOnly, "with_tax", false)}
                                className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 text-xs font-bold inline-flex items-center gap-1 cursor-pointer transition-colors"
                                title={lang === "hi" ? "प्रिंट करें" : "Print"}
                              >
                                <Printer size={13} />
                                <span>{lang === "hi" ? "प्रिंट" : "Print"}</span>
                              </button>
                              {row.kind === "sale" && (
                                <button
                                  type="button"
                                  data-testid={`daybook-whatsapp-${invoiceNoOnly}`}
                                  onClick={() => onPrintInvoice(invoiceNoOnly, "with_tax", true)}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer transition-colors"
                                  title={lang === "hi" ? "WhatsApp पर भेजें" : "Send on WhatsApp"}
                                >
                                  <span>📱 WhatsApp</span>
                                </button>
                              )}
                            </>
                          )}

                          {(row.kind === "receipt" || row.kind === "payment") && (
                            <button
                              type="button"
                              onClick={() => onNavigate("Len-Den")}
                              className="px-2.5 py-1 rounded-lg bg-teal-100 hover:bg-teal-200 text-teal-900 border border-teal-300 text-xs font-bold cursor-pointer transition-colors"
                            >
                              {lang === "hi" ? "खाता देखें" : "Open Khata"}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

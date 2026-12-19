import React, { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Party, PartyBalance, PendingBill, SearchableOption, Feedback, SessionUser } from "../types";
import { Translations, Language } from "../i18n";
import { formatCurrency, formatRupeesCompact, formatDate } from "../utils/formatters";
import { localTodayIso } from "../utils/dateUtils";
import { SearchableSelect } from "../components/SearchableSelect";
import { FeedbackBanner } from "../components/FeedbackBanner";
import { AddPartyModal } from "../components/AddPartyModal";
import { IndianDateInput } from "../components/IndianDateInput";
import {
  Wallet,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Landmark,
  Plus,
  X,
} from "../components/icons";

export const isWalkInParty = (p: { name: string; id?: number }) => {
  const n = (p.name || "").toLowerCase();
  return (
    n.includes("walk-in") ||
    n.includes("cash sale") ||
    n.includes("नकद बिक्री") ||
    (p.id === 1 && n.includes("cash"))
  );
};

export interface PaymentViewProps {
  refreshTrigger: number;
  onRefresh?: () => void;
  t: Translations;
  lang: Language;
  currentUser?: SessionUser | null;
  initialPartyId?: number | null;
  initialType?: "receipt" | "payment";
  initialParties?: Party[];
  initialBalances?: PartyBalance[];
  initialPendingBills?: PendingBill[];
  initialAmount?: string;
  initialMatchedInvoiceNo?: string;
  onDirtyChange?: (isDirty: boolean) => void;
  onSavingChange?: (isSaving: boolean) => void;
}

export function PaymentView({
  refreshTrigger,
  onRefresh,
  t,
  lang,
  currentUser,
  initialPartyId,
  initialType = "receipt",
  initialParties,
  initialBalances,
  initialPendingBills,
  initialAmount,
  initialMatchedInvoiceNo,
  onDirtyChange,
  onSavingChange,
}: PaymentViewProps) {
  const isStaff = currentUser?.role === "staff";
  const [paymentType, setPaymentType] = useState<"receipt" | "payment">(
    isStaff ? "receipt" : initialType
  );

  useEffect(() => {
    if (isStaff && paymentType === "payment") {
      setPaymentType("receipt");
      setPartyId("");
      setMatchedInvoiceNo("");
      setCustomRefId("");
    }
  }, [isStaff, paymentType]);
  const isReceipt = paymentType === "receipt";
  const [partyId, setPartyId] = useState<string>(() => {
    if (initialPartyId) {
      return initialPartyId.toString();
    }
    return "";
  });
  const [amountRupees, setAmountRupees] = useState(initialAmount || "");
  const [paymentMode, setPaymentMode] = useState<"cash" | "upi_bank" | "bank">("cash");
  const [date, setDate] = useState(() => localTodayIso());
  const [remark, setRemark] = useState("");
  const [customRefId, setCustomRefId] = useState(initialMatchedInvoiceNo || "");
  const [matchedInvoiceNo, setMatchedInvoiceNo] = useState(initialMatchedInvoiceNo || "");

  const [parties, setParties] = useState<Party[]>(initialParties || []);
  const [balances, setBalances] = useState<PartyBalance[]>(initialBalances || []);
  const [pendingBills, setPendingBills] = useState<(PendingBill & { party_name?: string })[]>(initialPendingBills || []);
  const [billScope, setBillScope] = useState<"all" | "party">("all");
  const [billSearch, setBillSearch] = useState("");
  const [loadingBills, setLoadingBills] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [isPartyModalOpen, setIsPartyModalOpen] = useState(false);

  // Dirty flag when user has entered data not yet saved
  const isDirty = Boolean(
    partyId !== "" ||
    amountRupees.trim() !== "" ||
    remark.trim() !== "" ||
    matchedInvoiceNo !== ""
  );

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    onSavingChange?.(saving);
  }, [saving, onSavingChange]);

  // Load parties and party balances with partyType filter based on tab
  const loadPartiesAndBalances = async (targetType?: "customer" | "supplier") => {
    try {
      const activeFilter = targetType || (paymentType === "receipt" ? "customer" : "supplier");
      const [ptList, balList] = await Promise.all([
        invoke<Party[]>("get_parties_cmd", { partyType: activeFilter }),
        invoke<PartyBalance[]>("get_party_balances_cmd"),
      ]);
      setParties(ptList);
      setBalances(balList);
    } catch (e) {
      console.error("loadPartiesAndBalances error:", e);
    }
  };

  useEffect(() => {
    const targetType = paymentType === "receipt" ? "customer" : "supplier";
    loadPartiesAndBalances(targetType);
  }, [paymentType, refreshTrigger]);

  useEffect(() => {
    if (initialType) {
      setPaymentType(initialType);
    }
  }, [initialType]);

  useEffect(() => {
    if (initialPartyId !== undefined) {
      setPartyId(initialPartyId ? initialPartyId.toString() : "");
      setMatchedInvoiceNo("");
      setCustomRefId("");
    }
  }, [initialPartyId]);

  // Load pending bills: either for selected party ("party") or across all parties with due ("all")
  useEffect(() => {
    if (partyId && billScope === "party") {
      const pId = parseInt(partyId);
      if (isNaN(pId)) return;

      setLoadingBills(true);
      invoke<PendingBill[]>("get_pending_bills_cmd", { partyId: pId })
        .then((bills) => {
          const pName = parties.find((p) => p.id === pId)?.name;
          const withParty = (bills || []).map((b) => ({
            ...b,
            party_id: b.party_id || pId,
            party_name: pName,
          }));
          setPendingBills(withParty);
        })
        .catch((e) => {
          console.error("get_pending_bills_cmd error:", e);
          if (!initialPendingBills) setPendingBills([]);
        })
        .finally(() => setLoadingBills(false));
      return;
    }

    // All Parties scope (or no party selected yet)
    if (initialPendingBills && initialPendingBills.length > 0) {
      setPendingBills(initialPendingBills);
      return;
    }
    if (parties.length === 0) {
      setPendingBills([]);
      return;
    }

    // Fetch pending bills for parties with non-zero balance (or first 25 parties)
    const candidateParties = parties
      .filter((p) => !isWalkInParty(p))
      .filter((p) => {
        const bal = balances.find((b) => b.party_id === p.id);
        return !bal || bal.net_balance !== 0;
      })
      .slice(0, 30);

    if (candidateParties.length === 0) {
      setPendingBills([]);
      return;
    }

    let cancelled = false;
    setLoadingBills(true);
    Promise.all(
      candidateParties.map((p) =>
        invoke<PendingBill[]>("get_pending_bills_cmd", { partyId: p.id })
          .then((bills) =>
            (bills || []).map((b) => ({
              ...b,
              party_id: b.party_id || p.id,
              party_name: p.name,
            }))
          )
          .catch(() => [] as (PendingBill & { party_name?: string })[])
      )
    )
      .then((results) => {
        if (cancelled) return;
        const merged = results.flat().sort((a, b) => (b.date || "").localeCompare(a.date || ""));
        setPendingBills(merged);
      })
      .finally(() => {
        if (!cancelled) setLoadingBills(false);
      });

    return () => {
      cancelled = true;
    };
  }, [partyId, billScope, parties, balances]);

  useEffect(() => {
    const tId = setTimeout(() => {
      document.getElementById("payment-party-trigger")?.focus();
    }, 120);
    return () => clearTimeout(tId);
  }, [paymentType]);

  useEffect(() => {
    const onPaymentKeyDown = (e: KeyboardEvent) => {
      if (isPartyModalOpen) return;
      if (e.altKey && (e.key === "r" || e.key === "R")) {
        e.preventDefault();
        setPaymentType("receipt");
        setPartyId("");
        setMatchedInvoiceNo("");
        setCustomRefId("");
      } else if (e.altKey && (e.key === "p" || e.key === "P") && !isStaff) {
        e.preventDefault();
        setPaymentType("payment");
        setPartyId("");
        setMatchedInvoiceNo("");
        setCustomRefId("");
      } else if (e.altKey && (e.key === "b" || e.key === "B")) {
        e.preventDefault();
        const firstBill = document.querySelector<HTMLElement>('[data-testid^="pending-bill-row-"]');
        firstBill?.focus();
      }
    };
    window.addEventListener("keydown", onPaymentKeyDown);
    return () => window.removeEventListener("keydown", onPaymentKeyDown);
  }, [isPartyModalOpen, isStaff]);

  // Filter out Cash Sale (Walk-in) parties
  const selectableParties = parties.filter((p) => !isWalkInParty(p));

  const selectedParty = selectableParties.find((p) => p.id.toString() === partyId);
  const selectedBalance = balances.find((b) => b.party_id.toString() === partyId);
  const currentNetBalance = selectedBalance ? selectedBalance.net_balance : 0;

  // Filter pending bills according to current tab
  // "पैसा मिला": customer's sale bills
  // "पैसा दिया": supplier's purchase bills
  const filteredPendingBills = pendingBills.filter((bill) => {
    const typeOk = paymentType === "receipt" ? bill.bill_type === "sale" : bill.bill_type === "purchase";
    if (!typeOk) return false;
    if (billScope === "party" && partyId && bill.party_id && bill.party_id.toString() !== partyId) {
      return false;
    }
    if (billSearch.trim()) {
      const q = billSearch.trim().toLowerCase();
      return (
        bill.invoice_no.toLowerCase().includes(q) ||
        (bill.party_name || "").toLowerCase().includes(q)
      );
    }
    return true;
  });

  const matchedBill = pendingBills.find((b) => b.invoice_no === matchedInvoiceNo);
  const maxAllowedPaise = matchedBill ? matchedBill.pending_amount : null;

  // Calculate parsed amount in paise
  const parsedAmountPaise = Math.round((parseFloat(amountRupees || "0") || 0) * 100);
  const isAmountExceeded = maxAllowedPaise !== null && parsedAmountPaise > maxAllowedPaise;

  // Calculate projected new balance after this entry
  const projectedBalance =
    paymentType === "receipt"
      ? currentNetBalance - parsedAmountPaise
      : currentNetBalance + parsedAmountPaise;

  const partyOptions: SearchableOption[] = selectableParties.map((p) => {
    const bal = balances.find((b) => b.party_id === p.id);
    let balLabel = "";
    if (bal) {
      if (bal.net_balance > 0) {
        balLabel = ` (लेना: ${formatCurrency(bal.net_balance)})`;
      } else if (bal.net_balance < 0) {
        balLabel = ` (देना: ${formatCurrency(Math.abs(bal.net_balance))})`;
      }
    }
    return {
      value: p.id.toString(),
      label: p.name + balLabel,
      subLabel: p.village ? p.village : p.phone || undefined,
      badge:
        p.party_type === "customer"
          ? t.common.customer
          : p.party_type === "supplier"
          ? t.common.supplier
          : undefined,
    };
  });

  const handlePartyChange = (newPartyId: string) => {
    if (newPartyId !== partyId) {
      setPartyId(newPartyId);
      setMatchedInvoiceNo("");
      setCustomRefId("");
    }
  };

  const handleSelectPendingBill = (bill: PendingBill) => {
    if (matchedInvoiceNo === bill.invoice_no) {
      // Unselect
      setMatchedInvoiceNo("");
      setCustomRefId("");
    } else {
      // Auto-select the party when a pending bill is chosen
      if (bill.party_id && bill.party_id.toString() !== partyId) {
        setPartyId(bill.party_id.toString());
      }
      setMatchedInvoiceNo(bill.invoice_no);
      setCustomRefId(bill.invoice_no);
      // Pre-fill payment amount with the pending balance
      setAmountRupees((bill.pending_amount / 100).toFixed(2));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (!partyId) {
      setFeedback({ message: lang === "hi" ? "पहले पार्टी चुनो" : "Please select a party first", isError: true });
      return;
    }

    const amt = parseFloat(amountRupees);
    if (isNaN(amt) || amt <= 0) {
      setFeedback({ message: t.payment.validationAmount, isError: true });
      return;
    }

    const amountPaise = Math.round(amt * 100);

    // Bakaya se zyada na ho
    if (matchedBill && amountPaise > matchedBill.pending_amount) {
      setFeedback({
        message:
          lang === "hi"
            ? `रकम बकाया राशि (${formatCurrency(matchedBill.pending_amount)}) से ज़्यादा नहीं हो सकती!`
            : `Amount cannot exceed pending bill (${formatCurrency(matchedBill.pending_amount)})!`,
        isError: true,
      });
      return;
    }

    setSaving(true);
    const effectiveRefId = matchedInvoiceNo || customRefId.trim() || undefined;

    const payload = {
      party_id: parseInt(partyId),
      payment_type: paymentType,
      amount_paise: amountPaise,
      payment_mode: paymentMode,
      date,
      remark: remark.trim() || undefined,
      ref_id: effectiveRefId,
    };

    try {
      await invoke<string>("record_payment_cmd", { payload });
      const partyName = selectedParty?.name || "";

      // Fetch fresh balances and filtered parties from Rust
      const currentTargetType = paymentType === "receipt" ? "customer" : "supplier";
      const [ptList, balList] = await Promise.all([
        invoke<Party[]>("get_parties_cmd", { partyType: currentTargetType }),
        invoke<PartyBalance[]>("get_party_balances_cmd"),
      ]);
      setParties(ptList);
      setBalances(balList);

      const updatedBal = balList.find((b) => b.party_id.toString() === partyId);
      const remainingPaise = updatedBal ? Math.abs(updatedBal.net_balance) : 0;
      const formattedRemaining = formatRupeesCompact(remainingPaise);
      const formattedAmount = formatRupeesCompact(amountPaise);

      // "₹500 सुरेश से मिले. अब बाकी: ₹1,500"
      const successMsg =
        lang === "hi"
          ? paymentType === "receipt"
            ? `${formattedAmount} ${partyName} से मिले. अब बाकी: ${formattedRemaining}`
            : `${formattedAmount} ${partyName} को दिए. अब बाकी: ${formattedRemaining}`
          : paymentType === "receipt"
          ? `${formattedAmount} received from ${partyName}. Remaining: ${formattedRemaining}`
          : `${formattedAmount} paid to ${partyName}. Remaining: ${formattedRemaining}`;

      setFeedback({ message: successMsg, isError: false });

      // Form khali ho
      setPartyId("");
      setAmountRupees("");
      setRemark("");
      setCustomRefId("");
      setMatchedInvoiceNo("");
      setPendingBills([]);

      if (onRefresh) onRefresh();
    } catch (err: any) {
      console.error("record_payment_cmd error:", err);
      setFeedback({ message: String(err), isError: true });
    } finally {
      setSaving(false);
    }
  };

  const partyDisplayName = selectedParty ? selectedParty.name : "पार्टी";
  const amountDisplay =
    amountRupees && parseFloat(amountRupees) > 0
      ? formatRupeesCompact(Math.round(parseFloat(amountRupees) * 100))
      : "₹0";

  return (
    <div className="h-full max-h-full flex flex-col justify-between overflow-hidden gap-2 text-ink font-body select-none">
      {/* Header + Huge Color-Coded Receipt / Payment Mode Switcher */}
      <div
        className={`flex flex-col gap-2 p-2.5 px-3.5 bg-surface border border-border border-t-4 ${
          paymentType === "receipt" ? "border-t-emerald-600" : "border-t-rose-600"
        } rounded-panel flex-shrink-0 shadow-2xs`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div
              className={`w-7 h-7 rounded-lg flex items-center justify-center ${
                paymentType === "receipt"
                  ? "bg-emerald-100 text-emerald-700"
                  : "bg-rose-100 text-rose-700"
              }`}
            >
              <Wallet size={16} strokeWidth={2} />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold font-serif tracking-tight text-slate-900 leading-tight">
                {t.payment.title}
              </h2>
            </div>
          </div>

          <div
            data-testid="payment-mode-status-banner"
            className={`px-3 py-1 rounded-full text-xs font-black tracking-wide border ${
              paymentType === "receipt"
                ? "bg-emerald-50 text-emerald-800 border-emerald-300"
                : "bg-rose-50 text-rose-800 border-rose-300"
            }`}
          >
            {paymentType === "receipt"
              ? lang === "hi"
                ? "🟢 पैसा आ रहा है (RECEIPT • CASH IN)"
                : "🟢 RECORDING RECEIPT (CASH IN)"
              : lang === "hi"
              ? "🔴 पैसा जा रहा है (PAYMENT • CASH OUT)"
              : "🔴 RECORDING PAYMENT (CASH OUT)"}
          </div>
        </div>

        {/* Full-Width Unmistakable Mode Tabs */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            data-testid="payment-tab-receipt"
            onClick={() => {
              setPaymentType("receipt");
              setPartyId("");
              setMatchedInvoiceNo("");
              setCustomRefId("");
            }}
            className={`flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer border-2 ${
              paymentType === "receipt"
                ? "bg-emerald-600 border-emerald-700 text-white shadow-md"
                : "bg-slate-50 border-slate-200 text-slate-600 hover:bg-emerald-50 hover:border-emerald-300 hover:text-emerald-800"
            }`}
          >
            <ArrowDownLeft
              size={17}
              strokeWidth={2.5}
              className={paymentType === "receipt" ? "text-emerald-100" : "text-emerald-600"}
            />
            <span>
              {lang === "hi"
                ? "पैसा मिला — ग्राहक से (RECEIPT)"
                : "RECEIPT — Money In (Customer)"}
            </span>
          </button>

          {!isStaff ? (
            <button
              type="button"
              data-testid="payment-tab-payment"
              onClick={() => {
                setPaymentType("payment");
                setPartyId("");
                setMatchedInvoiceNo("");
                setCustomRefId("");
              }}
              className={`flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer border-2 ${
                paymentType === "payment"
                  ? "bg-rose-600 border-rose-700 text-white shadow-md"
                  : "bg-slate-50 border-slate-200 text-slate-600 hover:bg-rose-50 hover:border-rose-300 hover:text-rose-800"
              }`}
            >
              <ArrowUpRight
                size={17}
                strokeWidth={2.5}
                className={paymentType === "payment" ? "text-rose-100" : "text-rose-600"}
              />
              <span>
                {lang === "hi"
                  ? "पैसा दिया — सप्लायर को (PAYMENT)"
                  : "PAYMENT — Money Out (Supplier)"}
              </span>
            </button>
          ) : (
            <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-500 font-medium italic flex items-center justify-center">
              {lang === "hi"
                ? "🔒 सप्लायर भुगतान केवल व्यवस्थापक दर्ज कर सकते हैं"
                : "🔒 Supplier payments restricted to Owner"}
            </div>
          )}
        </div>
      </div>

      {/* Top Eye-Focus Keyboard Shortcut Ribbon */}
      <div className="bg-slate-900 text-slate-200 px-3 py-1 rounded-lg flex flex-wrap items-center justify-between gap-2 text-[10px] font-medium flex-shrink-0 shadow-2xs">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            <kbd className="px-1 py-0.5 bg-slate-700 rounded font-mono font-bold text-white">Enter</kbd>{" "}
            {lang === "hi" ? "आगे बढ़ें" : "Next"}
          </span>
          <span>
            <kbd className="px-1 py-0.5 bg-emerald-800 rounded font-mono font-bold text-white">Alt+R</kbd>{" "}
            {lang === "hi" ? "पैसा मिला (Receipt)" : "Receipt"}
          </span>
          {!isStaff && (
            <span>
              <kbd className="px-1 py-0.5 bg-rose-800 rounded font-mono font-bold text-white">Alt+P</kbd>{" "}
              {lang === "hi" ? "पैसा दिया (Payment)" : "Payment"}
            </span>
          )}
          <span>
            <kbd className="px-1 py-0.5 bg-slate-700 rounded font-mono font-bold text-white">Alt+B</kbd>{" "}
            {lang === "hi" ? "बकाया बिल चुनें" : "Pending Bills"}
          </span>
          <span>
            <kbd className="px-1 py-0.5 bg-slate-700 rounded font-mono font-bold text-white">←/→</kbd>{" "}
            {lang === "hi" ? "भुगतान मोड" : "Pay Mode"}
          </span>
        </div>
        <div>
          <kbd className="px-1.5 py-0.5 bg-emerald-700 rounded font-mono font-bold text-white">Ctrl+Enter</kbd>{" "}
          {lang === "hi" ? "सुरक्षित करें" : "Save Entry"}
        </div>
      </div>

      <FeedbackBanner feedback={feedback} />

      {/* Main Entry Form Layout: 2-Column Responsive Balanced Grid */}
      <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <div className="grid grid-cols-12 gap-2.5 flex-1 min-h-0 overflow-hidden">
          {/* Left Column: Party, Amount, Date, Mode, Remarks */}
          <div
            data-scroll="true"
            className="col-span-12 lg:col-span-6 h-full flex flex-col justify-between bg-white border border-slate-200 rounded-panel p-3 min-h-0 overflow-y-auto shadow-2xs space-y-2.5"
          >
            <div className="space-y-2.5">
              {/* Row 1: Party Selector & Date */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <div className="flex justify-between items-center">
                    <label className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                      {t.payment.partyLabel} *
                    </label>
                    <button
                      type="button"
                      onClick={() => setIsPartyModalOpen(true)}
                      className="text-[11px] text-emerald-700 hover:text-emerald-900 font-bold flex items-center gap-0.5 cursor-pointer"
                    >
                      <Plus size={12} strokeWidth={2} />
                      <span>{t.common.newParty}</span>
                    </button>
                  </div>
                  <div data-testid="payment-party-select">
                    <SearchableSelect
                      triggerId="payment-party-trigger"
                      options={partyOptions}
                      value={partyId}
                      onChange={handlePartyChange}
                      onEnterNext={() => {
                        const amtEl = document.querySelector('[data-testid="payment-amount-input"]') as HTMLInputElement | null;
                        amtEl?.focus();
                        amtEl?.select();
                      }}
                      placeholder={t.payment.partyPlaceholder}
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                    {t.payment.dateLabel} *
                  </label>
                  <IndianDateInput
                    required
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs font-mono font-bold text-slate-900 bg-white focus:outline-none focus:border-emerald-600 focus:ring-1 focus:ring-emerald-600"
                    value={date}
                    onChange={setDate}
                    onEnterNext={() => {
                      const amtEl = document.querySelector<HTMLInputElement>('[data-testid="payment-amount-input"]');
                      amtEl?.focus();
                      amtEl?.select();
                    }}
                  />
                </div>
              </div>

              {/* Linked Bill / Advance Type Pill Bar */}
              <div className="space-y-1">
                <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                  {lang === "hi" ? "2. बिल से जोड़ें या एडवांस" : "2. Linked Bill / Type"}
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {matchedBill && (
                    <button
                      type="button"
                      onClick={() => {}}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all ${
                        isReceipt
                          ? "bg-emerald-50 border-emerald-500 text-emerald-800"
                          : "bg-rose-50 border-rose-500 text-rose-800"
                      }`}
                    >
                      {lang === "hi" ? "बिल से:" : "Against Bill:"} {matchedBill.invoice_no} (
                      {lang === "hi" ? "बकाया" : "Due"} {formatCurrency(matchedBill.pending_amount)})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMatchedInvoiceNo("");
                      setCustomRefId("");
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer ${
                      !matchedBill
                        ? "bg-slate-800 border-slate-900 text-white shadow-2xs"
                        : "bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100"
                    }`}
                  >
                    {lang === "hi"
                      ? "Advance / बिना बिल (खाते में जमा)"
                      : "Advance / No Bill (On Account)"}
                  </button>
                </div>
              </div>

              {/* Row 2: Amount Input, Quick Chips & Partial/Advance Preview */}
              <div className="space-y-1.5">
                <div className="flex justify-between items-center">
                  <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                    {t.payment.amountLabel} *
                  </label>
                  {matchedBill && (
                    <span className="text-[11px] font-medium text-slate-500">
                      {lang === "hi" ? "बकाया:" : "Pending:"}{" "}
                      <strong className="text-rose-700 font-mono">
                        {formatCurrency(matchedBill.pending_amount)}
                      </strong>
                    </span>
                  )}
                </div>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-sm">
                    ₹
                  </span>
                  <input
                    required
                    data-testid="payment-amount-input"
                    type="number"
                    step="0.01"
                    min="0.01"
                    placeholder="0.00"
                    className={`w-full pl-7 pr-3 py-1.5 border rounded-lg text-sm font-mono font-bold text-slate-900 bg-white focus:outline-none ${
                      isAmountExceeded
                        ? "border-rose-500 ring-1 ring-rose-500 bg-rose-50/40"
                        : "border-slate-300 focus:border-emerald-600 focus:ring-1 focus:ring-emerald-600"
                    }`}
                    value={amountRupees}
                    onFocus={(e) => e.currentTarget.select()}
                    onWheel={(e) => e.currentTarget.blur()}
                    onChange={(e) => setAmountRupees(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.ctrlKey) {
                        e.preventDefault();
                        document.querySelector<HTMLButtonElement>(`[data-testid="payment-mode-${paymentMode === "upi_bank" ? "upi" : paymentMode}"]`)?.focus();
                      }
                    }}
                  />
                </div>
                {matchedBill && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setAmountRupees((matchedBill.pending_amount / 100).toFixed(2))}
                      className="px-2 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-[11px] font-bold cursor-pointer"
                    >
                      {lang === "hi" ? "पूरा" : "Full"} {formatCurrency(matchedBill.pending_amount)}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setAmountRupees((Math.round(matchedBill.pending_amount / 2) / 100).toFixed(2))
                      }
                      className="px-2 py-0.5 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-[11px] font-bold cursor-pointer"
                    >
                      {lang === "hi" ? "आधा" : "Half"}{" "}
                      {formatCurrency(Math.round(matchedBill.pending_amount / 2))}
                    </button>
                    {amountRupees && (
                      <button
                        type="button"
                        onClick={() => setAmountRupees("")}
                        className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-600 text-[11px] font-semibold cursor-pointer"
                      >
                        {lang === "hi" ? "साफ़ करें" : "Clear"}
                      </button>
                    )}
                  </div>
                )}

                {isAmountExceeded && maxAllowedPaise !== null && (
                  <div
                    className="flex items-center justify-between gap-2 text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5 font-semibold"
                    data-testid="payment-amount-error"
                  >
                    <span>
                      {lang === "hi"
                        ? `रकम बकाया राशि (${formatCurrency(maxAllowedPaise)}) से ज़्यादा नहीं हो सकती`
                        : `Amount cannot exceed pending bill (${formatCurrency(maxAllowedPaise)})`}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setMatchedInvoiceNo("");
                        setCustomRefId("");
                      }}
                      className="underline text-rose-800 hover:text-rose-950 font-bold whitespace-nowrap cursor-pointer"
                    >
                      {lang === "hi" ? "एडवांस में लें" : "Record as Advance"}
                    </button>
                  </div>
                )}

                {!isAmountExceeded && parsedAmountPaise > 0 && (
                  <div
                    className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold ${
                      matchedBill
                        ? parsedAmountPaise < matchedBill.pending_amount
                          ? "bg-amber-50/80 border-amber-200 text-amber-900"
                          : "bg-emerald-50/80 border-emerald-200 text-emerald-900"
                        : "bg-blue-50/80 border-blue-200 text-blue-900"
                    }`}
                  >
                    {matchedBill ? (
                      parsedAmountPaise < matchedBill.pending_amount ? (
                        <span>
                          {lang === "hi" ? "आधा / आंशिक भुगतान:" : "Half / Partial Payment:"} Bill{" "}
                          {formatCurrency(matchedBill.pending_amount)} →{" "}
                          {isReceipt
                            ? lang === "hi"
                              ? "मिला"
                              : "Receiving"
                            : lang === "hi"
                            ? "दिया"
                            : "Paying"}{" "}
                          <strong>{formatCurrency(parsedAmountPaise)}</strong> →{" "}
                          {lang === "hi" ? "शेष बकाया:" : "Remaining Due:"}{" "}
                          <strong>
                            {formatCurrency(matchedBill.pending_amount - parsedAmountPaise)}
                          </strong>
                        </span>
                      ) : (
                        <span>
                          ✓{" "}
                          {lang === "hi"
                            ? `पूरा हिसाब: बिल ${matchedBill.invoice_no} पूरी तरह चुकता हो जाएगा`
                            : `Full Settlement: Bill ${matchedBill.invoice_no} will be marked Paid`}
                        </span>
                      )
                    ) : (
                      <span>
                        {lang === "hi"
                          ? `Advance / खाते में जमा: ${formatCurrency(parsedAmountPaise)} सीधे ${
                              selectedParty?.name || "पार्टी"
                            } के खाते में जुड़ेंगे`
                          : `Advance / On-Account: ${formatCurrency(parsedAmountPaise)} will be credited to ${
                              selectedParty?.name || "Party"
                            } Khata`}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Party Balance Status Cards (If party is chosen) */}
              {selectedParty && (
                <div className="grid grid-cols-2 gap-2 p-2.5 rounded-lg bg-slate-50 border border-slate-200/80">
                  <div>
                    <span className="text-[10px] text-slate-500 font-bold uppercase tracking-wider block">
                      {t.payment.currentBalance}
                    </span>
                    <div className="flex items-baseline gap-1.5 mt-0.5">
                      <span
                        className={`text-base font-bold font-mono ${
                          currentNetBalance > 0
                            ? "text-emerald-700"
                            : currentNetBalance < 0
                            ? "text-rose-700"
                            : "text-slate-700"
                        }`}
                      >
                        {formatCurrency(Math.abs(currentNetBalance))}
                      </span>
                      <span className="text-[10px] font-medium text-slate-500">
                        {currentNetBalance > 0
                          ? lang === "hi" ? "लेना है" : "Receivable"
                          : currentNetBalance < 0
                          ? lang === "hi" ? "देना है" : "Payable"
                          : t.lenDen.settledText}
                      </span>
                    </div>
                  </div>

                  <div>
                    <span className="text-[10px] text-slate-500 font-bold uppercase tracking-wider block">
                      {t.payment.newBalance}
                    </span>
                    <div className="flex items-baseline gap-1.5 mt-0.5">
                      <span
                        className={`text-base font-bold font-mono ${
                          projectedBalance > 0
                            ? "text-emerald-700"
                            : projectedBalance < 0
                            ? "text-rose-700"
                            : "text-slate-700"
                        }`}
                      >
                        {formatCurrency(Math.abs(projectedBalance))}
                      </span>
                      <span className="text-[10px] font-medium text-slate-500">
                        {projectedBalance > 0
                          ? lang === "hi" ? "लेना रहेगा" : "Receivable"
                          : projectedBalance < 0
                          ? lang === "hi" ? "देना रहेगा" : "Payable"
                          : t.lenDen.settledText}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Payment Mode Selector */}
              <div className="space-y-1">
                <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                  {t.payment.modeLabel} * <span className="text-[10px] font-normal text-slate-400">(←/→, Enter)</span>
                </label>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    data-testid="payment-mode-cash"
                    onClick={() => setPaymentMode("cash")}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowRight") {
                        e.preventDefault();
                        setPaymentMode("upi_bank");
                        document.querySelector<HTMLButtonElement>('[data-testid="payment-mode-upi"]')?.focus();
                      } else if (e.key === "ArrowLeft") {
                        e.preventDefault();
                        setPaymentMode("bank");
                        document.querySelector<HTMLButtonElement>('[data-testid="payment-mode-bank"]')?.focus();
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        document.getElementById("payment-remark-input")?.focus();
                      }
                    }}
                    className={`py-1.5 px-3 rounded-lg text-xs font-bold border flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      paymentMode === "cash"
                        ? "bg-emerald-50 border-emerald-600 text-emerald-800 ring-1 ring-emerald-600 shadow-2xs"
                        : "border-slate-300 hover:bg-slate-50 text-slate-700 bg-white"
                    }`}
                  >
                    <Wallet
                      size={14}
                      className={paymentMode === "cash" ? "text-emerald-600" : "text-slate-400"}
                    />
                    <span>{lang === "hi" ? "नकद" : "Cash"}</span>
                  </button>

                  <button
                    type="button"
                    data-testid="payment-mode-upi"
                    onClick={() => setPaymentMode("upi_bank")}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowRight") {
                        e.preventDefault();
                        setPaymentMode("bank");
                        document.querySelector<HTMLButtonElement>('[data-testid="payment-mode-bank"]')?.focus();
                      } else if (e.key === "ArrowLeft") {
                        e.preventDefault();
                        setPaymentMode("cash");
                        document.querySelector<HTMLButtonElement>('[data-testid="payment-mode-cash"]')?.focus();
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        document.getElementById("payment-remark-input")?.focus();
                      }
                    }}
                    className={`py-1.5 px-3 rounded-lg text-xs font-bold border flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      paymentMode === "upi_bank"
                        ? "bg-emerald-50 border-emerald-600 text-emerald-800 ring-1 ring-emerald-600 shadow-2xs"
                        : "border-slate-300 hover:bg-slate-50 text-slate-700 bg-white"
                    }`}
                  >
                    <span className="font-mono font-bold text-xs">UPI</span>
                  </button>

                  <button
                    type="button"
                    data-testid="payment-mode-bank"
                    onClick={() => setPaymentMode("bank")}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowRight") {
                        e.preventDefault();
                        setPaymentMode("cash");
                        document.querySelector<HTMLButtonElement>('[data-testid="payment-mode-cash"]')?.focus();
                      } else if (e.key === "ArrowLeft") {
                        e.preventDefault();
                        setPaymentMode("upi_bank");
                        document.querySelector<HTMLButtonElement>('[data-testid="payment-mode-upi"]')?.focus();
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        document.getElementById("payment-remark-input")?.focus();
                      }
                    }}
                    className={`py-1.5 px-3 rounded-lg text-xs font-bold border flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      paymentMode === "bank"
                        ? "bg-emerald-50 border-emerald-600 text-emerald-800 ring-1 ring-emerald-600 shadow-2xs"
                        : "border-slate-300 hover:bg-slate-50 text-slate-700 bg-white"
                    }`}
                  >
                    <Landmark
                      size={14}
                      className={paymentMode === "bank" ? "text-emerald-600" : "text-slate-400"}
                    />
                    <span>{lang === "hi" ? "बैंक" : "Bank"}</span>
                  </button>
                </div>
              </div>

              {/* Remark and Ref ID */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                    {t.payment.remarkLabel}
                  </label>
                  <input
                    id="payment-remark-input"
                    type="text"
                    placeholder={t.payment.remarkPlaceholder}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs text-slate-900 bg-white focus:outline-none focus:border-emerald-600"
                    value={remark}
                    onChange={(e) => setRemark(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.ctrlKey) {
                        e.preventDefault();
                        document.getElementById("payment-ref-input")?.focus();
                      }
                    }}
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                    {t.payment.refIdLabel}
                  </label>
                  <input
                    id="payment-ref-input"
                    type="text"
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.ctrlKey) {
                        e.preventDefault();
                        document.querySelector<HTMLButtonElement>('[data-testid="payment-submit-btn"]')?.focus();
                      }
                    }}
                    placeholder={
                      matchedInvoiceNo
                        ? `${matchedInvoiceNo} (${lang === "hi" ? "बकाया बिल" : "Matched Bill"})`
                        : t.payment.refIdPlaceholder
                    }
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs font-mono text-slate-900 bg-white focus:outline-none focus:border-emerald-600"
                    value={customRefId}
                    onChange={(e) => {
                      setCustomRefId(e.target.value);
                      setMatchedInvoiceNo("");
                    }}
                  />
                </div>
              </div>
            </div>

            {/* Live Summary & Submit Button inside left card */}
            <div className="pt-2 border-t border-slate-100 flex flex-col gap-2 flex-shrink-0">
              <div className="text-xs font-semibold" data-testid="payment-live-summary">
                {!partyId ? (
                  <span className="text-slate-500 font-medium">
                    {lang === "hi" ? "पहले पार्टी चुनो" : "Please select a party first"}
                  </span>
                ) : paymentType === "receipt" ? (
                  <span className="text-emerald-800 bg-emerald-50 px-2.5 py-1 rounded-lg border border-emerald-200 block text-center">
                    {lang === "hi"
                      ? `${partyDisplayName} से ${amountDisplay} मिले, उनका लेना ${amountDisplay} कम होगा`
                      : `Received ${amountDisplay} from ${partyDisplayName}, outstanding will decrease by ${amountDisplay}`}
                  </span>
                ) : (
                  <span className="text-rose-800 bg-rose-50 px-2.5 py-1 rounded-lg border border-rose-200 block text-center">
                    {lang === "hi"
                      ? `${partyDisplayName} को ${amountDisplay} दिए, आपका देना ${amountDisplay} कम होगा`
                      : `Paid ${amountDisplay} to ${partyDisplayName}, liability will decrease by ${amountDisplay}`}
                  </span>
                )}
              </div>

              <button
                type="submit"
                data-testid="payment-submit-btn"
                disabled={saving || !partyId || !amountRupees || parsedAmountPaise <= 0 || isAmountExceeded}
                className={`w-full py-2.5 px-4 rounded-xl font-bold text-xs text-white shadow-sm transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                  paymentType === "receipt"
                    ? "bg-emerald-600 hover:bg-emerald-700"
                    : "bg-slate-800 hover:bg-slate-900"
                } disabled:opacity-50 disabled:cursor-not-allowed`}
              >
                {saving ? (
                  <span>{t.payment.savingBtn}</span>
                ) : !partyId ? (
                  <span>{lang === "hi" ? "पहले पार्टी चुनो" : "Select a party first"}</span>
                ) : (
                  <>
                    <CheckCircle2 size={15} strokeWidth={2} />
                    <span>
                      {paymentType === "receipt"
                        ? lang === "hi" ? "पैसा मिला दर्ज करें" : "Record Receipt"
                        : lang === "hi" ? "पैसा दिया दर्ज करें" : "Record Payment"}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Right Column: Pending Bills Selection List (Always Visible) */}
          <div
            data-scroll="true"
            className="col-span-12 lg:col-span-6 h-full flex flex-col bg-white border border-slate-200 rounded-panel p-3 min-h-0 overflow-hidden shadow-2xs"
            data-testid="pending-bills-section"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 flex-shrink-0">
              <div>
                <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                  {lang === "hi"
                    ? "बकाया क्रेडिट बिल (Unpaid / Partial)"
                    : "Pending Credit Bills (Unpaid / Partial)"}
                </h4>
                <p className="text-[11px] text-slate-500">
                  {lang === "hi"
                    ? "किसी भी बिल पर क्लिक करें — पार्टी और बकाया अपने आप भर जाएगा"
                    : "Click any bill to auto-select party & fill due amount"}
                </p>
              </div>
              <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg">
                <button
                  type="button"
                  onClick={() => setBillScope("all")}
                  className={`px-2 py-1 rounded-md text-[11px] font-bold cursor-pointer transition-colors ${
                    billScope === "all"
                      ? "bg-slate-900 text-white shadow-2xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {lang === "hi" ? "सभी पार्टियाँ" : "All Parties"}
                </button>
                <button
                  type="button"
                  disabled={!partyId}
                  onClick={() => setBillScope("party")}
                  className={`px-2 py-1 rounded-md text-[11px] font-bold cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                    billScope === "party"
                      ? "bg-slate-900 text-white shadow-2xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {lang === "hi" ? "चुनी हुई पार्टी" : "Selected Party"}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 mt-2 flex-shrink-0">
              <input
                type="text"
                value={billSearch}
                onChange={(e) => setBillSearch(e.target.value)}
                placeholder={
                  lang === "hi" ? "पार्टी या बिल नं. खोजें..." : "Search party or bill no..."
                }
                className="flex-1 px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-slate-50/60 focus:bg-white focus:outline-none focus:border-emerald-600"
              />
              {matchedInvoiceNo && (
                <button
                  type="button"
                  data-testid="clear-matched-bill-btn"
                  onClick={() => {
                    setMatchedInvoiceNo("");
                    setCustomRefId("");
                  }}
                  className="text-xs text-rose-600 hover:text-rose-800 flex items-center gap-1 font-bold cursor-pointer whitespace-nowrap"
                >
                  <X size={13} />
                  <span>{lang === "hi" ? "चुनाव हटाओ" : "Clear"}</span>
                </button>
              )}
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto mt-2 space-y-1.5" data-scroll="true">
              {loadingBills ? (
                <div className="h-full flex items-center justify-center py-6 text-center text-xs text-slate-400">
                  {t.common.loading}
                </div>
              ) : !partyId && filteredPendingBills.length === 0 ? (
                <div
                  data-testid="pending-bills-no-party"
                  className="h-full flex flex-col items-center justify-center p-6 bg-slate-50/60 rounded-xl text-xs text-slate-400 text-center border border-dashed border-slate-200 font-medium"
                >
                  <Wallet size={24} className="mb-1.5 opacity-40 text-slate-500" />
                  <span>
                    {lang === "hi"
                      ? "कोई बकाया क्रेडिट बिल नहीं मिला — पार्टी चुनकर सीधे एडवांस दर्ज करें"
                      : "No pending credit bills found — select a party to record advance"}
                  </span>
                </div>
              ) : filteredPendingBills.length === 0 ? (
                <div
                  data-testid="pending-bills-empty"
                  className="h-full flex flex-col items-center justify-center p-6 bg-slate-50/60 rounded-xl text-xs text-slate-500 text-center border border-dashed border-slate-200"
                >
                  <CheckCircle2 size={24} className="mb-1.5 text-emerald-600 opacity-60" />
                  <span className="font-bold text-slate-700">{t.payment.noPendingBills}</span>
                  <span className="text-[11px] text-slate-400 mt-0.5">
                    {lang === "hi"
                      ? "(सीधे खाते में एडवांस/भुगतान दर्ज हो जाएगा)"
                      : "(Payment will be recorded as Advance / On-Account)"}
                  </span>
                </div>
              ) : (
                filteredPendingBills.map((bill) => {
                  const isSelected = matchedInvoiceNo === bill.invoice_no;
                  const isPartial = bill.paid_amount > 0;
                  return (
                    <div
                      key={`${bill.party_id || ""}-${bill.invoice_no}`}
                      tabIndex={0}
                      data-testid={`pending-bill-row-${bill.invoice_no}`}
                      onClick={() => handleSelectPendingBill(bill)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          handleSelectPendingBill(bill);
                          setTimeout(() => {
                            const amtEl = document.querySelector<HTMLInputElement>('[data-testid="payment-amount-input"]');
                            amtEl?.focus();
                            amtEl?.select();
                          }, 60);
                        } else if (e.key === "ArrowDown") {
                          e.preventDefault();
                          (e.currentTarget.nextElementSibling as HTMLElement | null)?.focus();
                        } else if (e.key === "ArrowUp") {
                          e.preventDefault();
                          (e.currentTarget.previousElementSibling as HTMLElement | null)?.focus();
                        }
                      }}
                      className={`p-2.5 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-2 focus:outline-none focus:ring-2 focus:ring-emerald-600 ${
                        isSelected
                          ? isReceipt
                            ? "bg-emerald-50/90 border-emerald-500 shadow-xs"
                            : "bg-rose-50/90 border-rose-500 shadow-xs"
                          : "bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50/70"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          {bill.party_name && (
                            <span className="text-xs font-bold text-slate-900 truncate">
                              {bill.party_name}
                            </span>
                          )}
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[11px] font-bold">
                            {bill.invoice_no}
                          </span>
                          <span className="text-[11px] text-slate-400 font-mono">
                            {formatDate(bill.date)}
                          </span>
                          {isPartial && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                              Partial
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-3 mt-1 text-[11px]">
                          <span className="text-slate-500">
                            {lang === "hi" ? "कुल:" : "Total:"}{" "}
                            <span className="font-mono text-slate-700">
                              {formatCurrency(bill.total_amount)}
                            </span>
                          </span>
                          {isPartial && (
                            <span className="text-emerald-700 font-medium">
                              {lang === "hi" ? "जमा:" : "Paid:"}{" "}
                              <span className="font-mono">{formatCurrency(bill.paid_amount)}</span>
                            </span>
                          )}
                          <span className="text-rose-700 font-extrabold">
                            {lang === "hi" ? "बकाया:" : "Due:"}{" "}
                            <span className="font-mono">{formatCurrency(bill.pending_amount)}</span>
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectPendingBill(bill);
                        }}
                        className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold whitespace-nowrap cursor-pointer transition-colors ${
                          isSelected
                            ? isReceipt
                              ? "bg-emerald-600 text-white"
                              : "bg-rose-600 text-white"
                            : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                        }`}
                      >
                        {isSelected
                          ? lang === "hi"
                            ? "चुना गया ✓"
                            : "Selected ✓"
                          : isReceipt
                          ? lang === "hi"
                            ? "लें →"
                            : "Receive →"
                          : lang === "hi"
                          ? "दें →"
                          : "Pay →"}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </form>

      {/* Add Party Modal */}
      <AddPartyModal
        isOpen={isPartyModalOpen}
        onClose={() => setIsPartyModalOpen(false)}
        onSuccess={() => {
          loadPartiesAndBalances();
          if (onRefresh) onRefresh();
        }}
        t={t}
      />
    </div>
  );
}

import React, { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import {
  AppSettings,
  Item,
  Godown,
  Party,
  Feedback,
  LastRates,
  SearchableOption,
  PosVoucherMode,
  BatchInfo,
  ExpiredBatchInfo,
} from "../types";
import { Translations, Language } from "../i18n";
import { formatCurrency } from "../utils/formatters";
import { formatBillNumber } from "../utils/billNumber";
import { localTodayIso } from "../utils/dateUtils";
import { SearchableSelect } from "../components/SearchableSelect";
import { FeedbackBanner } from "../components/FeedbackBanner";
import { AddPartyModal } from "../components/AddPartyModal";
import { AddItemModal } from "../components/AddItemModal";
import { Pagination } from "../components/Pagination";
import { IndianDateInput } from "../components/IndianDateInput";
import { PurchasePdfImportModal, ExtractedPurchaseData } from "../components/PurchasePdfImportModal";
import {
  DuotoneReceipt,
  DuotoneTruck,
  Plus,
  Trash2,
  Printer,
  X,
  AlertCircle,
} from "../components/icons";

interface TransactionViewProps {
  type: "purchase" | "sale";
  voucherMode?: PosVoucherMode;
  onVoucherModeChange?: (mode: PosVoucherMode) => void;
  isActive?: boolean;
  settings?: AppSettings;
  refreshTrigger: number;
  onRefresh?: () => void;
  onPrintInvoice: (invNo: string, taxMode?: "with_tax" | "without_tax", autoWhatsApp?: boolean) => void;
  t: Translations;
  lang: Language;
  alteringInvoiceNo?: string | null;
  onCancelAlteration?: () => void;
  onDirtyChange?: (isDirty: boolean) => void;
  onSavingChange?: (isSaving: boolean) => void;
}

export function TransactionView({
  type,
  voucherMode: voucherModeProp,
  onVoucherModeChange,
  isActive = true,
  settings,
  refreshTrigger,
  onRefresh,
  onPrintInvoice,
  t,
  lang,
  alteringInvoiceNo,
  onCancelAlteration,
  onDirtyChange,
  onSavingChange,
}: TransactionViewProps) {
  const [internalVoucherMode, setInternalVoucherMode] = useState<PosVoucherMode>(voucherModeProp || type);
  useEffect(() => {
    if (voucherModeProp) {
      setInternalVoucherMode(voucherModeProp);
    }
  }, [voucherModeProp]);

  const activeMode: PosVoucherMode = voucherModeProp || internalVoucherMode;
  const switchVoucherMode = (mode: PosVoucherMode) => {
    if (onVoucherModeChange) {
      onVoucherModeChange(mode);
    } else {
      setInternalVoucherMode(mode);
    }
  };
  const [items, setItems] = useState<Item[]>([]);
  const [godowns, setGodowns] = useState<Godown[]>([]);
  const [parties, setParties] = useState<Party[]>([]);
  const [isSaving, setIsSaving] = useState(false);

  const [date, setDate] = useState(localTodayIso);
  const [invoiceNo, setInvoiceNo] = useState(() => {
    const prefix = type === "purchase" ? "PUR" : settings?.fyPrefix || "KK";
    return formatBillNumber(1, prefix, new Date());
  });

  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState("");
  const [supplierInvoiceDate, setSupplierInvoiceDate] = useState(localTodayIso);
  const [invoiceNoWarning, setInvoiceNoWarning] = useState("");
  const [invoiceNoError, setInvoiceNoError] = useState("");

  const validateSalesInvoiceNo = (val: string) => {
    const trimmed = val.trim();
    if (!trimmed) {
      setInvoiceNoError(lang === "hi" ? "बिल नंबर आवश्यक है" : "Invoice number required");
      setInvoiceNoWarning("");
      return;
    }
    if (trimmed.length > 16) {
      setInvoiceNoError(lang === "hi" ? "अधिकतम 16 अक्षर (Max 16 chars)" : "Max 16 characters");
      setInvoiceNoWarning("");
      return;
    }
    if (!/^[A-Za-z0-9\/\-]+$/.test(trimmed)) {
      setInvoiceNoError(lang === "hi" ? "केवल A-Z, 0-9, '/', '-' मान्य हैं" : "Only A-Z, 0-9, '/', '-' allowed");
      setInvoiceNoWarning("");
      return;
    }
    setInvoiceNoError("");
    const prefix = settings?.fyPrefix || "KK";
    const pattern = new RegExp(`^${prefix}/\\d{2}-\\d{2}/\\d{4,}$`, "i");
    if (!pattern.test(trimmed)) {
      setInvoiceNoWarning(lang === "hi" ? "मानक प्रारूप से अलग है" : "Non-standard format");
    } else {
      setInvoiceNoWarning("");
    }
  };

  const isSale = activeMode === "sale";
  const isPurchase = activeMode === "purchase";
  const isCreditNote = activeMode === "credit_note";
  const isDebitNote = activeMode === "debit_note";
  const isExpiryWriteoff = activeMode === "expiry_writeoff";
  const isNoteMode = isCreditNote || isDebitNote;
  const isSupplierSide = isPurchase || isDebitNote;
  const isBillBlocked =
    isSale &&
    (!settings?.shopName?.trim() || (settings?.isGstRegistered && !settings?.gstin?.trim()));

  const [originalInvoiceNo, setOriginalInvoiceNo] = useState("");
  const [noteReason, setNoteReason] = useState("");

  const [showPurchaseImport, setShowPurchaseImport] = useState(false);
  const [importedMissingParty, setImportedMissingParty] = useState<{ name: string; gstin?: string } | null>(null);
  const [showScreenConfig, setShowScreenConfig] = useState(false);

  const screenConfigKey = `qubistock_bill_screen_config_${type}`;
  const [discountConfig, setDiscountConfig] = useState<{
    enableNormalDiscount: boolean;
    enableSchemeDiscount: boolean;
    enableTradeOfferDiscount: boolean;
  }>(() => {
    try {
      const saved = localStorage.getItem(`qubistock_bill_screen_config_${type}`);
      if (saved) return JSON.parse(saved);
    } catch {
      // ignore storage errors
    }
    return {
      enableNormalDiscount: false,
      enableSchemeDiscount: false,
      enableTradeOfferDiscount: false,
    };
  });

  const updateDiscountConfig = (patch: Partial<typeof discountConfig>) => {
    setDiscountConfig((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(screenConfigKey, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const [schemeDiscountRupees, setSchemeDiscountRupees] = useState("");
  const [tradeDiscountRupees, setTradeDiscountRupees] = useState("");

  const handleApplyExtractedData = (data: ExtractedPurchaseData) => {
    if (data.invoiceNo && type === "purchase") {
      setSupplierInvoiceNo(data.invoiceNo);
    }
    if (data.supplierName) {
      const foundParty = parties.find(
        (p) =>
          p.name.toLowerCase().includes(data.supplierName!.toLowerCase()) ||
          data.supplierName!.toLowerCase().includes(p.name.toLowerCase())
      );
      if (foundParty) {
        setPartyId(foundParty.id.toString());
        setImportedMissingParty(null);
      } else {
        setPartyId("");
        setImportedMissingParty({ name: data.supplierName, gstin: data.supplierGstin });
      }
    }
    if (data.invoiceDate) {
      setDate(data.invoiceDate);
      setSupplierInvoiceDate(data.invoiceDate);
    }
    if (data.items && data.items.length > 0) {
      const newLines = data.items.map((it) => {
        const matchedItem = items.find(
          (inv) =>
            inv.name.toLowerCase().includes(it.name.toLowerCase()) ||
            it.name.toLowerCase().includes(inv.name.toLowerCase())
        );
        return {
          itemId: matchedItem ? matchedItem.id.toString() : "",
          importedLabel: matchedItem ? undefined : it.name,
          qty: it.qty.toString(),
          unit: matchedItem?.base_unit || it.unit || "BAG",
          rate: it.rate.toString(),
          discPct: "",
          gst: it.gstPercent !== undefined ? it.gstPercent : (matchedItem?.gst_rate ? matchedItem.gst_rate / 1000 : 5),
          availableStock: 0,
          lastRates: null,
        };
      });
      setLines(newLines);
      setFeedback({
        message:
          lang === "hi"
            ? `PDF बिल से ${data.items.length} आइटम लोड किए गए!`
            : `${data.items.length} items loaded from PDF bill!`,
        isError: false,
      });
    }
  };

  const [partyId, setPartyId] = useState("");
  const [godownId, setGodownId] = useState("1");
  const [paymentMode, setPaymentMode] = useState<"cash" | "credit" | "upi_bank">("cash");
  const [paidAmountRupees, setPaidAmountRupees] = useState("");

  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [lastSavedInvoiceNo, setLastSavedInvoiceNo] = useState("");
  const [pendingTaxMode, setPendingTaxMode] = useState<"with_tax" | "without_tax" | "none" | "whatsapp">("with_tax");
  const [alterationReason, setAlterationReason] = useState("");
  const [isLoadingAlteration, setIsLoadingAlteration] = useState(false);
  const [alterationLoadError, setAlterationLoadError] = useState<string | null>(null);
  const [isItemModalOpen, setIsItemModalOpen] = useState(false);
  const [lines, setLines] = useState<any[]>([
    {
      itemId: "",
      qty: "",
      unit: "kg",
      rate: "",
      gst: 0,
      availableStock: 0,
      lastRates: null,
    },
  ]);

  // Dirty flag tracking unsaved work
  const isDirty = Boolean(
    alteringInvoiceNo ||
    lines.some((l) => (l.itemId && l.itemId !== "") || (l.qty && String(l.qty).trim() !== "") || (l.rate && String(l.rate).trim() !== "")) ||
    (type === "purchase" && (partyId !== "" || supplierInvoiceNo.trim() !== "")) ||
    (type === "sale" && partyId !== "" && partyId !== "1")
  );

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    onSavingChange?.(isSaving);
  }, [isSaving, onSavingChange]);

  // Pagination for lines if lines > 5
  const [linesPage, setLinesPage] = useState(1);
  const LINES_PER_PAGE = 5;

  const [isPartyModalOpen, setIsPartyModalOpen] = useState(false);
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState(false);
  const [itemModalInitialName, setItemModalInitialName] = useState("");
  const [itemModalTargetRow, setItemModalTargetRow] = useState<number | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const pendingFocusRowRef = useRef<number | null>(null);

  useEffect(() => {
    if (pendingFocusRowRef.current !== null) {
      const targetRow = pendingFocusRowRef.current;
      pendingFocusRowRef.current = null;
      document.getElementById(`${type}-row-item-${targetRow}`)?.focus();
    }
  }, [lines.length, type]);

  const pType = isSupplierSide ? "supplier" : "customer";
  const selectedParty = parties.find((p) => p.id.toString() === partyId);
  const isCompositionSupplier = isSupplierSide && selectedParty?.category === "composition";

  const getModeBillMeta = (mode: PosVoucherMode) => {
    switch (mode) {
      case "purchase":
        return { billType: "purchase", prefix: "PUR" };
      case "credit_note":
        return { billType: "credit_note", prefix: "CN" };
      case "debit_note":
        return { billType: "debit_note", prefix: "DN" };
      case "expiry_writeoff":
        return { billType: "writeoff", prefix: "EXP" };
      default:
        return { billType: "sale", prefix: settings?.fyPrefix || "KK" };
    }
  };

  const refreshNextInvoicePreview = async (dateStr: string) => {
    const { billType, prefix } = getModeBillMeta(activeMode);
    try {
      const nextNo = await invoke<string>("get_next_bill_number_cmd", {
        billType,
        date: dateStr,
        prefix,
      });
      if (nextNo) {
        setInvoiceNo(nextNo);
      }
    } catch (e) {
      console.error("get_next_bill_number_cmd error:", e);
      setInvoiceNo(formatBillNumber(1, prefix, dateStr));
    }
  };

  useEffect(() => {
    if (!alteringInvoiceNo) {
      refreshNextInvoicePreview(date);
    }
  }, [activeMode, date, settings?.fyPrefix, refreshTrigger, alteringInvoiceNo]);

  // Load existing invoice for alteration
  useEffect(() => {
    if (!alteringInvoiceNo) {
      setAlterationReason("");
      setAlterationLoadError(null);
      return;
    }
    let isMounted = true;
    setIsLoadingAlteration(true);
    setAlterationLoadError(null);
    invoke<any>("get_invoice_details_cmd", { invoiceNo: alteringInvoiceNo })
      .then((details) => {
        if (!isMounted) return;
        setAlterationLoadError(null);
        if (details.invoice_no) setInvoiceNo(details.invoice_no);
        if (details.date) setDate(details.date);
        if (details.party_id) {
          const pid = details.party_id.toString();
          setPartyId(pid);
          if (details.party_name) {
            setParties((prev) => {
              if (prev.some((p) => p.id.toString() === pid)) return prev;
              return [
                ...prev,
                {
                  id: details.party_id,
                  name: details.party_name,
                  phone: details.party_phone || "",
                  village: details.party_village || "",
                  gstin: details.party_gstin || "",
                  party_type: type === "purchase" ? "supplier" : "customer",
                  category: "regular",
                  address: details.party_address || "",
                  state_code: details.party_state_code || "",
                },
              ];
            });
          }
        }
        if (details.godown_id) setGodownId(details.godown_id.toString());
        if (details.payment_mode) setPaymentMode(details.payment_mode);
        if (typeof details.paid_amount === "number") {
          setPaidAmountRupees((details.paid_amount / 100).toString());
        }
        if (details.supplier_invoice_no) setSupplierInvoiceNo(details.supplier_invoice_no);
        if (details.supplier_invoice_date) setSupplierInvoiceDate(details.supplier_invoice_date);

        if (details.lines && details.lines.length > 0) {
          const loaded = details.lines.map((l: any) => {
            const taxb = (l.taxable || 0) / 100;
            const tax = ((l.cgst || 0) + (l.sgst || 0) + (l.igst || 0)) / 100;
            const gstPct = taxb > 0 ? Math.round((tax * 100) / taxb) : 0;
            return {
              itemId: (l.item_id || "").toString(),
              qty: ((l.qty || 0) / 1000).toString(),
              unit: l.unit || "kg",
              rate: ((l.rate || 0) / 100).toString(),
              gst: gstPct,
              availableStock: 0,
              lastRates: null,
            };
          });
          setLines(loaded);
          const gId = details.godown_id ? details.godown_id.toString() : "1";
          loaded.forEach((l: any, idx: number) => {
            if (l.itemId) {
              fetchLineInfo(idx, l.itemId, gId);
            }
          });
        }
      })
      .catch((err) => {
        console.error("Failed to load invoice details for alteration:", err);
        if (isMounted) {
          setAlterationLoadError(String(err));
        }
        setFeedback({
          message:
            lang === "hi"
              ? "संशोधन हेतु बिल लोड करने में विफल: " + String(err)
              : "Failed to load invoice for alteration: " + String(err),
          isError: true,
        });
      })
      .finally(() => {
        if (isMounted) setIsLoadingAlteration(false);
      });

    return () => {
      isMounted = false;
    };
  }, [alteringInvoiceNo]);

  const loadAllData = async () => {
    try {
      const itRes = await invoke<Item[]>("get_items_cmd", { includeInactive: false });
      setItems(itRes);
    } catch (e) {
      console.error("get_items_cmd error:", e);
    }

    try {
      const gdRes = await invoke<Godown[]>("get_godowns_cmd");
      setGodowns(gdRes);
      if (gdRes.length > 0 && (!godownId || godownId === "1")) {
        setGodownId(gdRes[0].id.toString());
      }
    } catch (e) {
      console.error("get_godowns_cmd error:", e);
    }

    try {
      const ptRes = await invoke<Party[]>("get_parties_cmd", { partyType: pType });
      const validParties = isSupplierSide
        ? ptRes.filter((p) => p.id !== 1 && !p.name.toLowerCase().includes("walk-in"))
        : ptRes;
      
      setParties((prev) => {
        if (alteringInvoiceNo) {
          const currentAlteringParty = prev.find((p) => p.id.toString() === partyId);
          if (currentAlteringParty && !validParties.some((p) => p.id === currentAlteringParty.id)) {
            return [...validParties, currentAlteringParty];
          }
        }
        return validParties;
      });

      // Auto-prefill default walk-in cash party for sale ONLY when not in alteration mode
      if (!alteringInvoiceNo) {
        setPartyId((prev) => {
          if (prev && validParties.some((p) => p.id.toString() === prev)) return prev;
          if (isSale && validParties.length > 0) {
            const walkin = validParties.find((p) => p.id === 1) || validParties[0];
            return walkin.id.toString();
          }
          return "";
        });
      }
    } catch (e) {
      console.error("get_parties_cmd error:", e);
    }
  };

  useEffect(() => {
    loadAllData();
    if (refreshTrigger > 0 && godownId) {
      const gdId = parseInt(godownId, 10);
      if (!isNaN(gdId)) {
        lines.forEach((line, idx) => {
          const itId = parseInt(line.itemId, 10);
          if (!isNaN(itId)) {
            invoke<number>("get_available_stock_cmd", { itemId: itId, godownId: gdId })
              .then((stockMilli) => {
                setLines((prev) => {
                  if (!prev[idx] || prev[idx].itemId !== line.itemId) return prev;
                  const next = [...prev];
                  next[idx] = { ...next[idx], availableStock: stockMilli / 1000 };
                  return next;
                });
              })
              .catch(() => {});
          }
        });
      }
    }
  }, [activeMode, refreshTrigger]);



  const addLine = (prefillItemId?: string) => {
    const targetItem = prefillItemId ? items.find((i) => i.id.toString() === prefillItemId) : null;
    const newIdx = lines.length;

    setLines((prev) => [
      ...prev,
      {
        itemId: prefillItemId || "",
        qty: "",
        unit: targetItem?.base_unit || "kg",
        rate: "",
        gst: isCompositionSupplier ? 0 : targetItem?.gst_rate ? targetItem.gst_rate / 1000 : 0,
        availableStock: 0,
        lastRates: null,
      },
    ]);

    if (prefillItemId) {
      fetchLineInfo(newIdx, prefillItemId, godownId);
    }

    // Adjust linesPage to view the newly added line
    const targetPage = Math.ceil((lines.length + 1) / LINES_PER_PAGE);
    setLinesPage(targetPage);
  };

  const fetchLineInfo = async (idx: number, itemIdVal: string, gIdVal: string) => {
    if (!itemIdVal || !gIdVal) return;
    try {
      const itId = parseInt(itemIdVal);
      const gdId = parseInt(gIdVal);

      const [stockMilli, rates, batches] = await Promise.all([
        invoke<number>("get_available_stock_cmd", { itemId: itId, godownId: gdId }),
        invoke<LastRates>("get_last_rates_cmd", { itemId: itId }),
        invoke<BatchInfo[]>("get_item_batches_cmd", { itemId: itId, godownId: gdId, asOfDate: date }).catch(() => [] as BatchInfo[]),
      ]);

      const batchList = Array.isArray(batches) ? batches : [];

      setLines((prev) => {
        const newL = [...prev];
        if (newL[idx]) {
          newL[idx].availableStock = stockMilli;
          newL[idx].lastRates = rates;
          newL[idx].batches = batchList;
          if (isSale && !newL[idx].batchNo && batchList.length > 0) {
            const firstValid = batchList.find((b) => !b.is_expired);
            if (firstValid) {
              newL[idx].batchNo = firstValid.batch_no;
              newL[idx].expiry = firstValid.expiry || "";
            }
          }
          if (!newL[idx].rate) {
            if (isSupplierSide && rates?.last_purchase) {
              newL[idx].rate = (rates.last_purchase.rate / 100).toString();
            } else if (isSale || isCreditNote) {
              if (rates?.last_sale) {
                newL[idx].rate = (rates.last_sale.rate / 100).toString();
              } else if (rates?.last_purchase) {
                newL[idx].rate = (rates.last_purchase.rate / 100).toString();
              }
            }
          }
        }
        return newL;
      });
    } catch (e) {
      console.error("fetchLineInfo error:", e);
    }
  };

  const loadExpiredBatches = async () => {
    setFeedback(null);
    try {
      const gdId = godownId ? parseInt(godownId, 10) : null;
      const expired = await invoke<ExpiredBatchInfo[]>("get_expired_batches_cmd", {
        asOfDate: date,
        godownId: gdId && !isNaN(gdId) ? gdId : null,
      });
      if (!expired || expired.length === 0) {
        setFeedback({
          message: lang === "hi" ? "कोई एक्सपायर बैच उपलब्ध नहीं है।" : "No expired batches found for write-off.",
          isError: false,
        });
        return;
      }
      setLines(
        expired.map((b) => ({
          itemId: b.item_id.toString(),
          qty: (b.qty_base / 1000).toString(),
          unit: b.base_unit,
          rate: "0",
          gst: 0,
          batchNo: b.batch_no,
          expiry: b.expiry || "",
          batches: [b],
          availableStock: b.qty_base,
          lastRates: null,
        }))
      );
      setLinesPage(1);
      setFeedback({
        message:
          lang === "hi"
            ? `${expired.length} एक्सपायर बैच लोड किए गए`
            : `Loaded ${expired.length} expired batch(es) for review`,
        isError: false,
      });
    } catch (e: any) {
      setFeedback({ message: String(e), isError: true });
    }
  };

  const updateLine = (idx: number, field: string, val: any, itemsOverride?: Item[]) => {
    const newL = [...lines];
    newL[idx][field] = val;
    if (field === "itemId") {
      newL[idx].batchNo = "";
      newL[idx].expiry = "";
      newL[idx].batches = [];
      const sourceItems = itemsOverride || items;
      const it = sourceItems.find((x) => x.id.toString() === val);
      if (it) {
        newL[idx].unit = it.base_unit;
        newL[idx].gst = isCompositionSupplier ? 0 : it.gst_rate ? it.gst_rate / 1000 : 0;
        fetchLineInfo(idx, val, godownId);
      }
    } else if (field === "batchNo" && !isPurchase) {
      const matched = (newL[idx].batches as BatchInfo[] | undefined)?.find((b) => b.batch_no === val);
      if (matched) {
        newL[idx].expiry = matched.expiry || "";
      }
    }
    setLines(newL);
  };

  const handleGodownChange = (newGId: string) => {
    setGodownId(newGId);
    lines.forEach((l, idx) => {
      if (l.itemId) {
        fetchLineInfo(idx, l.itemId, newGId);
      }
    });
  };

  let totalTaxable = 0;
  let totalGst = 0;
  let totalItemDiscount = 0;
  let hasOversell = false;
  let oversoldItemName = "";

  lines.forEach((l) => {
    const q = parseFloat(l.qty || "0");
    const r = parseFloat(l.rate || "0");
    const discPct = discountConfig.enableNormalDiscount
      ? Math.min(100, Math.max(0, parseFloat(l.discPct || "0")))
      : 0;
    const gross = q * r;
    const itemDisc = gross * (discPct / 100);
    const taxb = gross - itemDisc;
    const gstPct = isCompositionSupplier ? 0 : l.gst || 0;
    const taxAmt = taxb * (gstPct / 100);
    totalItemDiscount += itemDisc;
    totalTaxable += taxb;
    totalGst += taxAmt;

    if ((isSale || isDebitNote || isExpiryWriteoff) && l.itemId) {
      const qMilli = q * 1000;
      const batchAvail =
        l.batchNo && Array.isArray(l.batches)
          ? l.batches.find((b: BatchInfo) => b.batch_no === l.batchNo)?.qty_base ?? l.availableStock ?? 0
          : l.availableStock || 0;
      if (qMilli > batchAvail) {
        hasOversell = true;
        const it = items.find((x) => x.id.toString() === l.itemId);
        if (it) oversoldItemName = it.name;
      }
    }
  });

  const schemeDiscVal = discountConfig.enableSchemeDiscount
    ? Math.max(0, parseFloat(schemeDiscountRupees || "0"))
    : 0;
  const tradeDiscVal = discountConfig.enableTradeOfferDiscount
    ? Math.max(0, parseFloat(tradeDiscountRupees || "0"))
    : 0;
  const grandTotalRupees = Math.max(0, totalTaxable + totalGst - schemeDiscVal - tradeDiscVal);

  const handleInitiateSaveWithMode = (mode: "with_tax" | "without_tax" | "none" | "whatsapp" = "with_tax") => {
    setPendingTaxMode(mode);
    setFeedback(null);

    if (isBillBlocked) {
      setFeedback({
        message:
          lang === "hi"
            ? "पहले दुकान की जानकारी भरें (बिल बनाने के लिए दुकान का नाम और GSTIN आवश्यक है)!"
            : "Please fill shop details first (Shop name and GSTIN required to create bills)!",
        isError: true,
      });
      return;
    }

    if (hasOversell) {
      setFeedback({
        message: t.salePurchase.stockError,
        isError: true,
      });
      return;
    }

    if (isSupplierSide && (!partyId || partyId === "1" || selectedParty?.name?.toLowerCase().includes("walk-in"))) {
      setFeedback({ message: "पहले सप्लायर चुनो", isError: true });
      return;
    }

    if (isPurchase && !supplierInvoiceNo.trim()) {
      setFeedback({
        message: lang === "hi" ? "सप्लायर का बिल नंबर आवश्यक है (Supplier invoice number required)!" : "Supplier invoice number is required!",
        isError: true,
      });
      return;
    }

    if (isSale) {
      const trimmed = invoiceNo.trim();
      if (!trimmed || trimmed.length > 16 || !/^[A-Za-z0-9\/\-]+$/.test(trimmed)) {
        setFeedback({
          message: invoiceNoError || (lang === "hi" ? "अमान्य बिल नंबर (अधिकतम 16 अक्षर, A-Z, 0-9, /, -)!" : "Invalid invoice number!"),
          isError: true,
        });
        return;
      }
      // Hard expired-batch check on frontend (mirrors backend hard block)
      for (const l of lines) {
        if (l.itemId && l.batchNo && l.expiry && l.expiry.trim() !== "" && l.expiry.trim() < date.trim()) {
          setFeedback({
            message:
              lang === "hi"
                ? `एक्सपायर बैच '${l.batchNo}' (${l.expiry}) बिक्री में नहीं बेचा जा सकता!`
                : `Cannot sell expired batch '${l.batchNo}' (expiry: ${l.expiry})!`,
            isError: true,
          });
          return;
        }
      }
    }

    if (alteringInvoiceNo && !alterationReason.trim()) {
      setFeedback({
        message:
          lang === "hi"
            ? "संशोधन का कारण (Reason for Alteration) भरना अनिवार्य है!"
            : "Reason for alteration is required!",
        isError: true,
      });
      return;
    }

    const nonEmptyLines = lines.filter((l) => l.itemId || l.qty || l.rate);
    const activeLines = nonEmptyLines.length > 0 ? nonEmptyLines : lines;
    if (nonEmptyLines.length > 0 && nonEmptyLines.length !== lines.length) {
      setLines(nonEmptyLines);
    }

    if (!invoiceNo.trim() || (!isExpiryWriteoff && !partyId) || !godownId || activeLines.length === 0) {
      setFeedback({ message: t.salePurchase.validationError, isError: true });
      return;
    }

    for (let i = 0; i < activeLines.length; i++) {
      const l = activeLines[i];
      const invalidRate = !isExpiryWriteoff && (l.rate === "" || parseFloat(l.rate) < 0);
      if (!l.itemId || !l.qty || parseFloat(l.qty) <= 0 || invalidRate) {
        setFeedback({ message: t.salePurchase.validationError, isError: true });
        return;
      }
    }

    setIsConfirmModalOpen(true);
  };

  const handleInitiateSave = (e: React.FormEvent) => {
    e.preventDefault();
    handleInitiateSaveWithMode("with_tax");
  };

  const handleFinalConfirmSave = async (overrideMode?: "with_tax" | "without_tax" | "none" | "whatsapp") => {
    const modeToUse = overrideMode ?? pendingTaxMode;
    setIsConfirmModalOpen(false);
    setFeedback(null);

    const savedInv = invoiceNo.trim();
    const shopState = settings?.stateCode || "23";
    const partyGstin = selectedParty?.gstin?.trim() || "";
    const partyState = partyGstin.length >= 2 ? partyGstin.substring(0, 2) : shopState;
    const isInterstate = partyState !== shopState;

    const formattedLines = lines.map((l) => {
      const qNum = parseFloat(l.qty);
      const rNum = parseFloat(l.rate);
      const discPct = discountConfig.enableNormalDiscount
        ? Math.min(100, Math.max(0, parseFloat(l.discPct || "0")))
        : 0;
      const q = qNum * 1000;
      const effectiveRate = rNum * (1 - discPct / 100);
      const r = effectiveRate * 100;
      const taxb = Math.round(qNum * effectiveRate * 100);
      const effectiveGst = isCompositionSupplier ? 0 : l.gst || 0;
      const totalTax = Math.round(taxb * (effectiveGst / 100));

      let cgst = 0;
      let sgst = 0;
      let igst = 0;

      if (effectiveGst > 0) {
        if (isInterstate) {
          igst = totalTax;
        } else {
          cgst = Math.round(totalTax / 2);
          sgst = totalTax - cgst;
        }
      }

      return {
        item_id: parseInt(l.itemId),
        qty: Math.round(q),
        unit: l.unit,
        rate: Math.round(r),
        taxable: taxb,
        cgst,
        sgst,
        igst,
        batch_no: l.batchNo?.trim() ? l.batchNo.trim() : null,
        expiry: l.expiry?.trim() ? l.expiry.trim() : null,
      };
    });

    const paidPaise =
      paymentMode === "credit"
        ? Math.round(parseFloat(paidAmountRupees || "0") * 100)
        : Math.round(grandTotalRupees * 100);

    const payload = {
      invoice_no: savedInv,
      date,
      party_id: parseInt(partyId || "0"),
      godown_id: parseInt(godownId),
      type_: isPurchase ? "purchase" : "sale",
      payment_mode: paymentMode,
      paid_amount: paidPaise,
      shop_state: shopState || null,
      supplier_invoice_no: isPurchase ? supplierInvoiceNo.trim() : null,
      supplier_invoice_date: isPurchase ? supplierInvoiceDate : null,
      lines: formattedLines,
    };

    setIsSaving(true);
    try {
      if (alteringInvoiceNo) {
        const finalInvNo = isSale
          ? await invoke<string>("alter_sale_cmd", {
              invoiceNo: alteringInvoiceNo,
              payload,
              reason: alterationReason.trim() || null,
            })
          : await invoke<string>("alter_purchase_cmd", {
              invoiceNo: alteringInvoiceNo,
              payload,
              reason: alterationReason.trim() || null,
            });
        const displayInv = finalInvNo || savedInv;
        setLastSavedInvoiceNo(displayInv);
        setFeedback({
          message:
            lang === "hi"
              ? `बिल सफलतापूर्वक संशोधित हुआ (${displayInv} • ${formatCurrency(Math.round(grandTotalRupees * 100))})`
              : `Invoice altered successfully (${displayInv} • ${formatCurrency(Math.round(grandTotalRupees * 100))})`,
          isError: false,
        });
        setAlterationReason("");
        if (onRefresh) onRefresh();
        if (onCancelAlteration) onCancelAlteration();
        if (isSale && modeToUse !== "none") {
          onPrintInvoice(
            displayInv,
            modeToUse === "whatsapp" ? "with_tax" : modeToUse,
            modeToUse === "whatsapp"
          );
        }
        return;
      }

      let displayInv = savedInv;
      if (isCreditNote || isDebitNote) {
        const notePayload = {
          invoice_no: savedInv || null,
          date,
          party_id: parseInt(partyId),
          godown_id: parseInt(godownId),
          original_invoice_no: originalInvoiceNo.trim() || null,
          reason: noteReason.trim() || null,
          shop_state: shopState || null,
          lines: formattedLines,
        };
        const cmd = isCreditNote ? "save_credit_note_cmd" : "save_debit_note_cmd";
        const noteNo = await invoke<string>(cmd, { payload: notePayload });
        displayInv = noteNo || savedInv;
        setFeedback({
          message: `${isCreditNote ? "Credit Note" : "Debit Note"} saved (${displayInv} • ${formatCurrency(Math.round(grandTotalRupees * 100))})`,
          isError: false,
        });
      } else if (isExpiryWriteoff) {
        let lastWoNo = savedInv;
        for (let i = 0; i < lines.length; i++) {
          const l = lines[i];
          if (!l.itemId || !l.qty) continue;
          const woPayload = {
            writeoff_no: i === 0 && savedInv ? savedInv : null,
            date,
            godown_id: parseInt(godownId),
            item_id: parseInt(l.itemId),
            batch_no: l.batchNo?.trim() || null,
            expiry: l.expiry?.trim() || null,
            qty: Math.round(parseFloat(l.qty) * 1000),
            unit: l.unit,
            reason: noteReason.trim() || "Expiry / damage write-off",
          };
          lastWoNo = await invoke<string>("save_expiry_writeoff_cmd", { payload: woPayload });
        }
        displayInv = lastWoNo || savedInv;
        setFeedback({
          message: `Expiry Write-Off saved (${displayInv})`,
          isError: false,
        });
      } else {
        const finalInvNo = await invoke<string>("save_invoice_cmd", { payload });
        displayInv = finalInvNo || savedInv;
        setFeedback({
          message: `${t.salePurchase.saveSuccess} (${displayInv} • ${formatCurrency(Math.round(grandTotalRupees * 100))})`,
          isError: false,
        });
      }
      setLastSavedInvoiceNo(displayInv);

      // Reset for next voucher
      setLines([
        {
          itemId: "",
          qty: "",
          unit: "kg",
          rate: "",
          gst: 0,
          batchNo: "",
          expiry: "",
          batches: [],
          availableStock: 0,
          lastRates: null,
        },
      ]);
      setPaidAmountRupees("");
      setPaymentMode("cash");
      setSupplierInvoiceNo("");
      setOriginalInvoiceNo("");
      setNoteReason("");
      if (isSupplierSide) {
        setPartyId("");
      }
      const today = localTodayIso();
      setDate(today);
      setSupplierInvoiceDate(today);
      await refreshNextInvoicePreview(today);
      if (onRefresh) onRefresh();

      // Automatically open print modal (or WhatsApp share) with chosen mode!
      if (isSale && modeToUse !== "none") {
        onPrintInvoice(
          displayInv,
          modeToUse === "whatsapp" ? "with_tax" : modeToUse,
          modeToUse === "whatsapp"
        );
      }
    } catch (err: any) {
      console.error("save_invoice_cmd error:", err);
      const raw = typeof err === "string" ? err : err?.message || String(err || "");
      let hindiMessage = "डेटाबेस में सहेजने में त्रुटि हुई।";

      if (raw.includes("UNIQUE constraint failed: purchases.invoice_no") || raw.includes("UNIQUE constraint failed: sales.invoice_no")) {
        hindiMessage = "इस बिल नंबर का रिकॉर्ड पहले से मौजूद है। कृपया दोबारा सहेजें।";
      } else if (raw.includes("UNIQUE constraint failed")) {
        hindiMessage = "यह रिकॉर्ड पहले से मौजूद है (डुप्लीकेट डेटा)।";
      } else if (raw.includes("FOREIGN KEY constraint failed")) {
        hindiMessage = "चुना गया सप्लायर, ग्राहक या सामान डेटाबेस में नहीं मिला।";
      } else if (raw.includes("पहले सप्लायर चुनो")) {
        hindiMessage = "पहले सप्लायर चुनो";
      } else if (raw.includes("Stock kam hai")) {
        hindiMessage = "गोदाम में पर्याप्त स्टॉक उपलब्ध नहीं है।";
      } else if (raw.includes("locked") || raw.includes("busy")) {
        hindiMessage = "डेटाबेस अभी व्यस्त है, कृपया कुछ सेकंड बाद पुनः प्रयास करें।";
      } else if (raw.includes("NOT NULL constraint failed")) {
        hindiMessage = "कुछ आवश्यक जानकारी अधूरी रह गई है।";
      } else if (raw.trim()) {
        hindiMessage = raw;
      }

      setFeedback({
        message: hindiMessage,
        details: raw !== hindiMessage ? raw : undefined,
        isError: true,
      });
    } finally {
      setIsSaving(false);
    }
  };

  const filteredParties =
    type === "purchase"
      ? parties.filter((p) => p.id !== 1 && !p.name.toLowerCase().includes("walk-in"))
      : parties;

  const partyOptions: SearchableOption[] = filteredParties.map((p) => ({
    value: p.id.toString(),
    label: p.name,
    subLabel: p.village ? p.village : p.phone || undefined,
    badge: p.category === "regular" ? "GST" : p.category === "composition" ? "Comp" : undefined,
  }));


  const itemOptions: SearchableOption[] = items.map((i) => ({
    value: i.id.toString(),
    label: i.name,
    subLabel: `${i.base_unit}${i.gst_rate ? ` • ${i.gst_rate / 1000}%` : ""}`,
  }));

  // Paginated visible lines (5 per page) to guarantee zero vertical page scroll
  const paginatedLines = lines.slice((linesPage - 1) * LINES_PER_PAGE, linesPage * LINES_PER_PAGE);

  const accentColor = isSale ? "border-t-emerald-600" : "border-t-blue-600";

  const focusPostItemsTarget = () => {
    if (discountConfig.enableSchemeDiscount) {
      const el = document.getElementById(`${type}-scheme-disc`) as HTMLInputElement | null;
      if (el) {
        el.focus();
        el.select();
        return;
      }
    }
    if (discountConfig.enableTradeOfferDiscount) {
      const el = document.getElementById(`${type}-trade-disc`) as HTMLInputElement | null;
      if (el) {
        el.focus();
        el.select();
        return;
      }
    }
    document.getElementById(`${type}-payment-mode-${paymentMode}`)?.focus();
  };

  useEffect(() => {
    if (showScreenConfig) {
      setTimeout(() => {
        document.getElementById(`${type}-config-opt-0`)?.focus();
      }, 30);
    }
  }, [showScreenConfig, type]);

  useEffect(() => {
    if (!isActive) return;
    const tId = setTimeout(() => {
      document.getElementById(`${type}-bill-date`)?.focus();
    }, 100);
    return () => clearTimeout(tId);
  }, [type, isActive]);

  useEffect(() => {
    if (!isActive) return;
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (showScreenConfig) {
        if (e.key === "Escape" || e.key === "F12") {
          e.preventDefault();
          e.stopPropagation();
          setShowScreenConfig(false);
          setTimeout(() => document.getElementById(`${type}-bill-date`)?.focus(), 30);
        }
        return;
      }

      if (isConfirmModalOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          setIsConfirmModalOpen(false);
        } else if (e.key === "Enter") {
          e.preventDefault();
          handleFinalConfirmSave(isSale ? pendingTaxMode : "none");
        } else if (isSale && e.key === "1") {
          e.preventDefault();
          handleFinalConfirmSave("with_tax");
        } else if (isSale && e.key === "2") {
          e.preventDefault();
          handleFinalConfirmSave("without_tax");
        } else if (isSale && e.key === "3") {
          e.preventDefault();
          handleFinalConfirmSave("whatsapp");
        }
        return;
      }

      if (e.key === "F2") {
        e.preventDefault();
        setIsItemModalOpen(true);
      } else if (e.key === "F3") {
        e.preventDefault();
        setIsPartyModalOpen(true);
      } else if (e.altKey && (e.key === "c" || e.key === "C")) {
        e.preventDefault();
        document.getElementById(`${type}-party-trigger`)?.focus();
      } else if (e.altKey && (e.key === "d" || e.key === "D")) {
        e.preventDefault();
        document.getElementById(`${type}-bill-date`)?.focus();
      } else if (e.altKey && (e.key === "b" || e.key === "B")) {
        e.preventDefault();
        if (isSale) {
          document.getElementById(`${type}-bill-no`)?.focus();
        } else {
          document.getElementById("purchase-supplier-inv")?.focus();
        }
      } else if (isPurchase && e.altKey && (e.key === "i" || e.key === "I")) {
        e.preventDefault();
        setShowPurchaseImport(true);
      } else if (isExpiryWriteoff && e.altKey && (e.key === "l" || e.key === "L")) {
        e.preventDefault();
        loadExpiredBatches();
      } else if (!onVoucherModeChange && (e.ctrlKey || e.metaKey) && e.key === "F8") {
        e.preventDefault();
        switchVoucherMode("credit_note");
      } else if (!onVoucherModeChange && (e.ctrlKey || e.metaKey) && e.key === "F9") {
        e.preventDefault();
        switchVoucherMode("debit_note");
      } else if (!onVoucherModeChange && (e.ctrlKey || e.metaKey) && (e.key === "e" || e.key === "E")) {
        e.preventDefault();
        switchVoucherMode("expiry_writeoff");
      } else if (!onVoucherModeChange && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === "F8") {
        e.preventDefault();
        switchVoucherMode("sale");
      } else if (!onVoucherModeChange && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === "F9") {
        e.preventDefault();
        switchVoucherMode("purchase");
      } else if (e.key === "End") {
        const activeEl = document.activeElement as HTMLInputElement | null;
        if (
          activeEl?.tagName !== "INPUT" ||
          activeEl?.id === `${type}-bill-date` ||
          activeEl?.value === ""
        ) {
          e.preventDefault();
          focusPostItemsTarget();
        }
      } else if (e.key === "F12") {
        e.preventDefault();
        setShowScreenConfig((v) => !v);
      } else if (e.altKey && (e.key === "a" || e.key === "A")) {
        e.preventDefault();
        addLine();
      } else if ((e.ctrlKey || e.metaKey) && (e.key === "Enter" || e.key === "s" || e.key === "S")) {
        e.preventDefault();
        handleInitiateSaveWithMode(isSale ? "with_tax" : "none");
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [isActive, type, activeMode, lines, items, partyId, godownId, invoiceNo, supplierInvoiceNo, supplierInvoiceDate, date, isBillBlocked, hasOversell, isConfirmModalOpen, pendingTaxMode, paymentMode, showScreenConfig, discountConfig, originalInvoiceNo, noteReason]);

  const posModes: { mode: PosVoucherMode; label: string; shortcut: string; activeCls: string }[] = [
    { mode: "sale", label: "Sale", shortcut: "F8", activeCls: "bg-emerald-600 text-white border-emerald-700" },
    { mode: "purchase", label: "Purchase", shortcut: "F9", activeCls: "bg-blue-600 text-white border-blue-700" },
    { mode: "credit_note", label: "Credit Note", shortcut: "Ctrl+F8", activeCls: "bg-amber-600 text-white border-amber-700" },
    { mode: "debit_note", label: "Debit Note", shortcut: "Ctrl+F9", activeCls: "bg-indigo-600 text-white border-indigo-700" },
    { mode: "expiry_writeoff", label: "Expiry Write-Off", shortcut: "Ctrl+E", activeCls: "bg-rose-600 text-white border-rose-700" },
  ];

  const modeTitle =
    activeMode === "sale"
      ? lang === "hi"
        ? "बिल बनाओ (बिक्री)"
        : "Create Bill (Sale)"
      : activeMode === "purchase"
      ? lang === "hi"
        ? "माल आया (खरीदी)"
        : "Purchase Entry (In)"
      : activeMode === "credit_note"
      ? "Credit Note (Sale Return)"
      : activeMode === "debit_note"
      ? "Debit Note (Purchase Return)"
      : "Expiry / Damage Write-Off";

  return (
    <div className="h-full max-h-full flex flex-col justify-between overflow-hidden gap-2 text-ink font-body select-none">
      {/* POS Voucher Mode Switcher Bar */}
      <div
        data-testid="pos-voucher-mode-bar"
        className="bg-surface border border-border rounded-lg px-2.5 py-1 flex items-center justify-between gap-2 flex-shrink-0"
      >
        <div className="flex items-center gap-1.5 flex-wrap">
          {posModes.map((m) => {
            const active = activeMode === m.mode;
            return (
              <button
                key={m.mode}
                type="button"
                data-testid={`pos-mode-${m.mode}`}
                onClick={() => switchVoucherMode(m.mode)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors flex items-center gap-1.5 cursor-pointer ${
                  active
                    ? m.activeCls
                    : "bg-paper border-border text-ink hover:bg-slate-100"
                }`}
              >
                <span>{m.label}</span>
                <kbd
                  className={`px-1 py-0.5 rounded text-[9px] font-mono ${
                    active ? "bg-black/20 text-white" : "bg-slate-200/80 text-slate-700"
                  }`}
                >
                  {m.shortcut}
                </kbd>
              </button>
            );
          })}
        </div>
        {isExpiryWriteoff && (
          <button
            type="button"
            data-testid="load-expired-batches-btn"
            onClick={loadExpiredBatches}
            className="px-2.5 py-1 rounded-md text-[11px] font-bold bg-rose-50 border border-rose-300 text-rose-800 hover:bg-rose-100 flex items-center gap-1.5 cursor-pointer flex-shrink-0"
          >
            <span>Load All Expired Batches</span>
            <kbd className="px-1 py-0.5 rounded text-[9px] font-mono bg-rose-200 text-rose-900">Alt+L</kbd>
          </button>
        )}
      </div>

      {/* 1. Header with Colorful Module Strip on Top */}
      <div
        className={`bg-surface border border-border border-t-4 ${accentColor} rounded-panel p-2 px-3.5 shadow-2xs flex items-center justify-between gap-3 flex-shrink-0`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${
              isSale ? "bg-emerald-100 text-emerald-800" : "bg-blue-100 text-blue-800"
            }`}
          >
            {isSale ? <DuotoneReceipt size={20} /> : <DuotoneTruck size={20} />}
          </div>
          <div className="min-w-0 flex items-center gap-2.5 flex-wrap">
            <h2 className="font-serif text-base sm:text-lg font-bold tracking-tight text-ink flex items-center gap-2 truncate">
              <span>{modeTitle}</span>
            </h2>

            {/* 1. Date (Left-to-Right #1, DD-MM-YYYY) */}
            <div className="flex items-center gap-1">
              <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[10px]">1</span>
              <IndianDateInput
                id={`${type}-bill-date`}
                required
                className="w-28 px-2 py-0.5 bg-paper border border-border rounded-lg text-xs font-mono font-bold text-ink focus:outline-none focus:ring-2 focus:ring-emerald-500 text-center"
                value={date}
                onChange={setDate}
                onEnterNext={() => {
                  if (isSale) {
                    document.getElementById(`${type}-bill-no`)?.focus();
                  } else {
                    document.getElementById(`${type}-godown-select`)?.focus();
                  }
                }}
              />
            </div>

            {/* 2. Bill No (Left-to-Right #2) */}
            {isSale ? (
              <div className="flex items-center gap-1.5 flex-shrink-0">
                <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[10px]">2</span>
                <span className="text-[11px] text-muted font-bold">
                  {lang === "hi" ? "बिल नं:" : "Bill No:"}
                </span>
                <input
                  id={`${type}-bill-no`}
                  type="text"
                  maxLength={16}
                  value={invoiceNo}
                  onChange={(e) => {
                    const val = e.target.value.toUpperCase();
                    setInvoiceNo(val);
                    validateSalesInvoiceNo(val);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      document.getElementById(`${type}-godown-select`)?.focus();
                    } else if (e.key === "Backspace" && !invoiceNo) {
                      e.preventDefault();
                      document.getElementById(`${type}-bill-date`)?.focus();
                    }
                  }}
                  placeholder="KK/26-27/0001"
                  className={`w-36 px-2 py-0.5 text-xs font-mono font-bold bg-paper border rounded focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                    invoiceNoError
                      ? "border-red-500 bg-red-50 text-red-900"
                      : invoiceNoWarning
                      ? "border-amber-400 bg-amber-50/60 text-amber-900"
                      : "border-border text-ink"
                  }`}
                  title={invoiceNoError || invoiceNoWarning || "संपादन योग्य बिल नंबर (Editable invoice number)"}
                />
                {invoiceNoWarning && !invoiceNoError && (
                  <span className="text-[10px] text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200 font-semibold" title={invoiceNoWarning}>
                    ⚠️ {invoiceNoWarning}
                  </span>
                )}
                {invoiceNoError && (
                  <span className="text-[10px] text-red-700 bg-red-50 px-1.5 py-0.5 rounded border border-red-200 font-semibold" title={invoiceNoError}>
                    ❌ {invoiceNoError}
                  </span>
                )}
              </div>
            ) : (
              <span className="text-[11px] font-sans font-semibold bg-paper px-2 py-0.5 rounded text-muted border border-border" title="आंतरिक खरीद नंबर (Internal Purchase ID)">
                {invoiceNo}
              </span>
            )}

            {/* 3. Godown (Left-to-Right #3) */}
            <div className="flex items-center gap-1 bg-paper px-2 py-0.5 rounded-lg border border-border text-xs">
              <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[10px]">3</span>
              <span className="text-muted font-medium">{t.common.godown}:</span>
              <select
                id={`${type}-godown-select`}
                value={godownId}
                onChange={(e) => handleGodownChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (isExpiryWriteoff) {
                      document.getElementById("writeoff-reason")?.focus();
                    } else {
                      document.getElementById(`${type}-party-trigger`)?.focus();
                    }
                  } else if (e.key === "Backspace") {
                    e.preventDefault();
                    if (isSale) {
                      document.getElementById(`${type}-bill-no`)?.focus();
                    } else {
                      document.getElementById(`${type}-bill-date`)?.focus();
                    }
                  }
                }}
                className="bg-transparent font-bold text-ink focus:outline-none focus:ring-2 focus:ring-emerald-500 rounded cursor-pointer"
              >
                {godowns.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Header Right: PDF Import & Configure (F12) */}
        <div className="flex items-center gap-2 flex-shrink-0 text-xs">

          {type === "purchase" && (
            <button
              type="button"
              data-testid="open-purchase-import-btn"
              onClick={() => setShowPurchaseImport(true)}
              className="px-2.5 py-1 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-300 rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
              title="WhatsApp सप्लायर PDF बिल आयात करें"
            >
              <span>📥 WhatsApp बिल आयात</span>
            </button>
          )}

          {/* Per-Screen Bill Settings (F12) */}
          <div className="relative">
            <button
              type="button"
              data-testid="bill-screen-config-btn"
              onClick={() => setShowScreenConfig((prev) => !prev)}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold border flex items-center gap-1 cursor-pointer transition-colors ${
                showScreenConfig ||
                discountConfig.enableNormalDiscount ||
                discountConfig.enableSchemeDiscount ||
                discountConfig.enableTradeOfferDiscount
                  ? "bg-amber-50 border-amber-400 text-amber-900"
                  : "bg-paper border-border text-ink hover:bg-slate-100"
              }`}
              title={lang === "hi" ? "इस स्क्रीन की बिल व छूट सेटिंग्स (F12)" : "Configure this bill screen (F12)"}
            >
              <span>⚙️</span>
              <span>{lang === "hi" ? "बिल सेटिंग्स" : "Configure"}</span>
            </button>

            {showScreenConfig && (
              <div
                data-testid="bill-screen-config-popover"
                onKeyDown={(e) => {
                  const itemsList = [
                    document.getElementById(`${type}-config-opt-0`),
                    document.getElementById(`${type}-config-opt-1`),
                    document.getElementById(`${type}-config-opt-2`),
                  ].filter(Boolean) as HTMLInputElement[];
                  const curIdx = itemsList.indexOf(document.activeElement as HTMLInputElement);
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    e.stopPropagation();
                    itemsList[(curIdx + 1) % itemsList.length]?.focus();
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    e.stopPropagation();
                    itemsList[(curIdx - 1 + itemsList.length) % itemsList.length]?.focus();
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (curIdx >= 0) itemsList[curIdx].click();
                  }
                }}
                className="absolute right-0 top-full mt-2 w-72 bg-white border border-slate-200 rounded-2xl shadow-2xl p-3.5 z-50 text-xs space-y-2"
              >
                <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                  <span className="font-bold text-slate-900">
                    ⚙️ {isSale ? (lang === "hi" ? "बिक्री बिल सेटिंग्स" : "Sale Bill Settings") : (lang === "hi" ? "खरीद बिल सेटिंग्स" : "Purchase Bill Settings")}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowScreenConfig(false)}
                    className="text-slate-400 hover:text-slate-700 font-bold cursor-pointer"
                  >
                    ✕
                  </button>
                </div>
                <label className="flex items-start gap-2 cursor-pointer p-1.5 rounded-lg border border-transparent focus-within:border-emerald-500 focus-within:bg-emerald-50/70 hover:bg-slate-50">
                  <input
                    id={`${type}-config-opt-0`}
                    autoFocus
                    type="checkbox"
                    checked={discountConfig.enableNormalDiscount}
                    onChange={(e) => updateDiscountConfig({ enableNormalDiscount: e.target.checked })}
                    className="mt-0.5 accent-emerald-700 focus:outline-none"
                  />
                  <div>
                    <div className="font-bold text-slate-800">
                      {lang === "hi" ? "सामान्य छूट (Normal Disc %)" : "Normal Discount (%)"}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {lang === "hi" ? "टेबल में हर आइटम पर % छूट" : "Per-item % discount column in table"}
                    </div>
                  </div>
                </label>
                <label className="flex items-start gap-2 cursor-pointer p-1.5 rounded-lg border border-transparent focus-within:border-emerald-500 focus-within:bg-emerald-50/70 hover:bg-slate-50">
                  <input
                    id={`${type}-config-opt-1`}
                    type="checkbox"
                    checked={discountConfig.enableSchemeDiscount}
                    onChange={(e) => updateDiscountConfig({ enableSchemeDiscount: e.target.checked })}
                    className="mt-0.5 accent-emerald-700 focus:outline-none"
                  />
                  <div>
                    <div className="font-bold text-slate-800">
                      {lang === "hi" ? "स्कीम छूट (Scheme Disc ₹)" : "Scheme Discount (₹)"}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {lang === "hi" ? "बिल पर स्कीम की विशेष छूट" : "Special scheme discount on bill"}
                    </div>
                  </div>
                </label>
                <label className="flex items-start gap-2 cursor-pointer p-1.5 rounded-lg border border-transparent focus-within:border-emerald-500 focus-within:bg-emerald-50/70 hover:bg-slate-50">
                  <input
                    id={`${type}-config-opt-2`}
                    type="checkbox"
                    checked={discountConfig.enableTradeOfferDiscount}
                    onChange={(e) => updateDiscountConfig({ enableTradeOfferDiscount: e.target.checked })}
                    className="mt-0.5 accent-emerald-700 focus:outline-none"
                  />
                  <div>
                    <div className="font-bold text-slate-800">
                      {lang === "hi" ? "ट्रेड / ऑफ़र छूट (Trade/Offer ₹)" : "Trade / Offer Discount (₹)"}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {lang === "hi" ? "कुल बिल राशि पर ट्रेड या ऑफ़र छूट" : "Trade or seasonal offer discount"}
                    </div>
                  </div>
                </label>
                <div className="pt-1.5 border-t border-slate-100 text-[10px] text-slate-500 font-semibold text-center">
                  ↑/↓ Move • Space ON/OFF • Esc Close
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Top 4-Rule Simple Keyboard Strip */}
      <div className="bg-emerald-50/90 border border-emerald-200 text-slate-800 px-3 py-1.5 rounded-lg flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium flex-shrink-0 shadow-2xs">
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
          <span>
            <kbd className="px-1.5 py-0.5 bg-white border border-slate-300 rounded font-mono font-bold text-slate-900">Enter</kbd>{" "}
            {lang === "hi" ? "अगला बॉक्स" : "Next Field"}
          </span>
          <span>
            <kbd className="px-1.5 py-0.5 bg-white border border-slate-300 rounded font-mono font-bold text-slate-900">Space</kbd>{" "}
            {lang === "hi" ? "ON/OFF बदलें" : "Toggle ON/OFF"}
          </span>
          <span>
            <kbd className="px-1.5 py-0.5 bg-white border border-slate-300 rounded font-mono font-bold text-slate-900">↑ ↓</kbd>{" "}
            {lang === "hi" ? "लिस्ट ऊपर-नीचे" : "Move List"}
          </span>
          <span>
            <kbd className="px-1.5 py-0.5 bg-white border border-slate-300 rounded font-mono font-bold text-slate-900">← →</kbd>{" "}
            {lang === "hi" ? "पेमेंट मोड" : "Pay Mode"}
          </span>
          <span>
            <kbd className="px-1.5 py-0.5 bg-white border border-slate-300 rounded font-mono font-bold text-slate-900">F12</kbd>{" "}
            {lang === "hi" ? "बिल सेटिंग्स" : "Bill Settings"}
          </span>
          <span>
            <kbd className="px-1.5 py-0.5 bg-white border border-slate-300 rounded font-mono font-bold text-slate-900">Esc</kbd>{" "}
            {lang === "hi" ? "बंद/वापस" : "Back"}
          </span>
        </div>
        <div>
          <kbd className="px-1.5 py-0.5 bg-emerald-700 rounded font-mono font-bold text-white">Ctrl+Enter</kbd>{" "}
          {lang === "hi" ? "सेव व प्रिंट" : "Save & Print"}
        </div>
      </div>

      <FeedbackBanner feedback={feedback} />

      {/* Alteration Mode Banner */}
      {alteringInvoiceNo && (
        <div
          data-testid="transaction-alteration-banner"
          className="p-2.5 px-3.5 bg-amber-50 border-2 border-amber-400 rounded-panel flex flex-wrap items-center justify-between gap-2.5 flex-shrink-0 shadow-xs"
        >
          <div className="flex items-center gap-2.5">
            <span className="px-2 py-0.5 bg-amber-300 text-amber-950 font-black rounded text-[11px] uppercase tracking-wide">
              {lang === "hi" ? "संशोधन मोड (Alteration)" : "Alteration Mode"}
            </span>
            <div className="text-xs">
              <span className="font-bold text-slate-900">
                {lang === "hi" ? "बिल संख्या: " : "Invoice: "}
                <span className="font-mono text-amber-900 font-extrabold">{alteringInvoiceNo}</span>
              </span>
              {isLoadingAlteration ? (
                <span className="text-[11px] text-amber-800 ml-2 animate-pulse font-semibold">
                  {lang === "hi" ? "(डेटा लोड हो रहा है...)" : "(Loading details...)"}
                </span>
              ) : (
                <span className="text-[11px] text-amber-800 ml-2 hidden sm:inline">
                  {lang === "hi"
                    ? "(मौजूदा बिल में बदलाव ऑडिट लॉग में दर्ज होंगे)"
                    : "(Changes will be recorded in audit log)"}
                </span>
              )}
            </div>
          </div>
          {onCancelAlteration && (
            <button
              type="button"
              data-testid="cancel-alteration-btn"
              onClick={onCancelAlteration}
              className="px-2.5 py-1 bg-white border border-amber-400 hover:bg-amber-100 text-amber-900 rounded-lg text-xs font-bold flex items-center gap-1 shadow-2xs transition-colors"
            >
              <X size={14} />
              <span>{lang === "hi" ? "संशोधन रद्द करें (Exit)" : "Exit Alteration"}</span>
            </button>
          )}
        </div>
      )}

      {/* Alteration Loading Error Banner */}
      {alteringInvoiceNo && alterationLoadError && (
        <div
          data-testid="alteration-error-recovery-banner"
          className="p-3 bg-rose-50 border-2 border-rose-400 rounded-panel flex flex-wrap items-center justify-between gap-3 text-rose-950 text-xs shadow-xs"
        >
          <div className="flex items-center gap-2">
            <span className="text-base flex-shrink-0">⚠️</span>
            <div>
              <span className="font-bold block">
                {lang === "hi"
                  ? `बिल '${alteringInvoiceNo}' डेटाबेस में नहीं मिला।`
                  : `Invoice '${alteringInvoiceNo}' was not found in database.`}
              </span>
              <span className="text-[11px] text-rose-700">
                {lang === "hi"
                  ? "यह बिल डिलीट/रद्द हो चुका है या बिल नंबर गलत है। आप सुरक्षित रूप से बाहर निकल सकते हैं।"
                  : "This invoice may have been deleted, cancelled, or the number was incorrect."}
              </span>
            </div>
          </div>
          {onCancelAlteration && (
            <button
              type="button"
              data-testid="exit-alteration-error-btn"
              onClick={onCancelAlteration}
              className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-lg text-xs shadow-xs flex items-center gap-1 cursor-pointer transition-colors"
            >
              <X size={14} />
              <span>{lang === "hi" ? "ऑल्टर मोड से बाहर निकलें (Exit)" : "Exit Alteration Mode"}</span>
            </button>
          )}
        </div>
      )}

      {/* WAC Notice for Purchase Alteration */}
      {type === "purchase" && alteringInvoiceNo && (
        <div
          data-testid="purchase-wac-alteration-notice"
          className="p-2.5 px-3 bg-blue-50 border border-blue-300 rounded-panel text-blue-950 text-xs flex items-start gap-2 flex-shrink-0 shadow-2xs"
        >
          <AlertCircle size={16} className="text-blue-600 flex-shrink-0 mt-0.5" />
          <div className="leading-snug">
            <strong className="font-bold">
              {lang === "hi" ? "लागत (WAC) सम्बन्धी महत्वपूर्ण सूचना: " : "Important Cost (WAC) Notice: "}
            </strong>
            {lang === "hi"
              ? "इस खरीद बिल में बदलाव से भविष्य की बिक्री के लिए औसत लागत (WAC) अपडेट होगी, लेकिन पहले से दर्ज बिक्री बिलों की लागत (cost_paise) अपरिवर्तित रहेगी।"
              : "Modifying this purchase bill updates weighted average cost (WAC) for future sales, but historical sales snapshot costs remain unchanged."}
          </div>
        </div>
      )}

      {/* Warning banner when shop details missing for sale */}
      {isBillBlocked && (
        <div
          data-testid="sale-incomplete-shop-alert"
          className="p-3 bg-amber-50 border border-amber-300 rounded-xl text-amber-900 text-sm font-semibold flex items-center gap-2 shadow-xs flex-shrink-0"
        >
          <AlertCircle size={18} className="text-amber-600 flex-shrink-0" />
          <span>
            {lang === "hi"
              ? "पहले दुकान की जानकारी भरें (बिल बनाने के लिए दुकान का नाम और GSTIN आवश्यक है)!"
              : "Please fill shop details first (Shop name and GSTIN required to create bills)!"}
          </span>
        </div>
      )}

      {/* Post-Save Print Prompt */}
      {lastSavedInvoiceNo && (
        <div className="p-2 px-3 bg-emerald-50 border border-emerald-200 rounded-xl flex flex-wrap items-center justify-between gap-2.5 flex-shrink-0">
          <div className="text-xs font-semibold text-emerald-950 truncate">
            {t.dashboard.invoiceNo}: <span className="font-mono font-bold">{lastSavedInvoiceNo}</span> • बिल सुरक्षित हो चुका है।
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="post-save-print-with-tax"
              onClick={() => onPrintInvoice(lastSavedInvoiceNo, "with_tax")}
              className="py-1 px-3 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-2xs transition-colors"
              title="टैक्स इनवॉइस (GST विवरण सहित)"
            >
              <Printer size={14} />
              <span>टैक्स सहित प्रिंट</span>
            </button>
            <button
              type="button"
              data-testid="post-save-print-without-tax"
              onClick={() => onPrintInvoice(lastSavedInvoiceNo, "without_tax")}
              className="py-1 px-3 bg-amber-700 hover:bg-amber-800 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-2xs transition-colors"
              title="सरल खुदरा बिल (बिना टैक्स विवरण)"
            >
              <Printer size={14} />
              <span>बिना टैक्स प्रिंट</span>
            </button>
            {isSale && (
              <button
                type="button"
                data-testid="post-save-whatsapp-btn"
                onClick={() => onPrintInvoice(lastSavedInvoiceNo, "with_tax", true)}
                className="py-1 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
                title={lang === "hi" ? "ग्राहक को WhatsApp पर बिल भेजें" : "Send bill PDF on WhatsApp"}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91C2.13 13.66 2.59 15.36 3.45 16.86L2.05 22L7.3 20.62C8.75 21.41 10.38 21.83 12.04 21.83C17.5 21.83 21.95 17.38 21.95 11.92C21.95 9.27 20.92 6.78 19.05 4.91C17.18 3.03 14.69 2 12.04 2ZM12.05 3.67C14.25 3.67 16.31 4.53 17.87 6.09C19.42 7.65 20.28 9.72 20.28 11.92C20.28 16.46 16.58 20.15 12.04 20.15C10.56 20.15 9.11 19.76 7.85 19L7.55 18.83L4.43 19.65L5.26 16.61L5.06 16.29C4.24 14.99 3.81 13.47 3.81 11.91C3.81 7.37 7.5 3.67 12.05 3.67ZM8.53 7.33C8.37 7.33 8.1 7.39 7.87 7.64C7.65 7.89 7 8.5 7 9.73C7 10.97 7.9 12.16 8.03 12.33C8.15 12.49 9.8 15.06 12.33 16.15C14.44 17.06 14.86 16.88 15.32 16.84C15.78 16.8 16.81 16.23 17.02 15.63C17.23 15.03 17.23 14.52 17.17 14.41C17.11 14.31 16.95 14.25 16.71 14.13C16.47 14.01 15.28 13.42 15.05 13.34C14.83 13.26 14.67 13.22 14.51 13.46C14.34 13.71 13.87 14.26 13.73 14.42C13.59 14.59 13.44 14.61 13.2 14.49C12.96 14.37 11.98 14.05 10.82 13.01C9.91 12.21 9.3 11.22 9.14 10.94C8.98 10.66 9.12 10.51 9.24 10.39C9.35 10.28 9.49 10.1 9.61 9.96C9.73 9.82 9.77 9.72 9.85 9.56C9.93 9.39 9.89 9.25 9.83 9.13C9.77 9.01 9.29 7.84 9.09 7.36C8.9 6.89 8.7 6.95 8.53 7.33Z" />
                </svg>
                <span>{lang === "hi" ? "WhatsApp पर भेजें" : "Send on WhatsApp"}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {hasOversell && (
        <div className="bg-red-50 border border-red-200 text-red-800 p-2 px-3 rounded-xl text-xs font-bold flex items-center gap-2 flex-shrink-0">
          <AlertCircle size={15} className="text-red-600 flex-shrink-0" />
          <span>{t.salePurchase.stockError} ({oversoldItemName})</span>
        </div>
      )}

      {/* 2. Main 2-Column Grid (Zero Vertical Page Scroll, 100% Fit) */}
      <form ref={formRef} onSubmit={handleInitiateSave} className="grid grid-cols-12 gap-2.5 flex-1 min-h-0 overflow-hidden">
        {/* Left Column: ग्राहक selection + Quick Item Search + 5-Line Table with Pagination (col-span-8) */}
        <div
          className="col-span-12 lg:col-span-8 h-full flex flex-col justify-between bg-surface border border-border rounded-panel p-3 min-h-0 overflow-hidden shadow-2xs"
          data-scroll="true"
        >
          {/* Top Row: Party Selection + Item Quick Search */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 pb-2.5 border-b border-border/80 flex-shrink-0">
            {/* Party Select (hidden for internal Expiry Write-Off) */}
            {!isExpiryWriteoff && (
              <div className={isSale ? "sm:col-span-6" : isNoteMode ? "sm:col-span-4" : "sm:col-span-5"}>
                <div className="flex justify-between items-center mb-1">
                  <label className="text-[11px] font-bold text-muted uppercase tracking-wider">
                    {isSupplierSide
                      ? lang === "hi"
                        ? "सप्लायर (Supplier)"
                        : "Supplier"
                      : lang === "hi"
                      ? "ग्राहक (Customer)"
                      : "Customer"}{" "}
                    *
                  </label>
                  <button
                    type="button"
                    onClick={() => setIsPartyModalOpen(true)}
                    className="text-[11px] text-forest hover:underline font-bold"
                  >
                    + {t.common.newParty}
                  </button>
                </div>
                <div data-testid="transaction-party-select">
                  <SearchableSelect
                    triggerId={`${type}-party-trigger`}
                    acceptSelectedOnEnter={isSale || isCreditNote}
                    options={partyOptions}
                    value={partyId}
                    onChange={(val) => {
                      setPartyId(val);
                      if (val) setImportedMissingParty(null);
                    }}
                    onBackspacePrev={() => document.getElementById(`${type}-godown-select`)?.focus()}
                    onEnterNext={() => {
                      if (isPurchase) {
                        document.getElementById("purchase-supplier-inv")?.focus();
                      } else if (isNoteMode) {
                        document.getElementById("note-original-inv")?.focus();
                      } else {
                        document.getElementById(`${type}-row-item-0`)?.focus();
                      }
                    }}
                    placeholder={t.salePurchase.partySelectPlaceholder}
                  />
                </div>
                {!partyId && importedMissingParty && (
                  <div
                    data-testid="imported-missing-party-badge"
                    className="mt-1 px-2 py-1 rounded-lg bg-amber-50 border border-amber-300 flex items-center justify-between gap-2 text-[11px]"
                  >
                    <span className="text-amber-900 font-semibold truncate">
                      ⚠️ {lang === "hi" ? "नई पार्टी:" : "New Party:"} <strong>{importedMissingParty.name}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsPartyModalOpen(true)}
                      className="px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-700 text-white font-bold flex-shrink-0 cursor-pointer"
                    >
                      + {lang === "hi" ? "जोड़ें" : "Add Party"}
                    </button>
                  </div>
                )}
              </div>
            )}

            {isNoteMode && (
              <>
                <div className="sm:col-span-4">
                  <label className="text-[11px] font-bold text-muted uppercase tracking-wider block mb-1">
                    Original Invoice No
                  </label>
                  <input
                    id="note-original-inv"
                    type="text"
                    value={originalInvoiceNo}
                    onChange={(e) => setOriginalInvoiceNo(e.target.value.toUpperCase())}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        document.getElementById("note-reason")?.focus();
                      } else if (e.key === "Backspace" && !originalInvoiceNo) {
                        e.preventDefault();
                        document.getElementById(`${type}-party-trigger`)?.focus();
                      }
                    }}
                    placeholder="e.g. KK/26-27/0001"
                    className="w-full px-2.5 py-1.5 text-xs font-mono font-bold bg-paper border border-border rounded-lg focus:outline-none focus:border-forest"
                  />
                </div>
                <div className="sm:col-span-4">
                  <label className="text-[11px] font-bold text-muted uppercase tracking-wider block mb-1">
                    Reason
                  </label>
                  <input
                    id="note-reason"
                    type="text"
                    value={noteReason}
                    onChange={(e) => setNoteReason(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        document.getElementById(`${type}-row-item-0`)?.focus();
                      } else if (e.key === "Backspace" && !noteReason) {
                        e.preventDefault();
                        document.getElementById("note-original-inv")?.focus();
                      }
                    }}
                    placeholder="Return reason..."
                    className="w-full px-2.5 py-1.5 text-xs font-semibold bg-paper border border-border rounded-lg focus:outline-none focus:border-forest"
                  />
                </div>
              </>
            )}

            {isExpiryWriteoff && (
              <div className="sm:col-span-6">
                <label className="text-[11px] font-bold text-muted uppercase tracking-wider block mb-1">
                  Write-Off Reason
                </label>
                <input
                  id="writeoff-reason"
                  type="text"
                  value={noteReason}
                  onChange={(e) => setNoteReason(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      document.getElementById(`${type}-row-item-0`)?.focus();
                    } else if (e.key === "Backspace" && !noteReason) {
                      e.preventDefault();
                      document.getElementById(`${type}-godown-select`)?.focus();
                    }
                  }}
                  placeholder="Expired / damaged stock write-off..."
                  className="w-full px-2.5 py-1.5 text-xs font-semibold bg-paper border border-border rounded-lg focus:outline-none focus:border-forest"
                />
              </div>
            )}

            {isPurchase && (
              <>
                <div className="sm:col-span-4">
                  <div className="flex justify-between items-center mb-1">
                    <label className="text-[11px] font-bold text-muted uppercase tracking-wider">
                      {lang === "hi" ? "सप्लायर बिल नंबर *" : "Supplier Bill No *"}
                    </label>
                  </div>
                  <input
                    id="purchase-supplier-inv"
                    type="text"
                    required
                    maxLength={30}
                    value={supplierInvoiceNo}
                    onChange={(e) => setSupplierInvoiceNo(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        document.getElementById("purchase-supplier-date")?.focus();
                      }
                    }}
                    placeholder="उदा. SUPP-101"
                    className="w-full px-2.5 py-1.5 text-xs font-mono font-bold bg-paper border border-border rounded-lg focus:outline-none focus:border-forest"
                  />
                </div>
                <div className="sm:col-span-3">
                  <div className="flex justify-between items-center mb-1">
                    <label className="text-[11px] font-bold text-muted uppercase tracking-wider">
                      {lang === "hi" ? "सप्लायर बिल तारीख" : "Supplier Bill Date"}
                    </label>
                  </div>
                  <IndianDateInput
                    id="purchase-supplier-date"
                    value={supplierInvoiceDate}
                    onChange={setSupplierInvoiceDate}
                    onEnterNext={() => {
                      document.getElementById(`${type}-row-item-0`)?.focus();
                    }}
                    className="w-full px-2 py-1 text-xs font-mono font-bold bg-paper border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 text-center"
                  />
                </div>
              </>
            )}

            {/* Quick Toolbar Actions (No duplicate distracting search bar) */}
            <div className={isSale ? "sm:col-span-6 flex items-end justify-end gap-2" : "sm:col-span-12 flex items-center justify-between pt-1"}>
              <span className="text-[11px] text-muted hidden sm:inline">
                {lang === "hi"
                  ? "⚡ तेज़ एंट्री: नीचे टेबल में सीधे नाम लिखें और Enter से अगली लाइन पर जाएँ"
                  : "⚡ Fast Entry: Type item directly in table below & press Enter to advance"}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="transaction-new-item-btn"
                  onClick={() => setIsItemModalOpen(true)}
                  className="px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-xs text-emerald-800 font-bold flex items-center gap-1 cursor-pointer"
                  title={lang === "hi" ? "नया सामान जोड़ें (F2)" : "Add New Item (F2)"}
                >
                  <Plus size={13} />
                  <span>{lang === "hi" ? "नया सामान (F2)" : "New Item (F2)"}</span>
                </button>
                <button
                  type="button"
                  data-testid="transaction-add-line-btn"
                  onClick={() => addLine()}
                  className="px-2.5 py-1.5 rounded-lg bg-paper hover:bg-slate-100 border border-border text-xs text-ink font-semibold cursor-pointer"
                >
                  + {lang === "hi" ? "खाली लाइन" : "Add Row"}
                </button>
              </div>
            </div>
          </div>

          {/* Spreadsheet Item Grid: Crisp 1px Borders, Zero Wasted Space */}
          <div className="flex-1 min-h-0 overflow-y-auto my-1.5 border border-slate-300 rounded-lg bg-white" data-scroll="true">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-100/90 sticky top-0 border-b border-slate-300 text-slate-700 font-bold z-10">
                <tr className="divide-x divide-slate-300">
                  <th className="py-2 px-2 w-8 text-center">#</th>
                  <th className="py-2 px-2.5 w-4/12">
                    {lang === "hi" ? "आइटम का नाम (लिखें या F2)" : "Item Name (Type or F2)"}
                  </th>
                  <th className="py-2 px-2 w-28">Batch</th>
                  {isPurchase && <th className="py-2 px-2 w-24">Expiry</th>}
                  <th className="py-2 px-2 w-16 text-right">{t.salePurchase.itemsTableHeader.qty}</th>
                  <th className="py-2 px-1.5 w-12 text-center">{t.common.unit}</th>
                  {!isExpiryWriteoff && (
                    <th className="py-2 px-2 w-24 text-right">
                      {isSale || isCreditNote
                        ? t.salePurchase.itemsTableHeader.rate
                        : lang === "hi"
                        ? "खरीद दर (₹)"
                        : "Purchase Rate (₹)"}
                    </th>
                  )}
                  {discountConfig.enableNormalDiscount && !isExpiryWriteoff && (
                    <th className="py-2 px-1.5 w-14 text-right">{lang === "hi" ? "छूट%" : "Disc%"}</th>
                  )}
                  {!isExpiryWriteoff && <th className="py-2 px-1.5 w-12 text-center">GST%</th>}
                  {!isExpiryWriteoff && <th className="py-2 px-2.5 w-24 text-right">{t.common.total}</th>}
                  <th className="py-2 px-1 w-8 text-center">×</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {paginatedLines.map((l, localIdx) => {
                  const globalIdx = (linesPage - 1) * LINES_PER_PAGE + localIdx;
                  const q = parseFloat(l.qty || "0");
                  const r = parseFloat(l.rate || "0");
                  const discPct = discountConfig.enableNormalDiscount
                    ? Math.min(100, Math.max(0, parseFloat(l.discPct || "0")))
                    : 0;
                  const gross = q * r;
                  const taxb = gross - gross * (discPct / 100);
                  const effectiveGst = isCompositionSupplier ? 0 : l.gst || 0;
                  const lineAmount = taxb + (taxb * effectiveGst) / 100;
                  const availBase = (l.availableStock || 0) / 1000;
                  const isLineOversell = isSale && l.itemId && q * 1000 > (l.availableStock || 0);

                  return (
                    <tr
                      key={globalIdx}
                      className={`divide-x divide-slate-200 transition-colors ${
                        isLineOversell ? "bg-red-50/90" : "hover:bg-slate-50/70"
                      }`}
                    >
                      <td className="py-1 px-1.5 text-center font-mono text-[11px] font-bold text-slate-400 align-middle">
                        {globalIdx + 1}
                      </td>
                      <td className="p-0 align-middle">
                        <SearchableSelect
                          compact
                          triggerId={`${type}-row-item-${globalIdx}`}
                          options={itemOptions}
                          value={l.itemId}
                          onChange={(val) => updateLine(globalIdx, "itemId", val)}
                          onBackspacePrev={() => {
                            if (globalIdx === 0) {
                              if (isSale) {
                                document.getElementById(`${type}-party-trigger`)?.focus();
                              } else if (isNoteMode) {
                                document.getElementById("note-reason")?.focus();
                              } else if (isExpiryWriteoff) {
                                document.getElementById("writeoff-reason")?.focus();
                              } else {
                                document.getElementById("purchase-supplier-date")?.focus();
                              }
                            } else if (isExpiryWriteoff) {
                              const prevQty = formRef.current?.querySelector(`[data-row-qty="${globalIdx - 1}"]`) as HTMLInputElement | null;
                              prevQty?.focus();
                            } else if (discountConfig.enableNormalDiscount) {
                              const prevDisc = formRef.current?.querySelector(`[data-testid="row-disc-${globalIdx - 1}"]`) as HTMLInputElement | null;
                              prevDisc?.focus();
                            } else {
                              const prevRate = formRef.current?.querySelector(`[data-row-rate="${globalIdx - 1}"]`) as HTMLInputElement | null;
                              prevRate?.focus();
                            }
                          }}
                          onEnterOnEmpty={
                            globalIdx > 0 && lines.some((x) => Boolean(x.itemId))
                              ? () => {
                                  if (!l.qty && !l.rate) {
                                    setLines((prev) => prev.filter((_, idx) => idx !== globalIdx));
                                  }
                                  focusPostItemsTarget();
                                }
                              : undefined
                          }
                          onEnterNext={() => {
                            if (isPurchase) {
                              const batchEl = formRef.current?.querySelector(`[data-row-batch="${globalIdx}"]`) as HTMLInputElement | null;
                              batchEl?.focus();
                              batchEl?.select();
                              return;
                            }
                            if (!isSale && Array.isArray(l.batches) && l.batches.length > 0) {
                              document.getElementById(`${type}-row-batch-${globalIdx}`)?.focus();
                              return;
                            }
                            const qtyEl = formRef.current?.querySelector(`[data-row-qty="${globalIdx}"]`) as HTMLInputElement | null;
                            qtyEl?.focus();
                            qtyEl?.select();
                          }}
                          placeholder={
                            lang === "hi"
                              ? "आइटम का नाम लिखें या F2..."
                              : "Type item name or F2..."
                          }
                          onCreateNew={(typedName) => {
                            setItemModalInitialName(typedName);
                            setItemModalTargetRow(globalIdx);
                            setIsItemModalOpen(true);
                          }}
                          createNewLabel={(qText) =>
                            lang === "hi"
                              ? `नया जोड़ें "${qText}" (F2)`
                              : `Create & Add "${qText}" (F2)`
                          }
                        />
                        {!l.itemId && l.importedLabel && (
                          <div
                            data-testid={`imported-missing-item-${globalIdx}`}
                            className="mx-1.5 mb-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-300 flex items-center justify-between gap-2 text-[10px]"
                          >
                            <span className="text-amber-900 font-semibold truncate">
                              ⚠️ {lang === "hi" ? "नया आइटम:" : "New Item:"} <strong>{l.importedLabel}</strong>
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setItemModalInitialName(l.importedLabel || "");
                                setItemModalTargetRow(globalIdx);
                                setIsItemModalOpen(true);
                              }}
                              className="px-1.5 py-0.5 rounded bg-amber-600 hover:bg-amber-700 text-white font-bold flex-shrink-0 cursor-pointer"
                            >
                              + {lang === "hi" ? "जोड़ें" : "Add Item"}
                            </button>
                          </div>
                        )}
                        {l.itemId && (
                          <div className="px-2 pb-1 text-[10px] text-muted flex items-center gap-1.5">
                            <span
                              className={`px-1 rounded font-bold ${
                                isLineOversell
                                  ? "bg-red-100 text-red-800"
                                  : "bg-emerald-50 text-emerald-800"
                              }`}
                            >
                              {lang === "hi" ? "उपलब्ध:" : "Avail:"} {availBase.toFixed(1)} {l.unit}
                            </span>
                            {l.lastRates?.last_purchase && (
                              <span>
                                {lang === "hi" ? "खरीदी:" : "Last:"} ₹{(l.lastRates.last_purchase.rate / 100).toFixed(0)}
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      {/* Batch Column */}
                      <td className="p-0 align-middle">
                        {isPurchase ? (
                          <input
                            type="text"
                            data-row-batch={globalIdx}
                            value={l.batchNo || ""}
                            onChange={(e) => updateLine(globalIdx, "batchNo", e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                const expEl = formRef.current?.querySelector(`[data-row-expiry="${globalIdx}"]`) as HTMLInputElement | null;
                                expEl?.focus();
                                expEl?.select();
                              } else if (e.key === "Backspace" && !l.batchNo) {
                                e.preventDefault();
                                document.getElementById(`${type}-row-item-${globalIdx}`)?.focus();
                              }
                            }}
                            placeholder="Batch..."
                            className="w-full h-full px-1.5 py-2 text-xs font-mono font-semibold bg-transparent focus:bg-emerald-50/40 focus:outline-none"
                          />
                        ) : (
                          <SearchableSelect
                            compact
                            triggerId={`${type}-row-batch-${globalIdx}`}
                            acceptSelectedOnEnter
                            options={((l.batches as BatchInfo[] | undefined) || []).map((b) => ({
                              value: b.batch_no,
                              label: b.batch_no,
                              subLabel: `Exp: ${b.expiry || "N/A"} | Avail: ${(b.qty_base / 1000).toFixed(1)} ${l.unit}`,
                              badge: b.is_expired ? "EXPIRED" : undefined,
                              badgeColor: b.is_expired ? "bg-red-100 text-red-800" : undefined,
                              disabled: isSale && b.is_expired,
                            }))}
                            value={l.batchNo || ""}
                            onChange={(val) => updateLine(globalIdx, "batchNo", val)}
                            onEnterNext={() => {
                              const qtyEl = formRef.current?.querySelector(`[data-row-qty="${globalIdx}"]`) as HTMLInputElement | null;
                              qtyEl?.focus();
                              qtyEl?.select();
                            }}
                            onBackspacePrev={() => {
                              document.getElementById(`${type}-row-item-${globalIdx}`)?.focus();
                            }}
                            placeholder={l.itemId ? "Batch..." : "-"}
                          />
                        )}
                      </td>

                      {/* Expiry Column (Purchase mode) */}
                      {isPurchase && (
                        <td className="p-0 align-middle">
                          <input
                            type="text"
                            data-row-expiry={globalIdx}
                            value={l.expiry || ""}
                            onChange={(e) => updateLine(globalIdx, "expiry", e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                const qtyEl = formRef.current?.querySelector(`[data-row-qty="${globalIdx}"]`) as HTMLInputElement | null;
                                qtyEl?.focus();
                                qtyEl?.select();
                              } else if (e.key === "Backspace" && !l.expiry) {
                                e.preventDefault();
                                const batchEl = formRef.current?.querySelector(`[data-row-batch="${globalIdx}"]`) as HTMLInputElement | null;
                                batchEl?.focus();
                                batchEl?.select();
                              }
                            }}
                            placeholder="YYYY-MM-DD"
                            className="w-full h-full px-1.5 py-2 text-xs font-mono font-semibold bg-transparent focus:bg-emerald-50/40 focus:outline-none"
                          />
                        </td>
                      )}

                      <td className="p-0 align-middle text-right">
                        <input
                          required
                          type="number"
                          step="0.01"
                          data-row-qty={globalIdx}
                          className={`w-full h-full px-2 py-2 text-xs font-mono font-bold text-right bg-transparent focus:outline-none ${
                            isLineOversell
                              ? "bg-red-50 text-red-900"
                              : "focus:bg-emerald-50/40"
                          }`}
                          placeholder="0"
                          value={l.qty}
                          onFocus={(e) => e.currentTarget.select()}
                          onWheel={(e) => e.currentTarget.blur()}
                          onChange={(e) => updateLine(globalIdx, "qty", e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              if (isExpiryWriteoff) {
                                if (globalIdx === lines.length - 1 && l.itemId) {
                                  pendingFocusRowRef.current = globalIdx + 1;
                                  addLine();
                                } else {
                                  document.getElementById(`${type}-row-item-${globalIdx + 1}`)?.focus();
                                }
                                return;
                              }
                              const rateEl = formRef.current?.querySelector(`[data-row-rate="${globalIdx}"]`) as HTMLInputElement | null;
                              rateEl?.focus();
                              rateEl?.select();
                            } else if (e.key === "Backspace" && !l.qty) {
                              e.preventDefault();
                              if (isPurchase) {
                                const expEl = formRef.current?.querySelector(`[data-row-expiry="${globalIdx}"]`) as HTMLInputElement | null;
                                expEl?.focus();
                              } else if (!isSale && Array.isArray(l.batches) && l.batches.length > 0) {
                                document.getElementById(`${type}-row-batch-${globalIdx}`)?.focus();
                              } else {
                                document.getElementById(`${type}-row-item-${globalIdx}`)?.focus();
                              }
                            }
                          }}
                        />
                      </td>

                      <td className="py-1 px-1.5 align-middle text-center">
                        <span className="text-[11px] font-bold text-slate-500">{l.unit}</span>
                      </td>

                      {!isExpiryWriteoff && (
                        <td className="p-0 align-middle text-right">
                          <input
                            required
                            type="number"
                            step="0.01"
                            data-row-rate={globalIdx}
                            className="w-full h-full px-2 py-2 text-xs font-mono font-bold text-right bg-transparent focus:bg-emerald-50/40 focus:outline-none"
                            placeholder="0.00"
                            value={l.rate}
                            onFocus={(e) => e.currentTarget.select()}
                            onWheel={(e) => e.currentTarget.blur()}
                            onChange={(e) => updateLine(globalIdx, "rate", e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                if (discountConfig.enableNormalDiscount) {
                                  const discEl = formRef.current?.querySelector(`[data-testid="row-disc-${globalIdx}"]`) as HTMLInputElement | null;
                                  discEl?.focus();
                                  discEl?.select();
                                  return;
                                }
                                if (globalIdx === lines.length - 1 && l.itemId) {
                                  pendingFocusRowRef.current = globalIdx + 1;
                                  addLine();
                                } else {
                                  const nextItem = document.getElementById(`${type}-row-item-${globalIdx + 1}`);
                                  if (nextItem) {
                                    nextItem.focus();
                                  } else {
                                    const nextQty = formRef.current?.querySelector(`[data-row-qty="${globalIdx + 1}"]`) as HTMLInputElement | null;
                                    nextQty?.focus();
                                  }
                                }
                              } else if (e.key === "Backspace" && !l.rate) {
                                e.preventDefault();
                                const qtyEl = formRef.current?.querySelector(`[data-row-qty="${globalIdx}"]`) as HTMLInputElement | null;
                                qtyEl?.focus();
                                qtyEl?.select();
                              }
                            }}
                          />
                        </td>
                      )}

                      {discountConfig.enableNormalDiscount && !isExpiryWriteoff && (
                        <td className="p-0 align-middle text-right">
                          <input
                            type="number"
                            step="0.1"
                            min="0"
                            max="100"
                            data-testid={`row-disc-${globalIdx}`}
                            className="w-full h-full px-1.5 py-2 text-xs font-mono font-bold text-right bg-transparent focus:bg-emerald-50/40 focus:outline-none"
                            placeholder="0"
                            value={l.discPct || ""}
                            onChange={(e) => updateLine(globalIdx, "discPct", e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                if (globalIdx === lines.length - 1 && l.itemId) {
                                  pendingFocusRowRef.current = globalIdx + 1;
                                  addLine();
                                } else {
                                  document.getElementById(`${type}-row-item-${globalIdx + 1}`)?.focus();
                                }
                              }
                            }}
                          />
                        </td>
                      )}

                      {!isExpiryWriteoff && (
                        <td className="py-1 px-1.5 align-middle text-center font-mono text-[11px] font-bold text-slate-500">
                          {effectiveGst}%
                        </td>
                      )}

                      {!isExpiryWriteoff && (
                        <td className="py-1 px-2.5 align-middle text-right font-mono font-bold text-slate-900">
                          {formatCurrency(Math.round(lineAmount * 100))}
                        </td>
                      )}

                      <td className="py-1 px-1 align-middle text-center">
                        {lines.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setLines(lines.filter((_, idx) => idx !== globalIdx))}
                            className="p-1 text-slate-400 hover:text-red-700 transition-colors cursor-pointer"
                            title={t.common.delete}
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Table Bottom: Add Line + Pagination if lines > 5 */}
          <div className="flex items-center justify-between pt-1 border-t border-border/80 flex-shrink-0">
            <button
              type="button"
              onClick={() => addLine()}
              className="text-xs font-bold text-forest hover:text-emerald-800 flex items-center gap-1 py-1"
            >
              <Plus size={15} />
              <span>+ {t.salePurchase.addItemBtn}</span>
            </button>

            {lines.length > LINES_PER_PAGE && (
              <Pagination
                currentPage={linesPage}
                totalItems={lines.length}
                pageSize={LINES_PER_PAGE}
                onPageChange={setLinesPage}
                lang={lang}
                compact
              />
            )}
          </div>
        </div>

        {/* Right Column: Bill Summary + Settlement + Bada Submit Button (col-span-4) */}
        <div
          className="col-span-12 lg:col-span-4 h-full flex flex-col justify-between bg-surface border border-border rounded-panel p-3 min-h-0 overflow-y-auto shadow-2xs"
          data-scroll="true"
        >
          {/* Top: Bold Hero Total Card (Emerald for Sale, Royal Blue for Purchase) */}
          <div
            className={`rounded-xl p-3 flex-shrink-0 space-y-1.5 text-white shadow-sm ${
              isSale
                ? "bg-gradient-to-br from-emerald-700 to-emerald-900"
                : "bg-gradient-to-br from-blue-600 to-blue-800"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-[10px] uppercase font-bold tracking-wider text-white/80">
                {isSale
                  ? lang === "hi"
                    ? "कुल देय रकम (GRAND TOTAL)"
                    : "GRAND TOTAL"
                  : lang === "hi"
                  ? "कुल खरीद रकम (PURCHASE TOTAL)"
                  : "PURCHASE TOTAL"}
              </span>
              <span className="text-[11px] font-mono font-bold bg-white/15 px-1.5 py-0.5 rounded">
                {lines.length} {lang === "hi" ? "मद" : "items"}
              </span>
            </div>
            <div className="text-2xl sm:text-3xl font-serif font-bold num-tabular tracking-tight">
              {formatCurrency(Math.round(grandTotalRupees * 100))}
            </div>
            <div className="pt-1.5 border-t border-white/20 grid grid-cols-2 gap-2 text-xs text-white/90">
              <div className="flex justify-between">
                <span className="text-white/75">{t.common.taxable}:</span>
                <span className="font-mono font-bold">{formatCurrency(Math.round(totalTaxable * 100))}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-white/75">{isSale ? "GST:" : "GST ITC:"}</span>
                <span className="font-mono font-bold">{formatCurrency(Math.round(totalGst * 100))}</span>
              </div>
            </div>
            {discountConfig.enableNormalDiscount && totalItemDiscount > 0 && (
              <div className="flex justify-between text-xs text-amber-200 font-semibold">
                <span>{lang === "hi" ? "आइटम छूट:" : "Item Discount:"}</span>
                <span className="font-mono">- {formatCurrency(Math.round(totalItemDiscount * 100))}</span>
              </div>
            )}
          </div>

          {(discountConfig.enableSchemeDiscount || discountConfig.enableTradeOfferDiscount) && (
            <div className="p-2.5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-1.5 flex-shrink-0 mt-1.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[10px]">6</span>
                <span>{lang === "hi" ? "बिल छूट (F12 से बदलें)" : "Discounts (F12)"}</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {discountConfig.enableSchemeDiscount && (
                  <div>
                    <label className="text-[10px] font-semibold text-slate-600 block mb-0.5">
                      {lang === "hi" ? "स्कीम छूट (₹)" : "Scheme Disc (₹)"}
                    </label>
                    <input
                      id={`${type}-scheme-disc`}
                      type="number"
                      min="0"
                      step="1"
                      value={schemeDiscountRupees}
                      onChange={(e) => setSchemeDiscountRupees(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          if (discountConfig.enableTradeOfferDiscount) {
                            const next = document.getElementById(`${type}-trade-disc`) as HTMLInputElement | null;
                            next?.focus();
                            next?.select();
                          } else {
                            document.getElementById(`${type}-payment-mode-${paymentMode}`)?.focus();
                          }
                        }
                      }}
                      placeholder="0"
                      className="w-full px-2 py-1 border border-slate-300 bg-white rounded-lg text-right font-mono font-bold text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-600"
                    />
                  </div>
                )}
                {discountConfig.enableTradeOfferDiscount && (
                  <div>
                    <label className="text-[10px] font-semibold text-slate-600 block mb-0.5">
                      {lang === "hi" ? "ट्रेड / ऑफ़र (₹)" : "Trade/Offer (₹)"}
                    </label>
                    <input
                      id={`${type}-trade-disc`}
                      type="number"
                      min="0"
                      step="1"
                      value={tradeDiscountRupees}
                      onChange={(e) => setTradeDiscountRupees(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          document.getElementById(`${type}-payment-mode-${paymentMode}`)?.focus();
                        }
                      }}
                      placeholder="0"
                      className="w-full px-2 py-1 border border-slate-300 bg-white rounded-lg text-right font-mono font-bold text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-600"
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Middle: Payment Mode Selection (3 Large Buttons) */}
          <div className="py-1.5 flex-shrink-0 space-y-1.5 border-y border-border/80 my-1">
            <label className="flex items-center gap-1.5 text-[11px] font-bold text-muted uppercase tracking-wider">
              <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[10px]">7</span>
              <span>{t.common.paymentMode} *</span>
              <span className="text-[10px] font-normal text-slate-400">(←/→, Enter)</span>
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {(["cash", "credit", "upi_bank"] as const).map((modeKey, idx, arr) => {
                const isSelected = paymentMode === modeKey;
                const activeCls =
                  modeKey === "cash"
                    ? "bg-emerald-600 border-emerald-700 text-white shadow-xs"
                    : modeKey === "credit"
                    ? "bg-amber-600 border-amber-700 text-white shadow-xs"
                    : "bg-blue-600 border-blue-700 text-white shadow-xs";
                const label =
                  modeKey === "cash"
                    ? lang === "hi"
                      ? "नकद"
                      : "Cash"
                    : modeKey === "credit"
                    ? lang === "hi"
                      ? "उधार"
                      : "Credit"
                    : lang === "hi"
                    ? "बैंक/UPI"
                    : "Bank/UPI";
                return (
                  <button
                    key={modeKey}
                    id={`${type}-payment-mode-${modeKey}`}
                    type="button"
                    onClick={() => setPaymentMode(modeKey)}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowRight") {
                        e.preventDefault();
                        const nextMode = arr[(idx + 1) % arr.length];
                        setPaymentMode(nextMode);
                        document.getElementById(`${type}-payment-mode-${nextMode}`)?.focus();
                      } else if (e.key === "ArrowLeft") {
                        e.preventDefault();
                        const prevMode = arr[(idx - 1 + arr.length) % arr.length];
                        setPaymentMode(prevMode);
                        document.getElementById(`${type}-payment-mode-${prevMode}`)?.focus();
                      } else if (e.key === "Backspace") {
                        e.preventDefault();
                        if (discountConfig.enableTradeOfferDiscount) {
                          document.getElementById(`${type}-trade-disc`)?.focus();
                        } else if (discountConfig.enableSchemeDiscount) {
                          document.getElementById(`${type}-scheme-disc`)?.focus();
                        } else {
                          document.getElementById(`${type}-row-item-${Math.max(0, lines.length - 1)}`)?.focus();
                        }
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        if (modeKey === "credit") {
                          const paidEl = document.getElementById(`${type}-credit-paid-amount`) as HTMLInputElement | null;
                          if (paidEl) {
                            paidEl.focus();
                            paidEl.select();
                            return;
                          }
                        }
                        if (lines.length > 0 && !isBillBlocked && !hasOversell) {
                          handleInitiateSaveWithMode(isSale ? "with_tax" : "none");
                        }
                      }
                    }}
                    className={`py-2 px-1 text-center rounded-lg text-xs font-bold border transition-all focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                      isSelected ? activeCls : "bg-paper border-border text-ink hover:bg-forest/10"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {paymentMode === "credit" && (
              <div className="grid grid-cols-2 gap-2 pt-1 text-xs">
                <div>
                  <span className="text-[10px] text-muted font-bold uppercase block mb-0.5">
                    {isSale
                      ? lang === "hi"
                        ? "प्राप्त रकम (₹)"
                        : "Received Amount (₹)"
                      : lang === "hi"
                      ? "चुकाई रकम (₹)"
                      : "Paid Amount (₹)"}
                  </span>
                  <input
                    id={`${type}-credit-paid-amount`}
                    type="number"
                    step="0.01"
                    className="w-full px-2 py-1.5 border border-border bg-paper rounded-lg font-mono font-bold text-ink focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    placeholder="0.00"
                    value={paidAmountRupees}
                    onFocus={(e) => e.currentTarget.select()}
                    onWheel={(e) => e.currentTarget.blur()}
                    onChange={(e) => setPaidAmountRupees(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (lines.length > 0 && !isBillBlocked && !hasOversell) {
                          handleInitiateSaveWithMode(isSale ? "with_tax" : "none");
                        }
                      } else if (e.key === "Backspace" && !paidAmountRupees) {
                        e.preventDefault();
                        document.getElementById(`${type}-payment-mode-credit`)?.focus();
                      }
                    }}
                  />
                </div>
                <div>
                  <span className="text-[10px] text-muted font-bold uppercase block mb-0.5">
                    {lang === "hi" ? "बाकी उधारी (₹)" : "Balance Due (₹)"}
                  </span>
                  <div className="px-2 py-1.5 bg-paper border border-border rounded-lg font-mono font-bold text-rose-700 truncate">
                    {formatCurrency(
                      Math.max(0, Math.round((grandTotalRupees - parseFloat(paidAmountRupees || "0")) * 100))
                    )}
                  </div>
                </div>
              </div>
            )}

            {alteringInvoiceNo && (
              <div className="pt-2 text-xs">
                <label className="block text-[11px] font-bold text-amber-950 mb-0.5">
                  {lang === "hi" ? "संशोधन का कारण (Reason for Alteration) *" : "Reason for Alteration *"}
                </label>
                <input
                  type="text"
                  required
                  data-testid="alteration-reason-input"
                  value={alterationReason}
                  onChange={(e) => setAlterationReason(e.target.value)}
                  placeholder={
                    lang === "hi"
                      ? "उदा. मात्रा में भूल सुधार, रेट संशोधन, पार्टी का अनुरोध..."
                      : "e.g. Corrected quantity, adjusted price, party request..."
                  }
                  className="w-full px-2 py-1.5 border-2 border-amber-400 bg-amber-50/60 rounded-lg font-bold text-amber-950 focus:outline-none focus:ring-1 focus:ring-amber-500 text-xs"
                />
              </div>
            )}
          </div>

          {/* Bottom: Action Buttons */}
          <div className="flex-shrink-0 pt-1 space-y-1.5">
            {isSale ? (
              <div className="space-y-1.5">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    data-testid="transaction-submit-with-tax-btn"
                    onClick={() => handleInitiateSaveWithMode("with_tax")}
                    disabled={lines.length === 0 || hasOversell || isBillBlocked || Boolean(alterationLoadError) || (alteringInvoiceNo ? !alterationReason.trim() : false)}
                    className={`min-h-[44px] ${
                      isBillBlocked
                        ? "bg-slate-400 cursor-not-allowed opacity-60"
                        : alteringInvoiceNo
                        ? "bg-amber-700 hover:bg-amber-800"
                        : "bg-emerald-700 hover:bg-emerald-800"
                    } disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-xs sm:text-sm rounded-xl shadow-md flex flex-col items-center justify-center gap-0.5 transition-all hover:scale-[1.01] active:scale-[0.99]`}
                    title={lang === "hi" ? "टैक्स विवरण (GST, HSN) सहित पक्का बिल बनाएं व प्रिंट करें" : "Save and print Tax Invoice (GST)"}
                  >
                    <div className="flex items-center gap-1.5">
                      <Printer size={15} />
                      <span>
                        {alteringInvoiceNo
                          ? lang === "hi"
                            ? "संशोधन सहेजें व GST प्रिंट"
                            : "Save & Print GST"
                          : lang === "hi"
                          ? "टैक्स सहित प्रिंट"
                          : "Print With GST"}
                      </span>
                    </div>
                    <span className="text-[10px] font-normal opacity-90">
                      {lang === "hi" ? "(GST बिल)" : "(Tax Invoice)"}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="transaction-submit-without-tax-btn"
                    onClick={() => handleInitiateSaveWithMode("without_tax")}
                    disabled={lines.length === 0 || hasOversell || isBillBlocked || Boolean(alterationLoadError) || (alteringInvoiceNo ? !alterationReason.trim() : false)}
                    className={`min-h-[44px] ${
                      isBillBlocked
                        ? "bg-slate-400 cursor-not-allowed opacity-60"
                        : "bg-amber-700 hover:bg-amber-800"
                    } disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-xs sm:text-sm rounded-xl shadow-md flex flex-col items-center justify-center gap-0.5 transition-all hover:scale-[1.01] active:scale-[0.99]`}
                    title={lang === "hi" ? "बिना टैक्स विवरण का सरल खुदरा बिल बनाएं व प्रिंट करें" : "Save and print Simple Bill without GST"}
                  >
                    <div className="flex items-center gap-1.5">
                      <Printer size={15} />
                      <span>
                        {alteringInvoiceNo
                          ? lang === "hi"
                            ? "संशोधन सहेजें (सरल)"
                            : "Save & Print Simple"
                          : lang === "hi"
                          ? "बिना टैक्स प्रिंट"
                          : "Print Without GST"}
                      </span>
                    </div>
                    <span className="text-[10px] font-normal opacity-90">
                      {lang === "hi" ? "(सरल खुदरा पर्ची)" : "(Simple Bill)"}
                    </span>
                  </button>
                </div>

                {/* Direct WhatsApp Send Button on Sale Screen */}
                <button
                  type="button"
                  data-testid="transaction-submit-whatsapp-btn"
                  onClick={() => handleInitiateSaveWithMode("whatsapp")}
                  disabled={lines.length === 0 || hasOversell || isBillBlocked || Boolean(alterationLoadError) || (alteringInvoiceNo ? !alterationReason.trim() : false)}
                  className={`w-full min-h-[38px] ${
                    isBillBlocked
                      ? "bg-slate-400 cursor-not-allowed opacity-60"
                      : "bg-emerald-600 hover:bg-emerald-700"
                  } disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-xs rounded-xl shadow-sm flex items-center justify-center gap-2 transition-all hover:scale-[1.01] active:scale-[0.99] cursor-pointer`}
                  title={lang === "hi" ? "बिल सहेजें और सीधे WhatsApp पर PDF भेजें" : "Save bill and send PDF on WhatsApp"}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91C2.13 13.66 2.59 15.36 3.45 16.86L2.05 22L7.3 20.62C8.75 21.41 10.38 21.83 12.04 21.83C17.5 21.83 21.95 17.38 21.95 11.92C21.95 9.27 20.92 6.78 19.05 4.91C17.18 3.03 14.69 2 12.04 2ZM12.05 3.67C14.25 3.67 16.31 4.53 17.87 6.09C19.42 7.65 20.28 9.72 20.28 11.92C20.28 16.46 16.58 20.15 12.04 20.15C10.56 20.15 9.11 19.76 7.85 19L7.55 18.83L4.43 19.65L5.26 16.61L5.06 16.29C4.24 14.99 3.81 13.47 3.81 11.91C3.81 7.37 7.5 3.67 12.05 3.67ZM8.53 7.33C8.37 7.33 8.1 7.39 7.87 7.64C7.65 7.89 7 8.5 7 9.73C7 10.97 7.9 12.16 8.03 12.33C8.15 12.49 9.8 15.06 12.33 16.15C14.44 17.06 14.86 16.88 15.32 16.84C15.78 16.8 16.81 16.23 17.02 15.63C17.23 15.03 17.23 14.52 17.17 14.41C17.11 14.31 16.95 14.25 16.71 14.13C16.47 14.01 15.28 13.42 15.05 13.34C14.83 13.26 14.67 13.22 14.51 13.46C14.34 13.71 13.87 14.26 13.73 14.42C13.59 14.59 13.44 14.61 13.2 14.49C12.96 14.37 11.98 14.05 10.82 13.01C9.91 12.21 9.3 11.22 9.14 10.94C8.98 10.66 9.12 10.51 9.24 10.39C9.35 10.28 9.49 10.1 9.61 9.96C9.73 9.82 9.77 9.72 9.85 9.56C9.93 9.39 9.89 9.25 9.83 9.13C9.77 9.01 9.29 7.84 9.09 7.36C8.9 6.89 8.7 6.95 8.53 7.33Z" />
                  </svg>
                  <span>{lang === "hi" ? "सेव करें और WhatsApp पर भेजें" : "Save & Send on WhatsApp"}</span>
                </button>

                <div className="flex items-center justify-between text-[10px] text-muted font-medium px-1">
                  <span>
                    {lang === "hi" ? "शॉर्टकट:" : "Shortcut:"} <span className="font-mono font-bold">Ctrl + Enter</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => handleInitiateSaveWithMode("none")}
                    disabled={lines.length === 0 || hasOversell || isBillBlocked || Boolean(alterationLoadError) || (alteringInvoiceNo ? !alterationReason.trim() : false)}
                    className="text-forest hover:underline font-bold disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {alteringInvoiceNo
                      ? (lang === "hi" ? "सिर्फ संशोधन सहेजें (बिना प्रिंट)" : "Save Alteration Only")
                      : (lang === "hi" ? "सिर्फ सेव करें (बिना प्रिंट)" : "Save Only")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-1">
                <button
                  type="submit"
                  data-testid="transaction-submit-btn"
                  disabled={
                    lines.length === 0 ||
                    hasOversell ||
                    isBillBlocked ||
                    Boolean(alterationLoadError) ||
                    (!isSale && (!partyId || partyId === "1" || selectedParty?.name?.toLowerCase().includes("walk-in"))) ||
                    (alteringInvoiceNo ? !alterationReason.trim() : false)
                  }
                  title={
                    !isSale && (!partyId || partyId === "1")
                      ? "पहले सप्लायर चुनो"
                      : undefined
                  }
                  className={`w-full min-h-[48px] ${
                    alteringInvoiceNo ? "bg-amber-600 hover:bg-amber-700" : "bg-blue-600 hover:bg-blue-700"
                  } disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-base rounded-xl shadow-md flex items-center justify-center gap-2.5 transition-all hover:scale-[1.01]`}
                >
                  <Printer size={20} className="flex-shrink-0" />
                  <span>
                    {alteringInvoiceNo
                      ? (lang === "hi" ? "खरीद बिल संशोधन सहेजें" : "Save Purchase Alteration")
                      : (lang === "hi" ? "माल दर्ज करो और पर्ची बनाओ" : "Record Purchase & Save")}
                  </span>
                </button>
                <p className="text-[10px] text-muted text-center font-medium">
                  शॉर्टकट: <span className="font-mono font-bold">Ctrl + Enter</span> से तुरंत सुरक्षित करें
                </p>

              </div>
            )}
          </div>
        </div>
      </form>

      {/* Confirmation Modal */}
      {isConfirmModalOpen &&
        createPortal(
          <div
            data-testid="transaction-confirm-modal"
            data-scroll="true"
            className="fixed inset-0 z-[9999] bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto no-print"
          >
            <div className="bg-surface rounded-panel p-5 w-full max-w-sm shadow-2xl border border-border space-y-3.5">
              <div className="flex justify-between items-center pb-2 border-b border-border">
                <h3 className="font-serif text-base font-bold text-ink">
                  {t.salePurchase.confirmDialogTitle}
                </h3>
                <button
                  type="button"
                  onClick={() => setIsConfirmModalOpen(false)}
                  className="p-1 text-muted hover:text-ink rounded"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="space-y-1.5 text-xs text-ink/80 bg-paper p-3 rounded-xl border border-border">
                <div className="flex justify-between">
                  <span className="text-muted">{t.salePurchase.confirmParty}:</span>
                  <span className="font-bold text-ink">{selectedParty?.name || "-"}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">{lang === "hi" ? "कुल सामान:" : "Total Items:"}</span>
                  <span className="font-bold font-mono">{lines.length}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">{t.common.paymentMode}:</span>
                  <span className="font-bold">{paymentMode.toUpperCase()}</span>
                </div>
                <div className="flex justify-between text-sm font-bold text-ink pt-1 border-t border-border">
                  <span>{t.salePurchase.confirmTotal}:</span>
                  <span className="text-forest font-mono">{formatCurrency(Math.round(grandTotalRupees * 100))}</span>
                </div>
              </div>

              {isSale ? (
                <div className="space-y-2 pt-1 border-t border-border">
                  <div className="text-[11px] font-bold text-muted uppercase tracking-wider text-center">
                    {lang === "hi" ? "प्रिंट का प्रकार चुनें" : "Select Print Option"}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      autoFocus={pendingTaxMode === "with_tax"}
                      data-testid="confirm-save-with-tax"
                      onClick={() => handleFinalConfirmSave("with_tax")}
                      className={`p-2.5 rounded-xl text-xs font-bold flex flex-col items-center justify-center gap-1 shadow-sm transition-all hover:scale-[1.02] ${
                        pendingTaxMode === "with_tax"
                          ? "bg-emerald-700 text-white ring-2 ring-emerald-400"
                          : "bg-emerald-800 text-white"
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <Printer size={15} />
                        <span>{lang === "hi" ? "टैक्स सहित प्रिंट" : "Print With GST"}</span>
                      </div>
                      <span className="text-[10px] font-normal opacity-90">(GST Tax Invoice)</span>
                    </button>
                    <button
                      type="button"
                      data-testid="confirm-save-without-tax"
                      onClick={() => handleFinalConfirmSave("without_tax")}
                      className={`p-2.5 rounded-xl text-xs font-bold flex flex-col items-center justify-center gap-1 shadow-sm transition-all hover:scale-[1.02] ${
                        pendingTaxMode === "without_tax"
                          ? "bg-amber-700 text-white ring-2 ring-amber-400"
                          : "bg-amber-800 text-white"
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <Printer size={15} />
                        <span>{lang === "hi" ? "बिना टैक्स प्रिंट" : "Print Without GST"}</span>
                      </div>
                      <span className="text-[10px] font-normal opacity-90">
                        {lang === "hi" ? "(सरल खुदरा पर्ची)" : "(Simple Bill)"}
                      </span>
                    </button>
                  </div>
                  <button
                    type="button"
                    data-testid="confirm-save-whatsapp"
                    onClick={() => handleFinalConfirmSave("whatsapp")}
                    className={`w-full py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm transition-all hover:scale-[1.01] cursor-pointer ${
                      pendingTaxMode === "whatsapp"
                        ? "bg-emerald-600 text-white ring-2 ring-emerald-400"
                        : "bg-emerald-600/90 hover:bg-emerald-600 text-white"
                    }`}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91C2.13 13.66 2.59 15.36 3.45 16.86L2.05 22L7.3 20.62C8.75 21.41 10.38 21.83 12.04 21.83C17.5 21.83 21.95 17.38 21.95 11.92C21.95 9.27 20.92 6.78 19.05 4.91C17.18 3.03 14.69 2 12.04 2ZM12.05 3.67C14.25 3.67 16.31 4.53 17.87 6.09C19.42 7.65 20.28 9.72 20.28 11.92C20.28 16.46 16.58 20.15 12.04 20.15C10.56 20.15 9.11 19.76 7.85 19L7.55 18.83L4.43 19.65L5.26 16.61L5.06 16.29C4.24 14.99 3.81 13.47 3.81 11.91C3.81 7.37 7.5 3.67 12.05 3.67ZM8.53 7.33C8.37 7.33 8.1 7.39 7.87 7.64C7.65 7.89 7 8.5 7 9.73C7 10.97 7.9 12.16 8.03 12.33C8.15 12.49 9.8 15.06 12.33 16.15C14.44 17.06 14.86 16.88 15.32 16.84C15.78 16.8 16.81 16.23 17.02 15.63C17.23 15.03 17.23 14.52 17.17 14.41C17.11 14.31 16.95 14.25 16.71 14.13C16.47 14.01 15.28 13.42 15.05 13.34C14.83 13.26 14.67 13.22 14.51 13.46C14.34 13.71 13.87 14.26 13.73 14.42C13.59 14.59 13.44 14.61 13.2 14.49C12.96 14.37 11.98 14.05 10.82 13.01C9.91 12.21 9.3 11.22 9.14 10.94C8.98 10.66 9.12 10.51 9.24 10.39C9.35 10.28 9.49 10.1 9.61 9.96C9.73 9.82 9.77 9.72 9.85 9.56C9.93 9.39 9.89 9.25 9.83 9.13C9.77 9.01 9.29 7.84 9.09 7.36C8.9 6.89 8.7 6.95 8.53 7.33Z" />
                    </svg>
                    <span>{lang === "hi" ? "सेव करें और WhatsApp पर भेजें" : "Save & Send on WhatsApp"}</span>
                  </button>
                  <div className="flex items-center justify-between pt-1 border-t border-border/60">
                    <button
                      type="button"
                      onClick={() => setIsConfirmModalOpen(false)}
                      className="btn-secondary py-1.5 px-3 text-xs font-bold"
                    >
                      {t.common.cancel}
                    </button>
                    <button
                      type="button"
                      data-testid="confirm-save-only"
                      onClick={() => handleFinalConfirmSave("none")}
                      className="text-xs text-forest hover:underline font-bold px-2 py-1"
                    >
                      {lang === "hi" ? "सिर्फ सुरक्षित करें (बिना प्रिंट)" : "Save Only"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setIsConfirmModalOpen(false)}
                    className="btn-secondary flex-1 py-2 text-xs font-bold"
                  >
                    {t.common.cancel}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleFinalConfirmSave("none")}
                    className="btn-primary flex-1 py-2 text-xs font-bold"
                  >
                    {t.common.save}
                  </button>
                </div>
              )}
            </div>
          </div>,
          document.body
        )}

      {/* Add New Party Modal */}
      <AddPartyModal
        isOpen={isPartyModalOpen}
        defaultType={pType}
        onClose={() => {
          setIsPartyModalOpen(false);
          setTimeout(() => document.getElementById(`${type}-party-trigger`)?.focus(), 60);
        }}
        onSuccess={(newPartyId: number) => {
          loadAllData();
          setPartyId(newPartyId.toString());
          setIsPartyModalOpen(false);
          setTimeout(() => {
            if (isSale) {
              document.getElementById(`${type}-row-item-0`)?.focus();
            } else {
              document.getElementById("purchase-supplier-inv")?.focus();
            }
          }, 80);
        }}
        t={t}
      />

      {/* Add New Item Modal (F2 shortcut, button, or inline Create & Add) */}
      <AddItemModal
        isOpen={isItemModalOpen}
        initialName={itemModalInitialName}
        defaultGodownId={parseInt(godownId) || 1}
        onClose={() => {
          const fallbackRow = itemModalTargetRow ?? 0;
          setIsItemModalOpen(false);
          setItemModalInitialName("");
          setItemModalTargetRow(null);
          setTimeout(() => document.getElementById(`${type}-row-item-${fallbackRow}`)?.focus(), 60);
        }}
        onSuccess={async (newItemId: number) => {
          let targetRowIdx = itemModalTargetRow;
          try {
            const freshItems = await invoke<Item[]>("get_items_cmd");
            setItems(freshItems);
            if (targetRowIdx !== null && targetRowIdx < lines.length) {
              updateLine(targetRowIdx, "itemId", newItemId.toString(), freshItems);
            } else {
              const emptyIdx = lines.findIndex((l) => !l.itemId);
              if (emptyIdx !== -1) {
                targetRowIdx = emptyIdx;
                updateLine(emptyIdx, "itemId", newItemId.toString(), freshItems);
              } else {
                targetRowIdx = lines.length;
                addLine(newItemId.toString());
              }
            }
          } catch (e) {
            console.error("Error refreshing items after add:", e);
            targetRowIdx = lines.length;
            addLine(newItemId.toString());
          }
          const finalRow = targetRowIdx ?? 0;
          setIsItemModalOpen(false);
          setItemModalInitialName("");
          setItemModalTargetRow(null);
          setTimeout(() => {
            const qtyEl = formRef.current?.querySelector(`[data-row-qty="${finalRow}"]`) as HTMLInputElement | null;
            qtyEl?.focus();
            qtyEl?.select();
          }, 90);
        }}
        t={t}
        lang={lang}
      />

      {/* WhatsApp Purchase Bill Import Modal */}
      {showPurchaseImport && (
        <PurchasePdfImportModal
          isOpen={showPurchaseImport}
          onClose={() => setShowPurchaseImport(false)}
          onApplyToForm={handleApplyExtractedData}
          existingParties={parties}
          existingItems={items}
          onQuickAddParty={(name, gstin) => {
            setImportedMissingParty({ name, gstin });
            setShowPurchaseImport(false);
            setIsPartyModalOpen(true);
          }}
          onQuickAddItem={() => {
            setShowPurchaseImport(false);
            setIsItemModalOpen(true);
          }}
          lang={lang}
        />
      )}
    </div>
  );
}

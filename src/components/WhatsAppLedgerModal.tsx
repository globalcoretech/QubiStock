import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { PartyStatement } from "../types";
import { X, Check, AlertCircle, FolderOpen } from "./icons";
import {
  cleanPhoneNumber,
  isValidIndianWhatsAppPhone,
  generateUdhaarReminderMessage,
  openWhatsAppChat,
  copyFileToClipboard,
  openFileInExplorer,
  ExportPdfResult,
} from "../utils/whatsappService";
import {
  exportPartyLedgerPdf,
  generateLedgerStatementPdfBytes,
  buildLedgerPdfFilenameBase,
} from "../utils/ledgerPdf";
import { formatCurrency } from "../utils/formatters";

export interface WhatsAppLedgerModalProps {
  isOpen: boolean;
  onClose: () => void;
  partyId: number | null;
  partyName: string;
  partyPhone?: string | null;
  balancePaise: number;
  overdueDays?: number;
  shopName?: string;
  shopPhone?: string;
  shopAddress?: string;
  upiId?: string | null;
  lang?: "hi" | "en";
  initialStatement?: PartyStatement | null;
}

export const WhatsAppLedgerModal: React.FC<WhatsAppLedgerModalProps> = ({
  isOpen,
  onClose,
  partyId,
  partyName,
  partyPhone = "",
  balancePaise,
  overdueDays,
  shopName = "कृषि केंद्र",
  shopPhone,
  shopAddress,
  upiId,
  lang = "hi",
  initialStatement = null,
}) => {
  const [phone, setPhone] = useState(partyPhone || "");
  const [message, setMessage] = useState("");
  const [statement, setStatement] = useState<PartyStatement | null>(initialStatement);
  const [isExporting, setIsExporting] = useState(false);
  const [pdfResult, setPdfResult] = useState<ExportPdfResult | null>(null);
  const [copiedPdf, setCopiedPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDispatched, setIsDispatched] = useState(false);

  const phoneInputRef = useRef<HTMLInputElement | null>(null);
  const sendPdfBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setPhone(partyPhone || "");
    setError(null);
    setIsDispatched(false);
    setCopiedPdf(false);
    setPdfResult(null);

    setMessage(
      generateUdhaarReminderMessage({
        partyName,
        balancePaise,
        overdueDays,
        shopName,
        upiId,
        lang,
      })
    );

    const prepareStatementAndPdf = async () => {
      if (!partyId) return;
      setIsExporting(true);
      try {
        const stmt =
          initialStatement ||
          (await invoke<PartyStatement>("get_party_statement_cmd", { partyId }));
        if (!active) return;
        setStatement(stmt);
        if (!partyPhone && stmt?.phone) {
          setPhone(stmt.phone);
        }

        const res = await exportPartyLedgerPdf({
          statement: stmt,
          shopName,
          shopPhone,
          shopAddress,
          upiId,
          lang,
        });
        if (!active) return;
        setPdfResult(res);
        if (res.success && res.pdf_path) {
          const ok = await copyFileToClipboard(res.pdf_path);
          if (active) setCopiedPdf(ok);
        }
      } catch (err: any) {
        if (active) {
          console.error("Ledger PDF prepare error:", err);
          setError(typeof err === "string" ? err : err?.message || "Failed to generate Ledger PDF");
        }
      } finally {
        if (active) {
          setIsExporting(false);
        }
      }
    };

    prepareStatementAndPdf();
    return () => {
      active = false;
    };
  }, [isOpen, partyId, partyName, partyPhone, balancePaise, overdueDays, shopName, shopPhone, shopAddress, upiId, lang, initialStatement]);

  useEffect(() => {
    if (!isOpen || isExporting) return;
    const t = setTimeout(() => {
      const currentPhone = phoneInputRef.current?.value ?? phone;
      if (isValidIndianWhatsAppPhone(currentPhone)) {
        sendPdfBtnRef.current?.focus();
      } else {
        phoneInputRef.current?.focus();
      }
    }, 20);
    return () => clearTimeout(t);
  }, [isOpen, isExporting]);

  const validatePhoneOrSetError = (): string | null => {
    if (!isValidIndianWhatsAppPhone(phone)) {
      setError(
        lang === "hi"
          ? `${partyName} का मान्य 10-अंकों का मोबाइल नंबर दर्ज करें।`
          : `Please enter a valid 10-digit mobile number for ${partyName}.`
      );
      phoneInputRef.current?.focus();
      return null;
    }
    setError(null);
    return cleanPhoneNumber(phone);
  };

  const handleSendWithPdf = async () => {
    if (isExporting) return;
    const cleaned = validatePhoneOrSetError();
    if (!cleaned) return;

    let copied = copiedPdf;
    if (pdfResult?.pdf_path) {
      copied = await copyFileToClipboard(pdfResult.pdf_path);
      setCopiedPdf(copied);
    }
    await openWhatsAppChat(cleaned, message);
    if (copied) {
      setIsDispatched(true);
    } else if (pdfResult?.pdf_path) {
      await openFileInExplorer(pdfResult.pdf_path);
    }
  };

  const handleSendTextOnly = async () => {
    const cleaned = validatePhoneOrSetError();
    if (!cleaned) return;
    await openWhatsAppChat(cleaned, message);
    onClose();
  };

  const handleDownloadOrOpenPdf = async () => {
    if (isExporting || !statement) return;
    if (pdfResult?.pdf_path && typeof window !== "undefined" && (window as any).__TAURI_INTERNALS__) {
      await openFileInExplorer(pdfResult.pdf_path);
      return;
    }
    const bytes = await generateLedgerStatementPdfBytes({
      statement,
      shopName,
      shopPhone,
      shopAddress,
      upiId,
      lang,
    });
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${buildLedgerPdfFilenameBase(statement.party_name)}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName || "";
      const isTextArea = tag === "TEXTAREA";
      const isInputOrTextarea = tag === "INPUT" || isTextArea;

      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }

      if (e.ctrlKey && e.key === "Enter") {
        e.preventDefault();
        handleSendWithPdf();
        return;
      }

      if (e.key === "Enter" && !isTextArea) {
        if (tag === "BUTTON" && target !== sendPdfBtnRef.current) {
          return;
        }
        e.preventDefault();
        handleSendWithPdf();
        return;
      }

      if (!isInputOrTextarea && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (e.key === "1") {
          e.preventDefault();
          handleSendWithPdf();
        } else if (e.key === "2") {
          e.preventDefault();
          handleSendTextOnly();
        } else if (e.key === "3") {
          e.preventDefault();
          handleDownloadOrOpenPdf();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  if (!isOpen) return null;

  return (
    <div
      data-testid="whatsapp-ledger-modal"
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/55 backdrop-blur-xs p-4 select-none"
    >
      <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden border border-slate-200 text-slate-900">
        {/* Header */}
        <div className="px-5 py-3.5 bg-emerald-800 text-white flex items-center justify-between">
          <div>
            <h3 className="font-serif font-bold text-base text-white">
              {lang === "hi" ? "WhatsApp उधारी व खाता PDF भेजें" : "Send WhatsApp Udhaar & Ledger PDF"}
            </h3>
            <p className="text-xs text-emerald-100 mt-0.5">
              {partyName} • {lang === "hi" ? "बाकी" : "Balance"}: <b className="text-white">{formatCurrency(balancePaise)}</b>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-emerald-100 hover:bg-white/10 hover:text-white cursor-pointer"
            title="Esc"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-5 space-y-3.5 text-xs">
          {/* Single Clean PDF Status Pill */}
          <div
            data-testid="ledger-pdf-status-banner"
            className={`px-3 py-2 rounded-xl border flex items-center justify-between gap-2 ${
              isExporting
                ? "bg-slate-50 border-slate-200 text-slate-600"
                : copiedPdf
                ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                : "bg-amber-50 border-amber-200 text-amber-800"
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {copiedPdf ? <Check size={14} className="text-emerald-600 flex-shrink-0" /> : <AlertCircle size={14} className="flex-shrink-0" />}
              <span className="font-semibold truncate">
                {isExporting
                  ? (lang === "hi" ? "खाता PDF तैयार हो रहा है..." : "Preparing Ledger Statement PDF...")
                  : copiedPdf
                  ? (lang === "hi"
                      ? `${isDispatched ? "✓ " : ""}लेज़र PDF कॉपी हो गया! WhatsApp में Ctrl+V दबाकर भेजें।`
                      : `${isDispatched ? "✓ " : ""}Ledger PDF copied! Press Ctrl+V in WhatsApp to attach.`)
                  : (lang === "hi" ? "PDF तैयार है (फ़ोल्डर से संलग्न करें)" : "PDF ready (open folder to attach)")}
              </span>
            </div>
            {pdfResult?.filename && (
              <span className="font-mono text-[10px] text-slate-500 truncate max-w-[140px]">
                {pdfResult.filename}
              </span>
            )}
          </div>

          {error && (
            <div className="px-3 py-2 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 font-semibold">
              {error}
            </div>
          )}

          {/* Phone Input */}
          <div>
            <label className="block font-bold text-slate-700 mb-1">
              {lang === "hi" ? "ग्राहक का WhatsApp नंबर (10 अंक) *" : "Customer WhatsApp Number (10 digits) *"}
            </label>
            <input
              ref={phoneInputRef}
              type="tel"
              data-testid="ledger-modal-phone-input"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="9876543210"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-sm focus:outline-none focus:border-emerald-600 focus:ring-1 focus:ring-emerald-600"
            />
          </div>

          {/* Message Preview */}
          <div>
            <label className="block font-bold text-slate-700 mb-1">
              {lang === "hi" ? "अनुस्मारक संदेश (Message)" : "Reminder Message"}
            </label>
            <textarea
              rows={5}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs focus:outline-none focus:border-emerald-600 focus:ring-1 focus:ring-emerald-600"
            />
          </div>

          {/* Action Buttons with Shortcut Badges */}
          <div className="space-y-2 pt-1">
            <button
              ref={sendPdfBtnRef}
              type="button"
              data-testid="ledger-send-pdf-whatsapp-btn"
              disabled={isExporting}
              onClick={handleSendWithPdf}
              className="w-full py-2.5 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-bold text-sm shadow-sm cursor-pointer transition-colors flex items-center justify-center gap-2 focus:outline-none focus:ring-2 focus:ring-emerald-400"
            >
              <span>
                {lang === "hi"
                  ? "📲 रिमाइंडर भेजें + लेज़र PDF कॉपी करें"
                  : "📲 Send Reminder + Copy Ledger PDF"}
              </span>
              <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-emerald-900/60 text-emerald-100 border border-emerald-500/40">
                Enter / 1
              </span>
            </button>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                data-testid="ledger-send-text-only-btn"
                onClick={handleSendTextOnly}
                className="py-2 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <span>{lang === "hi" ? "केवल टेक्स्ट भेजें" : "Text Reminder Only"}</span>
                <span className="text-[10px] font-mono font-bold px-1 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-600">
                  2
                </span>
              </button>

              <button
                type="button"
                data-testid="ledger-open-pdf-btn"
                disabled={isExporting || !statement}
                onClick={handleDownloadOrOpenPdf}
                className="py-2 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-800 font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <FolderOpen size={14} />
                <span>{lang === "hi" ? "PDF खोलें / डाउनलोड" : "Download / Open PDF"}</span>
                <span className="text-[10px] font-mono font-bold px-1 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-600">
                  3
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

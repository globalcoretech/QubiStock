import React, { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { LicenseStatus } from "../types";
import { Language } from "../i18n";
import { ShieldCheck, X, Check, AlertTriangle, Database } from "./icons";

interface ActivationModalProps {
  isOpen: boolean;
  onClose: () => void;
  licenseStatus: LicenseStatus | null;
  shopName?: string;
  lang?: Language;
  blocking?: boolean;
  onActivated: (nextStatus: LicenseStatus) => void;
  onOpenBackup?: () => void;
}

export const ActivationModal: React.FC<ActivationModalProps> = ({
  isOpen,
  onClose,
  licenseStatus,
  shopName = "",
  lang = "en",
  blocking = false,
  onActivated,
  onOpenBackup,
}) => {
  const [tokenInput, setTokenInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<{ msg: string; isError: boolean } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setFeedback(null);
    setCopied(false);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !blocking) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, blocking, onClose]);

  if (!isOpen) return null;

  const machineCode = licenseStatus?.machine_code || "QS-XXXX-XXXX-XXXX";
  const status = licenseStatus?.status || "trial";

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(machineCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setFeedback({
        msg: lang === "hi" ? "कॉपी नहीं हो सका, कृपया मैन्युअल चुनें।" : "Could not copy automatically. Please select and copy.",
        isError: true,
      });
    }
  };

  const handleSendWhatsApp = async () => {
    const msg = `Hello QubiStock Team,\nPlease issue a license key for:\nShop: ${shopName || "My Shop"}\nMachine Request Code: ${machineCode}`;
    const url = `https://wa.me/?text=${encodeURIComponent(msg)}`;
    try {
      await invoke("open_external_url_cmd", { url });
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = tokenInput.trim();
    if (!trimmed) {
      setFeedback({
        msg: lang === "hi" ? "कृपया QSL1... लाइसेंस कुंजी पेस्ट करें।" : "Please paste your QSL1... License Key.",
        isError: true,
      });
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      const nextStatus = await invoke<LicenseStatus>("activate_license_cmd", {
        token: trimmed,
      });
      setFeedback({
        msg:
          lang === "hi"
            ? `लाइसेंस सफलतापूर्वक सक्रिय हुआ! (${nextStatus.shop_name || "Active"})`
            : `License activated successfully! (${nextStatus.shop_name || "Active"})`,
        isError: false,
      });
      setTokenInput("");
      onActivated(nextStatus);
    } catch (err: any) {
      setFeedback({
        msg: typeof err === "string" ? err : err?.message || String(err),
        isError: true,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="activation-modal"
      className="fixed inset-0 z-[9995] bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4 select-none"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-lg w-full overflow-hidden">
        {/* Header with crisp text-white */}
        <div className="bg-gradient-to-r from-emerald-900 via-emerald-800 to-teal-800 px-5 py-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/15 border border-white/25 flex items-center justify-center flex-shrink-0 text-white">
              <ShieldCheck size={22} />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-white leading-tight truncate">
                {lang === "hi" ? "QubiStock लाइसेंस सक्रियण" : "QubiStock License Activation"}
              </h2>
              <p className="text-xs text-emerald-100/90 truncate">
                {status === "trial_expired"
                  ? lang === "hi"
                    ? "निःशुल्क ट्रायल समाप्त हो गया है — जारी रखने के लिए सक्रिय करें"
                    : "Free trial ended — activate a license key to continue billing"
                  : status === "expired"
                  ? lang === "hi"
                    ? "सदस्यता समाप्त — नवीनीकरण कुंजी दर्ज करें"
                    : "Subscription expired — enter renewal key"
                  : status === "clock_tampered"
                  ? lang === "hi"
                    ? "सिस्टम घड़ी पीछे की गई है — सही तारीख सेट करें या लाइसेंस सक्रिय करें"
                    : "System clock rollback detected — restore date or activate license"
                  : lang === "hi"
                  ? "ऑफ़लाइन हार्डवेयर-लॉक्ड लाइसेंस"
                  : "Offline Hardware-Locked License"}
              </p>
            </div>
          </div>
          {!blocking && (
            <button
              type="button"
              data-testid="activation-close-btn"
              onClick={onClose}
              className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
              title="Close (Esc)"
            >
              <X size={16} />
            </button>
          )}
        </div>

        <div className="p-5 space-y-4 text-slate-900">
          {licenseStatus?.message && blocking && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-semibold flex items-start gap-2">
              <AlertTriangle size={16} className="text-amber-600 flex-shrink-0 mt-0.5" />
              <span>{licenseStatus.message}</span>
            </div>
          )}

          {/* Step 1: Request Code */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                {lang === "hi" ? "1. आपका मशीन अनुरोध कोड (Request Code)" : "1. Your Machine Request Code"}
              </span>
              {licenseStatus?.status === "trial" && (
                <span className="text-[11px] font-bold text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-full">
                  Trial: {licenseStatus.trial_days_remaining}d / {licenseStatus.trial_invoices_remaining} bills left
                </span>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 bg-white border border-slate-300 rounded-lg px-3 py-2">
              <code
                data-testid="machine-request-code"
                className="font-mono text-sm sm:text-base font-black tracking-wider text-slate-900 select-all"
              >
                {machineCode}
              </code>
              <button
                type="button"
                data-testid="copy-request-code-btn"
                onClick={handleCopyCode}
                className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 border border-slate-300 text-xs font-bold text-slate-800 flex items-center gap-1 cursor-pointer"
              >
                {copied ? <Check size={13} className="text-emerald-700" /> : null}
                <span>{copied ? (lang === "hi" ? "कॉपी हुआ!" : "Copied!") : lang === "hi" ? "कॉपी करें" : "Copy Request Code"}</span>
              </button>
            </div>

            <button
              type="button"
              data-testid="whatsapp-request-code-btn"
              onClick={handleSendWhatsApp}
              className="w-full py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <span>
                {lang === "hi"
                  ? "WhatsApp पर अनुरोध कोड भेजें (Send on WhatsApp)"
                  : "Send Request Code on WhatsApp"}
              </span>
            </button>
          </div>

          {/* Step 2: Paste QSL1... License Key */}
          <form onSubmit={handleActivate} className="space-y-2.5">
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600">
              {lang === "hi" ? "2. QSL1 लाइसेंस कुंजी पेस्ट करें (Paste License Key)" : "2. Paste QSL1... License Key"}
            </label>
            <textarea
              data-testid="license-key-input"
              rows={3}
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="QSL1.eyJ2IjoxLC..."
              className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono text-xs bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />

            {feedback && (
              <div
                data-testid="activation-feedback"
                className={`p-2.5 rounded-xl border text-xs font-semibold flex items-start gap-2 ${
                  feedback.isError
                    ? "bg-rose-50 border-rose-300 text-rose-900"
                    : "bg-emerald-50 border-emerald-300 text-emerald-900"
                }`}
              >
                {feedback.isError ? (
                  <AlertTriangle size={15} className="text-rose-600 flex-shrink-0 mt-0.5" />
                ) : (
                  <Check size={15} className="text-emerald-600 flex-shrink-0 mt-0.5" />
                )}
                <span>{feedback.msg}</span>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-1">
              {blocking && onOpenBackup ? (
                <button
                  type="button"
                  data-testid="activation-backup-btn"
                  onClick={onOpenBackup}
                  className="px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-slate-700 flex items-center gap-1.5 cursor-pointer"
                >
                  <Database size={14} />
                  <span>{lang === "hi" ? "बैकअप / रीस्टोर" : "Backup / Restore"}</span>
                </button>
              ) : (
                <span />
              )}

              <button
                type="submit"
                data-testid="activate-license-submit-btn"
                disabled={submitting}
                className="px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-bold shadow-sm cursor-pointer"
              >
                {submitting
                  ? lang === "hi"
                    ? "सत्यापित हो रहा है..."
                    : "Activating..."
                  : lang === "hi"
                  ? "लाइसेंस सक्रिय करें (Activate License)"
                  : "Activate License"}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};

import React, { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ProFeatureId } from "../types";
import { Language } from "../i18n";
import { Sparkles, X, Check } from "./icons";

interface ProFeatureInfo {
  titleEn: string;
  titleHi: string;
  subtitleEn: string;
  subtitleHi: string;
  benefitsEn: string[];
  benefitsHi: string[];
}

export const PRO_FEATURE_CATALOG: Record<ProFeatureId, ProFeatureInfo> = {
  mobile_live_sync: {
    titleEn: "Mobile Live Sync",
    titleHi: "मोबाइल लाइव सिंक (Mobile Live Sync)",
    subtitleEn: "Monitor daily sales, stock alerts, and udhaar collections from your phone.",
    subtitleHi: "अपने फ़ोन से रोज़ाना बिक्री, स्टॉक अलर्ट और उधार वसूली लाइव देखें।",
    benefitsEn: [
      "Real-time stock & cash summary on owner mobile",
      "Instant low-stock & expiry alerts anywhere",
      "Zero manual export — encrypted LAN/Cloud relay",
    ],
    benefitsHi: [
      "मालिक के फ़ोन पर रियल-टाइम स्टॉक व कैश रिपोर्ट",
      "कम स्टॉक और एक्सपायरी अलर्ट कहीं भी देखें",
      "पूरी तरह एन्क्रिप्टेड और सुरक्षित सिंक",
    ],
  },
  google_drive_backup: {
    titleEn: "Auto Google Drive Cloud Backup",
    titleHi: "ऑटो Google Drive क्लाउड बैकअप",
    subtitleEn: "Never lose accounts even if your shop PC hard disk crashes.",
    subtitleHi: "कंप्यूटर खराब होने पर भी आपका सारा हिसाब 100% सुरक्षित रहे।",
    benefitsEn: [
      "Scheduled daily encrypted SQLite backups to your Google Drive",
      "1-Click disaster recovery on any new Windows PC",
      "30-day versioned cloud backup history",
    ],
    benefitsHi: [
      "रोज़ाना ऑटोमैटिक एन्क्रिप्टेड बैकअप आपके Google Drive पर",
      "नए कंप्यूटर पर 1-क्लिक में पूरा डेटा रीस्टोर करें",
      "30 दिनों का सुरक्षित बैकअप इतिहास",
    ],
  },
  gstr_json_export: {
    titleEn: "1-Click GSTR-1 / GSTR-3B JSON",
    titleHi: "1-क्लिक GSTR-1 / GSTR-3B JSON",
    subtitleEn: "Generate CA-ready GST portal JSON files in seconds.",
    subtitleHi: "सीधे GST पोर्टल या CA को भेजने के लिए 1 सेकंड में JSON फाइल बनाएं।",
    benefitsEn: [
      "Zero manual Excel entry for B2B, B2C, HSN & Credit/Debit Notes",
      "Instant validation against GSTIN & state codes",
      "Save CA filing time every month",
    ],
    benefitsHi: [
      "B2B, B2C, HSN और क्रेडिट/डेबिट नोट का ऑटो JSON",
      "GSTIN और राज्य कोड की स्वतः जाँच",
      "हर महीने CA रिटर्न फाइलिंग का समय बचाएं",
    ],
  },
  bulk_whatsapp_broadcast: {
    titleEn: "Bulk WhatsApp Broadcast",
    titleHi: "बल्क व्हाट्सऐप ब्रॉडकास्ट",
    subtitleEn: "Send seasonal seed/fertilizer offers and udhaar reminders to 100+ farmers at once.",
    subtitleHi: "एक साथ 100+ किसानों को नए खाद-बीज ऑफ़र और उधार रिमाइंडर भेजें।",
    benefitsEn: [
      "Segment customers by village, crop season, or pending balance",
      "Personalized Hindi & English templates with shop UPI ID",
      "Safe rate-limited dispatch queue",
    ],
    benefitsHi: [
      "गाँव, सीज़न या बकाया राशि के हिसाब से ग्राहक चुनें",
      "हिंदी व अंग्रेज़ी में दुकान के नाम व UPI के साथ संदेश",
      "सुरक्षित और तेज़ डिस्पैच",
    ],
  },
};

interface ProFeatureModalProps {
  isOpen: boolean;
  featureId: ProFeatureId | null;
  onClose: () => void;
  machineCode?: string;
  shopName?: string;
  lang?: Language;
}

export const ProFeatureModal: React.FC<ProFeatureModalProps> = ({
  isOpen,
  featureId,
  onClose,
  machineCode = "QS-XXXX-XXXX-XXXX",
  shopName = "",
  lang = "en",
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isOpen, onClose]);

  if (!isOpen || !featureId) return null;

  const info = PRO_FEATURE_CATALOG[featureId];
  const featureTitle = lang === "hi" ? info.titleHi : info.titleEn;
  const benefits = lang === "hi" ? info.benefitsHi : info.benefitsEn;

  const handleUnlockWhatsApp = async () => {
    const msg = `Hello QubiStock Team,\nI want to unlock Pro / AMC feature: ${info.titleEn}\nShop: ${shopName || "My Shop"}\nMachine Request Code: ${machineCode}`;
    const url = `https://wa.me/?text=${encodeURIComponent(msg)}`;
    try {
      await invoke("open_external_url_cmd", { url });
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <div
      data-testid="pro-feature-modal"
      className="fixed inset-0 z-[9995] bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4 select-none"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full overflow-hidden">
        {/* Crisp text-white Header */}
        <div className="bg-gradient-to-r from-emerald-900 via-teal-800 to-emerald-800 px-5 py-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-400/20 border border-amber-300/40 flex items-center justify-center flex-shrink-0 text-amber-200">
              <Sparkles size={20} />
            </div>
            <div className="min-w-0">
              <span className="inline-block text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-400 text-slate-950 mb-0.5">
                QubiStock PRO / AMC
              </span>
              <h2 className="text-base font-bold text-white leading-tight truncate">
                {featureTitle}
              </h2>
            </div>
          </div>
          <button
            type="button"
            data-testid="pro-modal-close-btn"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
            title="Close (Esc)"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-5 space-y-4 text-slate-900">
          <p className="text-xs text-slate-600 leading-relaxed">
            {lang === "hi" ? info.subtitleHi : info.subtitleEn}
          </p>

          <ul className="space-y-2 bg-emerald-50/70 border border-emerald-200 rounded-xl p-3.5">
            {benefits.map((b, i) => (
              <li key={i} className="flex items-start gap-2 text-xs font-semibold text-emerald-950">
                <Check size={14} className="text-emerald-700 flex-shrink-0 mt-0.5" />
                <span>{b}</span>
              </li>
            ))}
          </ul>

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-500 font-bold uppercase text-[10px]">
              Machine Request Code:
            </span>
            <code
              data-testid="pro-modal-machine-code"
              className="font-mono font-black text-slate-900 select-all"
            >
              {machineCode}
            </code>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer"
            >
              {lang === "hi" ? "बाद में (Close)" : "Maybe Later"}
            </button>
            <button
              type="button"
              data-testid="pro-unlock-whatsapp-btn"
              onClick={handleUnlockWhatsApp}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm cursor-pointer"
            >
              {lang === "hi" ? "WhatsApp पर Pro / AMC खोलें" : "Unlock Pro / AMC on WhatsApp"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

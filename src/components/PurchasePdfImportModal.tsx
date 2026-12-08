import React, { useState, useRef } from "react";
import { X, Check, AlertCircle, FileText, Download, Plus } from "./icons";
import { Item, Party } from "../types";
import {
  extractTextLinesFromPdfBuffer,
  parseInvoiceLines,
  ExtractedPurchaseData,
  ExtractedPurchaseItem,
} from "../utils/pdfInvoiceParser";

export type { ExtractedPurchaseData, ExtractedPurchaseItem };

export interface PurchasePdfImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onApplyToForm: (data: ExtractedPurchaseData) => void;
  existingParties?: Party[];
  existingItems?: Item[];
  onQuickAddParty?: (suggestedName: string, suggestedGstin?: string) => void;
  onQuickAddItem?: (suggestedItem: ExtractedPurchaseItem) => void;
  lang?: "hi" | "en";
}

export const PurchasePdfImportModal: React.FC<PurchasePdfImportModalProps> = ({
  isOpen,
  onClose,
  onApplyToForm,
  existingParties = [],
  existingItems = [],
  onQuickAddParty,
  onQuickAddItem,
  lang = "hi",
}) => {
  const [file, setFile] = useState<File | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [extractedData, setExtractedData] = useState<ExtractedPurchaseData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0];
    if (selected) {
      processFile(selected);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) {
      processFile(dropped);
    }
  };

  const processFile = async (f: File) => {
    setFile(f);
    setError(null);
    setExtractedData(null);
    setIsProcessing(true);

    try {
      if (!f.name.toLowerCase().endsWith(".pdf")) {
        setError(
          lang === "hi"
            ? "कृपया केवल टेक्स्ट-आधारित PDF बिल चुनें (PNG/JPG में टेक्स्ट नहीं पढ़ा जा सकता)।"
            : "Please select a PDF invoice file (text-based PDF supported)."
        );
        setIsProcessing(false);
        return;
      }

      const buffer = await f.arrayBuffer();
      const lines = await extractTextLinesFromPdfBuffer(buffer);
      const parsed = parseInvoiceLines(lines);

      if (!parsed.supplierName && !parsed.invoiceNo && parsed.items.length === 0) {
        setError(
          lang === "hi"
            ? "इस PDF से स्पष्ट बिल विवरण नहीं पढ़ा जा सका (हो सकता है यह स्कैन की हुई इमेज PDF हो)।"
            : "Could not read structured invoice text from this PDF (it may be a scanned image PDF)."
        );
      }
      setExtractedData(parsed);
    } catch (err: any) {
      console.error("PDF parse error:", err);
      setError(
        lang === "hi"
          ? `PDF पढ़ने में त्रुटि: ${err?.message || "अमान्य PDF फ़ाइल"}`
          : `Failed to parse PDF: ${err?.message || "Invalid PDF file"}`
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const matchedSupplier = useMemoPartyMatch(extractedData?.supplierName, existingParties);

  const findMatchedItem = (itemName: string): Item | undefined => {
    const q = itemName.trim().toLowerCase();
    if (!q) return undefined;
    return existingItems.find(
      (inv) => inv.name.toLowerCase().includes(q) || q.includes(inv.name.toLowerCase())
    );
  };

  const handleApply = () => {
    if (extractedData) {
      onApplyToForm(extractedData);
      onClose();
    }
  };

  return (
    <div
      data-testid="purchase-pdf-import-modal"
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 select-none animate-in fade-in duration-200"
    >
      <div className="bg-white rounded-3xl shadow-2xl max-w-2xl w-full overflow-hidden border border-slate-200 text-slate-900">
        {/* Header */}
        <div className="bg-gradient-to-r from-teal-800 via-teal-700 to-emerald-800 text-white p-5 relative">
          <button
            type="button"
            data-testid="purchase-import-close-btn"
            onClick={onClose}
            className="absolute top-4 right-4 p-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white/90 hover:text-white transition-colors cursor-pointer"
            title="बंद करें"
          >
            <X size={16} />
          </button>
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-white/15 border border-white/20 flex items-center justify-center text-teal-200">
              <Download size={20} />
            </div>
            <div>
              <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-teal-400/20 text-teal-200 border border-teal-300/30">
                Smart PDF Bill Reader
              </span>
              <h2 className="text-base font-bold mt-0.5">
                {lang === "hi"
                  ? "WhatsApp सप्लायर PDF बिल आयात करें"
                  : "Import Supplier WhatsApp PDF Bill"}
              </h2>
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          {/* Drag & Drop Zone */}
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className="border-2 border-dashed border-teal-300 hover:border-teal-500 bg-teal-50/50 hover:bg-teal-50 rounded-2xl p-5 text-center cursor-pointer transition-colors"
          >
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileChange}
              accept=".pdf"
              className="hidden"
            />
            <FileText className="w-9 h-9 text-teal-600 mx-auto mb-1.5" />
            <div className="text-xs font-bold text-slate-800">
              {lang === "hi"
                ? "WhatsApp से आया हुआ सप्लायर का PDF बिल यहाँ ड्रैग करें या क्लिक करके चुनें"
                : "Drag & drop supplier WhatsApp PDF bill here or click to browse"}
            </div>
            <p className="text-[11px] text-slate-500 mt-1">
              {file ? `चयनित फ़ाइल: ${file.name}` : "(Digital GST Tax Invoice PDF supported)"}
            </p>
          </div>

          {isProcessing && (
            <div className="text-center p-4 text-xs font-semibold text-teal-800 animate-pulse">
              {lang === "hi"
                ? "PDF का असली डेटा पढ़ा जा रहा है (सप्लायर, बिल नं., आइटम, HSN व GST)..."
                : "Reading actual PDF text (Supplier, Bill No, Items, HSN & GST)..."}
            </div>
          )}

          {/* Extracted Data Preview */}
          {extractedData && (
            <div className="space-y-3 bg-slate-50 rounded-2xl p-4 border border-slate-200 text-xs">
              <div className="font-bold text-emerald-900 flex items-center justify-between border-b border-slate-200 pb-2">
                <span>✓ {lang === "hi" ? "PDF से पढ़ा गया विवरण:" : "Extracted Invoice Details:"}</span>
                <span className="font-mono text-[11px] text-slate-600">
                  {extractedData.invoiceNo || (lang === "hi" ? "बिल नं. नहीं मिला" : "No Bill No")}
                </span>
              </div>

              {/* Supplier Match Status */}
              <div className="bg-white p-3 rounded-xl border border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-slate-500 block text-[10px] uppercase font-bold">
                    {lang === "hi" ? "सप्लायर (Supplier):" : "Supplier:"}
                  </span>
                  <span className="font-bold text-sm text-slate-900">
                    {extractedData.supplierName || (lang === "hi" ? "पहचाना नहीं गया" : "Not detected")}
                  </span>
                  {extractedData.supplierGstin && (
                    <span className="block font-mono text-[10px] text-slate-500">
                      GSTIN: {extractedData.supplierGstin}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {matchedSupplier ? (
                    <span className="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 text-[11px] font-bold">
                      ✓ {lang === "hi" ? "पार्टी मिल गई" : "Matched in DB"}
                    </span>
                  ) : extractedData.supplierName ? (
                    <div className="flex items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold">
                        ⚠️ {lang === "hi" ? "नई पार्टी" : "New Party"}
                      </span>
                      {onQuickAddParty && (
                        <button
                          type="button"
                          data-testid="pdf-add-new-party-btn"
                          onClick={() =>
                            onQuickAddParty(extractedData.supplierName!, extractedData.supplierGstin)
                          }
                          className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                        >
                          <Plus size={12} />
                          <span>{lang === "hi" ? "नई पार्टी जोड़ें" : "Add New Party"}</span>
                        </button>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>

              {/* Items List with Match / Add New Item Marker */}
              <div className="space-y-1.5 pt-1">
                <span className="text-[10px] uppercase font-bold text-slate-500 block">
                  {lang === "hi"
                    ? `पहचाने गए आइटम (${extractedData.items.length}):`
                    : `Detected Line Items (${extractedData.items.length}):`}
                </span>
                {extractedData.items.length === 0 ? (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-xs">
                    {lang === "hi"
                      ? "इस PDF से लाइन आइटम स्वतः नहीं पहचाने जा सके — आप फ़ॉर्म में आइटम मैन्युअली जोड़ सकते हैं।"
                      : "No standard line-item rows matched automatically — you can add items manually in the form."}
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-48 overflow-y-auto">
                    {extractedData.items.map((it, idx) => {
                      const matched = findMatchedItem(it.name);
                      return (
                        <div
                          key={idx}
                          className="bg-white p-2.5 rounded-xl border border-slate-200 flex flex-wrap items-center justify-between gap-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-bold text-slate-900 truncate">{it.name}</div>
                            <div className="text-[11px] text-slate-500 font-mono">
                              {it.qty} {it.unit} @ ₹{it.rate.toFixed(2)} • GST {it.gstPercent ?? 5}%
                              {it.hsn ? ` • HSN: ${it.hsn}` : ""}
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            {matched ? (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-bold">
                                ✓ {matched.name}
                              </span>
                            ) : (
                              <div className="flex items-center gap-1.5">
                                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold">
                                  ⚠️ {lang === "hi" ? "नया आइटम" : "New Item"}
                                </span>
                                {onQuickAddItem && (
                                  <button
                                    type="button"
                                    data-testid={`pdf-add-new-item-${idx}`}
                                    onClick={() => onQuickAddItem(it)}
                                    className="px-2 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                                  >
                                    <Plus size={11} />
                                    <span>{lang === "hi" ? "नया आइटम जोड़ें" : "Add Item"}</span>
                                  </button>
                                )}
                              </div>
                            )}
                            <div className="font-mono font-bold text-emerald-800 ml-1">
                              ₹{(it.qty * it.rate).toFixed(2)}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {error && (
            <div className="p-2.5 bg-rose-50 border border-rose-300 rounded-xl text-xs text-rose-800 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-slate-600 hover:text-slate-800 font-bold text-xs cursor-pointer"
          >
            {lang === "hi" ? "रद्द करें" : "Cancel"}
          </button>
          <button
            type="button"
            data-testid="apply-import-btn"
            onClick={handleApply}
            disabled={!extractedData}
            className="px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white font-bold text-xs flex items-center gap-1.5 shadow-md cursor-pointer transition-all"
          >
            <Check size={14} />
            <span>{lang === "hi" ? "खरीद फ़ॉर्म में लोड करें" : "Load into Purchase Form"}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

function useMemoPartyMatch(supplierName: string | undefined, parties: Party[]): Party | undefined {
  if (!supplierName) return undefined;
  const q = supplierName.trim().toLowerCase();
  return parties.find(
    (p) => p.name.toLowerCase().includes(q) || q.includes(p.name.toLowerCase())
  );
}

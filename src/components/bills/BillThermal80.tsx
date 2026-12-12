import React from "react";
import { BillData } from "../../types";
import { formatDate } from "../../utils/formatters";
import "./BillStyles.css";

interface BillThermal80Props {
  bill: BillData;
  qrDataUrl?: string;
  isPrintPreview?: boolean;
}

export const BillThermal80: React.FC<BillThermal80Props> = ({
  bill,
  qrDataUrl,
  isPrintPreview = false,
}) => {
  const { shop, party, invoice, lines, totals, customization } = bill;
  const cols = customization?.visibleColumns;
  const showLogo = cols?.shopLogo !== false;
  const showBatch = cols?.batchNo !== false;
  const showExpiry = cols?.expiry !== false;
  const showHsn = cols?.hsn !== false;
  const showUnit = cols?.unit !== false;
  const showDiscount = cols?.discount !== false;
  const showGst = cols?.gstRate !== false;
  const showUpiQr = cols?.upiQr !== false;
  const showBank = cols?.bankDetails !== false;
  const showSignature = cols?.signature !== false;

  const isWithoutTax =
    customization?.hideTaxDetails ||
    customization?.taxMode === "without_tax" ||
    invoice.billType === "CASH MEMO";
  const isBillOfSupply = !isWithoutTax && invoice.billType === "BILL OF SUPPLY";
  const displayQr = qrDataUrl || (bill as any).qrDataUrl;

  return (
    <div
      data-testid="bill-thermal-80"
      className={`bill-container ${
        isPrintPreview ? "screen-preview-thermal_80" : "w-full"
      }`}
    >
      <div
        className="bill-page bg-white text-black mx-auto p-2.5 relative select-text leading-snug text-[10px] border border-slate-300 shadow-sm print:shadow-none print:border-none print:p-0"
        style={{
          width: "302px",
          maxWidth: "80mm",
          boxSizing: "border-box",
          fontFamily: "'Consolas', 'Courier New', monospace",
        }}
      >
        {invoice.isDuplicate && (
          <div className="watermark-duplicate text-xl opacity-20">DUPLICATE</div>
        )}
        {invoice.isCancelled && (
          <div className="watermark-cancelled text-xl opacity-25">CANCELLED</div>
        )}

        {/* Header */}
        <div className="text-center pb-1.5 border-b border-dashed border-black">
          {showLogo && (shop.logoData || shop.logoUrl) && (
            <img
              src={shop.logoData || shop.logoUrl}
              alt="Shop Logo"
              className="h-9 w-auto mx-auto mb-1 object-contain grayscale"
            />
          )}
          <h1 className="text-[13px] font-black uppercase tracking-tight text-black">
            {shop.name || "QubiStock"}
          </h1>
          {shop.address && (
            <p className="text-[9px] text-black/80 leading-tight">{shop.address}</p>
          )}
          {shop.phone && (
            <p className="text-[9px] font-bold">Ph: {shop.phone}</p>
          )}
          {!isWithoutTax && shop.gstin && (
            <p className="text-[9px] font-bold">GSTIN: {shop.gstin}</p>
          )}
          <div className="mt-1 inline-block border border-black px-2 py-0.5 text-[9px] font-black uppercase tracking-wider">
            {isWithoutTax
              ? "CASH MEMO"
              : invoice.billType === "CREDIT NOTE"
              ? "CREDIT NOTE"
              : invoice.billType === "DEBIT NOTE"
              ? "DEBIT NOTE"
              : invoice.billType === "TAX INVOICE"
              ? "TAX INVOICE"
              : isBillOfSupply
              ? "BILL OF SUPPLY"
              : "CASH MEMO"}
          </div>
        </div>

        {/* Bill & Party Metadata */}
        <div className="py-1.5 border-b border-dashed border-black text-[9.5px] space-y-0.5">
          <div className="flex justify-between font-bold">
            <span>Bill: {invoice.invoiceNo}</span>
            <span>{formatDate(invoice.date)}</span>
          </div>
          <div className="truncate">
            Party: <strong>{party.name}</strong>
          </div>
          {(party.phone || party.village) && (
            <div className="text-[9px] truncate">
              {party.phone ? `Ph: ${party.phone}` : ""}
              {party.phone && party.village ? " | " : ""}
              {party.village || ""}
            </div>
          )}
        </div>

        {/* Items Table */}
        <div className="py-1.5 border-b border-dashed border-black">
          <div className="flex justify-between font-black text-[9px] border-b border-black pb-0.5 mb-1">
            <span className="w-[48%] text-left">ITEM</span>
            <span className="w-[24%] text-right">QTY x RT</span>
            <span className="w-[28%] text-right">AMT</span>
          </div>

          <div className="space-y-1">
            {lines.map((item, idx) => {
              const batchText = showBatch && item.batchNo ? `B:${item.batchNo}` : "";
              const expText = showExpiry && item.expiry ? `E:${item.expiry}` : "";
              const hsnText = showHsn && item.hsn ? `HSN:${item.hsn}` : "";
              const subMeta = [batchText, expText, hsnText].filter(Boolean).join(" ");

              return (
                <div key={idx} className="text-[9.5px] leading-tight">
                  <div className="flex justify-between items-start gap-1">
                    <div className="w-[48%] font-bold break-words">
                      {idx + 1}. {item.name}
                    </div>
                    <div className="w-[24%] text-right whitespace-nowrap">
                      {item.qty}
                      {showUnit ? ` ${item.unit}` : ""}x{item.rate.toFixed(0)}
                    </div>
                    <div className="w-[28%] text-right font-bold whitespace-nowrap">
                      {item.totalAmount.toFixed(2)}
                    </div>
                  </div>
                  {subMeta && (
                    <div className="text-[8px] text-black/75 pl-2">{subMeta}</div>
                  )}
                  {showDiscount && item.discount && item.discount > 0 ? (
                    <div className="text-[8px] text-black/80 pl-2">
                      Disc: -₹{item.discount.toFixed(2)}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        {/* Totals */}
        <div className="py-1.5 border-b border-dashed border-black text-[9.5px] space-y-0.5">
          <div className="flex justify-between">
            <span>Items: {lines.length} (Qty: {totals.totalQty})</span>
            <span>Sub: ₹{totals.totalTaxable.toFixed(2)}</span>
          </div>

          {showDiscount && totals.discount !== undefined && totals.discount > 0 && (
            <div className="flex justify-between">
              <span>Discount:</span>
              <span>-₹{totals.discount.toFixed(2)}</span>
            </div>
          )}

          {showGst && !isWithoutTax && !isBillOfSupply && totals.totalTax > 0 && (
            <div className="flex justify-between">
              <span>GST Total:</span>
              <span>₹{totals.totalTax.toFixed(2)}</span>
            </div>
          )}

          {totals.roundOff !== 0 && (
            <div className="flex justify-between text-[8.5px]">
              <span>Round Off:</span>
              <span>{totals.roundOff > 0 ? `+${totals.roundOff}` : totals.roundOff}</span>
            </div>
          )}

          <div className="pt-1 border-t border-black flex justify-between items-center text-[12px] font-black">
            <span>GRAND TOTAL</span>
            <span>₹{totals.grandTotal.toFixed(2)}</span>
          </div>
        </div>

        {/* Optional Bank / UPI QR / Signature */}
        {(showBank && shop.bankName) || (showUpiQr && displayQr) || showSignature ? (
          <div className="py-1.5 border-b border-dashed border-black text-center space-y-1">
            {showUpiQr && displayQr && (
              <div className="flex flex-col items-center">
                <img
                  src={displayQr}
                  alt="UPI QR"
                  className="w-16 h-16 object-contain border border-black p-0.5 bg-white"
                />
                {shop.upiId && <div className="text-[8.5px] font-bold mt-0.5">UPI: {shop.upiId}</div>}
              </div>
            )}

            {showBank && shop.bankName && (
              <div className="text-[8.5px] text-left border-t border-dotted border-black/40 pt-1">
                <div>Bank: {shop.bankName}</div>
                {shop.bankAccountNo && <div>A/C: {shop.bankAccountNo}</div>}
                {shop.bankIfsc && <div>IFSC: {shop.bankIfsc}</div>}
              </div>
            )}

            {showSignature && (
              <div className="pt-2 text-right text-[8.5px] font-bold">
                {shop.signatureData || shop.signatureUrl ? (
                  <img
                    src={shop.signatureData || shop.signatureUrl}
                    alt="Signature"
                    className="h-6 ml-auto object-contain grayscale"
                  />
                ) : null}
                <div>{shop.signatureText || "Auth. Signatory"}</div>
              </div>
            )}
          </div>
        ) : null}

        {/* Terms & Custom Footer */}
        <div className="pt-1.5 text-center space-y-0.5">
          {shop.termsAndConditions && (
            <div className="text-[8px] text-black/80">{shop.termsAndConditions}</div>
          )}
          <div className="text-[9.5px] font-bold">
            {shop.footerNote || "Thank you! Visit again."}
          </div>
          {isWithoutTax && (
            <div className="text-[7.5px] text-black/75">* Estimate / Not a Tax Invoice *</div>
          )}
        </div>
      </div>
    </div>
  );
};

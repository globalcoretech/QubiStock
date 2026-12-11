import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { PartyStatement, PartyStatementItem } from "../types";
import { exportInvoicePdf, ExportPdfResult } from "./whatsappService";
import { localTodayIso } from "./dateUtils";

export interface LedgerStatementPdfParams {
  statement: PartyStatement;
  shopName: string;
  shopPhone?: string;
  shopAddress?: string;
  upiId?: string | null;
  lang?: "hi" | "en";
  fromDate?: string;
  toDate?: string;
}

export interface LedgerPdfSummary {
  openingBalancePaise: number;
  totalDebitPaise: number;
  totalCreditPaise: number;
  closingBalancePaise: number;
  entries: PartyStatementItem[];
}

function escapeHtml(str: string): string {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatRupees(paise: number): string {
  return (paise / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function toAsciiSafe(text: string): string {
  const cleaned = String(text || "").replace(/[^\x20-\x7E]/g, "").trim();
  return cleaned || "-";
}

/**
 * Computes consistent Opening, Total Debit/Credit, and Closing Balance for a party statement.
 */
export function computeLedgerSummary(statement: PartyStatement): LedgerPdfSummary {
  const entries = statement.entries || [];
  let openingBalancePaise = 0;
  if (entries.length > 0) {
    const first = entries[0];
    openingBalancePaise = first.running_balance - (first.debit - first.credit);
  }
  return {
    openingBalancePaise,
    totalDebitPaise: statement.total_debit || 0,
    totalCreditPaise: statement.total_credit || 0,
    closingBalancePaise: statement.closing_balance || 0,
    entries,
  };
}

/**
 * Builds a clean filename base like Ledger_Ramesh_Patel_2026-12-11.
 */
export function buildLedgerPdfFilenameBase(partyName: string, dateStr: string = localTodayIso()): string {
  const safeParty =
    (partyName || "Party")
      .trim()
      .replace(/[/\\:*?"<>|\s()]+/g, "_")
      .replace(/^_+|_+$/g, "") || "Party";
  return `Ledger_${safeParty}_${dateStr}`;
}

/**
 * Builds a standalone A4 HTML Party Ledger Statement for crisp headless PDF rendering (supports Hindi & English).
 */
export function buildLedgerStatementHtml(params: LedgerStatementPdfParams): string {
  const {
    statement,
    shopName,
    shopPhone,
    shopAddress,
    upiId,
    lang = "hi",
    fromDate,
    toDate,
  } = params;

  const summary = computeLedgerSummary(statement);
  const today = localTodayIso();
  const dateRangeText =
    fromDate && toDate
      ? `${fromDate} → ${toDate}`
      : summary.entries.length > 0
      ? `${summary.entries[0].date} → ${summary.entries[summary.entries.length - 1].date}`
      : today;

  const rowsHtml =
    summary.entries.length === 0
      ? `<tr><td colspan="6" style="text-align:center;padding:18px;color:#64748b;">${
          lang === "hi" ? "कोई प्रविष्टि नहीं मिली" : "No ledger entries found"
        }</td></tr>`
      : summary.entries
          .map((e) => {
            const balLabel =
              e.running_balance > 0
                ? `₹${formatRupees(e.running_balance)} Dr`
                : e.running_balance < 0
                ? `₹${formatRupees(Math.abs(e.running_balance))} Cr`
                : "₹0.00";
            return `<tr>
              <td>${escapeHtml(e.date)}</td>
              <td>${escapeHtml(e.entry_type)}</td>
              <td style="font-family:monospace;">${escapeHtml(e.ref_id || "-")}</td>
              <td class="num">${e.debit > 0 ? `₹${formatRupees(e.debit)}` : "-"}</td>
              <td class="num">${e.credit > 0 ? `₹${formatRupees(e.credit)}` : "-"}</td>
              <td class="num bold">${balLabel}</td>
            </tr>`;
          })
          .join("\n");

  const closingLabel =
    summary.closingBalancePaise > 0
      ? `${lang === "hi" ? "लेना बाकी (Receivable)" : "Net Receivable"}: ₹${formatRupees(
          summary.closingBalancePaise
        )}`
      : summary.closingBalancePaise < 0
      ? `${lang === "hi" ? "देना बाकी (Payable)" : "Net Payable"}: ₹${formatRupees(
          Math.abs(summary.closingBalancePaise)
        )}`
      : lang === "hi"
      ? "खाता बराबर (Settled): ₹0.00"
      : "Settled: ₹0.00";

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(statement.party_name)} - Ledger Statement</title>
<style>
@page { size: A4 portrait; margin: 10mm; }
body {
  font-family: "Segoe UI", "Noto Sans Devanagari", Arial, sans-serif;
  color: #0f172a;
  background: #ffffff;
  margin: 0;
  padding: 0;
  font-size: 12px;
  line-height: 1.45;
}
.header {
  border-bottom: 2px solid #065f46;
  padding-bottom: 10px;
  margin-bottom: 12px;
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
}
.shop-name { font-size: 20px; font-weight: 800; color: #064e3b; margin: 0; }
.sub { color: #475569; font-size: 11px; margin-top: 2px; }
.doc-title { text-align: right; }
.doc-title h2 { margin: 0; font-size: 15px; text-transform: uppercase; color: #0f172a; letter-spacing: 0.5px; }
.meta-grid {
  display: flex;
  justify-content: space-between;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  padding: 10px 12px;
  margin-bottom: 12px;
}
.meta-label { font-size: 10px; text-transform: uppercase; color: #64748b; font-weight: 700; }
.meta-val { font-size: 13px; font-weight: 700; color: #0f172a; margin-top: 2px; }
table { width: 100%; border-collapse: collapse; margin-bottom: 12px; }
th {
  background: #f1f5f9;
  color: #334155;
  font-size: 11px;
  text-transform: uppercase;
  text-align: left;
  padding: 7px 8px;
  border-top: 1px solid #cbd5e1;
  border-bottom: 1px solid #cbd5e1;
}
td { padding: 6px 8px; border-bottom: 1px solid #e2e8f0; font-size: 11.5px; }
.num { text-align: right; font-family: Consolas, monospace; }
.bold { font-weight: 700; }
.summary-box {
  display: flex;
  justify-content: space-between;
  align-items: center;
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
  border-radius: 8px;
  padding: 10px 14px;
}
.closing { font-size: 15px; font-weight: 800; color: #065f46; }
.upi-box {
  margin-top: 10px;
  padding: 8px 12px;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  border-radius: 8px;
  font-size: 11.5px;
  color: #1e3a8a;
}
</style>
</head>
<body>
  <div class="header">
    <div>
      <h1 class="shop-name">${escapeHtml(shopName || "Krishi Kendra")}</h1>
      ${shopAddress ? `<div class="sub">${escapeHtml(shopAddress)}</div>` : ""}
      ${shopPhone ? `<div class="sub">Phone: ${escapeHtml(shopPhone)}</div>` : ""}
    </div>
    <div class="doc-title">
      <h2>${lang === "hi" ? "खाता विवरण / Ledger Statement" : "Party Ledger Statement"}</h2>
      <div class="sub">${lang === "hi" ? "दिनांक" : "Generated"}: ${escapeHtml(today)}</div>
      <div class="sub">${lang === "hi" ? "अवधि" : "Period"}: ${escapeHtml(dateRangeText)}</div>
    </div>
  </div>

  <div class="meta-grid">
    <div>
      <div class="meta-label">${lang === "hi" ? "पार्टी विवरण" : "Party Details"}</div>
      <div class="meta-val">${escapeHtml(statement.party_name)}</div>
      <div class="sub">
        ${statement.phone ? `📞 ${escapeHtml(statement.phone)}` : ""}
        ${statement.village ? ` • 📍 ${escapeHtml(statement.village)}` : ""}
      </div>
    </div>
    <div style="text-align:right;">
      <div class="meta-label">${lang === "hi" ? "प्रारंभिक शेष" : "Opening Balance"}</div>
      <div class="meta-val num">₹${formatRupees(Math.abs(summary.openingBalancePaise))}</div>
      <div class="sub">${lang === "hi" ? "कुल डेबिट" : "Total Debit"}: ₹${formatRupees(
        summary.totalDebitPaise
      )} | ${lang === "hi" ? "कुल क्रेडिट" : "Total Credit"}: ₹${formatRupees(summary.totalCreditPaise)}</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th>${lang === "hi" ? "दिनांक" : "Date"}</th>
        <th>${lang === "hi" ? "विवरण" : "Type"}</th>
        <th>${lang === "hi" ? "बिल / संदर्भ" : "Ref"}</th>
        <th class="num">${lang === "hi" ? "डेबिट (₹)" : "Debit (₹)"}</th>
        <th class="num">${lang === "hi" ? "क्रेडिट (₹)" : "Credit (₹)"}</th>
        <th class="num">${lang === "hi" ? "शेष (₹)" : "Balance (₹)"}</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>

  <div class="summary-box">
    <div style="font-size:11px;color:#065f46;">
      ${lang === "hi" ? "कुल प्रविष्टियाँ" : "Total Entries"}: <b>${summary.entries.length}</b>
    </div>
    <div class="closing">${escapeHtml(closingLabel)}</div>
  </div>

  ${
    upiId?.trim()
      ? `<div class="upi-box"><b>${
          lang === "hi" ? "ऑनलाइन भुगतान (UPI ID):" : "Pay via UPI ID:"
        }</b> ${escapeHtml(upiId.trim())}</div>`
      : ""
  }
</body>
</html>`;
}

/**
 * Generates an A4 PDF byte buffer (Uint8Array) in-memory using pdf-lib for unit testing & browser downloads.
 */
export async function generateLedgerStatementPdfBytes(
  params: LedgerStatementPdfParams
): Promise<Uint8Array> {
  const { statement, shopName, upiId, fromDate, toDate } = params;
  const summary = computeLedgerSummary(statement);

  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595.28; // A4 portrait
  const pageHeight = 841.89;
  const margin = 40;
  let page = pdfDoc.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;

  const drawText = (text: string, x: number, yPos: number, size = 10, isBold = false, color = rgb(0.06, 0.09, 0.16)) => {
    page.drawText(toAsciiSafe(text), {
      x,
      y: yPos,
      size,
      font: isBold ? boldFont : font,
      color,
    });
  };

  drawText(shopName || "Krishi Kendra", margin, y, 16, true, rgb(0.02, 0.37, 0.27));
  drawText("PARTY LEDGER STATEMENT", pageWidth - margin - 165, y, 11, true);
  y -= 18;

  const period =
    fromDate && toDate
      ? `${fromDate} to ${toDate}`
      : summary.entries.length > 0
      ? `${summary.entries[0].date} to ${summary.entries[summary.entries.length - 1].date}`
      : localTodayIso();

  drawText(`Party: ${statement.party_name}`, margin, y, 11, true);
  drawText(`Period: ${period}`, pageWidth - margin - 165, y, 9, false, rgb(0.3, 0.35, 0.45));
  y -= 14;

  if (statement.phone || statement.village) {
    drawText(
      `Phone: ${statement.phone || "-"}   Village: ${statement.village || "-"}`,
      margin,
      y,
      9,
      false,
      rgb(0.3, 0.35, 0.45)
    );
    y -= 14;
  }

  drawText(
    `Opening: Rs.${formatRupees(Math.abs(summary.openingBalancePaise))}   Total Debit: Rs.${formatRupees(
      summary.totalDebitPaise
    )}   Total Credit: Rs.${formatRupees(summary.totalCreditPaise)}`,
    margin,
    y,
    9,
    true
  );
  y -= 18;

  // Table header
  drawText("Date", margin, y, 9, true);
  drawText("Type", margin + 75, y, 9, true);
  drawText("Ref", margin + 150, y, 9, true);
  drawText("Debit", margin + 290, y, 9, true);
  drawText("Credit", margin + 365, y, 9, true);
  drawText("Balance", margin + 445, y, 9, true);
  y -= 12;

  for (const entry of summary.entries) {
    if (y < margin + 50) {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      y = pageHeight - margin;
    }
    drawText(entry.date, margin, y, 8.5);
    drawText(entry.entry_type, margin + 75, y, 8.5);
    drawText(entry.ref_id || "-", margin + 150, y, 8.5);
    drawText(entry.debit > 0 ? `Rs.${formatRupees(entry.debit)}` : "-", margin + 290, y, 8.5);
    drawText(entry.credit > 0 ? `Rs.${formatRupees(entry.credit)}` : "-", margin + 365, y, 8.5);
    drawText(`Rs.${formatRupees(Math.abs(entry.running_balance))}`, margin + 445, y, 8.5, true);
    y -= 13;
  }

  y -= 10;
  drawText(
    `Closing Balance: Rs.${formatRupees(Math.abs(summary.closingBalancePaise))} ${
      summary.closingBalancePaise >= 0 ? "(Receivable)" : "(Payable)"
    }`,
    margin,
    y,
    11,
    true,
    rgb(0.02, 0.37, 0.27)
  );
  if (upiId?.trim()) {
    y -= 14;
    drawText(`UPI ID: ${upiId.trim()}`, margin, y, 9.5, true);
  }

  return await pdfDoc.save();
}

/**
 * Exports the Party Ledger Statement PDF via the Tauri PDF pipeline (saved as Ledger_<PartyName>_<Date>.pdf).
 */
export async function exportPartyLedgerPdf(params: LedgerStatementPdfParams): Promise<ExportPdfResult> {
  const html = buildLedgerStatementHtml(params);
  const filenameBase = buildLedgerPdfFilenameBase(params.statement.party_name);
  return await exportInvoicePdf({
    html,
    invoiceNo: filenameBase,
  });
}

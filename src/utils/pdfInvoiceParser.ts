import * as pdfjsLib from "pdfjs-dist";
// @ts-ignore - Vite ?url import for offline bundled worker
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

if (typeof window !== "undefined" && pdfjsLib.GlobalWorkerOptions) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

export interface ExtractedPurchaseItem {
  name: string;
  hsn?: string;
  qty: number;
  unit?: string;
  rate: number;
  gstPercent?: number;
}

export interface ExtractedPurchaseData {
  supplierName?: string;
  supplierGstin?: string;
  invoiceNo?: string;
  invoiceDate?: string;
  items: ExtractedPurchaseItem[];
  rawLines?: string[];
}

const MONTH_MAP: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

/**
 * Normalizes common Indian invoice date formats (25-Nov-26, 26/11/2026, 2026-11-26) to YYYY-MM-DD
 */
export function normalizeInvoiceDate(raw: string): string | undefined {
  const s = raw.trim();
  // YYYY-MM-DD
  const isoMatch = s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;

  // DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = s.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\b/);
  if (dmyMatch) {
    const dd = dmyMatch[1].padStart(2, "0");
    const mm = dmyMatch[2].padStart(2, "0");
    const yyyy = dmyMatch[3].length === 2 ? `20${dmyMatch[3]}` : dmyMatch[3];
    return `${yyyy}-${mm}-${dd}`;
  }

  // DD-MMM-YY or DD-MMM-YYYY (e.g. 25-Nov-26)
  const dMonY = s.match(/\b(\d{1,2})[\-\s]([A-Za-z]{3})[\-\s](\d{2,4})\b/);
  if (dMonY) {
    const dd = dMonY[1].padStart(2, "0");
    const mm = MONTH_MAP[dMonY[2].toLowerCase()];
    if (mm) {
      const yyyy = dMonY[3].length === 2 ? `20${dMonY[3]}` : dMonY[3];
      return `${yyyy}-${mm}-${dd}`;
    }
  }

  return undefined;
}

/**
 * Extracts visually ordered text lines from a PDF ArrayBuffer using pdfjs-dist
 */
export async function extractTextLinesFromPdfBuffer(buffer: ArrayBuffer): Promise<string[]> {
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;
  const allLines: string[] = [];

  for (let pageNum = 1; pageNum <= Math.min(pdf.numPages, 3); pageNum++) {
    const page = await pdf.getPage(pageNum);
    const content = await page.getTextContent();

    // Group text items by rounded Y coordinate (with ~4pt tolerance)
    const rows: Array<{ y: number; items: Array<{ x: number; str: string }> }> = [];

    for (const rawItem of content.items as any[]) {
      const str = (rawItem.str || "").trim();
      if (!str) continue;
      const x = rawItem.transform?.[4] ?? 0;
      const y = rawItem.transform?.[5] ?? 0;

      let row = rows.find((r) => Math.abs(r.y - y) <= 4);
      if (!row) {
        row = { y, items: [] };
        rows.push(row);
      }
      row.items.push({ x, str });
    }

    // Sort top-to-bottom (higher Y first in PDF coordinates) and left-to-right
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) {
      r.items.sort((a, b) => a.x - b.x);
      const lineText = r.items.map((it) => it.str).join(" ").replace(/\s+/g, " ").trim();
      if (lineText) {
        allLines.push(lineText);
      }
    }
  }

  return allLines;
}

/**
 * Parses visual text lines of an Indian GST / Tax Invoice into structured Purchase fields
 */
export function parseInvoiceLines(lines: string[]): ExtractedPurchaseData {
  const result: ExtractedPurchaseData = {
    items: [],
    rawLines: lines,
  };

  // 1. Find Invoice No
  for (const line of lines) {
    const invMatch = line.match(
      /(?:Invoice\s*No\.?|Bill\s*No\.?|Inv\.?\s*No\.?)\s*[:\-]?\s*([A-Za-z0-9][A-Za-z0-9\/\.\-]{2,25})/i
    );
    if (invMatch && !invMatch[1].toLowerCase().startsWith("date")) {
      result.invoiceNo = invMatch[1].trim();
      break;
    }
  }

  // 2. Find Invoice Date
  for (const line of lines) {
    if (/Dated|Date|दिनांक/i.test(line)) {
      const norm = normalizeInvoiceDate(line);
      if (norm) {
        result.invoiceDate = norm;
        break;
      }
    }
  }
  if (!result.invoiceDate) {
    for (const line of lines) {
      const norm = normalizeInvoiceDate(line);
      if (norm) {
        result.invoiceDate = norm;
        break;
      }
    }
  }

  // 3. Find Supplier GSTIN (first GSTIN before Buyer section)
  const gstinRegex = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/;
  let supplierGstinIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/Buyer\s*\(|Bill\s*to/i.test(lines[i])) break;
    const m = lines[i].match(gstinRegex);
    if (m) {
      result.supplierGstin = m[0];
      supplierGstinIdx = i;
      break;
    }
  }

  // 4. Find Supplier Name (look right after "Tax Invoice" or before supplier GSTIN / Invoice No)
  const skipRegex =
    /^(tax invoice|invoice|original|duplicate|tally|aws|bharat|education|gstin|phone|email|page\s*\d|s\.?no)/i;
  let taxInvoiceIdx = lines.findIndex((l) => /tax\s*invoice/i.test(l));
  const startScan = taxInvoiceIdx >= 0 ? taxInvoiceIdx + 1 : 0;
  const endScan = supplierGstinIdx > startScan ? supplierGstinIdx : Math.min(lines.length, startScan + 8);

  for (let i = startScan; i < endScan; i++) {
    const candidate = lines[i].trim();
    if (
      candidate.length >= 3 &&
      !skipRegex.test(candidate) &&
      !/^\d+[\s\.,\-]*$/.test(candidate) &&
      !/^(Invoice|Dated|Buyer)/i.test(candidate)
    ) {
      result.supplierName = candidate;
      break;
    }
  }

  // 5. Parse Line Items
  // Stop scanning line items when reaching Total / Tax Analysis / Declaration / Bank Details
  const stopSectionRegex = /^(Tax\s*Analysis|Amount\s*Chargeable|Declaration|Company.?s\s*Bank|HSN\/SAC\s+Taxable)/i;
  const itemRowRegex =
    /^(\d{1,2})\s+(.+?)\s+(\d{4,8})\s+(?:(\d{1,2}(?:\.\d+)?)\s*%\s+)?(\d+(?:\.\d+)?)\s*([A-Za-z]{1,6})\s+([\d,]+(?:\.\d+)?)\s+(?:[A-Za-z]{1,6}\s+)?([\d,]+(?:\.\d+)?)$/;
  const simpleRowRegex =
    /^(\d{1,2})\s+(.+?)\s+(\d+(?:\.\d+)?)\s+([A-Za-z]{1,6})\s+([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)$/;

  for (const line of lines) {
    if (stopSectionRegex.test(line)) break;

    const m = line.match(itemRowRegex);
    if (m) {
      const name = m[2].trim();
      const hsn = m[3];
      const gstPercent = m[4] ? parseFloat(m[4]) : 5;
      const qty = parseFloat(m[5]);
      const unit = m[6].toUpperCase();
      const rate = parseFloat(m[7].replace(/,/g, ""));

      if (name && !isNaN(qty) && qty > 0 && !isNaN(rate)) {
        result.items.push({ name, hsn, qty, unit, rate, gstPercent });
        continue;
      }
    }

    const sm = line.match(simpleRowRegex);
    if (sm) {
      const name = sm[2].trim();
      const qty = parseFloat(sm[3]);
      const unit = sm[4].toUpperCase();
      const rate = parseFloat(sm[5].replace(/,/g, ""));
      if (name && !isNaN(qty) && qty > 0 && !isNaN(rate) && !/total/i.test(name)) {
        result.items.push({ name, qty, unit, rate, gstPercent: 5 });
      }
    }
  }

  return result;
}

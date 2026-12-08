import { describe, it, expect } from "vitest";
import { parseInvoiceLines, normalizeInvoiceDate } from "./pdfInvoiceParser";

describe("pdfInvoiceParser", () => {
  it("normalizes Indian invoice dates to YYYY-MM-DD", () => {
    expect(normalizeInvoiceDate("25-Nov-26")).toBe("2026-11-25");
    expect(normalizeInvoiceDate("26/11/2026")).toBe("2026-11-26");
    expect(normalizeInvoiceDate("2026-11-27")).toBe("2026-11-27");
  });

  it("extracts real supplier, invoice no, date, and line item from Tally-style GST invoice", () => {
    const demoLines = [
      "Tax Invoice",
      "HEIGHTS INFORMATION TECHNOLOGY",
      "2nd Floor, Opp. Sitaram Shivalaya, SBI Road, JAGDALPUR-494001(C.G.)",
      "GSTIN/UIN: 22AIEPM0197L1Z7",
      "Invoice No.: HIT/NOV/23/26-27",
      "Dated: 25-Nov-26",
      "Buyer (Bill to)",
      "PRINCE HARDWARE",
      "GSTIN/UIN: 22BNQPR8045G2ZM",
      "Sl No. Description of Services HSN/SAC GST Rate Quantity Rate per Amount",
      "1 Tally Software Services - Silver (2 Year) 998313 18 % 1 NOS 8,100.00 NOS 8,100.00",
      "Total ₹ 9,558.00 1 NOS",
      "Tax Analysis",
    ];

    const parsed = parseInvoiceLines(demoLines);
    expect(parsed.supplierName).toBe("HEIGHTS INFORMATION TECHNOLOGY");
    expect(parsed.supplierGstin).toBe("22AIEPM0197L1Z7");
    expect(parsed.invoiceNo).toBe("HIT/NOV/23/26-27");
    expect(parsed.invoiceDate).toBe("2026-11-25");
    expect(parsed.items.length).toBe(1);
    expect(parsed.items[0]).toEqual({
      name: "Tally Software Services - Silver (2 Year)",
      hsn: "998313",
      gstPercent: 18,
      qty: 1,
      unit: "NOS",
      rate: 8100,
    });
  });
});

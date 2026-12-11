import { describe, it, expect } from "vitest";
import { PDFDocument } from "pdf-lib";
import {
  computeLedgerSummary,
  buildLedgerPdfFilenameBase,
  buildLedgerStatementHtml,
  generateLedgerStatementPdfBytes,
} from "./ledgerPdf";
import { PartyStatement } from "../types";

const sampleStatement: PartyStatement = {
  party_id: 2,
  party_name: "Ramesh Patel",
  party_type: "customer",
  category: "unregistered",
  phone: "9876543210",
  village: "Shyampur",
  gstin: null,
  total_debit: 250000, // ₹2,500.00
  total_credit: 100000, // ₹1,000.00
  closing_balance: 150000, // ₹1,500.00
  entries: [
    {
      id: 1,
      date: "2026-12-01",
      entry_type: "sale",
      ref_id: "KK/26-27/0001",
      debit: 250000,
      credit: 0,
      payment_mode: "credit",
      remark: null,
      running_balance: 250000,
    },
    {
      id: 2,
      date: "2026-12-05",
      entry_type: "receipt",
      ref_id: "RCPT-001",
      debit: 0,
      credit: 100000,
      payment_mode: "cash",
      remark: null,
      running_balance: 150000,
    },
  ],
};

describe("ledgerPdf", () => {
  it("computes accurate opening, total debit/credit, and closing balance", () => {
    const summary = computeLedgerSummary(sampleStatement);
    expect(summary.openingBalancePaise).toBe(0);
    expect(summary.totalDebitPaise).toBe(250000);
    expect(summary.totalCreditPaise).toBe(100000);
    expect(summary.closingBalancePaise).toBe(150000);
    expect(summary.entries).toHaveLength(2);
  });

  it("sanitizes Ledger PDF filename base cleanly", () => {
    expect(buildLedgerPdfFilenameBase("Ramesh Patel / Krishi", "2026-12-11")).toBe(
      "Ledger_Ramesh_Patel_Krishi_2026-12-11"
    );
  });

  it("builds HTML ledger statement with shop, entries, closing balance, and optional UPI ID", () => {
    const htmlWithUpi = buildLedgerStatementHtml({
      statement: sampleStatement,
      shopName: "Shree Ram Krishi Kendra",
      shopPhone: "9826011223",
      upiId: "shreeram@okicici",
      lang: "en",
      fromDate: "2026-12-01",
      toDate: "2026-12-11",
    });
    expect(htmlWithUpi).toContain("Shree Ram Krishi Kendra");
    expect(htmlWithUpi).toContain("Ramesh Patel");
    expect(htmlWithUpi).toContain("KK/26-27/0001");
    expect(htmlWithUpi).toContain("1,500.00");
    expect(htmlWithUpi).toContain("shreeram@okicici");

    const htmlNoUpi = buildLedgerStatementHtml({
      statement: { ...sampleStatement, entries: [], total_debit: 0, total_credit: 0, closing_balance: 0 },
      shopName: "श्री राम कृषि केंद्र",
      lang: "hi",
    });
    expect(htmlNoUpi).toContain("कोई प्रविष्टि नहीं मिली");
    expect(htmlNoUpi).not.toContain("UPI ID:");
  });

  it("generates valid non-empty A4 PDF bytes via pdf-lib", async () => {
    const bytes = await generateLedgerStatementPdfBytes({
      statement: sampleStatement,
      shopName: "Shree Ram Krishi Kendra",
      upiId: "shreeram@okicici",
      fromDate: "2026-12-01",
      toDate: "2026-12-11",
    });

    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.length).toBeGreaterThan(500);
    const header = new TextDecoder().decode(bytes.slice(0, 5));
    expect(header).toBe("%PDF-");

    const loaded = await PDFDocument.load(bytes);
    expect(loaded.getPageCount()).toBeGreaterThanOrEqual(1);
  });
});

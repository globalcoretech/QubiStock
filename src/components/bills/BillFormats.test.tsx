// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { BillViewer } from "./BillViewer";
import { BillThermal80 } from "./BillThermal80";
import { BillA4 } from "./BillA4";
import { BillData, DEFAULT_VISIBLE_COLUMNS } from "../../types";

const makeSampleBill = (overrides?: Partial<BillData["customization"]>): BillData => ({
  shop: {
    name: "QubiStock Agro Center",
    address: "Main Market, Sehore, MP",
    phone: "9826012345",
    gstin: "23AAAAA0000A1Z5",
    stateCode: "23",
    bankName: "SBI Sehore",
    bankAccountNo: "12345678901",
    bankIfsc: "SBIN0001234",
    bankBranch: "Main Branch",
    upiId: "qubistock@upi",
    logoData: "data:image/png;base64,iVBORw0KGgo=",
    signatureData: "data:image/png;base64,iVBORw0KGgo=",
    signatureText: "Authorized Signatory",
    termsAndConditions: "Goods once sold will not be taken back.",
    footerNote: "Thank you! Visit again.",
  },
  party: {
    name: "Suresh Patidar",
    village: "Bilkisganj",
    phone: "9826099999",
    gstin: null,
  },
  invoice: {
    invoiceNo: "KK/26-27/0001",
    date: "2026-06-01",
    billType: "TAX INVOICE",
    paymentMode: "cash",
    isDuplicate: false,
    isCancelled: false,
  },
  lines: [
    {
      srNo: 1,
      name: "Urea 45kg",
      batchNo: "UR-2601",
      expiry: "2028-03-31",
      hsn: "31021000",
      qty: 2,
      unit: "Bag",
      rate: 500,
      discount: 50,
      taxableAmount: 904.76,
      gstRate: 5,
      cgstRate: 2.5,
      cgstAmount: 22.62,
      sgstRate: 2.5,
      sgstAmount: 22.62,
      igstRate: 0,
      igstAmount: 0,
      totalAmount: 950,
    },
  ],
  hsnSummary: [
    {
      hsn: "31021000",
      taxableAmount: 904.76,
      cgstRate: 2.5,
      cgstAmount: 22.62,
      sgstRate: 2.5,
      sgstAmount: 22.62,
      igstRate: 0,
      igstAmount: 0,
      totalTax: 45.24,
    },
  ],
  totals: {
    totalQty: 2,
    totalTaxable: 904.76,
    discount: 50,
    totalCgst: 22.62,
    totalSgst: 22.62,
    totalIgst: 0,
    totalTax: 45.24,
    roundOff: 0,
    grandTotal: 950,
    amountInWordsHindi: "नौ सौ पचास रुपये मात्र",
    amountInWordsEnglish: "Nine Hundred Fifty Rupees Only",
  },
  customization: {
    format: "A4",
    language: "both",
    taxMode: "with_tax",
    visibleColumns: { ...DEFAULT_VISIBLE_COLUMNS },
    ...overrides,
  },
});

describe("BillFormats (A4, A5, A6, thermal_80) & Customization Toggles", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("switches across all 4 formats in BillViewer including 80mm Thermal", () => {
    const bill = makeSampleBill();
    act(() => {
      root.render(<BillViewer bill={bill} initialFormat="A4" />);
    });

    expect(container.querySelector('[data-testid="bill-format-btn-A4"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="bill-format-btn-A5"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="bill-format-btn-A6"]')).toBeTruthy();
    const thermalBtn = container.querySelector('[data-testid="bill-format-btn-thermal_80"]') as HTMLButtonElement;
    expect(thermalBtn).toBeTruthy();

    act(() => {
      thermalBtn.click();
    });

    const thermalReceipt = container.querySelector('[data-testid="bill-thermal-80"]');
    expect(thermalReceipt).toBeTruthy();
    expect(container.textContent).toContain("QubiStock Agro Center");
    expect(container.textContent).toContain("KK/26-27/0001");
    expect(container.textContent).toContain("UR-2601");
    expect(container.textContent).toContain("2028-03-31");
    expect(container.textContent).toContain("Thank you! Visit again.");
  });

  it("hides batchNo, expiry, upiQr, bankDetails, shopLogo, and signature on thermal_80 when toggled off", () => {
    const bill = makeSampleBill({
      format: "thermal_80",
      visibleColumns: {
        ...DEFAULT_VISIBLE_COLUMNS,
        batchNo: false,
        expiry: false,
        upiQr: false,
        bankDetails: false,
        shopLogo: false,
        signature: false,
      },
    });

    act(() => {
      root.render(<BillThermal80 bill={bill} qrDataUrl="data:image/png;base64,iVBORw0KGgo=" />);
    });

    expect(container.textContent).not.toContain("UR-2601");
    expect(container.textContent).not.toContain("2028-03-31");
    expect(container.querySelector('img[alt="UPI QR"]')).toBeNull();
    expect(container.textContent).not.toContain("SBI Sehore");
    expect(container.querySelector('img[alt="Logo"]')).toBeNull();
    expect(container.querySelector('img[alt="Signature"]')).toBeNull();
  });

  it("hides batchNo, expiry, upiQr, bankDetails, shopLogo, and signature on A4 when toggled off", () => {
    const bill = makeSampleBill({
      format: "A4",
      visibleColumns: {
        ...DEFAULT_VISIBLE_COLUMNS,
        batchNo: false,
        expiry: false,
        upiQr: false,
        bankDetails: false,
        shopLogo: false,
        signature: false,
      },
    });

    act(() => {
      root.render(<BillA4 bill={bill} qrDataUrl="data:image/png;base64,iVBORw0KGgo=" />);
    });

    expect(container.textContent).not.toContain("Batch: UR-2601");
    expect(container.textContent).not.toContain("Exp: 2028-03-31");
    expect(container.querySelector('img[alt="UPI QR Code"]')).toBeNull();
    expect(container.textContent).not.toContain("SBI Sehore");
    expect(container.querySelector('img[alt="Shop Logo"]')).toBeNull();
    expect(container.querySelector('img[alt="Signature"]')).toBeNull();
  });
});

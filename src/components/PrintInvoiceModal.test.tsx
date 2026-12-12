// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { PrintInvoiceModal } from "./PrintInvoiceModal";
import { AppSettings, DEFAULT_SETTINGS } from "../types";
import { translations } from "../i18n";

const mockInvoke = vi.fn();
const mockPrintInvoiceBill = vi.fn();
const mockExecuteDialogPrint = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: any[]) => mockInvoke(...args),
}));

vi.mock("../utils/printManager", () => ({
  printInvoiceBill: (...args: any[]) => mockPrintInvoiceBill(...args),
  executeDialogPrint: (...args: any[]) => mockExecuteDialogPrint(...args),
}));

vi.mock("../utils/qrCode", () => ({
  generateUpiQrDataUrl: vi.fn().mockResolvedValue("data:image/png;base64,iVBORw0KGgo="),
}));

const sampleSettings: AppSettings = {
  ...DEFAULT_SETTINGS,
  shopName: "QubiStock Agro Center",
  defaultBillFormat: "A4",
};

const sampleInvoiceDetails = {
  invoice_no: "KK/26-27/0001",
  date: "2026-06-01",
  party_name: "Suresh Patidar",
  party_village: "Bilkisganj",
  party_phone: "9826099999",
  party_gstin: null,
  payment_mode: "cash",
  paid_amount: 105000,
  total_amount: 105000,
  lines: [
    {
      item_name: "Urea 45kg",
      batch_no: "UR-2601",
      expiry: "2028-03-31",
      qty: 2000,
      unit: "Bag",
      rate: 50000,
      taxable: 100000,
      gst_amount: 5000,
      total: 105000,
    },
  ],
};

describe("PrintInvoiceModal Unified Formats & Keyboard Shortcuts", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    mockInvoke.mockReset();
    mockPrintInvoiceBill.mockReset();
    mockExecuteDialogPrint.mockReset();

    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_invoice_details_cmd") return sampleInvoiceDetails;
      if (cmd === "get_last_invoice_print_mode_cmd") return "WITH_GST";
      if (cmd === "log_invoice_print_cmd") return null;
      return null;
    });

    mockPrintInvoiceBill.mockResolvedValue({
      success: true,
      printer_used: "TestPrinter",
      message: "OK",
    });

    mockExecuteDialogPrint.mockResolvedValue(undefined);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const renderModal = async (onClose = vi.fn()) => {
    await act(async () => {
      root.render(
        <PrintInvoiceModal
          isOpen={true}
          onClose={onClose}
          invoiceNo="KK/26-27/0001"
          settings={sampleSettings}
          t={translations.en}
          lang="en"
        />
      );
    });
    // Flush async promises from get_invoice_details_cmd + buildBillDataWithQr
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
  };

  it("removes duplicate header format switcher and supports 1/2/3/4 format shortcuts", async () => {
    await renderModal();

    // Duplicate header buttons must be gone
    expect(document.body.querySelector('[data-testid="modal-format-btn-A4"]')).toBeNull();

    // Unified 4-format buttons in BillViewer must exist with shortcut badges
    const btnA4 = document.body.querySelector('[data-testid="bill-format-btn-A4"]');
    const btnA5 = document.body.querySelector('[data-testid="bill-format-btn-A5"]');
    const btnA6 = document.body.querySelector('[data-testid="bill-format-btn-A6"]');
    const btnThermal = document.body.querySelector('[data-testid="bill-format-btn-thermal_80"]');
    expect(btnA4?.textContent).toContain("1");
    expect(btnA5?.textContent).toContain("2");
    expect(btnA6?.textContent).toContain("3");
    expect(btnThermal?.textContent).toContain("80mm Thermal");
    expect(btnThermal?.textContent).toContain("4");

    // Press '4' -> switches to thermal_80
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "4", bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(document.body.querySelector('[data-testid="bill-thermal-80"]')).toBeTruthy();

    // Press '2' -> switches to A5
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(document.body.querySelector('[data-testid="bill-thermal-80"]')).toBeNull();
    expect(btnA5?.className).toContain("bg-forest");

    // Press '3' -> switches to A6
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "3", bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(btnA6?.className).toContain("bg-forest");

    // Press '1' -> switches back to A4
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(btnA4?.className).toContain("bg-forest");
  });

  it("toggles With GST / Without GST via ArrowLeft/ArrowRight and handles Enter/Esc", async () => {
    const onClose = vi.fn();
    await renderModal(onClose);

    const withCard = document.body.querySelector('[data-testid="print-card-with-tax"]');
    const withoutCard = document.body.querySelector('[data-testid="print-card-without-tax"]');

    expect(withCard?.textContent).toContain("Selected");

    // ArrowRight toggles to Without GST
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(withoutCard?.textContent).toContain("Selected");

    // ArrowLeft toggles back to With GST
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(withCard?.textContent).toContain("Selected");

    // Enter triggers primary Print
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(mockPrintInvoiceBill).toHaveBeenCalledTimes(1);

    // Esc closes modal
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("mounts with isOpen={false} then rerenders with isOpen={true} (loading -> loaded) without Rules-of-Hooks error", async () => {
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <PrintInvoiceModal
          isOpen={false}
          onClose={onClose}
          invoiceNo="KK/26-27/0001"
          settings={sampleSettings}
          t={translations.en}
          lang="en"
        />
      );
    });
    expect(document.body.querySelector('[data-testid="print-invoice-modal"]')).toBeNull();

    // Rerender with isOpen={true} (loading -> loaded)
    await renderModal(onClose);
    expect(document.body.querySelector('[data-testid="print-invoice-modal"]')).toBeTruthy();
    expect(document.body.querySelector('[data-testid="bill-format-btn-A4"]')).toBeTruthy();
  });
});

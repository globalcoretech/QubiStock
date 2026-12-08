// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { DayBookView } from "./DayBookView";
import { DEFAULT_SETTINGS } from "../types";
import { translations } from "../i18n";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mockInvoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: any[]) => mockInvoke(...args),
}));

describe("DayBookView", () => {
  let container: HTMLDivElement | null = null;
  let root: any = null;

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "get_sales_register_cmd") {
        return Promise.resolve({
          entries: [
            {
              invoice_no: "KK/26-27/0012",
              date: "2026-11-27",
              party_name: "Ramesh Patel",
              party_gstin: null,
              state_type: "intrastate",
              taxable: 400000,
              cgst: 42500,
              sgst: 42500,
              igst: 0,
              total: 485000,
              payment_mode: "cash",
              paid_amount: 485000,
            },
          ],
          total_taxable: 400000,
          total_cgst: 42500,
          total_sgst: 42500,
          total_igst: 0,
          grand_total: 485000,
        });
      }
      if (cmd === "get_purchase_register_cmd") {
        return Promise.resolve({
          entries: [
            {
              invoice_no: "PUR/26-27/0004",
              date: "2026-11-27",
              party_name: "IFFCO Traders",
              party_gstin: null,
              state_type: "intrastate",
              taxable: 1500000,
              cgst: 0,
              sgst: 0,
              igst: 0,
              total: 1500000,
              payment_mode: "credit",
              paid_amount: 0,
            },
          ],
          total_taxable: 1500000,
          total_cgst: 0,
          total_sgst: 0,
          total_igst: 0,
          grand_total: 1500000,
        });
      }
      if (cmd === "get_daybook_payments_cmd") {
        return Promise.resolve([
          {
            id: 8,
            date: "2026-11-27",
            party_id: 2,
            party_name: "Suresh Verma",
            party_type: "customer",
            ref_id: "REC-008",
            debit: 0,
            credit: 715000,
            payment_mode: "upi_bank",
            remark: "Udhari jama",
          },
        ]);
      }
      return Promise.resolve([]);
    });
  });

  it("renders unified sales, purchases, and payments with 1-click Alter, Print, and WhatsApp actions", async () => {
    const onAlter = vi.fn();
    const onPrint = vi.fn();

    await act(async () => {
      root.render(
        <DayBookView
          settings={DEFAULT_SETTINGS}
          refreshTrigger={0}
          onPrintInvoice={onPrint}
          onAlterInvoice={onAlter}
          onNavigate={vi.fn()}
          t={translations.hi}
          lang="en"
        />
      );
    });

    await act(async () => {
      await Promise.resolve();
    });

    const view = container?.querySelector('[data-testid="daybook-view"]');
    expect(view).not.toBeNull();
    expect(view?.textContent).toContain("KK/26-27/0012");
    expect(view?.textContent).toContain("Ramesh Patel");
    expect(view?.textContent).toContain("PUR/26-27/0004");
    expect(view?.textContent).toContain("IFFCO Traders");
    expect(view?.textContent).toContain("Suresh Verma");

    const alterBtn = container?.querySelector('[data-testid="daybook-alter-KK/26-27/0012"]') as HTMLButtonElement;
    expect(alterBtn).not.toBeNull();
    await act(async () => {
      alterBtn.click();
    });
    expect(onAlter).toHaveBeenCalledWith("KK/26-27/0012", "sale");

    const waBtn = container?.querySelector('[data-testid="daybook-whatsapp-KK/26-27/0012"]') as HTMLButtonElement;
    await act(async () => {
      waBtn.click();
    });
    expect(onPrint).toHaveBeenCalledWith("KK/26-27/0012", "with_tax", true);
  });
});

// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { ReportsView } from "./ReportsView";
import { DEFAULT_SETTINGS } from "../types";
import { translations } from "../i18n";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: any[]) => mockInvoke(...args),
}));

describe("ReportsView EN language regression", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_sales_register_cmd") {
        return {
          total_taxable: 100000,
          total_tax: 5000,
          total_amount: 105000,
          entries: [
            {
              invoice_no: "KK/26-27/0001",
              date: "2026-06-01",
              party_name: "Ramesh Patel",
              party_gstin: null,
              taxable: 100000,
              cgst: 2500,
              sgst: 2500,
              igst: 0,
              total: 105000,
              payment_mode: "cash",
              status: "active",
            },
          ],
        };
      }
      if (cmd === "get_items_cmd" || cmd === "get_parties_cmd") return [];
      return null;
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("renders zero Devanagari characters in UI headers, summary chart, and action buttons when lang='en'", async () => {
    await act(async () => {
      root.render(
        <ReportsView
          settings={{ ...DEFAULT_SETTINGS, shopName: "QubiStock Agro Center" }}
          refreshTrigger={0}
          t={translations.en}
          lang="en"
          currentUser={{ id: 1, name: "Owner", role: "owner" }}
          onPrintInvoice={vi.fn()}
          onAlterInvoice={vi.fn()}
        />
      );
    });
    // Allow async report load to settle
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    const text = container.textContent || "";
    expect(text).toContain("Summary Chart");
    expect(text).toContain("With GST");
    expect(text).toContain("Taxable Value");
    expect(text).toContain("Avg. Bill Value");
    expect(text).toContain("Sales Entries");
    expect(text).toContain("Date / No");
    expect(text).toContain("Party / Item");
    expect(text).toContain("Mode / Print");
    expect(text).toContain("Cash");
    expect(text).toContain("Alter");
    expect(text).toContain("Cancel");
    expect(text).toContain("Simple");
    expect(text).not.toMatch(/[\u0900-\u097F]/);
  });

  it("renders dedicated KPIs, Profit columns, NO_HSN localization, and CSV exports on GST/HSN/Profit tabs", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_sales_register_cmd") {
        return {
          total_taxable: 100000,
          total_cgst: 2500,
          total_sgst: 2500,
          total_igst: 0,
          grand_total: 105000,
          entries: [],
        };
      }
      if (cmd === "get_gst_summary_cmd") {
        return {
          output_taxable: 200000,
          output_cgst: 5000,
          output_sgst: 5000,
          output_igst: 0,
          output_total_gst: 10000,
          input_taxable_eligible: 100000,
          input_taxable_ineligible: 0,
          input_cgst: 2500,
          input_sgst: 2500,
          input_igst: 0,
          input_total_gst: 5000,
          net_cgst_payable: 2500,
          net_sgst_payable: 2500,
          net_igst_payable: 0,
          net_total_payable: 5000,
        };
      }
      if (cmd === "get_hsn_summary_cmd") {
        return {
          items: [
            {
              hsn: "NO_HSN",
              item_names: "Urea Bag",
              base_unit: "bag",
              total_qty: 2000,
              taxable_value: 60000,
              cgst: 1500,
              sgst: 1500,
              igst: 0,
              total_tax: 3000,
              total_value: 63000,
            },
          ],
          total_taxable: 60000,
          total_tax: 3000,
          grand_total: 63000,
        };
      }
      if (cmd === "get_profit_report_cmd") {
        return {
          items: [
            {
              item_id: 1,
              item_name: "Hybrid Seed",
              base_unit: "pkt",
              qty_sold: 4000,
              taxable_sale: 120000,
              cost_amount: 80000,
              profit_without_gst: 40000,
              gross_sale: 126000,
              gross_profit: 46000,
              unit_sale_price: 30000,
              unit_cost: 20000,
              unit_profit: 10000,
              margin_percent: 33.33,
            },
          ],
          total_taxable_sale: 120000,
          total_cost: 80000,
          total_profit_without_gst: 40000,
          total_gross_sale: 126000,
          total_gross_profit: 46000,
          writeoff_loss: 5000,
          net_profit_after_writeoffs: 35000,
        };
      }
      if (cmd === "get_items_cmd" || cmd === "get_parties_cmd") return [];
      return null;
    });

    const createObjectUrlSpy = vi.fn(() => "blob:mock-url");
    const revokeObjectUrlSpy = vi.fn();
    (globalThis.URL as any).createObjectURL = createObjectUrlSpy;
    (globalThis.URL as any).revokeObjectURL = revokeObjectUrlSpy;
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    await act(async () => {
      root.render(
        <ReportsView
          settings={{ ...DEFAULT_SETTINGS, shopName: "QubiStock Agro Center" }}
          refreshTrigger={0}
          t={translations.en}
          lang="en"
          currentUser={{ id: 1, name: "Owner", role: "owner" }}
        />
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // Switch to GST tab -> verify own KPIs & CSV export
    await act(async () => {
      (container.querySelector('[data-testid="report-tab-gst_summary"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.textContent).toContain("₹2,100.00");
    expect(container.textContent).toContain("Net GST Payable");

    await act(async () => {
      (container.querySelector('[data-testid="report-csv-btn"]') as HTMLButtonElement).click();
    });
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);

    // Switch to HSN tab -> verify NO_HSN localized + CSV export
    await act(async () => {
      (container.querySelector('[data-testid="report-tab-hsn_summary"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.textContent).toContain("Other / No HSN");
    expect(container.textContent).toContain("₹630.00");

    await act(async () => {
      (container.querySelector('[data-testid="report-csv-btn"]') as HTMLButtonElement).click();
    });
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(2);

    // Switch to Profit tab -> verify dedicated KPIs & columns + CSV export
    await act(async () => {
      (container.querySelector('[data-testid="report-tab-profit_report"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    const profitText = container.textContent || "";
    expect(profitText).toContain("Total Revenue");
    expect(profitText).toContain("Gross Profit");
    expect(profitText).toContain("Write-Off Loss");
    expect(profitText).toContain("Net Profit After Write-Offs");
    expect(profitText).toContain("Qty Sold");
    expect(profitText).toContain("33.33%");
    expect(profitText).toContain("₹350.00");

    await act(async () => {
      (container.querySelector('[data-testid="report-csv-btn"]') as HTMLButtonElement).click();
    });
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(3);

    anchorClickSpy.mockRestore();
  });

  it("localizes Expiry & Write-Offs tab in Hindi mode without English label leaks", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_expired_batches_cmd" || cmd === "get_near_expiry_batches_cmd" || cmd === "get_expiry_writeoff_report_cmd") {
        return [];
      }
      if (cmd === "get_items_cmd" || cmd === "get_parties_cmd") return [];
      return { entries: [], total_taxable: 0, total_cgst: 0, total_sgst: 0, total_igst: 0, grand_total: 0 };
    });

    await act(async () => {
      root.render(
        <ReportsView
          settings={{ ...DEFAULT_SETTINGS, shopName: "QubiStock Agro Center" }}
          refreshTrigger={0}
          t={translations.hi}
          lang="hi"
          currentUser={{ id: 1, name: "Owner", role: "owner" }}
        />
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    await act(async () => {
      (container.querySelector('[data-testid="report-tab-expiry_writeoffs"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    const hiText = container.textContent || "";
    expect(hiText).toContain("स्टॉक में एक्सपायर्ड बैच");
    expect(hiText).toContain("60 दिनों में एक्सपायर होने वाले");
    expect(hiText).toContain("अनुमानित राइट-ऑफ नुकसान");
    expect(hiText).toContain("एक्सपायरी राइट-ऑफ नुकसान रजिस्टर");
    expect(hiText).not.toContain("Expired Batches in Stock");
    expect(hiText).not.toContain("Expiry Write-Off Loss Register");
  });
});

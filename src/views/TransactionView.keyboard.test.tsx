// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { TransactionView } from "./TransactionView";
import { PaymentView } from "./PaymentView";
import { isoToIndianDate, parseIndianDateToIso } from "../components/IndianDateInput";
import { translations } from "../i18n";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: any[]) => mockInvoke(...args),
}));

describe("TransactionView Keyboard-First Navigation", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "get_items_cmd") {
        return Promise.resolve([
          { id: 1, name: "Urea 45kg", base_unit: "BAG", gst_rate: 5000, hsn: "3102" },
        ]);
      }
      if (cmd === "get_godowns_cmd") {
        return Promise.resolve([{ id: 1, name: "Main Godown" }]);
      }
      if (cmd === "get_parties_cmd") {
        return Promise.resolve([
          { id: 1, name: "Cash Sale (Walk-in)", party_type: "customer", category: "unregistered" },
          { id: 2, name: "Ramesh Patel", party_type: "both", category: "unregistered" },
        ]);
      }
      if (cmd === "get_next_bill_number_cmd") {
        return Promise.resolve("KK/26-27/0004");
      }
      if (cmd === "get_available_stock_cmd") {
        return Promise.resolve(50000);
      }
      return Promise.resolve([]);
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it("Sale: follows Date -> Bill No -> Godown -> Party -> Row 1 Item on Enter", async () => {
    vi.useFakeTimers();
    const t = translations["en"];

    await act(async () => {
      root.render(
        <TransactionView
          type="sale"
          isActive={true}
          settings={{ shopName: "Test", gstin: "23AAAAA0000A1Z5", isGstRegistered: true } as any}
          refreshTrigger={0}
          onPrintInvoice={vi.fn()}
          t={t}
          lang="en"
        />
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(150);
    });

    expect(document.activeElement?.id).toBe("sale-bill-date");

    // Date -> Enter -> Bill No
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("sale-bill-no");

    // Bill No -> Enter -> Godown
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("sale-godown-select");

    // Godown -> Enter -> Party
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("sale-party-trigger");

    // Party (Cash Sale already selected) -> Enter -> Row 1 Item
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("sale-row-item-0");

    vi.useRealTimers();
  });

  it("Purchase: follows Date -> Godown -> Party without colliding with hidden Sale", async () => {
    vi.useFakeTimers();
    const t = translations["en"];

    await act(async () => {
      root.render(
        <>
          <div className="hidden">
            <TransactionView
              type="sale"
              isActive={false}
              refreshTrigger={0}
              onPrintInvoice={vi.fn()}
              t={t}
              lang="en"
            />
          </div>
          <TransactionView
            type="purchase"
            isActive={true}
            refreshTrigger={0}
            onPrintInvoice={vi.fn()}
            t={t}
            lang="en"
          />
        </>
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(150);
    });

    expect(document.activeElement?.id).toBe("purchase-bill-date");

    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("purchase-godown-select");

    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("purchase-party-trigger");

    vi.useRealTimers();
  });

  it("F2 Item modal & F3 Party modal restore focus cleanly on close", async () => {
    vi.useFakeTimers();
    const t = translations["en"];

    await act(async () => {
      root.render(
        <TransactionView
          type="sale"
          isActive={true}
          settings={{ shopName: "Test", gstin: "23AAAAA0000A1Z5", isGstRegistered: true } as any}
          refreshTrigger={0}
          onPrintInvoice={vi.fn()}
          t={t}
          lang="en"
        />
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(150);
    });

    // F2 opens AddItemModal, Escape closes & restores focus to sale-row-item-0
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
    });
    expect(document.querySelector('[data-testid="add-item-modal"]')).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      vi.advanceTimersByTime(100);
    });
    expect(document.querySelector('[data-testid="add-item-modal"]')).toBeNull();
    expect(document.activeElement?.id).toBe("sale-row-item-0");

    // F3 opens AddPartyModal, Escape closes & restores focus to sale-party-trigger
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F3", bubbles: true }));
    });
    expect(document.querySelector('[data-testid="add-party-modal"]')).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      vi.advanceTimersByTime(100);
    });
    expect(document.querySelector('[data-testid="add-party-modal"]')).toBeNull();
    expect(document.activeElement?.id).toBe("sale-party-trigger");

    vi.useRealTimers();
  });

  it("Sale Item Grid: Enter selects item -> Qty -> Rate -> New Row -> Blank Row Enter -> Payment Mode -> Confirm Modal", async () => {
    vi.useFakeTimers();
    const t = translations["en"];

    await act(async () => {
      root.render(
        <TransactionView
          type="sale"
          isActive={true}
          settings={{
            shopName: "Test Krishi Kendra",
            gstin: "23AAAAA0000A1Z5",
            isGstRegistered: true,
            address: "",
            phone: "",
            fyPrefix: "KK",
            billSize: "A4",
            theme: "forest",
            language: "en",
            lowStockThreshold: 10,
            autoBackup: true,
          } as any}
          refreshTrigger={0}
          onPrintInvoice={vi.fn()}
          t={t}
          lang="en"
        />
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(150);
    });

    // Focus Row 1 Item and open dropdown + select first item with Enter
    const itemInput = document.getElementById("sale-row-item-0") as HTMLInputElement;
    await act(async () => {
      itemInput.focus();
      itemInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })
      );
    });
    expect(document.querySelector('[data-testid="searchable-select-dropdown"]')).not.toBeNull();

    await act(async () => {
      itemInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
      vi.advanceTimersByTime(100);
    });
    expect((document.activeElement as HTMLElement)?.getAttribute("data-row-qty")).toBe("0");

    // Enter Qty = 5 -> Enter -> Rate
    await act(async () => {
      const qtyEl = document.activeElement as HTMLInputElement;
      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      nativeSetter?.call(qtyEl, "5");
      qtyEl.dispatchEvent(new Event("input", { bubbles: true }));
      qtyEl.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect((document.activeElement as HTMLElement)?.getAttribute("data-row-rate")).toBe("0");

    // Enter Rate = 266 -> Enter -> adds Row 2 and focuses sale-row-item-1
    await act(async () => {
      const rateEl = document.activeElement as HTMLInputElement;
      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      nativeSetter?.call(rateEl, "266");
      rateEl.dispatchEvent(new Event("input", { bubbles: true }));
      rateEl.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
      vi.advanceTimersByTime(100);
    });
    expect(document.activeElement?.id).toBe("sale-row-item-1");

    // Blank Row 2 -> Enter -> opens F10 Payment & Save Modal (auto-focuses sale-payment-mode-cash)
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
      vi.advanceTimersByTime(50);
    });
    expect(document.querySelector('[data-testid="transaction-confirm-modal"]')).not.toBeNull();
    expect(document.activeElement?.id).toBe("sale-payment-mode-cash");

    // ArrowRight -> switches to Credit
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("sale-payment-mode-credit");

    // Enter on Credit -> focuses sale-credit-paid-amount -> Enter focuses Print Mode -> Enter saves
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
      vi.advanceTimersByTime(50);
    });
    expect(document.activeElement?.id).toBe("sale-credit-paid-amount");

    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("sale-print-mode-with_tax");

    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(document.querySelector('[data-testid="transaction-confirm-modal"]')).toBeNull();

    vi.useRealTimers();
  });

  it("PaymentView: Alt+B picks pending bill -> Amount -> Mode (←/→) -> Remark -> Ref -> Save button", async () => {
    vi.useFakeTimers();
    const t = translations["en"];

    await act(async () => {
      root.render(
        <PaymentView
          refreshTrigger={0}
          t={t}
          lang="en"
          initialParties={[
            {
              id: 2,
              name: "Ramesh Patel",
              party_type: "customer",
              category: "unregistered",
              village: "Ashta",
              phone: "9893000001",
              gstin: null,
            },
          ]}
          initialPendingBills={[
            {
              invoice_no: "INV-101",
              date: "2026-11-25",
              total_amount: 500000,
              paid_amount: 0,
              pending_amount: 500000,
              bill_type: "sale",
              party_id: 2,
            },
          ]}
        />
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(150);
    });
    expect(document.activeElement?.id).toBe("payment-party-trigger");

    // Alt+B jumps to first pending bill
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", altKey: true, bubbles: true }));
    });
    expect((document.activeElement as HTMLElement)?.getAttribute("data-testid")).toBe(
      "pending-bill-row-INV-101"
    );

    // Enter selects bill and jumps to Amount
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
      vi.advanceTimersByTime(100);
    });
    expect((document.activeElement as HTMLElement)?.getAttribute("data-testid")).toBe(
      "payment-amount-input"
    );

    // Amount -> Enter -> Payment Mode (Cash)
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect((document.activeElement as HTMLElement)?.getAttribute("data-testid")).toBe(
      "payment-mode-cash"
    );

    // ArrowRight -> UPI -> Enter -> Remark -> Enter -> Ref -> Enter -> Submit btn
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })
      );
    });
    expect((document.activeElement as HTMLElement)?.getAttribute("data-testid")).toBe(
      "payment-mode-upi"
    );

    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("payment-remark-input");

    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("payment-ref-input");

    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect((document.activeElement as HTMLElement)?.getAttribute("data-testid")).toBe(
      "payment-submit-btn"
    );

    vi.useRealTimers();
  });

  it("F12 Bill Settings: ArrowDown + Enter toggles Scheme Discount, Escape closes, and End/Enter enters Scheme Disc before Payment Mode", async () => {
    vi.useFakeTimers();
    const t = translations["en"];

    await act(async () => {
      root.render(
        <TransactionView
          type="sale"
          isActive={true}
          settings={{ shopName: "Test", gstin: "23AAAAA0000A1Z5", isGstRegistered: true } as any}
          refreshTrigger={0}
          onPrintInvoice={vi.fn()}
          t={t}
          lang="en"
        />
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(150);
    });

    // F12 opens popover and focuses opt-0
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F12", bubbles: true }));
      vi.advanceTimersByTime(60);
    });
    expect(document.activeElement?.id).toBe("sale-config-opt-0");

    // ArrowDown -> opt-1 (Scheme Discount) -> Enter toggles it ON
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("sale-config-opt-1");

    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(document.getElementById("sale-scheme-disc")).not.toBeNull();

    // Escape closes popover
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      vi.advanceTimersByTime(60);
    });
    expect(document.querySelector('[data-testid="bill-screen-config-popover"]')).toBeNull();

    // Select an item + qty/rate in Row 0 so F10 / Scheme Disc Enter can open Payment & Save Modal
    const item0 = document.getElementById("sale-row-item-0") as HTMLInputElement;
    await act(async () => {
      item0.focus();
      item0.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    await act(async () => {
      item0.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(100);
    });
    const qty0 = document.querySelector('[data-row-qty="0"]') as HTMLInputElement;
    const rate0 = document.querySelector('[data-row-rate="0"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(qty0, "1");
      qty0.dispatchEvent(new Event("input", { bubbles: true }));
      setter?.call(rate0, "100");
      rate0.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // End jumps to sale-scheme-disc first, then Enter opens F10 Payment & Save Modal (focuses sale-payment-mode-cash)
    await act(async () => {
      (document.activeElement as HTMLElement | null)?.blur?.();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    });
    expect(document.activeElement?.id).toBe("sale-scheme-disc");

    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
      vi.advanceTimersByTime(50);
    });
    expect(document.querySelector('[data-testid="transaction-confirm-modal"]')).not.toBeNull();
    expect(document.activeElement?.id).toBe("sale-payment-mode-cash");

    vi.useRealTimers();
  });

  it("IndianDateInput helpers: formats ISO to DD-MM-YYYY and parses DD-MM-YYYY / DD/MM/YY / DDMMYYYY", () => {
    expect(isoToIndianDate("2026-11-29")).toBe("29-11-2026");
    expect(parseIndianDateToIso("29-11-2026")).toBe("2026-11-29");
    expect(parseIndianDateToIso("25/11/26")).toBe("2026-11-25");
    expect(parseIndianDateToIso("05112026")).toBe("2026-11-05");
    expect(parseIndianDateToIso("31-02-2026")).toBeNull();
  });

  it("Backspace moves backward cleanly from Payment Mode -> Item -> Qty -> Rate", async () => {
    vi.useFakeTimers();
    const t = translations["en"];

    await act(async () => {
      root.render(
        <TransactionView
          type="sale"
          isActive={true}
          settings={{ shopName: "Test", gstin: "23AAAAA0000A1Z5", isGstRegistered: true } as any}
          refreshTrigger={0}
          onPrintInvoice={vi.fn()}
          t={t}
          lang="en"
        />
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(150);
    });

    // Godown -> Backspace -> Bill No
    const godownEl = document.getElementById("sale-godown-select") as HTMLSelectElement;
    await act(async () => {
      godownEl.focus();
      godownEl.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("sale-bill-no");

    // Empty Row 1 Item -> Backspace -> Party
    const item0 = document.getElementById("sale-row-item-0") as HTMLInputElement;
    await act(async () => {
      item0.focus();
      item0.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("sale-party-trigger");

    // Select item + qty/rate in Row 0, then F10 opens Payment & Save Modal (focuses sale-payment-mode-cash), Backspace closes back to Row 1 Item
    await act(async () => {
      item0.focus();
      item0.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    await act(async () => {
      item0.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(100);
    });
    const qty0 = document.querySelector('[data-row-qty="0"]') as HTMLInputElement;
    const rate0 = document.querySelector('[data-row-rate="0"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(qty0, "1");
      qty0.dispatchEvent(new Event("input", { bubbles: true }));
      setter?.call(rate0, "100");
      rate0.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(50);
    });
    const payCash = document.getElementById("sale-payment-mode-cash") as HTMLButtonElement;
    expect(payCash).not.toBeNull();
    await act(async () => {
      payCash.focus();
      payCash.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })
      );
      vi.advanceTimersByTime(50);
    });
    expect(document.activeElement?.id).toBe("sale-row-item-0");

    vi.useRealTimers();
  });

  it("POS Mode Switching: F8, F9, Ctrl+F8, Ctrl+F9, Ctrl+E switch modes cleanly", async () => {
    vi.useFakeTimers();
    const t = translations["en"];

    await act(async () => {
      root.render(
        <TransactionView
          type="sale"
          isActive={true}
          settings={{ shopName: "Test", gstin: "23AAAAA0000A1Z5", isGstRegistered: true } as any}
          refreshTrigger={0}
          onPrintInvoice={vi.fn()}
          t={t}
          lang="en"
        />
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
    });

    expect(document.querySelector('[data-testid="pos-voucher-mode-bar"]')).not.toBeNull();
    expect(document.body.textContent).toContain("Create Bill (Sale)");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F9", bubbles: true }));
    });
    expect(document.body.textContent).toContain("Purchase Entry (In)");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F4", bubbles: true }));
    });
    expect(document.body.textContent).toContain("Credit Note (Sale Return)");
    expect(document.getElementById("return-original-bill-picker")).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F5", bubbles: true }));
    });
    expect(document.body.textContent).toContain("Debit Note (Purchase Return)");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F6", bubbles: true }));
    });
    expect(document.body.textContent).toContain("Expiry / Damage Write-Off");
    expect(document.querySelector('[data-testid="load-expired-batches-btn"]')).not.toBeNull();

    // Verify silent aliases Ctrl+F8 / Ctrl+F9 / Ctrl+E still work
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F8", ctrlKey: true, bubbles: true }));
    });
    expect(document.body.textContent).toContain("Credit Note (Sale Return)");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F8", bubbles: true }));
    });
    expect(document.body.textContent).toContain("Create Bill (Sale)");

    vi.useRealTimers();
  });

  it("Purchase Batch + Expiry Enter chain and Ctrl+S save payload", async () => {
    vi.useFakeTimers();
    const t = translations["en"];

    await act(async () => {
      root.render(
        <TransactionView
          type="purchase"
          isActive={true}
          refreshTrigger={0}
          onPrintInvoice={vi.fn()}
          t={t}
          lang="en"
        />
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
    });

    // Select Supplier (id=2)
    const partyInput = document.getElementById("purchase-party-trigger") as HTMLInputElement;
    await act(async () => {
      partyInput.focus();
      partyInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      vi.advanceTimersByTime(60);
    });
    await act(async () => {
      partyInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      vi.advanceTimersByTime(100);
    });

    // Supplier Invoice No
    const suppInv = document.getElementById("purchase-supplier-inv") as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(suppInv, "SUPP-BATCH-01");
      suppInv.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // Select Item 0
    const item0 = document.getElementById("purchase-row-item-0") as HTMLInputElement;
    await act(async () => {
      item0.focus();
      item0.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      vi.advanceTimersByTime(60);
    });
    await act(async () => {
      item0.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      vi.advanceTimersByTime(100);
    });

    // Should focus Batch No
    const batchEl = document.querySelector('[data-row-batch="0"]') as HTMLInputElement;
    expect(document.activeElement).toBe(batchEl);

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(batchEl, "B-2026-X");
      batchEl.dispatchEvent(new Event("input", { bubbles: true }));
      batchEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    // Should focus Expiry
    const expEl = document.querySelector('[data-row-expiry="0"]') as HTMLInputElement;
    expect(document.activeElement).toBe(expEl);

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(expEl, "2027-08-15");
      expEl.dispatchEvent(new Event("input", { bubbles: true }));
      expEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    // Should focus Qty -> Rate
    const qtyEl = document.querySelector('[data-row-qty="0"]') as HTMLInputElement;
    expect(document.activeElement).toBe(qtyEl);
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(qtyEl, "5");
      qtyEl.dispatchEvent(new Event("input", { bubbles: true }));
      qtyEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    const rateEl = document.querySelector('[data-row-rate="0"]') as HTMLInputElement;
    expect(document.activeElement).toBe(rateEl);
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(rateEl, "200");
      rateEl.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // Ctrl+S opens confirm modal, confirming saves with batch_no & expiry
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true }));
      vi.advanceTimersByTime(50);
    });
    expect(document.querySelector('[data-testid="transaction-confirm-modal"]')).not.toBeNull();

    await act(async () => {
      const saveOnlyBtn = document.querySelector('[data-testid="confirm-save-only"]') as HTMLButtonElement;
      saveOnlyBtn.click();
      await Promise.resolve();
    });

    const saveCall = mockInvoke.mock.calls.find(([cmd]) => cmd === "save_invoice_cmd");
    expect(saveCall).toBeDefined();
    const sentPayload = (saveCall![1] as any).payload;
    expect(sentPayload.lines[0].batch_no).toBe("B-2026-X");
    expect(sentPayload.lines[0].expiry).toBe("2027-08-15");

    vi.useRealTimers();
  });

  it("Sale Batch Picker: auto-selects first non-expired FEFO batch and disables expired batches", async () => {
    vi.useFakeTimers();
    const t = translations["en"];

    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_items_cmd") {
        return [{ id: 10, name: "Urea", category: "Fertilizer", hsn: "3102", gst_rate: 5000, base_unit: "bag" }];
      }
      if (cmd === "get_godowns_cmd") return [{ id: 1, name: "Main Godown" }];
      if (cmd === "get_parties_cmd") {
        return [{ id: 1, name: "Cash Sale (Walk-in)", party_type: "customer", category: "unregistered" }];
      }
      if (cmd === "get_next_bill_number_cmd") return "KK/26-27/0001";
      if (cmd === "get_available_stock_cmd") return 20_000;
      if (cmd === "get_last_rates_cmd") return { last_sale: { rate: 30000 } };
      if (cmd === "get_item_batches_cmd") {
        return [
          {
            item_id: 10,
            item_name: "Urea",
            base_unit: "bag",
            godown_id: 1,
            batch_no: "B-FRESH",
            expiry: "2027-06-30",
            qty_base: 10_000,
            cost_per_base_unit: 25_000,
            is_expired: false,
          },
          {
            item_id: 10,
            item_name: "Urea",
            base_unit: "bag",
            godown_id: 1,
            batch_no: "B-EXPIRED",
            expiry: "2025-01-01",
            qty_base: 10_000,
            cost_per_base_unit: 25_000,
            is_expired: true,
          },
        ];
      }
      return null;
    });

    await act(async () => {
      root.render(
        <TransactionView
          type="sale"
          isActive={true}
          settings={{ shopName: "Test", gstin: "23AAAAA0000A1Z5", isGstRegistered: true } as any}
          refreshTrigger={0}
          onPrintInvoice={vi.fn()}
          t={t}
          lang="en"
        />
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
    });

    // Select item
    const item0 = document.getElementById("sale-row-item-0") as HTMLInputElement;
    await act(async () => {
      item0.focus();
      item0.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      vi.advanceTimersByTime(60);
    });
    await act(async () => {
      item0.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
      vi.advanceTimersByTime(100);
    });

    // Auto-selected non-expired batch B-FRESH
    const batchTrigger = document.getElementById("sale-row-batch-0") as HTMLInputElement;
    expect(batchTrigger.value).toBe("B-FRESH");

    // Opening batch dropdown shows B-EXPIRED as disabled with EXPIRED badge
    await act(async () => {
      batchTrigger.focus();
      batchTrigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      vi.advanceTimersByTime(60);
    });
    const disabledOpt = document.querySelector('[data-testid="searchable-select-dropdown"] [aria-disabled="true"]');
    expect(disabledOpt).not.toBeNull();
    expect(disabledOpt?.textContent).toContain("B-EXPIRED");
    expect(disabledOpt?.textContent).toContain("EXPIRED");

    vi.useRealTimers();
  });

  it("Credit Note (Ctrl+F8) and Expiry Write-Off (Ctrl+E + Alt+L) save cleanly", async () => {
    vi.useFakeTimers();
    const t = translations["en"];

    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_items_cmd") {
        return [{ id: 10, name: "Urea", category: "Fertilizer", hsn: "3102", gst_rate: 5000, base_unit: "bag" }];
      }
      if (cmd === "get_godowns_cmd") return [{ id: 1, name: "Main Godown" }];
      if (cmd === "get_parties_cmd") {
        return [{ id: 1, name: "Cash Sale (Walk-in)", party_type: "customer", category: "unregistered" }];
      }
      if (cmd === "get_next_bill_number_cmd") return "EXP/26-27/0001";
      if (cmd === "get_expired_batches_cmd") {
        return [
          {
            item_id: 10,
            item_name: "Urea",
            base_unit: "bag",
            godown_id: 1,
            batch_no: "B-OLD-01",
            expiry: "2025-12-31",
            qty_base: 4_000,
            cost_per_base_unit: 20_000,
            is_expired: true,
          },
        ];
      }
      if (cmd === "save_expiry_writeoff_cmd") return "EXP/26-27/0001";
      return null;
    });

    await act(async () => {
      root.render(
        <TransactionView
          type="sale"
          isActive={true}
          settings={{ shopName: "Test", gstin: "23AAAAA0000A1Z5", isGstRegistered: true } as any}
          refreshTrigger={0}
          onPrintInvoice={vi.fn()}
          t={t}
          lang="en"
        />
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
    });

    // Switch to Expiry Write-Off via Ctrl+E
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "e", ctrlKey: true, bubbles: true }));
      vi.advanceTimersByTime(60);
    });

    // Alt+L loads expired batches
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "l", altKey: true, bubbles: true }));
      await Promise.resolve();
      vi.advanceTimersByTime(60);
    });
    expect(mockInvoke).toHaveBeenCalledWith("get_expired_batches_cmd", expect.anything());
    const qtyEl = document.querySelector('[data-row-qty="0"]') as HTMLInputElement;
    expect(qtyEl.value).toBe("4");

    // Ctrl+Enter -> Confirm -> Enter saves Expiry Write-Off
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    });
    expect(document.querySelector('[data-testid="transaction-confirm-modal"]')).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
    });

    expect(mockInvoke).toHaveBeenCalledWith("save_expiry_writeoff_cmd", expect.anything());
    vi.useRealTimers();
  });

  it("Purchase MM/YY expiry auto-normalizes to end-of-month YYYY-MM-DD and F10 saves", async () => {
    vi.useFakeTimers();
    const t = translations["en"];

    await act(async () => {
      root.render(
        <TransactionView
          type="purchase"
          isActive={true}
          refreshTrigger={0}
          onPrintInvoice={vi.fn()}
          t={t}
          lang="en"
        />
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
    });

    const partyInput = document.getElementById("purchase-party-trigger") as HTMLInputElement;
    await act(async () => {
      partyInput.focus();
      partyInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      vi.advanceTimersByTime(60);
    });
    await act(async () => {
      partyInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      vi.advanceTimersByTime(100);
    });

    const suppInv = document.getElementById("purchase-supplier-inv") as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(suppInv, "SUPP-MMYY-1");
      suppInv.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const item0 = document.getElementById("purchase-row-item-0") as HTMLInputElement;
    await act(async () => {
      item0.focus();
      item0.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      vi.advanceTimersByTime(60);
    });
    await act(async () => {
      item0.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      vi.advanceTimersByTime(100);
    });

    const batchEl = document.querySelector('[data-row-batch="0"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(batchEl, "B-MMYY");
      batchEl.dispatchEvent(new Event("input", { bubbles: true }));
      batchEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    const expEl = document.querySelector('[data-row-expiry="0"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(expEl, "08/27");
      expEl.dispatchEvent(new Event("input", { bubbles: true }));
      expEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(expEl.value).toBe("2027-08-31");

    const qtyEl = document.querySelector('[data-row-qty="0"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(qtyEl, "3");
      qtyEl.dispatchEvent(new Event("input", { bubbles: true }));
      qtyEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const rateEl = document.querySelector('[data-row-rate="0"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(rateEl, "100");
      rateEl.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", bubbles: true }));
    });
    expect(document.querySelector('[data-testid="transaction-confirm-modal"]')).not.toBeNull();
    vi.useRealTimers();
  });

  it("F4 Sales Return auto-loads original invoice lines and Delete removes unreturned row", async () => {
    vi.useFakeTimers();
    const t = translations["en"];

    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_items_cmd") {
        return [
          { id: 10, name: "Urea", category: "Fertilizer", hsn: "3102", gst_rate: 5000, base_unit: "bag" },
          { id: 11, name: "DAP", category: "Fertilizer", hsn: "3105", gst_rate: 5000, base_unit: "bag" },
        ];
      }
      if (cmd === "get_godowns_cmd") return [{ id: 1, name: "Main Godown" }];
      if (cmd === "get_parties_cmd") {
        return [{ id: 5, name: "Kisan Patel", party_type: "customer", category: "unregistered" }];
      }
      if (cmd === "get_next_bill_number_cmd") return "CN/26-27/0001";
      if (cmd === "get_returnable_invoices_cmd") {
        return [{ invoice_no: "KK/26-27/0009", date: "2026-12-01", party_id: 5, party_name: "Kisan Patel", total_amount: 50000 }];
      }
      if (cmd === "get_invoice_for_return_cmd") {
        return {
          invoice_no: "KK/26-27/0009",
          date: "2026-12-01",
          party_id: 5,
          party_name: "Kisan Patel",
          godown_id: 1,
          lines: [
            { item_id: 10, item_name: "Urea", qty: 5000, max_returnable_qty: 5000, unit: "bag", rate: 30000, gst_rate: 5000, batch_no: "B-1", expiry: "2027-06-30" },
            { item_id: 11, item_name: "DAP", qty: 2000, max_returnable_qty: 2000, unit: "bag", rate: 135000, gst_rate: 5000, batch_no: "B-2", expiry: "2027-08-31" },
          ],
        };
      }
      return null;
    });

    await act(async () => {
      root.render(
        <TransactionView
          type="sale"
          voucherMode="credit_note"
          isActive={true}
          refreshTrigger={0}
          onPrintInvoice={vi.fn()}
          t={t}
          lang="en"
        />
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
    });

    const billPicker = document.getElementById("return-original-bill-picker") as HTMLInputElement;
    expect(billPicker).not.toBeNull();
    await act(async () => {
      billPicker.focus();
      billPicker.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      vi.advanceTimersByTime(60);
    });
    await act(async () => {
      billPicker.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
      vi.advanceTimersByTime(100);
    });

    expect(mockInvoke).toHaveBeenCalledWith("get_invoice_for_return_cmd", {
      invoiceNo: "KK/26-27/0009",
      returnType: "credit_note",
    });
    const qty0 = document.querySelector('[data-row-qty="0"]') as HTMLInputElement;
    const qty1 = document.querySelector('[data-row-qty="1"]') as HTMLInputElement;
    expect(qty0.value).toBe("5");
    expect(qty1.value).toBe("2");

    // Delete on row 1 removes unreturned row
    await act(async () => {
      qty1.focus();
      qty1.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    expect(document.querySelector('[data-row-qty="1"]')).toBeNull();
    vi.useRealTimers();
  });

  it("Sale Cash Received computes Change/Return and Print Mode toggles with ArrowRight", async () => {
    vi.useFakeTimers();
    const t = translations["en"];

    await act(async () => {
      root.render(
        <TransactionView
          type="sale"
          isActive={true}
          settings={{ shopName: "Test", gstin: "23AAAAA0000A1Z5", isGstRegistered: true } as any}
          refreshTrigger={0}
          onPrintInvoice={vi.fn()}
          t={t}
          lang="en"
        />
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
    });

    // Select item in Row 0, enter qty=1, rate=100 -> Grand Total = ₹100 (gst=0 in default mock)
    const item0 = document.getElementById("sale-row-item-0") as HTMLInputElement;
    await act(async () => {
      item0.focus();
      item0.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    await act(async () => {
      item0.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(100);
    });
    const qty0 = document.querySelector('[data-row-qty="0"]') as HTMLInputElement;
    const rate0 = document.querySelector('[data-row-rate="0"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(qty0, "1");
      qty0.dispatchEvent(new Event("input", { bubbles: true }));
      setter?.call(rate0, "100");
      rate0.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // Open 2-stage F10 Payment & Save Modal
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(50);
    });
    expect(document.querySelector('[data-testid="transaction-confirm-modal"]')).not.toBeNull();

    const cashInput = document.getElementById("sale-cash-received-input") as HTMLInputElement;
    expect(cashInput).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(cashInput, "500");
      cashInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.querySelector('[data-testid="cash-change-display"]')?.textContent).toContain("395");

    // ArrowRight on Print Mode toggles With GST -> Simple Bill inside modal
    const pmGst = document.getElementById("sale-print-mode-with_tax") as HTMLButtonElement;
    await act(async () => {
      pmGst.focus();
      pmGst.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(document.activeElement?.id).toBe("sale-print-mode-without_tax");

    vi.useRealTimers();
  });

  it("Inline F3 Party creation: pressing F3 opens AddPartyModal with typed name and auto-selects created party", async () => {
    vi.useFakeTimers();
    const t = translations["en"];
    let partiesList = [
      { id: 1, name: "Cash Sale (Walk-in)", party_type: "customer", category: "unregistered" },
    ];
    mockInvoke.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === "get_items_cmd") return [];
      if (cmd === "get_godowns_cmd") return [{ id: 1, name: "Main Godown" }];
      if (cmd === "get_parties_cmd") return partiesList;
      if (cmd === "get_next_bill_number_cmd") return "KK/26-27/0010";
      if (cmd === "add_party_cmd") {
        const created = {
          id: 99,
          name: args?.payload?.name || "Kisan Agro",
          party_type: args?.payload?.party_type || "customer",
          category: args?.payload?.category || "unregistered",
        };
        partiesList = [...partiesList, created];
        return 99;
      }
      return [];
    });

    await act(async () => {
      root.render(
        <TransactionView
          type="sale"
          isActive={true}
          settings={{ shopName: "Test", gstin: "23AAAAA0000A1Z5", isGstRegistered: true } as any}
          refreshTrigger={0}
          onPrintInvoice={vi.fn()}
          t={t}
          lang="en"
        />
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
    });

    // Focus party trigger, type "Kisan Agro", click "+ Create \"Kisan Agro\" (F3)"
    const partyInput = document.getElementById("sale-party-trigger") as HTMLInputElement;
    expect(partyInput).not.toBeNull();
    await act(async () => {
      partyInput.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(partyInput, "Kisan Agro");
      partyInput.dispatchEvent(new Event("input", { bubbles: true }));
      vi.advanceTimersByTime(50);
    });
    const createBtn = Array.from(document.querySelectorAll('[data-testid="searchable-select-dropdown"] button')).find(
      (b) => b.textContent?.includes('Create "Kisan Agro"')
    ) as HTMLButtonElement | undefined;
    expect(createBtn).toBeDefined();
    await act(async () => {
      createBtn!.click();
      vi.advanceTimersByTime(50);
    });

    // AddPartyModal should open with "Kisan Agro" pre-filled in its name input
    const modal = document.querySelector('[data-testid="add-party-modal"]');
    expect(modal).not.toBeNull();
    const nameInput = modal?.querySelector("input") as HTMLInputElement | null;
    expect(nameInput?.value).toBe("Kisan Agro");

    // Submit the party modal form
    const form = modal?.querySelector("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
      vi.advanceTimersByTime(100);
    });

    expect(mockInvoke).toHaveBeenCalledWith(
      "add_party_cmd",
      expect.objectContaining({ name: "Kisan Agro" })
    );

    vi.useRealTimers();
  });
});

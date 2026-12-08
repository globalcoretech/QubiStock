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

    // Blank Row 2 -> Enter -> exits grid to Payment Mode (sale-payment-mode-cash)
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("sale-payment-mode-cash");

    // ArrowRight -> switches to Credit
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("sale-payment-mode-credit");

    // Enter on Credit -> focuses sale-credit-paid-amount -> Enter opens Confirm Modal
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("sale-credit-paid-amount");

    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(document.querySelector('[data-testid="transaction-confirm-modal"]')).not.toBeNull();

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

    // End jumps to sale-scheme-disc first, then Enter moves to sale-payment-mode-cash
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    });
    expect(document.activeElement?.id).toBe("sale-scheme-disc");

    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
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

    // Payment Mode -> Backspace -> Row 1 Item
    const payCash = document.getElementById("sale-payment-mode-cash") as HTMLButtonElement;
    await act(async () => {
      payCash.focus();
      payCash.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement?.id).toBe("sale-row-item-0");

    vi.useRealTimers();
  });
});

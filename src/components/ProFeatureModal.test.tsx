// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { ProFeatureModal } from "./ProFeatureModal";
import { ItemsView } from "../views/ItemsView";
import { translations } from "../i18n";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: any[]) => mockInvoke(...args),
}));

describe("ProFeatureModal & Safe Master Delete/Archive", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockInvoke.mockReset();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("renders ProFeatureModal with text-white header, machine code, and pre-filled WhatsApp unlock URL", async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <ProFeatureModal
          isOpen={true}
          featureId="gstr_json_export"
          onClose={onClose}
          machineCode="QS-1111-2222-3333"
          shopName="Kisan Agro Kendra"
          lang="en"
        />
      );
    });

    const modal = container.querySelector('[data-testid="pro-feature-modal"]');
    expect(modal).not.toBeNull();
    const heading = modal?.querySelector("h2");
    expect(heading?.className).toContain("text-white");
    expect(heading?.textContent).toContain("1-Click GSTR-1 / GSTR-3B JSON");

    const codeEl = container.querySelector('[data-testid="pro-modal-machine-code"]');
    expect(codeEl?.textContent).toBe("QS-1111-2222-3333");

    const unlockBtn = container.querySelector(
      '[data-testid="pro-unlock-whatsapp-btn"]'
    ) as HTMLButtonElement;
    expect(unlockBtn).not.toBeNull();

    await act(async () => {
      unlockBtn.click();
    });

    expect(mockInvoke).toHaveBeenCalledWith("open_external_url_cmd", {
      url: expect.stringContaining("https://wa.me/?text="),
    });
    const calledUrl = decodeURIComponent(mockInvoke.mock.calls[0][1].url);
    expect(calledUrl).toContain("Kisan Agro Kendra");
    expect(calledUrl).toContain("QS-1111-2222-3333");
    expect(calledUrl).toContain("1-Click GSTR-1 / GSTR-3B JSON");

    // Esc closes modal
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("offers 1-click Archive when deleting an item with transactions in ItemsView", async () => {
    const sampleItems = [
      {
        id: 10,
        name: "Urea 45kg",
        hsn: "3102",
        gst_status: "taxable",
        gst_rate: 5,
        unit: "bag",
        alt_unit: null,
        alt_factor: 1,
        min_stock_level: 5,
        is_active: 1,
        created_at: "2026-06-01",
      },
      {
        id: 11,
        name: "Unused Seed",
        hsn: "1209",
        gst_status: "exempt",
        gst_rate: 0,
        unit: "pkt",
        alt_unit: null,
        alt_factor: 1,
        min_stock_level: 0,
        is_active: 1,
        created_at: "2026-06-01",
      },
    ];

    mockInvoke.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "get_items_cmd") return sampleItems;
      if (cmd === "delete_or_archive_item_cmd") {
        if (args.id === 10 && !args.archiveIfUsed) {
          throw new Error("Item has existing transactions. Archive it instead.");
        }
        if (args.id === 10 && args.archiveIfUsed) {
          return {
            action: "archived",
            message: "Item archived safely.",
          };
        }
        if (args.id === 11) {
          return {
            action: "deleted",
            message: "Item permanently deleted.",
          };
        }
      }
      return null;
    });

    await act(async () => {
      root.render(
        <ItemsView
          refreshTrigger={0}
          t={translations.en}
          lang="en"
          currentUser={{ id: 1, name: "Owner", role: "owner" }}
        />
      );
    });

    // 1. Delete item 10 -> blocked -> shows archive confirm banner
    const del10 = container.querySelector('[data-testid="delete-item-btn-10"]') as HTMLButtonElement;
    expect(del10).not.toBeNull();
    await act(async () => {
      del10.click();
    });

    expect(mockInvoke).toHaveBeenCalledWith("delete_or_archive_item_cmd", {
      id: 10,
      archiveIfUsed: false,
    });
    const banner = container.querySelector('[data-testid="archive-item-confirm-banner"]');
    expect(banner).not.toBeNull();

    // 2. Click confirm archive -> calls with archiveIfUsed: true
    const confirmArchive = container.querySelector(
      '[data-testid="confirm-archive-item-btn"]'
    ) as HTMLButtonElement;
    expect(confirmArchive).not.toBeNull();
    await act(async () => {
      confirmArchive.click();
    });

    expect(mockInvoke).toHaveBeenCalledWith("delete_or_archive_item_cmd", {
      id: 10,
      archiveIfUsed: true,
    });
    expect(container.querySelector('[data-testid="archive-item-confirm-banner"]')).toBeNull();

    // 3. Delete unused item 11 -> hard deleted without archive banner
    const del11 = container.querySelector('[data-testid="delete-item-btn-11"]') as HTMLButtonElement;
    await act(async () => {
      del11.click();
    });
    expect(mockInvoke).toHaveBeenCalledWith("delete_or_archive_item_cmd", {
      id: 11,
      archiveIfUsed: false,
    });
    expect(container.querySelector('[data-testid="archive-item-confirm-banner"]')).toBeNull();
  });
});

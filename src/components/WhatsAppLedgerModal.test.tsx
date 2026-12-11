// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { WhatsAppLedgerModal } from "./WhatsAppLedgerModal";
import { PartyStatement } from "../types";

const mockOpenWhatsAppChat = vi.fn().mockResolvedValue(undefined);
const mockCopyFileToClipboard = vi.fn().mockResolvedValue(true);
const mockOpenFileInExplorer = vi.fn().mockResolvedValue(undefined);
const mockExportPartyLedgerPdf = vi.fn().mockResolvedValue({
  success: true,
  message: "ok",
  pdf_path: "C:\\Mock\\Ledger_Ramesh_2026-12-11.pdf",
  filename: "Ledger_Ramesh_2026-12-11.pdf",
  directory: "C:\\Mock",
});
const mockGenerateBytes = vi.fn().mockResolvedValue(new Uint8Array([37, 80, 68, 70]));

vi.mock("../utils/whatsappService", async () => {
  const actual = await vi.importActual<typeof import("../utils/whatsappService")>("../utils/whatsappService");
  return {
    ...actual,
    openWhatsAppChat: (...args: any[]) => mockOpenWhatsAppChat(...args),
    copyFileToClipboard: (...args: any[]) => mockCopyFileToClipboard(...args),
    openFileInExplorer: (...args: any[]) => mockOpenFileInExplorer(...args),
  };
});

vi.mock("../utils/ledgerPdf", async () => {
  const actual = await vi.importActual<typeof import("../utils/ledgerPdf")>("../utils/ledgerPdf");
  return {
    ...actual,
    exportPartyLedgerPdf: (...args: any[]) => mockExportPartyLedgerPdf(...args),
    generateLedgerStatementPdfBytes: (...args: any[]) => mockGenerateBytes(...args),
  };
});

const sampleStatement: PartyStatement = {
  party_id: 2,
  party_name: "Ramesh Patel",
  party_type: "customer",
  category: "unregistered",
  phone: "9876543210",
  village: "Shyampur",
  gstin: null,
  total_debit: 250000,
  total_credit: 100000,
  closing_balance: 150000,
  entries: [],
};

describe("WhatsAppLedgerModal keyboard shortcuts & UX", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    if (!URL.createObjectURL) {
      (URL as any).createObjectURL = vi.fn(() => "blob:mock");
    }
    if (!URL.revokeObjectURL) {
      (URL as any).revokeObjectURL = vi.fn();
    }
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("auto-focuses primary button when phone is valid, renders single status banner, and handles 1/2/3/Esc shortcuts", async () => {
    vi.useFakeTimers();
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <WhatsAppLedgerModal
          isOpen={true}
          onClose={onClose}
          partyId={2}
          partyName="Ramesh Patel"
          partyPhone="9876543210"
          balancePaise={150000}
          shopName="Shree Ram Krishi Kendra"
          lang="en"
          initialStatement={sampleStatement}
        />
      );
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(60);
    });

    // Only one status banner rendered
    expect(document.querySelectorAll('[data-testid="ledger-pdf-status-banner"]').length).toBe(1);
    // Primary button is auto-focused
    expect((document.activeElement as HTMLElement)?.getAttribute("data-testid")).toBe(
      "ledger-send-pdf-whatsapp-btn"
    );

    // Key "1" triggers Send Reminder + Copy Ledger PDF
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true }));
      await Promise.resolve();
    });
    expect(mockCopyFileToClipboard).toHaveBeenCalled();
    expect(mockOpenWhatsAppChat).toHaveBeenCalledTimes(1);

    // Key "3" triggers Download / Open PDF
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "3", bubbles: true }));
      await Promise.resolve();
    });
    expect(mockGenerateBytes).toHaveBeenCalled();

    // Key "2" triggers Text Reminder Only and closes modal
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true }));
      await Promise.resolve();
    });
    expect(mockOpenWhatsAppChat).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Esc closes modal
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(2);

    vi.useRealTimers();
  });

  it("auto-focuses phone input when phone is missing", async () => {
    vi.useFakeTimers();
    await act(async () => {
      root.render(
        <WhatsAppLedgerModal
          isOpen={true}
          onClose={vi.fn()}
          partyId={2}
          partyName="Ramesh Patel"
          partyPhone=""
          balancePaise={150000}
          shopName="Shree Ram Krishi Kendra"
          lang="en"
          initialStatement={{ ...sampleStatement, phone: null }}
        />
      );
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(60);
    });

    expect((document.activeElement as HTMLElement)?.getAttribute("data-testid")).toBe(
      "ledger-modal-phone-input"
    );
    vi.useRealTimers();
  });
});

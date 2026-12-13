// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { ActivationModal } from "./ActivationModal";
import { installUpdate, AmcExpiredError } from "../utils/updaterService";
import { LicenseStatus } from "../types";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: any[]) => mockInvoke(...args),
}));

vi.mock("@tauri-apps/plugin-updater", () => ({
  check: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-process", () => ({
  relaunch: vi.fn(),
}));

const sampleTrialStatus: LicenseStatus = {
  status: "trial",
  machine_code: "QS-TEST-1111-2222",
  shop_name: null,
  plan: "trial",
  license_id: null,
  issued_at: "2026-12-01",
  amc_expires_at: null,
  license_expires_at: null,
  updates_allowed: true,
  trial_days_used: 2,
  trial_days_remaining: 5,
  trial_invoices_created: 3,
  trial_invoices_remaining: 22,
  clock_tampered: false,
  message: "Trial active",
};

describe("ActivationModal & AMC Update Gate", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockInvoke.mockReset();

    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("copies Request Code and opens WhatsApp with pre-filled shop & machine code", async () => {
    mockInvoke.mockResolvedValueOnce(null);

    await act(async () => {
      root.render(
        <ActivationModal
          isOpen={true}
          onClose={vi.fn()}
          licenseStatus={sampleTrialStatus}
          shopName="Kisan Agro"
          lang="en"
          onActivated={vi.fn()}
        />
      );
    });

    const codeEl = container.querySelector('[data-testid="machine-request-code"]');
    expect(codeEl?.textContent).toBe("QS-TEST-1111-2222");

    const copyBtn = container.querySelector('[data-testid="copy-request-code-btn"]') as HTMLButtonElement;
    await act(async () => {
      copyBtn.click();
    });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("QS-TEST-1111-2222");

    const waBtn = container.querySelector('[data-testid="whatsapp-request-code-btn"]') as HTMLButtonElement;
    await act(async () => {
      waBtn.click();
    });
    expect(mockInvoke).toHaveBeenCalledWith("open_external_url_cmd", {
      url: expect.stringContaining("QS-TEST-1111-2222"),
    });
  });

  it("submits license key to activate_license_cmd and handles both success and error", async () => {
    const onActivated = vi.fn();
    const activeStatus: LicenseStatus = {
      ...sampleTrialStatus,
      status: "active",
      shop_name: "Kisan Agro",
      plan: "single_pc",
      amc_expires_at: "2027-12-01",
    };

    mockInvoke
      .mockRejectedValueOnce(new Error("License signature verification failed"))
      .mockResolvedValueOnce(activeStatus);

    await act(async () => {
      root.render(
        <ActivationModal
          isOpen={true}
          onClose={vi.fn()}
          licenseStatus={sampleTrialStatus}
          shopName="Kisan Agro"
          lang="en"
          onActivated={onActivated}
        />
      );
    });

    const input = container.querySelector('[data-testid="license-key-input"]') as HTMLTextAreaElement;
    const submitBtn = container.querySelector('[data-testid="activate-license-submit-btn"]') as HTMLButtonElement;

    // 1. Error case
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(input, "QSL1.bad.sig");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      submitBtn.click();
    });
    const feedbackErr = container.querySelector('[data-testid="activation-feedback"]');
    expect(feedbackErr?.textContent).toContain("signature verification failed");
    expect(onActivated).not.toHaveBeenCalled();

    // 2. Success case
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(input, "QSL1.valid.sig");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      submitBtn.click();
    });
    expect(mockInvoke).toHaveBeenLastCalledWith("activate_license_cmd", { token: "QSL1.valid.sig" });
    expect(onActivated).toHaveBeenCalledWith(activeStatus);
  });

  it("blocks update install in updaterService when AMC is expired (updates_allowed === false)", async () => {
    mockInvoke.mockResolvedValueOnce({
      ...sampleTrialStatus,
      status: "active",
      plan: "single_pc",
      amc_expires_at: "2025-12-31",
      updates_allowed: false,
    });

    await expect(installUpdate()).rejects.toThrow(AmcExpiredError);
    expect(mockInvoke).toHaveBeenCalledWith("get_license_status_cmd");
  });
});

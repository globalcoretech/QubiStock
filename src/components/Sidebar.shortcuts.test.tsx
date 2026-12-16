// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { Sidebar } from "./Sidebar";
import { DEFAULT_SETTINGS, SessionUser } from "../types";
import { translations } from "../i18n";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(null),
}));

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn().mockResolvedValue("0.2.0"),
}));

const ownerUser: SessionUser = {
  id: 1,
  name: "Owner",
  role: "owner",
};

describe("Sidebar Shortcuts, Hover Tooltips & Alt+B Toggle", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    document.querySelectorAll('[data-testid="sidebar-floating-tooltip"], [data-testid="sidebar-more-flyout"]').forEach((n) => n.remove());
  });

  it("renders compact shortcut badges on expanded sidebar items (Alt+1..Alt+9)", async () => {
    await act(async () => {
      root.render(
        <Sidebar
          currentView="Dashboard"
          onNavigate={vi.fn()}
          settings={{ ...DEFAULT_SETTINGS, shopName: "QubiStock Agro", isGstRegistered: false }}
          lang="en"
          onSelectLanguage={vi.fn()}
          t={translations.en}
          currentUser={ownerUser}
          onLockClick={vi.fn()}
          isCollapsed={false}
          onToggleCollapse={vi.fn()}
        />
      );
    });

    const text = container.textContent || "";
    expect(text).toContain("Alt+1");
    expect(text).toContain("Alt+2");
    expect(text).toContain("F8 / Alt+3");
    expect(text).toContain("F9 / Alt+4");
    expect(text).toContain("Alt+5");
    expect(text).toContain("Alt+6");
    expect(text).toContain("Alt+7");
    expect(text).toContain("Alt+8");
    expect(text).toContain("Alt+9");
  });

  it("shows instant floating tooltip on hover and keyboard focus when collapsed", async () => {
    await act(async () => {
      root.render(
        <Sidebar
          currentView="Dashboard"
          onNavigate={vi.fn()}
          settings={{ ...DEFAULT_SETTINGS, shopName: "QubiStock Agro", isGstRegistered: false }}
          lang="en"
          onSelectLanguage={vi.fn()}
          t={translations.en}
          currentUser={ownerUser}
          onLockClick={vi.fn()}
          isCollapsed={true}
          onToggleCollapse={vi.fn()}
        />
      );
    });

    const saleBtn = container.querySelector('[data-testid="nav-Sale"]') as HTMLButtonElement;
    expect(saleBtn).not.toBeNull();
    expect(saleBtn.getAttribute("title")).toBeNull();

    // Mouse enter -> instant custom floating tooltip
    await act(async () => {
      saleBtn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    let tooltip = document.body.querySelector('[data-testid="sidebar-floating-tooltip"]');
    expect(tooltip).not.toBeNull();
    expect(tooltip?.textContent).toContain("Sale (Bill)");
    expect(tooltip?.textContent).toContain("F8 / Alt+3");

    // Mouse leave -> tooltip hides
    await act(async () => {
      saleBtn.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    });
    expect(document.body.querySelector('[data-testid="sidebar-floating-tooltip"]')).toBeNull();

    // Keyboard focus on More -> tooltip shows Alt+9
    const moreBtn = container.querySelector('[data-testid="nav-More"]') as HTMLButtonElement;
    await act(async () => {
      moreBtn.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    tooltip = document.body.querySelector('[data-testid="sidebar-floating-tooltip"]');
    expect(tooltip?.textContent).toContain("Masters & Setup");
    expect(tooltip?.textContent).toContain("Alt+9");

    // Focus on Lock & Exit buttons
    const lockBtn = container.querySelector('[data-testid="sidebar-lock-btn"]') as HTMLButtonElement;
    await act(async () => {
      lockBtn.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    tooltip = document.body.querySelector('[data-testid="sidebar-floating-tooltip"]');
    expect(tooltip?.textContent).toContain("Lock Screen");

    const exitBtn = container.querySelector('[data-testid="sidebar-exit-btn"]') as HTMLButtonElement;
    await act(async () => {
      exitBtn.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    tooltip = document.body.querySelector('[data-testid="sidebar-floating-tooltip"]');
    expect(tooltip?.textContent).toContain("Exit Application");
  });

  it("toggles collapse on Alt+B unless inside an input or blocking modal", async () => {
    const onToggleCollapse = vi.fn();
    await act(async () => {
      root.render(
        <Sidebar
          currentView="Dashboard"
          onNavigate={vi.fn()}
          settings={{ ...DEFAULT_SETTINGS, shopName: "QubiStock Agro", isGstRegistered: false }}
          lang="en"
          onSelectLanguage={vi.fn()}
          t={translations.en}
          currentUser={ownerUser}
          isCollapsed={false}
          onToggleCollapse={onToggleCollapse}
        />
      );
    });

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", altKey: true, bubbles: true }));
    });
    expect(onToggleCollapse).toHaveBeenCalledTimes(1);

    // Ignored when a blocking modal (.fixed.inset-0) is present
    const modal = document.createElement("div");
    modal.className = "fixed inset-0";
    document.body.appendChild(modal);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", altKey: true, bubbles: true }));
    });
    expect(onToggleCollapse).toHaveBeenCalledTimes(1);
    modal.remove();
  });
});

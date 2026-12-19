import { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { View, AppSettings, SessionUser } from "../types";
import { Language, Translations } from "../i18n";
import {
  DuotoneHouse,
  DuotoneReceipt,
  DuotoneTruck,
  DuotoneWallet,
  DuotoneWarehouse,
  DuotoneBook,
  DuotoneChart,
  DuotoneDotsThree,
  Tags,
  Users,
  Package,
  SlidersHorizontal,
  RefreshCw,
  Settings,
  Printer,
  Database,
  LogOut,
  Lock,
  User,
  PanelLeftClose,
  PanelLeftOpen,
} from "./icons";
import { useAppVersion } from "../utils/appVersion";
import qubiLogo from "../assets/qubistock_logo.png";
import qubiIcon from "../assets/qubistock_icon.png";

interface SidebarProps {
  currentView: View;
  onNavigate: (view: View) => void;
  settings: AppSettings;
  lang: Language;
  onSelectLanguage: (lang: Language) => void;
  t: Translations;
  onExitClick?: () => void;
  currentUser?: SessionUser | null;
  onLockClick?: () => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
}

interface NavItemDef {
  id: View;
  titleHi: string;
  titleEn: string;
  icon: (props: { size?: number; className?: string }) => React.ReactElement;
  tileBg: string;
  tileText: string;
  activeBorder: string;
  activeBg: string;
}

export function Sidebar({
  currentView,
  onNavigate,
  settings,
  lang,
  onSelectLanguage,
  t: _t,
  onExitClick,
  currentUser,
  onLockClick,
  isCollapsed: propIsCollapsed,
  onToggleCollapse,
}: SidebarProps) {
  const appVersion = useAppVersion();
  const [internalCollapsed, setInternalCollapsed] = useState(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("krishi_sidebar_collapsed") === "true";
    }
    return false;
  });

  const isCollapsed = propIsCollapsed !== undefined ? propIsCollapsed : internalCollapsed;

  const toggleCollapse = () => {
    if (onToggleCollapse) {
      onToggleCollapse();
    } else {
      const next = !internalCollapsed;
      setInternalCollapsed(next);
      if (typeof window !== "undefined") {
        localStorage.setItem("krishi_sidebar_collapsed", String(next));
      }
    }
  };

  // Keyboard shortcut: Alt+B or Ctrl+B / Cmd+B to toggle sidebar (ignored inside inputs or blocking modals)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isAltB = e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "b" || e.key === "B");
      const isCtrlB = (e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "b" || e.key === "B");
      if (isAltB || isCtrlB) {
        if (document.querySelector(".fixed.inset-0")) return;
        const el = e.target as HTMLElement | null;
        const tag = el?.tagName;
        if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT" && !el?.isContentEditable) {
          e.preventDefault();
          toggleCollapse();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [internalCollapsed, onToggleCollapse]);

  const [isFlyoutOpen, setIsFlyoutOpen] = useState(false);
  const [flyoutPos, setFlyoutPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [hoveredTooltip, setHoveredTooltip] = useState<{
    label: string;
    shortcut?: string;
    top: number;
    left: number;
  } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const flyoutMenuRef = useRef<HTMLDivElement>(null);

  const showCollapsedTooltip = (el: HTMLElement | null, label: string, shortcut?: string) => {
    if (!isCollapsed || !el) return;
    const rect = el.getBoundingClientRect();
    setHoveredTooltip({
      label,
      shortcut,
      top: rect.top + rect.height / 2,
      left: rect.right + 10,
    });
  };

  const hideCollapsedTooltip = () => {
    setHoveredTooltip(null);
  };

  useEffect(() => {
    if (!isCollapsed) setHoveredTooltip(null);
  }, [isCollapsed]);

  // 7 Big Primary Items with specific system colors
  const primaryNavItems: NavItemDef[] = [
    {
      id: "Dashboard",
      titleHi: "घर",
      titleEn: "Home",
      icon: DuotoneHouse,
      tileBg: "bg-teal-950/60 text-teal-300 group-hover:bg-teal-900",
      tileText: "text-teal-300",
      activeBorder: "border-teal-400",
      activeBg: "bg-teal-900/60 text-white font-semibold shadow-xs",
    },
    {
      id: "DayBook",
      titleHi: "दैनिक बही",
      titleEn: "Day Book",
      icon: DuotoneBook,
      tileBg: "bg-cyan-950/60 text-cyan-300 group-hover:bg-cyan-900",
      tileText: "text-cyan-300",
      activeBorder: "border-cyan-400",
      activeBg: "bg-cyan-900/60 text-white font-semibold shadow-xs",
    },
    {
      id: "Sale",
      titleHi: "बिल बनाओ",
      titleEn: "Sale (Bill)",
      icon: DuotoneReceipt,
      tileBg: "bg-emerald-950/60 text-emerald-300 group-hover:bg-emerald-900",
      tileText: "text-emerald-300",
      activeBorder: "border-emerald-400",
      activeBg: "bg-emerald-900/60 text-white font-semibold shadow-xs",
    },
    {
      id: "Purchase",
      titleHi: "माल आया",
      titleEn: "Purchase (In)",
      icon: DuotoneTruck,
      tileBg: "bg-blue-950/60 text-blue-300 group-hover:bg-blue-900",
      tileText: "text-blue-300",
      activeBorder: "border-blue-400",
      activeBg: "bg-blue-900/60 text-white font-semibold shadow-xs",
    },
    {
      id: "Payment",
      titleHi: "पैसा मिला / दिया",
      titleEn: "Payments",
      icon: DuotoneWallet,
      tileBg: "bg-amber-950/60 text-amber-300 group-hover:bg-amber-900",
      tileText: "text-amber-300",
      activeBorder: "border-amber-400",
      activeBg: "bg-amber-900/60 text-white font-semibold shadow-xs",
    },
    {
      id: "Stock",
      titleHi: "स्टॉक",
      titleEn: "Stock",
      icon: DuotoneWarehouse,
      tileBg: "bg-purple-950/60 text-purple-300 group-hover:bg-purple-900",
      tileText: "text-purple-300",
      activeBorder: "border-purple-400",
      activeBg: "bg-purple-900/60 text-white font-semibold shadow-xs",
    },
    {
      id: "Len-Den",
      titleHi: "लेना-देना",
      titleEn: "Khata (Ledger)",
      icon: DuotoneBook,
      tileBg: "bg-rose-950/60 text-rose-300 group-hover:bg-rose-900",
      tileText: "text-rose-300",
      activeBorder: "border-rose-400",
      activeBg: "bg-rose-900/60 text-white font-semibold shadow-xs",
    },
    {
      id: "Reports",
      titleHi: "रिपोर्ट",
      titleEn: "Reports",
      icon: DuotoneChart,
      tileBg: "bg-indigo-950/60 text-indigo-300 group-hover:bg-indigo-900",
      tileText: "text-indigo-300",
      activeBorder: "border-indigo-400",
      activeBg: "bg-indigo-900/60 text-white font-semibold shadow-xs",
    },
  ];

  const isStaff = currentUser?.role === "staff";

  // Secondary items shown inside "Masters & Setup" flyout, organized into 2 clear groups
  const allFlyoutItems: {
    id: View;
    group: "masters" | "setup";
    titleHi: string;
    titleEn: string;
    subHi: string;
    subEn: string;
    icon: any;
  }[] = [
    { id: "Items", group: "masters", titleHi: "सामान सूची", titleEn: "Items List", subHi: "नया आइटम, रेट व GST", subEn: "Add items, rates & GST", icon: Tags },
    { id: "Parties", group: "masters", titleHi: "पार्टी सूची", titleEn: "Parties", subHi: "ग्राहक व सप्लायर जोड़ें", subEn: "Customers & suppliers", icon: Users },
    { id: "Opening Stock", group: "masters", titleHi: "ओपनिंग स्टॉक", titleEn: "Opening Stock", subHi: "शुरुआती स्टॉक भरें", subEn: "Initial stock balance", icon: Package },
    { id: "Stock Adjustment", group: "masters", titleHi: "स्टॉक सुधार", titleEn: "Stock Adjustment", subHi: "खराब / अतिरिक्त स्टॉक", subEn: "Adjust damaged or extra", icon: SlidersHorizontal },
    { id: "PrinterSetup", group: "setup", titleHi: "प्रिंटर सेटअप", titleEn: "Printer Setup", subHi: "प्रिंटर व बिल साइज", subEn: "Printer & paper format", icon: Printer },
    { id: "Backup", group: "setup", titleHi: "डेटा बैकअप", titleEn: "Backup", subHi: "सुरक्षित बैकअप व रीस्टोर", subEn: "Database backup & restore", icon: Database },
    { id: "Tally Import", group: "setup", titleHi: "टैली इम्पोर्ट", titleEn: "Tally Import", subHi: "Tally XML से डेटा लाएं", subEn: "Import from Tally XML", icon: RefreshCw },
    { id: "Settings", group: "setup", titleHi: "सेटिंग्स", titleEn: "Settings", subHi: "दुकान, GST व अपडेट", subEn: "Shop, GST & updates", icon: Settings },
  ];

  const flyoutItems = isStaff
    ? allFlyoutItems.filter((f) => f.id === "Items" || f.id === "Parties" || f.id === "PrinterSetup")
    : allFlyoutItems;

  const isFlyoutActive = flyoutItems.some((f) => f.id === currentView);

  // Close flyout on outside click or Escape
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (
        flyoutMenuRef.current &&
        !flyoutMenuRef.current.contains(target) &&
        buttonRef.current &&
        !buttonRef.current.contains(target)
      ) {
        setIsFlyoutOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsFlyoutOpen(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  // Adjust flyout position so it always fits within window bounds
  useEffect(() => {
    if (isFlyoutOpen && flyoutMenuRef.current) {
      const rect = flyoutMenuRef.current.getBoundingClientRect();
      if (rect.bottom > window.innerHeight - 8) {
        const adjustedTop = Math.max(8, window.innerHeight - rect.height - 8);
        setFlyoutPos((prev) => ({ ...prev, top: adjustedTop }));
      }
    }
  }, [isFlyoutOpen]);

  return (
    <aside
      data-testid="app-sidebar"
      className={`${
        isCollapsed ? "w-[68px]" : "w-[240px]"
      } transition-all duration-200 ease-in-out bg-forest text-surface border-r border-forest-dark flex flex-col h-screen max-h-screen select-none flex-shrink-0 z-30 no-print relative overflow-hidden`}
    >
      {/* 1. Header: Dukaan ka naam poora dikhe + Bahi logo + Collapse/Expand button */}
      <div className={`border-b border-forest-2/70 flex-shrink-0 bg-forest-dark/40 ${isCollapsed ? "p-2 flex flex-col items-center gap-2" : "p-3 flex items-center justify-between gap-2"}`}>
        {isCollapsed ? (
          <>
            <button
              type="button"
              data-testid="sidebar-expand-btn"
              onClick={() => {
                hideCollapsedTooltip();
                toggleCollapse();
              }}
              onMouseEnter={(e) =>
                showCollapsedTooltip(
                  e.currentTarget,
                  lang === "hi" ? "साइडबार खोलें" : "Expand Sidebar",
                  "Alt+B"
                )
              }
              onMouseLeave={hideCollapsedTooltip}
              onFocus={(e) =>
                showCollapsedTooltip(
                  e.currentTarget,
                  lang === "hi" ? "साइडबार खोलें" : "Expand Sidebar",
                  "Alt+B"
                )
              }
              onBlur={hideCollapsedTooltip}
              aria-label={lang === "hi" ? "साइडबार खोलें (Alt+B)" : "Expand Sidebar (Alt+B)"}
              className="group p-1.5 rounded-lg text-surface/70 hover:text-white hover:bg-forest-2/60 transition cursor-pointer flex items-center justify-center"
            >
              <PanelLeftOpen size={18} className="sidebar-icon-hover" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate("Dashboard")}
              className="focus:outline-none cursor-pointer flex items-center justify-center"
              title={settings.shopName || "QubiStock"}
            >
              <img
                src={qubiIcon}
                alt="QubiStock"
                className="w-8 h-8 bg-transparent rounded-xl overflow-hidden object-contain flex-shrink-0"
              />
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => onNavigate("Dashboard")}
              className="flex flex-col items-start text-left focus:outline-none min-w-0 flex-1 cursor-pointer"
              title={settings.shopName || "QubiStock"}
            >
              <div className="bg-white/95 px-2 py-1 rounded-lg shadow-xs inline-flex items-center max-w-full">
                <img
                  src={qubiLogo}
                  alt="QubiStock"
                  className="h-5 w-auto object-contain"
                />
              </div>
              <div className="min-w-0 w-full mt-1.5">
                <h1 className="font-serif text-[13px] font-bold text-surface leading-tight truncate tracking-tight">
                  {settings.shopName}
                </h1>
                <p className="text-[10px] text-surface/65 font-medium truncate num-tabular">
                  {settings.gstin || (lang === "hi" ? "डिजिटल बही-खाता" : "Digital Bahi-Khata")}
                </p>
              </div>
            </button>
            <button
              type="button"
              data-testid="sidebar-collapse-btn"
              onClick={toggleCollapse}
              className="p-1.5 rounded-lg text-surface/70 hover:text-white hover:bg-forest-2/60 transition cursor-pointer flex-shrink-0"
              title={lang === "hi" ? "साइडबार छोटा करें (Ctrl+B)" : "Collapse Sidebar (Ctrl+B)"}
            >
              <PanelLeftClose size={18} />
            </button>
          </>
        )}
      </div>

      {/* 2. Exactly 7 Main Navigation Items - Fits vertically without any page scroll */}
      <nav
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            const buttons = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not([disabled])")
            );
            const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
            if (idx !== -1) {
              e.preventDefault();
              const nextIdx =
                e.key === "ArrowDown"
                  ? (idx + 1) % buttons.length
                  : (idx - 1 + buttons.length) % buttons.length;
              buttons[nextIdx]?.focus();
            }
          }
        }}
        className={`flex-1 ${isCollapsed ? "px-1.5" : "px-2"} py-2 space-y-1 overflow-y-auto flex flex-col justify-start`}
        data-scroll="true"
      >
        {primaryNavItems.map((item, navIdx) => {
          if (isStaff && (item.id === "Purchase" || item.id === "Reports")) {
            return null;
          }
          const isActive = currentView === item.id;
          const IconComp = item.icon;
          const title = lang === "hi" ? item.titleHi : item.titleEn;
          const shortcutHint =
            item.id === "Sale"
              ? "F8 / Alt+3"
              : item.id === "Purchase"
              ? "F9 / Alt+4"
              : `Alt+${navIdx + 1}`;
          const isBillBlocked =
            item.id === "Sale" &&
            (!settings.shopName?.trim() || (settings.isGstRegistered && !settings.gstin?.trim()));

          return (
            <button
              key={item.id}
              type="button"
              data-testid={`nav-${item.id}`}
              disabled={isBillBlocked}
              onClick={() => {
                if (isBillBlocked) return;
                hideCollapsedTooltip();
                setIsFlyoutOpen(false);
                onNavigate(item.id);
              }}
              onMouseEnter={(e) => showCollapsedTooltip(e.currentTarget, title, shortcutHint)}
              onMouseLeave={hideCollapsedTooltip}
              onFocus={(e) => showCollapsedTooltip(e.currentTarget, title, shortcutHint)}
              onBlur={hideCollapsedTooltip}
              aria-label={title}
              title={
                isCollapsed
                  ? undefined
                  : isBillBlocked
                  ? (lang === "hi" ? `${title} (पहले दुकान की जानकारी भरें)` : `${title} (Fill shop details first)`)
                  : title
              }
              className={`w-full group rounded-lg transition-all flex items-center min-h-[38px] ${
                isCollapsed
                  ? "justify-center p-1.5"
                  : "gap-2.5 px-2.5 py-1 justify-start text-left"
              } cursor-pointer ${
                isBillBlocked
                  ? "opacity-50 cursor-not-allowed bg-transparent text-surface/50"
                  : isActive
                  ? `${item.activeBg} ${isCollapsed ? "ring-2 ring-emerald-400/80 shadow-md" : `border-l-4 ${item.activeBorder}`}`
                  : "text-surface/85 hover:bg-forest-2/50 hover:text-surface"
              }`}
            >
              {/* Colorful Icon Tile */}
              <div
                className={`w-7 h-7 rounded-md flex items-center justify-center flex-shrink-0 transition-transform ${
                  isBillBlocked ? "opacity-50" : "sidebar-icon-hover"
                } ${
                  isActive ? "bg-white/20 text-white shadow-xs" : item.tileBg
                }`}
              >
                <IconComp size={17} />
              </div>

              {!isCollapsed && (
                <div className="flex items-center justify-between gap-1.5 flex-1 min-w-0">
                  <div className="flex flex-col min-w-0">
                    <span className="font-medium text-[15px] truncate tracking-tight">
                      {title}
                    </span>
                    {isBillBlocked && (
                      <span className="text-[10px] text-amber-300 font-semibold truncate leading-tight">
                        {lang === "hi" ? "पहले दुकान की जानकारी भरें" : "Fill shop details first"}
                      </span>
                    )}
                  </div>
                  <kbd className="px-1.5 py-0.5 rounded bg-black/20 text-[9px] font-mono font-bold text-white/70 flex-shrink-0">
                    {shortcutHint}
                  </kbd>
                </div>
              )}
            </button>
          );
        })}

        {/* 8. "और" (More) Flyout Trigger Button */}
        <div className="relative pt-1">
          <button
            ref={buttonRef}
            type="button"
            data-testid="nav-More"
            onClick={() => {
              hideCollapsedTooltip();
              if (!isFlyoutOpen && buttonRef.current) {
                const rect = buttonRef.current.getBoundingClientRect();
                const flyoutH = 340;
                const maxTop = Math.max(8, window.innerHeight - flyoutH - 8);
                const top = Math.max(8, Math.min(rect.top - 120, maxTop));
                const left = rect.right + 8;
                setFlyoutPos({ top, left });
                setIsFlyoutOpen(true);
              } else {
                setIsFlyoutOpen(false);
              }
            }}
            onMouseEnter={(e) =>
              showCollapsedTooltip(
                e.currentTarget,
                lang === "hi" ? "मास्टर्स व सेटिंग्स" : "Masters & Setup",
                "Alt+9"
              )
            }
            onMouseLeave={hideCollapsedTooltip}
            onFocus={(e) =>
              showCollapsedTooltip(
                e.currentTarget,
                lang === "hi" ? "मास्टर्स व सेटिंग्स" : "Masters & Setup",
                "Alt+9"
              )
            }
            onBlur={hideCollapsedTooltip}
            aria-label={lang === "hi" ? "मास्टर्स व सेटिंग्स" : "Masters & Setup"}
            title={isCollapsed ? undefined : (lang === "hi" ? "अन्य सेवाएं / सेटिंग्स (More)" : "More Modules & Settings")}
            className={`w-full group rounded-lg transition-all flex items-center min-h-[38px] ${
              isCollapsed ? "justify-center p-1.5" : "gap-2.5 px-2.5 py-1 justify-start text-left"
            } cursor-pointer ${
              isFlyoutActive || isFlyoutOpen
                ? `bg-forest-2 text-marigold font-semibold ${isCollapsed ? "ring-2 ring-marigold/80 shadow-md" : "border-l-4 border-marigold shadow-xs"}`
                : "text-surface/85 hover:bg-forest-2/50 hover:text-surface"
            }`}
          >
            <div
              className={`w-7 h-7 rounded-md flex items-center justify-center flex-shrink-0 sidebar-icon-hover ${
                isFlyoutActive || isFlyoutOpen
                  ? "bg-marigold/20 text-marigold"
                  : "bg-surface/10 text-surface/80 group-hover:bg-surface/20"
              }`}
            >
              <DuotoneDotsThree size={18} />
            </div>

            {!isCollapsed && (
              <div className="flex items-center justify-between gap-1.5 flex-1 min-w-0">
                <span className="font-medium text-[14px] truncate">
                  {lang === "hi" ? "मास्टर्स व सेटिंग्स" : "Masters & Setup"}
                </span>
                <kbd className="px-1.5 py-0.5 rounded bg-black/20 text-[9px] font-mono font-bold text-white/70 flex-shrink-0">
                  Alt+9
                </kbd>
              </div>
            )}
          </button>

          {/* Flyout Popup Menu - Rendered via Portal directly into document.body */}
          {isFlyoutOpen &&
            createPortal(
              <div
                ref={flyoutMenuRef}
                data-testid="sidebar-more-flyout"
                data-scroll="true"
                style={{
                  position: "fixed",
                  top: `${flyoutPos.top}px`,
                  left: `${flyoutPos.left}px`,
                  maxHeight: "calc(100vh - 16px)",
                  zIndex: 9999,
                }}
                className="bg-surface text-ink rounded-panel border border-border shadow-2xl p-2.5 w-72 animate-in fade-in zoom-in-95 duration-150 select-none overflow-y-auto"
              >
                <div className="px-2 py-1 text-[10px] font-black text-emerald-800 uppercase tracking-wider">
                  📦 {lang === "hi" ? "सामान, पार्टी व स्टॉक" : "Inventory & Parties"}
                </div>
                <div className="py-1 space-y-0.5">
                  {flyoutItems
                    .filter((fi) => fi.group === "masters")
                    .map((fi) => {
                      const isCurrent = currentView === fi.id;
                      const IconComponent = fi.icon;
                      const label = lang === "hi" ? fi.titleHi : fi.titleEn;
                      const sub = lang === "hi" ? fi.subHi : fi.subEn;
                      return (
                        <button
                          key={fi.id}
                          type="button"
                          data-testid={`nav-${fi.id}`}
                          onClick={() => {
                            setIsFlyoutOpen(false);
                            onNavigate(fi.id);
                          }}
                          className={`w-full text-left px-2.5 py-1.5 rounded-lg text-sm flex items-center gap-2.5 transition-colors cursor-pointer ${
                            isCurrent
                              ? "bg-forest text-surface font-semibold shadow-2xs"
                              : "text-ink/90 hover:bg-paper hover:text-ink font-medium"
                          }`}
                        >
                          <IconComponent
                            size={17}
                            className={isCurrent ? "text-marigold flex-shrink-0" : "text-emerald-700 flex-shrink-0"}
                          />
                          <div className="min-w-0">
                            <div className="truncate leading-tight">{label}</div>
                            <div className={`text-[10px] truncate ${isCurrent ? "text-surface/75" : "text-muted"}`}>
                              {sub}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                </div>

                {flyoutItems.some((fi) => fi.group === "setup") && (
                  <>
                    <div className="mt-1.5 pt-1.5 border-t border-border/70 px-2 py-1 text-[10px] font-black text-slate-600 uppercase tracking-wider">
                      ⚙️ {lang === "hi" ? "प्रिंटर, बैकअप व सेटिंग्स" : "Setup & Backup"}
                    </div>
                    <div className="py-1 space-y-0.5">
                      {flyoutItems
                        .filter((fi) => fi.group === "setup")
                        .map((fi) => {
                          const isCurrent = currentView === fi.id;
                          const IconComponent = fi.icon;
                          const label = lang === "hi" ? fi.titleHi : fi.titleEn;
                          const sub = lang === "hi" ? fi.subHi : fi.subEn;
                          return (
                            <button
                              key={fi.id}
                              type="button"
                              data-testid={`nav-${fi.id}`}
                              onClick={() => {
                                setIsFlyoutOpen(false);
                                onNavigate(fi.id);
                              }}
                              className={`w-full text-left px-2.5 py-1.5 rounded-lg text-sm flex items-center gap-2.5 transition-colors cursor-pointer ${
                                isCurrent
                                  ? "bg-forest text-surface font-semibold shadow-2xs"
                                  : "text-ink/90 hover:bg-paper hover:text-ink font-medium"
                              }`}
                            >
                              <IconComponent
                                size={17}
                                className={isCurrent ? "text-marigold flex-shrink-0" : "text-slate-600 flex-shrink-0"}
                              />
                              <div className="min-w-0">
                                <div className="truncate leading-tight">{label}</div>
                                <div className={`text-[10px] truncate ${isCurrent ? "text-surface/75" : "text-muted"}`}>
                                  {sub}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                    </div>
                  </>
                )}

                <div className="py-0.5">
                  {/* Flyout Exit Button */}
                  <div className="pt-1.5 mt-1.5 border-t border-forest-2/20">
                    <button
                      type="button"
                      data-testid="flyout-exit-btn"
                      onClick={() => {
                        setIsFlyoutOpen(false);
                        onExitClick?.();
                      }}
                      className="w-full text-left px-2.5 py-2 rounded-lg text-sm flex items-center gap-2.5 text-rose-700 hover:bg-rose-50 hover:text-rose-900 font-semibold transition-colors cursor-pointer"
                    >
                      <LogOut size={17} className="text-rose-600" />
                      <span className="truncate">{lang === "hi" ? "बाहर निकलें (Exit)" : "Exit / बाहर निकलें"}</span>
                    </button>
                  </div>
                </div>
              </div>,
              document.body
            )}
        </div>
      </nav>

      {/* 3. Bottom Area: User info + Lock button + Exit Button + Language Toggle ("हिं | EN" pill) + State info */}
      <div className={`${isCollapsed ? "p-1.5 space-y-1.5" : "p-2 space-y-2"} border-t border-forest-2/70 flex-shrink-0 bg-forest-dark/30`}>
        {/* User Badge & Lock Button */}
        {currentUser && (
          isCollapsed ? (
            <div className="flex flex-col items-center">
              {onLockClick ? (
                <button
                  type="button"
                  data-testid="sidebar-lock-btn"
                  onClick={() => {
                    hideCollapsedTooltip();
                    onLockClick();
                  }}
                  onMouseEnter={(e) =>
                    showCollapsedTooltip(
                      e.currentTarget,
                      `${currentUser.name} • ${lang === "hi" ? "स्क्रीन लॉक करें" : "Lock Screen"}`
                    )
                  }
                  onMouseLeave={hideCollapsedTooltip}
                  onFocus={(e) =>
                    showCollapsedTooltip(
                      e.currentTarget,
                      `${currentUser.name} • ${lang === "hi" ? "स्क्रीन लॉक करें" : "Lock Screen"}`
                    )
                  }
                  onBlur={hideCollapsedTooltip}
                  aria-label={lang === "hi" ? "स्क्रीन लॉक करें" : "Lock Screen"}
                  className="group w-10 h-10 rounded-lg bg-forest-dark/90 hover:bg-forest-2 text-surface hover:text-white transition flex items-center justify-center border border-forest-2/70 cursor-pointer"
                >
                  <Lock size={15} className="text-emerald-300 sidebar-icon-hover" />
                </button>
              ) : (
                <div
                  data-testid="sidebar-user-badge"
                  tabIndex={0}
                  onMouseEnter={(e) =>
                    showCollapsedTooltip(
                      e.currentTarget,
                      `${currentUser.name} (${currentUser.role === "owner" ? (lang === "hi" ? "व्यवस्थापक" : "Owner") : (lang === "hi" ? "कर्मचारी" : "Staff")})`
                    )
                  }
                  onMouseLeave={hideCollapsedTooltip}
                  onFocus={(e) =>
                    showCollapsedTooltip(
                      e.currentTarget,
                      `${currentUser.name} (${currentUser.role === "owner" ? (lang === "hi" ? "व्यवस्थापक" : "Owner") : (lang === "hi" ? "कर्मचारी" : "Staff")})`
                    )
                  }
                  onBlur={hideCollapsedTooltip}
                  className="group w-10 h-10 rounded-lg bg-forest-dark/90 text-surface flex items-center justify-center border border-forest-2/70"
                >
                  <User size={15} className="text-emerald-400 sidebar-icon-hover" />
                </div>
              )}
            </div>
          ) : (
            <div
              data-testid="sidebar-user-badge"
              className="flex items-center justify-between gap-1.5 p-1.5 bg-forest-dark/90 rounded-lg border border-forest-2/60"
            >
              <div className="min-w-0 flex-1 flex items-center gap-1.5 px-1">
                <User size={13} className="text-emerald-400 shrink-0" />
                <div className="min-w-0 flex-1 truncate">
                  <div className="text-[11px] font-semibold text-surface truncate leading-tight">
                    {currentUser.name}
                  </div>
                  <div className="text-[9px] text-surface/60 font-medium">
                    {currentUser.role === "owner"
                      ? lang === "hi"
                        ? "व्यवस्थापक (Owner)"
                        : "Owner"
                      : lang === "hi"
                      ? "कर्मचारी (Staff)"
                      : "Staff"}
                  </div>
                </div>
              </div>
              {onLockClick && (
                <button
                  type="button"
                  data-testid="sidebar-lock-btn"
                  onClick={onLockClick}
                  className="px-2 py-1 rounded-md bg-forest-2/50 hover:bg-forest-2 text-surface/90 hover:text-white transition flex items-center gap-1 text-[11px] font-medium cursor-pointer shrink-0 border border-forest-2/70"
                  title={lang === "hi" ? "स्क्रीन लॉक करें" : "Lock Screen"}
                >
                  <Lock size={12} className="text-emerald-300" />
                  <span className="text-[10px]">{lang === "hi" ? "लॉक" : "Lock"}</span>
                </button>
              )}
            </div>
          )
        )}

        {/* Exit Application Button */}
        <button
          type="button"
          data-testid="sidebar-exit-btn"
          onClick={() => {
            hideCollapsedTooltip();
            onExitClick?.();
          }}
          onMouseEnter={(e) =>
            showCollapsedTooltip(
              e.currentTarget,
              lang === "hi" ? "बाहर निकलें (Exit)" : "Exit Application"
            )
          }
          onMouseLeave={hideCollapsedTooltip}
          onFocus={(e) =>
            showCollapsedTooltip(
              e.currentTarget,
              lang === "hi" ? "बाहर निकलें (Exit)" : "Exit Application"
            )
          }
          onBlur={hideCollapsedTooltip}
          aria-label={lang === "hi" ? "ऐप से बाहर निकलें (Exit)" : "Exit Application"}
          className={`group flex items-center justify-center gap-1.5 rounded-lg bg-rose-950/40 hover:bg-rose-900/60 border border-rose-800/40 text-rose-300 hover:text-white transition-all text-xs font-semibold cursor-pointer shadow-2xs ${
            isCollapsed ? "w-10 h-9 mx-auto" : "w-full py-1.5 px-2"
          }`}
          title={isCollapsed ? undefined : (lang === "hi" ? "ऐप से बाहर निकलें (Exit)" : "Exit Application")}
        >
          <LogOut size={14} className="text-rose-400 sidebar-icon-hover" />
          {!isCollapsed && <span>{lang === "hi" ? "बाहर निकलें (Exit)" : "Exit / बाहर निकलें"}</span>}
        </button>

        {/* Language Toggle Pill - "हिं | EN" */}
        {isCollapsed ? (
          <div className="grid grid-cols-2 items-center gap-0.5 p-0.5 bg-forest-dark/90 border border-forest-2/80 rounded-xl text-[10px] w-12 mx-auto shadow-2xs">
            <button
              type="button"
              data-testid="lang-hi"
              onClick={() => onSelectLanguage("hi")}
              onMouseEnter={(e) => showCollapsedTooltip(e.currentTarget, "हिंदी (Hindi)")}
              onMouseLeave={hideCollapsedTooltip}
              onFocus={(e) => showCollapsedTooltip(e.currentTarget, "हिंदी (Hindi)")}
              onBlur={hideCollapsedTooltip}
              aria-label="हिंदी (Hindi)"
              className={`w-full text-center py-1 leading-none rounded-lg font-bold transition-all cursor-pointer ${
                lang === "hi" ? "bg-marigold text-ink shadow-xs" : "text-surface/65 hover:text-surface"
              }`}
            >
              हिं
            </button>
            <button
              type="button"
              data-testid="lang-en"
              onClick={() => onSelectLanguage("en")}
              onMouseEnter={(e) => showCollapsedTooltip(e.currentTarget, "English")}
              onMouseLeave={hideCollapsedTooltip}
              onFocus={(e) => showCollapsedTooltip(e.currentTarget, "English")}
              onBlur={hideCollapsedTooltip}
              aria-label="English"
              className={`w-full text-center py-1 leading-none rounded-lg font-bold transition-all cursor-pointer ${
                lang === "en" ? "bg-marigold text-ink shadow-xs" : "text-surface/65 hover:text-surface"
              }`}
            >
              EN
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-center p-0.5 bg-forest-dark/90 border border-forest-2/80 rounded-full w-full max-w-[120px] mx-auto text-xs">
            <button
              type="button"
              data-testid="lang-hi"
              onClick={() => onSelectLanguage("hi")}
              className={`flex-1 text-center py-1 rounded-full font-semibold transition-all cursor-pointer ${
                lang === "hi"
                  ? "bg-marigold text-ink font-bold shadow-xs"
                  : "text-surface/65 hover:text-surface"
              }`}
            >
              हिं
            </button>
            <span className="text-forest-2 text-xs px-1 select-none">|</span>
            <button
              type="button"
              data-testid="lang-en"
              onClick={() => onSelectLanguage("en")}
              className={`flex-1 text-center py-1 rounded-full font-semibold transition-all cursor-pointer ${
                lang === "en"
                  ? "bg-marigold text-ink font-bold shadow-xs"
                  : "text-surface/65 hover:text-surface"
              }`}
            >
              EN
            </button>
          </div>
        )}

        {/* State / Version info */}
        {!isCollapsed && (
          <div className="text-[10px] text-surface/50 text-center num-tabular truncate">
            {settings.stateCode === "23"
              ? lang === "hi"
                ? "म.प्र. (23)"
                : "MP (23)"
              : `State: ${settings.stateCode}`}{" "}
            • {appVersion}
          </div>
        )}
      </div>

      {/* Instant Custom Floating Tooltip for Collapsed Sidebar */}
      {isCollapsed &&
        hoveredTooltip &&
        createPortal(
          <div
            role="tooltip"
            data-testid="sidebar-floating-tooltip"
            style={{
              position: "fixed",
              top: `${hoveredTooltip.top}px`,
              left: `${hoveredTooltip.left}px`,
              transform: "translateY(-50%)",
              zIndex: 9998,
            }}
            className="pointer-events-none px-2.5 py-1.5 rounded-lg bg-slate-900 text-white border border-emerald-500/40 shadow-xl flex items-center gap-2 whitespace-nowrap text-xs font-semibold"
          >
            <span>{hoveredTooltip.label}</span>
            {hoveredTooltip.shortcut && (
              <kbd className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 text-[10px] font-mono font-bold">
                {hoveredTooltip.shortcut}
              </kbd>
            )}
          </div>,
          document.body
        )}
    </aside>
  );
}

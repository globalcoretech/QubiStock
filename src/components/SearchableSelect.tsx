import React, { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { SearchableOption } from "../types";
import { ChevronDown, X, Check } from "./icons";

interface SearchableSelectProps {
  options: SearchableOption[];
  value: string;
  onChange: (val: string) => void;
  placeholder: string;
  disabled?: boolean;
  className?: string;
  onEnterNext?: () => void;
  onCreateNew?: (query: string) => void;
  createNewLabel?: (query: string) => string;
  compact?: boolean;
  triggerId?: string;
  acceptSelectedOnEnter?: boolean;
  onEnterOnEmpty?: () => void;
  onBackspacePrev?: () => void;
}

export function SearchableSelect({
  options,
  value,
  onChange,
  placeholder,
  disabled = false,
  className = "",
  onEnterNext,
  onCreateNew,
  createNewLabel,
  compact = false,
  triggerId,
  acceptSelectedOnEnter = false,
  onEnterOnEmpty,
  onBackspacePrev,
}: SearchableSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 0,
  });
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const dropdownMenuRef = useRef<HTMLDivElement>(null);

  const selectedOption = options.find((o) => o.value.toString() === value.toString());

  const filteredOptions = options.filter((o) => {
    const term = searchTerm.toLowerCase().trim();
    if (!term) return true;
    return (
      o.label.toLowerCase().includes(term) ||
      (o.subLabel && o.subLabel.toLowerCase().includes(term)) ||
      (o.badge && o.badge.toLowerCase().includes(term))
    );
  });

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        dropdownMenuRef.current &&
        !dropdownMenuRef.current.contains(target)
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    if (isOpen) {
      if (containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const spaceBelow = window.innerHeight - rect.bottom;
        const menuHeight = 240;
        const openUpwards = spaceBelow < menuHeight && rect.top > menuHeight;
        setMenuPos({
          top: openUpwards ? Math.max(8, rect.top - menuHeight - 4) : rect.bottom + 4,
          left: rect.left,
          width: Math.max(rect.width, 220),
        });
      }
      setHighlightedIndex(0);
    } else {
      setSearchTerm("");
    }
  }, [isOpen]);

  const handleSelect = (val: string) => {
    onChange(val);
    setIsOpen(false);
    if (onEnterNext) {
      setTimeout(onEnterNext, 60);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        if (acceptSelectedOnEnter && value && onEnterNext) {
          onEnterNext();
        } else if (!value && onEnterOnEmpty) {
          onEnterOnEmpty();
        } else {
          setIsOpen(true);
        }
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        setIsOpen(true);
      } else if (e.key === "Backspace" && !value && onBackspacePrev) {
        e.preventDefault();
        e.stopPropagation();
        onBackspacePrev();
      }
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      setHighlightedIndex((prev) => (prev + 1 < filteredOptions.length ? prev + 1 : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      setHighlightedIndex((prev) => (prev - 1 >= 0 ? prev - 1 : filteredOptions.length - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (filteredOptions.length > 0 && highlightedIndex < filteredOptions.length) {
        const chosen = filteredOptions[highlightedIndex];
        if (!chosen.disabled) {
          handleSelect(chosen.value);
        }
      } else if (onCreateNew && searchTerm.trim()) {
        const q = searchTerm.trim();
        setIsOpen(false);
        onCreateNew(q);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setIsOpen(false);
    }
  };

  const displayInputValue = isOpen
    ? searchTerm
    : selectedOption
    ? selectedOption.label
    : "";

  return (
    <div ref={containerRef} className={`relative w-full ${className}`}>
      <div
        onClick={() => !disabled && searchInputRef.current?.focus()}
        className={`w-full flex items-center justify-between transition-colors ${
          compact
            ? "min-h-[34px] px-2 py-1 text-xs rounded-none border-0 bg-transparent focus-within:ring-2 focus-within:ring-inset focus-within:ring-emerald-600 focus-within:bg-emerald-50/70"
            : "min-h-[40px] px-3 py-1.5 text-sm bg-white border rounded-lg"
        } ${
          disabled
            ? "bg-slate-50 text-slate-400 cursor-not-allowed border-slate-200"
            : compact
            ? "hover:bg-slate-50/80"
            : "hover:border-slate-400 focus-within:border-emerald-600 focus-within:ring-2 focus-within:ring-emerald-500/30"
        } ${!compact && isOpen ? "border-emerald-600 ring-2 ring-emerald-500/30" : !compact ? "border-slate-300" : ""}`}
      >
        <input
          id={triggerId}
          ref={searchInputRef}
          type="text"
          disabled={disabled}
          value={displayInputValue}
          placeholder={placeholder}
          onFocus={() => {
            if (!disabled && selectedOption) {
              searchInputRef.current?.select();
            }
          }}
          onBlur={(e) => {
            const next = e.relatedTarget as Node | null;
            if (
              (!next ||
                (!containerRef.current?.contains(next) &&
                  !dropdownMenuRef.current?.contains(next))) &&
              isOpen
            ) {
              setIsOpen(false);
            }
          }}
          onClick={() => {
            if (!disabled && !isOpen) setIsOpen(true);
          }}
          onChange={(e) => {
            const val = e.target.value;
            setSearchTerm(val);
            setHighlightedIndex(0);
            if (!isOpen) setIsOpen(true);
          }}
          onKeyDown={handleKeyDown}
          className={`flex-1 min-w-0 bg-transparent focus:outline-none ${
            compact ? "text-xs" : "text-sm"
          } ${selectedOption && !isOpen ? "font-semibold text-slate-900" : "text-slate-900"} placeholder:text-slate-400 placeholder:font-normal`}
        />

        <div className="flex items-center gap-1 ml-1.5 flex-shrink-0">
          {selectedOption && !disabled && (
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.stopPropagation();
                onChange("");
                setSearchTerm("");
                setIsOpen(true);
                searchInputRef.current?.focus();
              }}
              className="p-0.5 text-slate-400 hover:text-slate-600 rounded transition-colors"
              title="Clear"
            >
              <X size={13} />
            </button>
          )}
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            onClick={(e) => {
              e.stopPropagation();
              if (!disabled) {
                setIsOpen(!isOpen);
                searchInputRef.current?.focus();
              }
            }}
            className="p-0.5 text-slate-400 hover:text-slate-600"
          >
            <ChevronDown size={14} />
          </button>
        </div>
      </div>

      {isOpen &&
        createPortal(
          <div
            ref={dropdownMenuRef}
            data-testid="searchable-select-dropdown"
            style={{
              position: "fixed",
              top: `${menuPos.top}px`,
              left: `${menuPos.left}px`,
              width: `${menuPos.width}px`,
              zIndex: 9999,
            }}
            className="bg-white border border-slate-200 rounded-lg shadow-2xl overflow-hidden"
          >

            <div
              className="max-h-56 overflow-y-auto divide-y divide-slate-50"
              data-scroll="true"
            >
              {filteredOptions.length === 0 ? (
                <div className="p-3 text-center text-xs text-slate-400">
                  कोई परिणाम नहीं मिला / No match found
                </div>
              ) : (
                filteredOptions.map((opt, idx) => {
                  const isSelected = opt.value.toString() === value.toString();
                  const isHighlighted = idx === highlightedIndex;
                  return (
                    <div
                      key={opt.value}
                      aria-disabled={opt.disabled ? "true" : undefined}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        if (!opt.disabled) {
                          handleSelect(opt.value);
                        }
                      }}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      className={`px-3.5 py-2.5 text-sm flex items-center justify-between transition-colors ${
                        opt.disabled
                          ? isHighlighted
                            ? "bg-red-100 text-red-800 cursor-not-allowed"
                            : "bg-red-50/50 text-red-600 opacity-75 cursor-not-allowed"
                          : isHighlighted
                          ? "bg-emerald-600 text-white font-semibold cursor-pointer"
                          : isSelected
                          ? "bg-emerald-50 text-emerald-800 font-medium cursor-pointer"
                          : "text-slate-700 hover:bg-slate-100 cursor-pointer"
                      }`}
                    >
                      <div className="truncate pr-2">
                        <div className="flex items-center gap-2">
                          <span className="truncate">{opt.label}</span>
                          {opt.badge && (
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                opt.badgeColor
                                  ? opt.badgeColor
                                  : isHighlighted
                                  ? "bg-emerald-700 text-emerald-100"
                                  : "bg-slate-100 text-slate-600"
                              }`}
                            >
                              {opt.badge}
                            </span>
                          )}
                        </div>
                        {opt.subLabel && (
                          <div
                            className={`text-xs truncate mt-0.5 ${
                              isHighlighted ? "text-emerald-100" : "text-slate-400"
                            }`}
                          >
                            {opt.subLabel}
                          </div>
                        )}
                      </div>
                      {isSelected && (
                        <Check
                          size={14}
                          className={`flex-shrink-0 ${
                            isHighlighted ? "text-white" : "text-emerald-600"
                          }`}
                        />
                      )}
                    </div>
                  );
                })
              )}
              {onCreateNew &&
                searchTerm.trim().length > 0 &&
                !filteredOptions.some(
                  (o) => o.label.trim().toLowerCase() === searchTerm.trim().toLowerCase()
                ) && (
                  <button
                    type="button"
                    onClick={() => {
                      const q = searchTerm.trim();
                      setIsOpen(false);
                      onCreateNew(q);
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 flex items-center gap-2 cursor-pointer transition-colors"
                  >
                    <span>+</span>
                    <span>
                      {createNewLabel
                        ? createNewLabel(searchTerm.trim())
                        : `Create & Add "${searchTerm.trim()}" (F2)`}
                    </span>
                  </button>
                )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

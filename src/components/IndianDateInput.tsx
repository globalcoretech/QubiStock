import { useState, useEffect, useRef } from "react";

interface IndianDateInputProps {
  id?: string;
  value: string; // ISO YYYY-MM-DD
  onChange: (isoDate: string) => void;
  onEnterNext?: () => void;
  autoFocus?: boolean;
  required?: boolean;
  className?: string;
  title?: string;
}

export function isoToIndianDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((iso || "").trim());
  if (!m) return iso || "";
  return `${m[3]}-${m[2]}-${m[1]}`;
}

export function parseIndianDateToIso(raw: string): string | null {
  const clean = raw.trim().replace(/[/.]/g, "-");
  let d = 0;
  let m = 0;
  let y = 0;

  const sepMatch = /^(\d{1,2})-(\d{1,2})-(\d{2,4})$/.exec(clean);
  if (sepMatch) {
    d = parseInt(sepMatch[1], 10);
    m = parseInt(sepMatch[2], 10);
    y = parseInt(sepMatch[3], 10);
    if (sepMatch[3].length === 2) y += 2000;
  } else if (/^\d{8}$/.test(clean)) {
    d = parseInt(clean.slice(0, 2), 10);
    m = parseInt(clean.slice(2, 4), 10);
    y = parseInt(clean.slice(4, 8), 10);
  } else if (/^\d{6}$/.test(clean)) {
    d = parseInt(clean.slice(0, 2), 10);
    m = parseInt(clean.slice(2, 4), 10);
    y = 2000 + parseInt(clean.slice(4, 6), 10);
  } else {
    return null;
  }

  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2100) return null;
  const check = new Date(y, m - 1, d);
  if (check.getFullYear() !== y || check.getMonth() !== m - 1 || check.getDate() !== d) {
    return null;
  }
  return `${y.toString().padStart(4, "0")}-${m.toString().padStart(2, "0")}-${d
    .toString()
    .padStart(2, "0")}`;
}

export function IndianDateInput({
  id,
  value,
  onChange,
  onEnterNext,
  autoFocus = false,
  required = false,
  className = "",
  title = "DD-MM-YYYY (उदा. 29-11-2026)",
}: IndianDateInputProps) {
  const [text, setText] = useState(() => isoToIndianDate(value));
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setText(isoToIndianDate(value));
  }, [value]);

  const commitText = () => {
    const parsed = parseIndianDateToIso(text);
    if (parsed) {
      if (parsed !== value) onChange(parsed);
      setText(isoToIndianDate(parsed));
    } else {
      setText(isoToIndianDate(value));
    }
  };

  return (
    <input
      ref={inputRef}
      id={id}
      type="text"
      inputMode="numeric"
      autoFocus={autoFocus}
      required={required}
      maxLength={10}
      placeholder="DD-MM-YYYY"
      title={title}
      value={text}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setText(e.target.value)}
      onBlur={commitText}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          commitText();
          onEnterNext?.();
        }
      }}
      className={className}
    />
  );
}

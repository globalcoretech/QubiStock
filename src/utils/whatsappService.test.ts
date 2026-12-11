import { describe, it, expect, vi } from "vitest";
import {
  cleanPhoneNumber,
  isValidIndianWhatsAppPhone,
  generateWhatsAppBillMessage,
  generateUdhaarReminderMessage,
  sendWhatsAppUdhaarReminder,
  buildWhatsAppUrl,
} from "./whatsappService";

describe("whatsappService", () => {
  describe("cleanPhoneNumber", () => {
    it("formats 10 digit Indian mobile numbers with 91 prefix", () => {
      expect(cleanPhoneNumber("9876543210")).toBe("919876543210");
      expect(cleanPhoneNumber(" 98765 43210 ")).toBe("919876543210");
      expect(cleanPhoneNumber("9876-543-210")).toBe("919876543210");
    });

    it("handles numbers with leading 0", () => {
      expect(cleanPhoneNumber("09876543210")).toBe("919876543210");
    });

    it("handles numbers already with +91 or 91", () => {
      expect(cleanPhoneNumber("+919876543210")).toBe("919876543210");
      expect(cleanPhoneNumber("919876543210")).toBe("919876543210");
    });

    it("returns empty string if null or empty", () => {
      expect(cleanPhoneNumber("")).toBe("");
      expect(cleanPhoneNumber(null)).toBe("");
    });
  });

  describe("generateWhatsAppBillMessage", () => {
    it("generates Hindi message with customer and bill details", () => {
      const msg = generateWhatsAppBillMessage({
        customerName: "रमेश पटेल",
        shopName: "श्री राम कृषि केंद्र",
        invoiceNo: "INV-2026-0042",
        date: "2026-11-25",
        totalAmount: 4850.5,
        lang: "hi",
      });

      expect(msg).toContain("नमस्ते रमेश पटेल जी");
      expect(msg).toContain("श्री राम कृषि केंद्र");
      expect(msg).toContain("INV-2026-0042");
      expect(msg).toContain("4,850.50");
      expect(msg).toContain("उन्नत खाद, बीज एवं कीटनाशक");
    });

    it("generates English message when lang is en", () => {
      const msg = generateWhatsAppBillMessage({
        customerName: "Ramesh Patel",
        shopName: "Shree Ram Krishi Kendra",
        invoiceNo: "INV-2026-0042",
        date: "2026-11-25",
        totalAmount: 1200,
        lang: "en",
      });

      expect(msg).toContain("Hello Ramesh Patel Ji");
      expect(msg).toContain("Shree Ram Krishi Kendra");
      expect(msg).toContain("Invoice No: INV-2026-0042");
      expect(msg).toContain("1,200.00");
    });
  });

  describe("buildWhatsAppUrl", () => {
    it("builds correct wa.me link with phone and encoded message", () => {
      const url = buildWhatsAppUrl("9876543210", "Hello Ramesh Ji");
      expect(url).toBe("https://wa.me/919876543210?text=Hello%20Ramesh%20Ji");
    });
  });

  describe("Udhaar payment reminder", () => {
    it("validates normalized +91 Indian mobile numbers and rejects invalid/missing phones", () => {
      expect(isValidIndianWhatsAppPhone("9876543210")).toBe(true);
      expect(isValidIndianWhatsAppPhone("+91 98765 43210")).toBe(true);
      expect(isValidIndianWhatsAppPhone("09876543210")).toBe(true);
      expect(isValidIndianWhatsAppPhone("12345")).toBe(false);
      expect(isValidIndianWhatsAppPhone("")).toBe(false);
      expect(isValidIndianWhatsAppPhone(null)).toBe(false);
    });

    it("generates Hindi reminder message with and without UPI ID", () => {
      const withUpi = generateUdhaarReminderMessage({
        partyName: "रमेश पटेल",
        balancePaise: 1850000,
        overdueDays: 34,
        shopName: "श्री राम कृषि केंद्र",
        upiId: "shreeram@okicici",
        lang: "hi",
      });
      expect(withUpi).toContain("रमेश पटेल जी");
      expect(withUpi).toContain("₹18,500.00");
      expect(withUpi).toContain("34 दिन");
      expect(withUpi).toContain("श्री राम कृषि केंद्र");
      expect(withUpi).toContain("shreeram@okicici");

      const withoutUpi = generateUdhaarReminderMessage({
        partyName: "रमेश पटेल",
        balancePaise: 500000,
        shopName: "श्री राम कृषि केंद्र",
        upiId: "",
        lang: "hi",
      });
      expect(withoutUpi).toContain("₹5,000.00");
      expect(withoutUpi).not.toContain("UPI ID");
    });

    it("generates English reminder message with due date and UPI ID", () => {
      const msg = generateUdhaarReminderMessage({
        partyName: "Ramesh Patel",
        balancePaise: 125050,
        oldestDueDate: "2026-11-15",
        shopName: "Shree Ram Krishi Kendra",
        upiId: "krishi@upi",
        lang: "en",
      });
      expect(msg).toContain("Namaste Ramesh Patel Ji");
      expect(msg).toContain("₹1,250.50");
      expect(msg).toContain("Due Date: 2026-11-15");
      expect(msg).toContain("Shree Ram Krishi Kendra");
      expect(msg).toContain("UPI ID: *krishi@upi*");
    });

    it("blocks launching wa.me when phone is missing/invalid and returns clear prompt", async () => {
      const openMock = vi.fn();
      const prevWindow = (globalThis as any).window;
      (globalThis as any).window = { open: openMock };
      try {
        const missingRes = await sendWhatsAppUdhaarReminder({
          phone: "",
          partyName: "Ramesh Patel",
          balancePaise: 100000,
          shopName: "Shree Ram Krishi Kendra",
          lang: "en",
        });
        expect(missingRes.ok).toBe(false);
        expect(missingRes.error).toContain("No valid 10-digit mobile number");
        expect(openMock).not.toHaveBeenCalled();

        const validRes = await sendWhatsAppUdhaarReminder({
          phone: "09876543210",
          partyName: "Ramesh Patel",
          balancePaise: 100000,
          shopName: "Shree Ram Krishi Kendra",
          lang: "en",
        });
        expect(validRes.ok).toBe(true);
        expect(validRes.url).toMatch(/^https:\/\/wa\.me\/919876543210\?text=/);
        expect(openMock).toHaveBeenCalledTimes(1);
      } finally {
        (globalThis as any).window = prevWindow;
      }
    });
  });
});

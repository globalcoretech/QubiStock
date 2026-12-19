# INVENTORY MANAGEMENT SOFTWARE
## Software Requirements, Module Workflow & Quality Assurance Specification (QubiStock Baseline)

| Document Detail | Value |
| :--- | :--- |
| **Document Type** | Development Reference / SRS Draft |
| **Version** | 1.0 |
| **Status** | Initial Draft — Review Before Implementation |
| **Scope** | Desktop Inventory, Billing & Business Management Software |
| **Includes** | Modules, workflows, business rules, QA checklist, bug reporting and release criteria |

---

## 1. Project Objective

Develop a reliable, fast, user-friendly Inventory Management Software that manages inventory, purchase, sales, billing, customer and supplier accounts, stock movement, payments and business reports. The application must prioritize accuracy, operator productivity, traceable transactions, data integrity, backup and recovery, and configurable business workflows.

- Fast and accurate daily business operations.
- Keyboard-first workflow for frequent data entry.
- Accurate stock and financial calculations.
- Clear transaction history and auditability.
- Reliable data storage, backup and recovery.
- Flexible configuration for different business types.

---

## 2. Core Modules & Functional Requirements

### 2.1 Dashboard
- Today’s Sales and Purchase
- Current Stock Value
- Receivables and Payables
- Low Stock and Out-of-Stock Items
- Pending Sales/Purchase Orders
- Recent Transactions and Quick Actions
- **Functional rule:** Dashboard figures must be derived from posted transactions or reconciled summaries—not manually maintained totals.

### 2.2 Product / Item Master
- Item ID, Name, SKU and Barcode
- Category, Brand and Description
- Primary/Alternate Units and Conversion
- Purchase Price, Sales Price and MRP
- GST Rate and HSN Code
- Minimum/Maximum Stock and Opening Stock
- Valuation Method and Active/Inactive Status
- **Functional rule:** Support create/edit/search/deactivate, duplicate detection, barcode assignment, price history, stock ledger, bulk Excel import and export.

### 2.3 Purchase Management
- Purchase Order
- Purchase Invoice
- Goods Receipt
- Purchase Return
- Debit Note, where applicable
- **Functional rule:** Workflow: select supplier → add items and quantities → enter rates/discount/tax/charges → validate invoice → save draft or post → update stock and supplier balance → print → record payment/outstanding. Support cash/credit, partial payment, order-based purchase, goods receipt, supplier references and landed costs.

### 2.4 Sales & Billing
- Quotation and Sales Order
- Sales Invoice and Cash Memo
- Delivery Challan
- Sales Return and Credit Note
- **Functional rule:** Workflow: select customer or cash customer → scan/search items → enter quantity and price → apply discount → calculate tax → validate stock → choose payment mode → post invoice → update inventory and customer ledger → print → record payment. Support barcode billing, price levels, customer-specific rates, cash/credit, partial payments and reprints.

### 2.5 Stock Management
- Opening Stock
- Stock Adjustment and Transfer
- Stock Reservation
- Physical Stock Verification
- Damaged Stock
- Stock Correction
- Stock Ledger and Valuation
- Minimum Stock and Negative Stock Controls
- **Functional rule:** Stock changes must be generated through valid transactions. Direct balance edits must be prohibited or represented as audited stock adjustments.

### 2.6 Customer & Supplier Management
- Party Master and Contact Details
- GSTIN, Billing and Shipping Addresses
- Credit Limit and Credit Period
- Opening Balance
- Party Ledger and Statement
- Outstanding Bills, Advances and Payment History
- **Functional rule:** Maintain complete transaction-wise account history for every party.

### 2.7 Payment & Receipt
- Customer Receipt and Supplier Payment
- Cash, Bank, UPI and Cheque Transactions
- Advance Receipt and Advance Payment
- Bill-wise Settlement
- Payment Reversal
- **Functional rule:** Every payment must be linked to the correct party and transaction where applicable. Support partial and advance payments.

### 2.8 Reports
- Current Stock, Stock Ledger and Stock Valuation
- Low Stock, Negative Stock and Stock Movement
- Purchase/Sales and Return Registers
- Customer and Supplier Ledgers
- Receivables, Payables and Payment Registers
- Profitability, Item-wise and Category-wise Sales
- Daily Business and Tax Summary
- **Functional rule:** Reports should support date, item, category, party, warehouse, transaction type and relevant user filters; Excel/PDF export and print preview.

---

## 3. Business Logic & Data Integrity

### 3.1 Stock Calculation
Conceptual formula: `Closing Stock = Opening Stock + Stock In − Stock Out`.

| Stock In examples | Stock Out examples |
| :--- | :--- |
| Posted Purchase | Posted Sales |
| Sales Return (eligible restock) | Purchase Return |
| Stock Transfer In | Stock Transfer Out |
| Positive Stock Adjustment | Negative Stock Adjustment |
| Production Receipt | Production Consumption |

Reservation does not reduce physical stock. Distinguish Physical, Reserved, Available, Damaged and In-Transit stock.

### 3.2 Inventory Valuation
Implement a defined method such as Weighted Average Cost (WAC), FIFO or Standard Cost if required. Valuation must remain consistent across purchase, sale, returns, adjustments and reports. Do not silently use last purchase price as inventory valuation unless explicitly configured.

### 3.3 Transaction Posting Lifecycle
Draft → Confirmed/Posted → Reversed or Cancelled through an authorized process.
- Draft transactions do not affect stock or financial balances.
- Posting updates all affected records consistently and atomically.
- Posted transactions must not be silently overwritten.
- Corrections preserve original history.
- Duplicate posting is prevented.
- Reversal restores the appropriate stock and financial balances.

### 3.4 Financial Calculation Rules
Define quantity and rate precision, discount order, tax order, line and invoice rounding, final payable amount, and return/credit-note calculations. Use decimal arithmetic, not binary floating-point, for money. Displayed and stored totals must reconcile.

---

## 4. Application Workflows

### 4.1 Initial Setup
Company → Financial Year → GST/Currency → Units/Categories → Parties → Opening Stock and Balances → Users/Permissions → Backup Configuration. Validate required setup before transaction entry.

### 4.2 Daily Business Workflow
Purchase → Goods Receipt → Stock Update → Sales Billing → Stock Deduction → Customer Receipt → Supplier Payment → Reports

### 4.3 Purchase-to-Sales Flow
Supplier Purchase → Purchase Entry → Goods Received → Stock Ledger Updated → Item Available for Sale → Sales Invoice → Stock Deducted → Customer Ledger Updated → Payment Collection → Reports Updated

### 4.4 Return Workflow
Select original invoice where available → validate eligible quantity → record item condition → decide restock/damaged/quarantine → calculate refund or credit → update stock and party balance → preserve original invoice. Returns must not exceed eligible original quantities unless an authorized exception is defined.

---

## 5. UI/UX Requirements

- Desktop productivity and keyboard-first data entry.
- Clear, consistent layout and logical tab order.
- Fast search and filtering with minimum page transitions.
- Minimum clicks for frequent operations.
- Confirmation for destructive or high-impact operations.
- Clear validation messages and visible transaction status.
- No unnecessary scrolling on standard data-entry screens.
- Shortcuts must be consistent and must not conflict.

### QubiStock Active Keyboard Shortcuts (v0.2.1 Baseline)

| Shortcut | Action |
| :--- | :--- |
| **F2** | New Item (inside POS) |
| **F3** | New Party (inside POS) |
| **F4** | Sales Return / Credit Note (silent alias: `Ctrl+F8`) |
| **F5** | Purchase Return / Debit Note (silent alias: `Ctrl+F9`) |
| **F6** | Expiry Write-Off (silent alias: `Ctrl+E`) |
| **F8** | Sale Bill |
| **F9** | Purchase Entry |
| **F10** | Payment & Save Modal (inside POS) |
| **F12** | Bill Settings / Configure (inside POS) |
| **Alt+1 .. Alt+8** | Sidebar Navigation (Dashboard, DayBook, Sale, Purchase, Payments, Stock, Khata, Reports) |
| **Alt+9** | Toggle More (`...`) Masters & Setup Menu |
| **Alt+B** | Toggle Sidebar Collapse / Expand |
| **Alt+G** | Quick Go To Modal |
| **Ctrl+S / Ctrl+Enter** | Save / Confirm Transaction |
| **Esc** | Close Dropdown / Modal or Step Back |

---

## 6. Security & Data Management

- User authentication and role-based permissions.
- Transaction-level edit/delete restrictions.
- Audit log with user, timestamp and action.
- Manual and automatic backup.
- Configurable backup location and retention policy.
- Backup verification and restore validation.
- Data validation, duplicate prevention and session management.
- Application error logging and safe failure handling.
- Never report successful backup or restore unless the operation completed and resulting data was verified.

---

## 7. QA & Bug Checklist

### 7.1 Product Master
- [ ] Create/edit item succeeds
- [ ] Duplicate SKU is handled per policy
- [ ] Barcode uniqueness is enforced per policy
- [ ] Search returns correct results
- [ ] Unit conversion is correct
- [ ] GST/HSN values persist correctly
- [ ] Editing item does not corrupt history
- [ ] Inactive items are blocked from new transactions
- [ ] Opening stock appears correctly

### 7.2 Purchase
- [ ] Purchase entry saves correctly
- [ ] Draft does not update stock
- [ ] Posted purchase updates stock exactly once
- [ ] Supplier balance is correct
- [ ] Partial payment works
- [ ] Tax calculation is correct
- [ ] Purchase return updates stock correctly
- [ ] Cancellation/reversal restores balances
- [ ] Duplicate invoice posting is prevented
- [ ] Reports reconcile with purchase data

### 7.3 Sales
- [ ] Invoice saves correctly
- [ ] Stock deducted only after successful posting
- [ ] Insufficient stock validation works
- [ ] Negative stock follows configuration
- [ ] Discount and GST calculations are correct
- [ ] Cash and credit sales work
- [ ] Partial payment works
- [ ] Sales return restocks only eligible items
- [ ] Customer balance is correct
- [ ] Print matches stored invoice
- [ ] Reprint does not create another invoice

### 7.4 Stock
- [ ] Stock balance matches ledger
- [ ] Purchase/sale movement is correct
- [ ] Returns move stock correctly
- [ ] Transfer updates both locations atomically
- [ ] Transfer cannot post twice
- [ ] Physical adjustment is auditable
- [ ] Reservation does not reduce physical stock
- [ ] Damaged stock excluded from saleable stock
- [ ] Valuation is correct
- [ ] Reports match transaction history

### 7.5 Party & Payment
- [ ] Customer and supplier ledgers are correct
- [ ] Opening balance is reflected correctly
- [ ] Advance receipt/payment is recorded
- [ ] Bill-wise settlement works
- [ ] Partial payment reduces outstanding correctly
- [ ] Payment reversal restores outstanding correctly
- [ ] Duplicate payment posting is prevented
- [ ] Cash and bank balances reconcile

### 7.6 Reports
- [ ] Totals match transaction records
- [ ] Date/item/party/warehouse filters work
- [ ] Cancelled/reversed transactions handled correctly
- [ ] Excel and PDF exports contain correct data
- [ ] Print layout is readable
- [ ] Large reports do not freeze application

### 7.7 Database & Application
- [ ] Application starts without errors
- [ ] Database connection is stable
- [ ] Rollback works correctly
- [ ] Constraints prevent invalid data
- [ ] Crash does not leave partial transactions
- [ ] Backup and restore are verified
- [ ] Concurrent access does not corrupt data
- [ ] Disk-full failure is handled safely
- [ ] Migration preserves data
- [ ] Update does not destroy user data

### 7.8 UI/UX
- [ ] Screen alignment and supported resolutions verified
- [ ] Keyboard navigation and tab order work
- [ ] Search responds acceptably
- [ ] Validation messages are understandable
- [ ] Dialogs appear in correct window order
- [ ] Prohibited actions are disabled
- [ ] Loading states appear when needed
- [ ] Repeated clicks do not duplicate transactions
- [ ] No unintended scrolling on standard entry screens

---

## 8. Bug Report Template

| Field | Details to Record |
| :--- | :--- |
| **Bug ID / Module / Screen** | Unique identifier and affected module/screen |
| **Bug Title** | Short, specific description |
| **Severity / Priority** | Impact level and urgency |
| **Reported By / Date / Version** | Reporter, date and build number |
| **Environment** | OS, database, resolution, user role |
| **Steps to Reproduce** | Numbered repeatable steps |
| **Expected Result** | What should happen |
| **Actual Result** | What happened instead |
| **Frequency** | Always / Intermittent / Rare |
| **Impact** | Data corruption, stock, finance, crash, UI, performance, security or function |
| **Evidence** | Screenshot, logs, database record or video |
| **Status** | Open / In Progress / Fixed / Retest / Verified / Rejected / Deferred |
| **Assigned Developer / Fix Version** | Owner and target build |
| **QA Verification** | Tester, date and result |

---

## 9. Bug Severity Classification

| Severity | Examples | Release Guidance |
| :--- | :--- | :--- |
| **Critical** | Data corruption/loss, core transaction failure at scale, unauthorized financial operations | Must be resolved before release; exception requires formal approval |
| **High** | Purchase/sales failure, incorrect invoice/stock/balance, duplicate posting | Must be resolved or formally approved before release |
| **Medium** | Report/filter errors, non-critical workflow failure, usability issue affecting operations | Fix before release where practical; document accepted issues |
| **Low** | Minor visual alignment, cosmetic issue, non-blocking improvement | May be scheduled for later release |

---

## 10. Release Quality Gate

- [ ] Core modules are functional.
- [ ] Purchase and sales workflows pass end-to-end testing.
- [ ] Stock calculation and inventory valuation are verified.
- [ ] Financial balances and payment settlement are verified.
- [ ] Critical bugs are closed.
- [ ] High bugs are closed or formally approved.
- [ ] Backup, restore and crash recovery are tested.
- [ ] Database migration and data preservation are verified.
- [ ] Reports reconcile with transaction data.
- [ ] Permissions, printing and export are verified.
- [ ] Performance is tested with realistic data volume.
- [ ] Regression testing is completed.
- [ ] Final release build is independently tested.

---

## 11. Development Principles

- Business logic must not be duplicated across screens.
- Stock calculation must use one authoritative inventory service.
- Financial calculations must follow one defined policy.
- Posted transactions must be traceable and auditable.
- Data integrity must be enforced at application and database levels.
- UI must not directly edit stock balances outside authorized workflows.
- Errors must be explicitly handled and logged.
- Critical business workflows must have repeatable tests.
- Database changes must use controlled migrations.
- No feature is complete without verification.
- New modules must not break existing functionality.
- Every release must pass regression testing.

---

## 12. Final Objective

Deliver stable, accurate, operator-friendly Inventory Management Software that businesses can confidently use for daily purchase, sales, inventory control, billing, accounting-related operations and reporting.

*End of Draft — Review and approve business rules before implementation.*

# QubiStock POS & Batch/FEFO Specification (`POS_SPEC.md`)

**Version:** Milestone 1 (Backend Foundation + POS Rules)  
**App:** Krishi Kendra Inventory Management (`krishi-kendra-inventory` / QubiStock)

---

## 1. The 5 POS Voucher Modes

| Mode | Shortcut | Voucher Prefix | Stock Impact (`stock_ledger`) | Party Ledger Impact (`party_ledger`) | Batch / Expiry Rule |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Sale (POS Bill)** | `F8` | `KK/YY-YY/0001` (or `settings.fy_prefix`) | `-qty_base` (`type = 'sale'`) | Customer Debit (`total_amount`), plus Credit (`paid_amount`) if > 0 | **FEFO** auto/selected batch; **hard-blocked** if `expiry < sale_date` |
| **Purchase (In)** | `F9` | `PUR/YY-YY/0001` | `+qty_base` (`type = 'purchase'`) | Supplier Credit (`total_amount`), plus Debit (`paid_amount`) if > 0 | Upserts `(item_id, batch_no)` in `batches` with `expiry` & `cost_per_base_unit` |
| **Credit Note (Sale Return)** | `Ctrl+F8` | `CN/YY-YY/0001` | `+qty_base` (`type = 'credit_note'`) | Customer Credit (`total_amount`) | Restores stock to the returned `batch_no` (if specified) |
| **Debit Note (Purchase Return)** | `Ctrl+F9` | `DN/YY-YY/0001` | `-qty_base` (`type = 'debit_note'`) | Supplier Debit (`total_amount`) | **Allows expired batches** (returning expired/damaged stock to supplier) |
| **Expiry / Damage Write-Off** | `Ctrl+E` | `EXP/YY-YY/0001` | `-qty_base` (`type = 'writeoff'`) | None (internal stock loss) | **Allows expired batches**; requires reason; writes `audit_log` |

---

## 2. Batch & FEFO (First-Expired, First-Out) Engine

1. **Batch Master (`batches` table):**
   - Unique key: `(item_id, batch_no)` via `idx_batches_item_batch`.
   - Columns: `id`, `item_id`, `batch_no`, `expiry` (`YYYY-MM-DD` ISO date, nullable), `cost_per_base_unit` (paise per 1 base unit).
   - **Upsert on Purchase:** When a purchase line includes a non-empty `batch_no`, `save_invoice` upserts into `batches`, updating `expiry` (if provided) and `cost_per_base_unit` (calculated from line taxable paise / base quantity).
2. **Line-Level Batch Snapshot:**
   - `purchase_lines`, `sale_lines`, `credit_note_lines`, `debit_note_lines`, and `stock_writeoffs` store nullable `batch_no TEXT` and `expiry TEXT`.
   - `stock_ledger.batch` records `Some(batch_no)` on every batch-tracked movement (`purchase`, `sale`, `credit_note`, `debit_note`, `writeoff`).
3. **FEFO Query (`get_item_batches_cmd(item_id, godown_id, as_of_date?)`):**
   - Aggregates `SUM(qty_base)` per `stock_ledger.batch` in the selected godown (filtering `qty_base > 0`).
   - Joins `batches` on `(item_id, batch_no)` for `expiry` and `cost_per_base_unit`.
   - Marks `is_expired = true` when `expiry` is non-empty and `expiry < as_of_date` (defaults to local today `YYYY-MM-DD`).
   - **Sort Order (FEFO):**
     1. Non-expired batches first (`is_expired = false`), sorted by `expiry ASC` (earliest expiry first), with `NULL`/empty expiry after dated batches.
     2. Expired batches last (`is_expired = true`), sorted by `expiry ASC`.
4. **Expired Batches Query (`get_expired_batches_cmd(as_of_date, godown_id?)`):**
   - Returns all batches with positive stock (`qty_base > 0`) where `expiry` is non-empty and `expiry < as_of_date`, optionally filtered by `godown_id`.

---

## 3. Expired-Sale Hard Block & Stock Validation

1. **Sale (`save_invoice` when `type == "sale"`):**
   - Total godown stock for `item_id` must be `>= qty_base`.
   - When `batch_no` is specified on a sale line:
     - Batch-specific stock in `(item_id, godown_id, batch_no)` must be `>= qty_base`.
     - **Hard Backend Block:** Lookup `expiry` from the line or `batches(item_id, batch_no)`. If `expiry` is non-empty and `expiry < payload.date` (sale date), reject the entire transaction atomically with a bilingual error (`"Cannot sell expired batch ..."` / `"एक्सपायर बैच ... नहीं बेचा जा सकता"`).
2. **Debit Note (`save_debit_note_cmd`):**
   - **Expired batches are allowed** (suppliers accept returns of expired agro-chemicals/seeds).
   - Validates positive stock in `(item_id, godown_id)` (and batch-level stock if `batch_no` is provided).
3. **Expiry Write-Off (`save_expiry_writeoff_cmd`):**
   - **Expired batches are allowed**.
   - Validates positive stock in `(item_id, godown_id)` (and batch-level stock if `batch_no` is provided).

---

## 4. Keyboard-Only Navigation Rules (Tally / Marg Psychological Habit)

1. **Forward (`Enter`):** Advances focus along the natural billing path without touching the mouse:
   - Header: `Date (DD-MM-YYYY)` → `Bill No` (or `Supplier Inv No` / `Original Inv No`) → `Godown` → `Party`
   - Grid Row: `Item (SearchableSelect)` → `Batch (if batch-tracked)` → `Qty` → `Unit / Rate` → `Disc% (if enabled)` → `Next Row` (or `Enter` on empty row `>= 2` jumps to Totals/Payment Mode).
   - Footer: `Scheme/Trade Discounts (if enabled)` → `Payment Mode (←/→)` → `Paid/Received Amount (if Credit)` → `Save & Print Confirm Modal`.
2. **Backward (`Backspace`):**
   - When focused on an empty input, `<select>`, or button, `Backspace` moves focus back to the immediately preceding field.
3. **Numeric & Date Ergonomics:**
   - All numeric inputs (`Qty`, `Rate`, `Disc%`, `Amount`) auto-select all text on focus and ignore mouse-wheel scroll changes.
   - All dates use Indian `DD-MM-YYYY` text entry (`IndianDateInput`) while storing ISO `YYYY-MM-DD` in SQLite.
4. **Global Voucher Shortcuts:**
   - `F8`: Sale | `F9`: Purchase | `Ctrl+F8`: Credit Note | `Ctrl+F9`: Debit Note | `Ctrl+E`: Expiry Write-Off | `F6`: Payments | `F12`: Bill Settings | `Ctrl+Enter`: Save & Print | `Esc`: Close modal / step back.

---

## 5. Acceptance Criteria

- [ ] **Schema & Migrations:** `purchase_lines` and `sale_lines` have `batch_no` & `expiry`; `batches(item_id, batch_no)` unique index exists; `credit_notes`, `credit_note_lines`, `debit_notes`, `debit_note_lines`, and `stock_writeoffs` tables exist and migrate cleanly on existing DBs.
- [ ] **Batch Upsert & FEFO:** Purchasing an item with `batch_no` + `expiry` upserts `batches` and writes `stock_ledger.batch`; `get_item_batches_cmd` returns available stock per batch in FEFO order.
- [ ] **Expired Sale Block:** Selling a batch with `expiry < sale_date` fails atomically with no stock/ledger/invoice mutation; Debit Note and Expiry Write-Off succeed for the same expired batch.
- [ ] **Atomic Notes & Write-Off:** `save_credit_note_cmd`, `save_debit_note_cmd`, and `save_expiry_writeoff_cmd` enforce period locks, generate `CN`/`DN`/`EXP` numbers via `get_next_bill_number_inner`, update `stock_ledger` & `party_ledger` (where applicable), and record `audit_log` entries.
- [ ] **Security Matrix:** All new Tauri commands are registered in `main.rs`, `auth::PERMISSION_TABLE`, and `auth::PERMISSION_MATRIX`, and `cargo test` passes 100%.

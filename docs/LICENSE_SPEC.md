# QubiStock Offline Hardware-Locked Ed25519 License Specification (`v0.2.0`)

## 1. Overview
QubiStock uses an **offline-first, hardware-locked Ed25519 asymmetric license system**.
- Only the **32-byte Ed25519 verifying public key** is embedded in the application binary (`src-tauri/src/license.rs`).
- The **32-byte Ed25519 signing private key** is kept strictly offline in `installer/license_private.key` (gitignored) and used only by the vendor's `qubistock_keygen` CLI.
- No internet connection is ever required for activation, verification, or daily operation.

---

## 2. Hardware Request Code (`QS-XXXX-XXXX-XXXX`)
Each installation computes a deterministic hardware fingerprint:
1. Read Windows `MachineGuid` from `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid` (via `reg query`).
2. Read the machine hostname (`COMPUTERNAME` / `HOSTNAME` / fallback `"UNKNOWN-HOST"`).
3. Compute `SHA-256("QUBISTOCK_HW_V1|" + machine_guid + "|" + hostname)`.
4. Encode the first 6 bytes (12 uppercase hex chars) into **`QS-XXXX-XXXX-XXXX`** (e.g., `QS-A1B2-C3D4-E5F6`).
5. For unit tests and non-Windows environments, `get_machine_code_with_inputs(guid, hostname)` provides deterministic computation.

---

## 3. License Token Format (`QSL1.<base64url_payload>.<base64url_sig>`)
- **Prefix**: `QSL1.` (QubiStock License v1)
- **Payload**: URL-safe Base64 (no padding) of compact JSON:
  ```json
  {
    "v": 1,
    "license_id": "LIC-2026-0001",
    "machine_code": "QS-A1B2-C3D4-E5F6",
    "shop_name": "Kisan Krishi Seva Kendra",
    "plan": "single_pc",
    "issued_at": "2026-12-12",
    "amc_expires_at": "2027-12-12",
    "license_expires_at": null
  }
  ```
  - `plan`:
    - `"single_pc"`: Perpetual desktop license for one PC (`license_expires_at` is `null`). Core billing/inventory continues forever; updates are gated by `amc_expires_at`.
    - `"subscription"` (e.g., annual plan): `license_expires_at` is `"YYYY-MM-DD"`. Once `today > license_expires_at`, the app enters `EXPIRED` state until renewed.
- **Signature**: URL-safe Base64 (no padding) of the 64-byte Ed25519 signature over the **raw UTF-8 bytes of `<base64url_payload>`** (or the full `QSL1.<base64url_payload>` string — specifically `QSL1.<base64url_payload>` so version prefix is also authenticated).

---

## 4. Trial Rules (7 Days OR 25 Invoices)
When no valid `license_token` is stored in `license_state`:
- `trial_started_at` is initialized on first DB boot (`YYYY-MM-DD`).
- `invoices_created` counts total non-cancelled sales invoices (`COUNT(*) FROM sales_invoices WHERE is_cancelled = 0`).
- `days_used = (today - trial_started_at).num_days().max(0)`.
- Trial is **active** (`status = "trial"`) while:
  - `clock_tampered == false`
  - `days_used <= 7` (`trial_days_remaining = (7 - days_used).max(0)`)
  - `invoices_created < 25` (`trial_invoices_remaining = (25 - invoices_created).max(0)`)
- Trial **expires** (`status = "trial_expired"`) as soon as `days_used > 7` OR `invoices_created >= 25`.

---

## 5. Clock-Rollback Anti-Tamper Guard
The `license_state` table stores `max_seen_date TEXT NOT NULL` (`YYYY-MM-DD`).
- On every status evaluation:
  - If `today < max_seen_date`: `clock_tampered = true`. Trial and subscription checks fail closed (`status = "clock_tampered"`), blocking trial extension or subscription bypass by rolling the Windows system clock backward.
  - Otherwise, if `today > max_seen_date`, `max_seen_date` is updated monotonically in SQLite.

---

## 6. AMC Update Gate (`updates_allowed`)
- Every `LicenseStatus` response includes `updates_allowed: bool` and `amc_expires_at: Option<String>`.
- During active trial: `updates_allowed = true`.
- When licensed: `updates_allowed = (today <= amc_expires_at)` (and not clock-tampered, and subscription not expired).
- `updaterService` checks `updates_allowed` before downloading or installing any app update; after `amc_expires_at`, the app continues running normally (for `single_pc`) while updates are gated until AMC renewal.

---

## 7. Admin Keygen CLI (`qubistock_keygen`)
Run offline on the vendor machine with `installer/license_private.key`:
```bash
cargo run --manifest-path src-tauri/Cargo.toml --bin qubistock_keygen -- \
  --machine QS-A1B2-C3D4-E5F6 \
  --shop "Kisan Krishi Seva Kendra" \
  --plan single_pc \
  --amc-days 365
```
Optional flags:
- `--license-days <N>` (required/used for `--plan subscription`)
- `--key-file <path>` (defaults to `installer/license_private.key`)
- `--license-id <id>` (auto-generated if omitted)

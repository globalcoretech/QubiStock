use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::NaiveDate;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::process::Command;

/// 32-byte Ed25519 verifying public key embedded in the QubiStock binary.
/// The corresponding private signing key is kept strictly offline in `installer/license_private.key`.
pub const LICENSE_PUBLIC_KEY: [u8; 32] = [
    0xd0, 0x55, 0x9e, 0xd2, 0x36, 0x39, 0x97, 0x0c, 0x3b, 0x9a, 0xa7, 0x88, 0xcf, 0xa6, 0x8d, 0x6b,
    0x4a, 0x4c, 0xb3, 0x95, 0x0e, 0x22, 0xb5, 0x39, 0x4f, 0x87, 0x15, 0x2c, 0x52, 0xdd, 0xa4, 0xbb,
];

pub const TRIAL_MAX_DAYS: i64 = 7;
pub const TRIAL_MAX_INVOICES: i64 = 25;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LicensePayload {
    pub v: u8,
    pub license_id: String,
    pub machine_code: String,
    pub shop_name: String,
    pub plan: String, // "single_pc" | "subscription"
    pub issued_at: String,
    pub amc_expires_at: String,
    pub license_expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LicenseStatus {
    pub status: String, // "trial" | "trial_expired" | "active" | "expired" | "clock_tampered" | "invalid"
    pub machine_code: String,
    pub shop_name: Option<String>,
    pub plan: Option<String>,
    pub license_id: Option<String>,
    pub issued_at: Option<String>,
    pub amc_expires_at: Option<String>,
    pub license_expires_at: Option<String>,
    pub updates_allowed: bool,
    pub trial_days_used: i64,
    pub trial_days_remaining: i64,
    pub trial_invoices_created: i64,
    pub trial_invoices_remaining: i64,
    pub clock_tampered: bool,
    pub message: String,
}

pub fn default_verifying_key() -> Result<VerifyingKey, String> {
    VerifyingKey::from_bytes(&LICENSE_PUBLIC_KEY)
        .map_err(|e| format!("Invalid embedded license public key: {}", e))
}

/// Deterministic hardware Request Code: `QS-XXXX-XXXX-XXXX`
pub fn compute_machine_code(machine_guid: &str, hostname: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"QUBISTOCK_HW_V1|");
    hasher.update(machine_guid.trim().to_ascii_uppercase().as_bytes());
    hasher.update(b"|");
    hasher.update(hostname.trim().to_ascii_uppercase().as_bytes());
    let digest = hasher.finalize();
    let hex_part: String = digest[..6].iter().map(|b| format!("{:02X}", b)).collect();
    format!("QS-{}-{}-{}", &hex_part[0..4], &hex_part[4..8], &hex_part[8..12])
}

pub fn get_windows_machine_guid() -> String {
    #[cfg(target_os = "windows")]
    {
        if let Ok(output) = Command::new("reg")
            .args([
                "query",
                r"HKLM\SOFTWARE\Microsoft\Cryptography",
                "/v",
                "MachineGuid",
            ])
            .output()
        {
            if output.status.success() {
                let stdout = String::from_utf8_lossy(&output.stdout);
                for line in stdout.lines() {
                    if line.contains("MachineGuid") {
                        if let Some(val) = line.split_whitespace().last() {
                            let trimmed = val.trim();
                            if !trimmed.is_empty() {
                                return trimmed.to_string();
                            }
                        }
                    }
                }
            }
        }
    }
    std::env::var("QUBISTOCK_MACHINE_GUID").unwrap_or_else(|_| "FALLBACK-MACHINE-GUID".to_string())
}

pub fn get_machine_hostname() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "UNKNOWN-HOST".to_string())
}

pub fn get_machine_code() -> String {
    let guid = get_windows_machine_guid();
    let host = get_machine_hostname();
    compute_machine_code(&guid, &host)
}

pub fn verify_token_with_key(
    token: &str,
    verifying_key: &VerifyingKey,
    expected_machine_code: &str,
) -> Result<LicensePayload, String> {
    let trimmed = token.trim();
    let parts: Vec<&str> = trimmed.split('.').collect();
    if parts.len() != 3 || parts[0] != "QSL1" {
        return Err("Invalid license key format (expected QSL1.<payload>.<sig>).".to_string());
    }

    let payload_b64 = parts[1];
    let sig_b64 = parts[2];

    let sig_bytes = URL_SAFE_NO_PAD
        .decode(sig_b64)
        .map_err(|_| "Invalid license signature encoding.".to_string())?;
    if sig_bytes.len() != 64 {
        return Err("Invalid license signature length.".to_string());
    }
    let sig_arr: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| "Invalid license signature bytes.".to_string())?;
    let signature = Signature::from_bytes(&sig_arr);

    let signed_message = format!("QSL1.{}", payload_b64);
    verifying_key
        .verify(signed_message.as_bytes(), &signature)
        .map_err(|_| "License signature verification failed (tampered or invalid key).".to_string())?;

    let payload_bytes = URL_SAFE_NO_PAD
        .decode(payload_b64)
        .map_err(|_| "Invalid license payload encoding.".to_string())?;
    let payload: LicensePayload = serde_json::from_slice(&payload_bytes)
        .map_err(|e| format!("Invalid license payload JSON: {}", e))?;

    if payload.v != 1 {
        return Err(format!("Unsupported license version: {}", payload.v));
    }

    if !payload.machine_code.eq_ignore_ascii_case(expected_machine_code) {
        return Err(format!(
            "License key is bound to machine {}, but this PC is {}.",
            payload.machine_code, expected_machine_code
        ));
    }

    Ok(payload)
}

fn ensure_license_state_row(conn: &Connection, today: &str) -> Result<(), String> {
    conn.execute(
        "INSERT OR IGNORE INTO license_state (id, license_token, trial_started_at, max_seen_date)
         VALUES (1, NULL, ?1, ?1)",
        params![today],
    )
    .map_err(|e| format!("Failed to initialize license_state: {}", e))?;
    Ok(())
}

pub fn get_license_status_inner(
    conn: &Connection,
    today: &str,
    machine_code: &str,
    verifying_key: &VerifyingKey,
) -> Result<LicenseStatus, String> {
    let today_date = NaiveDate::parse_from_str(today, "%Y-%m-%d")
        .map_err(|e| format!("Invalid current date '{}': {}", today, e))?;

    ensure_license_state_row(conn, today)?;

    let (license_token, trial_started_at, max_seen_date): (Option<String>, String, String) = conn
        .query_row(
            "SELECT license_token, trial_started_at, max_seen_date FROM license_state WHERE id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|e| format!("Failed to read license_state: {}", e))?;

    let invoices_created: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sales WHERE COALESCE(status, 'active') != 'cancelled'",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);

    let max_seen_parsed = NaiveDate::parse_from_str(&max_seen_date, "%Y-%m-%d")
        .unwrap_or(today_date);

    // Monotonic clock-rollback anti-tamper guard
    if today_date < max_seen_parsed {
        return Ok(LicenseStatus {
            status: "clock_tampered".to_string(),
            machine_code: machine_code.to_string(),
            shop_name: None,
            plan: None,
            license_id: None,
            issued_at: None,
            amc_expires_at: None,
            license_expires_at: None,
            updates_allowed: false,
            trial_days_used: 0,
            trial_days_remaining: 0,
            trial_invoices_created: invoices_created,
            trial_invoices_remaining: 0,
            clock_tampered: true,
            message: format!(
                "System clock rollback detected ({} < {}). Restore correct system date to continue.",
                today, max_seen_date
            ),
        });
    }

    if today_date > max_seen_parsed {
        conn.execute(
            "UPDATE license_state SET max_seen_date = ?1 WHERE id = 1",
            params![today],
        )
        .map_err(|e| format!("Failed to update max_seen_date: {}", e))?;
    }

    let trial_start_parsed = NaiveDate::parse_from_str(&trial_started_at, "%Y-%m-%d")
        .unwrap_or(today_date);
    let days_used = (today_date - trial_start_parsed).num_days().max(0);
    let trial_days_remaining = (TRIAL_MAX_DAYS - days_used).max(0);
    let trial_invoices_remaining = (TRIAL_MAX_INVOICES - invoices_created).max(0);

    if let Some(token) = license_token.filter(|t| !t.trim().is_empty()) {
        match verify_token_with_key(&token, verifying_key, machine_code) {
            Ok(payload) => {
                let amc_date = NaiveDate::parse_from_str(&payload.amc_expires_at, "%Y-%m-%d")
                    .map_err(|e| format!("Invalid amc_expires_at in license: {}", e))?;

                if let Some(ref lic_exp) = payload.license_expires_at {
                    let lic_exp_date = NaiveDate::parse_from_str(lic_exp, "%Y-%m-%d")
                        .map_err(|e| format!("Invalid license_expires_at in license: {}", e))?;
                    if today_date > lic_exp_date {
                        let exp_msg = format!("Subscription license expired on {}.", lic_exp);
                        return Ok(LicenseStatus {
                            status: "expired".to_string(),
                            machine_code: machine_code.to_string(),
                            shop_name: Some(payload.shop_name),
                            plan: Some(payload.plan),
                            license_id: Some(payload.license_id),
                            issued_at: Some(payload.issued_at),
                            amc_expires_at: Some(payload.amc_expires_at),
                            license_expires_at: payload.license_expires_at,
                            updates_allowed: false,
                            trial_days_used: days_used,
                            trial_days_remaining,
                            trial_invoices_created: invoices_created,
                            trial_invoices_remaining,
                            clock_tampered: false,
                            message: exp_msg,
                        });
                    }
                }

                let updates_allowed = today_date <= amc_date;
                let msg = if updates_allowed {
                    format!("Licensed to {} ({}).", payload.shop_name, payload.plan)
                } else {
                    format!(
                        "Licensed to {} ({}). AMC expired on {}; app updates require AMC renewal.",
                        payload.shop_name, payload.plan, payload.amc_expires_at
                    )
                };

                return Ok(LicenseStatus {
                    status: "active".to_string(),
                    machine_code: machine_code.to_string(),
                    shop_name: Some(payload.shop_name),
                    plan: Some(payload.plan),
                    license_id: Some(payload.license_id),
                    issued_at: Some(payload.issued_at),
                    amc_expires_at: Some(payload.amc_expires_at),
                    license_expires_at: payload.license_expires_at,
                    updates_allowed,
                    trial_days_used: days_used,
                    trial_days_remaining,
                    trial_invoices_created: invoices_created,
                    trial_invoices_remaining,
                    clock_tampered: false,
                    message: msg,
                });
            }
            Err(err_msg) => {
                return Ok(LicenseStatus {
                    status: "invalid".to_string(),
                    machine_code: machine_code.to_string(),
                    shop_name: None,
                    plan: None,
                    license_id: None,
                    issued_at: None,
                    amc_expires_at: None,
                    license_expires_at: None,
                    updates_allowed: false,
                    trial_days_used: days_used,
                    trial_days_remaining,
                    trial_invoices_created: invoices_created,
                    trial_invoices_remaining,
                    clock_tampered: false,
                    message: err_msg,
                });
            }
        }
    }

    // No license token stored -> evaluate 7-day / 25-invoice trial
    if days_used > TRIAL_MAX_DAYS || invoices_created >= TRIAL_MAX_INVOICES {
        Ok(LicenseStatus {
            status: "trial_expired".to_string(),
            machine_code: machine_code.to_string(),
            shop_name: None,
            plan: Some("trial".to_string()),
            license_id: None,
            issued_at: Some(trial_started_at),
            amc_expires_at: None,
            license_expires_at: None,
            updates_allowed: false,
            trial_days_used: days_used,
            trial_days_remaining: 0,
            trial_invoices_created: invoices_created,
            trial_invoices_remaining: 0,
            clock_tampered: false,
            message: "Free trial expired (7 days or 25 invoices reached). Please activate a license key.".to_string(),
        })
    } else {
        Ok(LicenseStatus {
            status: "trial".to_string(),
            machine_code: machine_code.to_string(),
            shop_name: None,
            plan: Some("trial".to_string()),
            license_id: None,
            issued_at: Some(trial_started_at),
            amc_expires_at: None,
            license_expires_at: None,
            updates_allowed: true,
            trial_days_used: days_used,
            trial_days_remaining,
            trial_invoices_created: invoices_created,
            trial_invoices_remaining,
            clock_tampered: false,
            message: format!(
                "Trial active: {} days left, {} invoices left.",
                trial_days_remaining, trial_invoices_remaining
            ),
        })
    }
}

pub fn activate_license_inner(
    conn: &Connection,
    token: &str,
    today: &str,
    machine_code: &str,
    verifying_key: &VerifyingKey,
) -> Result<LicenseStatus, String> {
    let payload = verify_token_with_key(token, verifying_key, machine_code)?;
    let today_date = NaiveDate::parse_from_str(today, "%Y-%m-%d")
        .map_err(|e| format!("Invalid current date '{}': {}", today, e))?;

    if let Some(ref lic_exp) = payload.license_expires_at {
        let lic_exp_date = NaiveDate::parse_from_str(lic_exp, "%Y-%m-%d")
            .map_err(|e| format!("Invalid license_expires_at: {}", e))?;
        if today_date > lic_exp_date {
            return Err(format!("Cannot activate expired subscription license (expired on {}).", lic_exp));
        }
    }

    ensure_license_state_row(conn, today)?;
    conn.execute(
        "UPDATE license_state SET license_token = ?1 WHERE id = 1",
        params![token.trim()],
    )
    .map_err(|e| format!("Failed to store license_token: {}", e))?;

    get_license_status_inner(conn, today, machine_code, verifying_key)
}

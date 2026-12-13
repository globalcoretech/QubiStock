use base64::{engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD}, Engine as _};
use chrono::{Duration, Local};
use ed25519_dalek::{Signer, SigningKey};
use serde::Serialize;
use std::env;
use std::fs;
use std::process;

#[derive(Serialize)]
struct LicensePayload {
    v: u8,
    license_id: String,
    machine_code: String,
    shop_name: String,
    plan: String,
    issued_at: String,
    amc_expires_at: String,
    license_expires_at: Option<String>,
}

fn print_usage() {
    eprintln!(
        "Usage: qubistock_keygen --machine QS-XXXX-XXXX-XXXX --shop \"Shop Name\" [--plan single_pc|subscription] [--amc-days 365] [--license-days 365] [--key-file installer/license_private.key] [--license-id LIC-...]"
    );
}

fn load_private_key(path: &str) -> Result<SigningKey, String> {
    let raw = fs::read_to_string(path)
        .map_err(|e| format!("Failed to read private key '{}': {}", path, e))?;
    let trimmed = raw.trim();
    let bytes = if trimmed.len() == 64 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        (0..64)
            .step_by(2)
            .map(|i| u8::from_str_radix(&trimmed[i..i + 2], 16).map_err(|e| e.to_string()))
            .collect::<Result<Vec<u8>, _>>()?
    } else {
        STANDARD
            .decode(trimmed)
            .or_else(|_| URL_SAFE_NO_PAD.decode(trimmed))
            .map_err(|e| format!("Failed to decode private key (expected base64 or 64-char hex): {}", e))?
    };

    if bytes.len() != 32 {
        return Err(format!("Expected 32-byte Ed25519 seed, got {} bytes", bytes.len()));
    }
    let arr: [u8; 32] = bytes.try_into().unwrap();
    Ok(SigningKey::from_bytes(&arr))
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let mut machine: Option<String> = None;
    let mut shop: Option<String> = None;
    let mut plan = "single_pc".to_string();
    let mut amc_days: i64 = 365;
    let mut license_days: Option<i64> = None;
    let mut key_file = "installer/license_private.key".to_string();
    let mut license_id: Option<String> = None;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--machine" => {
                i += 1;
                machine = args.get(i).cloned();
            }
            "--shop" => {
                i += 1;
                shop = args.get(i).cloned();
            }
            "--plan" => {
                i += 1;
                if let Some(p) = args.get(i) {
                    plan = p.clone();
                }
            }
            "--amc-days" => {
                i += 1;
                amc_days = args
                    .get(i)
                    .and_then(|s| s.parse::<i64>().ok())
                    .unwrap_or(365);
            }
            "--license-days" => {
                i += 1;
                license_days = args.get(i).and_then(|s| s.parse::<i64>().ok());
            }
            "--key-file" => {
                i += 1;
                if let Some(k) = args.get(i) {
                    key_file = k.clone();
                }
            }
            "--license-id" => {
                i += 1;
                license_id = args.get(i).cloned();
            }
            "--help" | "-h" => {
                print_usage();
                process::exit(0);
            }
            other => {
                eprintln!("Unknown argument: {}", other);
                print_usage();
                process::exit(1);
            }
        }
        i += 1;
    }

    let machine_code = match machine {
        Some(m) if m.starts_with("QS-") => m.to_ascii_uppercase(),
        _ => {
            eprintln!("Error: --machine QS-XXXX-XXXX-XXXX is required.");
            print_usage();
            process::exit(1);
        }
    };

    let shop_name = match shop {
        Some(s) if !s.trim().is_empty() => s.trim().to_string(),
        _ => {
            eprintln!("Error: --shop \"Shop Name\" is required.");
            print_usage();
            process::exit(1);
        }
    };

    if plan != "single_pc" && plan != "subscription" {
        eprintln!("Error: --plan must be 'single_pc' or 'subscription'.");
        process::exit(1);
    }

    let signing_key = match load_private_key(&key_file) {
        Ok(k) => k,
        Err(e) => {
            eprintln!("Error: {}", e);
            process::exit(1);
        }
    };

    let today = Local::now().date_naive();
    let issued_at = today.format("%Y-%m-%d").to_string();
    let amc_expires_at = (today + Duration::days(amc_days)).format("%Y-%m-%d").to_string();
    let license_expires_at = if plan == "subscription" {
        let days = license_days.unwrap_or(365);
        Some((today + Duration::days(days)).format("%Y-%m-%d").to_string())
    } else {
        license_days.map(|d| (today + Duration::days(d)).format("%Y-%m-%d").to_string())
    };

    let lid = license_id.unwrap_or_else(|| {
        format!(
            "LIC-{}-{}",
            today.format("%Y%m%d"),
            machine_code.replace("QS-", "").replace('-', "")
        )
    });

    let payload = LicensePayload {
        v: 1,
        license_id: lid,
        machine_code,
        shop_name,
        plan,
        issued_at,
        amc_expires_at,
        license_expires_at,
    };

    let payload_json = serde_json::to_vec(&payload).expect("Failed to serialize license payload");
    let payload_b64 = URL_SAFE_NO_PAD.encode(&payload_json);
    let signing_input = format!("QSL1.{}", payload_b64);
    let sig = signing_key.sign(signing_input.as_bytes());
    let sig_b64 = URL_SAFE_NO_PAD.encode(sig.to_bytes());

    println!("QSL1.{}.{}", payload_b64, sig_b64);
}

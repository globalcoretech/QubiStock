use serde::{Deserialize, Serialize};
use rusqlite::{Connection, Result, params, OptionalExtension};
use crate::inventory::{
    add_stock_ledger_entry, calculate_weighted_average_cost, get_batch_available_stock,
    get_batch_expiry, get_qty_in_base_unit, upsert_batch,
};

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct InvoiceLine {
    #[serde(alias = "itemId")]
    pub item_id: i64,
    pub qty: i64,      // milli-units
    pub unit: String,
    pub rate: i64,     // paise
    pub taxable: i64,  // paise
    pub cgst: i64,     // paise
    pub sgst: i64,     // paise
    pub igst: i64,     // paise
    #[serde(alias = "batchNo", default)]
    pub batch_no: Option<String>,
    #[serde(default)]
    pub expiry: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct InvoicePayload {
    #[serde(alias = "invoiceNo")]
    pub invoice_no: String,
    pub date: String,
    #[serde(alias = "partyId")]
    pub party_id: i64,
    #[serde(alias = "godownId")]
    pub godown_id: i64,
    #[serde(alias = "type")]
    pub type_: String, // "purchase" or "sale"
    #[serde(alias = "paymentMode", default = "default_payment_mode")]
    pub payment_mode: String, // "cash", "credit", "upi_bank"
    #[serde(alias = "paidAmount", default)]
    pub paid_amount: i64, // paise
    #[serde(alias = "shopState", default)]
    pub shop_state: Option<String>,
    #[serde(alias = "supplierInvoiceNo", default)]
    pub supplier_invoice_no: Option<String>,
    #[serde(alias = "supplierInvoiceDate", default)]
    pub supplier_invoice_date: Option<String>,
    pub lines: Vec<InvoiceLine>,
}

impl Default for InvoicePayload {
    fn default() -> Self {
        Self {
            invoice_no: String::new(),
            date: String::new(),
            party_id: 0,
            godown_id: 0,
            type_: "sale".to_string(),
            payment_mode: "cash".to_string(),
            paid_amount: 0,
            shop_state: None,
            supplier_invoice_no: None,
            supplier_invoice_date: None,
            lines: Vec::new(),
        }
    }
}

fn default_payment_mode() -> String {
    "cash".to_string()
}

pub fn save_invoice(conn: &mut Connection, payload: InvoicePayload) -> Result<()> {
    // 0. Check period lock
    crate::audit::check_period_lock(conn, &payload.date)
        .map_err(|e| rusqlite::Error::InvalidParameterName(e))?;

    let is_sale = payload.type_ == "sale";

    // 0b. Validate Sales invoice_no or Purchase supplier_invoice_no
    if is_sale {
        let clean_no = payload.invoice_no.trim();
        if clean_no.is_empty() {
            return Err(rusqlite::Error::InvalidParameterName("Invoice number is required / बिल नंबर आवश्यक है".to_string()));
        }
        if clean_no.len() > 16 {
            return Err(rusqlite::Error::InvalidParameterName("Invoice number cannot exceed 16 characters / बिल नंबर 16 अक्षरों से अधिक नहीं हो सकता".to_string()));
        }
        if !clean_no.chars().all(|c| c.is_ascii_alphanumeric() || c == '/' || c == '-') {
            return Err(rusqlite::Error::InvalidParameterName("Invoice number can only contain letters, numbers, '/' and '-' / बिल नंबर में केवल अक्षर, अंक, '/' और '-' हो सकते हैं".to_string()));
        }
        let exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM sales WHERE LOWER(invoice_no) = LOWER(?1)",
            params![clean_no],
            |row| row.get(0),
        )?;
        if exists > 0 {
            return Err(rusqlite::Error::InvalidParameterName(format!("Invoice number '{}' already exists / बिल नंबर '{}' पहले से मौजूद है", clean_no, clean_no)));
        }
    } else if let Some(ref supp_no) = payload.supplier_invoice_no {
        let clean_supp = supp_no.trim();
        if !clean_supp.is_empty() {
            if clean_supp.len() > 30 {
                return Err(rusqlite::Error::InvalidParameterName("Supplier invoice number cannot exceed 30 characters / सप्लायर बिल नंबर 30 अक्षरों से अधिक नहीं हो सकता".to_string()));
            }
            let exists: i64 = conn.query_row(
                "SELECT COUNT(*) FROM purchases WHERE supplier_id = ?1 AND LOWER(supplier_invoice_no) = LOWER(?2)",
                params![payload.party_id, clean_supp],
                |row| row.get(0),
            )?;
            if exists > 0 {
                return Err(rusqlite::Error::InvalidParameterName("This supplier already has this invoice number / इस सप्लायर का यह बिल नंबर पहले से मौजूद है".to_string()));
            }
        }
    }

    let tx = conn.transaction()?;

    // 1. Check Party details (category, gstin, is_active)
    let (party_category, party_gstin, party_active): (String, Option<String>, i64) = tx.query_row(
        "SELECT category, gstin, COALESCE(is_active, 1) FROM parties WHERE id = ?1",
        params![payload.party_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))
    ).unwrap_or_else(|_| ("unregistered".to_string(), None, 1));
    if party_active == 0 {
        return Err(rusqlite::Error::InvalidParameterName(
            "Cannot create invoice for an inactive/archived party / निष्क्रिय पार्टी के लिए बिल नहीं बनाया जा सकता".to_string(),
        ));
    }

    let is_composition_supplier = !is_sale && party_category == "composition";

    // 2. State-based tax determination if shop_state is provided
    let is_interstate = if let Some(ref shop_st) = payload.shop_state {
        let clean_shop = shop_st.trim();
        if let Some(ref gstin) = party_gstin {
            let clean_gst = gstin.trim();
            if clean_gst.len() >= 2 {
                let party_state = &clean_gst[0..2];
                party_state != clean_shop
            } else {
                false
            }
        } else {
            false
        }
    } else {
        false
    };

    // 3. Calculate Total Amount & Process Lines
    let mut grand_total_paise = 0i64;
    let mut processed_lines = Vec::new();

    for mut line in payload.lines {
        if is_composition_supplier {
            // Composition supplier: no GST breakdown, input GST not counted
            line.cgst = 0;
            line.sgst = 0;
            line.igst = 0;
        } else if payload.shop_state.is_some() {
            let total_tax = line.cgst + line.sgst + line.igst;
            if total_tax > 0 {
                if is_interstate {
                    line.cgst = 0;
                    line.sgst = 0;
                    line.igst = total_tax;
                } else {
                    let half = total_tax / 2;
                    line.cgst = half;
                    line.sgst = total_tax - half;
                    line.igst = 0;
                }
            }
        }

        let line_total = line.taxable + line.cgst + line.sgst + line.igst;
        grand_total_paise += line_total;
        processed_lines.push(line);
    }

    // Determine actual paid amount
    let actual_paid_paise = match payload.payment_mode.as_str() {
        "cash" | "upi_bank" => grand_total_paise,
        "credit" => payload.paid_amount.clamp(0, grand_total_paise),
        _ => payload.paid_amount.clamp(0, grand_total_paise),
    };

    // 4. Insert Purchase or Sale Header
    if is_sale {
        tx.execute(
            "INSERT INTO sales (invoice_no, date, customer_id, payment_mode, paid_amount, total_amount) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![payload.invoice_no.trim(), payload.date, payload.party_id, payload.payment_mode, actual_paid_paise, grand_total_paise],
        )?;
    } else {
        let supp_no = payload.supplier_invoice_no.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty());
        let supp_date = payload.supplier_invoice_date.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty());
        tx.execute(
            "INSERT INTO purchases (invoice_no, date, supplier_id, payment_mode, paid_amount, total_amount, supplier_invoice_no, supplier_invoice_date) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![payload.invoice_no.trim(), payload.date, payload.party_id, payload.payment_mode, actual_paid_paise, grand_total_paise, supp_no, supp_date],
        )?;
    }

    // 5. Insert Lines & Stock Ledger
    for line in processed_lines {
        if line.qty <= 0 {
            return Err(rusqlite::Error::InvalidParameterName(
                "Item quantity must be greater than zero / मात्रा शून्य से अधिक होनी चाहिए".to_string(),
            ));
        }
        let mut factor = 1000i64; // 1 base unit
        let (base_unit, item_active): (String, i64) = tx.query_row(
            "SELECT base_unit, COALESCE(is_active, 1) FROM items WHERE id = ?1",
            params![line.item_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if item_active == 0 {
            return Err(rusqlite::Error::InvalidParameterName(
                "Cannot use an inactive/archived item in transaction / निष्क्रिय सामान का उपयोग नहीं किया जा सकता".to_string(),
            ));
        }
        if !base_unit.eq_ignore_ascii_case(&line.unit) {
            let f: Option<i64> = tx.query_row(
                "SELECT factor_to_base FROM item_units WHERE item_id = ?1 AND LOWER(unit_name) = LOWER(?2)",
                params![line.item_id, line.unit],
                |row| row.get(0)
            ).ok();
            if let Some(f_val) = f {
                factor = f_val;
            }
        }
        
        let qty_base = (line.qty * factor) / 1000;
        if qty_base <= 0 {
            return Err(rusqlite::Error::InvalidParameterName(
                "Item quantity must be greater than zero / मात्रा शून्य से अधिक होनी चाहिए".to_string(),
            ));
        }

        let (item_hsn, item_gst_rate): (Option<String>, Option<i64>) = tx.query_row(
            "SELECT hsn, gst_rate FROM items WHERE id = ?1",
            params![line.item_id],
            |row| Ok((row.get(0)?, row.get(1)?))
        ).unwrap_or((None, None));

        let clean_batch = line
            .batch_no
            .as_deref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty());
        let clean_expiry = line
            .expiry
            .as_deref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty());

        if is_sale {
            // Check total godown stock
            let mut stmt = tx.prepare("SELECT COALESCE(SUM(qty_base), 0) FROM stock_ledger WHERE item_id = ?1 AND godown_id = ?2")?;
            let current_stock: i64 = stmt.query_row(params![line.item_id, payload.godown_id], |row| row.get(0))?;
            if current_stock < qty_base {
                return Err(rusqlite::Error::InvalidParameterName("Stock kam hai!".to_string()));
            }

            let mut effective_expiry = clean_expiry.map(|s| s.to_string());
            if let Some(batch_no) = clean_batch {
                let batch_stock = get_batch_available_stock(&tx, line.item_id, payload.godown_id, batch_no)?;
                if batch_stock < qty_base {
                    return Err(rusqlite::Error::InvalidParameterName(format!(
                        "Insufficient stock for batch '{}' / बैच '{}' का स्टॉक कम है",
                        batch_no, batch_no
                    )));
                }
                if effective_expiry.is_none() {
                    effective_expiry = get_batch_expiry(&tx, line.item_id, batch_no)?;
                }
                if let Some(ref exp) = effective_expiry {
                    if !exp.trim().is_empty() && exp.trim() < payload.date.trim() {
                        return Err(rusqlite::Error::InvalidParameterName(format!(
                            "Cannot sell expired batch '{}' (expiry: {}, sale date: {}) / एक्सपायर बैच '{}' नहीं बेचा जा सकता",
                            batch_no, exp, payload.date, batch_no
                        )));
                    }
                }
            }

            // Snapshot Weighted Average Cost at the time of sale
            let wac = calculate_weighted_average_cost(&tx, line.item_id).unwrap_or(0);
            let cost_paise = (qty_base * wac) / 1000;

            tx.execute(
                "INSERT INTO sale_lines (invoice_no, item_id, qty, unit, rate, taxable, cgst, sgst, igst, cost_paise, hsn, gst_rate, batch_no, expiry) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                params![payload.invoice_no.trim(), line.item_id, line.qty, line.unit, line.rate, line.taxable, line.cgst, line.sgst, line.igst, cost_paise, item_hsn, item_gst_rate, clean_batch, effective_expiry.as_deref()]
            )?;
        } else {
            tx.execute(
                "INSERT INTO purchase_lines (invoice_no, item_id, qty, unit, rate, taxable, cgst, sgst, igst, hsn, gst_rate, batch_no, expiry) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![payload.invoice_no.trim(), line.item_id, line.qty, line.unit, line.rate, line.taxable, line.cgst, line.sgst, line.igst, item_hsn, item_gst_rate, clean_batch, clean_expiry]
            )?;

            if let Some(batch_no) = clean_batch {
                let cost_per_base_unit = if qty_base > 0 {
                    (line.taxable * 1000) / qty_base
                } else {
                    0
                };
                upsert_batch(&tx, line.item_id, batch_no, clean_expiry, cost_per_base_unit)?;
            }
        }

        let signed_qty = if is_sale { -qty_base } else { qty_base };
        let entry_type = if is_sale { "sale" } else { "purchase" };

        add_stock_ledger_entry(
            &tx,
            &payload.date,
            line.item_id,
            payload.godown_id,
            signed_qty,
            entry_type,
            Some(payload.invoice_no.trim()),
            None,
            Some(payload.party_id),
            clean_batch
        )?;
    }

    // 6. Insert Party Financial Ledger Entry
    if is_sale {
        // Sale invoice -> Customer Debit (Receivable)
        tx.execute(
            "INSERT INTO party_ledger (date, party_id, type, ref_id, debit, credit, payment_mode, remark) VALUES (?1, ?2, 'sale', ?3, ?4, 0, ?5, 'Sale invoice')",
            params![payload.date, payload.party_id, payload.invoice_no.trim(), grand_total_paise, payload.payment_mode],
        )?;
        // If paid amount > 0 -> Customer Credit (Payment Received)
        if actual_paid_paise > 0 {
            tx.execute(
                "INSERT INTO party_ledger (date, party_id, type, ref_id, debit, credit, payment_mode, remark) VALUES (?1, ?2, 'payment', ?3, 0, ?4, ?5, 'Invoice payment')",
                params![payload.date, payload.party_id, payload.invoice_no.trim(), actual_paid_paise, payload.payment_mode],
            )?;
        }
    } else {
        // Purchase invoice -> Supplier Credit (Payable)
        tx.execute(
            "INSERT INTO party_ledger (date, party_id, type, ref_id, debit, credit, payment_mode, remark) VALUES (?1, ?2, 'purchase', ?3, 0, ?4, ?5, 'Purchase invoice')",
            params![payload.date, payload.party_id, payload.invoice_no.trim(), grand_total_paise, payload.payment_mode],
        )?;
        // If paid amount > 0 -> Supplier Debit (Payment Paid)
        if actual_paid_paise > 0 {
            tx.execute(
                "INSERT INTO party_ledger (date, party_id, type, ref_id, debit, credit, payment_mode, remark) VALUES (?1, ?2, 'payment', ?3, ?4, 0, ?5, 'Invoice payment')",
                params![payload.date, payload.party_id, payload.invoice_no.trim(), actual_paid_paise, payload.payment_mode],
            )?;
        }
    }

    tx.commit()?;
    Ok(())
}

pub fn log_invoice_print(conn: &Connection, invoice_no: &str, bill_mode: &str) -> std::result::Result<(), String> {
    if bill_mode != "WITH_GST" && bill_mode != "WITHOUT_GST" {
        return Err(format!("Invalid bill_mode: {}. Must be WITH_GST or WITHOUT_GST", bill_mode));
    }
    let now = chrono::Local::now().to_rfc3339();
    conn.execute(
        "INSERT INTO invoice_print_log (invoice_no, bill_mode, printed_at) VALUES (?1, ?2, ?3)",
        params![invoice_no, bill_mode, now],
    ).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn get_last_invoice_print_mode(conn: &Connection, invoice_no: &str) -> std::result::Result<String, String> {
    let mode: Option<String> = conn.query_row(
        "SELECT bill_mode FROM invoice_print_log WHERE invoice_no = ?1 ORDER BY id DESC LIMIT 1",
        params![invoice_no],
        |r| r.get(0),
    ).optional().map_err(|e| e.to_string())?;

    Ok(mode.unwrap_or_else(|| "WITH_GST".to_string()))
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct NotePayload {
    #[serde(alias = "invoiceNo", default)]
    pub invoice_no: Option<String>,
    pub date: String,
    #[serde(alias = "partyId")]
    pub party_id: i64,
    #[serde(alias = "godownId")]
    pub godown_id: i64,
    #[serde(alias = "originalInvoiceNo", default)]
    pub original_invoice_no: Option<String>,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(alias = "shopState", default)]
    pub shop_state: Option<String>,
    pub lines: Vec<InvoiceLine>,
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct ExpiryWriteOffPayload {
    #[serde(alias = "writeoffNo", default)]
    pub writeoff_no: Option<String>,
    pub date: String,
    #[serde(alias = "godownId")]
    pub godown_id: i64,
    #[serde(alias = "itemId")]
    pub item_id: i64,
    #[serde(alias = "batchNo", default)]
    pub batch_no: Option<String>,
    #[serde(default)]
    pub expiry: Option<String>,
    pub qty: i64, // positive milli-units
    pub unit: String,
    #[serde(default)]
    pub reason: Option<String>,
}

fn save_note_inner(
    conn: &mut Connection,
    is_credit_note: bool,
    payload: NotePayload,
    user_name: Option<&str>,
) -> std::result::Result<String, String> {
    crate::audit::check_period_lock(conn, &payload.date)?;
    if payload.lines.is_empty() {
        return Err("At least one line item is required / कम से कम एक आइटम आवश्यक है".to_string());
    }

    let (bill_type, default_prefix, header_table, lines_table, ledger_type, entity_type) = if is_credit_note {
        ("credit_note", "CN", "credit_notes", "credit_note_lines", "credit_note", "credit_note")
    } else {
        ("debit_note", "DN", "debit_notes", "debit_note_lines", "debit_note", "debit_note")
    };

    let inv_no = match payload.invoice_no.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(no) => no.to_string(),
        None => crate::commands::get_next_bill_number_inner(conn, bill_type, &payload.date, Some(default_prefix))?,
    };

    let exists: i64 = conn
        .query_row(
            &format!("SELECT COUNT(*) FROM {} WHERE LOWER(invoice_no) = LOWER(?1)", header_table),
            params![inv_no],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if exists > 0 {
        return Err(format!("Note number '{}' already exists", inv_no));
    }

    let tx = conn.transaction().map_err(|e| e.to_string())?;

    let clean_orig = payload.original_invoice_no.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty());
    let clean_reason = payload.reason.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty());

    let (party_category, party_gstin, party_active): (String, Option<String>, i64) = tx
        .query_row(
            "SELECT category, gstin, COALESCE(is_active, 1) FROM parties WHERE id = ?1",
            params![payload.party_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap_or_else(|_| ("unregistered".to_string(), None, 1));
    if party_active == 0 && clean_orig.is_none() {
        return Err("Cannot create standalone return note for an inactive/archived party / निष्क्रिय पार्टी के लिए स्वतंत्र रिटर्न नोट नहीं बनाया जा सकता".to_string());
    }

    let is_composition_supplier = !is_credit_note && party_category == "composition";
    let is_interstate = payload
        .shop_state
        .as_deref()
        .zip(party_gstin.as_deref())
        .map(|(shop, gstin)| {
            let s = shop.trim();
            let g = gstin.trim();
            g.len() >= 2 && &g[0..2] != s
        })
        .unwrap_or(false);

    let mut grand_total_paise = 0i64;
    let mut processed_lines = Vec::with_capacity(payload.lines.len());
    for mut line in payload.lines {
        if is_composition_supplier {
            line.cgst = 0;
            line.sgst = 0;
            line.igst = 0;
        } else if payload.shop_state.is_some() {
            let total_tax = line.cgst + line.sgst + line.igst;
            if total_tax > 0 {
                if is_interstate {
                    line.cgst = 0;
                    line.sgst = 0;
                    line.igst = total_tax;
                } else {
                    let half = total_tax / 2;
                    line.cgst = half;
                    line.sgst = total_tax - half;
                    line.igst = 0;
                }
            }
        }
        grand_total_paise += line.taxable + line.cgst + line.sgst + line.igst;
        processed_lines.push(line);
    }

    let now = chrono::Local::now().to_rfc3339();

    tx.execute(
        &format!(
            "INSERT INTO {} (invoice_no, date, party_id, original_invoice_no, reason, total_amount, status, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'active', ?7)",
            header_table
        ),
        params![inv_no, payload.date, payload.party_id, clean_orig, clean_reason, grand_total_paise, now],
    )
    .map_err(|e| e.to_string())?;

    let mut batch_requested_map: std::collections::HashMap<(i64, String), i64> = std::collections::HashMap::new();
    if let Some(orig_no) = clean_orig {
        let orig_table = if is_credit_note { "sales" } else { "purchases" };
        let orig_status: Option<String> = tx
            .query_row(
                &format!("SELECT COALESCE(status, 'active') FROM {} WHERE invoice_no = ?1", orig_table),
                params![orig_no],
                |r| r.get(0),
            )
            .ok();
        if orig_status.as_deref() == Some("cancelled") {
            return Err(format!("Cannot create return against cancelled invoice '{}' / रद्द बिल '{}' के विरुद्ध वापसी नहीं हो सकती", orig_no, orig_no));
        }
    }

    for line in processed_lines {
        let qty_base = get_qty_in_base_unit(&tx, line.item_id, line.qty, &line.unit)
            .map_err(|e| e.to_string())?;
        if qty_base <= 0 {
            return Err("Quantity must be greater than zero".to_string());
        }

        let clean_batch = line.batch_no.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty());

        if let Some(orig_no) = clean_orig {
            let orig_lines_table = if is_credit_note { "sale_lines" } else { "purchase_lines" };
            let batch_key = clean_batch.map(|b| b.to_lowercase()).unwrap_or_default();

            let mut orig_stmt = tx
                .prepare(&format!(
                    "SELECT qty, unit FROM {} WHERE invoice_no = ?1 AND item_id = ?2 AND (?3 = '' OR LOWER(COALESCE(batch_no, '')) = ?3)",
                    orig_lines_table
                ))
                .map_err(|e| e.to_string())?;
            let orig_rows = orig_stmt
                .query_map(params![orig_no, line.item_id, &batch_key], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
                })
                .map_err(|e| e.to_string())?;
            let mut orig_qty_base: i64 = 0;
            for r in orig_rows {
                let (q, u) = r.map_err(|e| e.to_string())?;
                orig_qty_base += get_qty_in_base_unit(&tx, line.item_id, q, &u).unwrap_or(q);
            }

            let mut prev_ret_stmt = tx
                .prepare(&format!(
                    "SELECT l.qty, l.unit FROM {} l
                     JOIN {} h ON l.invoice_no = h.invoice_no
                     WHERE h.original_invoice_no = ?1 AND COALESCE(h.status, 'active') <> 'cancelled'
                       AND l.item_id = ?2 AND (?3 = '' OR LOWER(COALESCE(l.batch_no, '')) = ?3)",
                    lines_table, header_table
                ))
                .map_err(|e| e.to_string())?;
            let prev_rows = prev_ret_stmt
                .query_map(params![orig_no, line.item_id, &batch_key], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
                })
                .map_err(|e| e.to_string())?;
            let mut prev_ret_base: i64 = 0;
            for r in prev_rows {
                let (q, u) = r.map_err(|e| e.to_string())?;
                prev_ret_base += get_qty_in_base_unit(&tx, line.item_id, q, &u).unwrap_or(q);
            }

            let already_in_note = batch_requested_map
                .get(&(line.item_id, batch_key.clone()))
                .copied()
                .unwrap_or(0);
            let remaining = orig_qty_base - prev_ret_base - already_in_note;
            if qty_base > remaining {
                return Err(format!(
                    "Return quantity exceeds remaining returnable quantity ({:.2}) for invoice '{}' / वापसी मात्रा मूल बिल '{}' की शेष मात्रा से अधिक है",
                    remaining.max(0) as f64 / 1000.0,
                    orig_no,
                    orig_no
                ));
            }
            batch_requested_map.insert((line.item_id, batch_key), already_in_note + qty_base);
        }
        let mut effective_expiry = line.expiry.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()).map(|s| s.to_string());
        if effective_expiry.is_none() {
            if let Some(batch_no) = clean_batch {
                effective_expiry = get_batch_expiry(&tx, line.item_id, batch_no).map_err(|e| e.to_string())?;
            }
        }

        // Debit note reduces stock (purchase return) — expired batches are allowed, but stock must be available.
        if !is_credit_note {
            let current_stock: i64 = tx
                .query_row(
                    "SELECT COALESCE(SUM(qty_base), 0) FROM stock_ledger WHERE item_id = ?1 AND godown_id = ?2",
                    params![line.item_id, payload.godown_id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if current_stock < qty_base {
                return Err("Insufficient stock for debit note return / डेबिट नोट वापसी के लिए स्टॉक कम है".to_string());
            }
            if let Some(batch_no) = clean_batch {
                let batch_stock = get_batch_available_stock(&tx, line.item_id, payload.godown_id, batch_no)
                    .map_err(|e| e.to_string())?;
                if batch_stock < qty_base {
                    return Err(format!("Insufficient stock for batch '{}'", batch_no));
                }
            }
        }

        let (item_hsn, item_gst_rate, item_active): (Option<String>, Option<i64>, i64) = tx
            .query_row(
                "SELECT hsn, gst_rate, COALESCE(is_active, 1) FROM items WHERE id = ?1",
                params![line.item_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap_or((None, None, 1));
        if item_active == 0 && clean_orig.is_none() {
            return Err("Cannot use an inactive/archived item in standalone return note / निष्क्रिय सामान का उपयोग नहीं किया जा सकता".to_string());
        }

        tx.execute(
            &format!(
                "INSERT INTO {} (invoice_no, item_id, qty, unit, rate, taxable, cgst, sgst, igst, hsn, gst_rate, batch_no, expiry)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                lines_table
            ),
            params![
                inv_no, line.item_id, line.qty, line.unit, line.rate, line.taxable,
                line.cgst, line.sgst, line.igst, item_hsn, item_gst_rate, clean_batch, effective_expiry.as_deref()
            ],
        )
        .map_err(|e| e.to_string())?;

        // Credit Note (sale return) adds stock (+qty_base); Debit Note (purchase return) deducts stock (-qty_base).
        let signed_qty = if is_credit_note { qty_base } else { -qty_base };
        add_stock_ledger_entry(
            &tx,
            &payload.date,
            line.item_id,
            payload.godown_id,
            signed_qty,
            ledger_type,
            Some(&inv_no),
            None,
            Some(payload.party_id),
            clean_batch,
        )
        .map_err(|e| e.to_string())?;
    }

    // Party Ledger: Credit Note reduces customer receivable (credit = grand_total); Debit Note reduces supplier payable (debit = grand_total).
    let (debit, credit, default_remark) = if is_credit_note {
        (0, grand_total_paise, "Credit Note (Sale Return)")
    } else {
        (grand_total_paise, 0, "Debit Note (Purchase Return)")
    };
    tx.execute(
        "INSERT INTO party_ledger (date, party_id, type, ref_id, debit, credit, payment_mode, remark)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'adjustment', ?7)",
        params![payload.date, payload.party_id, ledger_type, inv_no, debit, credit, clean_reason.unwrap_or(default_remark)],
    )
    .map_err(|e| e.to_string())?;

    let after_json = serde_json::json!({
        "invoice_no": inv_no,
        "party_id": payload.party_id,
        "original_invoice_no": clean_orig,
        "total_amount": grand_total_paise,
    })
    .to_string();
    crate::audit::write_audit(
        &tx,
        entity_type,
        &inv_no,
        "create",
        None,
        Some(&after_json),
        clean_reason,
        user_name,
    )?;

    tx.commit().map_err(|e| e.to_string())?;
    Ok(inv_no)
}

pub fn save_credit_note_inner(
    conn: &mut Connection,
    payload: NotePayload,
    user_name: Option<&str>,
) -> std::result::Result<String, String> {
    save_note_inner(conn, true, payload, user_name)
}

pub fn save_debit_note_inner(
    conn: &mut Connection,
    payload: NotePayload,
    user_name: Option<&str>,
) -> std::result::Result<String, String> {
    save_note_inner(conn, false, payload, user_name)
}

pub fn save_expiry_writeoff_inner(
    conn: &mut Connection,
    payload: ExpiryWriteOffPayload,
    user_name: Option<&str>,
) -> std::result::Result<String, String> {
    crate::audit::check_period_lock(conn, &payload.date)?;
    if payload.qty <= 0 {
        return Err("Write-off quantity must be greater than zero".to_string());
    }

    let wo_no = match payload.writeoff_no.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(no) => no.to_string(),
        None => crate::commands::get_next_bill_number_inner(conn, "writeoff", &payload.date, Some("EXP"))?,
    };

    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM stock_writeoffs WHERE LOWER(writeoff_no) = LOWER(?1)",
            params![wo_no],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if exists > 0 {
        return Err(format!("Write-off number '{}' already exists", wo_no));
    }

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let qty_base = get_qty_in_base_unit(&tx, payload.item_id, payload.qty, &payload.unit)
        .map_err(|e| e.to_string())?;

    let current_stock: i64 = tx
        .query_row(
            "SELECT COALESCE(SUM(qty_base), 0) FROM stock_ledger WHERE item_id = ?1 AND godown_id = ?2",
            params![payload.item_id, payload.godown_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if current_stock < qty_base {
        return Err("Insufficient stock for write-off / राइट-ऑफ के लिए स्टॉक कम है".to_string());
    }

    let clean_batch = payload.batch_no.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty());
    let mut effective_expiry = payload.expiry.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()).map(|s| s.to_string());
    if let Some(batch_no) = clean_batch {
        let batch_stock = get_batch_available_stock(&tx, payload.item_id, payload.godown_id, batch_no)
            .map_err(|e| e.to_string())?;
        if batch_stock < qty_base {
            return Err(format!("Insufficient stock for batch '{}'", batch_no));
        }
        if effective_expiry.is_none() {
            effective_expiry = get_batch_expiry(&tx, payload.item_id, batch_no).map_err(|e| e.to_string())?;
        }
    }

    let now = chrono::Local::now().to_rfc3339();
    let clean_reason = payload.reason.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty());

    tx.execute(
        "INSERT INTO stock_writeoffs (writeoff_no, date, godown_id, item_id, batch_no, expiry, qty, unit, reason, status, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'active', ?10)",
        params![
            wo_no, payload.date, payload.godown_id, payload.item_id, clean_batch,
            effective_expiry.as_deref(), payload.qty, payload.unit, clean_reason, now
        ],
    )
    .map_err(|e| e.to_string())?;

    add_stock_ledger_entry(
        &tx,
        &payload.date,
        payload.item_id,
        payload.godown_id,
        -qty_base,
        "writeoff",
        Some(&wo_no),
        None,
        None,
        clean_batch,
    )
    .map_err(|e| e.to_string())?;

    let after_json = serde_json::json!({
        "writeoff_no": wo_no,
        "item_id": payload.item_id,
        "godown_id": payload.godown_id,
        "batch_no": clean_batch,
        "expiry": effective_expiry,
        "qty": payload.qty,
        "unit": payload.unit,
    })
    .to_string();
    crate::audit::write_audit(
        &tx,
        "stock_writeoff",
        &wo_no,
        "create",
        None,
        Some(&after_json),
        clean_reason.or(Some("Expiry / damage write-off")),
        user_name,
    )?;

    tx.commit().map_err(|e| e.to_string())?;
    Ok(wo_no)
}

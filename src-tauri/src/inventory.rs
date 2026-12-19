use rusqlite::{Connection, Result, params, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ItemBatchInfo {
    pub item_id: i64,
    pub item_name: String,
    pub base_unit: String,
    pub godown_id: i64,
    pub batch_no: String,
    pub expiry: Option<String>,
    pub qty_base: i64,
    pub cost_per_base_unit: i64,
    pub is_expired: bool,
}

// 1. Multi-unit conversion to base unit
pub fn get_qty_in_base_unit(conn: &Connection, item_id: i64, qty_milli: i64, unit_name: &str) -> Result<i64> {
    // Check if the given unit is the base unit itself
    let base_unit: String = conn.query_row(
        "SELECT base_unit FROM items WHERE id = ?1",
        params![item_id],
        |row| row.get(0),
    )?;

    if base_unit.eq_ignore_ascii_case(unit_name) {
        return Ok(qty_milli);
    }

    // Look up conversion factor (in milli-units, e.g. 50_000 for 50)
    let factor: Option<i64> = conn.query_row(
        "SELECT factor_to_base FROM item_units WHERE item_id = ?1 AND LOWER(unit_name) = LOWER(?2)",
        params![item_id, unit_name],
        |row| row.get(0),
    ).optional()?;

    match factor {
        Some(f) => {
            // factor is in milli-units.
            // if factor is 50,000 (meaning 50 base units per unit)
            // qty_milli * factor / 1000
            Ok((qty_milli * f) / 1000)
        },
        None => Err(rusqlite::Error::QueryReturnedNoRows)
    }
}

// 2. Append stock ledger
pub fn add_stock_ledger_entry(
    conn: &Connection, 
    date: &str, 
    item_id: i64, 
    godown_id: i64, 
    qty_base_milli: i64, 
    entry_type: &str, 
    ref_id: Option<&str>, 
    linked_id: Option<i64>,
    party_id: Option<i64>, 
    batch: Option<&str>
) -> Result<i64> {
    conn.execute(
        "INSERT INTO stock_ledger (date, item_id, godown_id, qty_base, type, ref_id, linked_id, party_id, batch)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![date, item_id, godown_id, qty_base_milli, entry_type, ref_id, linked_id, party_id, batch],
    )?;
    Ok(conn.last_insert_rowid())
}

// 4. Stock Reversal Function
pub fn reverse_stock_ledger_entry(
    conn: &Connection,
    original_id: i64,
    date: &str,
    new_ref_id: &str
) -> Result<i64> {
    // Check if already reversed
    let already_reversed: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM stock_ledger WHERE linked_id = ?1 AND type = 'reversal')",
        params![original_id],
        |row| row.get(0)
    )?;
    
    if already_reversed {
        return Err(rusqlite::Error::InvalidParameterName(
            "Already reversed".to_string()
        ));
    }

    // Fetch the original entry
    let (item_id, godown_id, orig_qty_base, _orig_type, party_id, batch): (i64, i64, i64, String, Option<i64>, Option<String>) = conn.query_row(
        "SELECT item_id, godown_id, qty_base, type, party_id, batch FROM stock_ledger WHERE id = ?1",
        params![original_id],
        |row| Ok((
            row.get(0)?,
            row.get(1)?,
            row.get(2)?,
            row.get(3)?,
            row.get(4)?,
            row.get(5)?
        ))
    )?;

    // Calculate reversed qty
    let reversed_qty = -orig_qty_base;
    let entry_type = "reversal";

    // Insert reversal
    add_stock_ledger_entry(
        conn,
        date,
        item_id,
        godown_id,
        reversed_qty,
        entry_type,
        Some(new_ref_id),
        Some(original_id),
        party_id,
        batch.as_deref()
    )
}

// 3. Weighted Average Cost Logic (in paise per base milli-unit... wait, cost per base unit)
// cost per base unit (paise/base_unit) = total_paise / (total_milli_units / 1000)
// To keep precision, we can return i64 paise per 1 whole base unit.
pub fn calculate_weighted_average_cost(conn: &Connection, item_id: i64) -> Result<i64> {
    let mut stmt = conn.prepare(
        "SELECT pl.qty, pl.unit, pl.taxable 
         FROM purchase_lines pl 
         JOIN purchases p ON pl.invoice_no = p.invoice_no
         WHERE pl.item_id = ?1 AND COALESCE(p.status, 'active') <> 'cancelled'"
    )?;

    let purchase_iter = stmt.query_map(params![item_id], |row| {
        Ok((
            row.get::<_, i64>(0)?, // qty (milli)
            row.get::<_, String>(1)?, // unit
            row.get::<_, i64>(2)?, // taxable (paise)
        ))
    })?;

    let mut total_value = 0; // paise
    let mut total_base_qty_milli = 0;

    for p in purchase_iter {
        let (qty, unit, taxable) = p?;
        let base_qty_milli = get_qty_in_base_unit(conn, item_id, qty, &unit)?;
        
        total_value += taxable;
        total_base_qty_milli += base_qty_milli;
    }

    if total_base_qty_milli == 0 {
        // Fallback for opening-stock-only items: prefer stocked batches (qty_base > 0) with recorded cost;
        // only fall back to all batches if no stocked batch has a cost. Otherwise return 0 since
        // opening stock entries do not store unit cost in stock_ledger.
        let stocked_batch_cost: Option<i64> = conn
            .query_row(
                "SELECT CAST(AVG(b.cost_per_base_unit) AS INTEGER)
                 FROM batches b
                 JOIN (
                     SELECT LOWER(COALESCE(batch, '')) AS batch_key, COALESCE(SUM(qty_base), 0) AS qty_base
                     FROM stock_ledger
                     WHERE item_id = ?1
                     GROUP BY LOWER(COALESCE(batch, ''))
                 ) s ON s.batch_key = LOWER(b.batch_no)
                 WHERE b.item_id = ?1 AND b.cost_per_base_unit > 0 AND s.qty_base > 0",
                params![item_id],
                |r| r.get(0),
            )
            .ok()
            .flatten();
        if let Some(cost) = stocked_batch_cost {
            return Ok(cost);
        }
        let any_batch_cost: Option<i64> = conn
            .query_row(
                "SELECT CAST(AVG(cost_per_base_unit) AS INTEGER) FROM batches WHERE item_id = ?1 AND cost_per_base_unit > 0",
                params![item_id],
                |r| r.get(0),
            )
            .ok()
            .flatten();
        return Ok(any_batch_cost.unwrap_or(0));
    }

    // Return cost in paise per 1 whole base unit
    // total_value / (total_base_qty_milli / 1000.0) -> total_value * 1000 / total_base_qty_milli
    Ok((total_value * 1000) / total_base_qty_milli)
}

pub fn upsert_batch(
    conn: &Connection,
    item_id: i64,
    batch_no: &str,
    expiry: Option<&str>,
    cost_per_base_unit: i64,
) -> Result<()> {
    let clean_batch = batch_no.trim();
    if clean_batch.is_empty() {
        return Ok(());
    }
    let clean_expiry = expiry.map(|s| s.trim()).filter(|s| !s.is_empty());
    conn.execute(
        "INSERT INTO batches (item_id, batch_no, expiry, cost_per_base_unit)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(item_id, batch_no) DO UPDATE SET
           expiry = COALESCE(excluded.expiry, batches.expiry),
           cost_per_base_unit = CASE WHEN excluded.cost_per_base_unit > 0 THEN excluded.cost_per_base_unit ELSE batches.cost_per_base_unit END",
        params![item_id, clean_batch, clean_expiry, cost_per_base_unit],
    )?;
    Ok(())
}

pub fn get_batch_available_stock(
    conn: &Connection,
    item_id: i64,
    godown_id: i64,
    batch_no: &str,
) -> Result<i64> {
    conn.query_row(
        "SELECT COALESCE(SUM(qty_base), 0) FROM stock_ledger WHERE item_id = ?1 AND godown_id = ?2 AND batch = ?3",
        params![item_id, godown_id, batch_no.trim()],
        |row| row.get(0),
    )
}

pub fn get_batch_expiry(
    conn: &Connection,
    item_id: i64,
    batch_no: &str,
) -> Result<Option<String>> {
    let exp: Option<Option<String>> = conn
        .query_row(
            "SELECT expiry FROM batches WHERE item_id = ?1 AND batch_no = ?2",
            params![item_id, batch_no.trim()],
            |row| row.get(0),
        )
        .optional()?;
    Ok(exp.flatten().filter(|s| !s.trim().is_empty()))
}

/// Returns batches with positive stock in the given godown, sorted FEFO:
/// 1) non-expired batches with earliest expiry first (undated after dated)
/// 2) expired batches last (earliest expiry first)
pub fn get_item_batches_inner(
    conn: &Connection,
    item_id: i64,
    godown_id: i64,
    as_of_date: &str,
) -> std::result::Result<Vec<ItemBatchInfo>, String> {
    let clean_date = as_of_date.trim();
    let mut stmt = conn
        .prepare(
            "SELECT sl.item_id, i.name, i.base_unit, sl.godown_id, sl.batch,
                    b.expiry, SUM(sl.qty_base) AS qty_base, COALESCE(b.cost_per_base_unit, 0)
             FROM stock_ledger sl
             JOIN items i ON i.id = sl.item_id
             LEFT JOIN batches b ON b.item_id = sl.item_id AND b.batch_no = sl.batch
             WHERE sl.item_id = ?1 AND sl.godown_id = ?2
               AND sl.batch IS NOT NULL AND TRIM(sl.batch) <> ''
             GROUP BY sl.batch
             HAVING SUM(sl.qty_base) > 0",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![item_id, godown_id], |row| {
            let expiry: Option<String> = row.get(5)?;
            let clean_exp = expiry.filter(|s| !s.trim().is_empty());
            let is_expired = clean_exp
                .as_deref()
                .map(|e| e.trim() < clean_date)
                .unwrap_or(false);
            Ok(ItemBatchInfo {
                item_id: row.get(0)?,
                item_name: row.get(1)?,
                base_unit: row.get(2)?,
                godown_id: row.get(3)?,
                batch_no: row.get(4)?,
                expiry: clean_exp,
                qty_base: row.get(6)?,
                cost_per_base_unit: row.get(7)?,
                is_expired,
            })
        })
        .map_err(|e| e.to_string())?;

    let mut list: Vec<ItemBatchInfo> = rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    list.sort_by(|a, b| {
        a.is_expired
            .cmp(&b.is_expired)
            .then_with(|| match (&a.expiry, &b.expiry) {
                (Some(ea), Some(eb)) => ea.cmp(eb),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => std::cmp::Ordering::Equal,
            })
            .then_with(|| a.batch_no.cmp(&b.batch_no))
    });
    Ok(list)
}

pub fn get_expired_batches_inner(
    conn: &Connection,
    as_of_date: &str,
    godown_id: Option<i64>,
) -> std::result::Result<Vec<ItemBatchInfo>, String> {
    let clean_date = as_of_date.trim();
    let sql = if godown_id.is_some() {
        "SELECT sl.item_id, i.name, i.base_unit, sl.godown_id, sl.batch,
                b.expiry, SUM(sl.qty_base) AS qty_base, COALESCE(b.cost_per_base_unit, 0)
         FROM stock_ledger sl
         JOIN items i ON i.id = sl.item_id
         JOIN batches b ON b.item_id = sl.item_id AND b.batch_no = sl.batch
         WHERE sl.batch IS NOT NULL AND TRIM(sl.batch) <> ''
           AND b.expiry IS NOT NULL AND TRIM(b.expiry) <> ''
           AND b.expiry < ?1
           AND sl.godown_id = ?2
         GROUP BY sl.item_id, sl.godown_id, sl.batch
         HAVING SUM(sl.qty_base) > 0
         ORDER BY b.expiry ASC, i.name ASC, sl.batch ASC"
    } else {
        "SELECT sl.item_id, i.name, i.base_unit, sl.godown_id, sl.batch,
                b.expiry, SUM(sl.qty_base) AS qty_base, COALESCE(b.cost_per_base_unit, 0)
         FROM stock_ledger sl
         JOIN items i ON i.id = sl.item_id
         JOIN batches b ON b.item_id = sl.item_id AND b.batch_no = sl.batch
         WHERE sl.batch IS NOT NULL AND TRIM(sl.batch) <> ''
           AND b.expiry IS NOT NULL AND TRIM(b.expiry) <> ''
           AND b.expiry < ?1
         GROUP BY sl.item_id, sl.godown_id, sl.batch
         HAVING SUM(sl.qty_base) > 0
         ORDER BY b.expiry ASC, i.name ASC, sl.batch ASC"
    };

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let map_row = |row: &rusqlite::Row| {
        Ok(ItemBatchInfo {
            item_id: row.get(0)?,
            item_name: row.get(1)?,
            base_unit: row.get(2)?,
            godown_id: row.get(3)?,
            batch_no: row.get(4)?,
            expiry: row.get(5)?,
            qty_base: row.get(6)?,
            cost_per_base_unit: row.get(7)?,
            is_expired: true,
        })
    };

    let rows = if let Some(gid) = godown_id {
        stmt.query_map(params![clean_date, gid], map_row).map_err(|e| e.to_string())?
    } else {
        stmt.query_map(params![clean_date], map_row).map_err(|e| e.to_string())?
    };

    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct NearExpiryBatchInfo {
    pub item_id: i64,
    pub item_name: String,
    pub base_unit: String,
    pub godown_id: i64,
    pub godown_name: String,
    pub batch_no: String,
    pub expiry: String,
    pub qty_base: i64,
    pub cost_per_base_unit: i64,
    pub cost_paise: i64,
    pub days_left: i64,
}

pub fn get_near_expiry_batches_inner(
    conn: &Connection,
    as_of_date: &str,
    days_ahead: i64,
    godown_id: Option<i64>,
) -> std::result::Result<Vec<NearExpiryBatchInfo>, String> {
    let clean_date = as_of_date.trim();
    let base_date = chrono::NaiveDate::parse_from_str(clean_date, "%Y-%m-%d")
        .map_err(|_| format!("Invalid as_of_date '{}': expected YYYY-MM-DD", clean_date))?;
    let clamped_days = days_ahead.max(0);
    let cutoff_date = (base_date + chrono::Duration::days(clamped_days))
        .format("%Y-%m-%d")
        .to_string();

    let sql = if godown_id.is_some() {
        "SELECT sl.item_id, i.name, i.base_unit, sl.godown_id, COALESCE(g.name, 'Main Godown'),
                sl.batch, b.expiry, SUM(sl.qty_base) AS qty_base, COALESCE(b.cost_per_base_unit, 0)
         FROM stock_ledger sl
         JOIN items i ON i.id = sl.item_id
         JOIN batches b ON b.item_id = sl.item_id AND b.batch_no = sl.batch
         LEFT JOIN godowns g ON g.id = sl.godown_id
         WHERE COALESCE(i.is_active, 1) = 1
           AND sl.batch IS NOT NULL AND TRIM(sl.batch) <> ''
           AND b.expiry IS NOT NULL AND TRIM(b.expiry) <> ''
           AND b.expiry >= ?1 AND b.expiry <= ?2
           AND sl.godown_id = ?3
         GROUP BY sl.item_id, sl.godown_id, sl.batch
         HAVING SUM(sl.qty_base) > 0
         ORDER BY b.expiry ASC, i.name ASC, sl.batch ASC"
    } else {
        "SELECT sl.item_id, i.name, i.base_unit, sl.godown_id, COALESCE(g.name, 'Main Godown'),
                sl.batch, b.expiry, SUM(sl.qty_base) AS qty_base, COALESCE(b.cost_per_base_unit, 0)
         FROM stock_ledger sl
         JOIN items i ON i.id = sl.item_id
         JOIN batches b ON b.item_id = sl.item_id AND b.batch_no = sl.batch
         LEFT JOIN godowns g ON g.id = sl.godown_id
         WHERE COALESCE(i.is_active, 1) = 1
           AND sl.batch IS NOT NULL AND TRIM(sl.batch) <> ''
           AND b.expiry IS NOT NULL AND TRIM(b.expiry) <> ''
           AND b.expiry >= ?1 AND b.expiry <= ?2
         GROUP BY sl.item_id, sl.godown_id, sl.batch
         HAVING SUM(sl.qty_base) > 0
         ORDER BY b.expiry ASC, i.name ASC, sl.batch ASC"
    };

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let map_row = |row: &rusqlite::Row| {
        let expiry: String = row.get(6)?;
        let qty_base: i64 = row.get(7)?;
        let cost_per_base_unit: i64 = row.get(8)?;
        let days_left = chrono::NaiveDate::parse_from_str(expiry.trim(), "%Y-%m-%d")
            .map(|exp_d| (exp_d - base_date).num_days())
            .unwrap_or(0);
        let cost_paise = ((qty_base as i128 * cost_per_base_unit as i128) / 1000) as i64;
        Ok(NearExpiryBatchInfo {
            item_id: row.get(0)?,
            item_name: row.get(1)?,
            base_unit: row.get(2)?,
            godown_id: row.get(3)?,
            godown_name: row.get(4)?,
            batch_no: row.get(5)?,
            expiry,
            qty_base,
            cost_per_base_unit,
            cost_paise,
            days_left,
        })
    };

    let rows = if let Some(gid) = godown_id {
        stmt.query_map(params![clean_date, cutoff_date, gid], map_row).map_err(|e| e.to_string())?
    } else {
        stmt.query_map(params![clean_date, cutoff_date], map_row).map_err(|e| e.to_string())?
    };

    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn mask_near_expiry_for_role(items: &mut [NearExpiryBatchInfo], role: &str) {
    if role == "staff" {
        for item in items {
            item.cost_per_base_unit = 0;
            item.cost_paise = 0;
        }
    }
}

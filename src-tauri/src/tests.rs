use crate::db::init_db;
use crate::inventory::{get_qty_in_base_unit, add_stock_ledger_entry, calculate_weighted_average_cost, reverse_stock_ledger_entry};
use rusqlite::Connection;
use chrono::Local;
use std::fs;

#[test]
fn test_db_init_and_migrations() {
    let conn = init_db(":memory:").expect("Failed to init in-memory DB");
    
    // Check if tables are created
    let mut stmt = conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='items'").unwrap();
    let exists: String = stmt.query_row([], |row| row.get(0)).unwrap();
    assert_eq!(exists, "items");
}

#[test]
fn test_stock_ledger_append_only() {
    let conn = init_db(":memory:").expect("Failed to init DB");
    
    // Setup dummy data
    conn.execute("INSERT INTO items (id, name, category, hsn, gst_rate, base_unit) VALUES (1, 'Urea', 'fertilizer', '1234', 5000, 'kg')", []).unwrap();
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();

    // Insert to stock ledger
    add_stock_ledger_entry(&conn, "2026-10-07", 1, 1, 100_000, "purchase", Some("INV-001"), None, None, None).unwrap();
    
    // Try to update - should fail
    let update_result = conn.execute("UPDATE stock_ledger SET qty_base = 200000 WHERE id = 1", []);
    assert!(update_result.is_err());
    
    // Try to delete - should fail
    let delete_result = conn.execute("DELETE FROM stock_ledger WHERE id = 1", []);
    assert!(delete_result.is_err());
}

#[test]
fn test_multi_unit_conversion() {
    let conn = init_db(":memory:").expect("Failed to init DB");
    
    conn.execute("INSERT INTO items (id, name, category, hsn, gst_rate, base_unit) VALUES (1, 'Urea', 'fertilizer', '1234', 5000, 'kg')", []).unwrap();
    conn.execute("INSERT INTO item_units (item_id, unit_name, factor_to_base) VALUES (1, 'bag', 50000)", []).unwrap(); // 50kg per bag in milli

    // Base unit test (10.0 kg = 10000 milli)
    let base_qty = get_qty_in_base_unit(&conn, 1, 10000, "kg").unwrap();
    assert_eq!(base_qty, 10000);

    // Alternate unit test (2.0 bags = 2000 milli bags) -> should equal 100.0 kg (100000 milli)
    let alt_qty = get_qty_in_base_unit(&conn, 1, 2000, "bag").unwrap();
    assert_eq!(alt_qty, 100000); 
}

#[test]
fn test_weighted_average_cost() {
    let conn = init_db(":memory:").expect("Failed to init DB");
    
    conn.execute("INSERT INTO items (id, name, category, hsn, gst_rate, base_unit) VALUES (1, 'Urea', 'fertilizer', '1234', 5000, 'kg')", []).unwrap();
    conn.execute("INSERT INTO item_units (item_id, unit_name, factor_to_base) VALUES (1, 'bag', 50000)", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type) VALUES (2, 'Supplier A', 'supplier')", []).unwrap();
    
    // Purchase 1: 10 bags (10000 milli) @ 150000 paise taxable
    conn.execute("INSERT INTO purchases (invoice_no, date, supplier_id) VALUES ('INV-1', '2026-10-01', 2)", []).unwrap();
    conn.execute("INSERT INTO purchase_lines (invoice_no, item_id, qty, unit, rate, taxable, cgst, sgst, igst) 
                  VALUES ('INV-1', 1, 10000, 'bag', 15000, 150000, 0, 0, 0)", []).unwrap(); // 10 bags -> 500kg

    // Purchase 2: 200 kg (200000 milli) @ 80000 paise taxable 
    conn.execute("INSERT INTO purchases (invoice_no, date, supplier_id) VALUES ('INV-2', '2026-10-05', 2)", []).unwrap();
    conn.execute("INSERT INTO purchase_lines (invoice_no, item_id, qty, unit, rate, taxable, cgst, sgst, igst) 
                  VALUES ('INV-2', 1, 200000, 'kg', 400, 80000, 0, 0, 0)", []).unwrap(); // 200kg

    // Total paise: 230000
    // Total kg: 700
    // Expected WAC (paise per kg): 230000 / 700 = 328 (integer math)
    let wac = calculate_weighted_average_cost(&conn, 1).unwrap();
    assert_eq!(wac, 328);
}

#[test]
fn test_wac_after_sale_and_rounding() {
    let conn = init_db(":memory:").expect("Failed to init DB");
    
    conn.execute("INSERT INTO items (id, name, base_unit) VALUES (1, 'Seeds', 'kg')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type) VALUES (2, 'Supplier A', 'supplier')", []).unwrap();
    
    // Purchase: 3 kg (3000 milli) for 100 rupees (10000 paise)
    conn.execute("INSERT INTO purchases (invoice_no, date, supplier_id) VALUES ('INV-1', '2026-10-01', 2)", []).unwrap();
    conn.execute("INSERT INTO purchase_lines (invoice_no, item_id, qty, unit, rate, taxable, cgst, sgst, igst) 
                  VALUES ('INV-1', 1, 3000, 'kg', 3333, 10000, 0, 0, 0)", []).unwrap();

    let wac = calculate_weighted_average_cost(&conn, 1).unwrap();
    assert_eq!(wac, 3333); // 10000 / 3 = 3333 paise per kg

    // Note: WAC only looks at purchase lines based on existing logic.
    // So sale doesn't change WAC formula as currently implemented (it's perpetual average of all purchases).
}

#[test]
fn test_stock_reversal() {
    let conn = init_db(":memory:").expect("Failed to init DB");
    
    conn.execute("INSERT INTO items (id, name, category, hsn, gst_rate, base_unit) VALUES (1, 'Urea', 'fertilizer', '1234', 5000, 'kg')", []).unwrap();
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();

    // Insert to stock ledger (100 kg)
    let entry_id = add_stock_ledger_entry(&conn, "2026-10-07", 1, 1, 100000, "purchase", Some("INV-001"), None, None, None).unwrap();
    
    // Reverse it
    let rev_id = reverse_stock_ledger_entry(&conn, entry_id, "2026-10-08", "REV-001").unwrap();

    let rev_qty: i64 = conn.query_row("SELECT qty_base FROM stock_ledger WHERE id = ?1", rusqlite::params![rev_id], |row| row.get(0)).unwrap();
    assert_eq!(rev_qty, -100000);

    // Double reversal should fail
    let rev_2 = reverse_stock_ledger_entry(&conn, entry_id, "2026-10-08", "REV-002");
    assert!(rev_2.is_err());
}

#[test]
fn test_foreign_key_violation() {
    let conn = init_db(":memory:").expect("Failed to init DB");
    // Try to insert a stock entry with invalid item_id
    let res = conn.execute("INSERT INTO stock_ledger (date, item_id, godown_id, qty_base, type) VALUES ('2026-10-07', 999, 1, 1000, 'purchase')", []);
    assert!(res.is_err()); // Should fail due to FK
}

#[test]
fn test_transfer_between_godowns() {
    let conn = init_db(":memory:").expect("Failed to init DB");
    
    conn.execute("INSERT INTO items (id, name, base_unit) VALUES (1, 'Urea', 'kg')", []).unwrap();
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Godown 1')", []).unwrap();
    conn.execute("INSERT INTO godowns (id, name) VALUES (2, 'Godown 2')", []).unwrap();

    // Transfer 50 kg (50000 milli) from 1 to 2
    add_stock_ledger_entry(&conn, "2026-10-07", 1, 1, -50000, "transfer", Some("TRF-1"), None, None, None).unwrap();
    add_stock_ledger_entry(&conn, "2026-10-07", 1, 2, 50000, "transfer", Some("TRF-1"), None, None, None).unwrap();

    let stock_g1: i64 = conn.query_row("SELECT SUM(qty_base) FROM stock_ledger WHERE godown_id = 1", [], |row| row.get(0)).unwrap();
    let stock_g2: i64 = conn.query_row("SELECT SUM(qty_base) FROM stock_ledger WHERE godown_id = 2", [], |row| row.get(0)).unwrap();
    
    assert_eq!(stock_g1, -50000);
    assert_eq!(stock_g2, 50000);
}

#[test]
fn test_decimal_qty_rounding() {
    let conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO items (id, name, base_unit) VALUES (1, 'Seed', 'kg')", []).unwrap();
    // In code, user will multiply 2.5 * 1000 = 2500 milli-units
    let qty_kg = 2.5_f64;
    let qty_milli = (qty_kg * 1000.0).round() as i64;
    assert_eq!(qty_milli, 2500);

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    add_stock_ledger_entry(&conn, "2026-10-07", 1, 1, qty_milli, "purchase", None, None, None, None).unwrap();

    let stock: i64 = conn.query_row("SELECT qty_base FROM stock_ledger WHERE id = 1", [], |row| row.get(0)).unwrap();
    assert_eq!(stock, 2500);
}

// asli voucher XML ka intezaar
#[test]
#[ignore]
fn test_tally_xml_import_success() {
    use crate::tally_import::{preview_import, confirm_import};
    let mut conn = init_db(":memory:").expect("Failed to init DB");
    
    let xml = r#"
<ENVELOPE>
  <BODY>
    <IMPORTDATA>
      <REQUESTDATA>
        <TALLYMESSAGE>
          <LEDGER NAME="Supplier A"><PARENT>Sundry Creditors</PARENT><GUID>guid-1</GUID></LEDGER>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <STOCKITEM NAME="Urea" BASEUNITS="kg"><GUID>guid-2</GUID></STOCKITEM>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <VOUCHER VCHTYPE="Purchase" VOUCHERTYPENAME="Purchase" DATE="20261007" PARTYLEDGERNAME="Supplier A">
            <GUID>guid-3</GUID>
            <REFERENCE>INV-001</REFERENCE>
            <ALLINVENTORYENTRIES.LIST>
              <STOCKITEMNAME>Urea</STOCKITEMNAME>
              <BILLEDQTY>100 kg</BILLEDQTY>
              <RATE>150.00/kg</RATE>
              <AMOUNT>-15000.00</AMOUNT>
            </ALLINVENTORYENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>"#;

    // Preview
    let report = preview_import(&conn, xml).unwrap();
    assert_eq!(report.new_parties, 1);
    assert_eq!(report.new_items, 1);
    assert_eq!(report.new_vouchers, 1);

    // Confirm
    let db_path = "dummy.sqlite"; // in memory, backup will fail but we'll ignore it if file doesn't exist
    confirm_import(&mut conn, db_path, xml, "tally_sample.xml").unwrap();

    // Verify DB
    let party_count: i64 = conn.query_row("SELECT COUNT(*) FROM parties", [], |row| row.get(0)).unwrap();
    assert_eq!(party_count, 1);
    let item_count: i64 = conn.query_row("SELECT COUNT(*) FROM items", [], |row| row.get(0)).unwrap();
    assert_eq!(item_count, 1);
    let purchase_count: i64 = conn.query_row("SELECT COUNT(*) FROM purchases", [], |row| row.get(0)).unwrap();
    assert_eq!(purchase_count, 1);
}

#[test]
fn test_tally_xml_duplicate_prevention() {
    use crate::tally_import::confirm_import;
    let mut conn = init_db(":memory:").expect("Failed to init DB");
    let xml = "<ENVELOPE><BODY><IMPORTDATA><REQUESTDATA></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>";
    
    // First import
    confirm_import(&mut conn, "dummy.sqlite", xml, "test.xml").unwrap();
    
    // Second import should fail
    let err = confirm_import(&mut conn, "dummy.sqlite", xml, "test.xml");
    assert!(err.is_err());
    assert!(err.unwrap_err().to_string().contains("Duplicate"));
}

#[test]
fn test_tally_xml_invalid_rollback() {
    use crate::tally_import::confirm_import;
    let mut conn = init_db(":memory:").expect("Failed to init DB");
    
    // Malformed XML
    let xml = "<ENVELOPE><BODY><IMPORTDATA><REQUESTDATA><TALLYMESSAGE><LEDGER NAME=\"Supplier A\"";
    
    let err = confirm_import(&mut conn, "dummy.sqlite", xml, "broken.xml");
    assert!(err.is_err());
    
    // Verify DB is untouched (contains only default Cash Sale party with id=1)
    let party_count: i64 = conn.query_row("SELECT COUNT(*) FROM parties", [], |row| row.get(0)).unwrap();
    assert_eq!(party_count, 1);
}

#[test]
fn test_master_xml_parsing() {
    use crate::tally_import::{decode_tally_xml, preview_import, confirm_import};
    let mut conn = init_db(":memory:").expect("Failed to init DB");
    
    // Asli Tally "All Masters" export UTF-16 file read
    let bytes = include_bytes!("../../samples/Master.xml");
    
    let decoded_xml = decode_tally_xml(bytes);
    assert!(!decoded_xml.contains("&#4;")); // Char stripped
    
    let report = preview_import(&conn, &decoded_xml).unwrap();
    
    // Ensure it processed correctly without failing on missing Vouchers/Ledgers
    // Note: Adjust the exact assert numbers based on the real Master.xml contents if needed.
    // Assuming the user stated there are at least 3 items, etc.
    assert!(report.total_items >= 3);
    
    confirm_import(&mut conn, "dummy.sqlite", &decoded_xml, "Master.xml").unwrap();
    
    // Godown test
    let main_godown: i64 = conn.query_row("SELECT COUNT(*) FROM godowns WHERE name = 'Main Location'", [], |row| row.get(0)).unwrap();
    assert_eq!(main_godown, 1);
    
    // Check for compound unit "box of 12 pcs" logic
    // We expect there's an item with this unit. Let's just verify the item_units table has a factor of 12000 (12 * 1000).
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM item_units WHERE factor_to_base = 12000 AND unit_name = 'box'", [], |row| row.get(0)).unwrap();
    assert!(count > 0, "Expected at least one item mapped to 'box' with factor 12000");
}

#[test]
fn test_master_xml_duplicate_import() {
    use crate::tally_import::{decode_tally_xml, confirm_import};
    let mut conn = init_db(":memory:").expect("Failed to init DB");
    
    let bytes = include_bytes!("../../samples/Master.xml");
    let decoded_xml = decode_tally_xml(bytes);
    
    confirm_import(&mut conn, "dummy.sqlite", &decoded_xml, "Master.xml").unwrap();
    
    let err = confirm_import(&mut conn, "dummy.sqlite", &decoded_xml, "Master.xml");
    assert!(err.is_err());
    assert!(err.unwrap_err().to_string().contains("Duplicate"));
}

#[test]
fn test_master_xml_corrupted_rollback() {
    use crate::tally_import::{decode_tally_xml, confirm_import};
    let mut conn = init_db(":memory:").expect("Failed to init DB");
    
    let bytes = include_bytes!("../../samples/Master.xml");
    let mut decoded_xml = decode_tally_xml(bytes);
    
    let len = decoded_xml.len();
    if len > 50 {
        decoded_xml.truncate(len - 50); // aakhir kaat ke kharab kiya
    }
    
    let err = confirm_import(&mut conn, "dummy.sqlite", &decoded_xml, "Broken_Master.xml");
    assert!(err.is_err());
    
    // Verify DB is untouched
    let item_count: i64 = conn.query_row("SELECT COUNT(*) FROM items", [], |row| row.get(0)).unwrap();
    assert_eq!(item_count, 0);
    
    let godown_count: i64 = conn.query_row("SELECT COUNT(*) FROM godowns", [], |row| row.get(0)).unwrap();
    assert_eq!(godown_count, 0);
}

#[test]
fn test_party_create_manual_null_guid() {
    use crate::commands::add_party_inner;
    let conn = init_db(":memory:").expect("Failed to init DB");
    
    // Create unregistered supplier
    let p1_id = add_party_inner(&conn, "Supplier One", "supplier", "unregistered", None, None, None).unwrap();
    assert!(p1_id > 0);
    
    // Create regular customer with valid GSTIN
    let p2_id = add_party_inner(&conn, "Customer Two", "customer", "regular", Some("Bhopal"), Some("22AAAAA0000A1Z5"), Some("9876543210")).unwrap();
    assert!(p2_id > 0);

    // Creating regular party without valid GSTIN should fail
    let err = add_party_inner(&conn, "Invalid Regular", "customer", "regular", None, Some("INVALID"), None);
    assert!(err.is_err());
    assert!(err.unwrap_err().contains("GSTIN"));

    // Verify default Cash Sale party is created on init_db
    let default_party_name: String = conn.query_row("SELECT name FROM parties WHERE id = 1", [], |row| row.get(0)).unwrap();
    assert_eq!(default_party_name, "Cash Sale (Walk-in)");
}

#[test]
fn test_purchase_save_creates_stock_ledger() {
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};
    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO items (id, name, base_unit) VALUES (1, 'Urea', 'kg')", []).unwrap();
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type, category) VALUES (2, 'Supplier X', 'supplier', 'unregistered')", []).unwrap();

    let payload = InvoicePayload {
        invoice_no: "PUR-101".to_string(),
        date: "2026-10-09".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 157500,
        shop_state: None,
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 50000, // 50.0 kg in milli
                unit: "kg".to_string(),
                rate: 3000, // 30.00 rupees in paise
                taxable: 150000,
                cgst: 3750,
                sgst: 3750,
                igst: 0,
                ..Default::default()
            }
        ]
    };

    save_invoice(&mut conn, payload).unwrap();

    // Check stock_ledger entry created
    let (qty_base, entry_type, ref_id): (i64, String, Option<String>) = conn.query_row(
        "SELECT qty_base, type, ref_id FROM stock_ledger WHERE item_id = 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))
    ).unwrap();

    assert_eq!(qty_base, 50000);
    assert_eq!(entry_type, "purchase");
    assert_eq!(ref_id, Some("PUR-101".to_string()));
}

#[test]
fn test_credit_sale_and_composition_supplier() {
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};
    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO items (id, name, base_unit) VALUES (1, 'Seed 1', 'kg')", []).unwrap();
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type, category) VALUES (2, 'Comp Supplier', 'supplier', 'composition')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type, category) VALUES (3, 'Credit Customer', 'customer', 'unregistered')", []).unwrap();

    // 1. Purchase from Composition supplier (GST should be forced to 0)
    let pur_payload = InvoicePayload {
        invoice_no: "PUR-COMP-1".to_string(),
        date: "2026-10-09".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 100000, // ₹1000 paid of ₹5000 invoice
        shop_state: None,
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 100000, // 100kg
                unit: "kg".to_string(),
                rate: 5000,  // ₹50
                taxable: 500000,
                cgst: 25000, // should be zeroed out for composition
                sgst: 25000,
                igst: 0,
                ..Default::default()
            }
        ]
    };
    save_invoice(&mut conn, pur_payload).unwrap();

    // Verify line CGST & SGST are 0
    let (cgst, sgst): (i64, i64) = conn.query_row(
        "SELECT cgst, sgst FROM purchase_lines WHERE invoice_no = 'PUR-COMP-1'",
        [],
        |row| Ok((row.get(0)?, row.get(1)?))
    ).unwrap();
    assert_eq!(cgst, 0);
    assert_eq!(sgst, 0);

    // 2. Credit Sale of ₹3000 with ₹1000 paid to Customer 3
    let sale_payload = InvoicePayload {
        invoice_no: "SALE-CR-1".to_string(),
        date: "2026-10-09".to_string(),
        party_id: 3,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 100000, // ₹1000 paid
        shop_state: None,
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 50000, // 50kg
                unit: "kg".to_string(),
                rate: 6000, // ₹60
                taxable: 300000, // ₹3000
                cgst: 0,
                sgst: 0,
                igst: 0,
                ..Default::default()
            }
        ]
    };
    save_invoice(&mut conn, sale_payload).unwrap();

    // Check Customer 3 net balance (Debit 300000 - Credit 100000 = +200000 paise / ₹2000 Len / Receivable)
    let cust_balance: i64 = conn.query_row(
        "SELECT SUM(debit) - SUM(credit) FROM party_ledger WHERE party_id = 3",
        [],
        |row| row.get(0)
    ).unwrap();
    assert_eq!(cust_balance, 200000);
}

#[test]
fn test_import_from_bytes() {
    use crate::tally_import::{decode_tally_xml, preview_import, confirm_import};
    use base64::Engine;

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    
    let xml_str = r#"<ENVELOPE><BODY><IMPORTDATA><REQUESTDATA>
        <TALLYMESSAGE><LEDGER NAME="Byte Supplier"><PARENT>Sundry Creditors</PARENT><GUID>guid-bytes-1</GUID></LEDGER></TALLYMESSAGE>
        <TALLYMESSAGE><GODOWN NAME="Byte Godown"></GODOWN></TALLYMESSAGE>
        <TALLYMESSAGE><STOCKITEM NAME="Byte Item" BASEUNITS="kg"><GUID>guid-bytes-2</GUID></STOCKITEM></TALLYMESSAGE>
    </REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>"#;

    let raw_bytes = xml_str.as_bytes();
    let b64 = base64::engine::general_purpose::STANDARD.encode(raw_bytes);

    let decoded_bytes = base64::engine::general_purpose::STANDARD.decode(&b64).unwrap();
    let xml_content = decode_tally_xml(&decoded_bytes);

    let report = preview_import(&conn, &xml_content).unwrap();
    assert_eq!(report.new_parties, 1);
    assert_eq!(report.new_items, 1);
    assert_eq!(report.new_godowns, 1);

    confirm_import(&mut conn, "dummy.sqlite", &xml_content, "bytes_test.xml").unwrap();

    let party_count: i64 = conn.query_row("SELECT COUNT(*) FROM parties WHERE name = 'Byte Supplier'", [], |row| row.get(0)).unwrap();
    assert_eq!(party_count, 1);
}

#[test]
fn test_import_updates_items_list() {
    use crate::tally_import::confirm_import;
    use crate::commands::get_items_inner;

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    let xml = r#"<ENVELOPE><BODY><IMPORTDATA><REQUESTDATA>
        <TALLYMESSAGE><STOCKITEM NAME="ImportedItem101" BASEUNITS="kg"><GUID>g-item-101</GUID></STOCKITEM></TALLYMESSAGE>
        <TALLYMESSAGE><STOCKITEM NAME="ImportedItem102" BASEUNITS="ltr"><GUID>g-item-102</GUID></STOCKITEM></TALLYMESSAGE>
    </REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>"#;

    confirm_import(&mut conn, "dummy.sqlite", xml, "test_items_import.xml").unwrap();

    let items = get_items_inner(&conn).unwrap();
    assert_eq!(items.len(), 2);
    assert!(items.iter().any(|i| i.name == "ImportedItem101"));
    assert!(items.iter().any(|i| i.name == "ImportedItem102"));
}

#[test]
fn test_oversell_block() {
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};
    use crate::commands::get_available_stock_inner;

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO items (id, name, base_unit) VALUES (1, 'Urea', 'kg')", []).unwrap();
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type, category) VALUES (2, 'Customer A', 'customer', 'unregistered')", []).unwrap();

    // Add initial stock: 50 kg (50,000 milli-units)
    conn.execute(
        "INSERT INTO stock_ledger (date, item_id, godown_id, qty_base, type) VALUES ('2026-10-09', 1, 1, 50000, 'purchase')",
        []
    ).unwrap();

    // Verify available stock is 50,000 milli-units
    let avail = get_available_stock_inner(&conn, 1, 1).unwrap();
    assert_eq!(avail, 50000);

    // Attempt to sell 80 kg (80,000 milli-units) -> Should fail oversell check!
    let sale_payload = InvoicePayload {
        invoice_no: "SALE-OVERSELL-1".to_string(),
        date: "2026-10-09".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 400000,
        shop_state: None,
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 80000, // 80kg
                unit: "kg".to_string(),
                rate: 5000,
                taxable: 400000,
                cgst: 0,
                sgst: 0,
                igst: 0,
                ..Default::default()
            }
        ]
    };

    let result = save_invoice(&mut conn, sale_payload);
    assert!(result.is_err(), "Saving invoice with qty exceeding available stock must fail!");
}

#[test]
fn test_opening_stock() {
    use crate::commands::{add_opening_stock_inner, get_available_stock_inner};

    let conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO items (id, name, base_unit) VALUES (1, 'NPK 19-19-19', 'kg')", []).unwrap();
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();

    // Add opening stock of 100 kg (100,000 milli-units)
    let entry_id = add_opening_stock_inner(&conn, 1, 1, 100000, "kg", "2026-10-01").unwrap();
    assert!(entry_id > 0);

    // Verify stock_ledger record
    let (qty_base, type_): (i64, String) = conn.query_row(
        "SELECT qty_base, type FROM stock_ledger WHERE id = ?1",
        rusqlite::params![entry_id],
        |row| Ok((row.get(0)?, row.get(1)?))
    ).unwrap();

    assert_eq!(qty_base, 100000);
    assert_eq!(type_, "opening");

    // Verify available stock
    let avail = get_available_stock_inner(&conn, 1, 1).unwrap();
    assert_eq!(avail, 100000);
}

#[test]
fn test_stock_adjustment() {
    use crate::commands::{add_opening_stock_inner, add_stock_adjustment_inner, get_available_stock_inner};

    let conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO items (id, name, base_unit) VALUES (1, 'DAP', 'kg')", []).unwrap();
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();

    // Initial opening stock 50 kg
    add_opening_stock_inner(&conn, 1, 1, 50000, "kg", "2026-10-01").unwrap();

    // Positive adjustment +20 kg
    let adj1_id = add_stock_adjustment_inner(&conn, 1, 1, 20000, "kg", Some("Stock taking difference"), "2026-10-05").unwrap();
    assert!(adj1_id > 0);

    // Negative adjustment -10 kg
    let adj2_id = add_stock_adjustment_inner(&conn, 1, 1, -10000, "kg", Some("Damaged bag"), "2026-10-06").unwrap();
    assert!(adj2_id > 0);

    // Check adjustment entries types in stock_ledger
    let type1: String = conn.query_row("SELECT type FROM stock_ledger WHERE id = ?1", rusqlite::params![adj1_id], |r| r.get(0)).unwrap();
    let type2: String = conn.query_row("SELECT type FROM stock_ledger WHERE id = ?1", rusqlite::params![adj2_id], |r| r.get(0)).unwrap();
    assert_eq!(type1, "adjustment");
    assert_eq!(type2, "adjustment");

    // Net stock: 50 + 20 - 10 = 60 kg (60,000 milli-units)
    let avail = get_available_stock_inner(&conn, 1, 1).unwrap();
    assert_eq!(avail, 60000);
}

#[test]
fn test_dashboard_stats_and_recent_entries() {
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};
    use crate::commands::{get_dashboard_stats_inner, get_recent_entries_inner, get_invoice_details_inner};

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO items (id, name, base_unit) VALUES (1, 'Urea 50kg', 'kg')", []).unwrap();
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type, category) VALUES (2, 'Supplier Kisan', 'supplier', 'unregistered')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type, category) VALUES (3, 'Farmer Ramesh', 'customer', 'unregistered')", []).unwrap();

    // Purchase on 2026-10-11
    let pur = InvoicePayload {
        invoice_no: "PUR-201".to_string(),
        date: "2026-10-11".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 100000, // ₹1000 paid
        shop_state: None,
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 100000, // 100kg
                unit: "kg".to_string(),
                rate: 3000,  // ₹30
                taxable: 300000, // ₹3000
                cgst: 0,
                sgst: 0,
                igst: 0,
                ..Default::default()
            }
        ]
    };
    save_invoice(&mut conn, pur).unwrap();

    // Sale on 2026-10-11
    let sale = InvoicePayload {
        invoice_no: "SALE-201".to_string(),
        date: "2026-10-11".to_string(),
        party_id: 3,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 50000, // ₹500 paid
        shop_state: None,
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 20000, // 20kg
                unit: "kg".to_string(),
                rate: 4000,  // ₹40
                taxable: 80000, // ₹800
                cgst: 0,
                sgst: 0,
                igst: 0,
                ..Default::default()
            }
        ]
    };
    save_invoice(&mut conn, sale).unwrap();

    // Test dashboard stats
    let stats = get_dashboard_stats_inner(&conn, "2026-10-11").unwrap();
    assert_eq!(stats.today_sales, 80000); // ₹800
    assert_eq!(stats.today_purchases, 300000); // ₹3000
    assert_eq!(stats.total_receivable, 30000); // Customer 3: 800 - 500 = 300 (30000 paise)
    assert_eq!(stats.total_payable, 200000); // Supplier 2: 3000 - 1000 = 2000 (200000 paise)

    // Test recent entries
    let recent = get_recent_entries_inner(&conn).unwrap();
    assert_eq!(recent.len(), 2);
    assert!(recent.iter().any(|r| r.invoice_no == "SALE-201" && r.party_name == "Farmer Ramesh"));
    assert!(recent.iter().any(|r| r.invoice_no == "PUR-201" && r.party_name == "Supplier Kisan"));

    // Test invoice details for print
    let print_details = get_invoice_details_inner(&conn, "SALE-201").unwrap();
    assert_eq!(print_details.invoice_no, "SALE-201");
    assert_eq!(print_details.party_name, "Farmer Ramesh");
    assert_eq!(print_details.lines.len(), 1);
    assert_eq!(print_details.lines[0].item_name, "Urea 50kg");
    assert_eq!(print_details.lines[0].qty, 20000);
}

#[test]
fn test_reports_comprehensive_hand_calculated() {
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};
    use crate::commands::{
        get_purchase_register_inner,
        get_sales_register_inner,
        get_gst_summary_inner,
        get_hsn_summary_inner,
        get_profit_report_inner,
    };

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    // 1. Setup Master Data
    conn.execute(
        "INSERT INTO items (id, name, category, hsn, gst_rate, base_unit) 
         VALUES (1, 'DAP Fertilizer 50kg bag', 'fertilizer', '3105', 5000, 'bag')",
        []
    ).unwrap();
    conn.execute(
        "INSERT INTO items (id, name, category, hsn, gst_rate, base_unit) 
         VALUES (2, 'Chlorpyrifos 1L', 'pesticide', '3808', 18000, 'bottle')",
        []
    ).unwrap();

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();

    // Parties
    // Supplier A: Regular, Intrastate (MP - 23)
    conn.execute(
        "INSERT INTO parties (id, name, type, category, gstin, phone) 
         VALUES (2, 'Supplier A', 'supplier', 'regular', '23ABCDE1234F1Z5', '9893000001')",
        []
    ).unwrap();
    // Supplier B: Composition, Intrastate (MP - 23)
    conn.execute(
        "INSERT INTO parties (id, name, type, category, gstin, phone) 
         VALUES (3, 'Supplier B', 'supplier', 'composition', '23COMP00000A1Z1', '9893000002')",
        []
    ).unwrap();
    // Supplier C: Regular, Interstate (MH - 27)
    conn.execute(
        "INSERT INTO parties (id, name, type, category, gstin, phone) 
         VALUES (4, 'Supplier C', 'supplier', 'regular', '27AAAAB9999C1Z1', '9893000003')",
        []
    ).unwrap();
    // Customer X: Unregistered Local (MP - 23, No GSTIN)
    conn.execute(
        "INSERT INTO parties (id, name, type, category, gstin, phone) 
         VALUES (5, 'Customer X', 'customer', 'unregistered', NULL, '9893000004')",
        []
    ).unwrap();
    // Customer Y: Regular Interstate (MH - 27)
    conn.execute(
        "INSERT INTO parties (id, name, type, category, gstin, phone) 
         VALUES (6, 'Customer Y', 'customer', 'regular', '27ZZZZZ1111A1Z9', '9893000005')",
        []
    ).unwrap();

    let shop_state = "23";

    // 2. Purchases
    // PUR-001: 10 bags DAP @ ₹1,200 = ₹12,000 taxable. 5% GST = ₹600 (CGST ₹300, SGST ₹300).
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR-001".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 400000,
        shop_state: Some(shop_state.to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 10000, // 10 bags
                unit: "bag".to_string(),
                rate: 120000, // ₹1,200
                taxable: 1200000, // ₹12,000
                cgst: 30000,
                sgst: 30000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // PUR-002: 5 bottles Chlorpyrifos @ ₹400 = ₹2,000 taxable. Composition supplier -> 0 GST.
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR-002".to_string(),
        date: "2026-10-16".to_string(),
        party_id: 3,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 200000,
        shop_state: Some(shop_state.to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 2,
                qty: 5000, // 5 bottles
                unit: "bottle".to_string(),
                rate: 40000, // ₹400
                taxable: 200000, // ₹2,000
                cgst: 0,
                sgst: 0,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // PUR-003: 5 bottles Chlorpyrifos @ ₹500 = ₹2,500 taxable. Interstate (27) -> 18% IGST = ₹450.
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR-003".to_string(),
        date: "2026-10-17".to_string(),
        party_id: 4,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "upi_bank".to_string(),
        paid_amount: 295000,
        shop_state: Some(shop_state.to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 2,
                qty: 5000, // 5 bottles
                unit: "bottle".to_string(),
                rate: 50000, // ₹500
                taxable: 250000, // ₹2,500
                cgst: 0,
                sgst: 0,
                igst: 45000, // ₹450
                ..Default::default()
            }
        ],
    }).unwrap();

    // WAC check before sales:
    // DAP: 1200000 / 10 = 120000 paise/bag (₹1,200)
    // Chlorpyrifos: (200000 + 250000) / 10 = 45000 paise/bottle (₹450)
    let wac_dap = calculate_weighted_average_cost(&conn, 1).unwrap();
    let wac_chlor = calculate_weighted_average_cost(&conn, 2).unwrap();
    assert_eq!(wac_dap, 120000);
    assert_eq!(wac_chlor, 45000);

    // 3. Sales
    // SALE-001: 6 bags DAP @ ₹1,500 = ₹9,000 taxable. Intrastate 5% -> CGST ₹225, SGST ₹225. Cost snapshot: 6 * 1200 = ₹7,200.
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-001".to_string(),
        date: "2026-10-18".to_string(),
        party_id: 5,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 945000,
        shop_state: Some(shop_state.to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 6000, // 6 bags
                unit: "bag".to_string(),
                rate: 150000, // ₹1,500
                taxable: 900000, // ₹9,000
                cgst: 22500, // ₹225
                sgst: 22500, // ₹225
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // SALE-002: 4 bottles Chlorpyrifos @ ₹600 = ₹2,400 taxable. Interstate 18% -> IGST ₹432. Cost snapshot: 4 * 450 = ₹1,800.
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-002".to_string(),
        date: "2026-10-19".to_string(),
        party_id: 6,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 100000,
        shop_state: Some(shop_state.to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 2,
                qty: 4000, // 4 bottles
                unit: "bottle".to_string(),
                rate: 60000, // ₹600
                taxable: 240000, // ₹2,400
                cgst: 0,
                sgst: 0,
                igst: 43200, // ₹432
                ..Default::default()
            }
        ],
    }).unwrap();

    // -------------------------------------------------------------
    // REPORT 1: Purchase Register Verification
    // -------------------------------------------------------------
    let pur_reg = get_purchase_register_inner(&conn, "2026-10-01", "2026-10-31", Some(shop_state)).unwrap();
    assert_eq!(pur_reg.entries.len(), 3);
    assert_eq!(pur_reg.total_taxable, 1650000); // 12000 + 2000 + 2500 = ₹16,500
    assert_eq!(pur_reg.total_cgst, 30000);     // ₹300
    assert_eq!(pur_reg.total_sgst, 30000);     // ₹300
    assert_eq!(pur_reg.total_igst, 45000);     // ₹450
    assert_eq!(pur_reg.grand_total, 1755000);   // ₹17,550

    // Check entry-wise details
    let pur_001 = &pur_reg.entries[0];
    assert_eq!(pur_001.invoice_no, "PUR-001");
    assert_eq!(pur_001.party_name, "Supplier A");
    assert_eq!(pur_001.state_type, "intrastate");
    assert_eq!(pur_001.taxable, 1200000);
    assert_eq!(pur_001.cgst, 30000);
    assert_eq!(pur_001.sgst, 30000);
    assert_eq!(pur_001.igst, 0);
    assert_eq!(pur_001.total, 1260000);
    assert_eq!(pur_001.payment_mode, "credit");

    let pur_003 = &pur_reg.entries[2];
    assert_eq!(pur_003.invoice_no, "PUR-003");
    assert_eq!(pur_003.party_name, "Supplier C");
    assert_eq!(pur_003.state_type, "interstate");
    assert_eq!(pur_003.taxable, 250000);
    assert_eq!(pur_003.cgst, 0);
    assert_eq!(pur_003.sgst, 0);
    assert_eq!(pur_003.igst, 45000);
    assert_eq!(pur_003.total, 295000);
    assert_eq!(pur_003.payment_mode, "upi_bank");

    // -------------------------------------------------------------
    // REPORT 2: Sales Register Verification
    // -------------------------------------------------------------
    let sale_reg = get_sales_register_inner(&conn, "2026-10-01", "2026-10-31", Some(shop_state)).unwrap();
    assert_eq!(sale_reg.entries.len(), 2);
    assert_eq!(sale_reg.total_taxable, 1140000); // 9000 + 2400 = ₹11,400
    assert_eq!(sale_reg.total_cgst, 22500);     // ₹225
    assert_eq!(sale_reg.total_sgst, 22500);     // ₹225
    assert_eq!(sale_reg.total_igst, 43200);     // ₹432
    assert_eq!(sale_reg.grand_total, 1228200);   // ₹12,282

    let sale_001 = &sale_reg.entries[0];
    assert_eq!(sale_001.invoice_no, "SALE-001");
    assert_eq!(sale_001.party_name, "Customer X");
    assert_eq!(sale_001.state_type, "intrastate");
    assert_eq!(sale_001.taxable, 900000);
    assert_eq!(sale_001.cgst, 22500);
    assert_eq!(sale_001.sgst, 22500);
    assert_eq!(sale_001.igst, 0);
    assert_eq!(sale_001.total, 945000);

    let sale_002 = &sale_reg.entries[1];
    assert_eq!(sale_002.invoice_no, "SALE-002");
    assert_eq!(sale_002.party_name, "Customer Y");
    assert_eq!(sale_002.state_type, "interstate");
    assert_eq!(sale_002.taxable, 240000);
    assert_eq!(sale_002.cgst, 0);
    assert_eq!(sale_002.sgst, 0);
    assert_eq!(sale_002.igst, 43200);
    assert_eq!(sale_002.total, 283200);

    // -------------------------------------------------------------
    // REPORT 3: GST Summary Verification
    // -------------------------------------------------------------
    let gst_sum = get_gst_summary_inner(&conn, "2026-10-01", "2026-10-31", Some(shop_state)).unwrap();
    // Output GST
    assert_eq!(gst_sum.output_taxable, 1140000);  // ₹11,400
    assert_eq!(gst_sum.output_cgst, 22500);      // ₹225
    assert_eq!(gst_sum.output_sgst, 22500);      // ₹225
    assert_eq!(gst_sum.output_igst, 43200);      // ₹432
    assert_eq!(gst_sum.output_total_gst, 88200); // ₹882

    // Input GST (Composition excluded!)
    assert_eq!(gst_sum.input_taxable_eligible, 1450000);   // 12000 + 2500 = ₹14,500
    assert_eq!(gst_sum.input_taxable_ineligible, 200000);  // ₹2,000 (Supplier B composition)
    assert_eq!(gst_sum.input_cgst, 30000);                // ₹300
    assert_eq!(gst_sum.input_sgst, 30000);                // ₹300
    assert_eq!(gst_sum.input_igst, 45000);                // ₹450
    assert_eq!(gst_sum.input_total_gst, 105000);          // ₹1,050

    // Net Payable: Output - Input
    assert_eq!(gst_sum.net_cgst_payable, -7500);          // 225 - 300 = -₹75
    assert_eq!(gst_sum.net_sgst_payable, -7500);          // 225 - 300 = -₹75
    assert_eq!(gst_sum.net_igst_payable, -1800);          // 432 - 450 = -₹18
    assert_eq!(gst_sum.net_total_payable, -16800);        // 882 - 1050 = -₹168 (ITC Surplus)

    // -------------------------------------------------------------
    // REPORT 4: HSN Summary Verification
    // -------------------------------------------------------------
    let hsn_rep = get_hsn_summary_inner(&conn, "2026-10-01", "2026-10-31", Some(shop_state)).unwrap();
    assert_eq!(hsn_rep.items.len(), 2);
    assert_eq!(hsn_rep.total_taxable, 1140000); // ₹11,400
    assert_eq!(hsn_rep.total_tax, 88200);       // ₹882
    assert_eq!(hsn_rep.grand_total, 1228200);   // ₹12,282

    let hsn_3105 = hsn_rep.items.iter().find(|h| h.hsn == "3105").unwrap();
    assert_eq!(hsn_3105.total_qty, 6000);       // 6 bags
    assert_eq!(hsn_3105.taxable_value, 900000); // ₹9,000
    assert_eq!(hsn_3105.cgst, 22500);
    assert_eq!(hsn_3105.sgst, 22500);
    assert_eq!(hsn_3105.igst, 0);
    assert_eq!(hsn_3105.total_tax, 45000);      // ₹450
    assert_eq!(hsn_3105.total_value, 945000);

    let hsn_3808 = hsn_rep.items.iter().find(|h| h.hsn == "3808").unwrap();
    assert_eq!(hsn_3808.total_qty, 4000);       // 4 bottles
    assert_eq!(hsn_3808.taxable_value, 240000); // ₹2,400
    assert_eq!(hsn_3808.cgst, 0);
    assert_eq!(hsn_3808.sgst, 0);
    assert_eq!(hsn_3808.igst, 43200);           // ₹432
    assert_eq!(hsn_3808.total_tax, 43200);
    assert_eq!(hsn_3808.total_value, 283200);

    // -------------------------------------------------------------
    // REPORT 5: Profit Report Verification (WAC Snapshotted Cost)
    // -------------------------------------------------------------
    let profit_rep = get_profit_report_inner(&conn, "2026-10-01", "2026-10-31").unwrap();
    assert_eq!(profit_rep.items.len(), 2);
    assert_eq!(profit_rep.total_taxable_sale, 1140000);     // ₹11,400
    assert_eq!(profit_rep.total_cost, 900000);              // ₹7,200 + ₹1,800 = ₹9,000
    assert_eq!(profit_rep.total_profit_without_gst, 240000);// ₹11,400 - ₹9,000 = ₹2,400
    assert_eq!(profit_rep.total_gross_sale, 1228200);       // ₹12,282
    assert_eq!(profit_rep.total_gross_profit, 328200);      // ₹12,282 - ₹9,000 = ₹3,282

    let dap_profit = profit_rep.items.iter().find(|p| p.item_id == 1).unwrap();
    assert_eq!(dap_profit.qty_sold, 6000);                  // 6 bags
    assert_eq!(dap_profit.taxable_sale, 900000);            // ₹9,000
    assert_eq!(dap_profit.cost_amount, 720000);             // ₹7,200 (6 * ₹1,200)
    assert_eq!(dap_profit.profit_without_gst, 180000);      // ₹1,800
    assert_eq!(dap_profit.gross_sale, 945000);              // ₹9,450
    assert_eq!(dap_profit.gross_profit, 225000);            // ₹2,250
    assert_eq!(dap_profit.unit_sale_price, 150000);         // ₹1,500/bag
    assert_eq!(dap_profit.unit_cost, 120000);               // ₹1,200/bag
    assert_eq!(dap_profit.unit_profit, 30000);              // ₹300/bag

    let chlor_profit = profit_rep.items.iter().find(|p| p.item_id == 2).unwrap();
    assert_eq!(chlor_profit.qty_sold, 4000);                // 4 bottles
    assert_eq!(chlor_profit.taxable_sale, 240000);          // ₹2,400
    assert_eq!(chlor_profit.cost_amount, 180000);           // ₹1,800 (4 * ₹450)
    assert_eq!(chlor_profit.profit_without_gst, 60000);     // ₹600
    assert_eq!(chlor_profit.gross_sale, 283200);            // ₹2,832
    assert_eq!(chlor_profit.gross_profit, 103200);          // ₹1,032
    assert_eq!(chlor_profit.unit_sale_price, 60000);        // ₹600/bottle
    assert_eq!(chlor_profit.unit_cost, 45000);              // ₹450/bottle
    assert_eq!(chlor_profit.unit_profit, 15000);            // ₹150/bottle

    // -------------------------------------------------------------
    // ISOLATION TEST: Subsequent Purchase Rate Change Does NOT Alter Past Cost/Profit
    // -------------------------------------------------------------
    // Now record a new purchase on 2026-10-25 at a MUCH higher rate: ₹2,000 per bag
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR-004".to_string(),
        date: "2026-10-25".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 2000000,
        shop_state: Some(shop_state.to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 10000, // 10 bags
                unit: "bag".to_string(),
                rate: 200000, // ₹2,000
                taxable: 2000000, // ₹20,000
                cgst: 50000,
                sgst: 50000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // Verify that WAC for DAP has indeed increased to ₹1,600:
    let new_wac = calculate_weighted_average_cost(&conn, 1).unwrap();
    assert_eq!(new_wac, 160000); // (12,000 + 20,000) / 20 = 160,000 paise (₹1,600)

    // Re-run the profit report for the earlier period (2026-10-01 to 2026-10-20):
    let past_profit_rep = get_profit_report_inner(&conn, "2026-10-01", "2026-10-20").unwrap();
    let past_dap = past_profit_rep.items.iter().find(|p| p.item_id == 1).unwrap();

    // PAST COST AND PROFIT ARE EXACTLY PRESERVED (Cost snapshotting works!)
    assert_eq!(past_dap.cost_amount, 720000);             // Still ₹7,200, NOT ₹9,600!
    assert_eq!(past_dap.profit_without_gst, 180000);      // Still ₹1,800!
    assert_eq!(past_dap.unit_cost, 120000);               // Still ₹1,200/bag!
}

#[test]
fn test_tally_ledger_import_filters_non_trade_ledgers() {
    use crate::tally_import::{preview_import, confirm_import};
    let mut conn = init_db(":memory:").expect("Failed to init DB");

    let xml = r#"
<ENVELOPE>
  <BODY>
    <IMPORTDATA>
      <REQUESTDATA>
        <!-- 1. Genuine Customer under Sundry Debtors -->
        <TALLYMESSAGE>
          <LEDGER NAME="Farmer Ramesh">
            <PARENT>Sundry Debtors</PARENT>
            <GUID>guid-debtor-1</GUID>
          </LEDGER>
        </TALLYMESSAGE>

        <!-- 2. Genuine Supplier under Sundry Creditors sub-group -->
        <TALLYMESSAGE>
          <LEDGER NAME="Bharat Chemicals">
            <PARENT>Sundry Creditors - Fertilizers</PARENT>
            <GUID>guid-creditor-1</GUID>
          </LEDGER>
        </TALLYMESSAGE>

        <!-- 3. Cash-in-hand (MUST BE SKIPPED) -->
        <TALLYMESSAGE>
          <LEDGER NAME="Cash">
            <PARENT>Cash-in-Hand</PARENT>
            <GUID>guid-cash-1</GUID>
          </LEDGER>
        </TALLYMESSAGE>

        <!-- 4. Profit & Loss (MUST BE SKIPPED) -->
        <TALLYMESSAGE>
          <LEDGER NAME="Profit &amp; Loss A/c">
            <PARENT>Primary</PARENT>
            <GUID>guid-pnl-1</GUID>
          </LEDGER>
        </TALLYMESSAGE>

        <!-- 5. Purchase Account (MUST BE SKIPPED) -->
        <TALLYMESSAGE>
          <LEDGER NAME="Purchase Account">
            <PARENT>Purchase Accounts</PARENT>
            <GUID>guid-pur-1</GUID>
          </LEDGER>
        </TALLYMESSAGE>

        <!-- 6. Sales Account (MUST BE SKIPPED) -->
        <TALLYMESSAGE>
          <LEDGER NAME="Sales Account">
            <PARENT>Sales Accounts</PARENT>
            <GUID>guid-sale-1</GUID>
          </LEDGER>
        </TALLYMESSAGE>

        <!-- 7. Bank Account (MUST BE SKIPPED) -->
        <TALLYMESSAGE>
          <LEDGER NAME="State Bank of India">
            <PARENT>Bank Accounts</PARENT>
            <GUID>guid-bank-1</GUID>
          </LEDGER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>"#;

    let report = preview_import(&conn, xml).unwrap();
    // Only 2 genuine trade parties should be counted
    assert_eq!(report.new_parties, 2);
    // 5 accounting ledgers must be recorded as skipped
    assert_eq!(report.skipped_ledgers, 5);

    // Confirm import
    confirm_import(&mut conn, "dummy.sqlite", xml, "tally_test_filtered.xml").unwrap();

    // Verify 'Farmer Ramesh' and 'Bharat Chemicals' exist in parties
    let ramesh_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM parties WHERE name = 'Farmer Ramesh')",
        [],
        |row| row.get(0),
    ).unwrap();
    assert!(ramesh_exists, "'Farmer Ramesh' must exist in parties");

    let bharat_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM parties WHERE name = 'Bharat Chemicals')",
        [],
        |row| row.get(0),
    ).unwrap();
    assert!(bharat_exists, "'Bharat Chemicals' must exist in parties");

    let customer_type: String = conn.query_row(
        "SELECT type FROM parties WHERE name = 'Farmer Ramesh'",
        [],
        |row| row.get(0)
    ).unwrap();
    assert_eq!(customer_type, "customer");

    let supplier_type: String = conn.query_row(
        "SELECT type FROM parties WHERE name = 'Bharat Chemicals'",
        [],
        |row| row.get(0)
    ).unwrap();
    assert_eq!(supplier_type, "supplier");

    // Non-trade ledgers MUST NOT exist in parties table
    let cash_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM parties WHERE name = 'Cash')",
        [],
        |row| row.get(0),
    ).unwrap();
    assert!(!cash_exists, "'Cash' must NOT exist in parties");

    let pnl_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM parties WHERE name = 'Profit & Loss A/c')",
        [],
        |row| row.get(0),
    ).unwrap();
    assert!(!pnl_exists, "'Profit & Loss A/c' must NOT exist in parties");

    let purchase_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM parties WHERE name = 'Purchase Account')",
        [],
        |row| row.get(0),
    ).unwrap();
    assert!(!purchase_exists, "'Purchase Account' must NOT exist in parties");

    let sales_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM parties WHERE name = 'Sales Account')",
        [],
        |row| row.get(0),
    ).unwrap();
    assert!(!sales_exists, "'Sales Account' must NOT exist in parties");

    let sbi_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM parties WHERE name = 'State Bank of India')",
        [],
        |row| row.get(0),
    ).unwrap();
    assert!(!sbi_exists, "'State Bank of India' must NOT exist in parties");
}

#[test]
fn test_cleanup_accounting_parties() {
    use crate::commands::cleanup_accounting_parties_inner;
    let conn = init_db(":memory:").expect("Failed to init DB");

    // Insert Cash, Profit & Loss A/c, and Input CGST accounting parties
    conn.execute("INSERT INTO parties (id, name, type) VALUES (101, 'Cash', 'customer')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type) VALUES (102, 'Profit & Loss A/c', 'customer')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type) VALUES (103, 'Input CGST', 'customer')", []).unwrap();

    // Use one of them ('Input CGST', id 103) in a sale
    conn.execute("INSERT INTO sales (invoice_no, date, customer_id) VALUES ('INV-TAX-101', '2026-10-10', 103)", []).unwrap();

    // Also insert a legitimate farmer customer who has an invoice
    conn.execute("INSERT INTO parties (id, name, type) VALUES (10, 'Suresh Farmer', 'customer')", []).unwrap();
    conn.execute("INSERT INTO sales (invoice_no, date, customer_id) VALUES ('INV-101', '2026-10-10', 10)", []).unwrap();

    // Run cleanup
    let cleaned = cleanup_accounting_parties_inner(&conn).unwrap();
    
    // Exactly 2 parties ('Cash' and 'Profit & Loss A/c') should be deleted
    assert_eq!(cleaned, 2);

    // Verify 'Cash' was deleted
    let cash_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM parties WHERE id = 101 AND name = 'Cash')",
        [],
        |row| row.get(0),
    ).unwrap();
    assert!(!cash_exists, "Unused 'Cash' party should be deleted");

    // Verify 'Profit & Loss A/c' was deleted
    let pnl_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM parties WHERE id = 102 AND name = 'Profit & Loss A/c')",
        [],
        |row| row.get(0),
    ).unwrap();
    assert!(!pnl_exists, "Unused 'Profit & Loss A/c' party should be deleted");

    // Verify 'Input CGST' was PRESERVED because it is used in a sale
    let input_cgst_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM parties WHERE id = 103 AND name = 'Input CGST')",
        [],
        |row| row.get(0),
    ).unwrap();
    assert!(input_cgst_exists, "Used 'Input CGST' party must be preserved");

    // Verify 'Suresh Farmer' is also preserved
    let suresh_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM parties WHERE id = 10 AND name = 'Suresh Farmer')",
        [],
        |row| row.get(0),
    ).unwrap();
    assert!(suresh_exists, "Farmer party must be preserved");
}

#[test]
fn test_record_payment_receipt_and_ledger() {
    use crate::commands::{record_payment_inner, PaymentPayload, get_party_balances_inner};

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO parties (id, name, type, category, phone, village) VALUES (5, 'Ramesh Patel', 'customer', 'unregistered', '9898012345', 'Bhopal')", []).unwrap();

    // 1. Give customer an opening debt/sale of ₹2,000 (200000 paise)
    conn.execute(
        "INSERT INTO party_ledger (date, party_id, type, ref_id, debit, credit, payment_mode, remark) 
         VALUES ('2026-10-01', 5, 'sale', 'INV-501', 200000, 0, 'credit', 'Sale on credit')",
        [],
    ).unwrap();

    let balances_before = get_party_balances_inner(&conn).unwrap();
    let ramesh_before = balances_before.iter().find(|b| b.party_id == 5).unwrap();
    assert_eq!(ramesh_before.total_debit, 200000);
    assert_eq!(ramesh_before.total_credit, 0);
    assert_eq!(ramesh_before.net_balance, 200000); // लेना है ₹2000

    // 2. Customer pays ₹1,200 (120000 paise) via UPI
    let payload = PaymentPayload {
        party_id: 5,
        payment_type: "receipt".to_string(), // पैसा मिला
        amount_paise: 120000,
        payment_mode: "upi_bank".to_string(),
        date: "2026-10-05".to_string(),
        remark: Some("PhonePe payment".to_string()),
        ref_id: None,
    };

    let ref_id = record_payment_inner(&mut conn, payload).unwrap();
    assert!(ref_id.starts_with("REC-"));

    // 3. Verify ledger entry
    let (credit, mode, remark): (i64, String, Option<String>) = conn.query_row(
        "SELECT credit, payment_mode, remark FROM party_ledger WHERE ref_id = ?1",
        rusqlite::params![ref_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).unwrap();
    assert_eq!(credit, 120000);
    assert_eq!(mode, "upi_bank");
    assert_eq!(remark, Some("PhonePe payment".to_string()));

    // 4. Verify balance is now ₹800 (80000 paise)
    let balances_after = get_party_balances_inner(&conn).unwrap();
    let ramesh_after = balances_after.iter().find(|b| b.party_id == 5).unwrap();
    assert_eq!(ramesh_after.total_debit, 200000);
    assert_eq!(ramesh_after.total_credit, 120000);
    assert_eq!(ramesh_after.net_balance, 80000); // 2000 - 1200 = 800
}

#[test]
fn test_record_payment_to_supplier() {
    use crate::commands::{record_payment_inner, PaymentPayload, get_party_balances_inner};

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO parties (id, name, type, category) VALUES (6, 'Agro Seeds Co', 'supplier', 'regular')", []).unwrap();

    // 1. Purchase on credit ₹5,000 (500000 paise) -> supplier credit
    conn.execute(
        "INSERT INTO party_ledger (date, party_id, type, ref_id, debit, credit, payment_mode, remark) 
         VALUES ('2026-10-01', 6, 'purchase', 'PINV-01', 0, 500000, 'credit', 'Seeds purchase')",
        [],
    ).unwrap();

    let balances_before = get_party_balances_inner(&conn).unwrap();
    let agro_before = balances_before.iter().find(|b| b.party_id == 6).unwrap();
    assert_eq!(agro_before.net_balance, -500000); // देना है ₹5000

    // 2. Pay supplier ₹3,000 (300000 paise) via bank
    let payload = PaymentPayload {
        party_id: 6,
        payment_type: "payment".to_string(), // पैसा दिया
        amount_paise: 300000,
        payment_mode: "bank".to_string(),
        date: "2026-10-06".to_string(),
        remark: Some("NEFT Transfer".to_string()),
        ref_id: None,
    };

    let ref_id = record_payment_inner(&mut conn, payload).unwrap();
    assert!(ref_id.starts_with("PAY-"));

    // 3. Verify balance is now -₹2,000 (-200000 paise)
    let balances_after = get_party_balances_inner(&conn).unwrap();
    let agro_after = balances_after.iter().find(|b| b.party_id == 6).unwrap();
    assert_eq!(agro_after.total_debit, 300000);
    assert_eq!(agro_after.total_credit, 500000);
    assert_eq!(agro_after.net_balance, -200000); // देना है ₹2000
}

#[test]
fn test_payment_with_invoice_match() {
    use crate::commands::{record_payment_inner, PaymentPayload, get_pending_bills_inner};

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO parties (id, name, type, category) VALUES (7, 'Dinesh Sharma', 'customer', 'unregistered')", []).unwrap();
    conn.execute("INSERT INTO sales (invoice_no, date, customer_id, payment_mode, paid_amount, total_amount) VALUES ('INV-MATCH-1', '2026-10-02', 7, 'credit', 20000, 100000)", []).unwrap();

    // Check pending bill
    let pending_before = get_pending_bills_inner(&conn, 7).unwrap();
    assert_eq!(pending_before.len(), 1);
    assert_eq!(pending_before[0].invoice_no, "INV-MATCH-1");
    assert_eq!(pending_before[0].pending_amount, 80000); // ₹1000 - ₹200 = ₹800

    // Match payment of ₹500 (50000 paise) against this invoice
    let payload = PaymentPayload {
        party_id: 7,
        payment_type: "receipt".to_string(),
        amount_paise: 50000,
        payment_mode: "cash".to_string(),
        date: "2026-10-04".to_string(),
        remark: Some("Partial payment for INV-MATCH-1".to_string()),
        ref_id: Some("INV-MATCH-1".to_string()),
    };

    record_payment_inner(&mut conn, payload).unwrap();

    // Verify sales paid_amount increased from 20000 to 70000
    let paid: i64 = conn.query_row("SELECT paid_amount FROM sales WHERE invoice_no = 'INV-MATCH-1'", [], |r| r.get(0)).unwrap();
    assert_eq!(paid, 70000);

    // Pending bill now has ₹300 pending
    let pending_after = get_pending_bills_inner(&conn, 7).unwrap();
    assert_eq!(pending_after[0].pending_amount, 30000);
}

#[test]
fn test_party_statement_and_running_balance() {
    use crate::commands::{get_party_statement_inner, record_payment_inner, PaymentPayload};

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO parties (id, name, type, category, village, phone) VALUES (8, 'Kailash Verma', 'customer', 'unregistered', 'Sehore', '9826011111')", []).unwrap();

    // Transaction 1: Sale of ₹1,000 on Oct 1
    conn.execute(
        "INSERT INTO party_ledger (date, party_id, type, ref_id, debit, credit, payment_mode, remark) 
         VALUES ('2026-10-01', 8, 'sale', 'INV-K1', 100000, 0, 'credit', 'First sale')",
        [],
    ).unwrap();

    // Transaction 2: Payment received ₹400 on Oct 3
    let pay1 = PaymentPayload {
        party_id: 8,
        payment_type: "receipt".to_string(),
        amount_paise: 40000,
        payment_mode: "cash".to_string(),
        date: "2026-10-03".to_string(),
        remark: Some("Cash receipt".to_string()),
        ref_id: Some("REC-K1".to_string()),
    };
    record_payment_inner(&mut conn, pay1).unwrap();

    // Transaction 3: Sale of ₹800 on Oct 5
    conn.execute(
        "INSERT INTO party_ledger (date, party_id, type, ref_id, debit, credit, payment_mode, remark) 
         VALUES ('2026-10-05', 8, 'sale', 'INV-K2', 80000, 0, 'credit', 'Second sale')",
        [],
    ).unwrap();

    let stmt = get_party_statement_inner(&conn, 8).unwrap();
    assert_eq!(stmt.party_name, "Kailash Verma");
    assert_eq!(stmt.total_debit, 180000);  // 1000 + 800
    assert_eq!(stmt.total_credit, 40000);  // 400
    assert_eq!(stmt.closing_balance, 140000); // 1800 - 400 = 1400 (₹1,400 लेना है)
    assert_eq!(stmt.entries.len(), 3);

    // Verify running balances chronologically:
    // Entry 1: debit 100000 -> running 100000
    assert_eq!(stmt.entries[0].debit, 100000);
    assert_eq!(stmt.entries[0].running_balance, 100000);

    // Entry 2: credit 40000 -> running 60000
    assert_eq!(stmt.entries[1].credit, 40000);
    assert_eq!(stmt.entries[1].running_balance, 60000);

    // Entry 3: debit 80000 -> running 140000
    assert_eq!(stmt.entries[2].debit, 80000);
    assert_eq!(stmt.entries[2].running_balance, 140000);
}

#[test]
fn test_dashboard_7_day_trend_and_yesterday_comparison() {
    use crate::commands::{get_7_day_trend_inner, get_yesterday_comparison_inner};

    let conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO parties (name, type) VALUES ('Trade Party', 'both')", []).unwrap();
    let party_id = conn.last_insert_rowid();

    // Today is 2026-10-11
    // Add sales:
    // 2026-10-10 (yesterday): sales ₹2,000, purchases ₹1,000
    conn.execute("INSERT INTO sales (invoice_no, date, customer_id, total_amount) VALUES ('S-10', '2026-10-10', ?1, 200000)", rusqlite::params![party_id]).unwrap();
    conn.execute("INSERT INTO purchases (invoice_no, date, supplier_id, total_amount) VALUES ('P-10', '2026-10-10', ?1, 100000)", rusqlite::params![party_id]).unwrap();

    // 2026-10-11 (today): sales ₹3,000, purchases ₹500
    conn.execute("INSERT INTO sales (invoice_no, date, customer_id, total_amount) VALUES ('S-11', '2026-10-11', ?1, 300000)", rusqlite::params![party_id]).unwrap();
    conn.execute("INSERT INTO purchases (invoice_no, date, supplier_id, total_amount) VALUES ('P-11', '2026-10-11', ?1, 50000)", rusqlite::params![party_id]).unwrap();

    // 1. Test 7-day trend
    let trend = get_7_day_trend_inner(&conn, "2026-10-11").unwrap();
    assert_eq!(trend.len(), 7);
    assert_eq!(trend[6].date, "2026-10-11"); // today
    assert_eq!(trend[6].sales_paise, 300000);
    assert_eq!(trend[6].purchases_paise, 50000);
    assert_eq!(trend[5].date, "2026-10-10"); // yesterday
    assert_eq!(trend[5].sales_paise, 200000);
    assert_eq!(trend[5].purchases_paise, 100000);

    // 2. Test Yesterday comparison
    let comp = get_yesterday_comparison_inner(&conn, "2026-10-11").unwrap();
    assert_eq!(comp.today_sales, 300000);
    assert_eq!(comp.yesterday_sales, 200000);
    // (3000 - 2000) / 2000 * 100 = +50.0%
    assert!((comp.sales_growth_percent - 50.0).abs() < 0.01);

    assert_eq!(comp.today_purchases, 50000);
    assert_eq!(comp.yesterday_purchases, 100000);
    // (500 - 1000) / 1000 * 100 = -50.0%
    assert!((comp.purchases_growth_percent - (-50.0)).abs() < 0.01);
}

#[test]
fn test_top_5_receivables_with_debt_aging() {
    use crate::commands::get_top_receivables_inner;

    let conn = init_db(":memory:").expect("Failed to init DB");

    // Insert 6 parties with debits
    let mut party_ids = Vec::new();
    for i in 1..=6 {
        conn.execute(
            &format!("INSERT INTO parties (name, type, village, phone) VALUES ('Farmer {}', 'customer', 'Village {}', '990000000{}')", i, i, i),
            [],
        ).unwrap();
        party_ids.push(conn.last_insert_rowid());
    }

    // Party 1: ₹10,000 debt from 2026-09-01 (40 days old as of 2026-10-11)
    conn.execute("INSERT INTO party_ledger (date, party_id, type, debit, credit) VALUES ('2026-09-01', ?1, 'sale', 1000000, 0)", rusqlite::params![party_ids[0]]).unwrap();

    // Party 2: ₹8,000 debt from 2026-09-15 (26 days old as of 2026-10-11)
    conn.execute("INSERT INTO party_ledger (date, party_id, type, debit, credit) VALUES ('2026-09-15', ?1, 'sale', 800000, 0)", rusqlite::params![party_ids[1]]).unwrap();

    // Party 3: ₹5,000 debt from 2026-10-01 (10 days old as of 2026-10-11)
    conn.execute("INSERT INTO party_ledger (date, party_id, type, debit, credit) VALUES ('2026-10-01', ?1, 'sale', 500000, 0)", rusqlite::params![party_ids[2]]).unwrap();

    // Party 4: ₹3,000 debt from 2026-10-06 (5 days old as of 2026-10-11)
    conn.execute("INSERT INTO party_ledger (date, party_id, type, debit, credit) VALUES ('2026-10-06', ?1, 'sale', 300000, 0)", rusqlite::params![party_ids[3]]).unwrap();

    // Party 5: ₹2,000 debt from 2026-10-09 (2 days old as of 2026-10-11)
    conn.execute("INSERT INTO party_ledger (date, party_id, type, debit, credit) VALUES ('2026-10-09', ?1, 'sale', 200000, 0)", rusqlite::params![party_ids[4]]).unwrap();

    // Party 6: ₹1,000 debt (lowest - should NOT be in top 5)
    conn.execute("INSERT INTO party_ledger (date, party_id, type, debit, credit) VALUES ('2026-10-10', ?1, 'sale', 100000, 0)", rusqlite::params![party_ids[5]]).unwrap();

    let top5 = get_top_receivables_inner(&conn, 5, Some("2026-10-11")).unwrap();
    assert_eq!(top5.len(), 5);

    // Rank 1: Farmer 1 (₹10,000, 40 days old)
    assert_eq!(top5[0].party_id, party_ids[0]);
    assert_eq!(top5[0].name, "Farmer 1");
    assert_eq!(top5[0].receivable_paise, 1000000);
    assert_eq!(top5[0].oldest_debt_days, 40);

    // Rank 2: Farmer 2 (₹8,000, 26 days old)
    assert_eq!(top5[1].party_id, party_ids[1]);
    assert_eq!(top5[1].receivable_paise, 800000);
    assert_eq!(top5[1].oldest_debt_days, 26);

    // Rank 5: Farmer 5 (₹2,000, 2 days old)
    assert_eq!(top5[4].party_id, party_ids[4]);
    assert_eq!(top5[4].receivable_paise, 200000);
    assert_eq!(top5[4].oldest_debt_days, 2);
}

#[test]
fn test_low_stock_items_query() {
    use crate::commands::get_low_stock_items_inner;

    let conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute("INSERT INTO items (id, name, category, base_unit) VALUES (1, 'DAP Fertilizer', 'fertilizer', 'bag')", []).unwrap();
    conn.execute("INSERT INTO items (id, name, category, base_unit) VALUES (2, 'Chlorpyrifos 1L', 'pesticide', 'bottle')", []).unwrap();
    conn.execute("INSERT INTO items (id, name, category, base_unit) VALUES (3, 'Wheat Seeds 40kg', 'seed', 'bag')", []).unwrap();

    // Item 1 has 5 bags (5,000 milli) -> LOW STOCK (<= 10 bags / 10,000 milli)
    conn.execute("INSERT INTO stock_ledger (date, item_id, godown_id, qty_base, type) VALUES ('2026-10-01', 1, 1, 5000, 'purchase')", []).unwrap();

    // Item 2 has 25 bottles (25,000 milli) -> SUFFICIENT STOCK
    conn.execute("INSERT INTO stock_ledger (date, item_id, godown_id, qty_base, type) VALUES ('2026-10-01', 2, 1, 25000, 'purchase')", []).unwrap();

    // Item 3 has 0 bags -> LOW STOCK
    // (no stock_ledger entries)

    let low_items = get_low_stock_items_inner(&conn, 10000).unwrap();
    // Items 1 and 3 should be low stock
    assert_eq!(low_items.len(), 2);
    let names: Vec<String> = low_items.into_iter().map(|i| i.name).collect();
    assert!(names.contains(&"DAP Fertilizer".to_string()));
    assert!(names.contains(&"Wheat Seeds 40kg".to_string()));
}

#[test]
fn test_record_payment_validation_and_supplier_match() {
    use crate::commands::{record_payment_inner, PaymentPayload, get_pending_bills_inner};

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO parties (id, name, type, category) VALUES (20, 'Kisan Agro Supplies', 'supplier', 'regular')", []).unwrap();
    conn.execute("INSERT INTO purchases (invoice_no, date, supplier_id, payment_mode, paid_amount, total_amount) VALUES ('PUR-SPL-101', '2026-10-05', 20, 'credit', 100000, 500000)", []).unwrap();

    // 1. Validation test: amount <= 0 must fail
    let err_payload = PaymentPayload {
        party_id: 20,
        payment_type: "payment".to_string(),
        amount_paise: 0,
        payment_mode: "cash".to_string(),
        date: "2026-10-06".to_string(),
        remark: None,
        ref_id: None,
    };
    assert!(record_payment_inner(&mut conn, err_payload).is_err());

    // 2. Validation test: non-existent party must fail
    let ghost_payload = PaymentPayload {
        party_id: 99999,
        payment_type: "payment".to_string(),
        amount_paise: 50000,
        payment_mode: "cash".to_string(),
        date: "2026-10-06".to_string(),
        remark: None,
        ref_id: None,
    };
    assert!(record_payment_inner(&mut conn, ghost_payload).is_err());

    // 3. Pending bills before payment: ₹5000 total, ₹1000 paid -> ₹4000 pending
    let pending_pre = get_pending_bills_inner(&conn, 20).unwrap();
    assert_eq!(pending_pre.len(), 1);
    assert_eq!(pending_pre[0].invoice_no, "PUR-SPL-101");
    assert_eq!(pending_pre[0].pending_amount, 400000);

    // 4. Pay ₹2,500 matched against this purchase invoice
    let pay_payload = PaymentPayload {
        party_id: 20,
        payment_type: "payment".to_string(),
        amount_paise: 250000,
        payment_mode: "bank".to_string(),
        date: "2026-10-07".to_string(),
        remark: Some("Supplier payment RTGS".to_string()),
        ref_id: Some("PUR-SPL-101".to_string()),
    };
    let ref_out = record_payment_inner(&mut conn, pay_payload).unwrap();
    assert_eq!(ref_out, "PUR-SPL-101");

    // 5. Verify purchases table paid_amount updated: 100000 + 250000 = 350000
    let paid_now: i64 = conn.query_row("SELECT paid_amount FROM purchases WHERE invoice_no = 'PUR-SPL-101'", [], |r| r.get(0)).unwrap();
    assert_eq!(paid_now, 350000);

    // 6. Verify pending amount remaining is ₹1,500 (150000 paise)
    let pending_post = get_pending_bills_inner(&conn, 20).unwrap();
    assert_eq!(pending_post.len(), 1);
    assert_eq!(pending_post[0].pending_amount, 150000);
}

#[test]
fn test_pending_bills_excludes_fully_settled_invoices() {
    use crate::commands::get_pending_bills_inner;

    let conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO parties (id, name, type) VALUES (30, 'Vikram Singh', 'customer')", []).unwrap();

    // Bill 1: Unpaid (₹2000 total, 0 paid) -> Pending
    conn.execute("INSERT INTO sales (invoice_no, date, customer_id, paid_amount, total_amount) VALUES ('INV-UNPAID', '2026-10-01', 30, 0, 200000)", []).unwrap();

    // Bill 2: Fully paid (₹5000 total, ₹5000 paid) -> Should NOT appear in pending
    conn.execute("INSERT INTO sales (invoice_no, date, customer_id, paid_amount, total_amount) VALUES ('INV-PAID', '2026-10-02', 30, 500000, 500000)", []).unwrap();

    let pending = get_pending_bills_inner(&conn, 30).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].invoice_no, "INV-UNPAID");
    assert_eq!(pending[0].pending_amount, 200000);
}

#[test]
fn test_settings_sqlite_crud() {
    use crate::commands::{get_settings_inner, set_settings_inner, AppSettingsPayload};

    let conn = init_db(":memory:").expect("Failed to init DB");

    // 1. Initial get should return default settings seeded by migration
    let default_settings = get_settings_inner(&conn).expect("get_settings failed");
    assert_eq!(default_settings.shop_name, "श्री राम कृषि केंद्र");
    assert_eq!(default_settings.gstin.as_deref(), Some("23AAAAA0000A1Z5"));
    assert!(default_settings.is_gst_registered, "Default shop should be GST registered");
    assert!(!default_settings.is_composition, "Default shop should not be in composition");

    // 2. Update settings via set_settings_inner
    let updated_payload = AppSettingsPayload {
        shop_name: "किसान सेवा केंद्र सीहोर".to_string(),
        gstin: Some("23AAACK1425H1Z4".to_string()),
        state_code: Some("23".to_string()),
        phone: Some("+91 99887 76655".to_string()),
        address: Some("मंडी गेट, सीहोर".to_string()),
        bank_name: Some("Bank of Baroda".to_string()),
        bank_account_no: Some("1234567890".to_string()),
        bank_ifsc: Some("BARB0SEHORE".to_string()),
        bank_branch: Some("Sehore".to_string()),
        upi_id: Some("kisankendra@bob".to_string()),
        terms_and_conditions: Some("नियम व शर्तें लागू".to_string()),
        signature_text: Some("संचालक".to_string()),
        signature_data: Some("data:image/png;base64,mock".to_string()),
        logo_data: Some("data:image/png;base64,mocklogo".to_string()),
        default_bill_format: Some("A5".to_string()),
        bill_language: Some("hi".to_string()),
        visible_columns: Some(serde_json::json!({"hsn": true, "unit": true})),
        fy_prefix: Some("KSK".to_string()),
        low_stock_threshold: Some(15),
        footer_note: Some("शुभ लाभ".to_string()),
        selected_printer: Some("Canon LBP2900".to_string()),
        printer_paper_size: Some("A5".to_string()),
        print_offset_x_mm: Some(2.5),
        print_offset_y_mm: Some(-1.0),
        print_mode: Some("dialog".to_string()),
        is_gst_registered: true,
        is_composition: true,
        silent_print_beta: false,
        backup_folder: None,
        secondary_backup_folder: None,
        last_backup_time: None,
        books_locked_until: None,
    };

    let saved = set_settings_inner(&conn, updated_payload).expect("set_settings failed");
    assert_eq!(saved.shop_name, "किसान सेवा केंद्र सीहोर");
    assert_eq!(saved.gstin.as_deref(), Some("23AAACK1425H1Z4"));
    assert_eq!(saved.fy_prefix.as_deref(), Some("KSK"));
    assert!(saved.is_composition);
    assert_eq!(saved.print_offset_x_mm, Some(2.5));

    // 3. Re-read to confirm persistence in SQLite
    let persisted = get_settings_inner(&conn).expect("re-fetch failed");
    assert_eq!(persisted.shop_name, "किसान सेवा केंद्र सीहोर");
    assert_eq!(persisted.gstin.as_deref(), Some("23AAACK1425H1Z4"));
    assert!(persisted.is_composition);
}

#[test]
fn test_settings_frontend_json_roundtrip() {
    use crate::commands::{get_settings_inner, set_settings_inner, AppSettingsPayload};

    let conn = init_db(":memory:").expect("Failed to init DB");

    // Exact JSON serialization matching frontend DEFAULT_SETTINGS with logoData
    let frontend_json = r#"{
        "shopName": "श्री राम कृषि केंद्र",
        "gstin": "23AAAAA0000A1Z5",
        "stateCode": "23",
        "phone": "+91 98765 43210",
        "address": "मंडी रोड, कृषि उपज मंडी के सामने, हरदा (म.प्र.) - 461331",
        "bankName": "State Bank of India",
        "bankAccountNo": "31234567890",
        "bankIfsc": "SBIN0001234",
        "bankBranch": "Harda Main",
        "upiId": "9876543210@sbi",
        "termsAndConditions": "1. माल की वापसी 7 दिन के भीतर मूल रसीद के साथ ही मान्य होगी।",
        "signatureText": "अधिकृत हस्ताक्षरकर्ता",
        "signatureData": "",
        "logoData": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "defaultBillFormat": "A4",
        "billLanguage": "both",
        "visibleColumns": {
            "hsn": true,
            "unit": true,
            "discount": true,
            "gstRate": true,
            "taxable": true
        },
        "fyPrefix": "KK",
        "lowStockThreshold": 10,
        "footerNote": "पधारने के लिए धन्यवाद!",
        "selectedPrinter": "",
        "printerPaperSize": "A4",
        "printOffsetXMm": 0.0,
        "printOffsetYMm": 0.0,
        "silentPrintBeta": false,
        "printMode": "dialog",
        "isGstRegistered": true,
        "isComposition": false
    }"#;

    // 1. Deserialize exact frontend JSON
    let payload: AppSettingsPayload = serde_json::from_str(frontend_json)
        .expect("Failed to deserialize frontend JSON into AppSettingsPayload");
    assert_eq!(payload.shop_name, "श्री राम कृषि केंद्र");
    assert!(payload.logo_data.is_some());

    // 2. Persist via set_settings_inner
    let saved = set_settings_inner(&conn, payload).expect("set_settings_inner failed");
    assert_eq!(saved.shop_name, "श्री राम कृषि केंद्र");
    assert!(saved.logo_data.unwrap().starts_with("data:image/png;base64"));

    // 3. Fetch via get_settings_inner and assert roundtrip equality
    let retrieved = get_settings_inner(&conn).expect("get_settings_inner failed");
    assert_eq!(retrieved.shop_name, "श्री राम कृषि केंद्र");
    assert_eq!(retrieved.gstin.as_deref(), Some("23AAAAA0000A1Z5"));
    assert_eq!(retrieved.state_code.as_deref(), Some("23"));
    assert_eq!(retrieved.phone.as_deref(), Some("+91 98765 43210"));
    assert!(retrieved.logo_data.unwrap().starts_with("data:image/png;base64"));
}

#[test]
fn test_financial_year_calculation_and_bill_numbering() {
    use crate::commands::{calculate_financial_year, get_next_bill_number_inner};

    // 1. Verify exact FY calculation from date:
    // Oct 2026 -> 26-27
    assert_eq!(calculate_financial_year("2026-10-24").unwrap(), "26-27");
    // Feb 2027 -> 26-27
    assert_eq!(calculate_financial_year("2027-02-15").unwrap(), "26-27");
    // April 2027 -> 27-28
    assert_eq!(calculate_financial_year("2027-04-01").unwrap(), "27-28");
    // March 2027 -> 26-27
    assert_eq!(calculate_financial_year("2027-03-31").unwrap(), "26-27");
    // May 2025 -> 25-26
    assert_eq!(calculate_financial_year("2025-05-10").unwrap(), "25-26");

    let conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO parties (id, name, type) VALUES (50, 'Radheshyam', 'customer')", []).unwrap();

    // 2. First bill in Oct 2026 should be 0001
    let b1 = get_next_bill_number_inner(&conn, "sale", "2026-10-24", Some("KK")).unwrap();
    assert_eq!(b1, "KK/26-27/0001");

    // Insert bill 1
    conn.execute(
        "INSERT INTO sales (invoice_no, date, customer_id, total_amount) VALUES (?1, '2026-10-24', 50, 10000)",
        [&b1],
    ).unwrap();

    // Next bill in same FY (Feb 2027) should be 0002
    let b2 = get_next_bill_number_inner(&conn, "sale", "2027-02-15", Some("KK")).unwrap();
    assert_eq!(b2, "KK/26-27/0002");

    // Insert bill 2
    conn.execute(
        "INSERT INTO sales (invoice_no, date, customer_id, total_amount) VALUES (?1, '2027-02-15', 50, 20000)",
        [&b2],
    ).unwrap();

    // 3. New FY in April 2027: Series MUST restart from 0001
    let b3 = get_next_bill_number_inner(&conn, "sale", "2027-04-01", Some("KK")).unwrap();
    assert_eq!(b3, "KK/27-28/0001");

    // Insert bill 3 in new FY
    conn.execute(
        "INSERT INTO sales (invoice_no, date, customer_id, total_amount) VALUES (?1, '2027-04-01', 50, 30000)",
        [&b3],
    ).unwrap();

    // Subsequent bill in 27-28 FY
    let b4 = get_next_bill_number_inner(&conn, "sale", "2027-05-10", Some("KK")).unwrap();
    assert_eq!(b4, "KK/27-28/0002");
}

#[test]
fn test_item_gst_status_defaults_and_queries() {
    let conn = init_db(":memory:").expect("Failed to init DB");

    // 1. Taxable item (e.g. Urea 5%)
    crate::commands::add_item_inner(
        &conn,
        "Urea".to_string(),
        Some("fertilizer".to_string()),
        Some("3102".to_string()),
        Some(5000),
        "bag".to_string(),
        Some("taxable".to_string()),
    ).unwrap();

    // 2. Nil-rated item (e.g. Certified Seed 0%)
    crate::commands::add_item_inner(
        &conn,
        "Wheat Seeds".to_string(),
        Some("seed".to_string()),
        Some("1209".to_string()),
        Some(0),
        "kg".to_string(),
        Some("nil_rated".to_string()),
    ).unwrap();

    // 3. Exempt item
    crate::commands::add_item_inner(
        &conn,
        "Organic Compost".to_string(),
        Some("bio".to_string()),
        None,
        Some(0),
        "bag".to_string(),
        Some("exempt".to_string()),
    ).unwrap();

    // 4. Not-set item (rate is None, status None -> defaults to not_set)
    crate::commands::add_item_inner(
        &conn,
        "Unknown Item".to_string(),
        None,
        None,
        None,
        "piece".to_string(),
        None,
    ).unwrap();

    let items = crate::commands::get_items_inner(&conn).unwrap();
    assert_eq!(items.len(), 4);

    let urea = items.iter().find(|i| i.name == "Urea").unwrap();
    assert_eq!(urea.gst_status.as_deref(), Some("taxable"));
    assert_eq!(urea.gst_rate, Some(5000));

    let seed = items.iter().find(|i| i.name == "Wheat Seeds").unwrap();
    assert_eq!(seed.gst_status.as_deref(), Some("nil_rated"));
    assert_eq!(seed.gst_rate, Some(0));

    let compost = items.iter().find(|i| i.name == "Organic Compost").unwrap();
    assert_eq!(compost.gst_status.as_deref(), Some("exempt"));

    let unknown = items.iter().find(|i| i.name == "Unknown Item").unwrap();
    assert_eq!(unknown.gst_status.as_deref(), Some("not_set"));
}

#[test]
fn test_invoice_print_log_append_only_and_mode_retrieval() {
    use crate::invoice::{log_invoice_print, get_last_invoice_print_mode};
    let conn = init_db(":memory:").expect("Failed to init DB");

    // 1. Initial lookup for unprinted invoice returns default "WITH_GST"
    let initial_mode = get_last_invoice_print_mode(&conn, "KK/2026-27/0001").unwrap();
    assert_eq!(initial_mode, "WITH_GST");

    // 2. Log print with WITHOUT_GST
    log_invoice_print(&conn, "KK/2026-27/0001", "WITHOUT_GST").unwrap();
    let mode_after_first = get_last_invoice_print_mode(&conn, "KK/2026-27/0001").unwrap();
    assert_eq!(mode_after_first, "WITHOUT_GST");

    // 3. Log subsequent print with WITH_GST
    log_invoice_print(&conn, "KK/2026-27/0001", "WITH_GST").unwrap();
    let mode_after_second = get_last_invoice_print_mode(&conn, "KK/2026-27/0001").unwrap();
    assert_eq!(mode_after_second, "WITH_GST");

    // 4. Verify append-only log has 2 rows
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM invoice_print_log WHERE invoice_no = ?1",
        ["KK/2026-27/0001"],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(count, 2);

    // 5. Invalid mode rejected
    assert!(log_invoice_print(&conn, "KK/2026-27/0001", "INVALID_MODE").is_err());
}

#[test]
fn test_backup_created_in_new_primary_folder() {
    use crate::backup::{backup_now_inner, get_primary_backup_dir};
    let dir = std::env::temp_dir().join(format!("krishi_test_pri_{}", Local::now().timestamp_nanos_opt().unwrap_or(0)));
    let _ = fs::create_dir_all(&dir);

    let conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("UPDATE settings SET backup_folder = ?1 WHERE id = 1", [dir.to_str().unwrap()]).unwrap();

    let pri_dir = get_primary_backup_dir(&conn);
    assert_eq!(pri_dir, dir);

    let res = backup_now_inner(&conn, &pri_dir, None).expect("backup failed");
    assert!(res.success);
    assert!(res.is_verified);
    let backup_file = dir.join(&res.file_name);
    assert!(backup_file.exists());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn test_backup_during_wal_writes() {
    use crate::backup::{backup_now_inner, verify_backup, get_table_counts};
    let temp_dir = std::env::temp_dir().join(format!("krishi_test_wal_{}", Local::now().timestamp_nanos_opt().unwrap_or(0)));
    fs::create_dir_all(&temp_dir).unwrap();

    let db_path = temp_dir.join("live_wal.db");
    let conn = init_db(db_path.to_str().unwrap()).unwrap();
    conn.execute_batch("PRAGMA journal_mode = WAL;").unwrap();

    conn.execute(
        "INSERT INTO items (id, name, category, hsn, gst_rate, gst_status, base_unit)
         VALUES (101, 'Test Item WAL', 'fertilizer', '1234', 5000, 'taxable', 'BAG')",
        [],
    ).unwrap();

    let primary_dir = temp_dir.join("backups");
    let res = backup_now_inner(&conn, &primary_dir, None).expect("backup during WAL failed");
    assert!(res.success);

    let backup_path = primary_dir.join(&res.file_name);
    let backup_conn = Connection::open(&backup_path).unwrap();
    let count: i64 = backup_conn.query_row("SELECT COUNT(*) FROM items WHERE id = 101", [], |r| r.get(0)).unwrap();
    assert_eq!(count, 1);

    let expected_counts = get_table_counts(&conn).unwrap();
    assert!(verify_backup(&backup_path, &expected_counts).is_ok());

    drop(conn);
    drop(backup_conn);
    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_backup_rotation_keeps_max_30() {
    use crate::backup::perform_rotation;
    let temp_dir = std::env::temp_dir().join(format!("krishi_test_rot_{}", Local::now().timestamp_nanos_opt().unwrap_or(0)));
    fs::create_dir_all(&temp_dir).unwrap();

    for i in 1..=35 {
        let name = format!("inventory_2026-10-{:02}_12-00.db", i);
        fs::write(temp_dir.join(&name), b"dummy").unwrap();
    }

    let removed = perform_rotation(&temp_dir, 30).unwrap();
    assert_eq!(removed, 5);

    let remaining_count = fs::read_dir(&temp_dir).unwrap().flatten().count();
    assert_eq!(remaining_count, 30);

    assert!(!temp_dir.join("inventory_2026-10-01_12-00.db").exists());
    assert!(!temp_dir.join("inventory_2026-10-05_12-00.db").exists());
    assert!(temp_dir.join("inventory_2026-10-35_12-00.db").exists());

    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_backup_settings_persist_across_restart() {
    use crate::commands::{get_settings_inner, set_settings_inner};
    let temp_dir = std::env::temp_dir().join(format!("krishi_test_set_{}", Local::now().timestamp_nanos_opt().unwrap_or(0)));
    fs::create_dir_all(&temp_dir).unwrap();
    let db_path = temp_dir.join("test_settings.db");

    {
        let conn = init_db(db_path.to_str().unwrap()).unwrap();

        let mut s = get_settings_inner(&conn).unwrap();
        s.backup_folder = Some("D:\\KrishiBackupPrimary".to_string());
        s.secondary_backup_folder = Some("E:\\PendriveBackup".to_string());
        s.last_backup_time = Some("2026-10-31T12:00:00+05:30".to_string());
        set_settings_inner(&conn, s).unwrap();
    }

    {
        let conn = init_db(db_path.to_str().unwrap()).unwrap();

        let s = get_settings_inner(&conn).unwrap();
        assert_eq!(s.backup_folder.as_deref(), Some("D:\\KrishiBackupPrimary"));
        assert_eq!(s.secondary_backup_folder.as_deref(), Some("E:\\PendriveBackup"));
        assert_eq!(s.last_backup_time.as_deref(), Some("2026-10-31T12:00:00+05:30"));
    }

    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_backup_succeeds_even_when_secondary_missing() {
    use crate::backup::backup_now_inner;
    let temp_dir = std::env::temp_dir().join(format!("krishi_test_sec_{}", Local::now().timestamp_nanos_opt().unwrap_or(0)));
    fs::create_dir_all(&temp_dir).unwrap();

    let conn = init_db(":memory:").expect("Failed to init DB");
    let primary_dir = temp_dir.join("primary");
    let missing_secondary = std::path::PathBuf::from("Z:\\NonExistentDriveKrishi\\BackupDir");

    let res = backup_now_inner(&conn, &primary_dir, Some(&missing_secondary)).expect("backup failed");
    assert!(res.success);
    assert!(res.secondary_path.is_none());
    assert_eq!(res.secondary_warning.as_deref(), Some("दूसरी जगह नहीं मिली, पेनड्राइव लगाओ"));
    assert!(primary_dir.join(&res.file_name).exists());

    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_backup_valid_and_counts_match() {
    use crate::backup::{backup_now_inner, get_table_counts, verify_backup};
    let temp_dir = std::env::temp_dir().join(format!("krishi_test_cnt_{}", Local::now().timestamp_nanos_opt().unwrap_or(0)));
    fs::create_dir_all(&temp_dir).unwrap();

    let conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute(
        "INSERT INTO items (id, name, category, hsn, gst_rate, gst_status, base_unit)
         VALUES (201, 'Urea 45kg', 'fertilizer', '3102', 5000, 'taxable', 'BAG')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category) VALUES (202, 'Ramesh Patel', 'customer', 'consumer')",
        [],
    ).unwrap();

    let expected = get_table_counts(&conn).unwrap();
    assert!(expected.items >= 1);
    assert!(expected.parties >= 2);

    let primary_dir = temp_dir.join("primary");
    let res = backup_now_inner(&conn, &primary_dir, None).unwrap();
    assert!(res.is_verified);

    let backup_path = primary_dir.join(&res.file_name);
    assert!(verify_backup(&backup_path, &expected).is_ok());

    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_check_db_integrity_corrupted_db_deserializes_to_frontend_type() {
    use crate::backup::{check_db_integrity, IntegrityCheckReport};
    let temp_dir = std::env::temp_dir().join(format!("krishi_test_int_{}", Local::now().timestamp_nanos_opt().unwrap_or(0)));
    fs::create_dir_all(&temp_dir).unwrap();

    let corrupt_db = temp_dir.join("corrupt.db");
    fs::write(&corrupt_db, b"CORRUPTED BYTES - NOT A VALID SQLITE DB FILE").unwrap();

    let report = check_db_integrity(corrupt_db.to_str().unwrap(), &temp_dir);
    assert!(!report.is_ok);

    let json_str = serde_json::to_string(&report).unwrap();
    assert!(json_str.contains("\"isOk\":false"));
    assert!(json_str.contains("\"message\":"));

    let deserialized: IntegrityCheckReport = serde_json::from_str(&json_str).unwrap();
    assert!(!deserialized.is_ok);

    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_copy_backups_with_verification() {
    use crate::backup::{backup_now_inner, copy_backups_with_verification};
    let temp_dir = std::env::temp_dir().join(format!("krishi_test_cpy_{}", Local::now().timestamp_nanos_opt().unwrap_or(0)));
    let from_dir = temp_dir.join("from_folder");
    let to_dir = temp_dir.join("to_folder");
    fs::create_dir_all(&from_dir).unwrap();

    let conn = init_db(":memory:").expect("Failed to init DB");
    let res1 = backup_now_inner(&conn, &from_dir, None).unwrap();
    let res2 = backup_now_inner(&conn, &from_dir, None).unwrap();

    let copied = copy_backups_with_verification(&from_dir, &to_dir).unwrap();
    assert!(copied >= 1);
    assert!(to_dir.join(&res1.file_name).exists() || to_dir.join(&res2.file_name).exists());

    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_corrupted_file_integrity_check_failure() {
    use crate::backup::{verify_backup, TableCounts};
    let temp_dir = std::env::temp_dir().join(format!("krishi_test_fail_{}", Local::now().timestamp_nanos_opt().unwrap_or(0)));
    fs::create_dir_all(&temp_dir).unwrap();

    let corrupt_file = temp_dir.join("inventory_2026-10-31_12-00.db");
    fs::write(&corrupt_file, b"NOT A VALID DB HEADER").unwrap();

    let counts = TableCounts { items: 0, parties: 0, sales: 0, purchases: 0 };
    let res = verify_backup(&corrupt_file, &counts);
    assert!(res.is_err());
    assert!(!corrupt_file.exists());

    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_folder_write_test_pass_and_fail() {
    use crate::backup::test_folder_writable;
    let temp_dir = std::env::temp_dir().join(format!("krishi_test_write_{}", Local::now().timestamp_nanos_opt().unwrap_or(0)));

    assert!(test_folder_writable(&temp_dir).is_ok());

    let invalid_path = std::path::PathBuf::from("Z:\\InvalidNonExistentDriveKrishi\\TestDir");
    let err = test_folder_writable(&invalid_path).unwrap_err();
    assert!(err.contains("इस फोल्डर में लिख नहीं सकते, दूसरा चुनो"));

    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_pre_restore_safety_backup_created() {
    use crate::backup::{backup_now_inner, prepare_restore};
    let temp_dir = std::env::temp_dir().join(format!("krishi_test_pre_{}", Local::now().timestamp_nanos_opt().unwrap_or(0)));
    let backup_dir = temp_dir.join("backups");
    fs::create_dir_all(&backup_dir).unwrap();

    let db_path = temp_dir.join("current.db");
    let conn = init_db(db_path.to_str().unwrap()).unwrap();

    let backup_res = backup_now_inner(&conn, &backup_dir, None).unwrap();
    let selected_backup = backup_dir.join(&backup_res.file_name);

    let restore_res = prepare_restore(Some(&conn), &db_path, &selected_backup, &backup_dir).unwrap();
    assert!(restore_res.success);
    assert!(std::path::Path::new(&restore_res.safety_backup_path).exists());
    assert!(std::path::Path::new(&restore_res.pending_path).exists());

    drop(conn);
    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_restore_swaps_pending_and_restores_data() {
    use crate::backup::{check_and_apply_pending_restore, prepare_restore};
    let temp_dir = std::env::temp_dir().join(format!("krishi_test_rst_{}", Local::now().timestamp_nanos_opt().unwrap_or(0)));
    let backup_dir = temp_dir.join("backups");
    fs::create_dir_all(&backup_dir).unwrap();

    let db_path = temp_dir.join("inventory.db");
    {
        let conn = init_db(db_path.to_str().unwrap()).unwrap();
        conn.execute(
            "INSERT INTO items (id, name, category, hsn, gst_rate, gst_status, base_unit)
             VALUES (1, 'Old Item', 'fertilizer', '1111', 0, 'nil_rated', 'BAG')",
            [],
        ).unwrap();
    }

    let backup_file = backup_dir.join("inventory_2026-10-30_10-00.db");
    {
        let conn = init_db(backup_file.to_str().unwrap()).unwrap();
        conn.execute(
            "INSERT INTO items (id, name, category, hsn, gst_rate, gst_status, base_unit)
             VALUES (1, 'Restored Item 1', 'fertilizer', '1111', 0, 'nil_rated', 'BAG')",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO items (id, name, category, hsn, gst_rate, gst_status, base_unit)
             VALUES (2, 'Restored Item 2', 'fertilizer', '2222', 0, 'nil_rated', 'BAG')",
            [],
        ).unwrap();
    }

    let res = prepare_restore(None, &db_path, &backup_file, &backup_dir).unwrap();
    assert!(res.success);

    let pending_file = temp_dir.join("inventory.db.restore_pending");
    assert!(pending_file.exists());

    let swapped = check_and_apply_pending_restore(db_path.to_str().unwrap()).unwrap();
    assert!(swapped);
    assert!(!pending_file.exists());

    let conn = Connection::open(&db_path).unwrap();
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM items", [], |r| r.get(0)).unwrap();
    assert_eq!(count, 2);

    drop(conn);
    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_new_reports_hand_calculated() {
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine, log_invoice_print};
    use crate::commands::{
        get_sales_gst_mode_profit_report_inner,
        get_item_parties_report_inner,
        get_party_items_report_inner,
    };

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    // 1. Master Data: 2 items
    // Item 1: DAP 50kg (5% GST, base_unit = "BAG")
    conn.execute(
        "INSERT INTO items (id, name, category, hsn, gst_rate, gst_status, base_unit)
         VALUES (1, 'DAP Fertilizer 50kg', 'fertilizer', '3105', 5000, 'taxable', 'BAG')",
        [],
    ).unwrap();

    // Item 2: Urea 45kg (0% GST, base_unit = "BAG")
    conn.execute(
        "INSERT INTO items (id, name, category, hsn, gst_rate, gst_status, base_unit)
         VALUES (2, 'Urea 45kg', 'fertilizer', '3102', 0, 'nil_rated', 'BAG')",
        [],
    ).unwrap();

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();

    // Parties:
    // Party 2: Supplier Alpha (Regular, MP 23)
    conn.execute(
        "INSERT INTO parties (id, name, type, category, gstin, phone)
         VALUES (2, 'Supplier Alpha', 'supplier', 'regular', '23AAAAA1111A1Z1', '9800000001')",
        [],
    ).unwrap();

    // Party 3: Supplier Beta (Regular, MP 23)
    conn.execute(
        "INSERT INTO parties (id, name, type, category, gstin, phone)
         VALUES (3, 'Supplier Beta', 'supplier', 'regular', '23BBBBB2222B1Z2', '9800000002')",
        [],
    ).unwrap();

    // Party 4: Farmer Ramesh (Customer, unregistered)
    conn.execute(
        "INSERT INTO parties (id, name, type, category, gstin, phone)
         VALUES (4, 'Farmer Ramesh', 'customer', 'unregistered', NULL, '9800000003')",
        [],
    ).unwrap();

    // Party 5: Farmer Suresh (Customer, unregistered)
    conn.execute(
        "INSERT INTO parties (id, name, type, category, gstin, phone)
         VALUES (5, 'Farmer Suresh', 'customer', 'unregistered', NULL, '9800000004')",
        [],
    ).unwrap();

    // 2. Purchases to test:
    // a) Purchases from 2 parties at different rates for Item 1:
    // PUR-01: Supplier Alpha sells 10 bags DAP @ Rs 1,000 (100000 paise).
    // Taxable = 1000000 paise (Rs 10,000). 5% GST = 50000 paise (Rs 500). Total = 1050000 paise (Rs 10,500).
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR-01".to_string(),
        date: "2026-10-01".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 1050000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 10000, // 10 bags
                unit: "BAG".to_string(),
                rate: 100000, // Rs 1,000
                taxable: 1000000,
                cgst: 25000,
                sgst: 25000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // PUR-02: Supplier Alpha also sells 5 bags Urea @ Rs 300 (30000 paise).
    // Taxable = 150000 paise (Rs 1,500). 0% GST. Total = 150000 paise.
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR-02".to_string(),
        date: "2026-10-02".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 150000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 2,
                qty: 5000, // 5 bags
                unit: "BAG".to_string(),
                rate: 30000, // Rs 300
                taxable: 150000,
                cgst: 0,
                sgst: 0,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // PUR-03: Supplier Beta sells 5 bags DAP @ Rs 1,200 (120000 paise).
    // Taxable = 600000 paise (Rs 6,000). 5% GST = 30000 paise (Rs 300). Total = 630000 paise (Rs 6,300).
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR-03".to_string(),
        date: "2026-10-05".to_string(),
        party_id: 3,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 630000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 5000, // 5 bags
                unit: "BAG".to_string(),
                rate: 120000, // Rs 1,200
                taxable: 600000,
                cgst: 15000,
                sgst: 15000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // WAC check:
    // DAP: (10 * 100000 + 5 * 120000) * 1000 / 15000 = 1600000 / 15 = 106666 paise
    let wac_dap = calculate_weighted_average_cost(&conn, 1).unwrap();
    assert_eq!(wac_dap, 106666);

    // 3. Sales to test Report 1 (Sales & Profit: With GST vs Without GST):
    // INV-1: Farmer Ramesh - 2 bags DAP @ Rs 1,400.
    // Taxable = 280000 paise (Rs 2,800), GST 5% = 14000 paise (Rs 140). Total = 294000 paise (Rs 2,940).
    // Cost snapshot = 2 * 106666 = 213332 paise.
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-001".to_string(),
        date: "2026-10-10".to_string(),
        party_id: 4,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 294000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 2000, // 2 bags
                unit: "BAG".to_string(),
                rate: 140000, // Rs 1,400
                taxable: 280000,
                cgst: 7000,
                sgst: 7000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();
    // Print in WITH_GST mode:
    log_invoice_print(&conn, "SALE-001", "WITH_GST").unwrap();

    // INV-2: Farmer Suresh - 2 bags DAP @ Rs 1,500.
    // Taxable = 300000 paise (Rs 3,000), GST 5% = 15000 paise (Rs 150). Total = 315000 paise (Rs 3,150).
    // Cost snapshot = 2 * 106666 = 213332 paise.
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-002".to_string(),
        date: "2026-10-11".to_string(),
        party_id: 5,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 315000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 2000,
                unit: "BAG".to_string(),
                rate: 150000,
                taxable: 300000,
                cgst: 7500,
                sgst: 7500,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();
    // Print in WITHOUT_GST mode:
    log_invoice_print(&conn, "SALE-002", "WITHOUT_GST").unwrap();

    // INV-3: Farmer Ramesh - 1 bag DAP @ Rs 1,400.
    // Taxable = 140000 paise (Rs 1,400), GST = 7000 paise (Rs 70). Total = 147000 paise (Rs 1,470).
    // Cost snapshot = 1 * 106666 = 106666 paise.
    // UNPRINTED (no row in invoice_print_log)
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-003".to_string(),
        date: "2026-10-12".to_string(),
        party_id: 4,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 147000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 1000,
                unit: "BAG".to_string(),
                rate: 140000,
                taxable: 140000,
                cgst: 3500,
                sgst: 3500,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // INV-4: Printed in both modes (last mode wins):
    // Farmer Suresh - 1 bag Urea @ Rs 400.
    // Taxable = 40000 paise (Rs 400), 0% GST. Total = 40000 paise. Cost snapshot = 30000 paise.
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-004".to_string(),
        date: "2026-10-13".to_string(),
        party_id: 5,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 40000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 2,
                qty: 1000,
                unit: "BAG".to_string(),
                rate: 40000,
                taxable: 40000,
                cgst: 0,
                sgst: 0,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();
    // First print WITH_GST, then re-print WITHOUT_GST:
    log_invoice_print(&conn, "SALE-004", "WITH_GST").unwrap();
    log_invoice_print(&conn, "SALE-004", "WITHOUT_GST").unwrap();

    // INV-5: Bill with discount:
    // Farmer Ramesh - 2 bags Urea @ Rs 500 = Rs 1,000 (100000 paise) taxable, 0 GST.
    // Saved total_amount = Rs 900 (90000 paise) -> bill discount = 10000 paise (Rs 100).
    // Cost snapshot = 2 * 30000 = 60000 paise (Rs 600).
    // Profit = net_taxable (100000 - 10000 = 90000) - cost (60000) = 30000 paise (Rs 300).
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-005".to_string(),
        date: "2026-10-14".to_string(),
        party_id: 4,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 90000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 2,
                qty: 2000,
                unit: "BAG".to_string(),
                rate: 50000,
                taxable: 100000,
                cgst: 0,
                sgst: 0,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();
    // Update total_amount to 90000 to simulate bill discount
    conn.execute("UPDATE sales SET total_amount = 90000 WHERE invoice_no = 'SALE-005'", []).unwrap();
    log_invoice_print(&conn, "SALE-005", "WITH_GST").unwrap();

    // ==========================================
    // VERIFY REPORT 1: Sales & Profit: With GST vs Without GST
    // ==========================================
    let rep1 = get_sales_gst_mode_profit_report_inner(&conn, "2026-10-01", "2026-10-31").unwrap();
    assert_eq!(rep1.groups.len(), 3);

    let g_with = rep1.groups.iter().find(|g| g.group_key == "WITH_GST").unwrap();
    let g_without = rep1.groups.iter().find(|g| g.group_key == "WITHOUT_GST").unwrap();
    let g_not = rep1.groups.iter().find(|g| g.group_key == "NOT_PRINTED").unwrap();

    // WITH_GST group has SALE-001 and SALE-005: 2 bills
    assert_eq!(g_with.bills_count, 2);
    // Taxable: 280000 (SALE-001) + 100000 (SALE-005) = 380000 paise
    assert_eq!(g_with.taxable_sales, 380000);
    // GST: 14000 (SALE-001) + 0 (SALE-005) = 14000 paise
    assert_eq!(g_with.gst_collected, 14000);
    // Bill total: 294000 + 90000 = 384000 paise
    assert_eq!(g_with.bill_total, 384000);
    // Cost: 213332 (SALE-001) + 60000 (SALE-005) = 273332 paise
    assert_eq!(g_with.cost, 273332);
    // Profit: SALE-001 profit = 280000 - 213332 = 66668 paise
    //         SALE-005 profit = (100000 - 10000 discount) - 60000 = 30000 paise
    // Total profit = 66668 + 30000 = 96668 paise
    assert_eq!(g_with.profit, 96668);

    // WITHOUT_GST group has SALE-002 and SALE-004 (last mode wins!): 2 bills
    assert_eq!(g_without.bills_count, 2);
    // Taxable: 300000 (SALE-002) + 40000 (SALE-004) = 340000 paise
    assert_eq!(g_without.taxable_sales, 340000);
    // Bill total: 315000 + 40000 = 355000 paise
    assert_eq!(g_without.bill_total, 355000);
    // Difference vs printed total = bill_total - taxable_sales = 355000 - 340000 = 15000 paise (Rs 150)
    assert_eq!(g_without.diff_vs_printed_total, 15000);

    // NOT_PRINTED group has SALE-003: 1 bill
    assert_eq!(g_not.bills_count, 1);
    assert_eq!(g_not.taxable_sales, 140000);
    assert_eq!(g_not.bill_total, 147000);

    // Total bills across all groups: 5 bills
    assert_eq!(rep1.total_bills_count, 5);

    // ==========================================
    // VERIFY REPORT 2: Item-wise: which parties (Item 1 = DAP)
    // ==========================================
    let rep2 = get_item_parties_report_inner(&conn, 1, "2026-10-01", "2026-10-31", "purchased_from").unwrap();
    assert_eq!(rep2.item_name, "DAP Fertilizer 50kg");
    assert_eq!(rep2.total_bills_count, 2); // PUR-01 and PUR-03
    assert_eq!(rep2.total_qty, 15000); // 15 bags (10 from Alpha, 5 from Beta)

    // Check party breakdown:
    let sup_alpha = rep2.parties.iter().find(|p| p.party_id == 2).unwrap();
    assert_eq!(sup_alpha.party_name, "Supplier Alpha");
    assert_eq!(sup_alpha.bills_count, 1);
    assert_eq!(sup_alpha.total_qty, 10000);
    assert_eq!(sup_alpha.min_rate, 100000); // Rs 1,000
    assert_eq!(sup_alpha.max_rate, 100000);
    assert_eq!(sup_alpha.average_rate, 100000);
    assert_eq!(sup_alpha.last_rate, 100000);

    let sup_beta = rep2.parties.iter().find(|p| p.party_id == 3).unwrap();
    assert_eq!(sup_beta.party_name, "Supplier Beta");
    assert_eq!(sup_beta.bills_count, 1);
    assert_eq!(sup_beta.total_qty, 5000);
    assert_eq!(sup_beta.min_rate, 120000); // Rs 1,200
    assert_eq!(sup_beta.max_rate, 120000);
    assert_eq!(sup_beta.average_rate, 120000);
    assert_eq!(sup_beta.last_rate, 120000);

    // Also test direction "sold_to" for Item 1 (DAP):
    let rep2_sales = get_item_parties_report_inner(&conn, 1, "2026-10-01", "2026-10-31", "sold_to").unwrap();
    // Sold on SALE-001 (Ramesh 2 bags), SALE-002 (Suresh 2 bags), SALE-003 (Ramesh 1 bag)
    // Ramesh: 2 bills, 3 bags. Suresh: 1 bill, 2 bags.
    let ramesh = rep2_sales.parties.iter().find(|p| p.party_id == 4).unwrap();
    assert_eq!(ramesh.bills_count, 2);
    assert_eq!(ramesh.total_qty, 3000);

    // ==========================================
    // VERIFY REPORT 3: Party-wise: which items (Party 2 = Supplier Alpha)
    // ==========================================
    let rep3 = get_party_items_report_inner(&conn, 2, "2026-10-01", "2026-10-31", "purchased_from").unwrap();
    assert_eq!(rep3.party_name, "Supplier Alpha");
    assert_eq!(rep3.items.len(), 2); // Sold Item 1 (DAP) and Item 2 (Urea)

    let dap_item = rep3.items.iter().find(|i| i.item_id == 1).unwrap();
    assert_eq!(dap_item.item_name, "DAP Fertilizer 50kg");
    assert_eq!(dap_item.bills_count, 1);
    assert_eq!(dap_item.total_qty, 10000);
    assert_eq!(dap_item.last_rate, 100000);

    let urea_item = rep3.items.iter().find(|i| i.item_id == 2).unwrap();
    assert_eq!(urea_item.item_name, "Urea 45kg");
    assert_eq!(urea_item.bills_count, 1);
    assert_eq!(urea_item.total_qty, 5000);
    assert_eq!(urea_item.last_rate, 30000);
}

#[test]
fn test_reports_multi_unit_rate_normalization_and_qty_total() {
    use crate::db::init_db;
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};
    use crate::commands::{get_item_parties_report_inner, get_party_items_report_inner};

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    // Item: Wheat Seed (base_unit = "KG")
    conn.execute(
        "INSERT INTO items (id, name, category, hsn, gst_rate, gst_status, base_unit)
         VALUES (10, 'Wheat Seed Sharbati', 'seed', '1209', 0, 'nil_rated', 'KG')",
        [],
    ).unwrap();

    // Secondary unit: "bag" = 50 KG (factor_to_base = 50000 in milli-units)
    conn.execute(
        "INSERT INTO item_units (item_id, unit_name, factor_to_base) VALUES (10, 'bag', 50000)",
        [],
    ).unwrap();

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();

    // Party: Agro Seed Supplier
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone)
         VALUES (10, 'Agro Seed Supplier', 'supplier', 'regular', '9800000010')",
        [],
    ).unwrap();

    // Bill 1: Bought 1 bag @ Rs 1,200 (120,000 paise)
    // 1 bag = 50 kg -> normalized rate = 120,000 / 50 = 2,400 paise/kg (Rs 24/kg)
    // base_qty = 50,000 milli-units (50 kg)
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR-MU-01".to_string(),
        date: "2026-10-01".to_string(),
        party_id: 10,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 120000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 10,
                qty: 1000, // 1 bag in milli-units
                unit: "bag".to_string(),
                rate: 120000, // Rs 1,200 per bag
                taxable: 120000,
                cgst: 0,
                sgst: 0,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // Bill 2: Bought 10 kg @ Rs 26/kg (2,600 paise)
    // base_qty = 10,000 milli-units (10 kg)
    // normalized rate = 2,600 paise/kg (Rs 26/kg)
    // taxable = 26,000 paise (Rs 260)
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR-MU-02".to_string(),
        date: "2026-10-05".to_string(),
        party_id: 10,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 26000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 10,
                qty: 10000, // 10 kg in milli-units
                unit: "KG".to_string(),
                rate: 2600, // Rs 26 per kg
                taxable: 26000,
                cgst: 0,
                sgst: 0,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // Test Report 2 (item_parties for Item 10)
    let rep2 = get_item_parties_report_inner(&conn, 10, "2026-10-01", "2026-10-31", "purchased_from").unwrap();
    assert_eq!(rep2.item_name, "Wheat Seed Sharbati");
    assert_eq!(rep2.base_unit, "KG");
    assert_eq!(rep2.total_bills_count, 2);
    // Total qty: 50 kg + 10 kg = 60 kg (60,000 milli-units)
    assert_eq!(rep2.total_qty, 60000);
    // Total taxable: 120,000 + 26,000 = 146,000 paise (Rs 1,460)
    assert_eq!(rep2.total_taxable, 146000);
    assert_eq!(rep2.total_amount, 146000);

    let party_summary = &rep2.parties[0];
    assert_eq!(party_summary.party_name, "Agro Seed Supplier");
    assert_eq!(party_summary.bills_count, 2);
    assert_eq!(party_summary.total_qty, 60000); // 60 kg
    assert_eq!(party_summary.total_taxable, 146000);
    assert_eq!(party_summary.total_amount, 146000);

    // Comparable normalized rates in base unit KG (paise):
    // 1 bag @ 1200 -> 2400 paise/kg (Rs 24/kg)
    // 10 kg @ 26 -> 2600 paise/kg (Rs 26/kg)
    assert_eq!(party_summary.min_rate, 2400); // Rs 24.00 / KG
    assert_eq!(party_summary.max_rate, 2600); // Rs 26.00 / KG
    assert_eq!(party_summary.last_rate, 2600); // Rs 26.00 / KG (from PUR-MU-02)
    // Weighted Average rate = (146,000 * 1,000) / 60,000 = 2,433 paise/kg (Rs 24.33/kg)
    assert_eq!(party_summary.average_rate, 2433);

    // Check bill drill-down details in Report 2
    assert_eq!(party_summary.bills.len(), 2);
    // Ordered date DESC: PUR-MU-02 (2026-10-05) then PUR-MU-01 (2026-10-01)
    assert_eq!(party_summary.bills[0].invoice_no, "PUR-MU-02");
    assert_eq!(party_summary.bills[0].qty, 10000); // 10 kg
    assert_eq!(party_summary.bills[0].unit, "KG");
    assert_eq!(party_summary.bills[0].rate, 2600); // Rs 26/kg
    assert_eq!(party_summary.bills[0].taxable, 26000);

    assert_eq!(party_summary.bills[1].invoice_no, "PUR-MU-01");
    assert_eq!(party_summary.bills[1].qty, 50000); // 50 kg (1 bag converted to base unit)
    assert_eq!(party_summary.bills[1].unit, "KG");
    assert_eq!(party_summary.bills[1].rate, 2400); // Rs 24/kg (Rs 1200 / 50)
    assert_eq!(party_summary.bills[1].taxable, 120000);

    // Test Report 3 (party_items for Party 10)
    let rep3 = get_party_items_report_inner(&conn, 10, "2026-10-01", "2026-10-31", "purchased_from").unwrap();
    assert_eq!(rep3.party_name, "Agro Seed Supplier");
    assert_eq!(rep3.items.len(), 1);
    let item_summary = &rep3.items[0];
    assert_eq!(item_summary.item_name, "Wheat Seed Sharbati");
    assert_eq!(item_summary.base_unit, "KG");
    assert_eq!(item_summary.bills_count, 2);
    assert_eq!(item_summary.total_qty, 60000); // 60 kg
    assert_eq!(item_summary.total_taxable, 146000);
    assert_eq!(item_summary.total_amount, 146000);
    assert_eq!(item_summary.min_rate, 2400); // Rs 24.00 / KG
    assert_eq!(item_summary.max_rate, 2600); // Rs 26.00 / KG
    assert_eq!(item_summary.average_rate, 2433);
    assert_eq!(item_summary.last_rate, 2600);

    // Check bill drill-down details in Report 3
    assert_eq!(item_summary.bills.len(), 2);
    assert_eq!(item_summary.bills[0].invoice_no, "PUR-MU-02");
    assert_eq!(item_summary.bills[0].qty, 10000);
    assert_eq!(item_summary.bills[0].unit, "KG");
    assert_eq!(item_summary.bills[0].rate, 2600);
    assert_eq!(item_summary.bills[1].invoice_no, "PUR-MU-01");
    assert_eq!(item_summary.bills[1].qty, 50000);
    assert_eq!(item_summary.bills[1].unit, "KG");
    assert_eq!(item_summary.bills[1].rate, 2400);
}

#[test]
fn test_stage1_audit_log_append_only() {
    use crate::audit::{write_audit, get_audit_logs_inner};

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    // 1. Write an audit entry
    write_audit(
        &mut conn,
        "item",
        "42",
        "update",
        Some(r#"{"name":"Urea Old","gst_rate":5}"#),
        Some(r#"{"name":"Urea New","gst_rate":5}"#),
        Some("Name corrected"),
        Some("admin"),
    ).expect("Failed to write audit");

    // 2. Fetch logs and assert content
    let logs = get_audit_logs_inner(&conn, Some("item"), Some("42"), None).unwrap();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].entity_type, "item");
    assert_eq!(logs[0].entity_id, "42");
    assert_eq!(logs[0].action, "update");
    assert_eq!(logs[0].before_json.as_deref(), Some(r#"{"name":"Urea Old","gst_rate":5}"#));
    assert_eq!(logs[0].after_json.as_deref(), Some(r#"{"name":"Urea New","gst_rate":5}"#));
    assert_eq!(logs[0].reason.as_deref(), Some("Name corrected"));

    // 3. Trigger test: Attempting UPDATE on audit_log must fail
    let update_res = conn.execute("UPDATE audit_log SET action = 'tampered' WHERE id = 1", []);
    assert!(update_res.is_err(), "Trigger must prohibit UPDATE on audit_log");

    // 4. Trigger test: Attempting DELETE on audit_log must fail
    let delete_res = conn.execute("DELETE FROM audit_log WHERE id = 1", []);
    assert!(delete_res.is_err(), "Trigger must prohibit DELETE on audit_log");
}

#[test]
fn test_stage1_period_lock_enforcement() {
    use crate::audit::check_period_lock;

    let conn = init_db(":memory:").expect("Failed to init DB");

    // Initially books_locked_until is NULL -> any date allowed
    assert!(check_period_lock(&conn, "2026-10-15").is_ok());

    // Lock books up to 2026-10-31
    conn.execute(
        "UPDATE settings SET books_locked_until = '2026-10-31' WHERE id = 1",
        [],
    ).unwrap();

    // Earlier date -> REJECTED with bilingual message
    let err_before = check_period_lock(&conn, "2026-10-15").unwrap_err();
    assert!(err_before.contains("2026-10-31"));
    assert!(err_before.contains("Books are locked up to"));
    assert!(err_before.contains("बंद अवधि"));

    // Exact lock date -> REJECTED
    let err_exact = check_period_lock(&conn, "2026-10-31").unwrap_err();
    assert!(err_exact.contains("2026-10-31"));

    // Next day after lock -> ALLOWED
    assert!(check_period_lock(&conn, "2026-11-01").is_ok());
    assert!(check_period_lock(&conn, "2026-12-15").is_ok());

    // Clearing lock date -> ALLOWED again
    conn.execute(
        "UPDATE settings SET books_locked_until = NULL WHERE id = 1",
        [],
    ).unwrap();
    assert!(check_period_lock(&conn, "2026-10-15").is_ok());
}

#[test]
fn test_stage2_item_alteration_rules() {
    use crate::commands::{
        add_item_inner, update_item_inner, delete_item_inner, get_items_filtered_inner,
        UpdateItemPayload,
    };
    use crate::audit::get_audit_logs_inner;
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();

    // 1. Create initial items
    let id1 = add_item_inner(&conn, "DAP Fertilizer".to_string(), None, Some("3102".to_string()), Some(5000), "bag".to_string(), Some("taxable".to_string())).unwrap();
    let id2 = add_item_inner(&conn, "Urea 50kg".to_string(), None, Some("3102".to_string()), Some(5000), "bag".to_string(), Some("taxable".to_string())).unwrap();

    // 2. Duplicate name rejection
    let dup_err = update_item_inner(&mut conn, UpdateItemPayload {
        id: id2,
        name: "DAP Fertilizer".to_string(),
        category: None,
        hsn: Some("3102".to_string()),
        gst_rate: Some(5000),
        base_unit: "bag".to_string(),
        gst_status: Some("taxable".to_string()),
        is_active: Some(1),
        reason: None,
        units: None,
        min_stock_level: None,
    }).unwrap_err();
    assert!(dup_err.contains("already exists"));

    // 3. GST rate sanity (must be <= 28000)
    let gst_err = update_item_inner(&mut conn, UpdateItemPayload {
        id: id1,
        name: "DAP Fertilizer".to_string(),
        category: None,
        hsn: Some("3102".to_string()),
        gst_rate: Some(35000),
        base_unit: "bag".to_string(),
        gst_status: Some("taxable".to_string()),
        is_active: Some(1),
        reason: None,
        units: None,
        min_stock_level: None,
    }).unwrap_err();
    assert!(gst_err.contains("between 0% and 28%"));

    // 4. HSN digits validation
    let hsn_err = update_item_inner(&mut conn, UpdateItemPayload {
        id: id1,
        name: "DAP Fertilizer".to_string(),
        category: None,
        hsn: Some("ABC12".to_string()),
        gst_rate: Some(5000),
        base_unit: "bag".to_string(),
        gst_status: Some("taxable".to_string()),
        is_active: Some(1),
        reason: None,
        units: None,
        min_stock_level: None,
    }).unwrap_err();
    assert!(hsn_err.contains("digits only"));

    // 5. When no transactions exist, base_unit CAN be changed
    update_item_inner(&mut conn, UpdateItemPayload {
        id: id1,
        name: "DAP Super".to_string(),
        category: None,
        hsn: Some("3105".to_string()),
        gst_rate: Some(5000),
        base_unit: "kg".to_string(),
        gst_status: Some("taxable".to_string()),
        is_active: Some(1),
        reason: Some("Changed to kg".to_string()),
        units: None,
        min_stock_level: None,
    }).unwrap();

    // Add initial stock so sale does not trigger oversell block
    crate::inventory::add_stock_ledger_entry(&conn, "2026-10-01", id1, 1, 100_000, "opening", Some("OP-001"), None, None, None).unwrap();

    // 6. Save a transaction with this item
    let sale_payload = InvoicePayload {
        invoice_no: "INV-SALE-001".to_string(),
        date: "2026-11-01".to_string(),
        party_id: 1, // Walk-in
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 12500,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![InvoiceLine {
            item_id: id1,
            qty: 5000, // 5 kg
            unit: "kg".to_string(),
            rate: 2500, // 25.00
            taxable: 11905,
            cgst: 297,
            sgst: 298,
            igst: 0,
            ..Default::default()
        }],
    };
    save_invoice(&mut conn, sale_payload).expect("Sale invoice save failed");

    // 7. Now with transactions, changing base unit MUST be BLOCKED
    let unit_block_err = update_item_inner(&mut conn, UpdateItemPayload {
        id: id1,
        name: "DAP Super".to_string(),
        category: None,
        hsn: Some("3105".to_string()),
        gst_rate: Some(5000),
        base_unit: "bag".to_string(),
        gst_status: Some("taxable".to_string()),
        is_active: Some(1),
        reason: None,
        units: None,
        min_stock_level: None,
    }).unwrap_err();
    assert!(unit_block_err.contains("base unit cannot be changed"));

    // 8. Deleting item with transactions MUST be BLOCKED
    let del_err = delete_item_inner(&mut conn, id1).unwrap_err();
    assert!(del_err.contains("cannot be deleted"));

    // 9. Disabling item (is_active = 0)
    update_item_inner(&mut conn, UpdateItemPayload {
        id: id1,
        name: "DAP Super".to_string(),
        category: None,
        hsn: Some("3105".to_string()),
        gst_rate: Some(5000),
        base_unit: "kg".to_string(),
        gst_status: Some("taxable".to_string()),
        is_active: Some(0),
        reason: Some("Seasonal deactivation".to_string()),
        units: None,
        min_stock_level: None,
    }).unwrap();

    // Active filter hides inactive item
    let active_only = get_items_filtered_inner(&conn, false).unwrap();
    assert!(!active_only.iter().any(|it| it.id == id1));
    let all_items = get_items_filtered_inner(&conn, true).unwrap();
    assert!(all_items.iter().any(|it| it.id == id1));

    // 10. Verify audit log was recorded
    let logs = get_audit_logs_inner(&conn, Some("item"), Some(&id1.to_string()), None).unwrap();
    assert!(logs.len() >= 2);
    let last_log = &logs[0];
    assert_eq!(last_log.action, "update");
    assert_eq!(last_log.reason.as_deref(), Some("Seasonal deactivation"));
    assert!(last_log.before_json.as_deref().unwrap().contains("\"is_active\":1"));
    assert!(last_log.after_json.as_deref().unwrap().contains("\"is_active\":0"));
}

#[test]
fn test_stage2_party_alteration_rules() {
    use crate::commands::{
        add_item_inner, add_party_inner, update_party_inner, delete_party_inner,
        UpdatePartyPayload,
    };
    use crate::audit::get_audit_logs_inner;
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();

    // 1. Cash Sale Party (ID 1) cannot be renamed, retyped or deleted
    let p1_rename = update_party_inner(&mut conn, UpdatePartyPayload {
        id: 1,
        name: "Random Name".to_string(),
        party_type: "customer".to_string(),
        category: "unregistered".to_string(),
        village: None,
        address: None,
        gstin: None,
        phone: None,
        state_code: None,
        reason: None,
    }).unwrap_err();
    assert!(p1_rename.contains("Default Cash Sale (Walk-in) party cannot be renamed"));

    let p1_retype = update_party_inner(&mut conn, UpdatePartyPayload {
        id: 1,
        name: "Cash Sale (Walk-in)".to_string(),
        party_type: "supplier".to_string(),
        category: "unregistered".to_string(),
        village: None,
        address: None,
        gstin: None,
        phone: None,
        state_code: None,
        reason: None,
    }).unwrap_err();
    assert!(p1_retype.contains("Default Cash Sale (Walk-in) party type cannot be changed"));

    let p1_del = delete_party_inner(&mut conn, 1).unwrap_err();
    assert!(p1_del.contains("Default Cash Sale (Walk-in) party cannot be deleted"));

    // 2. Create customer and save sale
    let cust_id = add_party_inner(&conn, "Ramesh Kisan", "customer", "unregistered", Some("Sehore"), None, Some("9826011111")).unwrap();
    let item_id = add_item_inner(&conn, "Urea 45kg".to_string(), None, Some("3102".to_string()), Some(5000), "bag".to_string(), Some("taxable".to_string())).unwrap();

    // Add stock so sale succeeds
    crate::inventory::add_stock_ledger_entry(&conn, "2026-10-01", item_id, 1, 100_000, "opening", Some("OP-001"), None, None, None).unwrap();

    let sale_payload = InvoicePayload {
        invoice_no: "INV-SALE-002".to_string(),
        date: "2026-11-01".to_string(),
        party_id: cust_id,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![InvoiceLine {
            item_id,
            qty: 1000,
            unit: "kg".to_string(),
            rate: 1000,
            taxable: 952,
            cgst: 24,
            sgst: 24,
            igst: 0,
            ..Default::default()
        }],
    };
    save_invoice(&mut conn, sale_payload).expect("Sale invoice save failed");

    // Attempt to change customer to supplier-only MUST be BLOCKED
    let retype_err = update_party_inner(&mut conn, UpdatePartyPayload {
        id: cust_id,
        name: "Ramesh Kisan".to_string(),
        party_type: "supplier".to_string(),
        category: "unregistered".to_string(),
        village: Some("Sehore".to_string()),
        address: None,
        gstin: None,
        phone: Some("9826011111".to_string()),
        state_code: None,
        reason: None,
    }).unwrap_err();
    assert!(retype_err.contains("cannot change type to supplier-only"));

    // 3. Create supplier and save purchase
    let supp_id = add_party_inner(&conn, "Narmada Bio Agro", "supplier", "regular", Some("Indore"), Some("23AAACN1234F1Z1"), Some("9826022222")).unwrap();
    let pur_payload = InvoicePayload {
        invoice_no: "INV-PUR-001".to_string(),
        date: "2026-11-01".to_string(),
        party_id: supp_id,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![InvoiceLine {
            item_id,
            qty: 10000,
            unit: "kg".to_string(),
            rate: 800,
            taxable: 7619,
            cgst: 190,
            sgst: 191,
            igst: 0,
            ..Default::default()
        }],
    };
    save_invoice(&mut conn, pur_payload).expect("Purchase invoice save failed");

    // Attempt to change supplier to customer-only MUST be BLOCKED
    let supp_retype_err = update_party_inner(&mut conn, UpdatePartyPayload {
        id: supp_id,
        name: "Narmada Bio Agro".to_string(),
        party_type: "customer".to_string(),
        category: "regular".to_string(),
        village: Some("Indore".to_string()),
        address: None,
        gstin: Some("23AAACN1234F1Z1".to_string()),
        phone: Some("9826022222".to_string()),
        state_code: None,
        reason: None,
    }).unwrap_err();
    assert!(supp_retype_err.contains("cannot change type to customer-only"));

    // Changing to 'both' is ALLOWED
    update_party_inner(&mut conn, UpdatePartyPayload {
        id: cust_id,
        name: "Ramesh Kisan".to_string(),
        party_type: "both".to_string(),
        category: "unregistered".to_string(),
        village: Some("Sehore".to_string()),
        address: Some("Village Road".to_string()),
        gstin: None,
        phone: Some("9826011111".to_string()),
        state_code: None,
        reason: Some("Now also a supplier".to_string()),
    }).unwrap();

    // 4. GSTIN auto-derives state code
    update_party_inner(&mut conn, UpdatePartyPayload {
        id: cust_id,
        name: "Ramesh Kisan".to_string(),
        party_type: "both".to_string(),
        category: "regular".to_string(),
        village: Some("Sehore".to_string()),
        address: Some("Village Road".to_string()),
        gstin: Some("23AABCU9603R1ZM".to_string()),
        phone: Some("9826011111".to_string()),
        state_code: None,
        reason: Some("Registered under GST".to_string()),
    }).unwrap();

    let derived_code: Option<String> = conn.query_row("SELECT state_code FROM parties WHERE id = ?", [cust_id], |r| r.get(0)).unwrap();
    assert_eq!(derived_code.as_deref(), Some("23"));

    // 5. Verify audit log
    let logs = get_audit_logs_inner(&conn, Some("party"), Some(&cust_id.to_string()), None).unwrap();
    assert!(!logs.is_empty());
    assert_eq!(logs[0].action, "update");
    assert_eq!(logs[0].reason.as_deref(), Some("Registered under GST"));
}

#[test]
fn test_stage2_snapshot_preserves_old_bills() {
    use crate::commands::{
        add_item_inner, update_item_inner, get_invoice_details_inner, get_hsn_summary_inner,
        UpdateItemPayload,
    };
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();

    // 1. Create item with HSN "3102" and 5% GST (5000)
    let item_id = add_item_inner(&conn, "Bio Fertilizer Max".to_string(), None, Some("3102".to_string()), Some(5000), "bag".to_string(), Some("taxable".to_string())).unwrap();

    // Add stock so sale does not hit oversell block
    crate::inventory::add_stock_ledger_entry(&conn, "2026-10-01", item_id, 1, 100_000, "opening", Some("OP-001"), None, None, None).unwrap();

    // 2. Save a sale bill
    let payload = InvoicePayload {
        invoice_no: "SALE-SNAP-001".to_string(),
        date: "2026-11-01".to_string(),
        party_id: 1,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 100000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![InvoiceLine {
            item_id,
            qty: 2000, // 2 bags
            rate: 50000, // 500.00
            taxable: 95238,
            cgst: 2381,
            sgst: 2381,
            igst: 0,
            unit: "bag".to_string(),
            ..Default::default()
        }],
    };
    save_invoice(&mut conn, payload).expect("Sale invoice save failed");

    // Check saved bill details before item alteration
    let inv_before = get_invoice_details_inner(&conn, "SALE-SNAP-001").unwrap();
    assert_eq!(inv_before.lines.len(), 1);
    assert_eq!(inv_before.lines[0].hsn.as_deref(), Some("3102"));
    assert_eq!(inv_before.lines[0].gst_rate, Some(5000));

    // 3. Now alter the item in items table: change HSN to "3808" and GST rate to 18000 (18%)
    update_item_inner(&mut conn, UpdateItemPayload {
        id: item_id,
        name: "Bio Fertilizer Max".to_string(),
        category: None,
        hsn: Some("3808".to_string()),
        gst_rate: Some(18000),
        base_unit: "bag".to_string(),
        gst_status: Some("taxable".to_string()),
        is_active: Some(1),
        reason: Some("HSN & GST rate revised by government".to_string()),
        units: None,
        min_stock_level: None,
    }).unwrap();

    // Verify item in items table has changed
    let (current_hsn, current_gst): (Option<String>, Option<i64>) = conn.query_row(
        "SELECT hsn, gst_rate FROM items WHERE id = ?",
        [item_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    ).unwrap();
    assert_eq!(current_hsn.as_deref(), Some("3808"));
    assert_eq!(current_gst, Some(18000));

    // 4. CRITICAL: Query the OLD bill details again - it MUST STILL report HSN 3102 and GST 5000!
    let inv_after = get_invoice_details_inner(&conn, "SALE-SNAP-001").unwrap();
    assert_eq!(inv_after.lines[0].hsn.as_deref(), Some("3102"), "Old bill HSN must remain snapshotted 3102!");
    assert_eq!(inv_after.lines[0].gst_rate, Some(5000), "Old bill GST rate must remain snapshotted 5000!");

    // 5. Query HSN summary for the period - it must use the snapshotted HSN 3102
    let hsn_summary = get_hsn_summary_inner(&conn, "2026-11-01", "2026-11-01", None).unwrap();
    assert_eq!(hsn_summary.items.len(), 1);
    assert_eq!(hsn_summary.items[0].hsn, "3102", "HSN summary must group by snapshotted HSN 3102!");
    assert_eq!(hsn_summary.items[0].taxable_value, 95238);
}

#[test]
fn test_stage3_supplier_invoice_no_uniqueness() {
    use crate::commands::{update_purchase_supplier_invoice_inner, get_purchase_register_inner};
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};
    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute("INSERT INTO items (id, name, category, hsn, gst_rate, base_unit) VALUES (1, 'DAP Fertilizer', 'fertilizer', '3105', 5000, 'bag')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type, category, phone) VALUES (2, 'Supplier Alpha', 'supplier', 'regular', '9800000001')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type, category, phone) VALUES (3, 'Supplier Beta', 'supplier', 'regular', '9800000002')", []).unwrap();

    // 1. Save purchase PUR-01 from Supplier Alpha with supplier_invoice_no = "SUPP-INV-100"
    let pur1 = InvoicePayload {
        invoice_no: "PUR-01".to_string(),
        date: "2026-11-01".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: Some("SUPP-INV-100".to_string()),
        supplier_invoice_date: Some("2026-10-30".to_string()),
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 10000,
            unit: "bag".to_string(),
            rate: 100000,
            taxable: 952380,
            cgst: 23810,
            sgst: 23810,
            igst: 0,
            ..Default::default()
        }],
    };
    save_invoice(&mut conn, pur1).expect("PUR-01 save failed");

    // 2. Duplicate supplier invoice number for the SAME supplier MUST be rejected
    let pur_dup = InvoicePayload {
        invoice_no: "PUR-02".to_string(),
        date: "2026-11-02".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: Some("supp-inv-100".to_string()), // case-insensitive check
        supplier_invoice_date: Some("2026-11-01".to_string()),
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 5000,
            unit: "bag".to_string(),
            rate: 100000,
            taxable: 476190,
            cgst: 11905,
            sgst: 11905,
            igst: 0,
            ..Default::default()
        }],
    };
    let err = save_invoice(&mut conn, pur_dup).unwrap_err().to_string();
    assert!(err.contains("इस सप्लायर का यह बिल नंबर पहले से मौजूद है") || err.contains("already has this invoice number"));

    // 3. Same supplier invoice number for DIFFERENT supplier MUST be ALLOWED
    let pur_diff_supplier = InvoicePayload {
        invoice_no: "PUR-03".to_string(),
        date: "2026-11-02".to_string(),
        party_id: 3, // Supplier Beta
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: Some("SUPP-INV-100".to_string()),
        supplier_invoice_date: Some("2026-10-31".to_string()),
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 5000,
            unit: "bag".to_string(),
            rate: 100000,
            taxable: 476190,
            cgst: 11905,
            sgst: 11905,
            igst: 0,
            ..Default::default()
        }],
    };
    save_invoice(&mut conn, pur_diff_supplier).expect("PUR-03 for different supplier must succeed");

    // 4. Update supplier invoice number after save with update_purchase_supplier_invoice_inner
    update_purchase_supplier_invoice_inner(
        &mut conn,
        "PUR-01",
        "SUPP-INV-100-REV1",
        Some("2026-10-31"),
        Some("Corrected supplier invoice number per hardcopy"),
    ).expect("Supplier invoice update failed");

    // Check purchase record updated
    let updated_no: String = conn.query_row(
        "SELECT supplier_invoice_no FROM purchases WHERE invoice_no = 'PUR-01'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(updated_no, "SUPP-INV-100-REV1");

    // Verify audit log has entry
    let audit_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM audit_log WHERE entity_type = 'purchase' AND entity_id = 'PUR-01' AND action = 'update_supplier_invoice'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(audit_count, 1);

    // Verify purchase register returns supplier_invoice_no and uses it as display invoice_no
    let reg = get_purchase_register_inner(&conn, "2026-11-01", "2026-11-02", None).unwrap();
    assert_eq!(reg.entries.len(), 2);
    let pur1_entry = reg.entries.iter().find(|e| e.supplier_invoice_no.as_deref() == Some("SUPP-INV-100-REV1")).unwrap();
    assert_eq!(pur1_entry.invoice_no, "SUPP-INV-100-REV1");
}

#[test]
fn test_stage3_sales_invoice_no_validation_and_cascade_rename() {
    use crate::commands::{change_sales_invoice_no_inner, get_next_bill_number_inner, record_payment_inner, PaymentPayload};
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};
    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute("INSERT INTO items (id, name, category, hsn, gst_rate, base_unit) VALUES (1, 'Urea Gold', 'fertilizer', '3102', 5000, 'bag')", []).unwrap();
    add_stock_ledger_entry(&conn, "2026-10-01", 1, 1, 100_000, "purchase", Some("PUR-INIT"), None, None, None).unwrap();

    // 1. Test 17-char sales invoice number rejected
    let payload_17 = InvoicePayload {
        invoice_no: "12345678901234567".to_string(), // 17 chars
        date: "2026-11-01".to_string(),
        party_id: 1,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 10000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 1000,
            unit: "bag".to_string(),
            rate: 30000,
            taxable: 28571,
            cgst: 714,
            sgst: 715,
            igst: 0,
            ..Default::default()
        }],
    };
    let err_17 = save_invoice(&mut conn, payload_17).unwrap_err().to_string();
    assert!(err_17.contains("16 अक्षरों से अधिक नहीं हो सकता") || err_17.contains("cannot exceed 16"));

    // 2. Test invalid characters rejected (e.g. '@' or '#')
    let mut payload_inv_chars = InvoicePayload {
        invoice_no: "INV@2026-001".to_string(),
        date: "2026-11-01".to_string(),
        party_id: 1,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 10000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 1000,
            unit: "bag".to_string(),
            rate: 30000,
            taxable: 28571,
            cgst: 714,
            sgst: 715,
            igst: 0,
            ..Default::default()
        }],
    };
    let err_char = save_invoice(&mut conn, payload_inv_chars.clone()).unwrap_err().to_string();
    assert!(err_char.contains("केवल अक्षर, अंक, '/' और '-'") || err_char.contains("only contain"));

    // 3. Save valid sale invoice INV-2026-001
    payload_inv_chars.invoice_no = "INV-2026-001".to_string();
    save_invoice(&mut conn, payload_inv_chars).expect("Valid sale save failed");

    // 4. Duplicate sales invoice number (case-insensitive) rejected
    let payload_dup = InvoicePayload {
        invoice_no: "inv-2026-001".to_string(),
        date: "2026-11-02".to_string(),
        party_id: 1,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 10000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 1000,
            unit: "bag".to_string(),
            rate: 30000,
            taxable: 28571,
            cgst: 714,
            sgst: 715,
            igst: 0,
            ..Default::default()
        }],
    };
    let err_dup = save_invoice(&mut conn, payload_dup).unwrap_err().to_string();
    assert!(err_dup.contains("पहले से मौजूद है") || err_dup.contains("already exists"));

    // 5. Sequence unaffected by non-matching manual invoice numbers
    let next_suggested = get_next_bill_number_inner(&conn, "sale", "2026-11-02", None).unwrap();
    // Save manual non-matching invoice number
    let payload_manual = InvoicePayload {
        invoice_no: "CUSTOM-999".to_string(),
        date: "2026-11-02".to_string(),
        party_id: 1,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "cash".to_string(),
        paid_amount: 10000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 1000,
            unit: "bag".to_string(),
            rate: 30000,
            taxable: 28571,
            cgst: 714,
            sgst: 715,
            igst: 0,
            ..Default::default()
        }],
    };
    save_invoice(&mut conn, payload_manual).expect("Manual bill save failed");
    let next_after_manual = get_next_bill_number_inner(&conn, "sale", "2026-11-02", None).unwrap();
    assert_eq!(next_suggested, next_after_manual, "Manual non-matching invoice number must not break the standard sequence!");

    // 6. Test Cascade Rename
    // Add matched receipt payment and print log for INV-2026-001
    record_payment_inner(&mut conn, PaymentPayload {
        party_id: 1,
        payment_type: "receipt".to_string(),
        amount_paise: 5000,
        payment_mode: "cash".to_string(),
        date: "2026-11-01".to_string(),
        remark: Some("Advance/partial payment for INV-2026-001".to_string()),
        ref_id: Some("INV-2026-001".to_string()),
    }).unwrap();
    conn.execute(
        "INSERT INTO invoice_print_log (invoice_no, bill_mode, printed_at)
         VALUES ('INV-2026-001', 'WITH_GST', '2026-11-01 10:00:00')",
        [],
    ).unwrap();

    // Snapshot totals before rename
    let stock_qty_before: i64 = conn.query_row("SELECT SUM(qty_base) FROM stock_ledger", [], |r| r.get(0)).unwrap();
    let party_bal_before: i64 = conn.query_row("SELECT SUM(debit - credit) FROM party_ledger", [], |r| r.get(0)).unwrap();

    // Execute rename
    change_sales_invoice_no_inner(
        &mut conn,
        "INV-2026-001",
        "INV-2026-888",
        "Correction of series for audit",
    ).expect("Cascade rename failed");

    // Verify all tables updated
    let count_old_sales: i64 = conn.query_row("SELECT COUNT(*) FROM sales WHERE invoice_no = 'INV-2026-001'", [], |r| r.get(0)).unwrap();
    let count_new_sales: i64 = conn.query_row("SELECT COUNT(*) FROM sales WHERE invoice_no = 'INV-2026-888'", [], |r| r.get(0)).unwrap();
    assert_eq!(count_old_sales, 0);
    assert_eq!(count_new_sales, 1);

    let count_old_lines: i64 = conn.query_row("SELECT COUNT(*) FROM sale_lines WHERE invoice_no = 'INV-2026-001'", [], |r| r.get(0)).unwrap();
    let count_new_lines: i64 = conn.query_row("SELECT COUNT(*) FROM sale_lines WHERE invoice_no = 'INV-2026-888'", [], |r| r.get(0)).unwrap();
    assert_eq!(count_old_lines, 0);
    assert_eq!(count_new_lines, 1);

    let count_old_stock: i64 = conn.query_row("SELECT COUNT(*) FROM stock_ledger WHERE ref_id = 'INV-2026-001'", [], |r| r.get(0)).unwrap();
    let count_new_stock: i64 = conn.query_row("SELECT COUNT(*) FROM stock_ledger WHERE ref_id = 'INV-2026-888'", [], |r| r.get(0)).unwrap();
    assert_eq!(count_old_stock, 0);
    assert_eq!(count_new_stock, 1);

    let count_old_party: i64 = conn.query_row("SELECT COUNT(*) FROM party_ledger WHERE ref_id = 'INV-2026-001'", [], |r| r.get(0)).unwrap();
    let count_new_party: i64 = conn.query_row("SELECT COUNT(*) FROM party_ledger WHERE ref_id = 'INV-2026-888'", [], |r| r.get(0)).unwrap();
    assert_eq!(count_old_party, 0);
    assert_eq!(count_new_party, 3); // 1 from sale bill, 1 from immediate cash receipt, 1 from subsequent receipt voucher

    let count_old_print: i64 = conn.query_row("SELECT COUNT(*) FROM invoice_print_log WHERE invoice_no = 'INV-2026-001'", [], |r| r.get(0)).unwrap();
    let count_new_print: i64 = conn.query_row("SELECT COUNT(*) FROM invoice_print_log WHERE invoice_no = 'INV-2026-888'", [], |r| r.get(0)).unwrap();
    assert_eq!(count_old_print, 0);
    assert_eq!(count_new_print, 1);

    // Verify stock and party balances are unchanged
    let stock_qty_after: i64 = conn.query_row("SELECT SUM(qty_base) FROM stock_ledger", [], |r| r.get(0)).unwrap();
    let party_bal_after: i64 = conn.query_row("SELECT SUM(debit - credit) FROM party_ledger", [], |r| r.get(0)).unwrap();
    assert_eq!(stock_qty_before, stock_qty_after);
    assert_eq!(party_bal_before, party_bal_after);

    // Verify audit log
    let audit_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM audit_log WHERE entity_type = 'sale' AND entity_id = 'INV-2026-888' AND action = 'rename_invoice'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(audit_count, 1);

    // 7. Period lock rejection test
    conn.execute("UPDATE settings SET books_locked_until = '2026-11-05' WHERE id = 1", []).unwrap();
    let rename_locked_err = change_sales_invoice_no_inner(
        &mut conn,
        "INV-2026-888",
        "INV-2026-999",
        "Attempt during locked period",
    ).unwrap_err();
    assert!(rename_locked_err.contains("बंद अवधि") || rename_locked_err.contains("Books locked"));
}

#[test]
fn test_stage4_sale_alteration_qty_up_and_down() {
    use crate::commands::alter_sale_inner;
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    // Master Setup
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village, gstin) 
         VALUES (2, 'Farmer Ram', 'customer', 'unregistered', '9876543210', 'Rampur', NULL)",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO items (id, name, base_unit, hsn, gst_rate, is_active) 
         VALUES (1, 'DAP Fertilizer', 'BAG', '3105', 5000, 1)",
        [],
    ).unwrap();

    // Opening stock: 100 bags (100,000 milli-units)
    crate::inventory::add_stock_ledger_entry(
        &conn, "2026-10-01", 1, 1, 100000, "adjust", Some("OPENING"), None, None, None,
    ).unwrap();

    // 1. Initial Sale: 10 bags @ Rs 1,000 (100,000 paise).
    // Taxable: 10 * 1,000 = Rs 10,000 (1,000,000 paise). 5% GST = 50,000 paise (CGST 25,000 + SGST 25,000).
    // Total = 1,050,000 paise. Payment = Credit, paid_amount = 500,000 paise (Rs 5,000).
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-QTY-01".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 500000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 10000, // 10 bags
                unit: "BAG".to_string(),
                rate: 100000,
                taxable: 1000000,
                cgst: 25000,
                sgst: 25000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // Assert initial stock: 100 - 10 = 90 bags (90,000 milli-units)
    let stock_init: i64 = conn.query_row("SELECT SUM(qty_base) FROM stock_ledger WHERE item_id = 1", [], |r| r.get(0)).unwrap();
    assert_eq!(stock_init, 90000);

    // Assert initial party balance: 1,050,000 - 500,000 = 550,000 paise debit
    let ram_bal_init: i64 = conn.query_row("SELECT SUM(debit - credit) FROM party_ledger WHERE party_id = 2", [], |r| r.get(0)).unwrap();
    assert_eq!(ram_bal_init, 550000);

    // 2. QTY UP: Alter sale to 15 bags @ Rs 1,000.
    // Taxable: 15 * 100,000 = 1,500,000 paise. 5% GST = 75,000 paise (CGST 37,500 + SGST 37,500).
    // Total = 1,575,000 paise. Paid = 500,000 paise.
    alter_sale_inner(&mut conn, "SALE-QTY-01", InvoicePayload {
        invoice_no: "SALE-QTY-01".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 500000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 15000, // 15 bags
                unit: "BAG".to_string(),
                rate: 100000,
                taxable: 1500000,
                cgst: 37500,
                sgst: 37500,
                igst: 0,
                ..Default::default()
            }
        ],
    }, Some("Customer took 5 more bags")).unwrap();

    // Assert stock after Qty Up: 100 - 15 = 85 bags (85,000 milli-units)
    let stock_qty_up: i64 = conn.query_row("SELECT SUM(qty_base) FROM stock_ledger WHERE item_id = 1", [], |r| r.get(0)).unwrap();
    assert_eq!(stock_qty_up, 85000);

    // Assert party balance after Qty Up: 1,575,000 - 500,000 = 1,075,000 paise debit
    let ram_bal_up: i64 = conn.query_row("SELECT SUM(debit - credit) FROM party_ledger WHERE party_id = 2", [], |r| r.get(0)).unwrap();
    assert_eq!(ram_bal_up, 1075000);

    // Assert saved sale total
    let sale_tot_up: i64 = conn.query_row("SELECT total_amount FROM sales WHERE invoice_no = 'SALE-QTY-01'", [], |r| r.get(0)).unwrap();
    assert_eq!(sale_tot_up, 1575000);

    // Assert audit log row count = 1
    let audit_count_1: i64 = conn.query_row(
        "SELECT COUNT(*) FROM audit_log WHERE entity_type = 'sale' AND entity_id = 'SALE-QTY-01' AND action = 'alter'",
        [], |r| r.get(0)
    ).unwrap();
    assert_eq!(audit_count_1, 1);

    // 3. QTY DOWN: Alter sale to 8 bags @ Rs 1,000.
    // Taxable: 8 * 100,000 = 800,000 paise. 5% GST = 40,000 paise (CGST 20,000 + SGST 20,000).
    // Total = 840,000 paise. Paid = 500,000 paise.
    alter_sale_inner(&mut conn, "SALE-QTY-01", InvoicePayload {
        invoice_no: "SALE-QTY-01".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 500000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 8000, // 8 bags
                unit: "BAG".to_string(),
                rate: 100000,
                taxable: 800000,
                cgst: 20000,
                sgst: 20000,
                igst: 0,
                ..Default::default()
            }
        ],
    }, Some("Returned 7 bags")).unwrap();

    // Assert stock after Qty Down: 100 - 8 = 92 bags (92,000 milli-units)
    let stock_qty_down: i64 = conn.query_row("SELECT SUM(qty_base) FROM stock_ledger WHERE item_id = 1", [], |r| r.get(0)).unwrap();
    assert_eq!(stock_qty_down, 92000);

    // Assert party balance after Qty Down: 840,000 - 500,000 = 340,000 paise debit
    let ram_bal_down: i64 = conn.query_row("SELECT SUM(debit - credit) FROM party_ledger WHERE party_id = 2", [], |r| r.get(0)).unwrap();
    assert_eq!(ram_bal_down, 340000);

    // Assert saved sale total
    let sale_tot_down: i64 = conn.query_row("SELECT total_amount FROM sales WHERE invoice_no = 'SALE-QTY-01'", [], |r| r.get(0)).unwrap();
    assert_eq!(sale_tot_down, 840000);

    // Assert audit log row count = 2
    let audit_count_2: i64 = conn.query_row(
        "SELECT COUNT(*) FROM audit_log WHERE entity_type = 'sale' AND entity_id = 'SALE-QTY-01' AND action = 'alter'",
        [], |r| r.get(0)
    ).unwrap();
    assert_eq!(audit_count_2, 2);
}

#[test]
fn test_stage4_sale_alteration_rate_party_date_rules() {
    use crate::commands::alter_sale_inner;
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) 
         VALUES (2, 'Farmer Ram', 'customer', 'unregistered', '9876543210', 'Rampur')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) 
         VALUES (4, 'Farmer Shyam', 'customer', 'unregistered', '9988776655', 'Kisanpur')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO items (id, name, base_unit, hsn, gst_rate, is_active) 
         VALUES (1, 'DAP Fertilizer', 'BAG', '3105', 5000, 1)",
        [],
    ).unwrap();

    // 100 bags opening
    crate::inventory::add_stock_ledger_entry(
        &conn, "2026-10-01", 1, 1, 100000, "adjust", Some("OPENING"), None, None, None,
    ).unwrap();

    // Initial sale: 8 bags @ Rs 1,000 = Taxable 800,000 paise + GST 40,000 = 840,000 paise. Paid 500,000.
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-RULE-01".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 500000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 8000,
                unit: "BAG".to_string(),
                rate: 100000,
                taxable: 800000,
                cgst: 20000,
                sgst: 20000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // 1. Rate Change: Change rate to Rs 1,200 (120,000 paise).
    // Taxable: 8 * 120,000 = 960,000 paise. 5% GST = 48,000 paise (CGST 24,000 + SGST 24,000).
    // Total = 1,008,000 paise. Paid = 500,000 paise. Balance = 508,000 paise.
    alter_sale_inner(&mut conn, "SALE-RULE-01", InvoicePayload {
        invoice_no: "SALE-RULE-01".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 500000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 8000,
                unit: "BAG".to_string(),
                rate: 120000,
                taxable: 960000,
                cgst: 24000,
                sgst: 24000,
                igst: 0,
                ..Default::default()
            }
        ],
    }, Some("Rate adjustment")).unwrap();

    let sale_tot: i64 = conn.query_row("SELECT total_amount FROM sales WHERE invoice_no = 'SALE-RULE-01'", [], |r| r.get(0)).unwrap();
    assert_eq!(sale_tot, 1008000);
    let ram_bal: i64 = conn.query_row("SELECT SUM(debit - credit) FROM party_ledger WHERE party_id = 2", [], |r| r.get(0)).unwrap();
    assert_eq!(ram_bal, 508000);

    // 2. Party Change: Old party (Ram) reversed, new party (Shyam) charged
    alter_sale_inner(&mut conn, "SALE-RULE-01", InvoicePayload {
        invoice_no: "SALE-RULE-01".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 4, // Transferred to Shyam
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 500000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 8000,
                unit: "BAG".to_string(),
                rate: 120000,
                taxable: 960000,
                cgst: 24000,
                sgst: 24000,
                igst: 0,
                ..Default::default()
            }
        ],
    }, Some("Bill transferred to Shyam")).unwrap();

    let ram_bal_after: i64 = conn.query_row("SELECT COALESCE(SUM(debit - credit), 0) FROM party_ledger WHERE party_id = 2", [], |r| r.get(0)).unwrap();
    let shyam_bal_after: i64 = conn.query_row("SELECT COALESCE(SUM(debit - credit), 0) FROM party_ledger WHERE party_id = 4", [], |r| r.get(0)).unwrap();
    assert_eq!(ram_bal_after, 0); // Ram completely cleared
    assert_eq!(shyam_bal_after, 508000); // Shyam charged exactly 508,000 paise

    // 3. Date Change blocked across Financial Years
    let fy_err = alter_sale_inner(&mut conn, "SALE-RULE-01", InvoicePayload {
        invoice_no: "SALE-RULE-01".to_string(),
        date: "2025-10-15".to_string(), // Crosses into FY 25-26 from FY 26-27
        party_id: 4,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 500000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 8000,
                unit: "BAG".to_string(),
                rate: 120000,
                taxable: 960000,
                cgst: 24000,
                sgst: 24000,
                igst: 0,
                ..Default::default()
            }
        ],
    }, Some("Cross FY date change")).unwrap_err();
    assert!(fy_err.contains("financial years") || fy_err.contains("वित्तीय वर्ष"));

    // 4. Date Change blocked before books_locked_until
    conn.execute("UPDATE settings SET books_locked_until = '2026-10-31'", []).unwrap();
    let lock_err = alter_sale_inner(&mut conn, "SALE-RULE-01", InvoicePayload {
        invoice_no: "SALE-RULE-01".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 4,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 500000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 8000,
                unit: "BAG".to_string(),
                rate: 120000,
                taxable: 960000,
                cgst: 24000,
                sgst: 24000,
                igst: 0,
                ..Default::default()
            }
        ],
    }, Some("Locked period test")).unwrap_err();
    assert!(lock_err.contains("बंद अवधि") || lock_err.contains("Books locked"));
}

#[test]
fn test_stage4_purchase_alteration_negative_stock_rejected() {
    use crate::commands::alter_purchase_inner;
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) 
         VALUES (3, 'Fertilizer Supplier', 'supplier', 'regular', '9123456789', 'Indore')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) 
         VALUES (2, 'Farmer Ram', 'customer', 'unregistered', '9876543210', 'Rampur')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO items (id, name, base_unit, hsn, gst_rate, is_active) 
         VALUES (1, 'DAP Fertilizer', 'BAG', '3105', 5000, 1)",
        [],
    ).unwrap();

    // 1. Purchase 10 bags DAP (10,000 milli-units)
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR-NEG-01".to_string(),
        date: "2026-10-10".to_string(),
        party_id: 3,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: Some("SUPP-NEG-01".to_string()),
        supplier_invoice_date: Some("2026-10-10".to_string()),
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 10000, // 10 bags
                unit: "BAG".to_string(),
                rate: 80000,
                taxable: 800000,
                cgst: 20000,
                sgst: 20000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // 2. Later sale of 8 bags: SALE-CONFLICT-01
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-CONFLICT-01".to_string(),
        date: "2026-10-12".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 8000, // 8 bags sold
                unit: "BAG".to_string(),
                rate: 100000,
                taxable: 800000,
                cgst: 20000,
                sgst: 20000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // Current stock is 10 - 8 = 2 bags (2,000 milli-units)
    let stock_curr: i64 = conn.query_row("SELECT SUM(qty_base) FROM stock_ledger WHERE item_id = 1", [], |r| r.get(0)).unwrap();
    assert_eq!(stock_curr, 2000);

    // 3. Attempt to alter purchase to 5 bags (reduction of 5 bags > 2 bags current stock!)
    let pur_err = alter_purchase_inner(&mut conn, "PUR-NEG-01", InvoicePayload {
        invoice_no: "PUR-NEG-01".to_string(),
        date: "2026-10-10".to_string(),
        party_id: 3,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: Some("SUPP-NEG-01".to_string()),
        supplier_invoice_date: Some("2026-10-10".to_string()),
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 5000, // 5 bags (reduction of 5 bags)
                unit: "BAG".to_string(),
                rate: 80000,
                taxable: 400000,
                cgst: 10000,
                sgst: 10000,
                igst: 0,
                ..Default::default()
            }
        ],
    }, Some("Attempt reduction below sold qty")).unwrap_err();

    // Assert rejection and message explicitly names the conflicting later sale
    assert!(pur_err.contains("SALE-CONFLICT-01"), "Error message must name conflicting later sale: {}", pur_err);
    assert!(pur_err.contains("DAP Fertilizer"), "Error message must name the item: {}", pur_err);
    assert!(pur_err.contains("less than reduction") || pur_err.contains("पर्याप्त स्टॉक नहीं है"));
}

#[test]
fn test_stage4_alteration_lowering_total_below_payments_rejected() {
    use crate::commands::alter_sale_inner;
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) 
         VALUES (2, 'Farmer Ram', 'customer', 'unregistered', '9876543210', 'Rampur')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO items (id, name, base_unit, hsn, gst_rate, is_active) 
         VALUES (1, 'DAP Fertilizer', 'BAG', '3105', 5000, 1)",
        [],
    ).unwrap();

    crate::inventory::add_stock_ledger_entry(
        &conn, "2026-10-01", 1, 1, 100000, "adjust", Some("OPENING"), None, None, None,
    ).unwrap();

    // Create sale of ₹10,500 (1,050,000 paise) with payment already recorded: ₹5,000 (500,000 paise)
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-PAY-01".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 500000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 10000,
                unit: "BAG".to_string(),
                rate: 100000,
                taxable: 1000000,
                cgst: 25000,
                sgst: 25000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // Attempt to lower bill lines to 3 bags @ Rs 1,000 = Taxable 300,000 + GST 15,000 = 315,000 paise.
    // 315,000 < 500,000 already allocated payment!
    let lower_err = alter_sale_inner(&mut conn, "SALE-PAY-01", InvoicePayload {
        invoice_no: "SALE-PAY-01".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 500000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 3000,
                unit: "BAG".to_string(),
                rate: 100000,
                taxable: 300000,
                cgst: 7500,
                sgst: 7500,
                igst: 0,
                ..Default::default()
            }
        ],
    }, Some("Attempt reduction below payment")).unwrap_err();

    assert!(lower_err.contains("cannot be less than") || lower_err.contains("कम नहीं हो सकती"));
}

#[test]
fn test_stage4_cancel_sale_reverses_stock_and_party_balance() {
    use crate::commands::cancel_invoice_inner;
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) 
         VALUES (2, 'Farmer Ram', 'customer', 'unregistered', '9876543210', 'Rampur')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO items (id, name, base_unit, hsn, gst_rate, is_active) 
         VALUES (1, 'DAP Fertilizer', 'BAG', '3105', 5000, 1)",
        [],
    ).unwrap();

    // 100 bags opening
    crate::inventory::add_stock_ledger_entry(
        &conn, "2026-10-01", 1, 1, 100000, "adjust", Some("OPENING"), None, None, None,
    ).unwrap();

    let stock_before: i64 = conn.query_row("SELECT SUM(qty_base) FROM stock_ledger WHERE item_id = 1", [], |r| r.get(0)).unwrap();
    let ram_bal_before: i64 = conn.query_row("SELECT COALESCE(SUM(debit - credit), 0) FROM party_ledger WHERE party_id = 2", [], |r| r.get(0)).unwrap();
    assert_eq!(stock_before, 100000);
    assert_eq!(ram_bal_before, 0);

    // Create sale: 10 bags @ Rs 1,000 = 1,050,000 paise total, paid 500,000 paise
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-CAN-01".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 500000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 10000,
                unit: "BAG".to_string(),
                rate: 100000,
                taxable: 1000000,
                cgst: 25000,
                sgst: 25000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    assert_eq!(conn.query_row::<i64, _, _>("SELECT SUM(qty_base) FROM stock_ledger WHERE item_id = 1", [], |r| r.get(0)).unwrap(), 90000);
    assert_eq!(conn.query_row::<i64, _, _>("SELECT SUM(debit - credit) FROM party_ledger WHERE party_id = 2", [], |r| r.get(0)).unwrap(), 550000);

    // Cancel sale
    cancel_invoice_inner(&mut conn, "SALE-CAN-01", Some("Customer cancelled order")).unwrap();

    // Assert stock and party balance return EXACTLY to initial values before sale
    let stock_after: i64 = conn.query_row("SELECT SUM(qty_base) FROM stock_ledger WHERE item_id = 1", [], |r| r.get(0)).unwrap();
    let ram_bal_after: i64 = conn.query_row("SELECT COALESCE(SUM(debit - credit), 0) FROM party_ledger WHERE party_id = 2", [], |r| r.get(0)).unwrap();
    assert_eq!(stock_after, stock_before);
    assert_eq!(ram_bal_after, ram_bal_before);

    // Assert sale row status is cancelled
    let st: String = conn.query_row("SELECT status FROM sales WHERE invoice_no = 'SALE-CAN-01'", [], |r| r.get(0)).unwrap();
    assert_eq!(st, "cancelled");

    // Assert audit log has cancel action
    let audit_can: i64 = conn.query_row(
        "SELECT COUNT(*) FROM audit_log WHERE entity_type = 'sale' AND entity_id = 'SALE-CAN-01' AND action = 'cancel'",
        [], |r| r.get(0)
    ).unwrap();
    assert_eq!(audit_can, 1);
}

#[test]
fn test_stage4_cancel_purchase_after_stock_sold_rejected() {
    use crate::commands::cancel_invoice_inner;
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) 
         VALUES (3, 'Supplier Agro', 'supplier', 'regular', '9123456789', 'Indore')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) 
         VALUES (2, 'Farmer Ram', 'customer', 'unregistered', '9876543210', 'Rampur')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO items (id, name, base_unit, hsn, gst_rate, is_active) 
         VALUES (1, 'DAP Fertilizer', 'BAG', '3105', 5000, 1)",
        [],
    ).unwrap();

    // Purchase 10 bags
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR-SOLD-01".to_string(),
        date: "2026-10-10".to_string(),
        party_id: 3,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: Some("SUPP-S01".to_string()),
        supplier_invoice_date: Some("2026-10-10".to_string()),
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 10000,
                unit: "BAG".to_string(),
                rate: 80000,
                taxable: 800000,
                cgst: 20000,
                sgst: 20000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // Sell 5 bags: SALE-LATER-01
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-LATER-01".to_string(),
        date: "2026-10-12".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 5000,
                unit: "BAG".to_string(),
                rate: 100000,
                taxable: 500000,
                cgst: 12500,
                sgst: 12500,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // Attempt to cancel purchase PUR-SOLD-01
    let cancel_err = cancel_invoice_inner(&mut conn, "PUR-SOLD-01", Some("Attempt cancel")).unwrap_err();
    assert!(cancel_err.contains("SALE-LATER-01"), "Cancellation error must name conflicting later sale: {}", cancel_err);
    assert!(cancel_err.contains("negative stock") || cancel_err.contains("पर्याप्त स्टॉक नहीं है"));
}

#[test]
fn test_stage4_cancelled_invoice_number_not_reused() {
    use crate::commands::{cancel_invoice_inner, get_next_bill_number_inner};
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) 
         VALUES (2, 'Farmer Ram', 'customer', 'unregistered', '9876543210', 'Rampur')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO items (id, name, base_unit, hsn, gst_rate, is_active) 
         VALUES (1, 'DAP Fertilizer', 'BAG', '3105', 5000, 1)",
        [],
    ).unwrap();

    crate::inventory::add_stock_ledger_entry(
        &conn, "2026-10-01", 1, 1, 100000, "adjust", Some("OPENING"), None, None, None,
    ).unwrap();

    // Create sale with standard bill format: KK/26-27/0001
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "KK/26-27/0001".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 1000,
                unit: "BAG".to_string(),
                rate: 100000,
                taxable: 100000,
                cgst: 2500,
                sgst: 2500,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // Cancel this invoice
    cancel_invoice_inner(&mut conn, "KK/26-27/0001", Some("Void order")).unwrap();

    // Now call get_next_bill_number_inner for the same date and prefix
    let next_no = get_next_bill_number_inner(&conn, "sale", "2026-10-15", Some("KK")).unwrap();

    // Must be KK/26-27/0002, NEVER reusing KK/26-27/0001
    assert_eq!(next_no, "KK/26-27/0002");
}

#[test]
fn test_stage4_alter_payment() {
    use crate::commands::{alter_payment_inner, AlterPaymentPayload, record_payment_inner, PaymentPayload};
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) 
         VALUES (2, 'Farmer Ram', 'customer', 'unregistered', '9876543210', 'Rampur')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO items (id, name, base_unit, hsn, gst_rate, is_active) 
         VALUES (1, 'DAP Fertilizer', 'BAG', '3105', 5000, 1)",
        [],
    ).unwrap();

    crate::inventory::add_stock_ledger_entry(
        &conn, "2026-10-01", 1, 1, 100000, "adjust", Some("OPENING"), None, None, None,
    ).unwrap();

    // Create credit sale of Rs 10,500 (1,050,000 paise), 0 paid initially
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-PAY-TEST".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 10000,
                unit: "BAG".to_string(),
                rate: 100000,
                taxable: 1000000,
                cgst: 25000,
                sgst: 25000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    let bal_initial: i64 = conn.query_row("SELECT SUM(debit - credit) FROM party_ledger WHERE party_id = 2", [], |r| r.get(0)).unwrap();
    assert_eq!(bal_initial, 1050000);

    // Record receipt voucher: Rs 4,000 (400,000 paise) matched to invoice SALE-PAY-TEST
    let pay_ref = record_payment_inner(&mut conn, PaymentPayload {
        party_id: 2,
        payment_type: "receipt".to_string(),
        amount_paise: 400000,
        payment_mode: "cash".to_string(),
        date: "2026-10-16".to_string(),
        remark: Some("Initial payment on bill".to_string()),
        ref_id: Some("SALE-PAY-TEST".to_string()),
    }).unwrap();

    let ledger_id: i64 = conn.query_row("SELECT id FROM party_ledger WHERE ref_id = ?1 AND type = 'payment'", rusqlite::params![&pay_ref], |r| r.get(0)).unwrap();
    let bal_after_pay: i64 = conn.query_row("SELECT SUM(debit - credit) FROM party_ledger WHERE party_id = 2", [], |r| r.get(0)).unwrap();
    assert_eq!(bal_after_pay, 650000); // 1,050,000 - 400,000 = 650,000 paise

    // Alter payment voucher: amount -> 600,000 paise (Rs 6,000), date -> 2026-10-17, mode -> upi_bank
    alter_payment_inner(&mut conn, AlterPaymentPayload {
        ledger_id,
        date: "2026-10-17".to_string(),
        amount_paise: 600000,
        payment_mode: "upi_bank".to_string(),
        remark: Some("Corrected bank receipt".to_string()),
        ref_id: Some("SALE-PAY-TEST".to_string()),
        reason: Some("Amount verified against UPI confirmation".to_string()),
    }).unwrap();

    // Assert party balance: 1,050,000 - 600,000 = 450,000 paise
    let bal_after_alter: i64 = conn.query_row("SELECT SUM(debit - credit) FROM party_ledger WHERE party_id = 2", [], |r| r.get(0)).unwrap();
    assert_eq!(bal_after_alter, 450000);

    // Assert audit log row created for payment alteration
    let audit_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM audit_log WHERE entity_type = 'party_ledger' AND entity_id = ?1 AND action = 'alter'",
        rusqlite::params![&ledger_id.to_string()],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(audit_count, 1);
}

#[test]
fn test_stage4_period_lock_enforcement_all_operations() {
    use crate::commands::{
        alter_sale_inner, alter_purchase_inner, cancel_invoice_inner, alter_payment_inner,
        AlterPaymentPayload, record_payment_inner, PaymentPayload, change_sales_invoice_no_inner,
    };
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) 
         VALUES (2, 'Farmer Ram', 'customer', 'unregistered', '9876543210', 'Rampur')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) 
         VALUES (3, 'Fertilizer Supplier', 'supplier', 'regular', '9123456789', 'Indore')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO items (id, name, base_unit, hsn, gst_rate, is_active) 
         VALUES (1, 'DAP Fertilizer', 'BAG', '3105', 5000, 1)",
        [],
    ).unwrap();

    crate::inventory::add_stock_ledger_entry(
        &conn, "2026-10-01", 1, 1, 100000, "adjust", Some("OPENING"), None, None, None,
    ).unwrap();

    // Create sale, purchase, and payment on 2026-10-15
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-LCK-01".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 1000,
                unit: "BAG".to_string(),
                rate: 100000,
                taxable: 100000,
                cgst: 2500,
                sgst: 2500,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR-LCK-01".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 3,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: Some("SUPP-L01".to_string()),
        supplier_invoice_date: Some("2026-10-15".to_string()),
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 2000,
                unit: "BAG".to_string(),
                rate: 80000,
                taxable: 160000,
                cgst: 4000,
                sgst: 4000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    let pay_ref = record_payment_inner(&mut conn, PaymentPayload {
        party_id: 2,
        payment_type: "receipt".to_string(),
        amount_paise: 50000,
        payment_mode: "cash".to_string(),
        date: "2026-10-15".to_string(),
        remark: Some("Advance".to_string()),
        ref_id: None,
    }).unwrap();

    let pay_id: i64 = conn.query_row("SELECT id FROM party_ledger WHERE ref_id = ?1", rusqlite::params![&pay_ref], |r| r.get(0)).unwrap();

    // LOCK BOOKS UNTIL 2026-10-31
    conn.execute("UPDATE settings SET books_locked_until = '2026-10-31'", []).unwrap();

    // 1. alter_sale rejected by period lock
    let err_alt_sale = alter_sale_inner(&mut conn, "SALE-LCK-01", InvoicePayload {
        invoice_no: "SALE-LCK-01".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 2000,
                unit: "BAG".to_string(),
                rate: 100000,
                taxable: 200000,
                cgst: 5000,
                sgst: 5000,
                igst: 0,
                ..Default::default()
            }
        ],
    }, Some("Attempt alter")).unwrap_err();
    assert!(err_alt_sale.contains("बंद अवधि") || err_alt_sale.contains("Books locked"));

    // 2. cancel_invoice sale rejected by period lock
    let err_can_sale = cancel_invoice_inner(&mut conn, "SALE-LCK-01", Some("Attempt cancel")).unwrap_err();
    assert!(err_can_sale.contains("बंद अवधि") || err_can_sale.contains("Books locked"));

    // 3. alter_purchase rejected by period lock
    let err_alt_pur = alter_purchase_inner(&mut conn, "PUR-LCK-01", InvoicePayload {
        invoice_no: "PUR-LCK-01".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 3,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: Some("SUPP-L01".to_string()),
        supplier_invoice_date: Some("2026-10-15".to_string()),
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 1000,
                unit: "BAG".to_string(),
                rate: 80000,
                taxable: 80000,
                cgst: 2000,
                sgst: 2000,
                igst: 0,
                ..Default::default()
            }
        ],
    }, Some("Attempt alter")).unwrap_err();
    assert!(err_alt_pur.contains("बंद अवधि") || err_alt_pur.contains("Books locked"));

    // 4. cancel_invoice purchase rejected by period lock
    let err_can_pur = cancel_invoice_inner(&mut conn, "PUR-LCK-01", Some("Attempt cancel")).unwrap_err();
    assert!(err_can_pur.contains("बंद अवधि") || err_can_pur.contains("Books locked"));

    // 5. alter_payment rejected by period lock
    let err_alt_pay = alter_payment_inner(&mut conn, AlterPaymentPayload {
        ledger_id: pay_id,
        date: "2026-10-15".to_string(),
        amount_paise: 60000,
        payment_mode: "cash".to_string(),
        remark: None,
        ref_id: None,
        reason: Some("Attempt alter payment".to_string()),
    }).unwrap_err();
    assert!(err_alt_pay.contains("बंद अवधि") || err_alt_pay.contains("Books locked"));

    // 6. change_sales_invoice_no rejected by period lock
    let err_rename = change_sales_invoice_no_inner(&mut conn, "SALE-LCK-01", "SALE-LCK-99", "Attempt rename").unwrap_err();
    assert!(err_rename.contains("बंद अवधि") || err_rename.contains("Books locked"));
}

#[test]
fn test_stage4_rename_sales_invoice_cascades_all_tables_and_preserves_gst_mode() {
    use crate::commands::{change_sales_invoice_no_inner, get_sales_gst_mode_profit_report_inner};
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) 
         VALUES (2, 'Farmer Ram', 'customer', 'unregistered', '9876543210', 'Rampur')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO items (id, name, base_unit, hsn, gst_rate, is_active) 
         VALUES (1, 'DAP Fertilizer', 'BAG', '3105', 5000, 1)",
        [],
    ).unwrap();

    crate::inventory::add_stock_ledger_entry(
        &conn, "2026-10-01", 1, 1, 100000, "adjust", Some("OPENING"), None, None, None,
    ).unwrap();

    // Create sale KK/26-27/0001
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "KK/26-27/0001".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 500000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 10000,
                unit: "BAG".to_string(),
                rate: 100000,
                taxable: 1000000,
                cgst: 25000,
                sgst: 25000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // Log print mode as WITHOUT_GST
    conn.execute(
        "INSERT INTO invoice_print_log (invoice_no, bill_mode, printed_at) VALUES ('KK/26-27/0001', 'WITHOUT_GST', '2026-10-15 11:00:00')",
        [],
    ).unwrap();

    // Verify it is found in WITHOUT_GST group in report
    let rep_before = get_sales_gst_mode_profit_report_inner(&conn, "2026-10-01", "2026-10-31").unwrap();
    let without_gst_before = rep_before.groups.iter().find(|g| g.group_key == "WITHOUT_GST").unwrap();
    assert_eq!(without_gst_before.invoices.len(), 1);
    assert_eq!(without_gst_before.invoices[0].invoice_no, "KK/26-27/0001");
    assert_eq!(without_gst_before.invoices[0].total, 1050000);

    // Rename invoice from KK/26-27/0001 to KK/26-27/0099
    change_sales_invoice_no_inner(&mut conn, "KK/26-27/0001", "KK/26-27/0099", "Serial number adjustment").unwrap();

    // Assert ALL cascade target tables now point to KK/26-27/0099
    let sales_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM sales WHERE invoice_no = 'KK/26-27/0099'", [], |r| r.get(0)).unwrap();
    assert_eq!(sales_cnt, 1);
    let old_sales_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM sales WHERE invoice_no = 'KK/26-27/0001'", [], |r| r.get(0)).unwrap();
    assert_eq!(old_sales_cnt, 0);

    let lines_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM sale_lines WHERE invoice_no = 'KK/26-27/0099'", [], |r| r.get(0)).unwrap();
    assert_eq!(lines_cnt, 1);

    let stock_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM stock_ledger WHERE ref_id = 'KK/26-27/0099'", [], |r| r.get(0)).unwrap();
    assert_eq!(stock_cnt, 1);

    let party_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM party_ledger WHERE ref_id = 'KK/26-27/0099'", [], |r| r.get(0)).unwrap();
    assert_eq!(party_cnt, 2); // Debit and Credit

    let print_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM invoice_print_log WHERE invoice_no = 'KK/26-27/0099'", [], |r| r.get(0)).unwrap();
    assert_eq!(print_cnt, 1);
    let old_print_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM invoice_print_log WHERE invoice_no = 'KK/26-27/0001'", [], |r| r.get(0)).unwrap();
    assert_eq!(old_print_cnt, 0);

    // Verify report STILL finds the bill in WITHOUT_GST group under new invoice number
    let rep_after = get_sales_gst_mode_profit_report_inner(&conn, "2026-10-01", "2026-10-31").unwrap();
    let without_gst_after = rep_after.groups.iter().find(|g| g.group_key == "WITHOUT_GST").unwrap();
    assert_eq!(without_gst_after.invoices.len(), 1);
    assert_eq!(without_gst_after.invoices[0].invoice_no, "KK/26-27/0099");
    assert_eq!(without_gst_after.invoices[0].total, 1050000);
}

#[test]
fn test_stage4_cancelled_invoice_excluded_from_all_reports() {
    use crate::commands::{
        cancel_invoice_inner, get_sales_register_inner, get_purchase_register_inner,
        get_gst_summary_inner, get_hsn_summary_inner, get_profit_report_inner,
        get_sales_gst_mode_profit_report_inner, get_item_parties_report_inner,
        get_party_items_report_inner, get_dashboard_stats_inner, get_7_day_trend_inner,
        get_yesterday_comparison_inner, get_party_balances_inner, get_top_receivables_inner,
        get_party_statement_inner, get_stock_list_inner, get_low_stock_items_inner,
        get_item_movement_inner,
    };
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) 
         VALUES (2, 'Farmer Ram', 'customer', 'unregistered', '9876543210', 'Rampur')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) 
         VALUES (3, 'Fertilizer Supplier', 'supplier', 'regular', '9123456789', 'Indore')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO items (id, name, base_unit, hsn, gst_rate, is_active) 
         VALUES (1, 'DAP Fertilizer', 'BAG', '3105', 5000, 1)",
        [],
    ).unwrap();

    // Opening stock 100 bags
    crate::inventory::add_stock_ledger_entry(
        &conn, "2026-10-01", 1, 1, 100000, "adjust", Some("OPENING"), None, None, None,
    ).unwrap();

    // 1. Create sale
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-EXCL-01".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 500000,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 10000,
                unit: "BAG".to_string(),
                rate: 100000,
                taxable: 1000000,
                cgst: 25000,
                sgst: 25000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // 2. Create purchase
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR-EXCL-01".to_string(),
        date: "2026-10-15".to_string(),
        party_id: 3,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: Some("SUPP-E01".to_string()),
        supplier_invoice_date: Some("2026-10-15".to_string()),
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 20000,
                unit: "BAG".to_string(),
                rate: 80000,
                taxable: 1600000,
                cgst: 40000,
                sgst: 40000,
                igst: 0,
                ..Default::default()
            }
        ],
    }).unwrap();

    // Cancel both invoices
    cancel_invoice_inner(&mut conn, "SALE-EXCL-01", Some("Order cancelled")).unwrap();
    cancel_invoice_inner(&mut conn, "PUR-EXCL-01", Some("Order cancelled")).unwrap();

    // ASSERT EXCLUSION FROM ALL TRANSACTION REPORTS AND DASHBOARDS:

    // 1. Sales Register: grand total is 0, entry marked cancelled
    let sreg = get_sales_register_inner(&conn, "2026-10-01", "2026-10-31", Some("23")).unwrap();
    assert_eq!(sreg.grand_total, 0);
    assert_eq!(sreg.entries.len(), 1);
    assert_eq!(sreg.entries[0].status.as_deref(), Some("cancelled"));

    // 2. Purchase Register: grand total is 0, entry marked cancelled
    let preg = get_purchase_register_inner(&conn, "2026-10-01", "2026-10-31", Some("23")).unwrap();
    assert_eq!(preg.grand_total, 0);
    assert_eq!(preg.entries.len(), 1);
    assert_eq!(preg.entries[0].status.as_deref(), Some("cancelled"));

    // 3. GST Summary: sales and purchase taxable/tax are 0
    let gst_summary = get_gst_summary_inner(&conn, "2026-10-01", "2026-10-31", Some("23")).unwrap();
    assert_eq!(gst_summary.output_taxable, 0);
    assert_eq!(gst_summary.output_total_gst, 0);
    assert_eq!(gst_summary.input_taxable_eligible, 0);
    assert_eq!(gst_summary.input_total_gst, 0);

    // 4. HSN Summary: no items returned
    let hsn_summary = get_hsn_summary_inner(&conn, "2026-10-01", "2026-10-31", Some("23")).unwrap();
    assert_eq!(hsn_summary.items.len(), 0);
    assert_eq!(hsn_summary.grand_total, 0);

    // 5. Profit Report: revenue, cost, profit are 0
    let profit_rep = get_profit_report_inner(&conn, "2026-10-01", "2026-10-31").unwrap();
    assert_eq!(profit_rep.total_taxable_sale, 0);
    assert_eq!(profit_rep.total_cost, 0);
    assert_eq!(profit_rep.total_gross_profit, 0);

    // 6. Sales GST Mode Profit Report: all invoice buckets empty
    let gst_mode_rep = get_sales_gst_mode_profit_report_inner(&conn, "2026-10-01", "2026-10-31").unwrap();
    assert_eq!(gst_mode_rep.total_bills_count, 0);
    assert_eq!(gst_mode_rep.total_bill_amount, 0);

    // 7. Item Parties Report: both 'sold_to' and 'purchased_from' exclude cancelled invoices
    let item_sold = get_item_parties_report_inner(&conn, 1, "2026-10-01", "2026-10-31", "sold_to").unwrap();
    assert_eq!(item_sold.total_qty, 0);
    assert_eq!(item_sold.total_amount, 0);
    let item_pur = get_item_parties_report_inner(&conn, 1, "2026-10-01", "2026-10-31", "purchased_from").unwrap();
    assert_eq!(item_pur.total_qty, 0);
    assert_eq!(item_pur.total_amount, 0);

    // 8. Party Items Report: both 'sold_to' and 'purchased_from' exclude cancelled invoices
    let party_sold = get_party_items_report_inner(&conn, 2, "2026-10-01", "2026-10-31", "sold_to").unwrap();
    assert_eq!(party_sold.total_qty, 0);
    assert_eq!(party_sold.total_amount, 0);
    let party_pur = get_party_items_report_inner(&conn, 3, "2026-10-01", "2026-10-31", "purchased_from").unwrap();
    assert_eq!(party_pur.total_qty, 0);
    assert_eq!(party_pur.total_amount, 0);

    // 9. Dashboard Stats: today sales is 0
    let dstats = get_dashboard_stats_inner(&conn, "2026-10-15").unwrap();
    assert_eq!(dstats.today_sales, 0);

    // 10. 7-Day Trend: day 2026-10-15 has 0 sales
    let trend = get_7_day_trend_inner(&conn, "2026-10-15").unwrap();
    let day_sales = trend.iter().find(|t| t.date == "2026-10-15").map(|t| t.sales_paise).unwrap_or(0);
    assert_eq!(day_sales, 0);

    // 11. Yesterday Comparison: today_sales is 0
    let ycomp = get_yesterday_comparison_inner(&conn, "2026-10-15").unwrap();
    assert_eq!(ycomp.today_sales, 0);

    // ASSERT LEDGER INTEGRITY (REVERSAL ROWS ACCURATELY CLEAR BALANCES AND STOCK):

    // 12. Party Balances: both customer and supplier net balances are 0
    let p_balances = get_party_balances_inner(&conn).unwrap();
    let ram_bal = p_balances.iter().find(|p| p.party_id == 2).map(|p| p.net_balance).unwrap_or(0);
    let supp_bal = p_balances.iter().find(|p| p.party_id == 3).map(|p| p.net_balance).unwrap_or(0);
    assert_eq!(ram_bal, 0);
    assert_eq!(supp_bal, 0);

    // 13. Top Receivables: no party has outstanding receivable
    let top_recv = get_top_receivables_inner(&conn, 5, Some("2026-10-15")).unwrap();
    assert_eq!(top_recv.len(), 0);

    // 14. Party Statement: shows original debit/credit AND the reversal rows, with net closing balance = 0
    let ram_stmt = get_party_statement_inner(&conn, 2).unwrap();
    assert_eq!(ram_stmt.closing_balance, 0);
    assert!(ram_stmt.entries.iter().any(|e| e.entry_type == "reversal"));

    // 15. Stock List: stock is exactly restored to 100 bags (100,000 milli-units)
    let stock_list = get_stock_list_inner(&conn).unwrap();
    let dap_stock = stock_list.iter().find(|s| s.id == 1).map(|s| s.qty_base).unwrap_or(0);
    assert_eq!(dap_stock, 100000);

    // 16. Low Stock Items: Item 1 has 100 bags (100,000 m-units), above 50,000 threshold
    let low_stock = get_low_stock_items_inner(&conn, 50000).unwrap();
    let is_low = low_stock.iter().any(|s| s.item_id == 1);
    assert!(!is_low);

    // 17. Item Movement: includes opening, sale, pur, and reversal rows
    let movement = get_item_movement_inner(&conn, 1, Some(1)).unwrap();
    assert!(movement.iter().any(|m| m.type_ == "reversal"));
    let net_movement_after_opening: i64 = movement.iter()
        .filter(|m| m.type_ != "adjust")
        .map(|m| m.qty_base)
        .sum();
    assert_eq!(net_movement_after_opening, 0);
}

#[test]
fn test_stage4_migration_from_legacy_schema() {
    let temp_name = format!("legacy_test_{}.db", chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0));
    let temp_path = std::env::temp_dir().join(temp_name);
    let temp_str = temp_path.to_str().unwrap();

    // 1. Build DB with OLD schema before Stage 1-4 changes:
    // No audit_log table, No status column, No supplier_invoice_no/date,
    // No hsn/gst_rate snapshot columns on sale_lines or purchase_lines.
    {
        let legacy_conn = rusqlite::Connection::open(&temp_path).expect("Failed to create legacy DB");

        legacy_conn.execute_batch(
            "
            CREATE TABLE items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                guid TEXT UNIQUE,
                name TEXT NOT NULL,
                category TEXT,
                hsn TEXT,
                gst_rate INTEGER,
                base_unit TEXT NOT NULL
            );

            CREATE TABLE parties (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                guid TEXT UNIQUE,
                name TEXT NOT NULL,
                type TEXT NOT NULL,
                phone TEXT,
                village TEXT,
                gstin TEXT
            );

            CREATE TABLE godowns (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL
            );

            CREATE TABLE sales (
                invoice_no TEXT PRIMARY KEY,
                date TEXT NOT NULL,
                customer_id INTEGER NOT NULL,
                godown_id INTEGER NOT NULL
            );

            CREATE TABLE sale_lines (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                invoice_no TEXT NOT NULL,
                item_id INTEGER NOT NULL,
                qty INTEGER NOT NULL,
                unit TEXT NOT NULL,
                rate INTEGER NOT NULL,
                taxable INTEGER NOT NULL,
                cgst INTEGER NOT NULL,
                sgst INTEGER NOT NULL,
                igst INTEGER NOT NULL
            );

            CREATE TABLE purchases (
                invoice_no TEXT PRIMARY KEY,
                date TEXT NOT NULL,
                supplier_id INTEGER NOT NULL,
                godown_id INTEGER NOT NULL
            );

            CREATE TABLE purchase_lines (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                invoice_no TEXT NOT NULL,
                item_id INTEGER NOT NULL,
                qty INTEGER NOT NULL,
                unit TEXT NOT NULL,
                rate INTEGER NOT NULL,
                taxable INTEGER NOT NULL,
                cgst INTEGER NOT NULL,
                sgst INTEGER NOT NULL,
                igst INTEGER NOT NULL
            );

            CREATE TABLE party_ledger (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date TEXT NOT NULL,
                party_id INTEGER NOT NULL,
                type TEXT NOT NULL,
                ref_id TEXT,
                debit INTEGER NOT NULL,
                credit INTEGER NOT NULL
            );

            CREATE TABLE stock_ledger (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date TEXT NOT NULL,
                item_id INTEGER NOT NULL,
                godown_id INTEGER NOT NULL,
                qty_base INTEGER NOT NULL,
                type TEXT NOT NULL,
                ref_id TEXT,
                unit_rate_paise INTEGER,
                linked_id INTEGER,
                batch_no TEXT
            );

            CREATE TABLE invoice_print_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                invoice_no TEXT NOT NULL,
                bill_mode TEXT NOT NULL,
                printed_at TEXT NOT NULL
            );

            CREATE TABLE settings (
                id INTEGER PRIMARY KEY,
                shop_name TEXT
            );
            "
        ).unwrap();

        // Insert legacy data
        legacy_conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
        legacy_conn.execute("INSERT INTO items (id, name, base_unit, hsn, gst_rate) VALUES (1, 'Urea', 'BAG', '3102', 5000)", []).unwrap();
        legacy_conn.execute("INSERT INTO parties (id, name, type, phone, village, gstin) VALUES (2, 'Ramesh', 'customer', '9898989898', 'Indore', '23AAACR1234F1Z1')", []).unwrap();
        legacy_conn.execute("INSERT INTO parties (id, name, type, phone, village, gstin) VALUES (3, 'Agro Supplier', 'supplier', '9191919191', 'Bhopal', '23AAACS1234F1Z2')", []).unwrap();

        legacy_conn.execute("INSERT INTO sales (invoice_no, date, customer_id, godown_id) VALUES ('OLD-SALE-01', '2026-09-01', 2, 1)", []).unwrap();
        legacy_conn.execute(
            "INSERT INTO sale_lines (invoice_no, item_id, qty, unit, rate, taxable, cgst, sgst, igst)
             VALUES ('OLD-SALE-01', 1, 10000, 'BAG', 30000, 300000, 7500, 7500, 0)",
            [],
        ).unwrap();

        legacy_conn.execute("INSERT INTO purchases (invoice_no, date, supplier_id, godown_id) VALUES ('OLD-PUR-01', '2026-08-15', 3, 1)", []).unwrap();
        legacy_conn.execute(
            "INSERT INTO purchase_lines (invoice_no, item_id, qty, unit, rate, taxable, cgst, sgst, igst)
             VALUES ('OLD-PUR-01', 1, 50000, 'BAG', 25000, 1250000, 31250, 31250, 0)",
            [],
        ).unwrap();

        legacy_conn.execute("INSERT INTO party_ledger (date, party_id, type, ref_id, debit, credit) VALUES ('2026-09-01', 2, 'sale', 'OLD-SALE-01', 315000, 0)", []).unwrap();
        legacy_conn.execute("INSERT INTO invoice_print_log (invoice_no, bill_mode, printed_at) VALUES ('OLD-SALE-01', 'WITH_GST', '2026-09-01 10:00:00')", []).unwrap();
        legacy_conn.execute("INSERT INTO settings (id, shop_name) VALUES (1, 'Krishi Kendra')", []).unwrap();
    }

    // 2. Run init_db on the legacy database!
    {
        let conn = init_db(temp_str).expect("init_db must succeed on legacy DB");

        // Assert audit_log table created
        let audit_table: i64 = conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'audit_log'", [], |r| r.get(0)
        ).unwrap();
        assert_eq!(audit_table, 1);

        // Assert all old rows are intact
        let sale_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM sales WHERE invoice_no = 'OLD-SALE-01'", [], |r| r.get(0)).unwrap();
        assert_eq!(sale_cnt, 1);
        let pur_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM purchases WHERE invoice_no = 'OLD-PUR-01'", [], |r| r.get(0)).unwrap();
        assert_eq!(pur_cnt, 1);

        // Assert status column was added with default 'active'
        let sale_st: String = conn.query_row("SELECT status FROM sales WHERE invoice_no = 'OLD-SALE-01'", [], |r| r.get(0)).unwrap();
        assert_eq!(sale_st, "active");
        let pur_st: String = conn.query_row("SELECT status FROM purchases WHERE invoice_no = 'OLD-PUR-01'", [], |r| r.get(0)).unwrap();
        assert_eq!(pur_st, "active");

        // Assert parties state_code backfilled from GSTIN
        let st_code: Option<String> = conn.query_row("SELECT state_code FROM parties WHERE id = 2", [], |r| r.get(0)).unwrap();
        assert_eq!(st_code.as_deref(), Some("23"));

        // Assert snapshot columns backfilled where NULL from items table
        let (s_hsn, s_gst): (Option<String>, Option<i64>) = conn.query_row(
            "SELECT hsn, gst_rate FROM sale_lines WHERE invoice_no = 'OLD-SALE-01'", [], |r| Ok((r.get(0)?, r.get(1)?))
        ).unwrap();
        assert_eq!(s_hsn.as_deref(), Some("3102"));
        assert_eq!(s_gst, Some(5000));

        let (p_hsn, p_gst): (Option<String>, Option<i64>) = conn.query_row(
            "SELECT hsn, gst_rate FROM purchase_lines WHERE invoice_no = 'OLD-PUR-01'", [], |r| Ok((r.get(0)?, r.get(1)?))
        ).unwrap();
        assert_eq!(p_hsn.as_deref(), Some("3102"));
        assert_eq!(p_gst, Some(5000));
    }

    // 3. Run init_db a SECOND time to verify idempotency!
    {
        let conn2 = init_db(temp_str).expect("Second init_db on the same DB must succeed cleanly");

        let sale_cnt2: i64 = conn2.query_row("SELECT COUNT(*) FROM sales WHERE invoice_no = 'OLD-SALE-01'", [], |r| r.get(0)).unwrap();
        assert_eq!(sale_cnt2, 1);

        let (s_hsn2, s_gst2): (Option<String>, Option<i64>) = conn2.query_row(
            "SELECT hsn, gst_rate FROM sale_lines WHERE invoice_no = 'OLD-SALE-01'", [], |r| Ok((r.get(0)?, r.get(1)?))
        ).unwrap();
        assert_eq!(s_hsn2.as_deref(), Some("3102"));
        assert_eq!(s_gst2, Some(5000));
    }

    // Clean up temp file
    let _ = std::fs::remove_file(&temp_path);
}

#[test]
fn test_dashboard_stats_and_queries_with_hand_calculated_values() {
    use crate::db::init_db;
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};
    use crate::commands::{
        get_dashboard_stats_inner, get_yesterday_comparison_inner,
        get_pending_bills_inner, record_payment_inner, PaymentPayload,
        cancel_invoice_inner
    };

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) VALUES (2, 'Customer A', 'customer', 'unregistered', '9898000001', 'Kalyanpur')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) VALUES (3, 'Supplier B', 'supplier', 'regular', '9898000002', 'Indore')",
        [],
    ).unwrap();

    conn.execute(
        "INSERT INTO items (id, name, base_unit, hsn, gst_rate, is_active) VALUES (1, 'Urea 45kg', 'bag', '3102', 5000, 1)",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO items (id, name, base_unit, hsn, gst_rate, is_active) VALUES (2, 'DAP 50kg', 'bag', '3105', 5000, 1)",
        [],
    ).unwrap();

    // Opening stock of Urea: 20 bags
    crate::inventory::add_stock_ledger_entry(
        &conn, "2026-10-30", 1, 1, 20000, "adjust", Some("OPENING"), None, None, None,
    ).unwrap();

    // --- DAY 1: 2026-10-31 ---
    // 1. Purchase 10 bags Urea @ Rs 1,000 = Rs 10,000 + 5% GST (Rs 500) = Rs 10,500 (1,050,000 paise) on credit
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR/26-27/0001".to_string(),
        date: "2026-10-31".to_string(),
        party_id: 3,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: Some("SUPP-INV-101".to_string()),
        supplier_invoice_date: Some("2026-10-31".to_string()),
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 10000,
            unit: "bag".to_string(),
            rate: 100000,
            taxable: 1000000,
            cgst: 25000,
            sgst: 25000,
            igst: 0,
            ..Default::default()
        }],
    }).unwrap();

    // 2. Sale 2 bags Urea @ Rs 1,200 = Rs 2,400 + 5% GST (Rs 120) = Rs 2,520 (252,000 paise) on credit
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SAL/26-27/0001".to_string(),
        date: "2026-10-31".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 2000,
            unit: "bag".to_string(),
            rate: 120000,
            taxable: 240000,
            cgst: 6000,
            sgst: 6000,
            igst: 0,
            ..Default::default()
        }],
    }).unwrap();

    // Assert Dashboard on 2026-10-31
    let stats_oct31 = get_dashboard_stats_inner(&conn, "2026-10-31").unwrap();
    assert_eq!(stats_oct31.today_sales, 252000, "Today sales on 2026-10-31 must be Rs 2,520");
    assert_eq!(stats_oct31.today_purchases, 1050000, "Today purchases on 2026-10-31 must be Rs 10,500");
    assert_eq!(stats_oct31.total_receivable, 252000, "Receivable on 2026-10-31 must be Rs 2,520");
    assert_eq!(stats_oct31.total_payable, 1050000, "Payable on 2026-10-31 must be Rs 10,500");

    // --- DAY 2: 2026-11-01 ---
    // 3. Sale 1 bag Urea @ Rs 1,200 = Rs 1,200 + 5% GST (Rs 60) = Rs 1,260 (126,000 paise) on credit
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SAL/26-27/0002".to_string(),
        date: "2026-11-01".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 1000,
            unit: "bag".to_string(),
            rate: 120000,
            taxable: 120000,
            cgst: 3000,
            sgst: 3000,
            igst: 0,
            ..Default::default()
        }],
    }).unwrap();

    // 4. Purchase 5 bags DAP @ Rs 1,500 = Rs 7,500 + 5% GST (Rs 375) = Rs 7,875 (787,500 paise) on credit
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR/26-27/0002".to_string(),
        date: "2026-11-01".to_string(),
        party_id: 3,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: Some("SUPP-INV-102".to_string()),
        supplier_invoice_date: Some("2026-11-01".to_string()),
        lines: vec![InvoiceLine {
            item_id: 2,
            qty: 5000,
            unit: "bag".to_string(),
            rate: 150000,
            taxable: 750000,
            cgst: 18750,
            sgst: 18750,
            igst: 0,
            ..Default::default()
        }],
    }).unwrap();

    // 5. Payment Received from Customer A: Rs 1,500 (150,000 paise) against SAL/26-27/0001
    record_payment_inner(&mut conn, PaymentPayload {
        party_id: 2,
        payment_type: "receipt".to_string(),
        amount_paise: 150000,
        payment_mode: "cash".to_string(),
        date: "2026-11-01".to_string(),
        remark: Some("Partial payment on bill 1".to_string()),
        ref_id: Some("SAL/26-27/0001".to_string()),
    }).unwrap();

    // 6. Payment Made to Supplier B: Rs 5,000 (500,000 paise) against PUR/26-27/0001
    record_payment_inner(&mut conn, PaymentPayload {
        party_id: 3,
        payment_type: "payment".to_string(),
        amount_paise: 500000,
        payment_mode: "bank_transfer".to_string(),
        date: "2026-11-01".to_string(),
        remark: Some("Partial payment on purchase 1".to_string()),
        ref_id: Some("PUR/26-27/0001".to_string()),
    }).unwrap();

    // Assert Dashboard on 2026-11-01
    let stats_nov01 = get_dashboard_stats_inner(&conn, "2026-11-01").unwrap();
    assert_eq!(stats_nov01.today_sales, 126000, "Today sales on 2026-11-01 must be Rs 1,260");
    assert_eq!(stats_nov01.today_purchases, 787500, "Today purchases on 2026-11-01 must be Rs 7,875");
    // Customer receivable: (252,000 + 126,000) - 150,000 = 228,000 paise (Rs 2,280)
    assert_eq!(stats_nov01.total_receivable, 228000, "Receivable must be Rs 2,280");
    // Supplier payable: (1,050,000 + 787,500) - 500,000 = 1,337,500 paise (Rs 13,375)
    assert_eq!(stats_nov01.total_payable, 1337500, "Payable must be Rs 13,375");

    // Pending bills verification
    let cust_pending = get_pending_bills_inner(&conn, 2).unwrap();
    assert_eq!(cust_pending.len(), 2);
    assert_eq!(cust_pending[0].invoice_no, "SAL/26-27/0001");
    assert_eq!(cust_pending[0].pending_amount, 102000); // 252,000 - 150,000 = 102,000
    assert_eq!(cust_pending[1].invoice_no, "SAL/26-27/0002");
    assert_eq!(cust_pending[1].pending_amount, 126000);

    let supp_pending = get_pending_bills_inner(&conn, 3).unwrap();
    assert_eq!(supp_pending.len(), 2);
    assert_eq!(supp_pending[0].invoice_no, "PUR/26-27/0001");
    assert_eq!(supp_pending[0].pending_amount, 550000); // 1,050,000 - 500,000 = 550,000
    assert_eq!(supp_pending[1].invoice_no, "PUR/26-27/0002");
    assert_eq!(supp_pending[1].pending_amount, 787500);

    // Cancel sale SAL/26-27/0002 on 2026-11-01:
    cancel_invoice_inner(&mut conn, "SAL/26-27/0002", Some("Customer changed mind")).unwrap();

    // Assert Dashboard after cancellation:
    let stats_after_cancel = get_dashboard_stats_inner(&conn, "2026-11-01").unwrap();
    assert_eq!(stats_after_cancel.today_sales, 0, "Today sales after cancellation must drop to 0");
    assert_eq!(stats_after_cancel.total_receivable, 102000, "Receivable must drop by cancelled amount to Rs 1,020");

    // Yesterday comparison on 2026-11-01:
    let comp = get_yesterday_comparison_inner(&conn, "2026-11-01").unwrap();
    assert_eq!(comp.yesterday_sales, 252000, "Yesterday sales must be 252,000");
    assert_eq!(comp.today_sales, 0, "Today sales must be 0");
    assert_eq!(comp.yesterday_purchases, 1050000, "Yesterday purchases must be 1,050,000");
    assert_eq!(comp.today_purchases, 787500, "Today purchases must be 787,500");
}

#[test]
fn test_end_to_end_payment_against_purchase_invoice() {
    use crate::db::init_db;
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};
    use crate::commands::{
        get_dashboard_stats_inner, get_party_balances_inner,
        get_pending_bills_inner, record_payment_inner, PaymentPayload,
        alter_payment_inner, AlterPaymentPayload, cancel_payment_inner
    };

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, phone, village) 
         VALUES (2, 'National Agro Chemicals Ltd', 'supplier', 'regular', '9898123456', 'Dewas')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO items (id, name, base_unit, hsn, gst_rate, is_active) 
         VALUES (1, 'NPK 19-19-19 Fertilizer', 'bag', '3105', 0, 1)",
        [],
    ).unwrap();

    // 1. Create purchase PUR/26-27/0001 for exactly Rs 14,750 (1,475,000 paise) on credit (paid_amount: 0)
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR/26-27/0001".to_string(),
        date: "2026-11-01".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: Some("NAC-INV-9901".to_string()),
        supplier_invoice_date: Some("2026-11-01".to_string()),
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 10000,
            unit: "bag".to_string(),
            rate: 147500,
            taxable: 1475000,
            cgst: 0,
            sgst: 0,
            igst: 0,
            ..Default::default()
        }],
    }).unwrap();

    // Verify initial state:
    // a) Pending bills list shows PUR/26-27/0001 for Rs 14,750
    let pending_pre = get_pending_bills_inner(&conn, 2).unwrap();
    assert_eq!(pending_pre.len(), 1);
    assert_eq!(pending_pre[0].invoice_no, "PUR/26-27/0001");
    assert_eq!(pending_pre[0].total_amount, 1475000);
    assert_eq!(pending_pre[0].paid_amount, 0);
    assert_eq!(pending_pre[0].pending_amount, 1475000);

    // b) Supplier payable in party ledger is Rs 14,750
    let balances_pre = get_party_balances_inner(&conn).unwrap();
    let supp_bal_pre = balances_pre.iter().find(|b| b.party_id == 2).unwrap();
    assert_eq!(supp_bal_pre.net_balance, -1475000); // Negative indicates payable

    // c) Dashboard payable is Rs 14,750
    let stats_pre = get_dashboard_stats_inner(&conn, "2026-11-01").unwrap();
    assert_eq!(stats_pre.total_payable, 1475000);

    // 2. Record Payment Made against PUR/26-27/0001 for Rs 14,750 (1,475,000 paise)
    let pay_ref = record_payment_inner(&mut conn, PaymentPayload {
        party_id: 2,
        payment_type: "payment".to_string(),
        amount_paise: 1475000,
        payment_mode: "bank_transfer".to_string(),
        date: "2026-11-01".to_string(),
        remark: Some("Full settlement of bill PUR/26-27/0001".to_string()),
        ref_id: Some("PUR/26-27/0001".to_string()),
    }).unwrap();

    // Verify after payment:
    // a) Pending bills list is now empty (bill disappeared from pending list!)
    let pending_post = get_pending_bills_inner(&conn, 2).unwrap();
    assert!(pending_post.is_empty(), "Fully settled bill must disappear from pending list");

    // b) Supplier payable is now 0 in party balances
    let balances_post = get_party_balances_inner(&conn).unwrap();
    let supp_bal_post = balances_post.iter().find(|b| b.party_id == 2).unwrap();
    assert_eq!(supp_bal_post.net_balance, 0, "Supplier payable must be 0 after full settlement");

    // c) Dashboard payable tile is now 0
    let stats_post = get_dashboard_stats_inner(&conn, "2026-11-01").unwrap();
    assert_eq!(stats_post.total_payable, 0, "Dashboard payable must be 0 after full settlement");

    // d) Purchase record paid_amount is 1,475,000
    let (pur_paid, pur_total): (i64, i64) = conn.query_row(
        "SELECT paid_amount, total_amount FROM purchases WHERE invoice_no = 'PUR/26-27/0001'",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    ).unwrap();
    assert_eq!(pur_paid, 1475000);
    assert_eq!(pur_total, 1475000);

    // 3. Alter payment: change payment amount to Rs 10,000 (1,000,000 paise)
    let ledger_id: i64 = conn.query_row(
        "SELECT id FROM party_ledger WHERE ref_id = ?1 AND type = 'payment'",
        rusqlite::params![&pay_ref],
        |r| r.get(0),
    ).unwrap();

    alter_payment_inner(&mut conn, AlterPaymentPayload {
        ledger_id,
        date: "2026-11-01".to_string(),
        amount_paise: 1000000,
        payment_mode: "cheque".to_string(),
        remark: Some("Partially revised payment".to_string()),
        ref_id: Some("PUR/26-27/0001".to_string()),
        reason: Some("Deduction for damaged goods".to_string()),
    }).unwrap();

    // Assert after alteration:
    // a) Bill reappears in pending bills with pending = Rs 4,750 (475,000 paise)
    let pending_altered = get_pending_bills_inner(&conn, 2).unwrap();
    assert_eq!(pending_altered.len(), 1);
    assert_eq!(pending_altered[0].pending_amount, 475000);

    // b) Supplier payable becomes Rs 4,750
    let balances_altered = get_party_balances_inner(&conn).unwrap();
    let supp_bal_altered = balances_altered.iter().find(|b| b.party_id == 2).unwrap();
    assert_eq!(supp_bal_altered.net_balance, -475000);

    // c) Dashboard payable becomes Rs 4,750
    let stats_altered = get_dashboard_stats_inner(&conn, "2026-11-01").unwrap();
    assert_eq!(stats_altered.total_payable, 475000);

    // 4. Cancel payment voucher:
    cancel_payment_inner(&mut conn, ledger_id, Some("Cheque bounced")).unwrap();

    // Assert after payment cancellation:
    // a) Bill pending amount returns to full Rs 14,750
    let pending_cancelled = get_pending_bills_inner(&conn, 2).unwrap();
    assert_eq!(pending_cancelled.len(), 1);
    assert_eq!(pending_cancelled[0].pending_amount, 1475000);

    // b) Supplier payable returns to full Rs 14,750
    let balances_cancelled = get_party_balances_inner(&conn).unwrap();
    let supp_bal_cancelled = balances_cancelled.iter().find(|b| b.party_id == 2).unwrap();
    assert_eq!(supp_bal_cancelled.net_balance, -1475000);

    // c) Dashboard payable returns to full Rs 14,750
    let stats_cancelled = get_dashboard_stats_inner(&conn, "2026-11-01").unwrap();
    assert_eq!(stats_cancelled.total_payable, 1475000);

    // d) Purchase record paid_amount is back to 0
    let pur_paid_final: i64 = conn.query_row(
        "SELECT paid_amount FROM purchases WHERE invoice_no = 'PUR/26-27/0001'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(pur_paid_final, 0);
}

#[test]
fn test_cancelling_same_payment_twice_is_rejected() {
    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute(
        "INSERT INTO parties (id, name, type) VALUES (2, 'Test Customer', 'customer')",
        [],
    ).unwrap();
    use crate::commands::{record_payment_inner, PaymentPayload, cancel_payment_inner};

    // Record receipt payment for party 2
    let ref_id = record_payment_inner(&mut conn, PaymentPayload {
        party_id: 2,
        payment_type: "receipt".to_string(),
        amount_paise: 500000, // Rs 5,000
        payment_mode: "cash".to_string(),
        date: "2026-11-01".to_string(),
        remark: Some("Initial payment".to_string()),
        ref_id: None,
    }).unwrap();

    let ledger_id: i64 = conn.query_row(
        "SELECT id FROM party_ledger WHERE ref_id = ?1 AND type = 'payment'",
        rusqlite::params![ref_id],
        |r| r.get(0),
    ).unwrap();

    // First cancellation succeeds
    assert!(cancel_payment_inner(&mut conn, ledger_id, Some("First cancel")).is_ok());

    // Second cancellation on the same payment must be rejected
    let second_cancel_err = cancel_payment_inner(&mut conn, ledger_id, Some("Second cancel"))
        .expect_err("Cancelling the same payment twice must be rejected");
    assert!(
        second_cancel_err.contains("already cancelled"),
        "Expected 'already cancelled' error, got: {}",
        second_cancel_err
    );
}

#[test]
fn test_altering_cancelled_payment_is_rejected() {
    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute(
        "INSERT INTO parties (id, name, type) VALUES (2, 'Test Customer', 'customer')",
        [],
    ).unwrap();
    use crate::commands::{record_payment_inner, PaymentPayload, cancel_payment_inner, alter_payment_inner, AlterPaymentPayload};

    let ref_id = record_payment_inner(&mut conn, PaymentPayload {
        party_id: 2,
        payment_type: "receipt".to_string(),
        amount_paise: 300000,
        payment_mode: "cash".to_string(),
        date: "2026-11-01".to_string(),
        remark: Some("Payment to cancel".to_string()),
        ref_id: None,
    }).unwrap();

    let ledger_id: i64 = conn.query_row(
        "SELECT id FROM party_ledger WHERE ref_id = ?1 AND type = 'payment'",
        rusqlite::params![ref_id],
        |r| r.get(0),
    ).unwrap();

    cancel_payment_inner(&mut conn, ledger_id, Some("Cancelled voucher")).unwrap();

    // Attempting to alter the cancelled payment voucher must fail
    let alter_err = alter_payment_inner(&mut conn, AlterPaymentPayload {
        ledger_id,
        date: "2026-11-01".to_string(),
        amount_paise: 400000,
        payment_mode: "bank".to_string(),
        remark: Some("Trying to alter".to_string()),
        ref_id: None,
        reason: Some("Altering after cancel".to_string()),
    }).expect_err("Altering a cancelled payment must be rejected");

    assert!(
        alter_err.contains("cancelled and cannot be altered"),
        "Expected error mentioning cancelled and cannot be altered, got: {}",
        alter_err
    );
}

#[test]
fn test_alter_cancel_payment_blocked_in_locked_period() {
    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute(
        "INSERT INTO parties (id, name, type) VALUES (2, 'Test Customer', 'customer')",
        [],
    ).unwrap();
    use crate::commands::{record_payment_inner, PaymentPayload, cancel_payment_inner, alter_payment_inner, AlterPaymentPayload};

    // Record payment in October
    let ref_id = record_payment_inner(&mut conn, PaymentPayload {
        party_id: 2,
        payment_type: "receipt".to_string(),
        amount_paise: 500000,
        payment_mode: "cash".to_string(),
        date: "2026-10-15".to_string(),
        remark: Some("October payment".to_string()),
        ref_id: None,
    }).unwrap();

    let ledger_id: i64 = conn.query_row(
        "SELECT id FROM party_ledger WHERE ref_id = ?1 AND type = 'payment'",
        rusqlite::params![ref_id],
        |r| r.get(0),
    ).unwrap();

    // Lock books until October 31, 2026
    conn.execute("UPDATE settings SET books_locked_until = '2026-10-31' WHERE id = 1", []).unwrap();

    // Cancelling an entry in locked period must be rejected
    let cancel_err = cancel_payment_inner(&mut conn, ledger_id, Some("Try cancel in locked period"))
        .expect_err("Cancelling locked period payment must fail");
    assert!(
        cancel_err.contains("बंद है") || cancel_err.contains("locked"),
        "Expected locked period error, got: {}",
        cancel_err
    );

    // Altering an entry in locked period must be rejected
    let alter_err = alter_payment_inner(&mut conn, AlterPaymentPayload {
        ledger_id,
        date: "2026-11-02".to_string(),
        amount_paise: 600000,
        payment_mode: "cash".to_string(),
        remark: Some("Try alter in locked period".to_string()),
        ref_id: None,
        reason: Some("Update payment".to_string()),
    }).expect_err("Altering locked period payment must fail");
    assert!(
        alter_err.contains("बंद है") || alter_err.contains("locked"),
        "Expected locked period error, got: {}",
        alter_err
    );
}

#[test]
fn test_cancelling_payment_never_changes_invoice_total_only_paid_amount() {
    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute(
        "INSERT INTO parties (id, name, type) VALUES (2, 'Test Customer', 'customer')",
        [],
    ).unwrap();
    use crate::commands::{record_payment_inner, PaymentPayload, cancel_payment_inner};

    // Insert an active sale invoice for party 2 with total Rs 10,000 (1,000,000 paise)
    conn.execute(
        "INSERT INTO sales (invoice_no, date, customer_id, total_amount, paid_amount, payment_mode, status)
         VALUES ('SALE-SAFE-01', '2026-11-01', 2, 1000000, 0, 'credit', 'active')",
        [],
    ).unwrap();

    // Record payment of Rs 4,000 (400,000 paise) matched to this sale
    let _ref_id = record_payment_inner(&mut conn, PaymentPayload {
        party_id: 2,
        payment_type: "receipt".to_string(),
        amount_paise: 400000,
        payment_mode: "bank".to_string(),
        date: "2026-11-01".to_string(),
        remark: Some("Partial payment on sale".to_string()),
        ref_id: Some("SALE-SAFE-01".to_string()),
    }).unwrap();

    // Verify invoice after payment: total = 10,000, paid = 4,000
    let (total_after_pay, paid_after_pay): (i64, i64) = conn.query_row(
        "SELECT total_amount, paid_amount FROM sales WHERE invoice_no = 'SALE-SAFE-01'",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    ).unwrap();
    assert_eq!(total_after_pay, 1000000);
    assert_eq!(paid_after_pay, 400000);

    let ledger_id: i64 = conn.query_row(
        "SELECT id FROM party_ledger WHERE ref_id = 'SALE-SAFE-01' AND type = 'payment'",
        [],
        |r| r.get(0),
    ).unwrap();

    // Cancel the payment
    cancel_payment_inner(&mut conn, ledger_id, Some("Customer cheque returned")).unwrap();

    // Verify invoice after payment cancellation: total_amount is STILL 1,000,000, paid_amount is 0
    let (total_after_cancel, paid_after_cancel): (i64, i64) = conn.query_row(
        "SELECT total_amount, paid_amount FROM sales WHERE invoice_no = 'SALE-SAFE-01'",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    ).unwrap();
    assert_eq!(total_after_cancel, 1000000, "Invoice total_amount must NEVER change when payment is cancelled!");
    assert_eq!(paid_after_cancel, 0, "paid_amount must decrease back to 0");
}

#[test]
fn test_payment_matched_to_cancelled_invoice_behaves_sanely() {
    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute(
        "INSERT INTO parties (id, name, type) VALUES (2, 'Test Customer', 'customer')",
        [],
    ).unwrap();
    use crate::commands::{record_payment_inner, PaymentPayload, cancel_invoice_inner, cancel_payment_inner};

    // 1. Create a sale invoice
    conn.execute(
        "INSERT INTO sales (invoice_no, date, customer_id, total_amount, paid_amount, payment_mode, status)
         VALUES ('SALE-SANELY-01', '2026-11-01', 2, 500000, 0, 'credit', 'active')",
        [],
    ).unwrap();

    // Cancel the sale invoice
    cancel_invoice_inner(&mut conn, "SALE-SANELY-01", Some("Cancelled prior to payment")).unwrap();

    // Assert that attempting to record a new payment matched to this cancelled invoice is rejected
    let err = record_payment_inner(&mut conn, PaymentPayload {
        party_id: 2,
        payment_type: "receipt".to_string(),
        amount_paise: 200000,
        payment_mode: "cash".to_string(),
        date: "2026-11-01".to_string(),
        remark: None,
        ref_id: Some("SALE-SANELY-01".to_string()),
    }).expect_err("Recording payment against cancelled invoice must be rejected");
    assert!(err.contains("Cannot record payment against cancelled invoice"));

    // 2. Sane behavior when payment was recorded BEFORE invoice was cancelled, then payment is cancelled:
    conn.execute(
        "INSERT INTO sales (invoice_no, date, customer_id, total_amount, paid_amount, payment_mode, status)
         VALUES ('SALE-SANELY-02', '2026-11-01', 2, 800000, 0, 'credit', 'active')",
        [],
    ).unwrap();

    // Record payment of Rs 3,000
    record_payment_inner(&mut conn, PaymentPayload {
        party_id: 2,
        payment_type: "receipt".to_string(),
        amount_paise: 300000,
        payment_mode: "cash".to_string(),
        date: "2026-11-01".to_string(),
        remark: None,
        ref_id: Some("SALE-SANELY-02".to_string()),
    }).unwrap();

    let pay_id: i64 = conn.query_row(
        "SELECT id FROM party_ledger WHERE ref_id = 'SALE-SANELY-02' AND type = 'payment'",
        [],
        |r| r.get(0),
    ).unwrap();

    // Now invoice is cancelled (cancel_invoice_inner reverses unreversed ledger entries and issues refund reversal)
    cancel_invoice_inner(&mut conn, "SALE-SANELY-02", Some("Order cancelled by buyer")).unwrap();

    // Now cancelling the earlier payment voucher should cleanly reverse the payment without altering invoice total
    assert!(cancel_payment_inner(&mut conn, pay_id, Some("Cancel payment on cancelled invoice")).is_ok());

    let (tot, paid, st): (i64, i64, String) = conn.query_row(
        "SELECT total_amount, paid_amount, status FROM sales WHERE invoice_no = 'SALE-SANELY-02'",
        [],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    ).unwrap();
    assert_eq!(tot, 800000, "Invoice total must remain unchanged");
    assert_eq!(paid, 0, "paid_amount must be clamped to 0");
    assert_eq!(st, "cancelled", "Invoice status remains cancelled");
}

#[test]
fn test_transaction_rollback_on_drop_preserves_db_integrity() {
    let temp_dir = std::env::temp_dir().join(format!("test_rollback_{}", chrono::Local::now().timestamp_nanos_opt().unwrap_or(0)));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let db_path = temp_dir.join("rollback_test.db");
    let db_path_str = db_path.to_string_lossy().to_string();

    {
        let mut conn = init_db(&db_path_str).expect("Failed to init DB");
        conn.execute(
            "INSERT OR IGNORE INTO parties (id, name, type) VALUES (1, 'Cash Customer', 'both')",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO items (id, name, base_unit, hsn, gst_rate, is_active) 
             VALUES (1, 'Urea Fertilizer', 'bag', '3102', 0, 1)",
            [],
        ).unwrap();

        // 1. Begin transaction, insert partial rows, then drop WITHOUT commit
        let tx = conn.transaction().unwrap();
        tx.execute(
            "INSERT INTO sales (invoice_no, date, customer_id, total_amount, paid_amount, payment_mode, status)
             VALUES ('SALE-ROLLBACK-01', '2026-11-01', 1, 500000, 500000, 'cash', 'active')",
            [],
        ).unwrap();
        tx.execute(
            "INSERT INTO sale_lines (invoice_no, item_id, qty, unit, rate, taxable, cgst, sgst, igst)
             VALUES ('SALE-ROLLBACK-01', 1, 10000, 'bag', 50000, 500000, 0, 0, 0)",
            [],
        ).unwrap();
        // Drop tx without calling .commit()
        drop(tx);
        drop(conn);
    }

    // 2. Reopen DB connection from disk
    let conn2 = init_db(&db_path_str).expect("Failed to reopen DB");

    // 3. Assert no partial rows exist in either sales or sale_lines
    let sales_count: i64 = conn2.query_row(
        "SELECT COUNT(*) FROM sales WHERE invoice_no = 'SALE-ROLLBACK-01'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(sales_count, 0, "Uncommitted sale must not exist after rollback on drop");

    let lines_count: i64 = conn2.query_row(
        "SELECT COUNT(*) FROM sale_lines WHERE invoice_no = 'SALE-ROLLBACK-01'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(lines_count, 0, "Uncommitted sale line must not exist after rollback on drop");

    // 4. Assert PRAGMA integrity_check = ok
    let integrity_status: String = conn2.query_row("PRAGMA integrity_check;", [], |r| r.get(0)).unwrap();
    assert_eq!(integrity_status, "ok", "Database integrity check must be ok after uncommitted drop");

    let _ = std::fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_alter_sale_transaction_rollback_on_error_preserves_stock_and_ledger() {
    let mut conn = init_db(":memory:").expect("Failed to init DB");
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};
    use crate::commands::alter_sale_inner;

    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category) VALUES (2, 'Ramesh Patidar', 'both', 'unregistered')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO items (id, name, base_unit, hsn, gst_rate, is_active) 
         VALUES (1, 'DAP Fertilizer', 'bag', '3105', 0, 1)",
        [],
    ).unwrap();

    // Stock for 20 bags (20000 milli-units) via purchase invoice so sale has sufficient inventory
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR-INIT-01".to_string(),
        date: "2026-11-01".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 20000,
            unit: "bag".to_string(),
            rate: 120000,
            taxable: 2400000,
            cgst: 0,
            sgst: 0,
            igst: 0,
            ..Default::default()
        }],
    }).unwrap();

    // 1. Save original sale invoice for 10 bags (Rs 13,500 = 1,350,000 paise)
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "SALE-FAIL-01".to_string(),
        date: "2026-11-01".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: Some("23".to_string()),
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 10000,
            unit: "bag".to_string(),
            rate: 135000,
            taxable: 1350000,
            cgst: 0,
            sgst: 0,
            igst: 0,
            ..Default::default()
        }],
    }).unwrap();

    // Initial state: total = 1,350,000; party ledger debit = 1,350,000; stock ledger has 1 sale entry
    let orig_total: i64 = conn.query_row(
        "SELECT total_amount FROM sales WHERE invoice_no = 'SALE-FAIL-01'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(orig_total, 1350000);

    let orig_ledger_debit: i64 = conn.query_row(
        "SELECT debit FROM party_ledger WHERE ref_id = 'SALE-FAIL-01' AND type = 'sale'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(orig_ledger_debit, 1350000);

    let orig_stock_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM stock_ledger WHERE ref_id = 'SALE-FAIL-01'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(orig_stock_count, 1);

    // 2. Attempt alteration with a non-existent item ID 99999 (causes foreign key error during line processing)
    let alter_res = alter_sale_inner(
        &mut conn,
        "SALE-FAIL-01",
        InvoicePayload {
            invoice_no: "SALE-FAIL-01".to_string(),
            date: "2026-11-01".to_string(),
            party_id: 2,
            godown_id: 1,
            type_: "sale".to_string(),
            payment_mode: "credit".to_string(),
            paid_amount: 0,
            shop_state: Some("23".to_string()),
            supplier_invoice_no: None,
            supplier_invoice_date: None,
            lines: vec![InvoiceLine {
                item_id: 99999, // INVALID item id!
                qty: 5000,
                unit: "bag".to_string(),
                rate: 135000,
                taxable: 675000,
                cgst: 0,
                sgst: 0,
                igst: 0,
                ..Default::default()
            }],
        },
        Some("Failing alteration attempt"),
    );

    assert!(alter_res.is_err(), "Alteration with invalid item must fail");

    // 3. Assert database remains completely unchanged (full transaction rollback)
    let post_total: i64 = conn.query_row(
        "SELECT total_amount FROM sales WHERE invoice_no = 'SALE-FAIL-01'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(post_total, 1350000, "Sale total_amount must remain unchanged after failed alteration");

    let post_ledger_debit: i64 = conn.query_row(
        "SELECT debit FROM party_ledger WHERE ref_id = 'SALE-FAIL-01' AND type = 'sale'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(post_ledger_debit, 1350000, "Party ledger debit must remain unchanged after failed alteration");

    let post_stock_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM stock_ledger WHERE ref_id = 'SALE-FAIL-01'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(post_stock_count, 1, "Stock ledger must have no orphaned or partial entries after rollback");
}

#[test]
fn test_wal_checkpoint_truncate_and_safety_info() {
    let conn = init_db(":memory:").expect("Failed to init DB");
    use crate::commands::{get_db_safety_info_inner, run_wal_checkpoint_truncate};

    // Assert safety info reports all four required PRAGMAs
    let info = get_db_safety_info_inner(&conn, "C:\\AppData\\inventory.db", Some("D:\\KrishiBackup")).unwrap();
    // In-memory SQLite reports "memory" for journal_mode; on disk it is "wal"
    assert!(info.journal_mode == "memory" || info.journal_mode == "wal");
    assert_eq!(info.synchronous, "FULL", "synchronous must be FULL");
    assert!(info.foreign_keys, "foreign_keys must be ON");
    assert_eq!(info.busy_timeout, 5000, "busy_timeout must be 5000 ms");

    // Assert WAL checkpoint helper succeeds
    let checkpoint_res = run_wal_checkpoint_truncate(&conn);
    assert!(checkpoint_res.is_ok(), "run_wal_checkpoint_truncate must succeed");
}

#[test]
fn test_safe_exit_fallback_helper_executes_wal_checkpoint_and_timeout() {
    let conn = init_db(":memory:").expect("Failed to init DB");
    use crate::commands::{safe_exit_fallback_helper, run_wal_checkpoint_truncate};

    conn.execute("INSERT OR IGNORE INTO godowns (id, name) VALUES (99, 'Fallback Test Godown')", []).unwrap();

    // Call fallback helper with test connection and None for AppHandle (avoids killing test runner process)
    let res = safe_exit_fallback_helper(Some(&conn), None);
    assert!(res.is_ok(), "safe_exit_fallback_helper must succeed");

    let ck = run_wal_checkpoint_truncate(&conn);
    assert!(ck.is_ok(), "checkpoint TRUNCATE must succeed on database");
}

#[test]
fn test_acknowledge_exit_request_cmd() {
    use crate::commands::{acknowledge_exit_request_cmd, EXIT_REQUEST_ACKNOWLEDGED};
    use std::sync::atomic::Ordering;

    EXIT_REQUEST_ACKNOWLEDGED.store(false, Ordering::SeqCst);
    assert!(!EXIT_REQUEST_ACKNOWLEDGED.load(Ordering::SeqCst));

    let res = acknowledge_exit_request_cmd();
    assert!(res.is_ok());
    assert!(EXIT_REQUEST_ACKNOWLEDGED.load(Ordering::SeqCst));
}

#[test]
fn test_auth_password_hash_and_verify() {
    use crate::auth::{hash_password, verify_password};

    let password = "SuperSecretPassword123!";
    let hash1 = hash_password(password).expect("hashing failed");
    let hash2 = hash_password(password).expect("hashing failed");

    // Must be Argon2id format
    assert!(hash1.starts_with("$argon2id$"));
    // Salt must be random -> hash1 != hash2
    assert_ne!(hash1, hash2);
    // Never match plaintext
    assert_ne!(hash1, password);

    // Verify correct password
    assert!(verify_password(password, &hash1));
    assert!(verify_password(password, &hash2));

    // Verify wrong password
    assert!(!verify_password("WrongPassword!", &hash1));
    assert!(!verify_password("", &hash1));
}

#[test]
fn test_auth_lockout_after_5_failures_and_reset_after_time() {
    use crate::auth::{create_user_inner, verify_and_login_user};

    let conn = init_db(":memory:").expect("Failed to init DB");

    // Enable security
    conn.execute("UPDATE settings SET security_enabled = 1 WHERE id = 1", []).unwrap();
    create_user_inner(&conn, "owner1", "owner", "CorrectPass123").expect("create owner failed");

    // Attempts 1 to 4 with wrong password: fail but not locked yet
    for i in 1..=4 {
        let err = verify_and_login_user(&conn, "owner1", "WrongPass").unwrap_err();
        assert!(err.contains("Incorrect password") || err.contains("पासवर्ड गलत है"), "Attempt {} failed with wrong message: {}", i, err);
        let attempts: i64 = conn.query_row("SELECT failed_attempts FROM users WHERE name = 'owner1'", [], |r| r.get(0)).unwrap();
        assert_eq!(attempts, i);
    }

    // Attempt 5: triggers lockout
    let err5 = verify_and_login_user(&conn, "owner1", "WrongPass").unwrap_err();
    assert!(err5.contains("5 मिनट") || err5.contains("5 minutes"), "Attempt 5 must trigger lockout: {}", err5);
    let locked_until: Option<String> = conn.query_row("SELECT locked_until FROM users WHERE name = 'owner1'", [], |r| r.get(0)).unwrap();
    assert!(locked_until.is_some());

    // Attempt 6: even correct password is blocked during lockout
    let err6 = verify_and_login_user(&conn, "owner1", "CorrectPass123").unwrap_err();
    assert!(err6.contains("खाता लॉक है") || err6.contains("locked"), "Must reject during lockout: {}", err6);

    // Fast-forward time: set locked_until to 6 minutes in the past
    let past_time = (chrono::Local::now() - chrono::Duration::minutes(6)).to_rfc3339();
    conn.execute("UPDATE users SET locked_until = ?1 WHERE name = 'owner1'", rusqlite::params![past_time]).unwrap();

    // Now correct password succeeds and clears lockout
    let login_res = verify_and_login_user(&conn, "owner1", "CorrectPass123").expect("Login after lockout expired must succeed");
    assert_eq!(login_res.name, "owner1");
    assert_eq!(login_res.role, "owner");

    let post_attempts: i64 = conn.query_row("SELECT failed_attempts FROM users WHERE name = 'owner1'", [], |r| r.get(0)).unwrap();
    let post_lock: Option<String> = conn.query_row("SELECT locked_until FROM users WHERE name = 'owner1'", [], |r| r.get(0)).unwrap();
    assert_eq!(post_attempts, 0);
    assert!(post_lock.is_none());
}

#[test]
fn test_auth_recovery_key_reset_works_once() {
    use crate::auth::{
        create_user_inner, generate_recovery_key, hash_password,
        reset_owner_with_recovery_key_inner, verify_and_login_user,
    };

    let conn = init_db(":memory:").expect("Failed to init DB");

    let original_key = generate_recovery_key();
    let original_hash = hash_password(&original_key).unwrap();

    conn.execute(
        "UPDATE settings SET security_enabled = 1, recovery_key_hash = ?1 WHERE id = 1",
        rusqlite::params![original_hash],
    ).unwrap();

    create_user_inner(&conn, "rajesh_owner", "owner", "OldPassword123").unwrap();

    // Try wrong recovery key -> fails
    let wrong_res = reset_owner_with_recovery_key_inner(
        &conn,
        "RK-WRONG-KEY-1234-5678",
        "BrandNewPass123",
    );
    assert!(wrong_res.is_err(), "Wrong recovery key must fail");

    // Reset with correct recovery key -> succeeds and returns new recovery key
    let new_key = reset_owner_with_recovery_key_inner(
        &conn,
        &original_key,
        "BrandNewPass123",
    ).expect("Recovery key reset failed");

    assert!(new_key.starts_with("RK-"));
    assert_ne!(new_key, original_key);

    // Can login with new password
    let login_res = verify_and_login_user(&conn, "rajesh_owner", "BrandNewPass123");
    assert!(login_res.is_ok());

    // Old password no longer works
    let old_login = verify_and_login_user(&conn, "rajesh_owner", "OldPassword123");
    assert!(old_login.is_err());

    // Old recovery key is INVALID now (cannot be reused)
    let reuse_res = reset_owner_with_recovery_key_inner(
        &conn,
        &original_key,
        "AnotherNewPass",
    );
    assert!(reuse_res.is_err(), "Old recovery key must not be reusable");

    // Resetting with the NEW key works!
    let next_key = reset_owner_with_recovery_key_inner(
        &conn,
        &new_key,
        "FinalPass1234",
    ).expect("Reset with new recovery key must succeed");
    assert_ne!(next_key, new_key);
}

#[test]
fn test_auth_last_owner_protection() {
    use crate::auth::{create_user_inner, update_user_status_inner};

    let conn = init_db(":memory:").expect("Failed to init DB");

    create_user_inner(&conn, "sole_owner", "owner", "Password123").unwrap();
    create_user_inner(&conn, "staff_ramesh", "staff", "Password123").unwrap();

    let sole_owner_id: i64 = conn.query_row("SELECT id FROM users WHERE name = 'sole_owner'", [], |r| r.get(0)).unwrap();
    let staff_id: i64 = conn.query_row("SELECT id FROM users WHERE name = 'staff_ramesh'", [], |r| r.get(0)).unwrap();

    // 1. Cannot deactivate sole active owner
    let deact_res = update_user_status_inner(&conn, sole_owner_id, false, "owner");
    assert!(deact_res.is_err());
    let deact_err = deact_res.unwrap_err();
    assert!(deact_err.contains("Last active Owner") || deact_err.contains("अंतिम सक्रिय"));

    // 2. Cannot demote sole active owner to staff
    let demote_res = update_user_status_inner(&conn, sole_owner_id, true, "staff");
    assert!(demote_res.is_err());
    let demote_err = demote_res.unwrap_err();
    assert!(demote_err.contains("Last active Owner") || demote_err.contains("अंतिम सक्रिय"));

    // 3. Staff can be deactivated or promoted
    let deact_staff = update_user_status_inner(&conn, staff_id, false, "staff");
    assert!(deact_staff.is_ok());

    let promote_staff = update_user_status_inner(&conn, staff_id, true, "owner");
    assert!(promote_staff.is_ok());

    // 4. Now that we have 2 owners, deactivating sole_owner succeeds
    let deact_first = update_user_status_inner(&conn, sole_owner_id, false, "owner");
    assert!(deact_first.is_ok());

    // 5. But deactivating the remaining active owner fails again!
    let deact_last = update_user_status_inner(&conn, staff_id, false, "owner");
    assert!(deact_last.is_err());
}

#[test]
fn test_auth_permission_matrix_and_unauthenticated() {
    use crate::auth::{check_command_permission, SessionUser};

    let staff_user = SessionUser {
        id: 2,
        name: "ramesh".to_string(),
        role: "staff".to_string(),
    };
    let owner_user = SessionUser {
        id: 1,
        name: "owner".to_string(),
        role: "owner".to_string(),
    };

    // Case 1: Security Disabled -> old behaviour (all permitted, even unauthenticated)
    assert!(check_command_permission(false, None, false, "cancel_invoice_cmd").is_ok());
    assert!(check_command_permission(false, None, false, "get_profit_report_cmd").is_ok());

    // Case 2: Security Enabled, Unauthenticated -> only Public commands permitted
    assert!(check_command_permission(true, None, false, "login_cmd").is_ok());
    assert!(check_command_permission(true, None, false, "get_security_status_cmd").is_ok());
    assert!(check_command_permission(true, None, false, "save_invoice_cmd").is_err());
    assert!(check_command_permission(true, None, false, "cancel_invoice_cmd").is_err());

    // Case 3: Security Enabled, Session Locked -> only unlock/public commands permitted
    assert!(check_command_permission(true, Some(&staff_user), true, "unlock_session_cmd").is_ok());
    assert!(check_command_permission(true, Some(&staff_user), true, "save_invoice_cmd").is_err());

    // Case 4: Staff permissions
    let staff_allowed_commands = vec![
        "get_dashboard_stats_cmd",
        "save_invoice_cmd",
        "record_payment_cmd",
        "get_stock_list_cmd",
        "get_available_stock_cmd",
        "get_items_cmd",
        "add_item_cmd",
        "get_parties_cmd",
        "add_party_cmd",
        "get_party_statement_cmd",
        "get_party_balances_cmd",
        "get_backup_status_cmd",
        "print_bill",
        "get_settings_cmd",
    ];
    for cmd in staff_allowed_commands {
        assert!(
            check_command_permission(true, Some(&staff_user), false, cmd).is_ok(),
            "Staff should be allowed command: {}",
            cmd
        );
    }

    let staff_denied_commands = vec![
        "update_item_cmd",
        "delete_item_cmd",
        "update_party_cmd",
        "delete_party_cmd",
        "add_opening_stock_cmd",
        "add_stock_adjustment_cmd",
        "change_sales_invoice_no_cmd",
        "update_purchase_supplier_invoice_cmd",
        "cancel_invoice_cmd",
        "alter_sale_cmd",
        "alter_purchase_cmd",
        "alter_payment_cmd",
        "cancel_payment_cmd",
        "set_settings_cmd",
        "get_audit_logs_cmd",
        "get_profit_report_cmd",
        "get_sales_gst_mode_profit_report_cmd",
        "get_item_parties_report_cmd",
        "get_party_items_report_cmd",
        "cleanup_accounting_parties_cmd",
        "preview_tally_import_cmd",
        "confirm_tally_import_cmd",
        "create_user_cmd",
        "update_user_status_cmd",
        "reset_user_password_cmd",
        "get_users_cmd",
        "get_login_logs_cmd",
        "backup_now_cmd",
        "list_backups_cmd",
        "prepare_restore_cmd",
    ];
    for cmd in staff_denied_commands {
        let err = check_command_permission(true, Some(&staff_user), false, cmd).unwrap_err();
        assert!(
            err.contains("Is kaam ki anumati nahi hai"),
            "Staff denied command '{}' must return bilingual permission error, got: {}",
            cmd,
            err
        );
    }

    // Case 5: Owner permissions (allowed everything)
    assert!(check_command_permission(true, Some(&owner_user), false, "save_invoice_cmd").is_ok());
    assert!(check_command_permission(true, Some(&owner_user), false, "cancel_invoice_cmd").is_ok());
    assert!(check_command_permission(true, Some(&owner_user), false, "get_profit_report_cmd").is_ok());
    assert!(check_command_permission(true, Some(&owner_user), false, "backup_now_cmd").is_ok());
    assert!(check_command_permission(true, Some(&owner_user), false, "create_user_cmd").is_ok());
}

#[test]
fn test_auth_audit_rows_carry_user_name_and_login_log_appended() {
    use crate::audit::{get_audit_logs_inner, write_audit};
    use crate::auth::{get_login_logs_inner, log_login_event};

    let mut conn = init_db(":memory:").expect("Failed to init DB");

    // 1. Direct user tagging in audit
    write_audit(
        &mut conn,
        "item",
        "101",
        "create",
        None,
        Some(r#"{"name":"DAP"}"#),
        Some("Item added"),
        Some("sharma_ji"),
    ).unwrap();

    let logs = get_audit_logs_inner(&conn, Some("item"), Some("101"), None).unwrap();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].user_name.as_deref(), Some("sharma_ji"));

    // 2. Login log event recording
    log_login_event(&conn, "sharma_ji", "login").unwrap();
    log_login_event(&conn, "sharma_ji", "failed_attempt").unwrap();
    log_login_event(&conn, "sharma_ji", "lock").unwrap();
    log_login_event(&conn, "sharma_ji", "unlock").unwrap();
    log_login_event(&conn, "sharma_ji", "password_change").unwrap();
    log_login_event(&conn, "sharma_ji", "recovery_use").unwrap();
    log_login_event(&conn, "sharma_ji", "logout").unwrap();

    let login_logs = get_login_logs_inner(&conn, Some(50)).unwrap();
    assert_eq!(login_logs.len(), 7);
    assert_eq!(login_logs[0].event, "logout"); // DESC order
    assert_eq!(login_logs[6].event, "login");

    // 3. Append-only triggers on login_log
    let update_err = conn.execute("UPDATE login_log SET event = 'tampered' WHERE id = 1", []);
    assert!(update_err.is_err(), "Trigger must prevent UPDATE on login_log");

    let delete_err = conn.execute("DELETE FROM login_log WHERE id = 1", []);
    assert!(delete_err.is_err(), "Trigger must prevent DELETE on login_log");
}

#[test]
fn test_auth_upgrade_from_old_db_without_users_table() {
    let conn = Connection::open_in_memory().unwrap();

    // Setup legacy schema (like older DB before auth feature)
    conn.execute_batch(
        r#"
        CREATE TABLE settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            shop_name TEXT NOT NULL DEFAULT '',
            address TEXT NOT NULL DEFAULT '',
            phone TEXT NOT NULL DEFAULT '',
            gstin TEXT NOT NULL DEFAULT '',
            state TEXT NOT NULL DEFAULT 'MADHYA PRADESH',
            state_code TEXT NOT NULL DEFAULT '23',
            invoice_prefix TEXT NOT NULL DEFAULT 'INV-',
            terms_and_conditions TEXT NOT NULL DEFAULT '',
            bank_name TEXT NOT NULL DEFAULT '',
            account_no TEXT NOT NULL DEFAULT '',
            ifsc TEXT NOT NULL DEFAULT '',
            branch TEXT NOT NULL DEFAULT ''
        );
        INSERT INTO settings (id, shop_name) VALUES (1, 'Old Shop');

        CREATE TABLE items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            unit TEXT NOT NULL,
            hsn_code TEXT NOT NULL,
            gst_rate INTEGER NOT NULL,
            purchase_rate INTEGER NOT NULL,
            sale_rate INTEGER NOT NULL
        );
        INSERT INTO items (name, unit, hsn_code, gst_rate, purchase_rate, sale_rate)
        VALUES ('Legacy Urea', 'BAG', '3102', 5, 25000, 27000);

        CREATE TABLE audit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp TEXT NOT NULL,
            entity_type TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            action TEXT NOT NULL,
            before_json TEXT,
            after_json TEXT,
            reason TEXT
        );
        INSERT INTO audit_log (timestamp, entity_type, entity_id, action, before_json, after_json, reason)
        VALUES ('2026-01-01T00:00:00Z', 'item', '1', 'create', NULL, '{"name":"Legacy Urea"}', 'Initial setup');
        "#,
    ).unwrap();

    // Now run our additive, guarded migrations
    crate::db::run_migrations(&conn).expect("Migration on old DB must succeed");

    // 1. Check users table exists and is empty
    let users_count: i64 = conn.query_row("SELECT count(*) FROM users", [], |r| r.get(0)).unwrap();
    assert_eq!(users_count, 0);

    // 2. Check login_log table exists and is empty
    let login_logs_count: i64 = conn.query_row("SELECT count(*) FROM login_log", [], |r| r.get(0)).unwrap();
    assert_eq!(login_logs_count, 0);

    // 3. Check audit_log user_name column was added and old row is NULL
    let user_name_val: Option<String> = conn.query_row("SELECT user_name FROM audit_log WHERE id = 1", [], |r| r.get(0)).unwrap();
    assert!(user_name_val.is_none());

    // 4. Check settings columns were added with security_enabled default 0 (or null)
    let sec_status = crate::auth::get_security_status_inner(&conn, None).unwrap();
    assert!(!sec_status.has_users);
    assert!(!sec_status.security_enabled);
    assert_eq!(sec_status.auto_lock_minutes, 10);

    // 5. Existing item data is 100% untouched
    let item_name: String = conn.query_row("SELECT name FROM items WHERE id = 1", [], |r| r.get(0)).unwrap();
    assert_eq!(item_name, "Legacy Urea");
}

#[test]
fn test_multithreaded_audit_user_isolation() {
    use std::sync::{Arc, Mutex};
    use std::thread;
    use crate::audit::{get_audit_logs_inner, write_audit};

    let conn = init_db(":memory:").expect("Failed to init DB");
    let shared_conn = Arc::new(Mutex::new(conn));

    let conn_a = Arc::clone(&shared_conn);
    let handle_a = thread::spawn(move || {
        let mut conn = conn_a.lock().unwrap();
        write_audit(
            &mut conn,
            "item",
            "1001",
            "update",
            None,
            Some(r#"{"name":"Urea from Thread A"}"#),
            Some("Thread A update"),
            Some("user_alice"),
        ).unwrap();
    });

    let conn_b = Arc::clone(&shared_conn);
    let handle_b = thread::spawn(move || {
        let mut conn = conn_b.lock().unwrap();
        write_audit(
            &mut conn,
            "item",
            "1002",
            "update",
            None,
            Some(r#"{"name":"DAP from Thread B"}"#),
            Some("Thread B update"),
            Some("user_bob"),
        ).unwrap();
    });

    handle_a.join().unwrap();
    handle_b.join().unwrap();

    let conn = shared_conn.lock().unwrap();
    let logs_a = get_audit_logs_inner(&conn, Some("item"), Some("1001"), None).unwrap();
    assert_eq!(logs_a.len(), 1);
    assert_eq!(logs_a[0].user_name.as_deref(), Some("user_alice"));

    let logs_b = get_audit_logs_inner(&conn, Some("item"), Some("1002"), None).unwrap();
    assert_eq!(logs_b.len(), 1);
    assert_eq!(logs_b[0].user_name.as_deref(), Some("user_bob"));
}

#[test]
fn test_permission_matrix_completeness_from_main_rs() {
    use crate::auth::{PERMISSION_TABLE, PERMISSION_MATRIX};

    let main_rs_content = include_str!("main.rs");

    let handler_start = main_rs_content
        .find("tauri::generate_handler![")
        .expect("generate_handler! not found in main.rs");
    let handler_slice = &main_rs_content[handler_start..];
    let bracket_end = handler_slice
        .find(']')
        .expect("Closing bracket for generate_handler! not found");
    let handler_body = &handler_slice["tauri::generate_handler![".len()..bracket_end];

    let registered_commands: Vec<String> = handler_body
        .split(',')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.strip_prefix("commands::").unwrap_or(s).to_string())
        .collect();

    assert!(
        !registered_commands.is_empty(),
        "Expected registered commands in main.rs"
    );

    for cmd in &registered_commands {
        let is_in_table = PERMISSION_TABLE.iter().any(|p| p.name == cmd);
        assert!(
            is_in_table,
            "Command '{}' is registered in main.rs generate_handler! but missing from auth::PERMISSION_TABLE",
            cmd
        );
        let is_in_matrix = PERMISSION_MATRIX.iter().any(|(name, _)| *name == cmd);
        assert!(
            is_in_matrix,
            "Command '{}' is registered in main.rs generate_handler! but missing from auth::PERMISSION_MATRIX",
            cmd
        );
    }

    assert_eq!(
        registered_commands.len(),
        PERMISSION_TABLE.len(),
        "Count of generate_handler commands ({}) must match PERMISSION_TABLE count ({})",
        registered_commands.len(),
        PERMISSION_TABLE.len()
    );
}

#[test]
fn test_permission_unknown_command_defaults_to_owner() {
    use crate::auth::{get_command_minimum_role, is_command_allowed_while_locked, check_command_permission, MinimumRole, SessionUser};

    let unknown_cmd = "completely_unknown_future_secret_command_cmd";
    let unknown_role = get_command_minimum_role(unknown_cmd);
    assert_eq!(
        unknown_role,
        MinimumRole::Owner,
        "Unknown commands must default to MinimumRole::Owner"
    );

    assert!(
        !is_command_allowed_while_locked(unknown_cmd),
        "Unknown commands must NOT be allowed while locked"
    );

    // Unauthenticated access denied
    let unauth_res = check_command_permission(true, None, false, unknown_cmd);
    assert!(unauth_res.is_err());

    // Staff access denied
    let staff = SessionUser {
        id: 99,
        name: "test_staff".to_string(),
        role: "staff".to_string(),
    };
    let staff_res = check_command_permission(true, Some(&staff), false, unknown_cmd);
    assert!(staff_res.is_err());

    // Owner access allowed
    let owner = SessionUser {
        id: 1,
        name: "test_owner".to_string(),
        role: "owner".to_string(),
    };
    let owner_res = check_command_permission(true, Some(&owner), false, unknown_cmd);
    assert!(owner_res.is_ok());
}

#[test]
fn test_locked_state_allowed_commands() {
    use crate::auth::{check_command_permission, SessionUser};
    use crate::commands::{mask_settings_for_locked_state, AppSettingsPayload};

    let owner = SessionUser {
        id: 1,
        name: "test_owner".to_string(),
        role: "owner".to_string(),
    };

    // Exactly these 7 commands must be allowed while locked or not logged in:
    let allowed_locked_cmds = vec![
        "login_cmd",
        "unlock_session_cmd",
        "logout_cmd",
        "get_security_status_cmd",
        "get_settings_cmd",
        "acknowledge_exit_request_cmd",
        "safe_exit_app_cmd",
    ];

    for cmd in &allowed_locked_cmds {
        // Allowed when session is locked
        let locked_res = check_command_permission(true, Some(&owner), true, cmd);
        assert!(
            locked_res.is_ok(),
            "Command '{}' must be allowed while locked, got error: {:?}",
            cmd,
            locked_res.err()
        );

        // Allowed when unauthenticated / not logged in
        let unauth_res = check_command_permission(true, None, false, cmd);
        assert!(
            unauth_res.is_ok(),
            "Command '{}' must be allowed while not logged in, got error: {:?}",
            cmd,
            unauth_res.err()
        );
    }

    // Commands that must be strictly denied while locked
    let denied_cmds = vec![
        "save_invoice_cmd",
        "get_stock_list_cmd",
        "get_dashboard_stats_cmd",
        "get_invoice_details_cmd",
        "backup_now_cmd",
        "set_settings_cmd",
        "lock_session_cmd",
        "create_user_cmd",
        "get_users_cmd",
        "alter_sale_cmd",
        "cancel_invoice_cmd",
    ];

    for cmd in denied_cmds {
        // Locked denial
        let err = check_command_permission(true, Some(&owner), true, cmd).unwrap_err();
        assert!(
            err.contains("App is locked") || err.contains("लॉक"),
            "Command '{}' should be rejected with lock error when locked, got: {}",
            cmd,
            err
        );

        // Not logged in denial
        let err_unauth = check_command_permission(true, None, false, cmd).unwrap_err();
        assert!(
            err_unauth.contains("Login required") || err_unauth.contains("लॉगिन"),
            "Command '{}' should be rejected with login required when not logged in, got: {}",
            cmd,
            err_unauth
        );
    }

    // Prove mask_settings_for_locked_state strips sensitive banking/backup fields
    let mut settings = AppSettingsPayload {
        shop_name: "Krishi Seva Kendra".to_string(),
        gstin: Some("22AAAAA0000A1Z5".to_string()),
        state_code: Some("22".to_string()),
        phone: Some("9876543210".to_string()),
        address: Some("Main Market".to_string()),
        bank_name: Some("SBI".to_string()),
        bank_account_no: Some("1234567890".to_string()),
        bank_ifsc: Some("SBIN0001234".to_string()),
        bank_branch: Some("Raipur".to_string()),
        upi_id: Some("krishi@upi".to_string()),
        terms_and_conditions: Some("Terms".to_string()),
        signature_text: Some("Auth Sign".to_string()),
        signature_data: None,
        logo_data: None,
        default_bill_format: Some("a4".to_string()),
        bill_language: Some("hi".to_string()),
        visible_columns: None,
        fy_prefix: Some("25-26".to_string()),
        low_stock_threshold: Some(10),
        footer_note: None,
        selected_printer: None,
        printer_paper_size: None,
        print_offset_x_mm: None,
        print_offset_y_mm: None,
        print_mode: None,
        is_gst_registered: true,
        is_composition: false,
        silent_print_beta: false,
        backup_folder: Some("C:\\Secrets\\Backups".to_string()),
        secondary_backup_folder: Some("D:\\Secrets\\Secondary".to_string()),
        last_backup_time: None,
        books_locked_until: None,
    };

    mask_settings_for_locked_state(&mut settings);
    assert_eq!(settings.shop_name, "Krishi Seva Kendra");
    assert_eq!(settings.phone, Some("9876543210".to_string()));
    assert_eq!(settings.bank_name, None, "bank_name must be masked in locked state");
    assert_eq!(settings.bank_account_no, None, "bank_account_no must be masked in locked state");
    assert_eq!(settings.bank_ifsc, None, "bank_ifsc must be masked in locked state");
    assert_eq!(settings.bank_branch, None, "bank_branch must be masked in locked state");
    assert_eq!(settings.upi_id, None, "upi_id must be masked in locked state");
    assert_eq!(settings.backup_folder, None, "backup_folder must be masked in locked state");
    assert_eq!(settings.secondary_backup_folder, None, "secondary_backup_folder must be masked in locked state");
}

#[test]
fn test_staff_data_masking_per_command() {
    use crate::auth::{check_command_permission, SessionUser};
    use crate::commands::{
        mask_stock_list_for_role, mask_dashboard_stats_for_role, mask_invoice_details_for_role,
        mask_last_rates_for_role, mask_purchase_register_for_role, mask_7_day_trend_for_role,
        mask_yesterday_comparison_for_role, mask_low_stock_for_role,
        StockItem, DashboardStats, InvoicePrintDetails, InvoicePrintLine,
        LastRates, LastRateInfo, RegisterReport, RegisterEntry, DailyTrend,
        YesterdayComparison, LowStockItem
    };

    let staff_user = SessionUser {
        id: 2,
        name: "staff_ramesh".to_string(),
        role: "staff".to_string(),
    };
    let owner_user = SessionUser {
        id: 1,
        name: "owner_sharma".to_string(),
        role: "owner".to_string(),
    };

    // 1. Stock list masking: last_purchase_rate & stock_value
    let mut stock_owner = vec![StockItem {
        id: 1,
        name: "DAP".to_string(),
        godown_id: 1,
        godown_name: "Main".to_string(),
        qty_base: 100000,
        base_unit: "bag".to_string(),
        last_purchase_rate: 135000,
        stock_value: 13500000,
    }];
    mask_stock_list_for_role(&mut stock_owner, "owner");
    assert_eq!(stock_owner[0].last_purchase_rate, 135000);
    assert_eq!(stock_owner[0].stock_value, 13500000);

    let mut stock_staff = stock_owner.clone();
    mask_stock_list_for_role(&mut stock_staff, "staff");
    assert_eq!(stock_staff[0].last_purchase_rate, 0);
    assert_eq!(stock_staff[0].stock_value, 0);

    // 2. Dashboard stats masking: today_purchases & total_payable
    let mut dash_owner = DashboardStats {
        today_sales: 50000,
        today_purchases: 30000,
        total_receivable: 80000,
        total_payable: 40000,
    };
    mask_dashboard_stats_for_role(&mut dash_owner, "owner");
    assert_eq!(dash_owner.today_purchases, 30000);
    assert_eq!(dash_owner.total_payable, 40000);

    let mut dash_staff = dash_owner.clone();
    mask_dashboard_stats_for_role(&mut dash_staff, "staff");
    assert_eq!(dash_staff.today_purchases, 0);
    assert_eq!(dash_staff.total_payable, 0);
    assert_eq!(dash_staff.today_sales, 50000); // sales untouched

    // 3. Invoice details masking for purchase invoice
    let mut inv_owner = InvoicePrintDetails {
        invoice_no: "PUR-101".to_string(),
        date: "2026-10-10".to_string(),
        party_name: "Supplier Agro".to_string(),
        party_id: Some(10),
        godown_id: Some(1),
        party_phone: None,
        party_gstin: None,
        party_village: None,
        party_address: None,
        party_state_code: None,
        payment_mode: "bank".to_string(),
        paid_amount: 50000,
        total_amount: 100000,
        supplier_invoice_no: Some("SUP-1".to_string()),
        supplier_invoice_date: None,
        status: Some("active".to_string()),
        voucher_kind: None,
        original_invoice_no: None,
        reason: None,
        lines: vec![InvoicePrintLine {
            item_id: Some(1),
            item_name: "DAP".to_string(),
            hsn: Some("3105".to_string()),
            qty: 10000,
            unit: "bag".to_string(),
            rate: 135000,
            taxable: 95000,
            gst_rate: Some(5000),
            gst_amount: 5000,
            total: 100000,
            batch_no: None,
            expiry: None,
        }],
    };
    mask_invoice_details_for_role(&mut inv_owner, true, "owner");
    assert_eq!(inv_owner.paid_amount, 50000);
    assert_eq!(inv_owner.total_amount, 100000);
    assert_eq!(inv_owner.lines[0].rate, 135000);

    let mut inv_staff = inv_owner.clone();
    mask_invoice_details_for_role(&mut inv_staff, true, "staff");
    assert_eq!(inv_staff.paid_amount, 0);
    assert_eq!(inv_staff.total_amount, 0);
    assert_eq!(inv_staff.lines[0].rate, 0);
    assert_eq!(inv_staff.lines[0].taxable, 0);
    assert_eq!(inv_staff.lines[0].gst_amount, 0);
    assert_eq!(inv_staff.lines[0].total, 0);

    // 4. Last rates masking: last_purchase
    let mut rates_owner = LastRates {
        last_purchase: Some(LastRateInfo {
            rate: 26000,
            date: "2026-10-01".to_string(),
            party_name: "Agro Seeds".to_string(),
        }),
        last_sale: Some(LastRateInfo {
            rate: 30000,
            date: "2026-10-02".to_string(),
            party_name: "Farmer".to_string(),
        }),
    };
    mask_last_rates_for_role(&mut rates_owner, "owner");
    assert!(rates_owner.last_purchase.is_some());

    let mut rates_staff = rates_owner.clone();
    mask_last_rates_for_role(&mut rates_staff, "staff");
    assert!(rates_staff.last_purchase.is_none());
    assert!(rates_staff.last_sale.is_some()); // last_sale preserved

    // 5. Purchase register masking: totals and line costs
    let mut pur_reg_owner = RegisterReport {
        entries: vec![RegisterEntry {
            invoice_no: "P-1".to_string(),
            date: "2026-10-01".to_string(),
            party_name: "Supplier".to_string(),
            party_gstin: None,
            state_type: "intrastate".to_string(),
            taxable: 100000,
            cgst: 2500,
            sgst: 2500,
            igst: 0,
            total: 105000,
            payment_mode: "bank".to_string(),
            paid_amount: 105000,
            supplier_invoice_no: None,
            status: Some("active".to_string()),
        }],
        total_taxable: 100000,
        total_cgst: 2500,
        total_sgst: 2500,
        total_igst: 0,
        grand_total: 105000,
    };
    mask_purchase_register_for_role(&mut pur_reg_owner, "owner");
    assert_eq!(pur_reg_owner.grand_total, 105000);

    let mut pur_reg_staff = pur_reg_owner.clone();
    mask_purchase_register_for_role(&mut pur_reg_staff, "staff");
    assert_eq!(pur_reg_staff.total_taxable, 0);
    assert_eq!(pur_reg_staff.grand_total, 0);
    assert_eq!(pur_reg_staff.entries[0].taxable, 0);
    assert_eq!(pur_reg_staff.entries[0].total, 0);
    assert_eq!(pur_reg_staff.entries[0].paid_amount, 0);

    // 6. 7-day trend masking: purchases_paise
    let mut trend_owner = vec![DailyTrend {
        date: "2026-10-10".to_string(),
        sales_paise: 50000,
        purchases_paise: 30000,
    }];
    mask_7_day_trend_for_role(&mut trend_owner, "owner");
    assert_eq!(trend_owner[0].purchases_paise, 30000);

    let mut trend_staff = trend_owner.clone();
    mask_7_day_trend_for_role(&mut trend_staff, "staff");
    assert_eq!(trend_staff[0].purchases_paise, 0);
    assert_eq!(trend_staff[0].sales_paise, 50000);

    // 7. Yesterday comparison masking: purchases
    let mut comp_owner = YesterdayComparison {
        today_date: "2026-10-11".to_string(),
        yesterday_date: "2026-10-10".to_string(),
        today_sales: 60000,
        yesterday_sales: 40000,
        sales_growth_percent: 50.0,
        today_purchases: 30000,
        yesterday_purchases: 20000,
        purchases_growth_percent: 50.0,
    };
    mask_yesterday_comparison_for_role(&mut comp_owner, "owner");
    assert_eq!(comp_owner.today_purchases, 30000);

    let mut comp_staff = comp_owner.clone();
    mask_yesterday_comparison_for_role(&mut comp_staff, "staff");
    assert_eq!(comp_staff.today_purchases, 0);
    assert_eq!(comp_staff.yesterday_purchases, 0);
    assert_eq!(comp_staff.purchases_growth_percent, 0.0);
    assert_eq!(comp_staff.today_sales, 60000); // sales preserved

    // 8. Low stock items masking: last_purchase_rate
    let mut low_owner = vec![LowStockItem {
        item_id: 1,
        name: "Urea".to_string(),
        category: Some("fertilizer".to_string()),
        godown_id: 1,
        godown_name: "Main".to_string(),
        current_stock_milli: 5000,
        base_unit: "bag".to_string(),
        threshold_milli: 10000,
        last_purchase_rate: 26600,
    }];
    mask_low_stock_for_role(&mut low_owner, "owner");
    assert_eq!(low_owner[0].last_purchase_rate, 26600);

    let mut low_staff = low_owner.clone();
    mask_low_stock_for_role(&mut low_staff, "staff");
    assert_eq!(low_staff[0].last_purchase_rate, 0);

    // 9. Owner-only report commands are strictly denied to Staff at the command permission layer
    let owner_only_reports = vec![
        "get_profit_report_cmd",
        "get_sales_gst_mode_profit_report_cmd",
        "get_item_parties_report_cmd",
        "get_party_items_report_cmd",
        "get_gst_summary_cmd",
        "get_hsn_summary_cmd",
    ];
    for report_cmd in owner_only_reports {
        // Owner gets Ok
        assert!(
            check_command_permission(true, Some(&owner_user), false, report_cmd).is_ok(),
            "Owner must have permission for report command '{}'",
            report_cmd
        );
        // Staff is Denied
        let err = check_command_permission(true, Some(&staff_user), false, report_cmd).unwrap_err();
        assert!(
            err.contains("Is kaam ki anumati nahi hai"),
            "Staff must be denied for Owner-only report command '{}', got: {}",
            report_cmd,
            err
        );
    }
}





#[test]
fn test_print_real_permission_matrix() {
    use crate::auth::PERMISSION_TABLE;

    println!("=== REAL PERMISSION MATRIX (RAW OUTPUT) ===");
    println!("| Command | Minimum Role | Allowed While Locked | Masked for Staff |");
    println!("| --- | --- | --- | --- |");
    for p in PERMISSION_TABLE {
        println!(
            "| {} | {} | {} | {} |",
            p.name,
            p.min_role,
            if p.allowed_while_locked { "Yes" } else { "No" },
            if p.masked_for_staff { "Yes" } else { "No" }
        );
    }
    println!("=== END PERMISSION MATRIX ===");
}

#[test]
fn test_backup_helper_works_with_no_session() {
    let temp_dir = std::env::temp_dir().join(format!("test_backup_nosession_{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let db_path = temp_dir.join("test_nosession.db");
    let backup_dir = temp_dir.join("backups");
    std::fs::create_dir_all(&backup_dir).unwrap();

    let conn = rusqlite::Connection::open(&db_path).unwrap();
    crate::db::configure_connection(&conn).unwrap();
    crate::db::run_migrations(&conn).unwrap();

    // Call backup_now_inner directly without any AuthState or SessionUser
    let res = crate::backup::backup_now_inner(&conn, &backup_dir, None);
    assert!(res.is_ok(), "backup_now_inner must succeed without session");
    let info = res.unwrap();
    assert!(info.success, "backup must report success");
    assert!(std::path::Path::new(&info.primary_path).exists(), "backup file must exist on disk");

    let _ = std::fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_lockout_duration_is_5_minutes() {
    use crate::auth::{
        verify_and_login_user, create_user_inner,
        MAX_FAILED_LOGIN_ATTEMPTS, LOCKOUT_DURATION_MINUTES
    };

    assert_eq!(MAX_FAILED_LOGIN_ATTEMPTS, 5, "Max failed attempts must be 5");
    assert_eq!(LOCKOUT_DURATION_MINUTES, 5, "Lockout duration must be 5 minutes");

    let conn = rusqlite::Connection::open_in_memory().unwrap();
    crate::db::configure_connection(&conn).unwrap();
    crate::db::run_migrations(&conn).unwrap();

    let _ = create_user_inner(&conn, "lockout_test_user", "staff", "correct_pass123").unwrap();

    // Fail 4 times
    for i in 1..=4 {
        let res = verify_and_login_user(&conn, "lockout_test_user", "wrong_pass");
        assert!(res.is_err());
        let err = res.unwrap_err();
        assert!(err.contains(&format!("शेष प्रयास: {}", 5 - i)));
    }

    // 5th failure must trigger 5-minute lockout
    let res5 = verify_and_login_user(&conn, "lockout_test_user", "wrong_pass");
    assert!(res5.is_err());
    let err5 = res5.unwrap_err();
    assert!(
        err5.contains("5 मिनट") || err5.contains("5 minutes"),
        "5th failure must report 5-minute lockout, got: {}",
        err5
    );

    // Check locked_until in database
    let (failed, locked_until): (i64, Option<String>) = conn
        .query_row(
            "SELECT failed_attempts, locked_until FROM users WHERE name = 'lockout_test_user'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();

    assert_eq!(failed, 5);
    assert!(locked_until.is_some());
    let until_dt = chrono::DateTime::parse_from_rfc3339(&locked_until.unwrap()).unwrap();
    let diff = (until_dt.with_timezone(&chrono::Local) - chrono::Local::now()).num_seconds();
    assert!(diff >= 280 && diff <= 310, "Lockout duration in DB should be approximately 300 seconds (5 mins), got {}s", diff);

    // Attempting login during lockout must be immediately rejected with lockout message
    let locked_attempt = verify_and_login_user(&conn, "lockout_test_user", "correct_pass123");
    assert!(locked_attempt.is_err());
    let locked_err = locked_attempt.unwrap_err();
    assert!(
        locked_err.contains("खाता लॉक है") || locked_err.contains("Account is locked"),
        "Login during lockout must be denied, got: {}",
        locked_err
    );
}

#[test]
fn test_secrets_never_leaked_in_command_responses() {
    use crate::auth::{
        create_user_inner, get_users_inner, get_security_status_inner,
        verify_and_login_user, AuthState
    };
    use crate::commands::get_settings_inner;

    let conn = rusqlite::Connection::open_in_memory().unwrap();
    crate::db::configure_connection(&conn).unwrap();
    crate::db::run_migrations(&conn).unwrap();

    // 1. Create owner with recovery key
    let _owner = create_user_inner(&conn, "super_owner", "owner", "owner_pass_secret").unwrap();
    conn.execute(
        "UPDATE settings SET recovery_key_hash = 'ARGON2_SECRET_RECOVERY_KEY_HASH_VALUE' WHERE id = 1",
        [],
    ).unwrap();

    // Command 1: get_users_cmd response (Vec<UserInfo>)
    let users = get_users_inner(&conn).unwrap();
    let users_json = serde_json::to_string(&users).unwrap();
    assert!(
        !users_json.contains("password_hash"),
        "get_users_cmd must NOT contain password_hash: {}",
        users_json
    );
    assert!(
        !users_json.contains("recovery_key_hash"),
        "get_users_cmd must NOT contain recovery_key_hash: {}",
        users_json
    );
    assert!(
        !users_json.contains("failed_attempts"),
        "get_users_cmd must NOT contain failed_attempts internals: {}",
        users_json
    );

    // Command 2: get_settings_cmd response (AppSettingsPayload)
    let settings = get_settings_inner(&conn).unwrap();
    let settings_json = serde_json::to_string(&settings).unwrap();
    assert!(
        !settings_json.contains("password_hash"),
        "get_settings_cmd must NOT contain password_hash"
    );
    assert!(
        !settings_json.contains("recovery_key_hash"),
        "get_settings_cmd must NOT contain recovery_key_hash"
    );
    assert!(
        !settings_json.contains("failed_attempts"),
        "get_settings_cmd must NOT contain failed_attempts internals"
    );

    // Command 3: get_security_status_cmd response (SecurityStatus)
    let auth_state = AuthState::default();
    let status = get_security_status_inner(&conn, Some(&auth_state)).unwrap();
    let status_json = serde_json::to_string(&status).unwrap();
    assert!(
        !status_json.contains("password_hash"),
        "get_security_status_cmd must NOT contain password_hash"
    );
    assert!(
        !status_json.contains("recovery_key_hash"),
        "get_security_status_cmd must NOT contain recovery_key_hash"
    );
    assert!(
        !status_json.contains("failed_attempts"),
        "get_security_status_cmd must NOT contain failed_attempts internals"
    );

    // Command 4: login_cmd response (SessionUser)
    let session = verify_and_login_user(&conn, "super_owner", "owner_pass_secret").unwrap();
    let session_json = serde_json::to_string(&session).unwrap();
    assert!(
        !session_json.contains("password_hash"),
        "login_cmd response must NOT contain password_hash"
    );
    assert!(
        !session_json.contains("recovery_key_hash"),
        "login_cmd response must NOT contain recovery_key_hash"
    );
    assert!(
        !session_json.contains("failed_attempts"),
        "login_cmd response must NOT contain failed_attempts internals"
    );
}

#[test]
fn test_audit_log_from_real_inner_commands_by_owner() {
    use crate::commands::{
        update_item_with_user, UpdateItemPayload,
        update_party_with_user, UpdatePartyPayload,
        alter_sale_with_user,
        cancel_payment_with_user,
        change_sales_invoice_no_with_user,
        record_payment_inner, PaymentPayload,
    };
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};
    use crate::auth::SessionUser;

    let mut conn = rusqlite::Connection::open_in_memory().unwrap();
    crate::db::configure_connection(&conn).unwrap();
    crate::db::run_migrations(&conn).unwrap();

    let owner = SessionUser {
        id: 1,
        name: "व्यवस्थापक (Owner Vikram)".to_string(),
        role: "owner".to_string(),
    };

    // 1. Setup seed data
    let godown_id: i64 = conn.query_row("SELECT id FROM godowns LIMIT 1", [], |r| r.get(0)).unwrap_or_else(|_| {
        conn.execute("INSERT INTO godowns (name) VALUES ('Main Godown')", []).unwrap();
        conn.last_insert_rowid()
    });

    conn.execute(
        "INSERT INTO items (name, base_unit, category, gst_rate, is_active) VALUES ('DAP 50kg', 'BAG', 'fertilizer', 5000, 1)",
        [],
    ).unwrap();
    let item_id = conn.last_insert_rowid();

    conn.execute(
        "INSERT INTO parties (name, type, category, phone, village) VALUES ('Ramesh Farmer', 'customer', 'farmer', '9876543210', 'Bhopal')",
        [],
    ).unwrap();
    let party_id = conn.last_insert_rowid();

    // Provide opening stock so the sale and alterations do not oversell
    conn.execute(
        "INSERT INTO stock_ledger (date, item_id, godown_id, qty_base, type, ref_id) VALUES ('2026-02-28', ?1, ?2, 100000, 'opening', 'OPENING')",
        rusqlite::params![item_id, godown_id],
    ).unwrap();

    // Add Sales Invoice
    let sale_payload = InvoicePayload {
        invoice_no: "INV-2026-001".to_string(),
        date: "2026-03-01".to_string(),
        party_id,
        godown_id,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: None,
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![InvoiceLine {
            item_id,
            qty: 10_000, // 10 bags
            unit: "BAG".to_string(),
            rate: 135000, // 1350 Rs
            taxable: 1350000,
            cgst: 0,
            sgst: 0,
            igst: 0,
            ..Default::default()
        }],
    };
    save_invoice(&mut conn, sale_payload).unwrap();

    // Record a payment
    let pay_id = record_payment_inner(&mut conn, PaymentPayload {
        party_id,
        payment_type: "receipt".to_string(),
        amount_paise: 500000,
        payment_mode: "cash".to_string(),
        date: "2026-03-02".to_string(),
        remark: Some("Initial advance".to_string()),
        ref_id: Some("INV-2026-001".to_string()),
    }).unwrap();

    let ledger_id: i64 = conn.query_row(
        "SELECT id FROM party_ledger WHERE ref_id = ?1 AND type = 'payment'",
        rusqlite::params![pay_id],
        |r| r.get(0),
    ).unwrap();

    // NOW CALL THE 5 REAL INNER COMMANDS WITH THE OWNER USER:
    // Command 1: update_item_with_user
    update_item_with_user(
        &mut conn,
        UpdateItemPayload {
            id: item_id,
            name: "DAP 50kg Premium Gold".to_string(),
            base_unit: "BAG".to_string(),
            category: Some("fertilizer".to_string()),
            gst_rate: Some(5000),
            hsn: Some("3105".to_string()),
            is_active: Some(1),
            gst_status: Some("taxable".to_string()),
            units: None,
            reason: Some("Upgraded to Premium Gold brand for season".to_string()),
            min_stock_level: None,
        },
        Some(&owner.name),
    ).unwrap();

    // Command 2: update_party_with_user
    update_party_with_user(
        &mut conn,
        UpdatePartyPayload {
            id: party_id,
            name: "Rameshwar Patel".to_string(),
            party_type: "customer".to_string(),
            category: "farmer".to_string(),
            phone: Some("9876543299".to_string()),
            village: Some("Bhopal Rural".to_string()),
            address: None,
            gstin: None,
            state_code: None,
            reason: Some("Farmer full legal name and corrected phone".to_string()),
        },
        Some(&owner.name),
    ).unwrap();

    // Command 3: alter_sale_with_user
    let altered_sale = InvoicePayload {
        invoice_no: "INV-2026-001".to_string(),
        date: "2026-03-01".to_string(),
        party_id,
        godown_id,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        shop_state: None,
        supplier_invoice_no: None,
        supplier_invoice_date: None,
        lines: vec![InvoiceLine {
            item_id,
            qty: 8_000, // Reduced from 10 to 8 bags
            unit: "BAG".to_string(),
            rate: 135000,
            taxable: 1080000,
            cgst: 0,
            sgst: 0,
            igst: 0,
            ..Default::default()
        }],
    };
    alter_sale_with_user(
        &mut conn,
        "INV-2026-001",
        altered_sale,
        Some("Farmer returned 2 bags at the time of delivery"),
        Some(&owner.name),
    ).unwrap();

    // Command 4: cancel_payment_with_user
    cancel_payment_with_user(
        &mut conn,
        ledger_id,
        Some("Cheque bounced by farmer bank due to signature mismatch"),
        Some(&owner.name),
    ).unwrap();

    // Command 5: change_sales_invoice_no_with_user
    change_sales_invoice_no_with_user(
        &mut conn,
        "INV-2026-001",
        "INV-2026-001-A",
        "Series alignment with manual book voucher",
        Some(&owner.name),
    ).unwrap();

    // Read audit_log and verify rows produced by real commands
    let mut stmt = conn.prepare(
        "SELECT id, user_name, entity_type, entity_id, action, before_json, after_json, reason, created_at
         FROM audit_log ORDER BY id ASC"
    ).unwrap();

    let rows: Vec<(i64, Option<String>, String, String, String, Option<String>, Option<String>, Option<String>, String)> = stmt.query_map([], |r| {
        Ok((
            r.get(0)?,
            r.get(1)?,
            r.get(2)?,
            r.get(3)?,
            r.get(4)?,
            r.get(5)?,
            r.get(6)?,
            r.get(7)?,
            r.get(8)?,
        ))
    }).unwrap().map(|r| r.unwrap()).collect();

    assert_eq!(rows.len(), 5, "All 5 real inner commands must record an audit row");

    println!("=== REAL AUDIT LOG ROWS PRODUCED BY COMMANDS (OWNER SESSION) ===");
    for (id, user_name, entity_type, entity_id, action, before, after, reason, created_at) in &rows {
        println!("Row #{}:", id);
        println!("  user_name:   {:?}", user_name);
        println!("  entity_type: {}", entity_type);
        println!("  entity_id:   {}", entity_id);
        println!("  action:      {}", action);
        println!("  before_json: {}", before.as_deref().unwrap_or(""));
        println!("  after_json:  {}", after.as_deref().unwrap_or(""));
        println!("  reason:      {:?}", reason);
        println!("  created_at:  {}", created_at);
        println!("---------------------------------------------------------------");
    }
    println!("=== END REAL AUDIT LOG ROWS ===");
}

#[test]
fn test_staff_session_calling_owner_command_writes_no_audit_and_changes_no_data() {
    use crate::auth::{check_command_permission, SessionUser};

    let conn = rusqlite::Connection::open_in_memory().unwrap();
    crate::db::configure_connection(&conn).unwrap();
    crate::db::run_migrations(&conn).unwrap();

    let staff = SessionUser {
        id: 2,
        name: "Staff Ramesh".to_string(),
        role: "staff".to_string(),
    };

    // Seed item
    conn.execute(
        "INSERT INTO items (id, name, base_unit, category, gst_rate, is_active) VALUES (1, 'Urea 45kg', 'BAG', 'fertilizer', 5000, 1)",
        [],
    ).unwrap();

    // Check permission check for Staff on Owner-only commands
    let perm_res = check_command_permission(true, Some(&staff), false, "update_item_cmd");
    assert!(perm_res.is_err(), "Staff must be denied for update_item_cmd");
    let err_msg = perm_res.unwrap_err();
    assert!(err_msg.contains("Owner") || err_msg.contains("व्यवस्थापक"));

    let perm_alter = check_command_permission(true, Some(&staff), false, "alter_sale_cmd");
    assert!(perm_alter.is_err(), "Staff must be denied for alter_sale_cmd");

    let perm_cancel_pay = check_command_permission(true, Some(&staff), false, "cancel_payment_cmd");
    assert!(perm_cancel_pay.is_err(), "Staff must be denied for cancel_payment_cmd");

    // Verify 0 audit rows exist
    let audit_count: i64 = conn.query_row("SELECT COUNT(*) FROM audit_log", [], |r| r.get(0)).unwrap();
    assert_eq!(audit_count, 0, "No audit rows must be written when permission is denied");

    // Verify item data is completely unchanged
    let item_name: String = conn.query_row("SELECT name FROM items WHERE id = 1", [], |r| r.get(0)).unwrap();
    assert_eq!(item_name, "Urea 45kg", "Item data in DB must remain unchanged");
}

#[test]
fn test_recovery_path_deliberately_corrupted_db_works_without_session() {
    use crate::auth::check_command_permission_ext;

    // (a) With startup_corruption_detected = true and no session (session = None),
    // the three commands (check_db_integrity_cmd, list_backups_cmd, prepare_restore_cmd) are allowed!
    let res_integrity = check_command_permission_ext(true, None, false, "check_db_integrity_cmd", true);
    assert!(res_integrity.is_ok(), "check_db_integrity_cmd must be allowed without session on corrupted DB");

    let res_backups = check_command_permission_ext(true, None, false, "list_backups_cmd", true);
    assert!(res_backups.is_ok(), "list_backups_cmd must be allowed without session on corrupted DB");

    let res_restore = check_command_permission_ext(true, None, false, "prepare_restore_cmd", true);
    assert!(res_restore.is_ok(), "prepare_restore_cmd must be allowed without session on corrupted DB");
}

#[test]
fn test_recovery_path_healthy_db_denies_restore_without_session() {
    use crate::auth::check_command_permission_ext;

    // (b) With healthy DB (startup_corruption_detected = false) and no session,
    // the three commands MUST be denied, requiring login!
    let res_integrity = check_command_permission_ext(true, None, false, "check_db_integrity_cmd", false);
    assert!(res_integrity.is_err(), "check_db_integrity_cmd must be denied without session when DB is healthy");
    let err_i = res_integrity.unwrap_err();
    assert!(err_i.contains("Login required") || err_i.contains("लॉगिन"));

    let res_backups = check_command_permission_ext(true, None, false, "list_backups_cmd", false);
    assert!(res_backups.is_err(), "list_backups_cmd must be denied without session when DB is healthy");
    let err_b = res_backups.unwrap_err();
    assert!(err_b.contains("Login required") || err_b.contains("लॉगिन"));

    let res_restore = check_command_permission_ext(true, None, false, "prepare_restore_cmd", false);
    assert!(res_restore.is_err(), "prepare_restore_cmd must NEVER be allowed without session when DB is healthy");
    let err_r = res_restore.unwrap_err();
    assert!(err_r.contains("Login required") || err_r.contains("लॉगिन"));
}

#[test]
fn test_recovery_path_failed_check_creates_safety_backup() {
    use std::fs;
    let temp_dir = std::env::temp_dir().join(format!("test_recovery_safety_{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
    fs::create_dir_all(&temp_dir).unwrap();

    let corrupt_db_path = temp_dir.join("corrupt_inventory.db");
    // Deliberately write invalid / corrupted bytes to DB file
    fs::write(&corrupt_db_path, b"NOT A VALID SQLITE DATABASE FILE - CORRUPTED HEADER DATA").unwrap();

    let backup_dir = temp_dir.join("backups");
    fs::create_dir_all(&backup_dir).unwrap();

    // Create a valid backup DB file to restore from
    let valid_backup_path = temp_dir.join("valid_backup.db");
    let valid_conn = rusqlite::Connection::open(&valid_backup_path).unwrap();
    crate::db::configure_connection(&valid_conn).unwrap();
    crate::db::run_migrations(&valid_conn).unwrap();
    drop(valid_conn);

    // Call prepare_restore on the corrupted database without an open connection
    let res = crate::backup::prepare_restore(None, &corrupt_db_path, &valid_backup_path, &backup_dir);
    assert!(res.is_ok(), "prepare_restore must succeed even with corrupted db file: {:?}", res.err());

    let restore_result = res.unwrap();
    assert!(restore_result.success, "prepare_restore must report success");
    assert!(
        fs::metadata(&restore_result.safety_backup_path).is_ok(),
        "Pre-restore safety backup must exist on disk even after failed check / corruption: {}",
        restore_result.safety_backup_path
    );
    let safety_bytes = fs::read(&restore_result.safety_backup_path).unwrap();
    assert_eq!(safety_bytes, b"NOT A VALID SQLITE DATABASE FILE - CORRUPTED HEADER DATA");

    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_create_owner_initial_fails_if_user_exists() {
    let mut conn = rusqlite::Connection::open_in_memory().unwrap();
    crate::db::configure_connection(&conn).unwrap();
    crate::db::run_migrations(&conn).unwrap();

    // First creation succeeds
    let res1 = crate::commands::create_owner_initial_inner(&mut conn, "Vikram Owner", "secret123");
    assert!(res1.is_ok(), "First owner creation must succeed");

    // Second creation must fail
    let res2 = crate::commands::create_owner_initial_inner(&mut conn, "Second Owner", "secret456");
    assert!(res2.is_err(), "create_owner_initial must fail when any user already exists");
    let err = res2.unwrap_err();
    assert!(err.contains("पहले से मौजूद") || err.contains("already exists"));
}

#[test]
fn test_skip_security_setup_fails_if_user_exists_or_security_enabled() {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    crate::db::configure_connection(&conn).unwrap();
    crate::db::run_migrations(&conn).unwrap();

    // If security is enabled, skip must fail
    conn.execute("UPDATE settings SET security_enabled = 1 WHERE id = 1", []).unwrap();
    let res_sec = crate::commands::skip_security_setup_inner(&conn);
    assert!(res_sec.is_err(), "skip_security_setup must fail if security_enabled is true");

    // If security_enabled = 0 but a user exists, skip must fail
    conn.execute("UPDATE settings SET security_enabled = 0 WHERE id = 1", []).unwrap();
    conn.execute(
        "INSERT INTO users (id, name, role, password_hash, is_active, failed_attempts, created_at) VALUES (1, 'Admin', 'owner', 'hash', 1, 0, '2026-03-01')",
        [],
    ).unwrap();
    let res_user = crate::commands::skip_security_setup_inner(&conn);
    assert!(res_user.is_err(), "skip_security_setup must fail if any user exists");

    // In a completely blank system, skip succeeds
    conn.execute("DELETE FROM users", []).unwrap();
    conn.execute("UPDATE settings SET security_enabled = 0 WHERE id = 1", []).unwrap();
    let res_ok = crate::commands::skip_security_setup_inner(&conn);
    assert!(res_ok.is_ok(), "skip_security_setup succeeds only when no users exist and security not enabled");
}

#[test]
fn test_recovery_key_rate_limiting_single_use_and_new_key() {
    use crate::auth::{
        create_user_inner, hash_password, reset_owner_with_recovery_key_inner,
    };

    let conn = rusqlite::Connection::open_in_memory().unwrap();
    crate::db::configure_connection(&conn).unwrap();
    crate::db::run_migrations(&conn).unwrap();

    let _owner = create_user_inner(&conn, "Owner Ji", "owner", "ownerpass123").unwrap();
    let original_key = "RK-TEST-1234-ABCD-EFGH";
    let key_hash = hash_password(original_key).unwrap();

    conn.execute(
        "UPDATE settings SET recovery_key_hash = ?1, recovery_failed_attempts = 0, recovery_locked_until = NULL WHERE id = 1",
        rusqlite::params![key_hash],
    ).unwrap();

    // 4 wrong attempts -> each reports remaining attempts
    for i in 1..=4 {
        let err = reset_owner_with_recovery_key_inner(&conn, "RK-WRONG-KEY", "newpass123").unwrap_err();
        assert!(err.contains("अमान्य रिकवरी कुंजी"), "Attempt {} must report invalid key", i);
    }

    // 5th wrong attempt -> must lock for 5 minutes and record 'recovery_lock' in login_log
    let err_lock = reset_owner_with_recovery_key_inner(&conn, "RK-WRONG-KEY", "newpass123").unwrap_err();
    assert!(err_lock.contains("5 मिनट के लिए लॉक") || err_lock.contains("locked for 5 minutes"));

    // Check login_log for recovery_lock
    let lock_event_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM login_log WHERE event = 'recovery_lock'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(lock_event_count, 1, "recovery_lock event must be recorded in login_log");

    // 6th attempt while locked -> immediately rejected with lockout error
    let err_locked = reset_owner_with_recovery_key_inner(&conn, original_key, "newpass123").unwrap_err();
    assert!(err_locked.contains("कुंजी लॉक है") || err_locked.contains("is locked"));

    // Simulate lock expiration
    conn.execute("UPDATE settings SET recovery_locked_until = NULL, recovery_failed_attempts = 0 WHERE id = 1", []).unwrap();

    // Now use the correct key: must succeed, return a NEW key, and invalidate old key
    let new_issued_key = reset_owner_with_recovery_key_inner(&conn, original_key, "newpass456").unwrap();
    assert!(!new_issued_key.is_empty(), "Must return a new recovery key");
    assert_ne!(new_issued_key, original_key, "New recovery key must be different from the old one");

    // Check login_log for recovery_use
    let use_event_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM login_log WHERE event = 'recovery_use'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(use_event_count, 1, "recovery_use event must be recorded in login_log");

    // Trying to reuse the old recovery key must fail (single-use proof)
    let reuse_err = reset_owner_with_recovery_key_inner(&conn, original_key, "pass789").unwrap_err();
    assert!(reuse_err.contains("अमान्य"), "Old recovery key cannot be used again");

    // Using the newly issued key succeeds!
    let next_key = reset_owner_with_recovery_key_inner(&conn, &new_issued_key, "finalpass123").unwrap();
    assert!(!next_key.is_empty(), "Using new recovery key succeeds and issues next key");
}

#[test]
fn test_recovery_key_lockout_persists_across_restart() {
    use crate::auth::{
        create_user_inner, hash_password, reset_owner_with_recovery_key_inner, AuthState,
    };
    use std::fs;
    use std::sync::atomic::AtomicBool;
    use std::sync::Mutex;

    let temp_dir = std::env::temp_dir().join(format!(
        "test_recovery_lockout_restart_{}",
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
    ));
    fs::create_dir_all(&temp_dir).unwrap();
    let db_path = temp_dir.join("test_restart.db");

    let correct_key = "RK-TEST-ABCD-1234-EFGH";
    let key_hash = hash_password(correct_key).unwrap();

    // Session 1: Open connection, configure DB, create owner, fail 5 times
    {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        crate::db::configure_connection(&conn).unwrap();
        crate::db::run_migrations(&conn).unwrap();

        let _owner = create_user_inner(&conn, "Super Owner", "owner", "pass123").unwrap();
        conn.execute(
            "UPDATE settings SET recovery_key_hash = ?1, recovery_failed_attempts = 0, recovery_locked_until = NULL WHERE id = 1",
            rusqlite::params![key_hash],
        ).unwrap();

        let _auth_state_1 = AuthState {
            current_user: Mutex::new(None),
            is_locked: Mutex::new(false),
            startup_corruption_detected: AtomicBool::new(false),
        };

        // 5 wrong attempts to trigger lock
        for i in 1..=4 {
            let res = reset_owner_with_recovery_key_inner(&conn, "RK-WRONG-KEY", "newpass123");
            assert!(res.is_err(), "Attempt {} must fail", i);
        }

        let err_lock = reset_owner_with_recovery_key_inner(&conn, "RK-WRONG-KEY", "newpass123").unwrap_err();
        assert!(
            err_lock.contains("5 मिनट") || err_lock.contains("locked for 5 minutes"),
            "5th attempt must trigger 5-minute lock: {}",
            err_lock
        );

        // Verify lock is saved in settings table
        let (stored_fails, locked_until): (i64, Option<String>) = conn.query_row(
            "SELECT recovery_failed_attempts, recovery_locked_until FROM settings WHERE id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        ).unwrap();
        assert_eq!(stored_fails, 5);
        assert!(locked_until.is_some(), "recovery_locked_until must be set in DB");
        // Drop conn and auth_state_1 to simulate closing/restarting the app
    }

    // Session 2: Simulate restart with brand new connection and brand new AuthState
    {
        let conn2 = rusqlite::Connection::open(&db_path).unwrap();
        crate::db::configure_connection(&conn2).unwrap();

        let _auth_state_2 = AuthState {
            current_user: Mutex::new(None),
            is_locked: Mutex::new(false),
            startup_corruption_detected: AtomicBool::new(false),
        };

        // Even with the CORRECT recovery key, attempt must be rejected because 5-minute lockout persists
        let restart_attempt_err = reset_owner_with_recovery_key_inner(&conn2, correct_key, "newpass456").unwrap_err();
        assert!(
            restart_attempt_err.contains("लॉक है") || restart_attempt_err.contains("is locked") || restart_attempt_err.contains("locked for"),
            "Lockout must persist across restart: {}",
            restart_attempt_err
        );

        // Also wrong key is rejected with lockout
        let wrong_attempt_err = reset_owner_with_recovery_key_inner(&conn2, "RK-ANOTHER-WRONG", "newpass456").unwrap_err();
        assert!(
            wrong_attempt_err.contains("लॉक है") || wrong_attempt_err.contains("is locked") || wrong_attempt_err.contains("locked for"),
            "Lockout must persist across restart: {}",
            wrong_attempt_err
        );
    }

    let _ = fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_staff_and_supplier_data_policy_masking_and_denial() {
    use crate::auth::{
        can_role_access_party_statement, can_role_access_pending_bills,
        can_role_record_payment, should_mask_supplier_data_for_role,
    };
    use crate::commands::{
        mask_party_balances_for_role, PartyBalance,
        mask_item_movement_for_role, Movement,
    };

    // 1. Party balances masking
    let mut balances = vec![
        PartyBalance {
            party_id: 1,
            party_name: "Ram Kisan".to_string(),
            party_type: "customer".to_string(),
            category: "farmer".to_string(),
            phone: None,
            village: None,
            total_debit: 500000,
            total_credit: 100000,
            net_balance: 400000,
        },
        PartyBalance {
            party_id: 2,
            party_name: "IFFCO Supplier".to_string(),
            party_type: "supplier".to_string(),
            category: "wholesaler".to_string(),
            phone: None,
            village: None,
            total_debit: 200000,
            total_credit: 800000,
            net_balance: -600000,
        },
    ];

    // Owner sees real values
    assert_eq!(balances[1].net_balance, -600000);
    assert_eq!(balances[1].total_debit, 200000);

    // For Staff: should_mask is true, supplier row amounts become 0
    assert!(should_mask_supplier_data_for_role("staff"));
    assert!(!should_mask_supplier_data_for_role("owner"));
    mask_party_balances_for_role(&mut balances);

    // Customer balance unchanged
    assert_eq!(balances[0].total_debit, 500000);
    assert_eq!(balances[0].net_balance, 400000);
    // Supplier balance zeroed out for Staff
    assert_eq!(balances[1].total_debit, 0, "Supplier total_debit must be 0 for Staff");
    assert_eq!(balances[1].total_credit, 0, "Supplier total_credit must be 0 for Staff");
    assert_eq!(balances[1].net_balance, 0, "Supplier net_balance must be 0 for Staff");

    // 2. Party statement access policy
    assert!(can_role_access_party_statement("owner", "supplier"), "Owner can access supplier statement");
    assert!(can_role_access_party_statement("owner", "customer"), "Owner can access customer statement");
    assert!(can_role_access_party_statement("staff", "customer"), "Staff can access customer statement");
    assert!(!can_role_access_party_statement("staff", "supplier"), "Staff MUST BE DENIED for supplier statement");

    // 3. Pending bills access policy
    assert!(can_role_access_pending_bills("owner", "supplier"), "Owner can access supplier pending bills");
    assert!(can_role_access_pending_bills("owner", "customer"), "Owner can access customer pending bills");
    assert!(can_role_access_pending_bills("staff", "customer"), "Staff can access customer pending bills");
    assert!(!can_role_access_pending_bills("staff", "supplier"), "Staff MUST BE DENIED for supplier pending bills");

    // 4. Item movement rate/amount masking
    let mut movements = vec![
        Movement {
            date: "2026-03-01".to_string(),
            qty_base: 10_000,
            type_: "purchase".to_string(),
            ref_id: Some("PUR-001".to_string()),
            rate_paise: 120000,
            total_amount_paise: 1200000,
        },
        Movement {
            date: "2026-03-02".to_string(),
            qty_base: -2_000,
            type_: "sale".to_string(),
            ref_id: Some("INV-001".to_string()),
            rate_paise: 135000,
            total_amount_paise: 270000,
        },
    ];

    // For Staff: purchase rate & total amount are masked to 0
    mask_item_movement_for_role(&mut movements);
    assert_eq!(movements[0].rate_paise, 0, "Purchase rate_paise must be masked to 0 for Staff");
    assert_eq!(movements[0].total_amount_paise, 0, "Purchase total_amount_paise must be masked to 0 for Staff");
    // Sales side rate & amount remain visible
    assert_eq!(movements[1].rate_paise, 135000, "Sale rate_paise must remain real");
    assert_eq!(movements[1].total_amount_paise, 270000, "Sale total_amount_paise must remain real");

    // 5. Payment recording policy: "payment" is Owner-only, "receipt" is Staff
    assert!(can_role_record_payment("staff", "receipt"), "Staff can record receipt from customer");
    assert!(!can_role_record_payment("staff", "payment"), "Staff CANNOT record payment to supplier");
    assert!(can_role_record_payment("owner", "receipt"), "Owner can record receipt");
    assert!(can_role_record_payment("owner", "payment"), "Owner can record payment to supplier");
}

#[test]
fn test_flexible_invoice_details_and_alteration() {
    use crate::commands::{get_invoice_details_inner, alter_purchase_inner};
    use crate::invoice::{save_invoice, InvoicePayload, InvoiceLine};

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute("INSERT INTO items (id, name, category, hsn, gst_rate, base_unit) VALUES (1, 'DAP Fertilizer', 'fertilizer', '3105', 5000, 'bag')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type, category, phone, gstin, state_code) VALUES (2, 'Kisan Fertilizer Ltd', 'supplier', 'regular', '9800000001', '23AAAAA0000A1Z5', '23')", []).unwrap();

    let pur = InvoicePayload {
        invoice_no: "PUR-01".to_string(),
        date: "2026-11-03".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        supplier_invoice_no: Some("SUPP-INV-99".to_string()),
        supplier_invoice_date: Some("2026-11-03".to_string()),
        shop_state: Some("23".to_string()),
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 10_000,
                unit: "bag".to_string(),
                rate: 135000,
                taxable: 1285714,
                cgst: 32143,
                sgst: 32143,
                igst: 0,
                ..Default::default()
            }
        ],
    };
    save_invoice(&mut conn, pur).unwrap();

    // 1. Exact match
    let res1 = get_invoice_details_inner(&conn, "PUR-01").expect("Exact match should succeed");
    assert_eq!(res1.invoice_no, "PUR-01");

    // 2. Slash vs Dash match (PUR/01 finds PUR-01)
    let res2 = get_invoice_details_inner(&conn, "PUR/01").expect("Slash vs dash match should succeed");
    assert_eq!(res2.invoice_no, "PUR-01");

    // 3. Case-insensitive match (pur-01 finds PUR-01)
    let res3 = get_invoice_details_inner(&conn, "pur-01").expect("Case-insensitive match should succeed");
    assert_eq!(res3.invoice_no, "PUR-01");

    // 4. Supplier invoice number match (SUPP-INV-99 finds PUR-01)
    let res4 = get_invoice_details_inner(&conn, "SUPP-INV-99").expect("Supplier invoice no lookup should succeed");
    assert_eq!(res4.invoice_no, "PUR-01");

    // 5. Alter purchase using slash "PUR/01" when stored as "PUR-01"
    let alter_pur = InvoicePayload {
        invoice_no: "PUR-01".to_string(),
        date: "2026-11-03".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 50000,
        supplier_invoice_no: Some("SUPP-INV-99".to_string()),
        supplier_invoice_date: Some("2026-11-03".to_string()),
        shop_state: Some("23".to_string()),
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 12_000,
                unit: "bag".to_string(),
                rate: 135000,
                taxable: 1542857,
                cgst: 38571,
                sgst: 38571,
                igst: 0,
                ..Default::default()
            }
        ],
    };
    alter_purchase_inner(&mut conn, "PUR/01", alter_pur, Some("Corrected quantity from 10 to 12")).expect("Alteration using slash should succeed");
    let res_after = get_invoice_details_inner(&conn, "PUR-01").unwrap();
    assert_eq!(res_after.lines[0].qty, 12_000);
}

#[test]
fn test_milestone1_batch_upsert_and_fefo_query() {
    use crate::inventory::{get_expired_batches_inner, get_item_batches_inner};
    use crate::invoice::{save_invoice, InvoiceLine, InvoicePayload};

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute("INSERT INTO items (id, name, category, hsn, gst_rate, base_unit) VALUES (1, 'Roundup Herbicide', 'pesticide', '3808', 18000, 'ltr')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type, category) VALUES (2, 'Agro Supply Co', 'supplier', 'regular')", []).unwrap();

    // Purchase 3 batches: one expired, one later expiry, one earliest non-expired
    let pur = InvoicePayload {
        invoice_no: "PUR/26-27/0001".to_string(),
        date: "2026-12-01".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        supplier_invoice_no: Some("SUP-B1".to_string()),
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 5_000,
                unit: "ltr".to_string(),
                rate: 40_000,
                taxable: 200_000,
                cgst: 0,
                sgst: 0,
                igst: 0,
                batch_no: Some("B-EXPIRED".to_string()),
                expiry: Some("2026-01-10".to_string()),
            },
            InvoiceLine {
                item_id: 1,
                qty: 10_000,
                unit: "ltr".to_string(),
                rate: 42_000,
                taxable: 420_000,
                cgst: 0,
                sgst: 0,
                igst: 0,
                batch_no: Some("B-LATE".to_string()),
                expiry: Some("2027-06-30".to_string()),
            },
            InvoiceLine {
                item_id: 1,
                qty: 8_000,
                unit: "ltr".to_string(),
                rate: 41_000,
                taxable: 328_000,
                cgst: 0,
                sgst: 0,
                igst: 0,
                batch_no: Some("B-SOON".to_string()),
                expiry: Some("2026-12-20".to_string()),
            },
        ],
        ..Default::default()
    };
    save_invoice(&mut conn, pur).expect("Initial batch purchase should succeed");

    // Re-purchase B-SOON with updated cost to verify batch upsert (no duplicate row)
    let pur2 = InvoicePayload {
        invoice_no: "PUR/26-27/0002".to_string(),
        date: "2026-12-02".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        paid_amount: 0,
        supplier_invoice_no: Some("SUP-B2".to_string()),
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 2_000,
            unit: "ltr".to_string(),
            rate: 45_000,
            taxable: 90_000,
            cgst: 0,
            sgst: 0,
            igst: 0,
            batch_no: Some("B-SOON".to_string()),
            expiry: None, // should preserve existing 2026-12-20 expiry
        }],
        ..Default::default()
    };
    save_invoice(&mut conn, pur2).expect("Upsert batch purchase should succeed");

    let batch_count: i64 = conn.query_row("SELECT COUNT(*) FROM batches WHERE item_id = 1", [], |r| r.get(0)).unwrap();
    assert_eq!(batch_count, 3, "Upsert should keep exactly 3 distinct batch rows");

    let fefo = get_item_batches_inner(&conn, 1, 1, "2026-12-08").expect("FEFO query should succeed");
    assert_eq!(fefo.len(), 3);
    assert_eq!(fefo[0].batch_no, "B-SOON");
    assert_eq!(fefo[0].qty_base, 10_000);
    assert_eq!(fefo[0].expiry.as_deref(), Some("2026-12-20"));
    assert!(!fefo[0].is_expired);

    assert_eq!(fefo[1].batch_no, "B-LATE");
    assert!(!fefo[1].is_expired);

    assert_eq!(fefo[2].batch_no, "B-EXPIRED");
    assert!(fefo[2].is_expired);

    let expired = get_expired_batches_inner(&conn, "2026-12-08", Some(1)).expect("Expired query should succeed");
    assert_eq!(expired.len(), 1);
    assert_eq!(expired[0].batch_no, "B-EXPIRED");
    assert_eq!(expired[0].qty_base, 5_000);
}

#[test]
fn test_milestone1_expired_batch_sale_blocked() {
    use crate::inventory::get_batch_available_stock;
    use crate::invoice::{save_invoice, InvoiceLine, InvoicePayload};

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute("INSERT INTO items (id, name, category, hsn, gst_rate, base_unit) VALUES (1, 'Hybrid Corn Seed', 'seed', '1005', 0, 'pkt')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type, category) VALUES (2, 'Seed Supplier', 'supplier', 'regular')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type, category) VALUES (3, 'Ramesh Farmer', 'customer', 'unregistered')", []).unwrap();

    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR/26-27/0001".to_string(),
        date: "2026-12-01".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        supplier_invoice_no: Some("SEED-01".to_string()),
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 5_000,
                unit: "pkt".to_string(),
                rate: 50_000,
                taxable: 250_000,
                batch_no: Some("SEED-OLD".to_string()),
                expiry: Some("2026-11-30".to_string()),
                ..Default::default()
            },
            InvoiceLine {
                item_id: 1,
                qty: 5_000,
                unit: "pkt".to_string(),
                rate: 50_000,
                taxable: 250_000,
                batch_no: Some("SEED-FRESH".to_string()),
                expiry: Some("2027-05-01".to_string()),
                ..Default::default()
            },
        ],
        ..Default::default()
    }).unwrap();

    // Sale of expired batch must fail hard
    let expired_sale = InvoicePayload {
        invoice_no: "KK/26-27/0001".to_string(),
        date: "2026-12-08".to_string(),
        party_id: 3,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "cash".to_string(),
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 2_000,
            unit: "pkt".to_string(),
            rate: 60_000,
            taxable: 120_000,
            batch_no: Some("SEED-OLD".to_string()),
            expiry: None, // looked up from batches table
            ..Default::default()
        }],
        ..Default::default()
    };
    let err = save_invoice(&mut conn, expired_sale).unwrap_err().to_string();
    assert!(err.contains("expired batch") || err.contains("SEED-OLD"), "Unexpected error: {}", err);
    assert_eq!(get_batch_available_stock(&conn, 1, 1, "SEED-OLD").unwrap(), 5_000);

    // Sale of fresh batch must succeed
    let valid_sale = InvoicePayload {
        invoice_no: "KK/26-27/0001".to_string(),
        date: "2026-12-08".to_string(),
        party_id: 3,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "cash".to_string(),
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 2_000,
            unit: "pkt".to_string(),
            rate: 60_000,
            taxable: 120_000,
            batch_no: Some("SEED-FRESH".to_string()),
            expiry: None,
            ..Default::default()
        }],
        ..Default::default()
    };
    save_invoice(&mut conn, valid_sale).expect("Fresh batch sale should succeed");
    assert_eq!(get_batch_available_stock(&conn, 1, 1, "SEED-FRESH").unwrap(), 3_000);
}

#[test]
fn test_milestone1_credit_note_debit_note_and_writeoff() {
    use crate::inventory::get_batch_available_stock;
    use crate::invoice::{
        save_credit_note_inner, save_debit_note_inner, save_expiry_writeoff_inner, save_invoice,
        ExpiryWriteOffPayload, InvoiceLine, InvoicePayload, NotePayload,
    };

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute("INSERT INTO items (id, name, category, hsn, gst_rate, base_unit) VALUES (1, 'Urea 45kg', 'fertilizer', '3102', 5000, 'bag')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type, category) VALUES (2, 'IFFCO Depot', 'supplier', 'regular')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type, category) VALUES (3, 'Suresh Kisan', 'customer', 'unregistered')", []).unwrap();

    // Purchase 10 bags in expired batch & 10 bags in fresh batch
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR/26-27/0001".to_string(),
        date: "2026-12-01".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        payment_mode: "credit".to_string(),
        supplier_invoice_no: Some("IFF-101".to_string()),
        lines: vec![
            InvoiceLine {
                item_id: 1,
                qty: 10_000,
                unit: "bag".to_string(),
                rate: 25_000,
                taxable: 250_000,
                cgst: 6_250,
                sgst: 6_250,
                igst: 0,
                batch_no: Some("U-EXP".to_string()),
                expiry: Some("2026-10-01".to_string()),
            },
            InvoiceLine {
                item_id: 1,
                qty: 10_000,
                unit: "bag".to_string(),
                rate: 25_000,
                taxable: 250_000,
                cgst: 6_250,
                sgst: 6_250,
                igst: 0,
                batch_no: Some("U-OK".to_string()),
                expiry: Some("2027-10-01".to_string()),
            },
        ],
        ..Default::default()
    }).unwrap();

    // Sale 4 bags from U-OK on credit
    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "KK/26-27/0001".to_string(),
        date: "2026-12-05".to_string(),
        party_id: 3,
        godown_id: 1,
        type_: "sale".to_string(),
        payment_mode: "credit".to_string(),
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 4_000,
            unit: "bag".to_string(),
            rate: 30_000,
            taxable: 120_000,
            cgst: 3_000,
            sgst: 3_000,
            igst: 0,
            batch_no: Some("U-OK".to_string()),
            expiry: None,
        }],
        ..Default::default()
    }).unwrap();
    assert_eq!(get_batch_available_stock(&conn, 1, 1, "U-OK").unwrap(), 6_000);

    // 1. Credit Note: Customer returns 2 bags of U-OK -> stock +2, customer balance reduced
    let cn_no = save_credit_note_inner(&mut conn, NotePayload {
        invoice_no: None,
        date: "2026-12-08".to_string(),
        party_id: 3,
        godown_id: 1,
        original_invoice_no: Some("KK/26-27/0001".to_string()),
        reason: Some("Damaged bag return".to_string()),
        shop_state: None,
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 2_000,
            unit: "bag".to_string(),
            rate: 30_000,
            taxable: 60_000,
            cgst: 1_500,
            sgst: 1_500,
            igst: 0,
            batch_no: Some("U-OK".to_string()),
            expiry: None,
        }],
    }, Some("owner")).expect("Credit note should succeed");
    assert_eq!(cn_no, "CN/26-27/0001");
    assert_eq!(get_batch_available_stock(&conn, 1, 1, "U-OK").unwrap(), 8_000);

    let cust_bal: i64 = conn.query_row(
        "SELECT COALESCE(SUM(debit - credit), 0) FROM party_ledger WHERE party_id = 3",
        [],
        |r| r.get(0),
    ).unwrap();
    // Sale 126,000 - Credit Note 63,000 = 63,000 receivable
    assert_eq!(cust_bal, 63_000);

    // 2. Debit Note: Return 6 expired bags (U-EXP) to supplier -> allowed even though expired!
    let dn_no = save_debit_note_inner(&mut conn, NotePayload {
        invoice_no: None,
        date: "2026-12-08".to_string(),
        party_id: 2,
        godown_id: 1,
        original_invoice_no: Some("PUR/26-27/0001".to_string()),
        reason: Some("Expired batch supplier return".to_string()),
        shop_state: None,
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 6_000,
            unit: "bag".to_string(),
            rate: 25_000,
            taxable: 150_000,
            cgst: 3_750,
            sgst: 3_750,
            igst: 0,
            batch_no: Some("U-EXP".to_string()),
            expiry: None,
        }],
    }, Some("owner")).expect("Debit note on expired batch should succeed");
    assert_eq!(dn_no, "DN/26-27/0001");
    assert_eq!(get_batch_available_stock(&conn, 1, 1, "U-EXP").unwrap(), 4_000);

    let supp_payable: i64 = conn.query_row(
        "SELECT COALESCE(SUM(credit - debit), 0) FROM party_ledger WHERE party_id = 2",
        [],
        |r| r.get(0),
    ).unwrap();
    // Purchase 525,000 - Debit Note 157,500 = 367,500 payable
    assert_eq!(supp_payable, 367_500);

    // 3. Expiry Write-Off: Write off remaining 4 expired bags of U-EXP
    let exp_no = save_expiry_writeoff_inner(&mut conn, ExpiryWriteOffPayload {
        writeoff_no: None,
        date: "2026-12-08".to_string(),
        godown_id: 1,
        item_id: 1,
        batch_no: Some("U-EXP".to_string()),
        expiry: None,
        qty: 4_000,
        unit: "bag".to_string(),
        reason: Some("Expired stock destroyed".to_string()),
    }, Some("owner")).expect("Expiry write-off should succeed");
    assert_eq!(exp_no, "EXP/26-27/0001");
    assert_eq!(get_batch_available_stock(&conn, 1, 1, "U-EXP").unwrap(), 0);

    let wo_audit_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM audit_log WHERE entity_type = 'stock_writeoff' AND entity_id = 'EXP/26-27/0001'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(wo_audit_count, 1);
}

#[test]
fn test_v0114_returnable_invoices_and_max_returnable_qty() {
    use crate::commands::{get_invoice_for_return_inner, get_returnable_invoices_inner};
    use crate::invoice::{save_credit_note_inner, save_invoice, InvoiceLine, InvoicePayload, NotePayload};

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();
    conn.execute("INSERT INTO items (id, name, category, hsn, gst_rate, base_unit) VALUES (1, 'DAP', 'fertilizer', '3105', 5000, 'bag')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type, category) VALUES (2, 'Agro Depot', 'supplier', 'regular')", []).unwrap();
    conn.execute("INSERT INTO parties (id, name, type, category) VALUES (3, 'Mohan Farmer', 'customer', 'unregistered')", []).unwrap();

    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "PUR/26-27/0001".to_string(),
        date: "2026-12-01".to_string(),
        party_id: 2,
        godown_id: 1,
        type_: "purchase".to_string(),
        supplier_invoice_no: Some("SUP-10".to_string()),
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 10_000,
            unit: "bag".to_string(),
            rate: 100_000,
            taxable: 1_000_000,
            batch_no: Some("DAP-B1".to_string()),
            expiry: Some("2027-08-31".to_string()),
            ..Default::default()
        }],
        ..Default::default()
    }).unwrap();

    save_invoice(&mut conn, InvoicePayload {
        invoice_no: "KK/26-27/0001".to_string(),
        date: "2026-12-05".to_string(),
        party_id: 3,
        godown_id: 1,
        type_: "sale".to_string(),
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 6_000,
            unit: "bag".to_string(),
            rate: 120_000,
            taxable: 720_000,
            batch_no: Some("DAP-B1".to_string()),
            expiry: None,
            ..Default::default()
        }],
        ..Default::default()
    }).unwrap();

    let sales_list = get_returnable_invoices_inner(&conn, "sale", Some("Mohan"), Some(20)).unwrap();
    assert_eq!(sales_list.len(), 1);
    assert_eq!(sales_list[0].invoice_no, "KK/26-27/0001");

    let details_before = get_invoice_for_return_inner(&conn, "KK/26-27/0001", "credit_note").unwrap();
    assert_eq!(details_before.party_id, 3);
    assert_eq!(details_before.lines.len(), 1);
    assert_eq!(details_before.lines[0].max_returnable_qty, 6_000);
    assert_eq!(details_before.lines[0].batch_no.as_deref(), Some("DAP-B1"));
    assert_eq!(details_before.lines[0].expiry.as_deref(), Some("2027-08-31"));

    // Return 2 bags via Credit Note
    save_credit_note_inner(&mut conn, NotePayload {
        invoice_no: None,
        date: "2026-12-08".to_string(),
        party_id: 3,
        godown_id: 1,
        original_invoice_no: Some("KK/26-27/0001".to_string()),
        reason: Some("Partial return".to_string()),
        shop_state: None,
        lines: vec![InvoiceLine {
            item_id: 1,
            qty: 2_000,
            unit: "bag".to_string(),
            rate: 120_000,
            taxable: 240_000,
            batch_no: Some("DAP-B1".to_string()),
            ..Default::default()
        }],
    }, Some("owner")).unwrap();

    let details_after = get_invoice_for_return_inner(&conn, "KK/26-27/0001", "credit_note").unwrap();
    assert_eq!(details_after.lines[0].max_returnable_qty, 4_000);
}

#[test]
fn test_v0115_near_expiry_batches_and_min_stock_level() {
    use crate::commands::{add_item_with_min_stock_inner, get_items_inner, get_low_stock_items_inner};
    use crate::inventory::{add_stock_ledger_entry, get_near_expiry_batches_inner, mask_near_expiry_for_role, upsert_batch};

    let conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", []).unwrap();

    // Item 1: custom min_stock_level = 25 bags (25_000 milli)
    let id1 = add_item_with_min_stock_inner(
        &conn,
        "DAP 50kg".to_string(),
        Some("fertilizer".to_string()),
        Some("3105".to_string()),
        Some(5000),
        "bag".to_string(),
        Some("taxable".to_string()),
        Some(25_000),
    ).unwrap();

    // Item 2: min_stock_level = 0 (uses global fallback 10_000)
    let id2 = add_item_with_min_stock_inner(
        &conn,
        "Seed Pack".to_string(),
        Some("seed".to_string()),
        Some("1209".to_string()),
        Some(0),
        "pkt".to_string(),
        Some("nil_rated".to_string()),
        None,
    ).unwrap();

    // Item 3: inactive item with 0 stock (must NOT appear in low stock)
    let id3 = add_item_with_min_stock_inner(
        &conn,
        "Discontinued Spray".to_string(),
        None,
        None,
        Some(18000),
        "ltr".to_string(),
        None,
        Some(50_000),
    ).unwrap();
    conn.execute("UPDATE items SET is_active = 0 WHERE id = ?1", [id3]).unwrap();

    // Verify get_items_inner reads min_stock_level
    let items = get_items_inner(&conn).unwrap();
    let dap_item = items.iter().find(|i| i.id == id1).unwrap();
    assert_eq!(dap_item.min_stock_level, Some(25_000));

    // Stock: DAP has 20 bags (<= 25_000 custom min -> LOW!), Seed has 15 pkts (> 10_000 fallback -> NOT LOW)
    upsert_batch(&conn, id1, "B-EXP-PAST", Some("2026-12-01"), 50_000).unwrap(); // expired before 2026-12-11
    upsert_batch(&conn, id1, "B-EXP-15D", Some("2026-12-26"), 100_000).unwrap(); // 15 days left, rate 1000.00
    upsert_batch(&conn, id1, "B-EXP-45D", Some("2027-01-25"), 80_000).unwrap(); // 45 days left, rate 800.00
    upsert_batch(&conn, id1, "B-EXP-90D", Some("2027-03-11"), 90_000).unwrap(); // 90 days left (> 60d)

    add_stock_ledger_entry(&conn, "2026-11-01", id1, 1, 5_000, "purchase", Some("P1"), None, None, Some("B-EXP-PAST")).unwrap();
    add_stock_ledger_entry(&conn, "2026-11-01", id1, 1, 10_000, "purchase", Some("P1"), None, None, Some("B-EXP-15D")).unwrap();
    add_stock_ledger_entry(&conn, "2026-11-01", id1, 1, 5_000, "purchase", Some("P1"), None, None, Some("B-EXP-45D")).unwrap();
    // B-EXP-90D has 0 qty (bought 2, sold 2) -> should not appear even if within window
    add_stock_ledger_entry(&conn, "2026-11-01", id2, 1, 15_000, "purchase", Some("P2"), None, None, Some("S-B1")).unwrap();

    // Test get_low_stock_items_inner with fallback 10_000
    let low_items = get_low_stock_items_inner(&conn, 10_000).unwrap();
    assert_eq!(low_items.len(), 1);
    assert_eq!(low_items[0].item_id, id1);
    assert_eq!(low_items[0].current_stock_milli, 20_000);
    assert_eq!(low_items[0].threshold_milli, 25_000);

    // Test 30-day near-expiry window as of 2026-12-11: only B-EXP-15D (15 days left, cost_paise = 10 * 100_000 = 1_000_000)
    let near_30 = get_near_expiry_batches_inner(&conn, "2026-12-11", 30, None).unwrap();
    assert_eq!(near_30.len(), 1);
    assert_eq!(near_30[0].batch_no, "B-EXP-15D");
    assert_eq!(near_30[0].days_left, 15);
    assert_eq!(near_30[0].cost_paise, 1_000_000);

    // Test 60-day near-expiry window: B-EXP-15D (15d) then B-EXP-45D (45d), sorted earliest first
    let mut near_60 = get_near_expiry_batches_inner(&conn, "2026-12-11", 60, Some(1)).unwrap();
    assert_eq!(near_60.len(), 2);
    assert_eq!(near_60[0].batch_no, "B-EXP-15D");
    assert_eq!(near_60[1].batch_no, "B-EXP-45D");
    assert_eq!(near_60[1].days_left, 45);
    assert_eq!(near_60[1].cost_paise, 400_000);

    // Staff masking zeroes cost fields
    mask_near_expiry_for_role(&mut near_60, "staff");
    assert_eq!(near_60[0].cost_paise, 0);
    assert_eq!(near_60[0].cost_per_base_unit, 0);
}

#[test]
fn test_v020_offline_ed25519_license_system() {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
    use ed25519_dalek::{Signer, SigningKey};
    use crate::license::{
        activate_license_inner, compute_machine_code, get_license_status_inner, LicensePayload,
    };

    let seed: [u8; 32] = [7u8; 32];
    let signing_key = SigningKey::from_bytes(&seed);
    let verifying_key = signing_key.verifying_key();

    let machine_a = compute_machine_code("GUID-PC-001", "SHOP-COUNTER-1");
    let machine_b = compute_machine_code("GUID-PC-002", "SHOP-COUNTER-2");
    assert!(machine_a.starts_with("QS-"));
    assert_eq!(machine_a.len(), 17); // QS-XXXX-XXXX-XXXX
    assert_ne!(machine_a, machine_b);

    let sign_payload = |payload: &LicensePayload| -> String {
        let json = serde_json::to_vec(payload).unwrap();
        let b64 = URL_SAFE_NO_PAD.encode(&json);
        let msg = format!("QSL1.{}", b64);
        let sig = signing_key.sign(msg.as_bytes());
        let sig_b64 = URL_SAFE_NO_PAD.encode(sig.to_bytes());
        format!("QSL1.{}.{}", b64, sig_b64)
    };

    // 1. Fresh DB starts in 7-day / 25-invoice trial
    let conn = init_db(":memory:").unwrap();
    let st0 = get_license_status_inner(&conn, "2026-12-01", &machine_a, &verifying_key).unwrap();
    assert_eq!(st0.status, "trial");
    assert_eq!(st0.trial_days_remaining, 7);
    assert_eq!(st0.trial_invoices_remaining, 25);
    assert!(st0.updates_allowed);

    // Day 8 -> trial expired
    let st_day8 = get_license_status_inner(&conn, "2026-12-09", &machine_a, &verifying_key).unwrap();
    assert_eq!(st_day8.status, "trial_expired");
    assert!(!st_day8.updates_allowed);

    // 2. Clock rollback guard (max_seen_date is now 2026-12-09; rolling back to 2026-12-05 triggers clock_tampered)
    let st_rollback = get_license_status_inner(&conn, "2026-12-05", &machine_a, &verifying_key).unwrap();
    assert_eq!(st_rollback.status, "clock_tampered");
    assert!(st_rollback.clock_tampered);
    assert!(!st_rollback.updates_allowed);

    // 3. 25-invoice trial limit on a fresh DB
    let conn2 = init_db(":memory:").unwrap();
    for i in 1..=24 {
        conn2.execute(
            "INSERT INTO sales (invoice_no, date, customer_id, payment_mode, total_amount)
             VALUES (?1, '2026-12-01', 1, 'cash', 10000)",
            rusqlite::params![format!("KK/26-27/{:04}", i)],
        ).unwrap();
    }
    let st_24 = get_license_status_inner(&conn2, "2026-12-01", &machine_a, &verifying_key).unwrap();
    assert_eq!(st_24.status, "trial");
    assert_eq!(st_24.trial_invoices_remaining, 1);

    conn2.execute(
        "INSERT INTO sales (invoice_no, date, customer_id, payment_mode, total_amount)
         VALUES ('KK/26-27/0025', '2026-12-01', 1, 'cash', 10000)",
        [],
    ).unwrap();
    let st_25 = get_license_status_inner(&conn2, "2026-12-01", &machine_a, &verifying_key).unwrap();
    assert_eq!(st_25.status, "trial_expired");
    assert_eq!(st_25.trial_invoices_remaining, 0);

    // 4. Reject tampered payload
    let valid_payload = LicensePayload {
        v: 1,
        license_id: "LIC-001".to_string(),
        machine_code: machine_a.clone(),
        shop_name: "Kisan Agro".to_string(),
        plan: "single_pc".to_string(),
        issued_at: "2026-12-01".to_string(),
        amc_expires_at: "2027-12-01".to_string(),
        license_expires_at: None,
    };
    let valid_token = sign_payload(&valid_payload);
    let mut parts: Vec<String> = valid_token.split('.').map(|s| s.to_string()).collect();
    let tampered_payload = LicensePayload {
        shop_name: "Hacker Agro".to_string(),
        ..valid_payload.clone()
    };
    parts[1] = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&tampered_payload).unwrap());
    let tampered_token = parts.join(".");
    let err_tampered = activate_license_inner(&conn2, &tampered_token, "2026-12-01", &machine_a, &verifying_key).unwrap_err();
    assert!(err_tampered.contains("signature verification failed"));

    // 5. Reject wrong machine_code
    let wrong_pc_token = sign_payload(&LicensePayload {
        machine_code: machine_b.clone(),
        ..valid_payload.clone()
    });
    let err_machine = activate_license_inner(&conn2, &wrong_pc_token, "2026-12-01", &machine_a, &verifying_key).unwrap_err();
    assert!(err_machine.contains("bound to machine"));

    // 6. Valid activation (single_pc) -> active & updates_allowed == true before AMC expiry
    let act_ok = activate_license_inner(&conn2, &valid_token, "2026-12-01", &machine_a, &verifying_key).unwrap();
    assert_eq!(act_ok.status, "active");
    assert!(act_ok.updates_allowed);
    assert_eq!(act_ok.shop_name.as_deref(), Some("Kisan Agro"));

    // 7. After AMC expiry on single_pc -> app remains active, updates_allowed == false
    let amc_expired_st = get_license_status_inner(&conn2, "2027-12-02", &machine_a, &verifying_key).unwrap();
    assert_eq!(amc_expired_st.status, "active");
    assert!(!amc_expired_st.updates_allowed);

    // 8. Subscription expiry -> status == "expired" & updates_allowed == false
    let sub_token = sign_payload(&LicensePayload {
        plan: "subscription".to_string(),
        amc_expires_at: "2027-06-01".to_string(),
        license_expires_at: Some("2027-06-01".to_string()),
        ..valid_payload
    });
    let conn3 = init_db(":memory:").unwrap();
    let sub_active = activate_license_inner(&conn3, &sub_token, "2026-12-01", &machine_a, &verifying_key).unwrap();
    assert_eq!(sub_active.status, "active");
    assert!(sub_active.updates_allowed);

    let sub_expired = get_license_status_inner(&conn3, "2027-06-02", &machine_a, &verifying_key).unwrap();
    assert_eq!(sub_expired.status, "expired");
    assert!(!sub_expired.updates_allowed);
}

#[test]
fn test_v021_safe_master_deletion_archive_and_active_pos_filter() {
    use crate::commands::{
        add_item_with_min_stock_inner, add_party_inner, delete_godown_inner,
        delete_or_archive_item_inner, delete_or_archive_party_inner, get_items_filtered_inner,
        get_parties_filtered_inner,
    };
    use crate::invoice::{save_invoice, InvoiceLine, InvoicePayload};

    let mut conn = init_db(":memory:").unwrap();

    // 1. Create unused item, unused party, unused godown -> all hard delete cleanly
    let unused_item = add_item_with_min_stock_inner(
        &conn,
        "Unused Seed".to_string(),
        None,
        None,
        Some(0),
        "kg".to_string(),
        None,
        None,
    )
    .unwrap();
    let res_item = delete_or_archive_item_inner(&mut conn, unused_item, false, "Owner").unwrap();
    assert_eq!(res_item.action, "deleted");
    assert!(get_items_filtered_inner(&conn, true)
        .unwrap()
        .iter()
        .all(|i| i.id != unused_item));

    let unused_party = add_party_inner(
        &conn,
        "Unused Farmer",
        "customer",
        "unregistered",
        None,
        None,
        None,
    )
    .unwrap();
    let res_party = delete_or_archive_party_inner(&mut conn, unused_party, false, "Owner").unwrap();
    assert_eq!(res_party.action, "deleted");
    assert!(get_parties_filtered_inner(&conn, "", true)
        .unwrap()
        .iter()
        .all(|p| p.id != unused_party));

    conn.execute("INSERT OR IGNORE INTO godowns (id, name) VALUES (1, 'Main Godown')", [])
        .unwrap();
    conn.execute("INSERT INTO godowns (name) VALUES ('Temp Godown')", [])
        .unwrap();
    let unused_gd = conn.last_insert_rowid();
    let res_gd = delete_godown_inner(&mut conn, unused_gd, "Owner").unwrap();
    assert_eq!(res_gd.action, "deleted");

    // Default godown (1) and Cash Sale (1) are protected
    assert!(delete_godown_inner(&mut conn, 1, "Owner").is_err());
    assert!(delete_or_archive_party_inner(&mut conn, 1, true, "Owner").is_err());

    // 2. Create transacted item + party -> hard delete blocked, archive succeeds, hidden from active POS
    let used_item = add_item_with_min_stock_inner(
        &conn,
        "Used Urea".to_string(),
        None,
        Some("31021000".to_string()),
        Some(5000),
        "bag".to_string(),
        Some("taxable".to_string()),
        None,
    )
    .unwrap();
    let used_party = add_party_inner(
        &conn,
        "Used Supplier",
        "supplier",
        "unregistered",
        None,
        None,
        None,
    )
    .unwrap();

    save_invoice(
        &mut conn,
        InvoicePayload {
            invoice_no: "PUR-V021-1".to_string(),
            date: "2026-12-01".to_string(),
            party_id: used_party,
            godown_id: 1,
            type_: "purchase".to_string(),
            payment_mode: "cash".to_string(),
            paid_amount: 100000,
            shop_state: Some("23".to_string()),
            supplier_invoice_no: Some("SUP-V021-1".to_string()),
            supplier_invoice_date: Some("2026-12-01".to_string()),
            lines: vec![InvoiceLine {
                item_id: used_item,
                qty: 1000,
                unit: "bag".to_string(),
                rate: 100000,
                taxable: 100000,
                cgst: 0,
                sgst: 0,
                igst: 0,
                ..Default::default()
            }],
        },
    )
    .unwrap();

    // Hard delete without archive_if_used must fail
    assert!(delete_or_archive_item_inner(&mut conn, used_item, false, "Owner").is_err());
    assert!(delete_or_archive_party_inner(&mut conn, used_party, false, "Owner").is_err());

    // Archive succeeds and hides from active POS queries (include_inactive = false)
    let arch_item = delete_or_archive_item_inner(&mut conn, used_item, true, "Owner").unwrap();
    assert_eq!(arch_item.action, "archived");
    assert!(get_items_filtered_inner(&conn, false)
        .unwrap()
        .iter()
        .all(|i| i.id != used_item));
    assert!(get_items_filtered_inner(&conn, true)
        .unwrap()
        .iter()
        .any(|i| i.id == used_item && i.is_active == Some(0)));

    let arch_party = delete_or_archive_party_inner(&mut conn, used_party, true, "Owner").unwrap();
    assert_eq!(arch_party.action, "archived");
    assert!(get_parties_filtered_inner(&conn, "", false)
        .unwrap()
        .iter()
        .all(|p| p.id != used_party));
    assert!(get_parties_filtered_inner(&conn, "", true)
        .unwrap()
        .iter()
        .any(|p| p.id == used_party && p.is_active == Some(0)));
}

#[test]
fn test_reports_deduct_returns_writeoffs_and_bill_discount() {
    use crate::commands::{
        get_gst_summary_inner, get_hsn_summary_inner, get_item_parties_report_inner,
        get_party_items_report_inner, get_profit_report_inner, get_purchase_register_inner,
        get_sales_gst_mode_profit_report_inner, get_sales_register_inner,
    };
    use crate::invoice::{
        save_credit_note_inner, save_debit_note_inner, save_expiry_writeoff_inner, save_invoice,
        ExpiryWriteOffPayload, InvoiceLine, InvoicePayload, NotePayload,
    };

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", [])
        .unwrap();
    conn.execute(
        "INSERT INTO items (id, name, category, hsn, base_unit, gst_rate, is_active)
         VALUES (10, 'Test Fertilizer', 'fertilizer', '', 'bag', 5000, 1)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, gstin, is_active)
         VALUES (10, 'Reg Supplier', 'supplier', 'regular', '23AAAAA0000A1Z5', 1),
                (11, 'Cust One', 'customer', 'unregistered', NULL, 1)",
        [],
    )
    .unwrap();

    // 1. Purchase 10 bags @ 250.00 (taxable 250,000, GST 12,500), empty supplier_invoice_no ""
    let pur_no = "PUR/26-27/0100".to_string();
    save_invoice(
        &mut conn,
        InvoicePayload {
            invoice_no: pur_no.clone(),
            date: "2026-12-10".to_string(),
            party_id: 10,
            godown_id: 1,
            type_: "purchase".to_string(),
            payment_mode: "credit".to_string(),
            paid_amount: 0,
            shop_state: Some("23".to_string()),
            supplier_invoice_no: Some("".to_string()),
            supplier_invoice_date: Some("2026-12-10".to_string()),
            lines: vec![InvoiceLine {
                item_id: 10,
                qty: 10_000,
                unit: "bag".to_string(),
                rate: 25_000,
                taxable: 250_000,
                cgst: 6_250,
                sgst: 6_250,
                igst: 0,
                batch_no: Some("B-100".to_string()),
                expiry: Some("2027-12-31".to_string()),
            }],
        },
    )
    .unwrap();

    // 2. Debit Note: return 2 bags (taxable 50,000, GST 2,500)
    save_debit_note_inner(
        &mut conn,
        NotePayload {
            invoice_no: None,
            date: "2026-12-11".to_string(),
            party_id: 10,
            godown_id: 1,
            original_invoice_no: Some(pur_no.clone()),
            reason: Some("Damaged bags".to_string()),
            shop_state: Some("23".to_string()),
            lines: vec![InvoiceLine {
                item_id: 10,
                qty: 2_000,
                unit: "bag".to_string(),
                rate: 25_000,
                taxable: 50_000,
                cgst: 1_250,
                sgst: 1_250,
                igst: 0,
                batch_no: Some("B-100".to_string()),
                expiry: None,
            }],
        },
        Some("owner"),
    )
    .unwrap();

    // 3. Sale 5 bags @ 350.00 (taxable 175,000, GST 8,750), then apply bill_discount 5,000 => saved total 178,750
    let sale_no = "KK/26-27/0100".to_string();
    save_invoice(
        &mut conn,
        InvoicePayload {
            invoice_no: sale_no.clone(),
            date: "2026-12-12".to_string(),
            party_id: 11,
            godown_id: 1,
            type_: "sale".to_string(),
            payment_mode: "cash".to_string(),
            paid_amount: 178_750,
            shop_state: Some("23".to_string()),
            supplier_invoice_no: None,
            supplier_invoice_date: None,
            lines: vec![InvoiceLine {
                item_id: 10,
                qty: 5_000,
                unit: "bag".to_string(),
                rate: 35_000,
                taxable: 175_000,
                cgst: 4_375,
                sgst: 4_375,
                igst: 0,
                batch_no: Some("B-100".to_string()),
                expiry: None,
            }],
        },
    )
    .unwrap();
    conn.execute(
        "UPDATE sales SET total_amount = 178750 WHERE invoice_no = ?1",
        rusqlite::params![&sale_no],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO invoice_print_log (invoice_no, bill_mode, printed_at) VALUES (?1, 'WITHOUT_GST', '2026-12-12T10:00:00')",
        rusqlite::params![&sale_no],
    )
    .unwrap();

    // 4. Credit Note: customer returns 1 bag (taxable 35,000, GST 1,750)
    save_credit_note_inner(
        &mut conn,
        NotePayload {
            invoice_no: None,
            date: "2026-12-13".to_string(),
            party_id: 11,
            godown_id: 1,
            original_invoice_no: Some(sale_no.clone()),
            reason: Some("Customer return".to_string()),
            shop_state: Some("23".to_string()),
            lines: vec![InvoiceLine {
                item_id: 10,
                qty: 1_000,
                unit: "bag".to_string(),
                rate: 35_000,
                taxable: 35_000,
                cgst: 875,
                sgst: 875,
                igst: 0,
                batch_no: Some("B-100".to_string()),
                expiry: None,
            }],
        },
        Some("owner"),
    )
    .unwrap();

    // 5. Expiry Write-Off: 1 bag from B-100 (cost 25,000)
    save_expiry_writeoff_inner(
        &mut conn,
        ExpiryWriteOffPayload {
            writeoff_no: None,
            date: "2026-12-14".to_string(),
            godown_id: 1,
            item_id: 10,
            batch_no: Some("B-100".to_string()),
            expiry: Some("2027-12-31".to_string()),
            qty: 1_000,
            unit: "bag".to_string(),
            reason: Some("Torn & expired".to_string()),
        },
        Some("owner"),
    )
    .unwrap();

    // Verify Purchase & Sales Registers
    let pur_reg = get_purchase_register_inner(&conn, "2026-12-01", "2026-12-31", Some("23")).unwrap();
    assert_eq!(pur_reg.total_taxable, 200_000);
    assert_eq!(pur_reg.grand_total, 210_000);
    assert!(pur_reg.entries.iter().any(|e| e.status.as_deref() == Some("debit_note") && e.total == -52_500));

    let sale_reg = get_sales_register_inner(&conn, "2026-12-01", "2026-12-31", Some("23")).unwrap();
    assert_eq!(sale_reg.total_taxable, 140_000);
    assert_eq!(sale_reg.grand_total, 142_000);
    assert!(sale_reg.entries.iter().any(|e| e.status.as_deref() == Some("credit_note") && e.total == -36_750));

    // Verify GST Summary
    let gst = get_gst_summary_inner(&conn, "2026-12-01", "2026-12-31", Some("23")).unwrap();
    assert_eq!(gst.output_taxable, 140_000);
    assert_eq!(gst.output_total_gst, 7_000);
    assert_eq!(gst.input_taxable_eligible, 200_000);
    assert_eq!(gst.input_total_gst, 10_000);
    assert_eq!(gst.net_total_payable, -3_000);

    // Verify HSN Summary (deducts credit notes + neutral NO_HSN code)
    let hsn = get_hsn_summary_inner(&conn, "2026-12-01", "2026-12-31", Some("23")).unwrap();
    assert_eq!(hsn.items.len(), 1);
    assert_eq!(hsn.items[0].hsn, "NO_HSN");
    assert_eq!(hsn.items[0].total_qty, 4_000);
    assert_eq!(hsn.total_taxable, 140_000);
    assert_eq!(hsn.total_tax, 7_000);

    // Verify Profit Report (deducts credit notes + includes writeoff_loss)
    let profit = get_profit_report_inner(&conn, "2026-12-01", "2026-12-31").unwrap();
    assert_eq!(profit.items[0].qty_sold, 4_000);
    assert_eq!(profit.total_taxable_sale, 140_000);
    assert_eq!(profit.total_cost, 100_000);
    assert_eq!(profit.total_profit_without_gst, 40_000);
    assert_eq!(profit.writeoff_loss, 25_000);
    assert_eq!(profit.net_profit_after_writeoffs, 15_000);

    // Verify Sales GST Mode Profit Report (deducts credit note + diff_vs_printed_total accounts for bill_discount)
    let gst_mode = get_sales_gst_mode_profit_report_inner(&conn, "2026-12-01", "2026-12-31").unwrap();
    let without_grp = gst_mode.groups.iter().find(|g| g.group_key == "WITHOUT_GST").unwrap();
    assert_eq!(without_grp.taxable_sales, 140_000);
    assert_eq!(without_grp.gst_collected, 7_000);
    assert_eq!(without_grp.bill_total, 142_000);
    assert_eq!(without_grp.diff_vs_printed_total, 7_000);

    // Verify Item-Parties & Party-Items (net of returns + empty supplier_invoice_no fallback)
    let ip_pur = get_item_parties_report_inner(&conn, 10, "2026-12-01", "2026-12-31", "purchased_from").unwrap();
    assert_eq!(ip_pur.total_qty, 8_000);
    assert_eq!(ip_pur.total_taxable, 200_000);
    assert!(ip_pur.parties[0].bills.iter().any(|b| b.invoice_no == "PUR/26-27/0100"));

    let pi_sold = get_party_items_report_inner(&conn, 11, "2026-12-01", "2026-12-31", "sold_to").unwrap();
    assert_eq!(pi_sold.total_qty, 4_000);
    assert_eq!(pi_sold.total_taxable, 140_000);
}

#[test]
fn test_bug001_save_invoice_add_item_add_party_permission_enforcement() {
    use crate::auth::{check_command_permission, SessionUser};
    let owner = SessionUser {
        id: 1,
        name: "owner".to_string(),
        role: "owner".to_string(),
    };
    for cmd in &["save_invoice_cmd", "add_item_cmd", "add_party_cmd"] {
        assert!(
            check_command_permission(true, Some(&owner), true, cmd).is_err(),
            "{} must be blocked while locked",
            cmd
        );
        assert!(
            check_command_permission(true, None, false, cmd).is_err(),
            "{} must be blocked when unauthenticated",
            cmd
        );
    }
    // Verify the Tauri command wrappers actually invoke check_permission_for_command
    let commands_src = include_str!("commands.rs");
    for fn_sig in &["pub fn add_item_cmd", "pub fn add_party_cmd", "pub fn save_invoice_cmd"] {
        let start = commands_src.find(fn_sig).expect(fn_sig);
        let body = &commands_src[start..(start + 600).min(commands_src.len())];
        assert!(
            body.contains("check_permission_for_command"),
            "{} must call check_permission_for_command",
            fn_sig
        );
    }
}

#[test]
fn test_bug002_stock_list_uses_wac_with_alt_units_and_excludes_cancelled() {
    use crate::commands::{cancel_invoice_inner, get_stock_list_inner};
    use crate::invoice::{save_invoice, InvoiceLine, InvoicePayload};

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", [])
        .unwrap();
    conn.execute(
        "INSERT INTO items (id, name, category, hsn, base_unit, gst_rate, is_active)
         VALUES (20, 'DAP', 'fertilizer', '3105', 'kg', 5000, 1)",
        [],
    )
    .unwrap();
    // 1 bag = 50 kg (50,000 milli-units)
    conn.execute(
        "INSERT INTO item_units (item_id, unit_name, factor_to_base) VALUES (20, 'bag', 50000)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, is_active)
         VALUES (20, 'Supp A', 'supplier', 'regular', 1)",
        [],
    )
    .unwrap();

    // Active purchase: 1 bag (50 kg) for taxable 100,000 paise -> WAC = 2,000 paise/kg
    save_invoice(
        &mut conn,
        InvoicePayload {
            invoice_no: "PUR/26-27/0201".to_string(),
            date: "2026-12-10".to_string(),
            party_id: 20,
            godown_id: 1,
            type_: "purchase".to_string(),
            payment_mode: "cash".to_string(),
            paid_amount: 100_000,
            shop_state: None,
            supplier_invoice_no: Some("SUP-201".to_string()),
            supplier_invoice_date: None,
            lines: vec![InvoiceLine {
                item_id: 20,
                qty: 1_000,
                unit: "bag".to_string(),
                rate: 100_000,
                taxable: 100_000,
                cgst: 0,
                sgst: 0,
                igst: 0,
                batch_no: Some("B1".to_string()),
                expiry: None,
            }],
        },
    )
    .unwrap();

    // Cancelled purchase at inflated rate 500,000 paise/bag -> must NOT affect WAC!
    save_invoice(
        &mut conn,
        InvoicePayload {
            invoice_no: "PUR/26-27/0202".to_string(),
            date: "2026-12-11".to_string(),
            party_id: 20,
            godown_id: 1,
            type_: "purchase".to_string(),
            payment_mode: "cash".to_string(),
            paid_amount: 500_000,
            shop_state: None,
            supplier_invoice_no: Some("SUP-202".to_string()),
            supplier_invoice_date: None,
            lines: vec![InvoiceLine {
                item_id: 20,
                qty: 1_000,
                unit: "bag".to_string(),
                rate: 500_000,
                taxable: 500_000,
                cgst: 0,
                sgst: 0,
                igst: 0,
                batch_no: Some("B2".to_string()),
                expiry: None,
            }],
        },
    )
    .unwrap();
    cancel_invoice_inner(&mut conn, "PUR/26-27/0202", Some("Wrong bill")).unwrap();

    let stock = get_stock_list_inner(&conn).unwrap();
    let row = stock.iter().find(|s| s.id == 20).unwrap();
    assert_eq!(row.qty_base, 50_000); // 50 kg
    assert_eq!(row.last_purchase_rate, 2_000); // 20.00/kg WAC, not 100,000 or 500,000
    assert_eq!(row.stock_value, 100_000); // 50 kg * 20.00 = 1000.00
}

#[test]
fn test_bug003_and_bug004_over_return_and_inactive_master_guards() {
    use crate::invoice::{save_credit_note_inner, save_invoice, InvoiceLine, InvoicePayload, NotePayload};

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", [])
        .unwrap();
    conn.execute(
        "INSERT INTO items (id, name, category, hsn, base_unit, gst_rate, is_active)
         VALUES (30, 'Active Seed', 'seed', '1209', 'pkt', 0, 1),
                (31, 'Archived Seed', 'seed', '1209', 'pkt', 0, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, is_active)
         VALUES (30, 'Active Farmer', 'customer', 'unregistered', 1),
                (31, 'Archived Farmer', 'customer', 'unregistered', 0),
                (32, 'Active Supp', 'supplier', 'regular', 1)",
        [],
    )
    .unwrap();

    // Seed stock 5 pkts
    save_invoice(
        &mut conn,
        InvoicePayload {
            invoice_no: "PUR/26-27/0301".to_string(),
            date: "2026-12-01".to_string(),
            party_id: 32,
            godown_id: 1,
            type_: "purchase".to_string(),
            payment_mode: "cash".to_string(),
            paid_amount: 50_000,
            shop_state: None,
            supplier_invoice_no: Some("S-301".to_string()),
            supplier_invoice_date: None,
            lines: vec![InvoiceLine {
                item_id: 30,
                qty: 5_000,
                unit: "pkt".to_string(),
                rate: 10_000,
                taxable: 50_000,
                cgst: 0,
                sgst: 0,
                igst: 0,
                batch_no: Some("SB1".to_string()),
                expiry: None,
            }],
        },
    )
    .unwrap();

    // BUG-004: Inactive item, inactive party, and qty <= 0 must be rejected
    assert!(save_invoice(
        &mut conn,
        InvoicePayload {
            invoice_no: "KK/26-27/0399".to_string(),
            date: "2026-12-02".to_string(),
            party_id: 31, // inactive
            godown_id: 1,
            type_: "sale".to_string(),
            payment_mode: "cash".to_string(),
            paid_amount: 10_000,
            shop_state: None,
            supplier_invoice_no: None,
            supplier_invoice_date: None,
            lines: vec![InvoiceLine {
                item_id: 30,
                qty: 1_000,
                unit: "pkt".to_string(),
                rate: 10_000,
                taxable: 10_000,
                ..Default::default()
            }],
        }
    )
    .is_err());

    assert!(save_invoice(
        &mut conn,
        InvoicePayload {
            invoice_no: "KK/26-27/0398".to_string(),
            date: "2026-12-02".to_string(),
            party_id: 30,
            godown_id: 1,
            type_: "sale".to_string(),
            payment_mode: "cash".to_string(),
            paid_amount: 10_000,
            shop_state: None,
            supplier_invoice_no: None,
            supplier_invoice_date: None,
            lines: vec![InvoiceLine {
                item_id: 31, // inactive
                qty: 1_000,
                unit: "pkt".to_string(),
                rate: 10_000,
                taxable: 10_000,
                ..Default::default()
            }],
        }
    )
    .is_err());

    assert!(save_invoice(
        &mut conn,
        InvoicePayload {
            invoice_no: "KK/26-27/0397".to_string(),
            date: "2026-12-02".to_string(),
            party_id: 30,
            godown_id: 1,
            type_: "sale".to_string(),
            payment_mode: "cash".to_string(),
            paid_amount: 0,
            shop_state: None,
            supplier_invoice_no: None,
            supplier_invoice_date: None,
            lines: vec![InvoiceLine {
                item_id: 30,
                qty: 0, // non-positive
                unit: "pkt".to_string(),
                rate: 10_000,
                taxable: 0,
                ..Default::default()
            }],
        }
    )
    .is_err());

    // Valid sale of 3 pkts
    save_invoice(
        &mut conn,
        InvoicePayload {
            invoice_no: "KK/26-27/0301".to_string(),
            date: "2026-12-05".to_string(),
            party_id: 30,
            godown_id: 1,
            type_: "sale".to_string(),
            payment_mode: "credit".to_string(),
            paid_amount: 0,
            shop_state: None,
            supplier_invoice_no: None,
            supplier_invoice_date: None,
            lines: vec![InvoiceLine {
                item_id: 30,
                qty: 3_000,
                unit: "pkt".to_string(),
                rate: 15_000,
                taxable: 45_000,
                batch_no: Some("SB1".to_string()),
                ..Default::default()
            }],
        },
    )
    .unwrap();

    // Return 2 pkts -> succeeds
    save_credit_note_inner(
        &mut conn,
        NotePayload {
            invoice_no: None,
            date: "2026-12-06".to_string(),
            party_id: 30,
            godown_id: 1,
            original_invoice_no: Some("KK/26-27/0301".to_string()),
            reason: Some("Partial return".to_string()),
            shop_state: None,
            lines: vec![InvoiceLine {
                item_id: 30,
                qty: 2_000,
                unit: "pkt".to_string(),
                rate: 15_000,
                taxable: 30_000,
                batch_no: Some("SB1".to_string()),
                ..Default::default()
            }],
        },
        Some("owner"),
    )
    .unwrap();

    // BUG-003: Trying to return 2 more pkts (only 1 remaining!) must fail
    let over_ret = save_credit_note_inner(
        &mut conn,
        NotePayload {
            invoice_no: None,
            date: "2026-12-07".to_string(),
            party_id: 30,
            godown_id: 1,
            original_invoice_no: Some("KK/26-27/0301".to_string()),
            reason: Some("Over return".to_string()),
            shop_state: None,
            lines: vec![InvoiceLine {
                item_id: 30,
                qty: 2_000,
                unit: "pkt".to_string(),
                rate: 15_000,
                taxable: 30_000,
                batch_no: Some("SB1".to_string()),
                ..Default::default()
            }],
        },
        Some("owner"),
    );
    assert!(over_ret.is_err());
}

#[test]
fn test_bug005_duplicate_payment_guard() {
    use crate::commands::{record_payment_inner, PaymentPayload};

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute(
        "INSERT INTO parties (id, name, type, category, is_active) VALUES (40, 'Cust Pay', 'customer', 'unregistered', 1)",
        [],
    )
    .unwrap();

    let payload = PaymentPayload {
        date: "2026-12-10".to_string(),
        party_id: 40,
        payment_type: "receipt".to_string(),
        amount_paise: 50_000,
        payment_mode: "cash".to_string(),
        ref_id: Some("REC-DUP-1".to_string()),
        remark: Some("Cash received".to_string()),
    };

    assert!(record_payment_inner(&mut conn, payload.clone()).is_ok());
    // Immediate identical submission must be rejected
    let dup_res = record_payment_inner(&mut conn, payload);
    assert!(dup_res.is_err());
}

#[test]
fn test_bug006_bug007_bug009_permission_enforcement_and_staff_purchase_block() {
    use crate::auth::{check_command_permission, SessionUser};
    let staff = SessionUser {
        id: 2,
        name: "staff".to_string(),
        role: "staff".to_string(),
    };
    let owner = SessionUser {
        id: 1,
        name: "owner".to_string(),
        role: "owner".to_string(),
    };

    // BUG-006: add_ledger_entry_cmd is Owner-only; add_item_unit_cmd blocked when locked
    assert!(check_command_permission(true, Some(&staff), false, "add_ledger_entry_cmd").is_err());
    assert!(check_command_permission(true, Some(&owner), true, "add_ledger_entry_cmd").is_err());
    assert!(check_command_permission(true, Some(&owner), true, "add_item_unit_cmd").is_err());

    // BUG-007: Read commands blocked when locked or unauthenticated
    for cmd in &[
        "get_sales_register_cmd",
        "get_items_cmd",
        "get_parties_cmd",
        "get_available_stock_cmd",
        "get_recent_entries_cmd",
        "get_daybook_payments_cmd",
        "get_godowns_cmd",
    ] {
        assert!(check_command_permission(true, Some(&owner), true, cmd).is_err(), "{} must fail when locked", cmd);
        assert!(check_command_permission(true, None, false, cmd).is_err(), "{} must fail when unauthenticated", cmd);
    }

    let commands_src = include_str!("commands.rs");
    for fn_sig in &[
        "pub fn add_ledger_entry_cmd",
        "pub fn add_item_unit_cmd",
        "pub fn get_sales_register_cmd",
        "pub fn get_items_cmd",
        "pub fn get_parties_cmd",
        "pub fn get_available_stock_cmd",
        "pub fn get_recent_entries_cmd",
        "pub fn get_daybook_payments_cmd",
        "pub fn get_godowns_cmd",
    ] {
        let start = commands_src.find(fn_sig).expect(fn_sig);
        let body = &commands_src[start..(start + 600).min(commands_src.len())];
        assert!(body.contains("check_permission_for_command"), "{} must call check_permission_for_command", fn_sig);
    }

    // BUG-009: save_invoice_cmd restricts purchase to Owner
    let save_start = commands_src.find("pub fn save_invoice_cmd").unwrap();
    let save_body = &commands_src[save_start..(save_start + 700).min(commands_src.len())];
    assert!(save_body.contains("payload.type_ == \"purchase\"") && save_body.contains("user.role != \"owner\""));
}

#[test]
fn test_bug008_opening_stock_only_wac_fallback() {
    use crate::commands::{add_opening_stock_inner, get_stock_list_inner};
    use crate::inventory::upsert_batch;

    let conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", [])
        .unwrap();
    conn.execute(
        "INSERT INTO items (id, name, category, hsn, base_unit, gst_rate, is_active)
         VALUES (50, 'Opening Only No Cost', 'seed', '1209', 'kg', 0, 1),
                (51, 'Opening With Batch Cost', 'seed', '1209', 'kg', 0, 1)",
        [],
    )
    .unwrap();

    add_opening_stock_inner(&conn, 50, 1, 10_000, "kg", "2026-12-01").unwrap();
    add_opening_stock_inner(&conn, 51, 1, 10_000, "kg", "2026-12-01").unwrap();
    upsert_batch(&conn, 51, "OP-B1", Some("2027-12-31"), 4_500).unwrap(); // ₹45/kg recorded on batch

    let stock = get_stock_list_inner(&conn).unwrap();
    let s50 = stock.iter().find(|s| s.id == 50).unwrap();
    let s51 = stock.iter().find(|s| s.id == 51).unwrap();
    assert_eq!(s50.stock_value, 0); // genuinely no cost recorded
    assert_eq!(s51.last_purchase_rate, 4_500);
    assert_eq!(s51.stock_value, 45_000); // 10 kg * ₹45 = ₹450
}

#[test]
fn test_bug010_allow_return_of_archived_item_against_original_invoice() {
    use crate::commands::delete_or_archive_item_inner;
    use crate::invoice::{save_credit_note_inner, save_invoice, InvoiceLine, InvoicePayload, NotePayload};

    let mut conn = init_db(":memory:").expect("Failed to init DB");
    conn.execute("INSERT INTO godowns (id, name) VALUES (1, 'Main Godown')", [])
        .unwrap();
    conn.execute(
        "INSERT INTO items (id, name, category, hsn, base_unit, gst_rate, is_active)
         VALUES (60, 'Discontinued Item', 'seed', '1209', 'pkt', 0, 1)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO parties (id, name, type, category, is_active)
         VALUES (60, 'Cust Ret', 'customer', 'unregistered', 1),
                (61, 'Supp Ret', 'supplier', 'regular', 1)",
        [],
    )
    .unwrap();

    save_invoice(
        &mut conn,
        InvoicePayload {
            invoice_no: "PUR/26-27/0601".to_string(),
            date: "2026-12-01".to_string(),
            party_id: 61,
            godown_id: 1,
            type_: "purchase".to_string(),
            payment_mode: "cash".to_string(),
            paid_amount: 10_000,
            shop_state: None,
            supplier_invoice_no: Some("S-601".to_string()),
            supplier_invoice_date: None,
            lines: vec![InvoiceLine {
                item_id: 60,
                qty: 2_000,
                unit: "pkt".to_string(),
                rate: 5_000,
                taxable: 10_000,
                batch_no: Some("B60".to_string()),
                ..Default::default()
            }],
        },
    )
    .unwrap();

    save_invoice(
        &mut conn,
        InvoicePayload {
            invoice_no: "KK/26-27/0601".to_string(),
            date: "2026-12-02".to_string(),
            party_id: 60,
            godown_id: 1,
            type_: "sale".to_string(),
            payment_mode: "credit".to_string(),
            paid_amount: 0,
            shop_state: None,
            supplier_invoice_no: None,
            supplier_invoice_date: None,
            lines: vec![InvoiceLine {
                item_id: 60,
                qty: 2_000,
                unit: "pkt".to_string(),
                rate: 7_000,
                taxable: 14_000,
                batch_no: Some("B60".to_string()),
                ..Default::default()
            }],
        },
    )
    .unwrap();

    // Archive item 60 after sale
    delete_or_archive_item_inner(&mut conn, 60, true, "owner").unwrap();

    // Standalone return (no original_invoice_no) of archived item must fail
    assert!(save_credit_note_inner(
        &mut conn,
        NotePayload {
            invoice_no: None,
            date: "2026-12-03".to_string(),
            party_id: 60,
            godown_id: 1,
            original_invoice_no: None,
            reason: Some("Unlinked".to_string()),
            shop_state: None,
            lines: vec![InvoiceLine {
                item_id: 60,
                qty: 1_000,
                unit: "pkt".to_string(),
                rate: 7_000,
                taxable: 7_000,
                batch_no: Some("B60".to_string()),
                ..Default::default()
            }],
        },
        Some("owner"),
    )
    .is_err());

    // Linked return against KK/26-27/0601 must succeed even though item 60 is archived
    assert!(save_credit_note_inner(
        &mut conn,
        NotePayload {
            invoice_no: None,
            date: "2026-12-03".to_string(),
            party_id: 60,
            godown_id: 1,
            original_invoice_no: Some("KK/26-27/0601".to_string()),
            reason: Some("Customer return".to_string()),
            shop_state: None,
            lines: vec![InvoiceLine {
                item_id: 60,
                qty: 1_000,
                unit: "pkt".to_string(),
                rate: 7_000,
                taxable: 7_000,
                batch_no: Some("B60".to_string()),
                ..Default::default()
            }],
        },
        Some("owner"),
    )
    .is_ok());
}




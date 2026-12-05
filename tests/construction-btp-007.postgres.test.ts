import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";

const databaseUrl = process.env.TPAY_DATABASE_URL;

test("BTP-007 PostgreSQL enforces procurement approvals, inventory movements and equipment assignment boundaries", {
  skip: !databaseUrl && "TPAY_DATABASE_URL is not configured"
}, async () => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const tenantId = "btp-007-" + randomUUID();
  const organizationId = randomUUID();
  const projectId = randomUUID();
  const siteId = randomUUID();
  const actorId = randomUUID();
  const approverId = randomUUID();
  const supplierId = randomUUID();
  const materialId = randomUUID();
  const requestId = randomUUID();
  const requestItemId = randomUUID();
  const orderId = randomUUID();
  const orderItemId = randomUUID();
  const receiptId = randomUUID();
  const equipmentId = randomUUID();
  const now = new Date().toISOString();
  const expectRejected = async (query: () => Promise<unknown>, pattern: RegExp) => {
    await client.query("SAVEPOINT btp007_expected_rejection");
    await assert.rejects(query(), pattern);
    await client.query("ROLLBACK TO SAVEPOINT btp007_expected_rejection");
    await client.query("RELEASE SAVEPOINT btp007_expected_rejection");
  };
  try {
    await applyMigrations(client, pathToFileURL(join(process.cwd(), "migrations") + "/"));
    await client.query("BEGIN");
    await client.query("INSERT INTO organizations (id,name,status,created_at) VALUES ($1,'BTP-007 test','active',$2)", [organizationId, now]);
    await client.query("SELECT set_config('tpay.tenant_id',$1,true), set_config('tpay.organization_id',$2,true)", [tenantId, organizationId]);
    await client.query("INSERT INTO tpay_tenants (id,status) VALUES ($1,'active')", [tenantId]);
    await client.query("INSERT INTO tpay_organization_tenants (tenant_id,organization_id,status) VALUES ($1,$2,'active')", [tenantId, organizationId]);
    await client.query(
      "INSERT INTO construction_projects (id,tenant_id,organization_id,code,name,currency,created_by) VALUES ($1,$2,$3,'BTP007-P1','Procurement test','XOF',$4)",
      [projectId, tenantId, organizationId, actorId]
    );
    await client.query(
      "INSERT INTO construction_sites (id,tenant_id,organization_id,project_id,code,name,created_by) VALUES ($1,$2,$3,$4,'BTP007-S1','Stock site',$5)",
      [siteId, tenantId, organizationId, projectId, actorId]
    );
    await client.query(
      "INSERT INTO construction_suppliers (id,tenant_id,organization_id,supplier_code,legal_name,status,created_by) VALUES ($1,$2,$3,'SUP-001','Supplier One','active',$4)",
      [supplierId, tenantId, organizationId, actorId]
    );
    await client.query(
      "INSERT INTO construction_materials (id,tenant_id,organization_id,sku,name,unit_code,created_by) VALUES ($1,$2,$3,'CEM-001','Ciment 50kg','BAG',$4)",
      [materialId, tenantId, organizationId, actorId]
    );

    const requestPayload = { projectId, siteId, reason: "Approvisionnement fondations", items: [{ materialId, quantity: "10.000", unitCode: "BAG" }] };
    const payloadHash = createHash("sha256").update(JSON.stringify(requestPayload)).digest("hex");
    await client.query(
      "INSERT INTO construction_purchase_requests (id,tenant_id,organization_id,project_id,site_id,request_code,reason,requested_by) VALUES ($1,$2,$3,$4,$5,'PR-001','Approvisionnement fondations',$6)",
      [requestId, tenantId, organizationId, projectId, siteId, actorId]
    );
    await client.query(
      "INSERT INTO construction_purchase_request_items (id,tenant_id,organization_id,request_id,material_id,description,quantity,unit_code) VALUES ($1,$2,$3,$4,$5,'Ciment 50kg',10,'BAG')",
      [requestItemId, tenantId, organizationId, requestId, materialId]
    );
    await client.query(
      "UPDATE construction_purchase_requests SET status='submitted',submitted_at=now(),payload_sha256=$2 WHERE id=$1",
      [requestId, payloadHash]
    );
    await expectRejected(
      () => client.query("UPDATE construction_purchase_request_items SET quantity=11 WHERE id=$1", [requestItemId]),
      /BTP_PURCHASE_REQUEST_ITEMS_LOCKED/
    );
    await expectRejected(
      () => client.query(
        "INSERT INTO construction_purchase_request_approvals (id,tenant_id,organization_id,request_id,approver_id,decision,payload_sha256,reason,mfa_verified_at) VALUES ($1,$2,$3,$4,$5,'approved',$6,'Self approval',now())",
        [randomUUID(), tenantId, organizationId, requestId, actorId, payloadHash]
      ),
      /BTP_PURCHASE_REQUEST_SELF_APPROVAL/
    );
    await expectRejected(
      () => client.query(
        "INSERT INTO construction_purchase_request_approvals (id,tenant_id,organization_id,request_id,approver_id,decision,payload_sha256,reason,mfa_verified_at) VALUES ($1,$2,$3,$4,$5,'approved',$6,'Changed payload',now())",
        [randomUUID(), tenantId, organizationId, requestId, approverId, "b".repeat(64)]
      ),
      /BTP_PURCHASE_REQUEST_PAYLOAD_MISMATCH/
    );
    await client.query(
      "INSERT INTO construction_purchase_request_approvals (id,tenant_id,organization_id,request_id,approver_id,decision,payload_sha256,reason,mfa_verified_at) VALUES ($1,$2,$3,$4,$5,'approved',$6,'Quantities and project checked',now())",
      [randomUUID(), tenantId, organizationId, requestId, approverId, payloadHash]
    );
    const approved = await client.query("SELECT status,decision_actor_id FROM construction_purchase_requests WHERE id=$1", [requestId]);
    assert.equal(approved.rows[0]?.status, "approved");
    assert.equal(approved.rows[0]?.decision_actor_id, approverId);

    await client.query(
      "INSERT INTO construction_purchase_orders (id,tenant_id,organization_id,project_id,site_id,request_id,supplier_id,order_code,currency,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,'PO-001','XOF',$8)",
      [orderId, tenantId, organizationId, projectId, siteId, requestId, supplierId, actorId]
    );
    await client.query(
      "INSERT INTO construction_purchase_order_items (id,tenant_id,organization_id,purchase_order_id,request_item_id,material_id,description,ordered_quantity,unit_code,unit_cost_minor) VALUES ($1,$2,$3,$4,$5,$6,'Ciment 50kg',10,'BAG',4500)",
      [orderItemId, tenantId, organizationId, orderId, requestItemId, materialId]
    );
    await expectRejected(
      () => client.query(
        "INSERT INTO construction_purchase_order_items (id,tenant_id,organization_id,purchase_order_id,request_item_id,description,ordered_quantity,unit_code,unit_cost_minor) VALUES ($1,$2,$3,$4,$5,'Wrong request item',1,'BAG',1)",
        [randomUUID(), tenantId, organizationId, orderId, randomUUID()]
      ),
      /foreign key constraint|BTP_PURCHASE_ORDER_ITEM_REQUEST_MISMATCH/i
    );

    await client.query(
      "INSERT INTO construction_goods_receipts (id,tenant_id,organization_id,purchase_order_id,receipt_code,received_by) VALUES ($1,$2,$3,$4,'GR-001',$5)",
      [receiptId, tenantId, organizationId, orderId, actorId]
    );
    await client.query(
      "INSERT INTO construction_goods_receipt_items (id,tenant_id,organization_id,receipt_id,purchase_order_item_id,accepted_quantity,rejected_quantity,rejection_reason) VALUES ($1,$2,$3,$4,$5,8,2,'Materials damaged on arrival')",
      [randomUUID(), tenantId, organizationId, receiptId, orderItemId]
    );

    const excessReceiptId = randomUUID();
    await client.query(
      "INSERT INTO construction_goods_receipts (id,tenant_id,organization_id,purchase_order_id,receipt_code,received_by) VALUES ($1,$2,$3,$4,'GR-002',$5)",
      [excessReceiptId, tenantId, organizationId, orderId, actorId]
    );
    await expectRejected(
      () => client.query(
        "INSERT INTO construction_goods_receipt_items (id,tenant_id,organization_id,receipt_id,purchase_order_item_id,accepted_quantity,rejected_quantity) VALUES ($1,$2,$3,$4,$5,1,0)",
        [randomUUID(), tenantId, organizationId, excessReceiptId, orderItemId]
      ),
      /BTP_GOODS_RECEIPT_QUANTITY_EXCEEDS_ORDER/
    );
    await expectRejected(
      () => client.query(
        "INSERT INTO construction_inventory_movements (id,tenant_id,organization_id,site_id,material_id,movement_type,quantity_delta,unit_code,source_type,source_id,idempotency_key,actor_id) VALUES ($1,$2,$3,$4,$5,'receipt',1,'BAG','goods_receipt',$6,$7,$8)",
        [randomUUID(), tenantId, organizationId, siteId, materialId, receiptId, "btp007-unconfirmed-0001", actorId]
      ),
      /BTP_INVENTORY_RECEIPT_NOT_CONFIRMED/
    );
    await client.query(
      "UPDATE construction_goods_receipts SET status='confirmed',received_at=now() WHERE id=$1",
      [receiptId]
    );
    await expectRejected(
      () => client.query(
        "INSERT INTO construction_inventory_movements (id,tenant_id,organization_id,site_id,material_id,movement_type,quantity_delta,unit_code,source_type,source_id,idempotency_key,actor_id) VALUES ($1,$2,$3,$4,$5,'receipt',7,'BAG','goods_receipt',$6,$7,$8)",
        [randomUUID(), tenantId, organizationId, siteId, materialId, receiptId, "btp007-wrong-qty-0001", actorId]
      ),
      /BTP_INVENTORY_RECEIPT_QUANTITY_MISMATCH/
    );
    await client.query(
      "INSERT INTO construction_inventory_movements (id,tenant_id,organization_id,site_id,material_id,movement_type,quantity_delta,unit_code,source_type,source_id,idempotency_key,actor_id) VALUES ($1,$2,$3,$4,$5,'receipt',8,'BAG','goods_receipt',$6,$7,$8)",
      [randomUUID(), tenantId, organizationId, siteId, materialId, receiptId, "btp007-receipt-0001", actorId]
    );
    const balance = await client.query(
      "SELECT quantity FROM construction_inventory_balances WHERE tenant_id=$1 AND organization_id=$2 AND site_id=$3 AND material_id=$4",
      [tenantId, organizationId, siteId, materialId]
    );
    assert.equal(balance.rows[0]?.quantity, "8.000");
    await expectRejected(
      () => client.query(
        "INSERT INTO construction_inventory_movements (id,tenant_id,organization_id,site_id,material_id,movement_type,quantity_delta,unit_code,source_type,source_id,idempotency_key,actor_id) VALUES ($1,$2,$3,$4,$5,'issue',-9,'BAG','manual_issue',$6,$7,$8)",
        [randomUUID(), tenantId, organizationId, siteId, materialId, randomUUID(), "btp007-issue-0001", actorId]
      ),
      /BTP_INVENTORY_NEGATIVE_STOCK/
    );
    await expectRejected(
      () => client.query(
        "INSERT INTO construction_inventory_movements (id,tenant_id,organization_id,site_id,material_id,movement_type,quantity_delta,unit_code,source_type,source_id,idempotency_key,actor_id) VALUES ($1,$2,$3,$4,$5,'receipt',1,'BAG','goods_receipt',$6,$7,$8)",
        [randomUUID(), tenantId, organizationId, siteId, materialId, receiptId, "btp007-receipt-0001", actorId]
      ),
      /unique constraint/
    );
    await expectRejected(
      () => client.query(
        "INSERT INTO construction_inventory_movements (id,tenant_id,organization_id,site_id,material_id,movement_type,quantity_delta,unit_code,source_type,source_id,idempotency_key,actor_id) VALUES ($1,$2,$3,$4,$5,'receipt',8,'BAG','goods_receipt',$6,$7,$8)",
        [randomUUID(), tenantId, organizationId, siteId, materialId, receiptId, "btp007-receipt-0002", actorId]
      ),
      /unique constraint/
    );
    await expectRejected(
      () => client.query("UPDATE construction_inventory_movements SET quantity_delta=99 WHERE idempotency_key='btp007-receipt-0001'"),
      /BTP_IMMUTABLE_RECORD/
    );

    await client.query(
      "INSERT INTO construction_equipment_assets (id,tenant_id,organization_id,asset_code,name,category,ownership,created_by) VALUES ($1,$2,$3,'ENG-001','Pelle hydraulique','excavator','owned',$4)",
      [equipmentId, tenantId, organizationId, actorId]
    );
    await client.query(
      "INSERT INTO construction_equipment_assignments (id,tenant_id,organization_id,equipment_id,project_id,site_id,assigned_to,starts_at,assigned_by) VALUES ($1,$2,$3,$4,$5,$6,$7,now(),$8)",
      [randomUUID(), tenantId, organizationId, equipmentId, projectId, siteId, actorId, actorId]
    );
    await expectRejected(
      () => client.query(
        "INSERT INTO construction_equipment_assignments (id,tenant_id,organization_id,equipment_id,project_id,assigned_to,starts_at,assigned_by) VALUES ($1,$2,$3,$4,$5,$6,now(),$7)",
        [randomUUID(), tenantId, organizationId, equipmentId, projectId, actorId, actorId]
      ),
      /unique constraint/
    );
    await client.query(
      "INSERT INTO construction_equipment_maintenance (id,tenant_id,organization_id,equipment_id,maintenance_type,description,scheduled_at,created_by) VALUES ($1,$2,$3,$4,'preventive','Vidange périodique',now()+interval '7 days',$5)",
      [randomUUID(), tenantId, organizationId, equipmentId, actorId]
    );
    await expectRejected(
      () => client.query(
        "INSERT INTO construction_equipment_maintenance (id,tenant_id,organization_id,equipment_id,maintenance_type,status,description,scheduled_at,created_by) VALUES ($1,$2,$3,$4,'corrective','completed','Réparation',now(),$5)",
        [randomUUID(), tenantId, organizationId, equipmentId, actorId]
      ),
      /check constraint/
    );

    const scopedTables = await client.query(
      "SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity FROM pg_class c WHERE c.relname = ANY($1::text[]) ORDER BY c.relname",
      [["construction_suppliers","construction_purchase_requests","construction_inventory_movements","construction_equipment_assets"]]
    );
    assert.equal(scopedTables.rows.length, 4);
    assert.ok(scopedTables.rows.every(row => row.relrowsecurity && row.relforcerowsecurity));
    await client.query("ROLLBACK");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
});

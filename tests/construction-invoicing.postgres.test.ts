import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { applyMigrations } from "../packages/finance/src/postgres-migrations.js";

const databaseUrl=process.env.TPAY_DATABASE_URL;

test("BTP-020 PostgreSQL enforces invoice numbering, tenant scope, immutable issue and ledger-backed receipts",{
 skip:!databaseUrl&&"TPAY_DATABASE_URL is not configured"
},async()=>{
 if(!databaseUrl)return;
 const client=new pg.Client({connectionString:databaseUrl});
 const rlsRole="btp_invoice_rls_"+randomUUID().replace(/-/g,"");
 let roleCreated=false;
 await client.connect();
 const tenantId="btp-020-"+randomUUID(),organizationId=randomUUID(),projectId=randomUUID();
 const actorId=randomUUID(),clientSubjectId=randomUUID(),invoiceId=randomUUID();
 const paymentIntentId=randomUUID(),allocationId=randomUUID(),ledgerId=randomUUID();
 const debitAccount=randomUUID(),creditAccount=randomUUID();
 try{
  await applyMigrations(client,pathToFileURL(join(process.cwd(),"migrations")+"/"));
  await client.query(`CREATE ROLE "${rlsRole}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);
  roleCreated=true;
  await client.query(`GRANT USAGE ON SCHEMA public TO "${rlsRole}"`);
  await client.query(`GRANT SELECT ON construction_invoices TO "${rlsRole}"`);
  await client.query("BEGIN");
  const expectRejected=async(query:()=>Promise<unknown>,pattern:RegExp)=>{
   await client.query("SAVEPOINT expected_rejection");
   await assert.rejects(query(),pattern);
   await client.query("ROLLBACK TO SAVEPOINT expected_rejection");
   await client.query("RELEASE SAVEPOINT expected_rejection");
  };
  await client.query("INSERT INTO organizations(id,name,status,created_at) VALUES($1,'BTP invoice integration test','active',now())",[organizationId]);
  await client.query("INSERT INTO tpay_tenants(id,status) VALUES($1,'active')",[tenantId]);
  await client.query("INSERT INTO tpay_organization_tenants(tenant_id,organization_id,status) VALUES($1,$2,'active')",[tenantId,organizationId]);
  await client.query("SELECT set_config('tpay.tenant_id',$1,true),set_config('tpay.organization_id',$2,true)",[tenantId,organizationId]);
  await client.query("INSERT INTO construction_projects(id,tenant_id,organization_id,code,name,currency,created_by) VALUES($1,$2,$3,'BTP020-01','Invoice pilot','XOF',$4)",[projectId,tenantId,organizationId,actorId]);

  const seq1=await client.query("INSERT INTO construction_invoice_sequences(tenant_id,organization_id,invoice_year,next_value) VALUES($1,$2,2026,1) ON CONFLICT(tenant_id,organization_id,invoice_year) DO UPDATE SET next_value=construction_invoice_sequences.next_value+1 RETURNING next_value",[tenantId,organizationId]);
  const seq2=await client.query("INSERT INTO construction_invoice_sequences(tenant_id,organization_id,invoice_year,next_value) VALUES($1,$2,2026,1) ON CONFLICT(tenant_id,organization_id,invoice_year) DO UPDATE SET next_value=construction_invoice_sequences.next_value+1 RETURNING next_value",[tenantId,organizationId]);
  assert.equal(Number(seq1.rows[0]?.next_value),1);
  assert.equal(Number(seq2.rows[0]?.next_value),2);

  await client.query("INSERT INTO construction_invoices(id,tenant_id,organization_id,project_id,invoice_number,client_subject_id,status,currency,subtotal_minor,tax_minor,total_minor,created_by) VALUES($1,$2,$3,$4,'BTP-2026-000001',$5,'draft','XOF',10000,0,10000,$6)",[invoiceId,tenantId,organizationId,projectId,clientSubjectId,actorId]);
  const itemId=randomUUID();
  await client.query("INSERT INTO construction_invoice_items(id,tenant_id,organization_id,invoice_id,position,description,quantity_milli,unit_code,unit_price_minor,tax_rate_bps,line_subtotal_minor,line_tax_minor,line_total_minor) VALUES($1,$2,$3,$4,1,'Main d’œuvre',1000,'JOUR',10000,0,10000,0,10000)",[itemId,tenantId,organizationId,invoiceId]);
  await client.query("UPDATE construction_invoices SET status='issued',issue_date='2026-12-01',due_date='2026-12-15',issued_at=now(),issued_by=$2 WHERE tenant_id=$1 AND id=$3",[tenantId,actorId,invoiceId]);
  await expectRejected(()=>client.query("UPDATE construction_invoice_items SET description='Edited after issue' WHERE id=$1",[itemId]),/CONSTRUCTION_INVOICE_ITEMS_LOCKED/);
  await expectRejected(()=>client.query("UPDATE construction_invoices SET total_minor=1 WHERE id=$1",[invoiceId]),/CONSTRUCTION_INVOICE_ISSUED_IMMUTABLE/);
  await expectRejected(()=>client.query("DELETE FROM construction_invoices WHERE id=$1",[invoiceId]),/CONSTRUCTION_INVOICE_DELETE_FORBIDDEN/);

  await client.query("INSERT INTO financial_accounts(id,organization_id,code,name,kind,currency,status,created_at) VALUES($1,$3,'BTP-TEST-DEBIT','BTP test debit','asset','XOF','active',now()),($2,$3,'BTP-TEST-CREDIT','BTP test credit','liability','XOF','active',now())",[debitAccount,creditAccount,organizationId]);
  await client.query("INSERT INTO ledger_transactions(id,organization_id,idempotency_key,occurred_at,posted_at) VALUES($1,$2,$3,now(),now())",[ledgerId,organizationId,"btp-invoice-ledger-"+ledgerId]);
  await client.query("INSERT INTO ledger_lines(organization_id,transaction_id,line_no,account_id,direction,amount_minor,currency) VALUES($1,$2,1,$3,'debit',10000,'XOF'),($1,$2,2,$4,'credit',10000,'XOF')",[organizationId,ledgerId,debitAccount,creditAccount]);
  await client.query("INSERT INTO payment_intents(id,organization_id,idempotency_key,payload_hash,payer_account_id,payee_account_id,amount_minor,currency,state,requires_human_approval,approved_by,approved_at,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,10000,'XOF','approved',true,$7,now(),now(),now())",[paymentIntentId,organizationId,"btp-invoice-intent-"+paymentIntentId,"a".repeat(64),debitAccount,creditAccount,actorId]);
  await client.query("INSERT INTO construction_invoice_payment_allocations(id,tenant_id,organization_id,invoice_id,payment_intent_id,idempotency_key,amount_minor,currency,status) VALUES($1,$2,$3,$4,$5,$6,10000,'XOF','pending')",[allocationId,tenantId,organizationId,invoiceId,paymentIntentId,"btp-invoice-allocation-"+allocationId]);
  await client.query("UPDATE payment_intents SET state='settled',updated_at=now() WHERE organization_id=$1 AND id=$2",[organizationId,paymentIntentId]);
  await client.query("SELECT set_config('tpay.invoice_settlement_context','financial_core_settlement',true)");
  await client.query("UPDATE construction_invoice_payment_allocations SET status='settled',settled_at=now(),provider_reference='TPAY-SETTLED-001',ledger_transaction_id=$2 WHERE tenant_id=$1 AND id=$3",[tenantId,ledgerId,allocationId]);
  await client.query("UPDATE construction_invoices SET status='paid',paid_minor=10000 WHERE tenant_id=$1 AND id=$2",[tenantId,invoiceId]);
  const receiptId=randomUUID();
  await client.query("INSERT INTO construction_payment_receipts(id,tenant_id,organization_id,invoice_id,allocation_id,receipt_number,amount_minor,currency,provider_code,provider_reference,ledger_transaction_id,receipt_sha256) VALUES($1,$2,$3,$4,$5,'BTP-R-2026-000001',10000,'XOF','tpay_profile','TPAY-SETTLED-001',$6,$7)",[receiptId,tenantId,organizationId,invoiceId,allocationId,ledgerId,"b".repeat(64)]);
  await expectRejected(()=>client.query("UPDATE construction_payment_receipts SET receipt_number='ALTERED' WHERE id=$1",[receiptId]),/CONSTRUCTION_PAYMENT_RECEIPT_IMMUTABLE/);

  const rlsMetadata=await client.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='public.construction_invoices'::regclass");
  assert.equal(rlsMetadata.rows[0]?.relrowsecurity,true);
  assert.equal(rlsMetadata.rows[0]?.relforcerowsecurity,true);
  await client.query(`SET LOCAL SESSION AUTHORIZATION "${rlsRole}"`);
  await client.query("SELECT set_config('tpay.organization_id',$1,true)",[randomUUID()]);
  const isolated=await client.query("SELECT id FROM construction_invoices WHERE id=$1",[invoiceId]);
  assert.equal(isolated.rowCount,0,"another organization must not see the invoice under a non-owner role");
  await client.query("ROLLBACK");
 }catch(error){
  await client.query("ROLLBACK").catch(()=>undefined);
  throw error;
 }finally{
  if(roleCreated){await client.query(`DROP OWNED BY "${rlsRole}"`).catch(()=>undefined);await client.query(`DROP ROLE IF EXISTS "${rlsRole}"`).catch(()=>undefined);}
  await client.end();
 }
});

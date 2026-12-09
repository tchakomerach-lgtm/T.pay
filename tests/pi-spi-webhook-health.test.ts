import test from "node:test";
import assert from "node:assert/strict";
import { PostgresPiSpiWebhookHealthStore, type PiSpiWebhookHealthDb } from "../packages/finance/src/pi-spi-webhook-health.js";

class FakeHealthDb implements PiSpiWebhookHealthDb {
  calls: Array<{sql:string;values?:unknown[]}> = [];
  row: Record<string,unknown> = {
    pending_count: "4", processing_count: "1", dead_letter_count: "0",
    expired_lease_count: "0", oldest_pending_age_seconds: "45",
    oldest_processing_age_seconds: "8", max_attempts: "3",
  };
  async query<Row extends Record<string,unknown> = Record<string,unknown>>(sql:string,values?:unknown[]) {
    this.calls.push(values === undefined ? {sql} : {sql,values});
    return {rows:(sql.startsWith("SELECT COUNT(*)")?[this.row]:[]) as unknown as readonly Row[],rowCount:1};
  }
}

test("PI-SPI health snapshot is tenant-scoped and reports queue lag",async()=>{
  const db=new FakeHealthDb();
  const snapshot=await new PostgresPiSpiWebhookHealthStore(db).snapshot("org-1","2026-12-09T20:00:00.000Z");
  assert.equal(snapshot.status,"degraded");
  assert.equal(snapshot.pendingCount,4);
  assert.equal(snapshot.processingCount,1);
  assert.equal(snapshot.oldestPendingAgeSeconds,45);
  assert.equal(snapshot.maxAttempts,3);
  assert.ok(db.calls.some(call=>call.sql.includes("set_config('tpay.organization_id'")));
  assert.ok(db.calls.some(call=>call.sql==="COMMIT"));
});

test("PI-SPI health snapshot raises critical status for dead letters or expired leases",async()=>{
  const db=new FakeHealthDb();
  db.row={...db.row,dead_letter_count:"1"};
  const snapshot=await new PostgresPiSpiWebhookHealthStore(db).snapshot("org-1");
  assert.equal(snapshot.status,"critical");
});

test("PI-SPI health thresholds reject invalid configuration",()=>{
  const db=new FakeHealthDb();
  assert.throws(()=>new PostgresPiSpiWebhookHealthStore(db,{warningAgeSeconds:120,criticalAgeSeconds:60}),/PI_SPI_HEALTH_THRESHOLDS_INVALID/);
});

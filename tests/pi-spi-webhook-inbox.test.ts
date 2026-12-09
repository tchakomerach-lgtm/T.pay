import test from "node:test";
import assert from "node:assert/strict";
import { PostgresPiSpiWebhookInbox, type PiSpiInboxDb } from "../packages/finance/src/pi-spi-webhook-inbox.js";

class FakeInboxDb implements PiSpiInboxDb {
  calls: Array<{sql:string;values?:unknown[]}> = [];
  existingHash = "";
  existingTransaction = "";
  inserted = true;
  leaseRow: Record<string,unknown> | null = null;
  async query<Row extends Record<string,unknown> = Record<string,unknown>>(sql:string,values?:unknown[]) {
    this.calls.push(values === undefined ? {sql} : {sql,values});
    if (sql.includes("INSERT INTO pi_spi_webhook_inbox")) {
      return {rows:(this.inserted?[{id:"inbox-1"}]:[]) as unknown as readonly Row[],rowCount:this.inserted?1:0};
    }
    if (sql.includes("SELECT payload_sha256,transaction_id")) {
      return {rows:[{payload_sha256:this.existingHash,transaction_id:this.existingTransaction}] as unknown as readonly Row[],rowCount:1};
    }
    if (sql.includes("WITH candidate AS")) {
      return {rows:(this.leaseRow?[this.leaseRow]:[]) as unknown as readonly Row[],rowCount:this.leaseRow?1:0};
    }
    if (sql.startsWith("UPDATE pi_spi_webhook_inbox")) return {rows:[] as readonly Row[],rowCount:1};
    return {rows:[] as readonly Row[],rowCount:0};
  }
}
const input = {
  organizationId:"org-1",participantId:"participant-1",eventId:"evt-1",transactionId:"tx-1",
  rawPayload:Buffer.from('{"txId":"tx-1"}'),signatureHeader:"sha256=signature",
  certificateFingerprintSha256:"a".repeat(64),receivedAt:"2026-12-09T10:00:00.000Z"
};

test("PI-SPI inbox commits before acknowledging a first delivery",async()=>{
  const db=new FakeInboxDb();
  const result=await new PostgresPiSpiWebhookInbox(db).enqueue(input);
  assert.deepEqual(result,{duplicate:false,conflict:false});
  assert.equal(db.calls[0]?.sql,"BEGIN");
  assert.ok(db.calls.some(call=>call.sql==="COMMIT"));
  assert.ok(db.calls.some(call=>call.sql.includes("set_config('tpay.organization_id'")));
});

test("PI-SPI inbox accepts identical event replay but detects changed payload",async()=>{
  const db=new FakeInboxDb();
  db.inserted=false;
  const {createHash}=await import("node:crypto");
  db.existingHash=createHash("sha256").update(input.rawPayload).digest("hex");
  db.existingTransaction=input.transactionId;
  const store=new PostgresPiSpiWebhookInbox(db);
  assert.deepEqual(await store.enqueue(input),{duplicate:true,conflict:false});
  db.existingHash="f".repeat(64);
  assert.deepEqual(await store.enqueue(input),{duplicate:true,conflict:true});
});

test("PI-SPI inbox claims a lease with tenant scope and SKIP LOCKED",async()=>{
  const db=new FakeInboxDb();
  db.leaseRow={id:"inbox-1",organization_id:"org-1",participant_id:"participant-1",event_id:"evt-1",
    transaction_id:"tx-1",raw_payload:input.rawPayload,signature_header:input.signatureHeader,attempts:1,lease_owner:"worker-1:lease-token"};
  const lease=await new PostgresPiSpiWebhookInbox(db).claim({organizationId:"org-1",workerId:"worker-1",now:input.receivedAt});
  assert.ok(lease?.leaseOwner.startsWith("worker-1:"));
  assert.ok(db.calls.some(call=>call.sql.includes("FOR UPDATE SKIP LOCKED")));
  assert.ok(db.calls.some(call=>call.sql.includes("set_config('tpay.organization_id'")));
});

test("PI-SPI inbox refuses stale lease owners when completing work",async()=>{
  const db=new FakeInboxDb();
  db.query=async(sql,values)=>{
    db.calls.push(values === undefined ? {sql} : {sql,values});
    if(sql.startsWith("UPDATE pi_spi_webhook_inbox"))return {rows:[],rowCount:0};
    return {rows:[],rowCount:0};
  };
  await assert.rejects(()=>new PostgresPiSpiWebhookInbox(db).complete({
    organizationId:"org-1",id:"inbox-1",workerId:"stale-worker",now:input.receivedAt
  }),/PI_SPI_INBOX_LEASE_LOST/);
  assert.ok(db.calls.some(call=>call.sql==="ROLLBACK"));
});

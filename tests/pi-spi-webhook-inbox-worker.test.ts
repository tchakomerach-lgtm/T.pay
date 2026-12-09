import test from "node:test";
import assert from "node:assert/strict";
import { PiSpiWebhookInboxWorker } from "../packages/finance/src/pi-spi-webhook-inbox-worker.js";
import type { PostgresPiSpiWebhookInbox } from "../packages/finance/src/pi-spi-webhook-inbox.js";
import type { PiSpiWebhookProcessor } from "../packages/finance/src/pi-spi-webhook-processor.js";

const lease = {
  id:"inbox-1",organizationId:"org-1",participantId:"participant-1",eventId:"evt-1",
  transactionId:"tx-1",rawPayload:Buffer.from('{"eventId":"evt-1","txId":"tx-1"}'),
  signatureHeader:"sha256=signature",attempts:1,leaseOwner:"worker-1:claim-token"
};
function makeWorker(processFails = false) {
  const calls: string[] = [];
  const inbox = {
    claim: async () => { calls.push("claim"); return lease; },
    complete: async (input: {workerId:string}) => { calls.push("complete:"+input.workerId); },
    retry: async (input: {workerId:string;errorCode:string}) => { calls.push("retry:"+input.workerId+":"+input.errorCode); },
  } as unknown as PostgresPiSpiWebhookInbox;
  const processor = {
    process: async (input: {eventId:string;rawBody:Uint8Array;participantId:string;organizationId:string}) => {
      calls.push("process:"+input.eventId+":"+input.participantId+":"+input.organizationId+":"+Buffer.from(input.rawBody).length);
      if (processFails) throw new Error("PROVIDER_STATUS_UNAVAILABLE");
      return {};
    },
  } as unknown as PiSpiWebhookProcessor;
  const dates = [new Date("2026-12-09T10:00:00Z"),new Date("2026-12-09T10:00:01Z")];
  const worker = new PiSpiWebhookInboxWorker(inbox,processor,()=>dates.shift() ?? new Date("2026-12-09T10:00:02Z"));
  return {worker,calls};
}
test("PI-SPI worker processes only after claiming and completes with per-claim fencing token",async()=>{
  const {worker,calls}=makeWorker();
  const result=await worker.runOnce("org-1","worker-1");
  assert.deepEqual(result,{claimed:true,processed:true});
  assert.deepEqual(calls,["claim","process:evt-1:participant-1:org-1:"+lease.rawPayload.length,"complete:worker-1:claim-token"]);
});
test("PI-SPI worker schedules retry on provider status failure using the fencing token",async()=>{
  const {worker,calls}=makeWorker(true);
  const result=await worker.runOnce("org-1","worker-1");
  assert.deepEqual(result,{claimed:true,processed:false,deadLettered:false});
  assert.deepEqual(calls,["claim","process:evt-1:participant-1:org-1:"+lease.rawPayload.length,"retry:worker-1:claim-token:PROVIDER_STATUS_UNAVAILABLE"]);
});

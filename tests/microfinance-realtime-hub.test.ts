import assert from "node:assert/strict";
import test from "node:test";
import { MicrofinanceRealtimeHub, toMicrofinanceSseMessage, type MicrofinanceRealtimeMessage } from "../packages/microfinance/src/realtime-hub.js";
import type { MicrofinanceFieldEvent } from "../packages/microfinance/src/realtime-store.js";

const event=(organizationId:string,streamSequence:string):MicrofinanceFieldEvent=>({
  id:"event-"+streamSequence,organizationId,streamSequence,
  eventType:"field.visit.recorded",aggregateId:"aggregate-1",
  correlationId:"correlation-1",occurredAt:"2026-12-13T00:00:00.000Z",
  payload:{visitId:"visit-1"},payloadHash:"a".repeat(64)
});

test("hub fans out only within the authenticated organization scope",()=>{
  const hub=new MicrofinanceRealtimeHub();
  const receivedA:MicrofinanceRealtimeMessage[]=[];
  const receivedB:MicrofinanceRealtimeMessage[]=[];
  hub.subscribe({id:"sub-a",organizationId:"org-a",send:m=>receivedA.push(m),close:()=>{}});
  hub.subscribe({id:"sub-b",organizationId:"org-b",send:m=>receivedB.push(m),close:()=>{}});
  hub.publish(event("org-a","1"));
  assert.equal(receivedA.length,1);
  assert.equal(receivedB.length,0);
  assert.equal(receivedA[0]?.kind,"event");
});

test("hub enforces bounded queues and requests durable replay after overflow",()=>{
  const hub=new MicrofinanceRealtimeHub(1);
  const received:MicrofinanceRealtimeMessage[]=[];
  let closed=0;
  hub.subscribe({id:"sub-a",organizationId:"org-a",send:m=>received.push(m),close:()=>closed++});
  hub.publish(event("org-a","1"));
  hub.publish(event("org-a","2"));
  assert.equal(received.length,2);
  assert.deepEqual(received[1],{kind:"resync_required",reason:"QUEUE_OVERFLOW",lastEventId:"2"});
  assert.equal(closed,1);
  hub.publish(event("org-a","3"));
  assert.equal(received.length,2);
});

test("hub releases backpressure slots only when the subscriber acknowledges",()=>{
  const hub=new MicrofinanceRealtimeHub(1);
  const received:MicrofinanceRealtimeMessage[]=[];
  let closed=0;
  hub.subscribe({id:"sub-a",organizationId:"org-a",send:m=>received.push(m),close:()=>closed++});
  hub.publish(event("org-a","1"));
  hub.ack("sub-a");
  hub.publish(event("org-a","2"));
  assert.equal(received.length,2);
  assert.equal(closed,0);
});

test("a broken subscriber transport cannot interrupt other subscribers",()=>{
  const hub=new MicrofinanceRealtimeHub();
  const received:MicrofinanceRealtimeMessage[]=[];
  let brokenClosed=0;
  hub.subscribe({id:"broken",organizationId:"org-a",send:()=>{throw new Error("socket closed");},close:()=>brokenClosed++});
  hub.subscribe({id:"healthy",organizationId:"org-a",send:m=>received.push(m),close:()=>{}});
  assert.doesNotThrow(()=>hub.publish(event("org-a","1")));
  assert.equal(brokenClosed,1);
  assert.equal(received.length,1);
});

test("hub rejects duplicate subscriber IDs and invalid queue limits",()=>{
  const hub=new MicrofinanceRealtimeHub();
  const sub={id:"same",organizationId:"org-a",send:()=>{},close:()=>{}};
  hub.subscribe(sub);
  assert.throws(()=>hub.subscribe(sub),/MF_REALTIME_DUPLICATE_SUBSCRIBER/);
  assert.throws(()=>new MicrofinanceRealtimeHub(0),/MF_REALTIME_INVALID_QUEUE_LIMIT/);
});

test("SSE serializer uses the monotone stream sequence as Last-Event-ID",()=>{
  const wire=toMicrofinanceSseMessage({kind:"event",event:event("org-a","42")});
  assert.match(wire,/^id: 42\nevent: event\ndata: /);
  assert.match(wire,/\n\n$/);
});


test("hub deduplicates repeated notifications by organization stream sequence",()=>{
  const hub=new MicrofinanceRealtimeHub();
  const received:MicrofinanceRealtimeMessage[]=[];
  hub.subscribe({id:"sub-dedupe",organizationId:"org-a",send:m=>received.push(m),close:()=>{}});
  hub.publish(event("org-a","7"));
  hub.publish(event("org-a","7"));
  hub.publish(event("org-a","6"));
  hub.publish(event("org-a","8"));
  assert.deepEqual(received.filter(x=>x.kind==="event").map(x=>x.kind==="event"?x.event.streamSequence:""),["7","8"]);
});

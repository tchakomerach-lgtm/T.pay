import assert from "node:assert/strict";
import test from "node:test";
import { authorizeRoute, resolveRoutePolicy } from "../packages/api-gateway/src/policy.js";
import { assertAuthorized } from "../packages/security/src/authorization.js";

test("parameterized API routes resolve against concrete paths",()=>{
 const policy=resolveRoutePolicy("GET","/v1/education/actors/teacher-1");
 assert.equal(policy?.route,"/v1/education/actors/:actorId");
 assert.equal(authorizeRoute({method:"GET",route:"/v1/education/actors/teacher-1",authClass:"member"}).allowed,true);
});
test("unlisted sibling routes remain deny-by-default",()=>{
 assert.equal(authorizeRoute({method:"GET",route:"/v1/education/actors/teacher-1/secrets",authClass:"member"}).allowed,false);
});

test("CT-042 governance and schedule endpoints are explicitly allowlisted without ledger authority",()=>{
 const routes=[
  ["GET","/v1/tontine/groups/11111111-1111-4111-8111-111111111111/protection-policies","member"],
  ["POST","/v1/tontine/groups/11111111-1111-4111-8111-111111111111/protection-policies","member"],
  ["POST","/v1/tontine/groups/11111111-1111-4111-8111-111111111111/protection-policies/22222222-2222-4222-8222-222222222222/verify-insurer","admin"],
  ["POST","/v1/tontine/groups/11111111-1111-4111-8111-111111111111/protection-policies/22222222-2222-4222-8222-222222222222/approve","admin"],
  ["POST","/v1/tontine/groups/11111111-1111-4111-8111-111111111111/protection-policies/22222222-2222-4222-8222-222222222222/activate","admin"],
  ["POST","/v1/tontine/groups/11111111-1111-4111-8111-111111111111/protection-enrollments","member"],
  ["POST","/v1/tontine/groups/11111111-1111-4111-8111-111111111111/protection-enrollments/33333333-3333-4333-8333-333333333333/premiums","admin"]
 ] as const;
 for(const [method,route,authClass] of routes){
  const result=authorizeRoute({method,route,authClass});
  assert.equal(result.allowed,true,route);
  assert.equal(result.policy?.financial,false,route);
 }
});


test("CT-042 verification, approval, and activation require separate explicit permissions",()=>{
 const base={userId:"20000000-0000-4000-8000-000000000001",organizationId:"20000000-0000-4000-8000-000000000002",sessionId:"session-ct042"};
 const verifier={...base,permissions:["community.protection.verify"]} as const;
 assert.doesNotThrow(()=>assertAuthorized(verifier,{organizationId:base.organizationId,requestedPermission:"community.protection.verify"}));
 assert.throws(()=>assertAuthorized(verifier,{organizationId:base.organizationId,requestedPermission:"community.protection.approve"}),/FORBIDDEN/);
 assert.throws(()=>assertAuthorized(verifier,{organizationId:"20000000-0000-4000-8000-000000000099",requestedPermission:"community.protection.verify"}),/ORGANIZATION_CONTEXT_REQUIRED/);
 const approver={...base,permissions:["community.protection.approve"]} as const;
 assert.doesNotThrow(()=>assertAuthorized(approver,{organizationId:base.organizationId,requestedPermission:"community.protection.approve"}));
 const activator={...base,permissions:["community.protection.activate"]} as const;
 assert.doesNotThrow(()=>assertAuthorized(activator,{organizationId:base.organizationId,requestedPermission:"community.protection.activate"}));
});

test("Construction OS command and approval routes are explicitly allowlisted and non-financial",()=>{
 const command=authorizeRoute({method:"POST",route:"/v1/construction/commands",authClass:"member"});
 const approval=authorizeRoute({
  method:"POST",
  route:"/v1/construction/commands/11111111-1111-4111-8111-111111111111/approve",
  authClass:"member"
 });
 assert.equal(command.allowed,true);
 assert.equal(approval.allowed,true);
 assert.equal(command.policy?.financial,false);
 assert.equal(approval.policy?.financial,false);
 assert.equal(authorizeRoute({method:"GET",route:"/v1/construction/commands",authClass:"member"}).allowed,false);
 assert.equal(authorizeRoute({method:"POST",route:"/v1/construction/commands/11111111/execute",authClass:"member"}).allowed,false);
});

test("Construction AI usage and approval are distinct from project mutation permissions",()=>{
 const actor={
  userId:"20000000-0000-4000-8000-000000000001",
  organizationId:"20000000-0000-4000-8000-000000000002",
  sessionId:"session-btp",
  permissions:["btp.ai.use"]
 } as const;
 assert.doesNotThrow(()=>assertAuthorized(actor,{
  organizationId:actor.organizationId,requestedPermission:"btp.ai.use"
 }));
 assert.throws(()=>assertAuthorized(actor,{
  organizationId:actor.organizationId,requestedPermission:"btp.project.manage"
 }),/FORBIDDEN/);
 assert.throws(()=>assertAuthorized(actor,{
  organizationId:actor.organizationId,requestedPermission:"btp.ai.command.approve"
 }),/FORBIDDEN/);
});


test("Construction realtime stream is explicitly allowlisted and read-only",()=>{
 const route="/v1/construction/events/stream";
 const allowed=authorizeRoute({method:"GET",route,authClass:"member"});
 assert.equal(allowed.allowed,true);
 assert.equal(allowed.policy?.financial,false);
 assert.equal(authorizeRoute({method:"POST",route,authClass:"member"}).allowed,false);
 const principal={
  userId:"20000000-0000-4000-8000-000000000001",
  organizationId:"20000000-0000-4000-8000-000000000002",
  sessionId:"session-btp-stream",
  permissions:["btp.realtime.read"]
 } as const;
 assert.doesNotThrow(()=>assertAuthorized(principal,{
  organizationId:principal.organizationId,requestedPermission:"btp.realtime.read"
 }));
 assert.throws(()=>assertAuthorized({...principal,permissions:[]},{
  organizationId:principal.organizationId,requestedPermission:"btp.realtime.read"
 }),/FORBIDDEN/);
});


test("Construction read APIs require explicit non-financial read permissions",()=>{
 const cases=[
  ["/v1/construction/dashboard","btp.dashboard.read"],
  ["/v1/construction/projects","btp.project.read"],
  ["/v1/construction/projects/11111111-1111-4111-8111-111111111111","btp.project.read"],
  ["/v1/construction/sites","btp.site.read"],
  ["/v1/construction/tasks","btp.schedule.read"],
  ["/v1/construction/site-diary","btp.site.read"]
 ] as const;
 for(const [route,permission] of cases){
  const policy=authorizeRoute({method:"GET",route,authClass:"member"});
  assert.equal(policy.allowed,true,route);
  assert.equal(policy.policy?.financial,false,route);
  const principal={
   userId:"20000000-0000-4000-8000-000000000001",
   organizationId:"20000000-0000-4000-8000-000000000002",
   sessionId:"session-btp-read",
   permissions:[permission]
  } as const;
  assert.doesNotThrow(()=>assertAuthorized(principal,{
   organizationId:principal.organizationId,requestedPermission:permission
  }));
 }
 assert.equal(authorizeRoute({method:"POST",route:"/v1/construction/projects",authClass:"member"}).allowed,false);
 const projectOnly={
  userId:"20000000-0000-4000-8000-000000000003",
  organizationId:"20000000-0000-4000-8000-000000000002",
  sessionId:"session-btp-project-only",
  permissions:["btp.project.read"]
 } as const;
 assert.throws(()=>assertAuthorized(projectOnly,{
  organizationId:projectOnly.organizationId,requestedPermission:"btp.dashboard.read"
 }),/FORBIDDEN/);
});


test("BTP-007 procurement, inventory and equipment read routes are explicitly allowlisted and non-financial",()=>{
 const cases=[
  ["/v1/construction/suppliers","btp.purchase.read"],
  ["/v1/construction/materials","btp.purchase.read"],
  ["/v1/construction/purchase-requests","btp.purchase.read"],
  ["/v1/construction/purchase-orders","btp.purchase.read"],
  ["/v1/construction/goods-receipts","btp.purchase.read"],
  ["/v1/construction/inventory","btp.inventory.read"],
  ["/v1/construction/equipment","btp.equipment.read"],
  ["/v1/construction/equipment-maintenance","btp.equipment.read"]
 ] as const;
 for(const [route,permission] of cases){
  const policy=authorizeRoute({method:"GET",route,authClass:"member"});
  assert.equal(policy.allowed,true,route);
  assert.equal(policy.policy?.financial,false,route);
  const principal={
   userId:"20000000-0000-4000-8000-000000000004",
   organizationId:"20000000-0000-4000-8000-000000000002",
   sessionId:"session-btp-007-read",
   permissions:[permission]
  } as const;
  assert.doesNotThrow(()=>assertAuthorized(principal,{
   organizationId:principal.organizationId,requestedPermission:permission
  }));
  assert.equal(authorizeRoute({method:"POST",route,authClass:"member"}).allowed,false,route);
 }
});


test("BTP-015 upload completion is an explicit authenticated non-financial route",()=>{
 const route="/v1/construction/media-upload-intents/11111111-1111-4111-8111-111111111111/complete";
 const policy=authorizeRoute({method:"POST",route,authClass:"member"});
 assert.equal(policy.allowed,true);
 assert.equal(policy.policy?.financial,false);
 assert.equal(authorizeRoute({method:"GET",route,authClass:"member"}).allowed,false);
});


test("BTP-015 verified media publication and client byte streaming are explicit routes",()=>{
 const publish="/v1/construction/projects/11111111-1111-4111-8111-111111111111/media/22222222-2222-4222-8222-222222222222/publish";
 const publishPolicy=authorizeRoute({method:"POST",route:publish,authClass:"member"});
 assert.equal(publishPolicy.allowed,true);
 assert.equal(publishPolicy.policy?.financial,false);
 assert.equal(authorizeRoute({method:"GET",route:publish,authClass:"member"}).allowed,false);
 const media="/v1/construction/client/media/33333333-3333-4333-8333-333333333333/content";
 const mediaPolicy=authorizeRoute({method:"GET",route:media,authClass:"member"});
 assert.equal(mediaPolicy.allowed,true);
 assert.equal(mediaPolicy.policy?.financial,false);
 assert.equal(authorizeRoute({method:"POST",route:media,authClass:"member"}).allowed,false);
 const publisher={
  userId:"20000000-0000-4000-8000-000000000005",
  organizationId:"20000000-0000-4000-8000-000000000002",
  sessionId:"session-btp-media-publish",
  permissions:["btp.client.media.publish"]
 } as const;
 assert.doesNotThrow(()=>assertAuthorized(publisher,{
  organizationId:publisher.organizationId,requestedPermission:"btp.client.media.publish"
 }));
 assert.throws(()=>assertAuthorized({...publisher,permissions:[]},{
  organizationId:publisher.organizationId,requestedPermission:"btp.client.media.publish"
 }),/FORBIDDEN/);
});


test("BTP-020 invoice APIs are allowlisted as financial operations and deny unknown invoice routes",()=>{
 const cases=[
  ["GET","/v1/construction/projects/11111111-1111-4111-8111-111111111111/invoices"],
  ["POST","/v1/construction/projects/11111111-1111-4111-8111-111111111111/invoices/create"],
  ["POST","/v1/construction/invoices/22222222-2222-4222-8222-222222222222/items"],
  ["POST","/v1/construction/invoices/22222222-2222-4222-8222-222222222222/issue"],
  ["GET","/v1/construction/client/invoices"],
  ["GET","/v1/construction/client/invoices/22222222-2222-4222-8222-222222222222"]
 ] as const;
 for(const [method,route] of cases){
  const policy=authorizeRoute({method,route,authClass:"member"});
  assert.equal(policy.allowed,true,route);
  assert.equal(policy.policy?.financial,true,route);
 }
 assert.equal(authorizeRoute({method:"POST",route:"/v1/construction/client/invoices",authClass:"member"}).allowed,false);
 assert.equal(authorizeRoute({method:"GET",route:"/v1/construction/invoices/22222222-2222-4222-8222-222222222222/ledger",authClass:"member"}).allowed,false);
 assert.equal(authorizeRoute({method:"POST",route:"/v1/construction/invoices/22222222-2222-4222-8222-222222222222/settle",authClass:"member"}).allowed,false);
});

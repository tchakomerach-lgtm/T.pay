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


test("private partner document upload route is explicitly allowlisted as a non-financial member command",()=>{
 const route="/v1/community-tontine-mf/groups/11111111-1111-4111-8111-111111111111/partners/22222222-2222-4222-8222-222222222222/onboarding/33333333-3333-4333-8333-333333333333/documents";
 const allowed=authorizeRoute({method:"POST",route,authClass:"member"});
 assert.equal(allowed.allowed,true);
 assert.equal(allowed.policy?.financial,false);
 assert.equal(authorizeRoute({method:"GET",route,authClass:"member"}).allowed,false);
});


test("partner onboarding draft, contract, submit and evidence review commands are explicitly allowlisted",()=>{
 const base="/v1/community-tontine-mf/groups/11111111-1111-4111-8111-111111111111/partners/22222222-2222-4222-8222-222222222222/onboarding";
 const routes=[
  base+"/drafts",
  base+"/33333333-3333-4333-8333-333333333333/contract",
  base+"/33333333-3333-4333-8333-333333333333/submit",
  base+"/33333333-3333-4333-8333-333333333333/documents/44444444-4444-4444-8444-444444444444/review",
  base+"/33333333-3333-4333-8333-333333333333/documents/44444444-4444-4444-8444-444444444444/content",
  base+"/33333333-3333-4333-8333-333333333333/start-review",
  base+"/33333333-3333-4333-8333-333333333333/approve",
  base+"/33333333-3333-4333-8333-333333333333/reject",
  base+"/33333333-3333-4333-8333-333333333333/suspend",
  base+"/33333333-3333-4333-8333-333333333333/revoke"
 ];
 for(const route of routes)assert.equal(authorizeRoute({method:"POST",route,authClass:"member"}).allowed,true,route);
});


test("private evidence content is exposed only through the authenticated non-cacheable API route",()=>{
 const route="/v1/community-tontine-mf/groups/11111111-1111-4111-8111-111111111111/partners/22222222-2222-4222-8222-222222222222/onboarding/33333333-3333-4333-8333-333333333333/documents/44444444-4444-4444-8444-444444444444/content";
 const allowed=authorizeRoute({method:"GET",route,authClass:"member"});
 assert.equal(allowed.allowed,true);
 assert.equal(allowed.policy?.financial,false);
 assert.equal(authorizeRoute({method:"POST",route,authClass:"member"}).allowed,false);
});

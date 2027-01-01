import test from "node:test";
import assert from "node:assert/strict";
import { authorizeRoute } from "../packages/api-gateway/src/policy.js";

test("notification API endpoints are explicitly allowlisted for authenticated members",()=>{
 for(const [method,path] of [
  ["GET","/v1/experience/notifications"],
  ["GET","/v1/experience/notifications/stream"],
  ["POST","/v1/experience/notifications/read-all"],
  ["POST","/v1/experience/notifications/11111111-1111-4111-8111-111111111111/read"]
 ] as const){
  const result=authorizeRoute({method,route:path,authClass:"member"});
  assert.equal(result.allowed,true,path);
  assert.equal(result.policy?.financial,false);
 }
});

test("notification endpoints deny anonymous and unknown routes",()=>{
 assert.equal(authorizeRoute({method:"GET",route:"/v1/experience/notifications",authClass:"anonymous"}).allowed,false);
 assert.equal(authorizeRoute({method:"DELETE",route:"/v1/experience/notifications",authClass:"member"}).allowed,false);
});

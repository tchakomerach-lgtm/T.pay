import test from "node:test";
import assert from "node:assert/strict";
import { createSchoolApiServer } from "../packages/education/src/education-http.js";

const organizationId="11111111-1111-4111-8111-111111111111";
const actorId="22222222-2222-4222-8222-222222222222";
const projectId="33333333-3333-4333-8333-333333333333";

async function withServer(handler:(url:string)=>Promise<void>,permissions:readonly string[]){
  const scopedQueries:Array<{sql:string;values?:unknown[]}>=[];
  const invoice={id:"44444444-4444-4444-8444-444444444444",project_id:projectId,invoice_number:"BTP-2026-000001",status:"issued",currency:"XOF",subtotal_minor:"10000",tax_minor:"0",total_minor:"10000",paid_minor:"0",issue_date:"2026-12-01",due_date:"2026-12-15",issued_at:"2026-12-01T10:00:00.000Z",created_at:"2026-12-01T09:00:00.000Z"};
  const server=createSchoolApiServer({
    db:{async query(sql:string,values?:unknown[]){return {rows:[],rowCount:1};}} as never,
    async authenticate(){
      return {principal:{userId:actorId,organizationId,sessionId:"55555555-5555-4555-8555-555555555555",permissions:permissions as never},
        tenantId:"tenant-btp",session:{sessionId:"55555555-5555-4555-8555-555555555555",userId:actorId,organizationId,createdAt:Date.now(),expiresAt:Date.now()+60000,assurance:"standard" as const}};
    },
    async syncClient(){
      return {async query(sql:string,values?:unknown[]){
        scopedQueries.push({sql,...(values===undefined?{}:{values})});
        if(sql.includes("FROM construction_invoices WHERE tenant_id=$1 AND organization_id=$2 AND project_id=$3")){
          return {rows:[invoice],rowCount:1};
        }
        return {rows:[],rowCount:1};
      },release(){} } as never;
    }
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const address=server.address();
  if(!address||typeof address==="string")throw new Error("TEST_SERVER_ADDRESS_UNAVAILABLE");
  try{await handler("http://127.0.0.1:"+address.port);return scopedQueries;}
  finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
}

test("construction invoice list is scoped to the authenticated tenant and organization",async()=>{
  const queries=await withServer(async base=>{
    const response=await fetch(base+"/v1/construction/projects/"+projectId+"/invoices",{headers:{authorization:"Bearer test-session"}});
    assert.equal(response.status,200);
    const body=await response.json() as {data:{items:Array<{invoice_number:string}>}};
    assert.equal(body.data.items[0]?.invoice_number,"BTP-2026-000001");
  },["btp.invoice.read"]);
  const invoiceQuery=queries.find(q=>q.sql.includes("FROM construction_invoices WHERE tenant_id=$1 AND organization_id=$2 AND project_id=$3"));
  assert.deepEqual(invoiceQuery?.values,["tenant-btp",organizationId,projectId]);
});

test("construction invoice list rejects actors without invoice-read permission",async()=>{
  const queries=await withServer(async base=>{
    const response=await fetch(base+"/v1/construction/projects/"+projectId+"/invoices",{headers:{authorization:"Bearer test-session"}});
    assert.equal(response.status,403);
  },[]);
  assert.equal(queries.length,0);
});

import test from "node:test";
import assert from "node:assert/strict";
import { CommunityTontineMfOperationsService } from "../packages/microfinance/src/community-tontine-mf-operations.js";
import { PostgresCommunityTontineMfAccessRepository, PostgresCommunityTontineMfReconciliationRepository } from "../packages/microfinance/src/community-tontine-mf-repositories.js";

const id = "11111111-1111-4111-8111-111111111111" as any;
const other = "22222222-2222-4222-8222-222222222222" as any;
const access = { id, organizationId:id, tontineGroupId:id, microfinanceId:id, actorId:other, role:"settlement_officer" as const, status:"active" as const, grantedBy:other, createdAt:"2026-10-05T00:00:00Z" };
const accessRepository = {
  getActive: async (org:string, group:string, mf:string, role:string) =>
    org === id && group === id && mf === id && role === "settlement_officer" ? access : null
};
const reconciliationRepository = { listOpen: async () => [], save: async () => undefined };
const settlementRepository = { savePrepared: async (_org:string, instruction:any) => instruction };

test("settlement preparation requires a persisted, scoped grant and durable storage", async () => {
  const service = new CommunityTontineMfOperationsService(accessRepository as any, reconciliationRepository as any, settlementRepository as any);
  const instruction = {
    id, tontineGroupId:id, microfinanceId:id, payoutId:id, beneficiaryClientId:id,
    amountMinor:1000n, currency:"XOF", destinationRef:"mf:c1",
    requiresHumanApproval:true, state:"prepared" as const, createdAt:"2026-10-05T12:00:00Z"
  };
  const prepared = await service.prepareSettlement(access,id,instruction,other);
  assert.equal(prepared.state,"prepared");
  assert.equal(prepared.preparedBy,other);
  await assert.rejects(() => service.prepareSettlement(
    {...access, microfinanceId:other}, id, instruction, other
  ), /(ACCESS_NOT_ACTIVE|PARTNER_SCOPE_DENIED)/);
  await assert.rejects(() => service.prepareSettlement(access,id,instruction,"" as any), /PREPARER_REQUIRED/);
});

test("partner operations fail closed when the approved KYC evidence is no longer current", async () => {
  const reconciliationAccess = {...access, role:"reconciliation_officer" as const};
  const expiredRepository = {...accessRepository, getActive: async (_org:string,_group:string,_mf:string,role:string) => role === "reconciliation_officer" ? reconciliationAccess : access, isKycValid: async () => false};
  const service = new CommunityTontineMfOperationsService(expiredRepository as any, reconciliationRepository as any, settlementRepository as any);
  const instruction = {
    id, tontineGroupId:id, microfinanceId:id, payoutId:id, beneficiaryClientId:id,
    amountMinor:1000n, currency:"XOF", destinationRef:"mf:c1",
    requiresHumanApproval:true, state:"prepared" as const, createdAt:"2026-10-05T12:00:00Z"
  };
  await assert.rejects(() => service.prepareSettlement(access,id,instruction,other), /KYC_NOT_CURRENT/);
  assert.deepEqual(await service.listReconciliation(reconciliationAccess,id,id,other),[],"expired KYC must not prevent read-only reconciliation recovery");
});

test("reconciliation queue is capability protected by the persisted grant", async () => {
  const service = new CommunityTontineMfOperationsService(accessRepository as any, reconciliationRepository as any, settlementRepository as any);
  await assert.rejects(() => service.listReconciliation(access,id,id,other), /CAPABILITY_DENIED/);
  const noGrant = {...access, role:"reconciliation_officer" as const};
  await assert.rejects(() => service.listReconciliation(noGrant,id,id,other), /ACCESS_NOT_ACTIVE/);
});


test("reconciliation persistence query is scoped to organization, group, and partner", async () => {
  const calls: Array<{sql:string; values:unknown[]}> = [];
  const db:any = {
    query: async (sql:string, values:unknown[] = []) => { calls.push({sql,values}); return {rows:[]}; },
    transaction: async (work:(tx:any)=>Promise<unknown>) => work(db)
  };
  const repository = new PostgresCommunityTontineMfReconciliationRepository(db);
  await repository.listOpen(id, other, id);
  assert.match(calls[0]!.sql,/set_config\('tpay.organization_id'/);
  assert.match(calls[1]!.sql,/set_config\('tpay.microfinance_id'/);
  assert.match(calls[2]!.sql,/organization_id=\$1 AND tontine_group_id=\$2 AND microfinance_id=\$3/);
  assert.deepEqual(calls[2]!.values,[id,other,id]);
});

test("partner access lookup is bound to the authenticated staff actor", async () => {
  const calls: Array<{sql:string; values:unknown[]}> = [];
  const db:any = {
    query: async (sql:string, values:unknown[] = []) => { calls.push({sql,values}); return {rows:[]}; },
    transaction: async (work:(tx:any)=>Promise<unknown>) => work(db)
  };
  const repository = new PostgresCommunityTontineMfAccessRepository(db);
  await repository.getActive(id,id,id,"settlement_officer",other);
  assert.match(calls[0]!.sql,/set_config\('tpay.organization_id'/);
  assert.match(calls[1]!.sql,/set_config\('tpay.microfinance_id'/);
  assert.match(calls[2]!.sql,/set_config\('tpay.microfinance_actor_id'/);
  assert.match(calls[3]!.sql,/actor_id=\$5/);
  assert.deepEqual(calls[3]!.values,[id,id,id,"settlement_officer",other]);
});

test("settlement preparation rejects a grant belonging to another staff actor", async () => {
  const service = new CommunityTontineMfOperationsService(accessRepository as any, reconciliationRepository as any, settlementRepository as any);
  const instruction = { id,tontineGroupId:id,microfinanceId:id,payoutId:id,beneficiaryClientId:id,
    amountMinor:1000n,currency:"XOF",destinationRef:"mf:c1",requiresHumanApproval:true,state:"prepared" as const,createdAt:"2026-10-05T12:00:00Z" };
  await assert.rejects(() => service.prepareSettlement(access,id,instruction,id), /ACCESS_NOT_ACTIVE/);
});

test("reconciliation rejects a partner grant when authenticated actor differs", async () => {
  const service = new CommunityTontineMfOperationsService(accessRepository as any, reconciliationRepository as any, settlementRepository as any);
  await assert.rejects(() => service.listReconciliation(access,id,id,id), /ACCESS_NOT_ACTIVE/);
});

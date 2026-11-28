import type { UUID } from "../../domain/src/types.js";
import { assertMembershipCanContribute, type CommunityTontineGroup, type CommunityTontineMembership, type TontineBeneficiarySlot, type TontineContribution } from "./community-tontine.js";
import { assertPayoutAllowed, type TontineRules } from "./tontine-rules.js";
import { reconcileTontinePayment, type TontineExternalRecord, type TontineInternalRecord } from "./tontine-reconciliation.js";

export interface CommunityTontineRepository {
  findGroup(id: UUID): Promise<CommunityTontineGroup | undefined>;
  findMembership(id: UUID): Promise<CommunityTontineMembership | undefined>;
  findContributionByIdempotency(key: string): Promise<TontineContribution | undefined>;
  insertContribution(contribution: TontineContribution): Promise<void>;
  findBeneficiarySlot(id: UUID): Promise<TontineBeneficiarySlot | undefined>;
  /** Persist a payout as paid only after Financial Core returns a settled Ledger transaction. Must be idempotent on slotId and ledgerTransactionId. */
  markBeneficiaryPaid(input: { organizationId: UUID; slotId: UUID; paidAt: string; ledgerTransactionId: string; settlementReference: string; idempotencyKey: string }): Promise<void>;
}

export interface TontineNotificationPort {
  notify(input: { groupId: UUID; memberId?: UUID; type: string; referenceId: string }): Promise<void>;
}

export interface TontineProviderPort {
  /** Provider completion is evidence only; Financial Core confirmation is a separate verified settlement. */
  initiate(input: { contribution: TontineContribution }): Promise<{ providerReference: string; status: "pending" | "completed" }>;
}

/** Financial Core is the sole authority allowed to settle a beneficiary payout and post its Ledger transaction. */
export interface TontineFinancialCorePayoutPort {
  settleBeneficiaryPayout(input: {
    groupId: UUID;
    beneficiarySlotId: UUID;
    beneficiaryMemberId: UUID;
    amountMinor: bigint;
    currency: string;
    idempotencyKey: string;
    preparedBy?: UUID;
    approvedBy?: UUID;
  }): Promise<
    | { status: "pending" }
    | { status: "settled"; ledgerTransactionId: string; settlementReference: string; settledAt: string }
  >;
}

export async function createContributionIntent(
  input: Omit<TontineContribution, "status">,
  deps: { repository: CommunityTontineRepository }
): Promise<TontineContribution> {
  const group = await deps.repository.findGroup(input.groupId);
  const membership = await deps.repository.findMembership(input.membershipId);
  if (!group || !membership || membership.groupId !== group.id) throw new Error("TONTINE_CONTEXT_INVALID");
  assertMembershipCanContribute(membership);
  if (input.currency !== group.currency) throw new Error("TONTINE_CURRENCY_MISMATCH");
  if (input.amountMinor < group.minimumAmountMinor) throw new Error("TONTINE_BELOW_MINIMUM");
  if (group.contributionMode === "fixed" && input.amountMinor !== group.fixedAmountMinor) throw new Error("TONTINE_FIXED_AMOUNT_REQUIRED");
  if (group.contributionMode === "goal" && group.targetMinor !== undefined && input.amountMinor > group.targetMinor) throw new Error("TONTINE_GOAL_CONTRIBUTION_EXCEEDS_TARGET");
  const existing = await deps.repository.findContributionByIdempotency(input.idempotencyKey);
  if (existing) return existing;
  const contribution: TontineContribution = { ...input, status: "pending" };
  await deps.repository.insertContribution(contribution);
  return contribution;
}

export async function initiateContributionPayment(
  contribution: TontineContribution,
  deps: {
    provider: TontineProviderPort;
    notifications: TontineNotificationPort;
    repository: Pick<CommunityTontineRepository, "findMembership">;
  }
): Promise<{ providerReference: string; status: "pending"; providerReportedStatus: "pending" | "completed" }> {
  const membership = await deps.repository.findMembership(contribution.membershipId);
  if (!membership || membership.groupId !== contribution.groupId) throw new Error("TONTINE_CONTEXT_INVALID");
  const result = await deps.provider.initiate({ contribution });
  // A provider response cannot confirm a contribution or post the Ledger.
  // Keep the domain state pending until signed callback verification and Financial Core settlement complete.
  await deps.notifications.notify({
    groupId: contribution.groupId,
    memberId: membership.clientId,
    type: result.status === "completed" ? "tontine.contribution.provider_reported_completed" : "tontine.contribution.pending",
    referenceId: contribution.id
  });
  return { providerReference: result.providerReference, status: "pending", providerReportedStatus: result.status };
}

export async function settleBeneficiaryPayout(
  group: CommunityTontineGroup,
  slot: TontineBeneficiarySlot,
  rules: TontineRules,
  input: {
    kycVerified: boolean;
    humanApproved: boolean;
    idempotencyKey: string;
    preparedBy?: UUID;
    approvedBy?: UUID;
  },
  deps: {
    repository: Pick<CommunityTontineRepository, "markBeneficiaryPaid">;
    financialCore: TontineFinancialCorePayoutPort;
    notifications: TontineNotificationPort;
  }
): Promise<{ status: "pending" } | { status: "settled"; ledgerTransactionId: string; settlementReference: string }> {
  if (slot.groupId !== group.id) throw new Error("TONTINE_PAYOUT_GROUP_MISMATCH");
  // Organization scope is mandatory before Financial Core settlement and persistence.
  if (!group.organizationId) throw new Error("TONTINE_ORGANIZATION_SCOPE_REQUIRED");
  if (!/^[A-Za-z0-9._:-]{12,128}$/.test(input.idempotencyKey)) throw new Error("TONTINE_PAYOUT_IDEMPOTENCY_KEY_INVALID");
  assertPayoutAllowed(group, slot, rules, input.kycVerified, input.humanApproved);
  if (rules.requireHumanApprovalForPayout && (!input.preparedBy || !input.approvedBy || input.preparedBy === input.approvedBy)) {
    throw new Error("TONTINE_PAYOUT_MAKER_CHECKER_REQUIRED");
  }
  const result = await deps.financialCore.settleBeneficiaryPayout({
    groupId: group.id,
    beneficiarySlotId: slot.id,
    beneficiaryMemberId: slot.beneficiaryMemberId,
    amountMinor: slot.amountTargetMinor,
    currency: group.currency,
    idempotencyKey: input.idempotencyKey,
    ...(input.preparedBy ? { preparedBy: input.preparedBy } : {}),
    ...(input.approvedBy ? { approvedBy: input.approvedBy } : {})
  });
  if (result.status === "pending") {
    await deps.notifications.notify({ groupId: group.id, type: "tontine.beneficiary.settlement_pending", referenceId: slot.id });
    return { status: "pending" };
  }
  if (!result.ledgerTransactionId.trim() || !result.settlementReference.trim() || !Number.isFinite(Date.parse(result.settledAt))) {
    throw new Error("TONTINE_FINANCIAL_CORE_SETTLEMENT_EVIDENCE_INVALID");
  }
  // The Financial Core idempotency key makes retries safe if persistence or notification fails after Ledger settlement.
  await deps.repository.markBeneficiaryPaid({
    organizationId: group.organizationId,
    slotId: slot.id,
    paidAt: result.settledAt,
    ledgerTransactionId: result.ledgerTransactionId,
    settlementReference: result.settlementReference,
    idempotencyKey: input.idempotencyKey
  });
  await deps.notifications.notify({ groupId: group.id, type: "tontine.beneficiary.paid", referenceId: slot.id });
  return { status: "settled", ledgerTransactionId: result.ledgerTransactionId, settlementReference: result.settlementReference };
}

export function reconcileExternalPayment(
  external: TontineExternalRecord | undefined,
  internal: TontineInternalRecord | undefined
) {
  return reconcileTontinePayment(external, internal);
}

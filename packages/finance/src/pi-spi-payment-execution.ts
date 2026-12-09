import { createHash } from "node:crypto";
import type { PaymentIntent } from "./payment-intent.js";
import type { PiSpiBusinessGateway, PiSpiPaymentCommand, PiSpiPaymentResult } from "./pi-spi-business.js";
import type { PostgresPiSpiPaymentAttemptStore, PiSpiPaymentAttempt } from "./pi-spi-payment-attempt-store.js";

export interface PiSpiPaymentExecutionInput {
  readonly intent: PaymentIntent;
  readonly participantId: string;
  readonly transactionId: string;
  /** Alias values must be resolved by trusted server-side account mapping, never copied from an untrusted client payload. */
  readonly payerAlias?: string;
  readonly payeeAlias: string;
  readonly remittanceInformation?: string;
  readonly now: string;
}
export interface PiSpiPaymentExecutionResult {
  readonly attempt: PiSpiPaymentAttempt;
  readonly replayed: boolean;
}

/**
 * Connects an approved Financial Core PaymentIntent to the PI-SPI provider.
 * The provider call is deliberately outside PostgreSQL transactions.
 * This service records provider evidence only; it never posts the Ledger.
 */
export class PiSpiPaymentExecutionService {
  constructor(
    private readonly attempts: PostgresPiSpiPaymentAttemptStore,
    private readonly gateway: PiSpiBusinessGateway,
  ) {}

  async execute(input: PiSpiPaymentExecutionInput): Promise<PiSpiPaymentExecutionResult> {
    const intent = input.intent;
    if (intent.state !== "approved") throw new Error("PI_SPI_PAYMENT_INTENT_NOT_APPROVED");
    if (intent.currency !== "XOF" || intent.amountMinor <= 0n) throw new Error("PI_SPI_PAYMENT_INTENT_AMOUNT_INVALID");
    if (!input.participantId || !input.transactionId || !input.payeeAlias) throw new Error("PI_SPI_PAYMENT_ROUTE_INCOMPLETE");
    if (input.participantId !== this.gateway.participantId) throw new Error("PI_SPI_PARTICIPANT_CONTEXT_MISMATCH");
    const identifier = /^[A-Za-z0-9._:-]{1,200}$/;
    if (!identifier.test(input.transactionId) || !identifier.test(input.payeeAlias) || (input.payerAlias && !identifier.test(input.payerAlias))) {
      throw new Error("PI_SPI_PAYMENT_ROUTE_IDENTIFIER_INVALID");
    }

    const command: PiSpiPaymentCommand = {
      organizationId: intent.organizationId,
      idempotencyKey: intent.idempotencyKey,
      amountMinor: intent.amountMinor,
      currency: "XOF",
      ...(input.payerAlias ? { payerAlias: input.payerAlias } : {}),
      payeeAlias: input.payeeAlias,
      transactionId: input.transactionId,
      ...(input.remittanceInformation ? { remittanceInformation: input.remittanceInformation } : {}),
    };
    const requestHash = createHash("sha256").update(JSON.stringify({
      paymentIntentId: intent.id,
      organizationId: intent.organizationId,
      participantId: input.participantId,
      transactionId: input.transactionId,
      payerAlias: input.payerAlias ?? null,
      payeeAlias: input.payeeAlias,
      amountMinor: intent.amountMinor.toString(),
      currency: intent.currency,
      remittanceInformation: input.remittanceInformation ?? null,
    })).digest("hex");
    const reservation = await this.attempts.reserve({
      organizationId: intent.organizationId,
      paymentIntentId: intent.id,
      participantId: input.participantId,
      transactionId: input.transactionId,
      idempotencyKey: intent.idempotencyKey,
      requestHash,
      amountMinor: intent.amountMinor,
      currency: "XOF",
      now: input.now,
    });

    if (reservation.replayed) {
      if (reservation.attempt.status === "provider_confirmed" || reservation.attempt.status === "rejected") {
        return { attempt: reservation.attempt, replayed: true };
      }
      // Never blindly resubmit after an uncertain prior attempt. Query the same txId.
      try {
        const status = await this.gateway.getPaymentStatus(input.transactionId);
        const attempt = await this.attempts.recordProviderResult({
          organizationId: intent.organizationId,
          participantId: input.participantId,
          transactionId: input.transactionId,
          result: status,
          now: input.now,
        });
        return { attempt, replayed: true };
      } catch {
        await this.attempts.markUnknown({
          organizationId: intent.organizationId,
          participantId: input.participantId,
          transactionId: input.transactionId,
          now: input.now,
        });
        throw new Error("PI_SPI_REPLAY_STATUS_UNKNOWN_RECONCILIATION_REQUIRED");
      }
    }

    let result: PiSpiPaymentResult;
    try {
      result = await this.gateway.sendPayment(command);
    } catch (error) {
      await this.attempts.markUnknown({
        organizationId: intent.organizationId,
        participantId: input.participantId,
        transactionId: input.transactionId,
        now: input.now,
      });
      throw new Error("PI_SPI_PROVIDER_OUTCOME_UNKNOWN_RECONCILIATION_REQUIRED", { cause: error });
    }
    const attempt = await this.attempts.recordProviderResult({
      organizationId: intent.organizationId,
      participantId: input.participantId,
      transactionId: input.transactionId,
      result,
      now: input.now,
    });
    return { attempt, replayed: false };
  }
}

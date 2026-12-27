import { createHash } from "node:crypto";
import { UnprocessableError } from "@shared/errors/application-error";
import type { CheckoutInput } from "../../checkout.service";
import type { IdempotentCheckoutOrder } from "../ports/checkout-models";

export function checkoutFingerprint(input: CheckoutInput): string {
  const payload = {
    version: 1,
    paymentMethod: input.paymentMethod,
    address: input.address,
    phone: input.phone,
    notes: input.notes ?? null,
    discountCode: input.discountCode ?? null,
    expectedTotal: input.expectedTotal ?? null,
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export function verifyCheckoutReplay(
  order: IdempotentCheckoutOrder,
  fingerprint: string,
) {
  if (
    !order.idempotencyFingerprint ||
    order.idempotencyFingerprint !== fingerprint
  ) {
    throw new UnprocessableError(
      "Idempotency key cannot be reused with a different or unverifiable checkout payload.",
    );
  }
  const { idempotencyFingerprint: _fingerprint, ...publicOrder } = order;
  return { order: publicOrder, idempotent: true as const };
}

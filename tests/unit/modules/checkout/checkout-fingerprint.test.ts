import { describe, expect, it } from "vitest";
import { checkoutFingerprint } from "@modules/checkout/application/idempotency/checkout-fingerprint";

const input = {
  paymentMethod: "COD" as const,
  address: "123 Main St",
  phone: "0123456789",
};

describe("checkoutFingerprint", () => {
  it("is stable and normalizes omitted optional fields", () => {
    expect(checkoutFingerprint(input)).toBe(
      checkoutFingerprint({ ...input, notes: undefined }),
    );
    expect(checkoutFingerprint(input)).toMatch(/^[a-f0-9]{64}$/);
  });
  it("changes for every meaningful request field", () => {
    const original = checkoutFingerprint(input);
    for (const change of [
      { address: "456 Main St" },
      { phone: "0999999999" },
      { notes: "" },
      { discountCode: "SAVE" },
      { expectedTotal: 0 },
    ]) {
      expect(checkoutFingerprint({ ...input, ...change })).not.toBe(original);
    }
  });
});

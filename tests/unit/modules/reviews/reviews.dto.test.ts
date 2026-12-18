import { describe, expect, it } from "vitest";
import {
  createReviewSchema,
  getReviewsQuerySchema,
} from "@modules/reviews/dto/reviews.dto";

const cuidProductId = `c${"a".repeat(24)}`;
const uuidProductId = "00000000-0000-4000-8000-000000000001";

describe("review product identifier contract", () => {
  it.each([cuidProductId, uuidProductId])(
    "accepts supported product ID format %s when creating a review",
    (productId) => {
      expect(
        createReviewSchema.safeParse({
          body: { productId, rating: 5, content: "Great product" },
        }).success,
      ).toBe(true);
    },
  );

  it("rejects malformed product IDs when creating a review", () => {
    expect(
      createReviewSchema.safeParse({
        body: {
          productId: "not-a-prisma-id",
          rating: 5,
          content: "Great product",
        },
      }).success,
    ).toBe(false);
  });

  it.each([cuidProductId, uuidProductId])(
    "accepts supported product ID format %s when listing reviews",
    (productId) => {
      expect(
        getReviewsQuerySchema.safeParse({
          params: { productId },
          query: {},
        }).success,
      ).toBe(true);
    },
  );

  it("rejects malformed product IDs when listing reviews", () => {
    expect(
      getReviewsQuerySchema.safeParse({
        params: { productId: "not-a-prisma-id" },
        query: {},
      }).success,
    ).toBe(false);
  });
});

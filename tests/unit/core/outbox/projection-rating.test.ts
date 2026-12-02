import { describe, expect, it, vi } from "vitest";
import { refreshProductRatingProjection } from "@core/outbox/projection-rating";
import { ProductCatalogProjectionDependencyError } from "@core/outbox/projection-dependency.error";

function createDb({
  lockedProjection = true,
  productExists = true,
  updatedCount = 1,
}: {
  lockedProjection?: boolean;
  productExists?: boolean;
  updatedCount?: number;
} = {}) {
  return {
    $queryRaw: vi
      .fn()
      .mockResolvedValue(lockedProjection ? [{ productId: "product-1" }] : []),
    product: {
      findUnique: vi
        .fn()
        .mockResolvedValue(productExists ? { id: "product-1" } : null),
    },
    review: {
      aggregate: vi
        .fn()
        .mockResolvedValue({ _avg: { rating: null }, _count: { rating: 0 } }),
    },
    productCatalogProjection: {
      updateMany: vi.fn().mockResolvedValue({ count: updatedCount }),
    },
  };
}

describe("refreshProductRatingProjection", () => {
  it("writes zero when no reviews have an average rating", async () => {
    const db = createDb();

    await refreshProductRatingProjection(db as never, "product-1");

    expect(db.$queryRaw).toHaveBeenCalledOnce();
    expect(db.review.aggregate).toHaveBeenCalledWith({
      where: { productId: "product-1" },
      _avg: { rating: true },
      _count: { rating: true },
    });
    expect(db.productCatalogProjection.updateMany).toHaveBeenCalledWith({
      where: { productId: "product-1" },
      data: { avgRating: 0, reviewCount: 0 },
    });
    expect(db.product.findUnique).not.toHaveBeenCalled();
  });

  it("throws a retryable dependency error when the product exists but its projection is missing", async () => {
    const db = createDb({ lockedProjection: false, productExists: true });

    await expect(
      refreshProductRatingProjection(db as never, "product-1"),
    ).rejects.toBeInstanceOf(ProductCatalogProjectionDependencyError);

    expect(db.product.findUnique).toHaveBeenCalledWith({
      where: { id: "product-1" },
      select: { id: true },
    });
    expect(db.review.aggregate).not.toHaveBeenCalled();
    expect(db.productCatalogProjection.updateMany).not.toHaveBeenCalled();
  });

  it("skips the event when both the projection and source product have been deleted", async () => {
    const db = createDb({ lockedProjection: false, productExists: false });

    await expect(
      refreshProductRatingProjection(db as never, "deleted-product"),
    ).resolves.toBeUndefined();

    expect(db.product.findUnique).toHaveBeenCalledOnce();
    expect(db.review.aggregate).not.toHaveBeenCalled();
    expect(db.productCatalogProjection.updateMany).not.toHaveBeenCalled();
  });

  it("throws instead of acknowledging when the locked projection cannot be updated", async () => {
    const db = createDb({ updatedCount: 0 });

    await expect(
      refreshProductRatingProjection(db as never, "product-1"),
    ).rejects.toBeInstanceOf(ProductCatalogProjectionDependencyError);
  });
});

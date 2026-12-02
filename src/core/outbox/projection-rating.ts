import type { PrismaClient } from "@prisma/client";
import { ProductCatalogProjectionDependencyError } from "./projection-dependency.error";

type ProductRatingDb = {
  product: Pick<PrismaClient["product"], "findUnique">;
  review: Pick<PrismaClient["review"], "aggregate">;
  productCatalogProjection: Pick<
    PrismaClient["productCatalogProjection"],
    "updateMany"
  >;
  $queryRaw: PrismaClient["$queryRaw"];
};

export async function refreshProductRatingProjection(
  db: ProductRatingDb,
  productId: string,
): Promise<void> {
  const projections = await db.$queryRaw<Array<{ productId: string }>>`
    SELECT "productId"
    FROM "product_catalog_projection"
    WHERE "productId" = ${productId}
    FOR UPDATE
  `;

  if (projections.length === 0) {
    const product = await db.product.findUnique({
      where: { id: productId },
      select: { id: true },
    });

    if (product) {
      throw new ProductCatalogProjectionDependencyError(productId);
    }

    return;
  }

  const rating = await db.review.aggregate({
    where: { productId },
    _avg: { rating: true },
    _count: { rating: true },
  });

  const updated = await db.productCatalogProjection.updateMany({
    where: { productId },
    data: {
      avgRating: rating._avg.rating ?? 0,
      reviewCount: rating._count.rating,
    },
  });

  if (updated.count === 0) {
    throw new ProductCatalogProjectionDependencyError(productId);
  }
}

export type { ProductRatingDb };

import { z } from "zod";

const productIdSchema = z.union(
  [
    z.string().uuid("Invalid product ID"),
    z.string().cuid("Invalid product ID"),
  ],
  { error: "Invalid product ID" },
);

export const createReviewSchema = z.object({
  body: z.object({
    productId: productIdSchema,
    rating: z
      .number()
      .int()
      .min(1, "Rating must be at least 1")
      .max(5, "Rating must be at most 5"),
    content: z.string().min(3, "Content must be at least 3 characters"),
  }),
});

export const getReviewsQuerySchema = z.object({
  query: z.object({
    page: z
      .string()
      .default("1")
      .transform(Number)
      .pipe(z.number().int().min(1)),
    limit: z
      .string()
      .default("10")
      .transform(Number)
      .pipe(z.number().int().min(1).max(50)),
  }),
  params: z.object({
    productId: productIdSchema,
  }),
});

export const reviewIdSchema = z.union(
  [
    z.string().uuid("Invalid review ID"),
    z.string().cuid("Invalid review ID"),
  ],
  { error: "Invalid review ID" },
);

export const deleteReviewParamsSchema = z.object({
  params: z.object({
    reviewId: reviewIdSchema,
  }),
});

export const adminGetAllReviewsQuerySchema = z.object({
  query: z.object({
    page: z
      .string()
      .default("1")
      .transform(Number)
      .pipe(z.number().int().min(1)),
    limit: z
      .string()
      .default("10")
      .transform(Number)
      .pipe(z.number().int().min(1).max(50)),
  }),
});

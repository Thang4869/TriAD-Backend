export class ProjectionDependencyError extends Error {
  readonly retryable = true;

  constructor(orderId: string) {
    super(`Order history projection prerequisite is missing for ${orderId}`);
    this.name = "ProjectionDependencyError";
  }
}

export class ProductCatalogProjectionDependencyError extends Error {
  readonly retryable = true;

  constructor(productId: string) {
    super(
      `Product catalog projection prerequisite is missing for ${productId}`,
    );
    this.name = "ProductCatalogProjectionDependencyError";
  }
}

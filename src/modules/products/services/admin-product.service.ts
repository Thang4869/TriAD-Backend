import {
  ValidationError,
  ResourceNotFoundError,
} from "@shared/errors/application-error";
import { Money } from "@shared/value-objects/money";
import type {
  CreateProductData,
  IProductsRepository,
  UpdateProductData,
  ProductSort,
} from "../application/ports/products.repository.port";
import { Product } from "../domain/product.entity";
import { ProductImageService } from "./product-image.service";
import { ProductSpecificationBuilder } from "../domain/specifications/product-specification";

const DEFAULT_ADMIN_LIMIT = 20;
const MAX_PAGE_LIMIT = 50;

export class AdminProductService {
  constructor(
    private readonly repository: IProductsRepository,
    private readonly imageService: ProductImageService,
  ) {}

  async adminFindAll(params: {
    page?: number;
    limit?: number;
    category?: string;
    keyword?: string;
    isActive?: boolean;
    sortBy?: string;
    sortOrder?: "asc" | "desc";
  }) {
    const {
      page = 1,
      limit = DEFAULT_ADMIN_LIMIT,
      category,
      keyword,
      isActive,
      sortBy = "createdAt",
      sortOrder = "desc",
    } = params;
    const safeLimit = Math.min(limit, MAX_PAGE_LIMIT);
    const skip = (page - 1) * safeLimit;

    const where = new ProductSpecificationBuilder()
      .withIsActive(isActive)
      .withCategory(category)
      .withKeyword(keyword)
      .build()
      .toFilter();

    const orderBy: ProductSort =
      sortBy === "price"
        ? { price: sortOrder }
        : sortBy === "name"
          ? { name: sortOrder }
          : sortBy === "stock"
            ? { stock: sortOrder }
            : { createdAt: sortOrder };

    const [products, total] = await Promise.all([
      this.repository.findManyAdmin({ where, orderBy, skip, take: safeLimit }),
      this.repository.count(where),
    ]);

    return {
      products,
      total,
      page,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
    };
  }

  async create(data: CreateProductData) {
    const existing = await this.repository.findBySlugId(data.slug);
    if (existing) throw new ValidationError("Slug already exists");
    const entity = Product.hydrate({
      id: crypto.randomUUID(),
      ...data,
      isActive: true,
    });
    entity.markCreated();
    return this.repository.createWithEvents(data, entity);
  }

  async update(id: string, data: UpdateProductData) {
    const product = await this.repository.findById(id);
    if (!product) throw new ResourceNotFoundError("Product not found");

    if (data.slug && data.slug !== product.slug) {
      const existing = await this.repository.findBySlugId(data.slug);
      if (existing) throw new ValidationError("Slug already exists");
    }

    if (data.price !== undefined && data.price !== product.price) {
      const entity = Product.hydrate(product);
      entity.changePrice(new Money(data.price));

      return this.repository.updateWithEvents(id, data, entity);
    }

    const entity = Product.hydrate(product);
    entity.markUpdated();

    return this.repository.updateWithEvents(id, data, entity);
  }

  async delete(id: string) {
    const product = await this.repository.findById(id);
    if (!product) throw new ResourceNotFoundError("Product not found");
    const entity = Product.hydrate(product);
    entity.deactivate();
    return this.repository.setActiveWithEvents(id, false, entity);
  }

  async restore(id: string) {
    const product = await this.repository.findById(id);
    if (!product) throw new ResourceNotFoundError("Product not found");
    const entity = Product.hydrate(product);
    entity.activate();
    return this.repository.setActiveWithEvents(id, true, entity);
  }

  async uploadImage(
    productId: string,
    buffer: Buffer,
    context?: { actorId?: string; actorRole?: string; requestId?: string },
  ) {
    return this.imageService.upload(productId, buffer, context);
  }
}

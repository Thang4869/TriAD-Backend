import prisma from "@core/database/prisma";
import {
  Prisma,
  Cart as PrismaCart,
  CartItem as PrismaCartItem,
} from "@prisma/client";
import { Cart } from "../../domain/cart.entity";
import { Money } from "@shared/value-objects/money";
import type {
  AddCartItemResult,
  ICartRepository,
} from "../../application/ports/cart.repository.port";
import type {
  CartWithItems,
  CartItemWithProduct,
  ProductStockInfo,
} from "../../application/ports/cart-models";
import { toSafeMoneyNumber } from "@shared/infrastructure/money-number";
import { persistDomainEvents } from "@core/outbox/persist-domain-events";

type PersistedCart = Prisma.CartGetPayload<{
  include: { items: { include: { product: true } } };
}>;

export class PrismaCartRepository implements ICartRepository {
  private static readonly PRODUCT_SUMMARY_SELECT = {
    id: true,
    name: true,
    price: true,
    images: true,
    stock: true,
    slug: true,
  } as const;

  async findCartWithItems(userId: string): Promise<CartWithItems | null> {
    const cart = await prisma.cart.findUnique({
      where: { userId },
      include: {
        items: {
          include: {
            product: { select: PrismaCartRepository.PRODUCT_SUMMARY_SELECT },
          },
        },
      },
    });
    return cart ? mapCartWithItems(cart) : null;
  }

  async createCartWithItems(userId: string): Promise<CartWithItems> {
    await prisma.cart.createMany({ data: [{ userId }], skipDuplicates: true });
    const cart = await prisma.cart.findUniqueOrThrow({
      where: { userId },
      include: {
        items: {
          include: {
            product: { select: PrismaCartRepository.PRODUCT_SUMMARY_SELECT },
          },
        },
      },
    });
    return mapCartWithItems(cart);
  }

  async findCartByUserId(userId: string): Promise<PrismaCart | null> {
    return prisma.cart.findUnique({ where: { userId } });
  }

  async createCart(userId: string): Promise<PrismaCart> {
    return prisma.cart.create({ data: { userId } });
  }

  async findProductStockInfo(
    productId: string,
  ): Promise<ProductStockInfo | null> {
    return prisma.product.findUnique({
      where: { id: productId },
      select: { id: true, stock: true, name: true },
    });
  }

  async addItemAtomically(
    userId: string,
    productId: string,
    quantity: number,
  ): Promise<AddCartItemResult> {
    return prisma.$transaction(
      async (tx) => {
        const persisted = await this.lockAndLoadCart(tx, userId);
        if (!persisted) throw new Error("CART_CREATION_FAILED");
        const [product] = await tx.$queryRaw<
          Array<{
            id: string;
            name: string;
            price: Parameters<typeof toSafeMoneyNumber>[0];
            stock: number;
            isActive: boolean;
          }>
        >`
        SELECT id, name, price, stock, "isActive" AS "isActive"
        FROM products WHERE id = ${productId} FOR UPDATE
      `;
        if (!product) return { status: "product_not_found" as const };
        if (!product.isActive) return { status: "product_inactive" as const };

        const aggregate = this.hydrate(persisted);
        const current =
          aggregate.items.find((item) => item.productId === productId)
            ?.quantity ?? 0;
        const nextQuantity = current + quantity;
        if (!Number.isSafeInteger(nextQuantity))
          return { status: "quantity_overflow" as const };
        if (nextQuantity > product.stock) {
          return {
            status: "insufficient_stock" as const,
            available: product.stock,
          };
        }

        aggregate.addItem(
          productId,
          product.name,
          new Money(toSafeMoneyNumber(product.price)),
          quantity,
        );
        const existing = persisted.items.find(
          (item) => item.productId === productId,
        );
        const saved = existing
          ? await tx.cartItem.update({
              where: { id: existing.id },
              data: { quantity: nextQuantity },
              include: { product: true },
            })
          : await tx.cartItem.create({
              data: { cartId: persisted.id, productId, quantity },
              include: { product: true },
            });
        await persistDomainEvents(tx, [aggregate]);
        return {
          status: "added" as const,
          item: mapCartItemWithProduct(saved),
        };
      },
      { isolationLevel: "ReadCommitted", timeout: 10_000 },
    );
  }

  async updateItemWithAggregate(
    userId: string,
    productId: string,
    quantity: number,
  ): Promise<CartItemWithProduct | null> {
    return prisma.$transaction(
      async (tx) => {
        const persisted = await this.lockAndLoadCart(tx, userId, false);
        if (!persisted) throw new Error("CART_NOT_FOUND");
        const aggregate = this.hydrate(persisted);
        const current = persisted.items.find(
          (item) => item.productId === productId,
        );
        if (!current) throw new Error("ITEM_NOT_FOUND");

        if (quantity > 0) {
          const [product] = await tx.$queryRaw<
            Array<{ stock: number; isActive: boolean }>
          >`
          SELECT stock, "isActive" AS "isActive"
          FROM products WHERE id = ${productId} FOR UPDATE
        `;
          if (product && !product.isActive) {
            throw new Error("PRODUCT_INACTIVE:Product is inactive");
          }
          if (!product || product.stock < quantity) {
            throw new Error(
              `INSUFFICIENT_STOCK:Not enough stock. Available: ${product?.stock ?? 0}`,
            );
          }
        }

        aggregate.updateItemQuantity(productId, quantity);
        if (quantity === 0) {
          await tx.cartItem.delete({ where: { id: current.id } });
          await persistDomainEvents(tx, [aggregate]);
          return null;
        }
        const saved = await tx.cartItem.update({
          where: { id: current.id },
          data: { quantity },
          include: { product: true },
        });
        await persistDomainEvents(tx, [aggregate]);
        return mapCartItemWithProduct(saved);
      },
      { isolationLevel: "ReadCommitted", timeout: 10_000 },
    );
  }

  async removeItemWithAggregate(
    userId: string,
    productId: string,
  ): Promise<void> {
    await prisma.$transaction(
      async (tx) => {
        const persisted = await this.lockAndLoadCart(tx, userId, false);
        if (!persisted) throw new Error("CART_NOT_FOUND");
        const item = persisted.items.find(
          (candidate) => candidate.productId === productId,
        );
        if (!item) throw new Error("ITEM_NOT_FOUND");
        const aggregate = this.hydrate(persisted);
        aggregate.removeItem(productId);
        await tx.cartItem.delete({ where: { id: item.id } });
        await persistDomainEvents(tx, [aggregate]);
      },
      { isolationLevel: "ReadCommitted", timeout: 10_000 },
    );
  }

  async clearCartWithAggregate(userId: string): Promise<number> {
    return prisma.$transaction(
      async (tx) => {
        const persisted = await this.lockAndLoadCart(tx, userId, false);
        if (!persisted) throw new Error("CART_NOT_FOUND");
        const aggregate = this.hydrate(persisted);
        const count = persisted.items.length;
        aggregate.clear();
        if (count > 0) {
          await tx.cartItem.deleteMany({ where: { cartId: persisted.id } });
          await persistDomainEvents(tx, [aggregate]);
        }
        return count;
      },
      { isolationLevel: "ReadCommitted", timeout: 10_000 },
    );
  }

  async findCartItem(
    cartId: string,
    productId: string,
  ): Promise<PrismaCartItem | null> {
    return prisma.cartItem.findUnique({
      where: { cartId_productId: { cartId, productId } },
    });
  }

  async createCartItem(
    cartId: string,
    productId: string,
    quantity: number,
  ): Promise<CartItemWithProduct> {
    const item = await prisma.cartItem.create({
      data: { cartId, productId, quantity },
      include: { product: true },
    });
    return mapCartItemWithProduct(item);
  }

  async updateCartItemQuantity(
    itemId: string,
    quantity: number,
  ): Promise<CartItemWithProduct> {
    const item = await prisma.cartItem.update({
      where: { id: itemId },
      data: { quantity },
      include: { product: true },
    });
    return mapCartItemWithProduct(item);
  }

  async deleteCartItem(itemId: string): Promise<void> {
    await prisma.cartItem.delete({ where: { id: itemId } });
  }

  async deleteCartItemsByCartId(cartId: string): Promise<number> {
    const result = await prisma.cartItem.deleteMany({ where: { cartId } });
    return result.count;
  }

  private async lockAndLoadCart(
    tx: Prisma.TransactionClient,
    userId: string,
    createIfMissing = true,
  ): Promise<PersistedCart | null> {
    if (createIfMissing) {
      await tx.cart.createMany({ data: [{ userId }], skipDuplicates: true });
    }
    const existing = await tx.cart.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!existing) return null;
    await tx.$queryRaw<
      Array<{ id: string }>
    >`SELECT id FROM carts WHERE id = ${existing.id} FOR UPDATE`;
    return tx.cart.findUniqueOrThrow({
      where: { id: existing.id },
      include: { items: { include: { product: true } } },
    });
  }

  private hydrate(persisted: PersistedCart): Cart {
    return Cart.hydrate({
      id: persisted.id,
      userId: persisted.userId,
      items: persisted.items.map((item) => ({
        productId: item.productId,
        productName: item.product.name,
        price: toSafeMoneyNumber(item.product.price),
        quantity: item.quantity,
      })),
    });
  }
}

function mapCartWithItems(cart: {
  id: string;
  userId: string;
  createdAt: Date;
  updatedAt: Date;
  items: Array<{
    id: string;
    cartId: string;
    productId: string;
    quantity: number;
    createdAt: Date;
    updatedAt: Date;
    product: {
      id: string;
      name: string;
      price: Parameters<typeof toSafeMoneyNumber>[0];
      images: string[];
      stock: number;
      slug: string;
    };
  }>;
}): CartWithItems {
  return {
    ...cart,
    items: cart.items.map((item) => ({
      ...item,
      product: {
        ...item.product,
        price: toSafeMoneyNumber(item.product.price),
      },
    })),
  };
}

function mapCartItemWithProduct(item: {
  id: string;
  cartId: string;
  productId: string;
  quantity: number;
  createdAt: Date;
  updatedAt: Date;
  product: {
    id: string;
    name: string;
    description: string | null;
    price: Parameters<typeof toSafeMoneyNumber>[0];
    stock: number;
    version: number;
    category: string;
    images: string[];
    slug: string;
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
  };
}): CartItemWithProduct {
  return {
    ...item,
    product: { ...item.product, price: toSafeMoneyNumber(item.product.price) },
  };
}

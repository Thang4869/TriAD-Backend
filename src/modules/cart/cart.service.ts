import {
  ResourceNotFoundError,
  ValidationError,
} from "@shared/errors/application-error";
import type { ICartRepository } from "./application/ports/cart.repository.port";
import type {
  CartWithItems,
  CartItemWithProduct,
} from "./application/ports/cart-models";

export interface ICartService {
  getCart(userId: string): Promise<CartWithItems>;
  addItem(
    userId: string,
    productId: string,
    quantity: number,
  ): Promise<CartItemWithProduct>;
  updateItem(
    userId: string,
    productId: string,
    quantity: number,
  ): Promise<CartItemWithProduct | null>;
  removeItem(userId: string, productId: string): Promise<void>;
  clearCart(userId: string): Promise<{ count: number }>;
}

export class CartService implements ICartService {
  constructor(private readonly repository: ICartRepository) {}

  async getCart(userId: string): Promise<CartWithItems> {
    const cart = await this.repository.findCartWithItems(userId);
    return cart ?? this.repository.createCartWithItems(userId);
  }

  async addItem(
    userId: string,
    productId: string,
    quantity: number,
  ): Promise<CartItemWithProduct> {
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      throw new ValidationError("Quantity must be a positive safe integer");
    }

    const result = await this.repository.addItemAtomically(
      userId,
      productId,
      quantity,
    );
    switch (result.status) {
      case "added":
        return result.item;
      case "product_not_found":
        throw new ResourceNotFoundError("Product not found");
      case "product_inactive":
        throw new ValidationError("Product is inactive");
      case "insufficient_stock":
        throw new ValidationError(
          `Not enough stock. Available: ${result.available}`,
        );
      case "quantity_overflow":
        throw new ValidationError("Cart quantity exceeds safe integer range");
    }
  }

  async updateItem(
    userId: string,
    productId: string,
    quantity: number,
  ): Promise<CartItemWithProduct | null> {
    if (!Number.isSafeInteger(quantity) || quantity < 0) {
      throw new ValidationError("Quantity must be a non-negative safe integer");
    }
    try {
      return await this.repository.updateItemWithAggregate(
        userId,
        productId,
        quantity,
      );
    } catch (error) {
      if (error instanceof Error && error.message === "CART_NOT_FOUND") {
        throw new ResourceNotFoundError("Cart not found");
      }
      if (error instanceof Error && error.message === "ITEM_NOT_FOUND") {
        throw new ResourceNotFoundError("Item not in cart");
      }
      if (
        error instanceof Error &&
        error.message.startsWith("PRODUCT_INACTIVE:")
      ) {
        throw new ValidationError(
          error.message.slice("PRODUCT_INACTIVE:".length),
        );
      }
      if (
        error instanceof Error &&
        error.message.startsWith("INSUFFICIENT_STOCK:")
      ) {
        throw new ValidationError(
          error.message.slice("INSUFFICIENT_STOCK:".length),
        );
      }
      throw error;
    }
  }

  async removeItem(userId: string, productId: string): Promise<void> {
    try {
      await this.repository.removeItemWithAggregate(userId, productId);
    } catch (error) {
      if (error instanceof Error && error.message === "CART_NOT_FOUND") {
        throw new ResourceNotFoundError("Cart not found");
      }
      if (error instanceof Error && error.message === "ITEM_NOT_FOUND") {
        throw new ResourceNotFoundError("Item not in cart");
      }
      throw error;
    }
  }

  async clearCart(userId: string): Promise<{ count: number }> {
    try {
      return { count: await this.repository.clearCartWithAggregate(userId) };
    } catch (error) {
      if (error instanceof Error && error.message === "CART_NOT_FOUND") {
        throw new ResourceNotFoundError("Cart not found");
      }
      throw error;
    }
  }
}

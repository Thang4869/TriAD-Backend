import { describe, it, expect, vi, beforeEach } from "vitest";
import { CartService } from "@modules/cart/cart.service";
import type { CartItemWithProduct } from "@modules/cart/application/ports/cart-models";
import type { ICartRepository } from "@modules/cart/application/ports/cart.repository.port";
import {
  ValidationError,
  ResourceNotFoundError,
} from "@shared/errors/application-error";

function createFakeRepository(
  overrides: Partial<ICartRepository> = {},
): ICartRepository {
  return {
    findCartWithItems: vi.fn().mockResolvedValue(null),
    createCartWithItems: vi.fn(),
    findCartByUserId: vi.fn().mockResolvedValue(null),
    createCart: vi.fn(),
    findProductStockInfo: vi.fn().mockResolvedValue(null),
    addItemAtomically: vi
      .fn()
      .mockResolvedValue({ status: "product_not_found" }),
    updateItemWithAggregate: vi.fn().mockResolvedValue(null),
    removeItemWithAggregate: vi.fn().mockResolvedValue(undefined),
    clearCartWithAggregate: vi.fn().mockResolvedValue(0),
    findCartItem: vi.fn().mockResolvedValue(null),
    createCartItem: vi.fn(),
    updateCartItemQuantity: vi.fn(),
    deleteCartItem: vi.fn().mockResolvedValue(undefined),
    deleteCartItemsByCartId: vi.fn().mockResolvedValue(0),
    ...overrides,
  };
}

describe("CartService aggregate-backed mutations", () => {
  beforeEach(() => vi.clearAllMocks());

  it("rejects invalid add quantity before repository access", async () => {
    const repository = createFakeRepository();
    await expect(
      new CartService(repository).addItem("u", "p", 0),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(repository.addItemAtomically).not.toHaveBeenCalled();
  });

  it("returns the item produced by the atomic aggregate operation", async () => {
    const item = { id: "ci1", quantity: 2 } as unknown as CartItemWithProduct;
    const repository = createFakeRepository({
      addItemAtomically: vi.fn().mockResolvedValue({ status: "added", item }),
    });
    await expect(
      new CartService(repository).addItem("u", "p", 2),
    ).resolves.toBe(item);
  });

  it("maps missing products and stock/overflow failures", async () => {
    const missing = createFakeRepository({
      addItemAtomically: vi
        .fn()
        .mockResolvedValue({ status: "product_not_found" }),
    });
    await expect(
      new CartService(missing).addItem("u", "p", 1),
    ).rejects.toBeInstanceOf(ResourceNotFoundError);
    const inactive = createFakeRepository({
      addItemAtomically: vi
        .fn()
        .mockResolvedValue({ status: "product_inactive" }),
    });
    await expect(
      new CartService(inactive).addItem("u", "p", 1),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      new CartService(inactive).addItem("u", "p", 1),
    ).rejects.toThrow("Product is inactive");
    const stock = createFakeRepository({
      addItemAtomically: vi
        .fn()
        .mockResolvedValue({ status: "insufficient_stock", available: 2 }),
    });
    await expect(new CartService(stock).addItem("u", "p", 3)).rejects.toThrow(
      "Available: 2",
    );
    const overflow = createFakeRepository({
      addItemAtomically: vi
        .fn()
        .mockResolvedValue({ status: "quantity_overflow" }),
    });
    await expect(
      new CartService(overflow).addItem("u", "p", 1),
    ).rejects.toThrow("safe integer");
  });

  it("validates update quantity and delegates mutation to aggregate persistence", async () => {
    const updated = { id: "ci1", quantity: 4 } as CartItemWithProduct;
    const update = vi.fn().mockResolvedValue(updated);
    const repository = createFakeRepository({
      updateItemWithAggregate: update,
    });
    const service = new CartService(repository);
    await expect(service.updateItem("u", "p", -1)).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(service.updateItem("u", "p", 4)).resolves.toBe(updated);
    expect(update).toHaveBeenCalledWith("u", "p", 4);
  });

  it("maps missing cart and item from aggregate persistence", async () => {
    const update = vi.fn().mockRejectedValue(new Error("CART_NOT_FOUND"));
    const repository = createFakeRepository({
      updateItemWithAggregate: update,
    });
    const service = new CartService(repository);
    await expect(service.updateItem("u", "p", 1)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
    update.mockRejectedValue(new Error("ITEM_NOT_FOUND"));
    await expect(service.updateItem("u", "p", 1)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("maps inactive products from the update transaction", async () => {
    const repository = createFakeRepository({
      updateItemWithAggregate: vi
        .fn()
        .mockRejectedValue(new Error("PRODUCT_INACTIVE:Product is inactive")),
    });
    await expect(
      new CartService(repository).updateItem("u", "p", 2),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      new CartService(repository).updateItem("u", "p", 2),
    ).rejects.toThrow("Product is inactive");
  });

  it("maps insufficient stock from the transaction", async () => {
    const repository = createFakeRepository({
      updateItemWithAggregate: vi
        .fn()
        .mockRejectedValue(
          new Error("INSUFFICIENT_STOCK:Not enough stock. Available: 1"),
        ),
    });
    await expect(
      new CartService(repository).updateItem("u", "p", 2),
    ).rejects.toThrow("Available: 1");
  });

  it("delegates remove and clear to aggregate-backed transactional operations", async () => {
    const repository = createFakeRepository({
      clearCartWithAggregate: vi.fn().mockResolvedValue(3),
    });
    const service = new CartService(repository);
    await service.removeItem("u", "p");
    expect(repository.removeItemWithAggregate).toHaveBeenCalledWith("u", "p");
    await expect(service.clearCart("u")).resolves.toEqual({ count: 3 });
    expect(repository.clearCartWithAggregate).toHaveBeenCalledWith("u");
  });

  it("maps missing cart during remove and clear", async () => {
    const repository = createFakeRepository({
      removeItemWithAggregate: vi
        .fn()
        .mockRejectedValue(new Error("CART_NOT_FOUND")),
      clearCartWithAggregate: vi
        .fn()
        .mockRejectedValue(new Error("CART_NOT_FOUND")),
    });
    const service = new CartService(repository);
    await expect(service.removeItem("u", "p")).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
    await expect(service.clearCart("u")).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("uses existing cart or creates one on read", async () => {
    const existing = createFakeRepository({
      findCartWithItems: vi.fn().mockResolvedValue({ id: "c1", items: [] }),
    });
    await new CartService(existing).getCart("u");
    expect(existing.createCartWithItems).not.toHaveBeenCalled();
    const missing = createFakeRepository({
      createCartWithItems: vi.fn().mockResolvedValue({ id: "c2", items: [] }),
    });
    await new CartService(missing).getCart("u");
    expect(missing.createCartWithItems).toHaveBeenCalledWith("u");
  });

  it.each([0.5, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "rejects unsafe quantity %s before persistence",
    async (quantity) => {
      const repository = createFakeRepository();
      const service = new CartService(repository);
      await expect(service.addItem("u", "p", quantity)).rejects.toBeInstanceOf(
        ValidationError,
      );
      await expect(
        service.updateItem("u", "p", quantity),
      ).rejects.toBeInstanceOf(ValidationError);
      expect(repository.addItemAtomically).not.toHaveBeenCalled();
      expect(repository.updateItemWithAggregate).not.toHaveBeenCalled();
    },
  );
});

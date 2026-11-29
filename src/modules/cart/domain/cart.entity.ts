import { Money } from "@shared/value-objects/money";
import {
  CartItemAddedEvent,
  CartItemQuantityChangedEvent,
  CartItemRemovedEvent,
  CartClearedEvent,
} from "@shared/domain/events/cart-events";
import { AggregateRoot } from "@shared/domain/aggregate-root";
import {
  InvalidCartQuantityError,
  CartItemNotFoundError,
} from "@shared/domain/errors/domain-error";

export class CartItem {
  constructor(
    public readonly productId: string,
    public readonly productName: string,
    public readonly unitPrice: Money,
    public quantity: number,
  ) {
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      throw new InvalidCartQuantityError(
        "Quantity must be a positive safe integer",
      );
    }
  }

  get total(): Money {
    return this.unitPrice.multiply(this.quantity);
  }

  increase(amount: number): void {
    if (
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      !Number.isSafeInteger(this.quantity + amount)
    )
      throw new InvalidCartQuantityError(
        "Amount must be a positive safe integer without overflow",
      );
    this.quantity += amount;
  }

  decrease(amount: number): void {
    if (!Number.isSafeInteger(amount) || amount <= 0)
      throw new InvalidCartQuantityError(
        "Amount must be a positive safe integer",
      );
    if (this.quantity - amount < 0)
      throw new InvalidCartQuantityError("Quantity cannot be negative");
    if (this.quantity - amount === 0)
      throw new InvalidCartQuantityError(
        "Quantity must remain positive; remove the item instead",
      );
    this.quantity -= amount;
  }
}

export class Cart extends AggregateRoot {
  private _items: Map<string, CartItem> = new Map();

  private constructor(
    id: string,
    public readonly userId: string,
  ) {
    super(id);
  }

  static create(id: string, userId: string): Cart {
    return new Cart(id, userId);
  }

  get items(): ReadonlyArray<CartItem> {
    // Never expose mutable child entities owned by the aggregate.
    return Array.from(
      this._items.values(),
      (item) =>
        new CartItem(
          item.productId,
          item.productName,
          item.unitPrice,
          item.quantity,
        ),
    );
  }

  get total(): Money {
    return this.items.reduce((sum, item) => sum.add(item.total), new Money(0));
  }

  get itemCount(): number {
    return this.items.reduce((sum, item) => sum + item.quantity, 0);
  }

  addItem(
    productId: string,
    productName: string,
    unitPrice: Money,
    quantity: number,
  ): void {
    if (!Number.isSafeInteger(quantity) || quantity <= 0)
      throw new InvalidCartQuantityError(
        "Quantity must be a positive safe integer",
      );
    if (this._items.has(productId)) {
      const existing = this._items.get(productId)!;
      existing.increase(quantity);
    } else {
      this._items.set(
        productId,
        new CartItem(productId, productName, unitPrice, quantity),
      );
    }
    this.raise(
      new CartItemAddedEvent(this.id, this.userId, productId, quantity),
    );
  }

  updateItemQuantity(productId: string, quantity: number): void {
    if (!Number.isSafeInteger(quantity) || quantity < 0)
      throw new InvalidCartQuantityError(
        "Quantity must be a non-negative safe integer",
      );
    if (!this._items.has(productId)) {
      throw new CartItemNotFoundError(productId);
    }
    if (quantity === 0) {
      this.removeItem(productId);
      return;
    }
    const existing = this._items.get(productId)!;
    const previousQuantity = existing.quantity;
    if (quantity === previousQuantity) return;
    existing.quantity = quantity;
    this.raise(
      new CartItemQuantityChangedEvent(
        this.id,
        this.userId,
        productId,
        previousQuantity,
        quantity,
      ),
    );
  }

  removeItem(productId: string): void {
    if (!this._items.has(productId)) return;
    this._items.delete(productId);
    this.raise(new CartItemRemovedEvent(this.id, this.userId, productId));
  }

  clear(): void {
    if (this._items.size === 0) return;
    this._items.clear();
    this.raise(new CartClearedEvent(this.id, this.userId));
  }

  static hydrate(data: {
    id: string;
    userId: string;
    items: Array<{
      productId: string;
      productName: string;
      price: number;
      quantity: number;
    }>;
  }): Cart {
    const cart = new Cart(data.id, data.userId);
    for (const item of data.items) {
      if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
        throw new InvalidCartQuantityError(
          "Persisted quantity must be a positive safe integer",
        );
      }
      cart._items.set(
        item.productId,
        new CartItem(
          item.productId,
          item.productName,
          new Money(item.price),
          item.quantity,
        ),
      );
    }
    return cart;
  }
}

import { BaseDomainEvent } from "./domain-event";

export class CartItemAddedEvent extends BaseDomainEvent {
  static readonly eventName = "CartItemAdded";

  constructor(
    public readonly cartId: string,
    public readonly userId: string,
    public readonly productId: string,
    public readonly quantity: number,
  ) {
    super(cartId, "CartItemAdded", { userId, productId, quantity });
  }
}

export class CartItemQuantityChangedEvent extends BaseDomainEvent {
  static readonly eventName = "CartItemQuantityChanged";

  constructor(
    public readonly cartId: string,
    public readonly userId: string,
    public readonly productId: string,
    public readonly previousQuantity: number,
    public readonly quantity: number,
  ) {
    super(cartId, "CartItemQuantityChanged", {
      userId,
      productId,
      previousQuantity,
      quantity,
    });
  }
}

export class CartItemRemovedEvent extends BaseDomainEvent {
  static readonly eventName = "CartItemRemoved";

  constructor(
    public readonly cartId: string,
    public readonly userId: string,
    public readonly productId: string,
  ) {
    super(cartId, "CartItemRemoved", { userId, productId });
  }
}

export class CartClearedEvent extends BaseDomainEvent {
  static readonly eventName = "CartCleared";

  constructor(
    public readonly cartId: string,
    public readonly userId: string,
  ) {
    super(cartId, "CartCleared", { userId });
  }
}

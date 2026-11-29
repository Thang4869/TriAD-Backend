import { OrderStatus } from "./order-status";
import { Money } from "@shared/value-objects/money";
import { Address } from "@shared/value-objects/address";
import { Email } from "@shared/value-objects/email";
import { OrderNumber } from "@shared/value-objects/order-number";
import { PhoneNumber } from "@shared/value-objects/phone-number";
import {
  OrderPlacedEvent,
  OrderStatusChangedEvent,
  OrderCancelledEvent,
} from "@shared/domain/events/order-events";
import { AggregateRoot } from "@shared/domain/aggregate-root";
import {
  OrderNotMutableError,
  InvalidOrderItemError,
  InvalidDiscountError,
  EmptyOrderError,
  OrderAlreadyPlacedError,
  InvalidOrderTransitionError,
  OrderNotCancellableError,
} from "@shared/domain/errors/domain-error";
import type { PaymentStatus } from "@shared/constants/order.constant";

export class OrderItem {
  constructor(
    public readonly productId: string,
    public readonly productName: string,
    public readonly quantity: number,
    public readonly unitPrice: Money,
  ) {
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      throw new InvalidOrderItemError(
        "Quantity must be a positive safe integer",
      );
    }
  }

  get total(): Money {
    return this.unitPrice.multiply(this.quantity);
  }
}

export class Order extends AggregateRoot {
  private static readonly ALLOWED_TRANSITIONS: Readonly<
    Record<OrderStatus, readonly OrderStatus[]>
  > = {
    [OrderStatus.PENDING]: [OrderStatus.PROCESSING, OrderStatus.CANCELLED],
    [OrderStatus.PROCESSING]: [OrderStatus.SHIPPED, OrderStatus.CANCELLED],
    [OrderStatus.SHIPPED]: [OrderStatus.DELIVERED],
    [OrderStatus.DELIVERED]: [],
    [OrderStatus.CANCELLED]: [],
  };

  private _items: OrderItem[] = [];
  private _status: OrderStatus;
  private _discountAmount: Money;
  private _shippingFee: Money;
  private _tax: Money;
  private _discountCode?: string;
  // PENDING can be a draft or an already-placed order. Status alone cannot distinguish them.
  private _hasBeenPlaced = false;

  private constructor(
    id: string,
    public readonly userId: string,
    private readonly _orderNumber: OrderNumber,
    status: OrderStatus,
    public readonly createdAt: Date,
    public readonly customerName: string,
    private readonly _customerEmail: Email,
    private readonly _customerPhone: PhoneNumber,
    private readonly _customerAddress: Address,
    public readonly paymentMethod: string,
    public readonly paymentStatus: PaymentStatus,
    discountAmount: Money,
    shippingFee: Money,
    tax: Money,
    public readonly notes?: string,
    discountCode?: string,
  ) {
    super(id);
    this._status = status;
    this._discountAmount = discountAmount;
    this._shippingFee = shippingFee;
    this._tax = tax;
    this._discountCode = discountCode;
  }

  get orderNumber(): string {
    return this._orderNumber.getValue();
  }
  get customerEmail(): string {
    return this._customerEmail.getValue();
  }
  get customerPhone(): string {
    return this._customerPhone.getValue();
  }
  get customerAddress(): string {
    return this._customerAddress.getValue();
  }

  static create(props: {
    id: string;
    userId: string;
    orderNumber: string;
    customerName: string;
    customerEmail: string;
    customerPhone: string;
    customerAddress: string;
    paymentMethod: string;
    notes?: string;
  }): Order {
    return new Order(
      props.id,
      props.userId,
      new OrderNumber(props.orderNumber),
      OrderStatus.PENDING,
      new Date(),
      props.customerName,
      new Email(props.customerEmail),
      new PhoneNumber(props.customerPhone),
      new Address(props.customerAddress),
      props.paymentMethod,
      "PENDING",
      new Money(0),
      new Money(0),
      new Money(0),
      props.notes,
    );
  }

  get status(): OrderStatus {
    return this._status;
  }

  get discountAmount(): Money {
    return this._discountAmount;
  }

  get shippingFee(): Money {
    return this._shippingFee;
  }

  get tax(): Money {
    return this._tax;
  }

  get discountCode(): string | undefined {
    return this._discountCode;
  }

  get items(): ReadonlyArray<OrderItem> {
    return this._items;
  }

  get subtotal(): Money {
    return this._items.reduce((sum, item) => sum.add(item.total), new Money(0));
  }

  get total(): Money {
    const gross = this.subtotal.add(this._tax).add(this._shippingFee);
    if (this._discountAmount.getValue() > gross.getValue()) {
      throw new InvalidDiscountError("Discount cannot exceed order total");
    }
    return gross.subtract(this._discountAmount);
  }

  private assertMutable(): void {
    if (this._hasBeenPlaced) {
      throw new OrderNotMutableError("ALREADY_PLACED");
    }
    if (this._status !== OrderStatus.PENDING) {
      throw new OrderNotMutableError("NOT_PENDING");
    }
  }

  addItem(
    productId: string,
    productName: string,
    quantity: number,
    unitPrice: Money,
  ): void {
    this.assertMutable();
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      throw new InvalidOrderItemError("Quantity must be positive");
    }
    const existing = this._items.find((item) => item.productId === productId);
    if (existing) {
      if (existing.unitPrice.getValue() !== unitPrice.getValue()) {
        throw new InvalidOrderItemError(
          "Cannot merge order items with different unit prices",
        );
      }

      const idx = this._items.indexOf(existing);

      if (!Number.isSafeInteger(existing.quantity + quantity)) {
        throw new InvalidOrderItemError(
          "Merged quantity exceeds safe integer range",
        );
      }

      this._items[idx] = new OrderItem(
        existing.productId,
        existing.productName,
        existing.quantity + quantity,
        existing.unitPrice,
      );
    } else {
      this._items.push(
        new OrderItem(productId, productName, quantity, unitPrice),
      );
    }
  }

  removeItem(productId: string): void {
    this.assertMutable();
    const idx = this._items.findIndex((item) => item.productId === productId);
    if (idx === -1) return;
    this._items.splice(idx, 1);
  }

  applyPricing(pricing: {
    tax: Money;
    shippingFee: Money;
    discountAmount: Money;
    discountCode?: string;
  }): void {
    this.assertMutable();
    if (pricing.discountAmount.getValue() > this.subtotal.getValue()) {
      throw new InvalidDiscountError("Discount cannot exceed order subtotal");
    }
    this._tax = pricing.tax;
    this._shippingFee = pricing.shippingFee;
    this._discountAmount = pricing.discountAmount;
    this._discountCode = pricing.discountCode;
  }

  place(): void {
    if (this._hasBeenPlaced) {
      throw new OrderAlreadyPlacedError();
    }
    if (this._status !== OrderStatus.PENDING) {
      throw new OrderNotMutableError("NOT_PENDING");
    }
    if (this._items.length === 0) {
      throw new EmptyOrderError();
    }
    // Validate all derived money before committing the placed state.
    const subtotal = this.subtotal.getValue();
    const total = this.total.getValue();
    this._hasBeenPlaced = true;
    this.raise(
      new OrderPlacedEvent(
        this.id,
        this.userId,
        this.orderNumber,
        this.customerName,
        this.customerEmail,
        this.paymentStatus,
        subtotal,
        this.tax.getValue(),
        this.shippingFee.getValue(),
        total,
        this._items.map((item) => ({
          productId: item.productId,
          productName: item.productName,
          quantity: item.quantity,
          unitPrice: item.unitPrice.getValue(),
        })),
      ),
    );
  }

  confirm(): void {
    this.transitionStatus(OrderStatus.PROCESSING);
  }

  ship(): void {
    this.transitionStatus(OrderStatus.SHIPPED);
  }

  deliver(): void {
    this.transitionStatus(OrderStatus.DELIVERED);
  }

  cancel(): void {
    if (this._status === OrderStatus.DELIVERED) {
      throw new OrderNotCancellableError("DELIVERED");
    }
    if (this._status === OrderStatus.CANCELLED) {
      throw new OrderNotCancellableError("ALREADY_CANCELLED");
    }
    this.transitionStatus(OrderStatus.CANCELLED);
    this.raise(new OrderCancelledEvent(this.id, this.userId));
  }

  private transitionStatus(newStatus: OrderStatus): void {
    const oldStatus = this._status;
    if (!this.canTransitionTo(oldStatus, newStatus)) {
      throw new InvalidOrderTransitionError(oldStatus, newStatus);
    }
    this._status = newStatus;
    this.raise(
      new OrderStatusChangedEvent(this.id, oldStatus, newStatus, this.userId),
    );
  }

  private canTransitionTo(current: OrderStatus, next: OrderStatus): boolean {
    return Order.canTransition(current, next);
  }

  static canTransition(current: OrderStatus, next: OrderStatus): boolean {
    return Order.ALLOWED_TRANSITIONS[current]?.includes(next) ?? false;
  }

  static hydrate(data: {
    id: string;
    userId: string;
    orderNumber: string;
    status: OrderStatus;
    createdAt: Date;
    customerName: string;
    customerEmail: string;
    customerPhone: string;
    customerAddress: string;
    paymentMethod: string;
    paymentStatus: PaymentStatus;
    discountAmount: number;
    shippingFee: number;
    tax: number;
    notes?: string;
    discountCode?: string;
    items: Array<{
      productId: string;
      productName: string;
      quantity: number;
      price: number;
    }>;
    version?: number;
  }): Order {
    const order = new Order(
      data.id,
      data.userId,
      new OrderNumber(data.orderNumber),
      data.status,
      data.createdAt,
      data.customerName,
      new Email(data.customerEmail),
      new PhoneNumber(data.customerPhone),
      new Address(data.customerAddress),
      data.paymentMethod,
      data.paymentStatus,
      new Money(data.discountAmount),
      new Money(data.shippingFee),
      new Money(data.tax),
      data.notes,
      data.discountCode,
    );
    for (const item of data.items) {
      order._items.push(
        new OrderItem(
          item.productId,
          item.productName,
          item.quantity,
          new Money(item.price),
        ),
      );
    }
    order._hasBeenPlaced = true;
    if (data.version !== undefined) {
      order.setVersionFromPersistence(data.version);
    }
    return order;
  }
}

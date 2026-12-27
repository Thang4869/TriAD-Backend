import { Money } from "@shared/value-objects/money";
import {
  ValidationError,
  ConflictError,
  ResourceNotFoundError,
  RetryableConflictError,
} from "@shared/errors/application-error";
import { ICheckoutRepository } from "./application/ports/checkout.repository.port";
import type {
  CheckoutTransaction,
  CheckoutUnitOfWork,
} from "./application/ports/checkout-transaction";
import { PricingService } from "./services/pricing.service";
import { StockReservationService } from "./services/stock-reservation.service";
import { Order } from "@modules/orders/domain/order.entity";
import { IdempotencyConflictError } from "./application/errors/idempotency-conflict.error";
import {
  checkoutFingerprint,
  verifyCheckoutReplay,
} from "./application/idempotency/checkout-fingerprint";
import { OrderNumberGenerator } from "./application/ports/order-number-generator.port";
import type {
  TraceAttributeSetter,
  TracerPort,
} from "@shared/application/observability/tracer.port";
import type {
  ApplicationObservation,
  MetricLabels,
  MetricsPort,
} from "@shared/application/observability/metrics.port";
import { logger } from "@core/logger/winston";

export interface CheckoutInput {
  idempotencyKey?: string;
  paymentMethod: "COD";
  address: string;
  phone: string;
  notes?: string;
  discountCode?: string;
  expectedTotal?: number;
}

const MAX_RETRIES = 5;
const BASE_DELAY_MS = 100;
const MAX_ATTEMPTS = MAX_RETRIES + 1;

export type CheckoutErrorCategory =
  | "transaction_conflict"
  | "product_stock_conflict"
  | "idempotency_conflict"
  | "business_conflict"
  | "database_error"
  | "application_error"
  | "unknown";

export function classifyCheckoutError(error: unknown): CheckoutErrorCategory {
  if (error instanceof IdempotencyConflictError) {
    return "idempotency_conflict";
  }

  if (error instanceof RetryableConflictError) {
    return error.category;
  }

  if (error instanceof ConflictError) {
    return "business_conflict";
  }

  if (error && typeof error === "object" && "code" in error) {
    const code = String(error.code);
    if (/^P\d{4}$/.test(code) || code === "40001") {
      return "database_error";
    }
  }

  if (error instanceof Error) {
    return "application_error";
  }

  return "unknown";
}

function safeIncrement(
  metrics: MetricsPort,
  metric: Parameters<MetricsPort["increment"]>[0],
  labels?: Parameters<MetricsPort["increment"]>[1],
): void {
  try {
    if (labels === undefined) {
      metrics.increment(metric);
    } else {
      metrics.increment(metric, labels);
    }
  } catch {
    logger.warn("Checkout metrics increment failed", { metric });
  }
}

function safeObserve(
  metrics: MetricsPort,
  metric: ApplicationObservation,
  value: number,
  labels?: MetricLabels,
): void {
  try {
    metrics.observe?.(metric, value, labels);
  } catch {
    logger.warn("Checkout metrics observation failed", { metric });
  }
}

export class CheckoutService {
  constructor(
    private readonly repository: ICheckoutRepository,
    private readonly unitOfWork: CheckoutUnitOfWork,
    private readonly pricingService: PricingService,
    private readonly stockService: StockReservationService,
    private readonly orderNumberGenerator: OrderNumberGenerator,
    private readonly tracer: TracerPort,
    private readonly metrics: MetricsPort,
  ) {}

  async quote(userId: string, discountCode?: string) {
    const user = await this.repository.findUserCartForCheckout(userId);
    if (!user?.cart?.items.length) throw new ValidationError("Cart is empty");

    let subtotal = new Money(0);
    for (const item of user.cart.items) {
      if (!item.product.isActive || item.product.stock < item.quantity) {
        throw new ValidationError(`Product ${item.productId} is unavailable`);
      }
      subtotal = subtotal.add(
        new Money(item.product.price).multiply(item.quantity),
      );
    }

    const pricing = await this.unitOfWork.run((tx) =>
      this.pricingService.previewPricing(subtotal, discountCode, tx),
    );
    return {
      subtotal: subtotal.getValue(),
      tax: pricing.tax.getValue(),
      shippingFee: pricing.shippingFee.getValue(),
      discountAmount: pricing.discountAmount.getValue(),
      discountCode: pricing.discountCode,
      total: subtotal
        .add(pricing.tax)
        .add(pricing.shippingFee)
        .subtract(pricing.discountAmount)
        .getValue(),
    };
  }

  async checkout(userId: string, input: CheckoutInput) {
    return this.tracer.withSpan(
      "checkout.place_order",
      async (setAttributes) => {
        const fingerprint = input.idempotencyKey
          ? checkoutFingerprint(input)
          : undefined;
        if (input.idempotencyKey && fingerprint) {
          const existingOrder = await this.repository.findOrderByIdempotencyKey(
            userId,
            input.idempotencyKey,
          );

          if (existingOrder) {
            setAttributes({
              "checkout.order_id": existingOrder.id,
              "checkout.order_number": existingOrder.orderNumber,
              "checkout.idempotent": true,
            });

            return verifyCheckoutReplay(existingOrder, fingerprint);
          }
        }

        const user = await this.repository.findUserCartForCheckout(userId);

        if (!user) {
          throw new ResourceNotFoundError("User not found");
        }

        setAttributes({
          "checkout.payment_method": input.paymentMethod,
        });

        let attemptCount = 0;
        let persistedOrder: Order;

        try {
          persistedOrder = await this.executeWithRetry(
            async (tx) => {
              attemptCount += 1;

              const cart = await tx.lockCartForCheckout(userId);

              if (!cart || cart.items.length === 0) {
                throw new ValidationError("Cart is empty");
              }

              setAttributes({
                "checkout.item_count": cart.items.length,
              });

              const lockedProducts = await this.stockService.reserveStock(
                tx,
                cart.items,
              );

              const lockedProductMap = new Map(
                lockedProducts.map((product) => [product.id, product]),
              );

              const order = Order.create({
                id: crypto.randomUUID(),
                userId,
                orderNumber: this.orderNumberGenerator.generate(),
                customerName: `${user.firstName} ${user.lastName}`,
                customerEmail: user.email,
                customerPhone: input.phone || user.phone || "",
                customerAddress: input.address,
                paymentMethod: input.paymentMethod,
                notes: input.notes,
              });

              for (const item of cart.items) {
                const product = lockedProductMap.get(item.productId);

                if (!product) {
                  throw new ResourceNotFoundError(
                    `Product ${item.productId} not found`,
                  );
                }

                order.addItem(
                  item.productId,
                  product.name,
                  item.quantity,
                  new Money(product.price),
                );
              }

              const pricing = await this.pricingService.calculatePricing(
                order.subtotal,
                input.discountCode,
                tx,
              );

              order.applyPricing(pricing);
              if (
                input.expectedTotal !== undefined &&
                order.total.getValue() !== input.expectedTotal
              ) {
                throw new ValidationError(
                  "Checkout total changed. Refresh the total and review it before placing the order.",
                );
              }
              order.place();

              await tx.saveNewOrder(
                order,
                input.idempotencyKey,
                fingerprint,
              );

              await tx.deleteLockedCartItems(cart.items.map((item) => item.id));

              return order;
            },
            0,
            setAttributes,
          );
        } catch (error) {
          if (
            error instanceof IdempotencyConflictError &&
            input.idempotencyKey &&
            fingerprint
          ) {
            const existingOrder =
              await this.repository.findOrderByIdempotencyKey(
                userId,
                input.idempotencyKey,
              );

            if (existingOrder) {
              setAttributes({
                "checkout.order_id": existingOrder.id,
                "checkout.order_number": existingOrder.orderNumber,
                "checkout.idempotent": true,
              });

              return verifyCheckoutReplay(existingOrder, fingerprint);
            }
          }

          throw error;
        }

        setAttributes({
          "checkout.order_id": persistedOrder.id,
          "checkout.order_number": persistedOrder.orderNumber,
          "checkout.retry_attempts": attemptCount,
          "checkout.total": persistedOrder.total.getValue(),
        });

        const fullOrder = await this.repository.findOrderWithItems(
          persistedOrder.id,
        );

        if (!fullOrder) {
          throw new Error("Failed to retrieve created order");
        }

        safeIncrement(this.metrics, "orders.placed");

        return {
          order: fullOrder,
          idempotent: false,
        };
      },
      {
        "checkout.user_id": userId,
      },
    );
  }

  async getOrder(orderId: string, userId: string) {
    const order = await this.repository.findOrderByUserAndId(orderId, userId);

    if (!order) {
      throw new ResourceNotFoundError("Order not found");
    }

    return order;
  }

  async getOrders(userId: string, page = 1, limit = 10) {
    const skip = (page - 1) * limit;

    const [orders, total] = await Promise.all([
      this.repository.findOrdersByUser(userId, skip, limit),
      this.repository.countOrdersByUser(userId),
    ]);

    return {
      orders,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  private async executeWithRetry<T>(
    operation: (tx: CheckoutTransaction) => Promise<T>,
    retryCount = 0,
    setAttributes?: TraceAttributeSetter,
  ): Promise<T> {
    const attempt = retryCount + 1;
    const startedAt = performance.now();

    try {
      const result = await this.unitOfWork.run(operation);
      const durationMs = performance.now() - startedAt;

      safeObserve(this.metrics, "checkout.transaction.duration", durationMs, {
        outcome: "success",
      });
      safeObserve(this.metrics, "checkout.transaction.attempts", attempt, {
        outcome: "success",
      });
      setAttributes?.({
        "checkout.transaction.attempt": attempt,
        "checkout.transaction.max_attempts": MAX_ATTEMPTS,
        "checkout.transaction.outcome": "success",
        "checkout.transaction.duration_ms": durationMs,
      });
      logger.debug("Checkout transaction attempt completed", {
        attempt,
        maxAttempts: MAX_ATTEMPTS,
        outcome: "success",
        durationMs: Math.round(durationMs),
      });

      return result;
    } catch (error) {
      const durationMs = performance.now() - startedAt;
      const category = classifyCheckoutError(error);
      const retryable = error instanceof RetryableConflictError;
      const exhausted = retryable && retryCount >= MAX_RETRIES;
      const outcome = exhausted ? "exhausted" : retryable ? "retry" : "failure";

      safeObserve(this.metrics, "checkout.transaction.duration", durationMs, {
        outcome,
      });
      if (exhausted || !retryable) {
        safeObserve(this.metrics, "checkout.transaction.attempts", attempt, {
          outcome,
        });
      }
      setAttributes?.({
        "checkout.transaction.attempt": attempt,
        "checkout.transaction.max_attempts": MAX_ATTEMPTS,
        "checkout.transaction.outcome": outcome,
        "checkout.transaction.error_category": category,
        "checkout.transaction.duration_ms": durationMs,
      });
      logger.warn("Checkout transaction attempt failed", {
        attempt,
        maxAttempts: MAX_ATTEMPTS,
        outcome,
        errorCategory: category,
        observedOperation: "checkout_transaction",
        durationMs: Math.round(durationMs),
      });

      if (retryable) {
        const labels = { category: error.category };

        safeIncrement(this.metrics, "checkout.transaction.conflict", labels);

        if (retryCount < MAX_RETRIES) {
          safeIncrement(this.metrics, "checkout.transaction.retry", labels);
        } else {
          throw error;
        }
        const exponentialDelay = BASE_DELAY_MS * Math.pow(2, retryCount);

        const jitter = Math.random() * BASE_DELAY_MS;

        const delay = exponentialDelay + jitter;

        await new Promise((resolve) => setTimeout(resolve, delay));

        return this.executeWithRetry(operation, retryCount + 1, setAttributes);
      }

      throw error;
    }
  }
}

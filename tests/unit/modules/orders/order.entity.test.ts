import { describe, it, expect } from "vitest";
import { Order, OrderItem } from "@modules/orders/domain/order.entity";
import { OrderStatus } from "@modules/orders/domain/order-status";
import { Money } from "@shared/value-objects/money";
import {
  OrderNotMutableError,
  InvalidOrderItemError,
  OrderAlreadyPlacedError,
  InvalidOrderTransitionError,
} from "@shared/domain/errors/domain-error";
import { OrderPlacedEvent } from "@shared/domain/events/order-events";

function newOrder(notes?: string) {
  return Order.create({
    id: "ord-1",
    userId: "user-1",
    orderNumber: "DH-0001",
    customerName: "Nguyễn Văn A",
    customerEmail: "a@example.com",
    customerPhone: "0900000000",
    customerAddress: "123 Lê Lợi",
    paymentMethod: "COD",
    notes,
  });

  it("từ chối merge làm tràn số nguyên an toàn", () => {
    const order = newOrder();
    order.addItem("p1", "Áo", Number.MAX_SAFE_INTEGER, new Money(1));

    expect(() => order.addItem("p1", "Áo", 1, new Money(1))).toThrow(
      "Merged quantity exceeds safe integer range",
    );
  });
}

function placedOrder() {
  const order = newOrder();
  order.addItem("p1", "Áo", 2, new Money(100_000));
  order.place();
  order.pullEvents();
  return order;
}

describe("OrderItem", () => {
  it.each([0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid persisted or direct quantity %s",
    (quantity) => {
      expect(() => new OrderItem("p1", "Áo", quantity, new Money(1))).toThrow(
        InvalidOrderItemError,
      );
    },
  );

  it("tính total = unitPrice * quantity", () => {
    const item = new OrderItem("p1", "Áo", 3, new Money(50_000));
    expect(item.total.getValue()).toBe(150_000);
  });

  it("total bằng 0 khi giá bằng 0", () => {
    expect(new OrderItem("p1", "Quà", 5, new Money(0)).total.getValue()).toBe(
      0,
    );
  });
});

describe("Order.create", () => {
  it("khởi tạo ở trạng thái PENDING với các khoản tiền bằng 0", () => {
    const order = newOrder("Giao giờ hành chính");

    expect(order.status).toBe(OrderStatus.PENDING);
    expect(order.items).toEqual([]);
    expect(order.subtotal.getValue()).toBe(0);
    expect(order.total.getValue()).toBe(0);
    expect(order.tax.getValue()).toBe(0);
    expect(order.shippingFee.getValue()).toBe(0);
    expect(order.discountAmount.getValue()).toBe(0);
    expect(order.discountCode).toBeUndefined();
    expect(order.notes).toBe("Giao giờ hành chính");
    expect(order.paymentStatus).toBe("PENDING");
    expect(order.createdAt).toBeInstanceOf(Date);
    expect(order.domainEvents).toEqual([]);
  });

  it("exposes normalized customer contact values", () => {
    const order = Order.create({
      id: "o1",
      userId: "u1",
      orderNumber: " ord-0001 ",
      customerName: "A",
      customerEmail: " A@EXAMPLE.COM ",
      customerPhone: "0900-000-000",
      customerAddress: "  HN  ",
      paymentMethod: "COD",
    });

    expect(order.orderNumber).toBe("ORD-0001");
    expect(order.customerEmail).toBe("a@example.com");
    expect(order.customerPhone).toBe("0900000000");
    expect(order.customerAddress).toBe("HN");
  });
});

describe("Order.addItem", () => {
  it("thêm item mới vào đơn", () => {
    const order = newOrder();
    order.addItem("p1", "Áo", 2, new Money(100_000));

    expect(order.items).toHaveLength(1);
    expect(order.subtotal.getValue()).toBe(200_000);
  });

  it("cộng dồn số lượng khi thêm cùng productId và cùng unitPrice", () => {
    const order = newOrder();

    order.addItem("p1", "Áo", 2, new Money(100_000));
    order.addItem("p1", "Áo", 3, new Money(100_000));

    expect(order.items).toHaveLength(1);
    expect(order.items[0].quantity).toBe(5);
    expect(order.items[0].unitPrice.getValue()).toBe(100_000);
    expect(order.subtotal.getValue()).toBe(500_000);
  });

  it("từ chối merge cùng productId khi unitPrice khác nhau", () => {
    const order = newOrder();

    order.addItem("p1", "Áo", 2, new Money(100_000));

    expect(() => order.addItem("p1", "Áo", 3, new Money(120_000))).toThrow(
      new InvalidOrderItemError(
        "Cannot merge order items with different unit prices",
      ),
    );

    expect(order.items).toHaveLength(1);
    expect(order.items[0].quantity).toBe(2);
    expect(order.items[0].unitPrice.getValue()).toBe(100_000);
    expect(order.subtotal.getValue()).toBe(200_000);
  });

  it("từ chối số lượng <= 0", () => {
    const order = newOrder();
    expect(() => order.addItem("p1", "Áo", 0, new Money(1))).toThrow(
      new InvalidOrderItemError("Quantity must be positive"),
    );
    expect(() => order.addItem("p1", "Áo", -1, new Money(1))).toThrow(
      new InvalidOrderItemError("Quantity must be positive"),
    );
  });

  it("không cho sửa đơn đã place", () => {
    const order = placedOrder();
    expect(() => order.addItem("p2", "Quần", 1, new Money(1))).toThrow(
      "Cannot modify an order that has already been placed",
    );
  });

  it("không cho sửa đơn không còn PENDING", () => {
    const order = Order.hydrate(hydrateData({ status: OrderStatus.SHIPPED }));
    expect(() => order.addItem("p2", "Quần", 1, new Money(1))).toThrow(
      "Cannot modify an order that has already been placed",
    );
  });

  it("không cho sửa đơn đã chuyển trạng thái khỏi PENDING dù chưa place", () => {
    // Order.create() -> _placed = false, status = PENDING.
    // confirm() chuyển status sang PROCESSING mà KHÔNG đi qua place(),
    // nên _placed vẫn là false -> assertMutable phải rơi vào nhánh "NOT_PENDING".
    const order = Order.create({
      id: "o1",
      userId: "u1",
      orderNumber: "ORD-1",
      customerName: "A",
      customerEmail: "a@test.com",
      customerPhone: "0900000000",
      customerAddress: "HN",
      paymentMethod: "COD",
    });
    order.addItem("p1", "Áo", 1, new Money(10));
    order.confirm();

    expect(() => order.addItem("p2", "Quần", 1, new Money(1))).toThrow(
      OrderNotMutableError,
    );
    try {
      order.addItem("p2", "Quần", 1, new Money(1));
    } catch (err) {
      expect(err).toMatchObject({
        message: "Cannot modify an order that is not PENDING",
        context: { reason: "NOT_PENDING" },
      });
    }
  });
});

describe("Order.removeItem", () => {
  it("xoá item theo productId", () => {
    const order = newOrder();
    order.addItem("p1", "Áo", 1, new Money(10));
    order.addItem("p2", "Quần", 1, new Money(20));

    order.removeItem("p1");

    expect(order.items.map((i) => i.productId)).toEqual(["p2"]);
  });

  it("bỏ qua im lặng khi productId không tồn tại", () => {
    const order = newOrder();
    order.addItem("p1", "Áo", 1, new Money(10));
    expect(() => order.removeItem("khong-ton-tai")).not.toThrow();
    expect(order.items).toHaveLength(1);
  });

  it("không cho xoá khi đơn đã place", () => {
    expect(() => placedOrder().removeItem("p1")).toThrow(OrderNotMutableError);
  });
});

describe("Order.applyPricing", () => {
  it("gán thuế, phí ship, giảm giá và mã giảm giá", () => {
    const order = newOrder();
    order.addItem("p1", "Áo", 1, new Money(100_000));

    order.applyPricing({
      tax: new Money(8_000),
      shippingFee: new Money(20_000),
      discountAmount: new Money(10_000),
      discountCode: "SALE10",
    });

    expect(order.tax.getValue()).toBe(8_000);
    expect(order.shippingFee.getValue()).toBe(20_000);
    expect(order.discountAmount.getValue()).toBe(10_000);
    expect(order.discountCode).toBe("SALE10");
    expect(order.total.getValue()).toBe(118_000);
  });

  it("cho phép giảm giá đúng bằng subtotal (biên)", () => {
    const order = newOrder();
    order.addItem("p1", "Áo", 1, new Money(100_000));

    order.applyPricing({
      tax: new Money(0),
      shippingFee: new Money(0),
      discountAmount: new Money(100_000),
    });

    expect(order.total.getValue()).toBe(0);
    expect(order.discountCode).toBeUndefined();
  });

  it("từ chối giảm giá vượt subtotal", () => {
    const order = newOrder();
    order.addItem("p1", "Áo", 1, new Money(100_000));

    expect(() =>
      order.applyPricing({
        tax: new Money(0),
        shippingFee: new Money(0),
        discountAmount: new Money(100_001),
      }),
    ).toThrow("Discount cannot exceed order subtotal");
  });

  it("không cho áp giá khi đơn đã place", () => {
    expect(() =>
      placedOrder().applyPricing({
        tax: new Money(0),
        shippingFee: new Money(0),
        discountAmount: new Money(0),
      }),
    ).toThrow(OrderNotMutableError);
  });
});

describe("Order.total", () => {
  it("từ chối persisted state có giảm giá vượt tổng đơn hàng", () => {
    const order = Order.hydrate(
      hydrateData({
        discountAmount: 500_000,
        items: [{ productId: "p1", productName: "Áo", quantity: 1, price: 10 }],
      }),
    );

    expect(() => order.total).toThrow("Discount cannot exceed order total");
  });
});

describe("Order.place", () => {
  it("phát OrderPlacedEvent với đầy đủ pricing snapshot", () => {
    const order = newOrder();

    order.addItem("p1", "Áo", 2, new Money(100_000));

    order.applyPricing({
      tax: new Money(20_000),
      shippingFee: new Money(30_000),
      discountAmount: new Money(10_000),
    });

    order.place();

    const events = order.pullEvents();

    expect(events).toHaveLength(1);

    const event = events[0] as OrderPlacedEvent;

    expect(event.eventName).toBe("OrderPlaced");
    expect(event.aggregateId).toBe("ord-1");
    expect(event.paymentStatus).toBe("PENDING");
    expect(event.subtotal).toBe(200_000);
    expect(event.tax).toBe(20_000);
    expect(event.shippingFee).toBe(30_000);
    expect(event.total).toBe(240_000);
    expect(event.items).toEqual([
      {
        productId: "p1",
        productName: "Áo",
        quantity: 2,
        unitPrice: 100_000,
      },
    ]);

    expect(order.version).toBe(0);
  });

  it("từ chối đơn rỗng", () => {
    expect(() => newOrder().place()).toThrow(
      "Cannot place an order with no items",
    );
  });

  it("từ chối place lần hai", () => {
    expect(() => placedOrder().place()).toThrow(
      "Order has already been placed",
    );
  });

  it("không place sau khi draft đã chuyển khỏi PENDING", () => {
    const order = newOrder();
    order.addItem("p1", "Áo", 1, new Money(100));
    order.confirm();

    try {
      order.place();
      expect.unreachable("place must fail");
    } catch (error) {
      expect(error).toMatchObject({
        message: "Cannot modify an order that is not PENDING",
        context: { reason: "NOT_PENDING" },
      });
    }
    expect(
      order.domainEvents.some((event) => event.eventName === "OrderPlaced"),
    ).toBe(false);
  });

  it.each([0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])(
    "hydrate rejects invalid persisted order-item quantity %s",
    (quantity) => {
      expect(() =>
        Order.hydrate(
          hydrateData({
            items: [
              { productId: "p1", productName: "Áo", quantity, price: 100 },
            ],
          }),
        ),
      ).toThrow(InvalidOrderItemError);
    },
  );

  it("hydrate PENDING vẫn là đơn đã place, không được phát lại event", () => {
    const order = Order.hydrate(hydrateData({ status: OrderStatus.PENDING }));
    expect(() => order.place()).toThrow(OrderAlreadyPlacedError);
    expect(order.domainEvents).toEqual([]);
  });
});

describe("state machine", () => {
  it("PENDING -> PROCESSING -> SHIPPED -> DELIVERED", () => {
    const order = placedOrder();

    order.confirm();
    expect(order.status).toBe(OrderStatus.PROCESSING);
    order.ship();
    expect(order.status).toBe(OrderStatus.SHIPPED);
    order.deliver();
    expect(order.status).toBe(OrderStatus.DELIVERED);

    const events = order.pullEvents();
    expect(events).toHaveLength(3);
    expect(events.every((e) => e.eventName === "OrderStatusChanged")).toBe(
      true,
    );
  });

  it.each([
    ["ship khi đang PENDING", (o: Order) => o.ship()],
    ["deliver khi đang PENDING", (o: Order) => o.deliver()],
  ])("chặn bước nhảy không hợp lệ: %s", (_label, act) => {
    const order = placedOrder();
    expect(() => act(order)).toThrow(InvalidOrderTransitionError);
    expect(order.status).toBe(OrderStatus.PENDING);
  });

  it("huỷ đơn phát generic status event trước cancellation-specific event", () => {
    const order = placedOrder();

    order.cancel();

    expect(order.status).toBe(OrderStatus.CANCELLED);

    expect(order.domainEvents).toEqual([
      expect.objectContaining({
        eventName: "OrderStatusChanged",
        aggregateId: "ord-1",
        metadata: {
          oldStatus: OrderStatus.PENDING,
          newStatus: OrderStatus.CANCELLED,
          userId: "user-1",
        },
      }),
      expect.objectContaining({
        eventName: "OrderCancelled",
        aggregateId: "ord-1",
        metadata: {
          userId: "user-1",
        },
      }),
    ]);
  });

  it("huỷ được đơn đang PROCESSING", () => {
    const order = placedOrder();
    order.confirm();
    order.cancel();
    expect(order.status).toBe(OrderStatus.CANCELLED);
  });

  it("không huỷ được đơn đã DELIVERED", () => {
    const order = Order.hydrate(hydrateData({ status: OrderStatus.DELIVERED }));
    expect(() => order.cancel()).toThrow("Cannot cancel a delivered order");
  });

  it("không huỷ được đơn đã CANCELLED", () => {
    const order = Order.hydrate(hydrateData({ status: OrderStatus.CANCELLED }));
    try {
      order.cancel();
      expect.unreachable("cancel must fail");
    } catch (error) {
      expect(error).toMatchObject({
        message: "Order already cancelled",
        context: { reason: "ALREADY_CANCELLED" },
      });
    }
  });

  it("đơn SHIPPED không huỷ được vì bảng chuyển trạng thái không cho phép", () => {
    const order = Order.hydrate(hydrateData({ status: OrderStatus.SHIPPED }));
    expect(() => order.cancel()).toThrow(InvalidOrderTransitionError);
  });
});

describe("Order.canTransition", () => {
  const allowed: Array<[OrderStatus, OrderStatus]> = [
    [OrderStatus.PENDING, OrderStatus.PROCESSING],
    [OrderStatus.PENDING, OrderStatus.CANCELLED],
    [OrderStatus.PROCESSING, OrderStatus.SHIPPED],
    [OrderStatus.PROCESSING, OrderStatus.CANCELLED],
    [OrderStatus.SHIPPED, OrderStatus.DELIVERED],
  ];

  it.each(allowed)("cho phép %s -> %s", (from, to) => {
    expect(Order.canTransition(from, to)).toBe(true);
  });

  it.each([
    [OrderStatus.DELIVERED, OrderStatus.PENDING],
    [OrderStatus.CANCELLED, OrderStatus.PROCESSING],
    [OrderStatus.SHIPPED, OrderStatus.CANCELLED],
    [OrderStatus.PENDING, OrderStatus.DELIVERED],
  ])("chặn %s -> %s", (from, to) => {
    expect(Order.canTransition(from, to)).toBe(false);
  });

  it("trả về false cho trạng thái không nằm trong bảng", () => {
    expect(
      Order.canTransition("UNKNOWN" as OrderStatus, OrderStatus.PENDING),
    ).toBe(false);
  });

  it("trạng thái kết thúc không thể chuyển tiếp sang bất kỳ trạng thái nào", () => {
    for (const terminal of [OrderStatus.DELIVERED, OrderStatus.CANCELLED]) {
      for (const next of Object.values(OrderStatus)) {
        expect(Order.canTransition(terminal, next)).toBe(false);
      }
    }
  });
});

function hydrateData(
  overrides: Partial<Parameters<typeof Order.hydrate>[0]> = {},
): Parameters<typeof Order.hydrate>[0] {
  return {
    id: "ord-1",
    userId: "user-1",
    orderNumber: "DH-0001",
    status: OrderStatus.PENDING,
    createdAt: new Date("2026-01-01"),
    customerName: "Nguyễn Văn A",
    customerEmail: "a@example.com",
    customerPhone: "0900000000",
    customerAddress: "123 Lê Lợi",
    paymentMethod: "COD",
    paymentStatus: "PENDING",
    discountAmount: 0,
    shippingFee: 0,
    tax: 0,
    items: [
      { productId: "p1", productName: "Áo", quantity: 2, price: 100_000 },
    ],
    ...overrides,
  };
}

describe("Order.hydrate", () => {
  it("dựng lại đơn từ DB kèm item và coi như đã place", () => {
    const order = Order.hydrate(
      hydrateData({ discountCode: "SALE", notes: "gọi trước", version: 4 }),
    );

    expect(order.items).toHaveLength(1);
    expect(order.subtotal.getValue()).toBe(200_000);
    expect(order.discountCode).toBe("SALE");
    expect(order.notes).toBe("gọi trước");
    expect(order.version).toBe(4);
    expect(order.domainEvents).toEqual([]);
    expect(() => order.addItem("p2", "Quần", 1, new Money(1))).toThrow(
      OrderNotMutableError,
    );
  });

  it("giữ version mặc định 0 khi DB không trả về version", () => {
    expect(Order.hydrate(hydrateData()).version).toBe(0);
  });

  it("dựng lại được đơn không có item nào", () => {
    const order = Order.hydrate(hydrateData({ items: [] }));
    expect(order.items).toEqual([]);
    expect(order.subtotal.getValue()).toBe(0);
  });
});

describe("Order safe quantity and placement invariants", () => {
  it.each([1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid line quantity %s without mutation or events",
    (quantity) => {
      const order = newOrder();
      expect(() => order.addItem("p1", "Áo", quantity, new Money(0))).toThrow(
        InvalidOrderItemError,
      );
      expect(order.items).toHaveLength(0);
      expect(order.domainEvents).toHaveLength(0);
    },
  );

  it("rejects merged quantity overflow before altering line items", () => {
    const order = newOrder();
    order.addItem("p1", "Áo", Number.MAX_SAFE_INTEGER, new Money(0));
    expect(() => order.addItem("p1", "Áo", 1, new Money(0))).toThrow(
      InvalidOrderItemError,
    );
    expect(order.items[0].quantity).toBe(Number.MAX_SAFE_INTEGER);
    expect(order.domainEvents).toHaveLength(0);
  });

  it("does not mark order placed when total computation overflows", () => {
    const order = newOrder();
    order.addItem("p1", "Áo", 1, new Money(Number.MAX_SAFE_INTEGER));
    order.applyPricing({
      tax: new Money(1),
      shippingFee: new Money(0),
      discountAmount: new Money(0),
    });

    expect(() => order.place()).toThrow("Amount must be a safe integer");
    expect(order.domainEvents).toHaveLength(0);
    // A failed place must leave the draft mutable for correction.
    expect(() => order.removeItem("p1")).not.toThrow();
    order.addItem("p2", "Quần", 1, new Money(100));
    expect(() => order.place()).not.toThrow();
    expect(order.domainEvents.map((e) => e.eventName)).toEqual(["OrderPlaced"]);
  });
});

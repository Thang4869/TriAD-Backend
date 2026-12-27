export interface CheckoutProduct {
  id: string;
  name: string;
  description: string | null;
  price: number;
  stock: number;
  version: number;
  category: string;
  images: string[];
  slug: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface CheckoutCartItem {
  id: string;
  cartId: string;
  productId: string;
  quantity: number;
  createdAt: Date;
  updatedAt: Date;
  product: CheckoutProduct;
}

export interface CheckoutCart {
  id: string;
  userId: string;
  createdAt: Date;
  updatedAt: Date;
  items: CheckoutCartItem[];
}

export interface UserCartForCheckout {
  id: string;
  email: string;
  password: string | null;
  firstName: string;
  lastName: string;
  phone: string | null;
  role: string;
  isVerified: boolean;
  is2FAEnabled: boolean;
  totpSecret: string | null;
  createdAt: Date;
  updatedAt: Date;
  cart: CheckoutCart | null;
}

export interface LockedCartItem {
  id: string;
  productId: string;
  quantity: number;
}

export interface LockedCartSnapshot {
  id: string;
  items: LockedCartItem[];
}

export interface LockedProductRow {
  id: string;
  stock: number;
  version: number;
  name: string;
  price: number;
  isActive: boolean;
}

export interface DiscountRecord {
  id: string;
  code: string;
  isActive: boolean;
  expiresAt: Date | null;
  minOrderAmount: number | null;
  maxUses: number | null;
  usedCount: number;
  type: "PERCENTAGE" | "FIXED";
  value: number;
}

export interface CheckoutOrderProduct {
  id: string;
  name: string;
  images: string[];
  slug: string;
}

export interface CheckoutOrderItem {
  id: string;
  orderId: string;
  productId: string;
  quantity: number;
  price: number;
  total: number;
  product: CheckoutOrderProduct;
}

export interface OrderWithItems {
  id: string;
  orderNumber: string;
  userId: string;
  status: string;
  paymentMethod: string;
  paymentStatus: string;
  subtotal: number;
  tax: number;
  shippingFee: number;
  total: number;
  discountAmount: number;
  discountCode: string | null;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  customerAddress: string;
  notes: string | null;
  idempotencyKey: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  items: CheckoutOrderItem[];
}

export interface IdempotentCheckoutOrder extends OrderWithItems {
  idempotencyFingerprint?: string | null;
}

export interface SavedCheckoutOrder {
  id: string;
  orderNumber: string;
  userId: string;
  status: string;
  paymentMethod: string;
  paymentStatus: string;
  subtotal: number;
  tax: number;
  shippingFee: number;
  total: number;
  discountAmount: number;
  discountCode: string | null;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  customerAddress: string;
  notes: string | null;
  idempotencyKey: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

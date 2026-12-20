import { describe, expect, it, vi } from "vitest";
import supertest from "supertest";
import { createApp } from "../src/server.js";
import { AuthServiceError } from "../src/auth/auth-service.js";

const tokens = {
  manager: "tok-manager",
  customer: "tok-customer",
};

const mockAuth = {
  authenticate(token) {
    if (token === tokens.manager) return { username: "manager", role: "inventoryManager" };
    if (token === tokens.customer) return { username: "customer", role: "customer" };
    throw new AuthServiceError("UNAUTHENTICATED");
  },
};

describe("Strict user attribution across authenticated HTTP routes", () => {
  it("forwards actorRole and strictAttribution: true (when enabled) for authenticated stock-changing and customer routes, but not expireReservations", async () => {
    const prevStrict = process.env.TBIMS_STRICT_ATTRIBUTION;
    process.env.TBIMS_STRICT_ATTRIBUTION = "true";
    try {
    const receiveStock = vi.fn(async () => ({ id: 1, sku: "SKU1", name: "P1", on_hand: 10, reserved: 0, available: 10 }));
    const reserveOrder = vi.fn(async () => ({ id: "1", orderNumber: "ORD-2026-001", status: "PENDING", totalAmount: "10.00" }));
    const confirmOrder = vi.fn(async () => ({ id: "1", orderNumber: "ORD-2026-001", status: "CONFIRMED" }));
    const cancelOrder = vi.fn(async () => ({ id: "1", orderNumber: "ORD-2026-001", status: "CANCELLED" }));
    const processReturn = vi.fn(async () => ({ productId: 1, returnedQuantity: 1, availableAfter: 10 }));
    const expireReservations = vi.fn(async () => ({ expiredCount: 0, promotedOrders: [] }));
    const deleteProduct = vi.fn(async () => ({ id: 1, sku: "SKU1", name: "P1", deleted: true }));

    const p1Ops = {
      receiveStock,
      reserveOrder,
      confirmOrder,
      cancelOrder,
      processReturn,
      expireReservations,
      deleteProduct,
      getOrderById: async () => ({ id: "1", customerName: "customer", status: "PENDING" }),
      getCustomerProductById: async () => ({ id: 1, sku: "SKU1", name: "P1", unit_price: "10.00", available: 5 }),
      listProducts: async () => [],
      createProduct: async (p) => ({ id: 1, ...p }),
      updateProduct: async (p) => ({ id: 1, ...p }),
    };

    const app = createApp({
      authService: mockAuth,
      p1Operations: p1Ops,
      productAdapters: { p1: p1Ops, p2: {} },
    });

    await supertest(app)
      .post("/api/inventory/receive")
      .set("Authorization", `Bearer ${tokens.manager}`)
      .set("X-Idempotency-Key", "k-rcv")
      .send({ productId: 1, quantity: 5 });
    expect(receiveStock).toHaveBeenCalledWith(
      expect.objectContaining({ performedBy: "manager", actorRole: "inventoryManager", strictAttribution: true, idempotencyKey: "k-rcv" })
    );

    await supertest(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${tokens.customer}`)
      .set("X-Idempotency-Key", "k-ord")
      .send({ items: [{ productId: 1, quantity: 1 }] });
    expect(reserveOrder).toHaveBeenCalledWith(
      expect.objectContaining({ performedBy: "customer", actorRole: "customer", strictAttribution: true, idempotencyKey: "k-ord" })
    );

    await supertest(app)
      .post("/api/orders/1/confirm")
      .set("Authorization", `Bearer ${tokens.manager}`)
      .set("X-Idempotency-Key", "k-conf");
    expect(confirmOrder).toHaveBeenCalledWith(
      expect.objectContaining({ performedBy: "manager", actorRole: "inventoryManager", strictAttribution: true, idempotencyKey: "k-conf" })
    );

    await supertest(app)
      .post("/api/orders/1/cancel")
      .set("Authorization", `Bearer ${tokens.customer}`)
      .set("X-Idempotency-Key", "k-can");
    expect(cancelOrder).toHaveBeenCalledWith(
      expect.objectContaining({ performedBy: "customer", actorRole: "customer", strictAttribution: true, idempotencyKey: "k-can" })
    );

    await supertest(app)
      .post("/api/orders/1/return")
      .set("Authorization", `Bearer ${tokens.manager}`)
      .set("X-Idempotency-Key", "k-ret")
      .send({ productId: 1, quantity: 1 });
    expect(processReturn).toHaveBeenCalledWith(
      expect.objectContaining({ performedBy: "manager", actorRole: "inventoryManager", strictAttribution: true, idempotencyKey: "k-ret" })
    );

    await supertest(app)
      .post("/api/shop/checkout")
      .set("Authorization", `Bearer ${tokens.customer}`)
      .set("X-Idempotency-Key", "k-shop-res")
      .send({ items: [{ productId: 1, quantity: 1 }] });
    expect(reserveOrder).toHaveBeenLastCalledWith(
      expect.objectContaining({ performedBy: "customer", actorRole: "customer", strictAttribution: true, idempotencyKey: "k-shop-res" })
    );

    await supertest(app)
      .post("/api/shop/orders/1/cancel")
      .set("Authorization", `Bearer ${tokens.customer}`)
      .set("X-Idempotency-Key", "k-shop-can");
    expect(cancelOrder).toHaveBeenLastCalledWith(
      expect.objectContaining({ performedBy: "customer", actorRole: "customer", strictAttribution: true, idempotencyKey: "k-shop-can" })
    );

    await supertest(app)
      .delete("/api/products/1")
      .set("Authorization", `Bearer ${tokens.manager}`);
    expect(deleteProduct).toHaveBeenCalledWith(
      expect.objectContaining({ performedBy: "manager", actorRole: "inventoryManager", strictAttribution: true })
    );

    await supertest(app)
      .post("/api/orders/expire")
      .set("Authorization", `Bearer ${tokens.manager}`);
    expect(expireReservations.mock.calls[0][0].strictAttribution).not.toBe(true);
    } finally {
      if (prevStrict === undefined) delete process.env.TBIMS_STRICT_ATTRIBUTION;
      else process.env.TBIMS_STRICT_ATTRIBUTION = prevStrict;
    }
  });
});

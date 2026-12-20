import { describe, expect, it, vi } from "vitest";
import supertest from "supertest";
import { createApp } from "../src/server.js";
import { AuthServiceError } from "../src/auth/auth-service.js";
import { createP1Operations } from "../src/engines/dbms/p1-operations.js";

const tokens = {
  admin: "tok-admin",
  manager: "tok-manager",
  staff: "tok-staff",
  customer: "tok-customer",
};

const mockAuth = {
  authenticate(token) {
    if (token === tokens.admin) return { username: "admin", role: "admin" };
    if (token === tokens.manager) return { username: "manager", role: "inventoryManager" };
    if (token === tokens.staff) return { username: "staff", role: "staff" };
    if (token === tokens.customer) return { username: "customer", role: "customer" };
    throw new AuthServiceError("UNAUTHENTICATED");
  },
};

describe("P1 Product PUT/DELETE and User Attribution", () => {
  it("enforces manager/admin/owner roles and returns 409 PRODUCT_IN_USE on DELETE", async () => {
    const deleteProduct = vi.fn(async ({ id }) => {
      if (id === 10) {
        const err = new Error("Product cannot be deleted while inventory quantities are non-zero.");
        err.code = "PRODUCT_IN_USE";
        err.statusCode = 409;
        throw err;
      }
      return { id, sku: "SKU-DEL", name: "Unused", deleted: true };
    });

    const app = createApp({
      authService: mockAuth,
      productAdapters: {
        p1: {
          listProducts: async () => [],
          createProduct: async (p) => ({ id: 1, ...p }),
          updateProduct: async ({ id, ...rest }) => ({ id, sku: "SKU1", name: "Updated", unit_price: "12.00", ...rest }),
          deleteProduct,
        },
        p2: {},
      },
    });

    const staffRes = await supertest(app)
      .delete("/api/products/11")
      .set("Authorization", `Bearer ${tokens.staff}`);
    expect(staffRes.status).toBe(403);

    const inUseRes = await supertest(app)
      .delete("/api/products/10")
      .set("Authorization", `Bearer ${tokens.manager}`);
    expect(inUseRes.status).toBe(409);
    expect(inUseRes.body.error.code).toBe("PRODUCT_IN_USE");

    const okRes = await supertest(app)
      .delete("/api/products/11")
      .set("Authorization", `Bearer ${tokens.admin}`);
    expect(okRes.status).toBe(200);
    expect(okRes.body.data.product.deleted).toBe(true);
    expect(deleteProduct).toHaveBeenCalledWith(
      expect.objectContaining({ id: 11, performedBy: "admin", actorRole: "admin" })
    );
  });

  it("rejects empty or invalid PUT /api/products/:id payloads with 400", async () => {
    const app = createApp({
      authService: mockAuth,
      productAdapters: {
        p1: {
          listProducts: async () => [],
          createProduct: async (p) => ({ id: 1, ...p }),
          updateProduct: async () => ({ id: 1 }),
        },
        p2: {},
      },
    });

    const emptyPut = await supertest(app)
      .put("/api/products/1")
      .set("Authorization", `Bearer ${tokens.manager}`)
      .send({});
    expect(emptyPut.status).toBe(400);

    const badIdPut = await supertest(app)
      .put("/api/products/abc")
      .set("Authorization", `Bearer ${tokens.manager}`)
      .send({ name: "Valid" });
    expect(badIdPut.status).toBe(400);
  });

  it("fails closed when strictAttribution is enabled and public.users has no matching row", async () => {
    const mockClient = {
      async query(sql) {
        if (sql === "BEGIN;" || sql === "COMMIT;" || sql === "ROLLBACK;") return { rows: [] };
        if (sql.includes("FROM users")) return { rows: [] };
        return { rows: [] };
      },
      release() {},
    };
    const mockPool = {
      connect: async () => mockClient,
      query: async () => ({ rows: [] }),
    };

    const ops = createP1Operations(mockPool);
    await expect(
      ops.receiveStock({
        productId: 1,
        quantity: 5,
        performedBy: "unmapped_user",
        actorRole: "inventoryManager",
        strictAttribution: true,
      })
    ).rejects.toMatchObject({ code: "USER_ATTRIBUTION_MISSING", statusCode: 403 });
  });
});

import { describe, expect, it } from "vitest";
import supertest from "supertest";
import express from "express";
import { createHistoricalRouter } from "../src/routes/historical.js";
import { createHistoricalOperations } from "../src/engines/dbms/historical-operations.js";
import { AuthServiceError } from "../src/auth/auth-service.js";
import { errorHandler } from "../src/middleware/error-handler.js";

const mockAuth = {
  authenticate(token) {
    if (token === "tok-staff") return { username: "staff", role: "staff" };
    if (token === "tok-manager") return { username: "manager", role: "inventoryManager" };
    if (token === "tok-customer") return { username: "customer", role: "customer" };
    throw new AuthServiceError("UNAUTHENTICATED");
  },
};

describe("Historical Data API & Role Authorization", () => {
  it("enforces authentication and staff/manager/admin/owner roles while rejecting customers with 403", async () => {
    const mockOps = {
      getSummary: async () => ({
        totalCustomers: 4372,
        totalProducts: 4070,
        totalInvoices: 25900,
        totalInvoiceItems: 541909,
        cancellationInvoices: 3836,
        nullCustomerInvoices: 3710,
        negativeQuantityItems: 10624,
        cancellationItems: 9288,
        grossSalesAmount: "1000.00",
        cancellationAmount: "-100.00",
        netHistoricalSales: "900.00",
      }),
      listInvoices: async () => ({ invoices: [{ invoiceNo: "536365", isCancellation: false }], pagination: { page: 1, limit: 25, total: 1, totalPages: 1 } }),
      getInvoiceByNo: async (no) => (no === "536365" ? { invoiceNo: "536365", items: [{ stockCode: "85123A", quantity: 6, unitPrice: "2.55", lineTotal: "15.30" }] } : null),
      listCustomers: async () => ({ customers: [{ customerId: "17850", country: "United Kingdom", invoiceCount: 34 }], pagination: { page: 1, limit: 25, total: 1, totalPages: 1 } }),
      getCustomerById: async (id) => (id === "17850" ? { customerId: "17850", invoices: [] } : null),
      listProducts: async () => ({ products: [{ stockCode: "85123A", lineCount: 2313 }], pagination: { page: 1, limit: 25, total: 1, totalPages: 1 } }),
      getProductByCode: async (code) => (code === "85123A" ? { stockCode: "85123A", items: [] } : null),
    };

    const app = express();
    app.use("/api/historical", createHistoricalRouter(mockOps, mockAuth));
    app.use(errorHandler);

    const unauth = await supertest(app).get("/api/historical/summary");
    expect(unauth.status).toBe(401);

    const cust = await supertest(app)
      .get("/api/historical/summary")
      .set("Authorization", "Bearer tok-customer");
    expect(cust.status).toBe(403);

    const staffSummary = await supertest(app)
      .get("/api/historical/summary")
      .set("Authorization", "Bearer tok-staff");
    expect(staffSummary.status).toBe(200);
    expect(staffSummary.body.summary.totalInvoiceItems).toBe(541909);

    const invDetail = await supertest(app)
      .get("/api/historical/invoices/536365")
      .set("Authorization", "Bearer tok-manager");
    expect(invDetail.status).toBe(200);
    expect(invDetail.body.invoice.items[0].lineTotal).toBe("15.30");

    const invMissing = await supertest(app)
      .get("/api/historical/invoices/NOPE")
      .set("Authorization", "Bearer tok-manager");
    expect(invMissing.status).toBe(404);

    const custDetail = await supertest(app)
      .get("/api/historical/customers/17850")
      .set("Authorization", "Bearer tok-staff");
    expect(custDetail.status).toBe(200);

    const prodDetail = await supertest(app)
      .get("/api/historical/products/85123A")
      .set("Authorization", "Bearer tok-staff");
    expect(prodDetail.status).toBe(200);
  });

  it("queries historical_invoices, cancellation flags, line totals, and NULL customers cleanly", async () => {
    const mockPool = {
      async query(sql) {
        if (sql.includes("FROM public.historical_invoices") && sql.includes("WHERE invoice_no = $1")) {
          return {
            rows: [{
              invoice_no: "C536379",
              invoice_date: "2010-12-01T09:41:00.000Z",
              customer_id: null,
              country: "United Kingdom",
              is_cancellation: true,
            }],
          };
        }
        if (sql.includes("FROM public.historical_invoice_items hii")) {
          return {
            rows: [{
              historical_item_id: "10",
              stock_code: "D",
              description: "Discount",
              quantity: -1,
              unit_price: "27.50",
              line_total: "-27.50",
            }],
          };
        }
        return { rows: [] };
      },
    };

    const ops = createHistoricalOperations(mockPool);
    const inv = await ops.getInvoiceByNo("C536379");
    expect(inv.isCancellation).toBe(true);
    expect(inv.customerId).toBeNull();
    expect(inv.totalQuantity).toBe(-1);
    expect(inv.invoiceTotal).toBe("-27.50");
  });
});

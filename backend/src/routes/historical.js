import { Router } from "express";
import { defaultHistoricalOperations } from "../engines/dbms/historical-operations.js";
import { defaultAuthService } from "../auth/auth-service.js";
import { requireAuthentication, requireRoles } from "../middleware/authentication.js";

const HISTORICAL_ROLES = ["owner", "admin", "inventoryManager", "staff"];

export function createHistoricalRouter(
  operations = defaultHistoricalOperations,
  authService = defaultAuthService
) {
  const router = Router();
  if (authService) {
    router.use(requireAuthentication(authService));
  }
  router.use(requireRoles(...HISTORICAL_ROLES));

  router.get("/summary", async (_req, res, next) => {
    try {
      const summary = await operations.getSummary();
      res.json({ ok: true, summary });
    } catch (error) {
      next(error);
    }
  });

  router.get("/invoices", async (req, res, next) => {
    try {
      const { page, limit, invoiceNo, customerId, cancellation } = req.query;
      const result = await operations.listInvoices({ page, limit, invoiceNo, customerId, cancellation });
      res.json({ ok: true, ...result });
    } catch (error) {
      next(error);
    }
  });

  router.get("/invoices/:invoiceNo", async (req, res, next) => {
    try {
      const invoice = await operations.getInvoiceByNo(req.params.invoiceNo);
      if (!invoice) {
        return res.status(404).json({
          ok: false,
          error: { code: "HISTORICAL_INVOICE_NOT_FOUND", message: "Historical invoice not found." },
        });
      }
      res.json({ ok: true, invoice });
    } catch (error) {
      next(error);
    }
  });

  router.get("/customers", async (req, res, next) => {
    try {
      const { page, limit, query } = req.query;
      const result = await operations.listCustomers({ page, limit, query });
      res.json({ ok: true, ...result });
    } catch (error) {
      next(error);
    }
  });

  router.get("/customers/:customerId", async (req, res, next) => {
    try {
      const { page, limit } = req.query;
      const customer = await operations.getCustomerById(req.params.customerId, { page, limit });
      if (!customer) {
        return res.status(404).json({
          ok: false,
          error: { code: "HISTORICAL_CUSTOMER_NOT_FOUND", message: "Historical customer not found." },
        });
      }
      res.json({ ok: true, customer });
    } catch (error) {
      next(error);
    }
  });

  router.get("/products", async (req, res, next) => {
    try {
      const { page, limit, query } = req.query;
      const result = await operations.listProducts({ page, limit, query });
      res.json({ ok: true, ...result });
    } catch (error) {
      next(error);
    }
  });

  router.get("/products/:stockCode", async (req, res, next) => {
    try {
      const { page, limit } = req.query;
      const product = await operations.getProductByCode(req.params.stockCode, { page, limit });
      if (!product) {
        return res.status(404).json({
          ok: false,
          error: { code: "HISTORICAL_PRODUCT_NOT_FOUND", message: "Historical product not found." },
        });
      }
      res.json({ ok: true, product });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export default createHistoricalRouter();

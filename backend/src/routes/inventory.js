import { Router } from "express";
import { defaultP1Operations } from "../engines/dbms/p1-operations.js";
import { defaultAuthService } from "../auth/auth-service.js";
import { requireAuthentication, requireRoles } from "../middleware/authentication.js";
import concurrencyMetrics from "../engines/os/runtime/concurrency-metrics.js";

export function createInventoryRouter(
  operations = defaultP1Operations,
  authService = defaultAuthService,
  { getLowStockQueue = null } = {},
) {
  const router = Router();
  if (authService) {
    router.use(requireAuthentication(authService));
  }

  // GET /api/inventory/kpis
  router.get("/kpis", requireRoles("owner", "admin", "inventoryManager", "staff"), async (_req, res, next) => {
    try {
      const kpis = await operations.getDashboardKpis();
      res.json({ ok: true, kpis });
    } catch (error) {
      next(error);
    }
  });

  // GET /api/inventory/low-stock (P2 min-heap priority queue)
  router.get("/low-stock", requireRoles("owner", "admin", "inventoryManager", "staff"), async (req, res, next) => {
    try {
      if (typeof getLowStockQueue !== "function") {
        return res.status(501).json({
          ok: false,
          error: {
            code: "LOW_STOCK_FILTER_UNAVAILABLE",
            message: "Low-stock priority queue is not configured.",
          },
        });
      }
      const threshold = req.query.threshold !== undefined ? parseInt(req.query.threshold, 10) : 10;
      const limit = req.query.limit !== undefined ? parseInt(req.query.limit, 10) : 100;
      if (!Number.isInteger(threshold) || threshold < 0) {
        return res.status(400).json({
          ok: false,
          error: { code: "INVALID_THRESHOLD", message: "threshold must be a non-negative integer." },
        });
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        return res.status(400).json({
          ok: false,
          error: { code: "INVALID_LIMIT", message: "limit must be an integer between 1 and 100." },
        });
      }
      const result = await getLowStockQueue({ threshold, limit });
      res.json({ ok: true, threshold, ...result });
    } catch (error) {
      next(error);
    }
  });

  // GET /api/inventory/concurrency-metrics (P3 runtime concurrency snapshot)
  router.get("/concurrency-metrics", requireRoles("owner", "admin", "inventoryManager"), (_req, res) => {
    res.json({ ok: true, metrics: concurrencyMetrics.snapshot() });
  });

  // GET /api/inventory/ledger
  router.get("/ledger", requireRoles("owner", "admin", "inventoryManager"), async (_req, res, next) => {
    try {
      const movements = await operations.listStockLedger();
      res.json({ ok: true, movements });
    } catch (error) {
      next(error);
    }
  });

  // GET /api/inventory/queue/:productId
  router.get("/queue/:productId", requireRoles("owner", "admin", "inventoryManager", "staff"), async (req, res, next) => {
    try {
      const productId = Number(req.params.productId);
      if (!Number.isSafeInteger(productId) || productId < 1) {
        return res.status(400).json({
          ok: false,
          error: { code: "INVALID_PRODUCT_ID", message: "productId must be a positive integer." },
        });
      }
      const queue = await operations.getReservationQueue(productId);
      res.json({ ok: true, ...queue });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/inventory/receive
  router.post("/receive", requireRoles("owner", "admin", "inventoryManager"), async (req, res, next) => {
    try {
      const { productId, sku, productSku, quantity, referenceId, reference, description } = req.body || {};
      const targetSku = sku || productSku;
      const parsedQty = parseInt(quantity, 10);
      if (!Number.isInteger(parsedQty) || parsedQty <= 0) {
        return res.status(400).json({
          ok: false,
          error: { code: "INVALID_QUANTITY", message: "Received quantity must be a positive integer." },
        });
      }

      const updated = await operations.receiveStock({
        productId,
        sku: targetSku,
        quantity: parsedQty,
        referenceId: referenceId || reference || "",
        description: description || "Stock intake received into inventory",
        userId: req.user?.id || null,
        performedBy: req.user?.username || null,
        actorRole: req.user?.role || null,
        strictAttribution: process.env.TBIMS_STRICT_ATTRIBUTION === "true" && Boolean(req.user?.role),
        idempotencyKey: req.get("X-Idempotency-Key") || req.body?.idempotencyKey || null,
      });

      res.status(200).json({ ok: true, product: updated });
    } catch (error) {
      if (error?.statusCode && error?.code) {
        return res.status(error.statusCode).json({
          ok: false,
          error: { code: error.code, message: error.message },
        });
      }
      next(error);
    }
  });

  return router;
}

export default createInventoryRouter();

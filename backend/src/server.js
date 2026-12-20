import { config } from "dotenv";
import cors from "cors";
import express from "express";
import { fileURLToPath } from "node:url";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { requestId } from "./middleware/request-id.js";
import { defaultAuthService } from "./auth/auth-service.js";
import pool, { closeDatabasePool } from "./engines/dbms/pool.js";
import { defaultP1Operations } from "./engines/dbms/p1-operations.js";
import {
  createP4DatabaseSearchAdapter,
  createP4LowStockAdapter,
  loadLowStockPriorityQueue,
  mapDatabaseProductToP4,
  searchProducts as searchDatabaseProducts,
} from "./engines/dsa/index.js";
import { createAuthRouter } from "./routes/auth.js";
import healthRouter from "./routes/health.js";
import { createProductRouter } from "./routes/products.js";
import { createInventoryRouter } from "./routes/inventory.js";
import { createOrdersRouter } from "./routes/orders.js";
import { createAuditRouter } from "./routes/audit.js";
import { createShopRouter } from "./routes/shop.js";
import { createHistoricalRouter } from "./routes/historical.js";
import { defaultHistoricalOperations } from "./engines/dbms/historical-operations.js";
import {
  createProductService,
  defaultProductAdapters,
} from "./services/product-service.js";

// Load backend/.env and optional root .env
config({ path: fileURLToPath(new URL("../.env", import.meta.url)) });
config({ path: fileURLToPath(new URL("../../.env", import.meta.url)) });

export const defaultLiveProductAdapters = {
  p1: defaultP1Operations,
  p2: {
    ...defaultProductAdapters.p2,
    searchDatabaseProducts: createP4DatabaseSearchAdapter(pool),
    getLowStockProducts: createP4LowStockAdapter(pool),
  },
};

export function createApp({
  productAdapters,
  authService = defaultAuthService,
  p1Operations = defaultP1Operations,
} = {}) {
  const app = express();
  app.disable("x-powered-by");
  const resolvedProductAdapters = productAdapters || defaultLiveProductAdapters;
  const productService = createProductService(resolvedProductAdapters);

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });
  app.use(requestId);
  const corsOrigin = process.env.CORS_ORIGIN;
  const corsOptions = corsOrigin
    ? {
        origin: corsOrigin.includes(",")
          ? corsOrigin.split(",").map((s) => s.trim())
          : corsOrigin,
        credentials: true,
      }
    : {};
  app.use(cors(corsOptions));
  app.use(express.json({ limit: "100kb" }));

  // Root service discovery endpoint
  app.get("/", (_req, res) => {
    res.json({
      ok: true,
      service: "transaction-inventory-system",
      status: "online",
      endpoints: {
        health: "/api/health",
        dbHealth: "/api/health/db",
        products: "/api/products",
        inventory: "/api/inventory",
        orders: "/api/orders",
        shop: "/api/shop",
      },
    });
  });

  // Health check mounted at both root and /api for compatibility
  app.use(healthRouter);
  app.use("/api", healthRouter);
  app.use("/api/auth", createAuthRouter(authService));
  app.use(
    "/api/products",
    createProductRouter(productService, authService),
  );
  const useLiveDatabaseEngines = p1Operations === defaultP1Operations;
  app.use(
    "/api/inventory",
    createInventoryRouter(p1Operations, authService, {
      getLowStockQueue: useLiveDatabaseEngines
        ? async ({ threshold, limit }) => {
            const { queue, hasMore } = await loadLowStockPriorityQueue(pool, { threshold, limit });
            const items = [];
            while (queue.size > 0) {
              items.push(mapDatabaseProductToP4(queue.pop()));
            }
            return { count: items.length, hasMore, items };
          }
        : null,
    }),
  );
  app.use("/api/orders", createOrdersRouter(p1Operations, authService));
  app.use("/api/audit-logs", createAuditRouter(p1Operations, authService));
  app.use("/api/historical", createHistoricalRouter(defaultHistoricalOperations, authService));
  app.use(
    "/api/shop",
    createShopRouter(p1Operations, authService, {
      searchProducts: useLiveDatabaseEngines ? (input) => searchDatabaseProducts(pool, input) : null,
    }),
  );
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

const app = createApp();

const port = Number(process.env.PORT || 4000);
if (process.env.NODE_ENV !== "test") {
  const server = app.listen(port, () => console.log(`API listening on port ${port}`));
  let shuttingDown = false;

  const shutdown = () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    server.close(async (error) => {
      try {
        await closeDatabasePool();
      } catch {
        console.error("Could not close the PostgreSQL connection pool safely.");
        process.exitCode = 1;
      }
      if (error) {
        console.error("The API server did not close cleanly.");
        process.exitCode = 1;
      }
    });
  };

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

export default app;

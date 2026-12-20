import { Router } from "express";
import { z } from "zod";
import { requireAuthentication, requireRoles } from "../middleware/authentication.js";
import { ProductServiceError } from "../services/product-service.js";

const filtersSchema = z
  .object({
    sku: z.string().trim().min(1).optional(),
    name: z.string().trim().min(1).optional(),
    category: z.string().trim().min(1).optional(),
    lowStock: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  })
  .strict();

const unitPriceSchema = z.union([
  z.string().regex(/^\d{1,10}(?:\.\d{1,2})?$/),
  z
    .number()
    .finite()
    .nonnegative()
    .max(9_999_999_999.99)
    .transform(String)
    .pipe(z.string().regex(/^\d{1,10}(?:\.\d{1,2})?$/)),
]);

const productInputSchema = z
  .object({
    sku: z.string().trim().min(1),
    name: z.string().trim().min(1),
    category: z.string().trim().min(1).nullable().optional(),
    unit_price: unitPriceSchema,
  })
  .strict();

export function createProductRouter(productService, authService) {
  const router = Router();
  router.use(requireAuthentication(authService));

  router.get(
    "/",
    requireRoles("owner", "admin", "inventoryManager", "staff"),
    async (req, res, next) => {
      const parsedFilters = filtersSchema.safeParse(req.query);
      if (!parsedFilters.success) {
        return next(new ProductServiceError("INVALID_PRODUCT_QUERY"));
      }

      try {
        const products = await productService.listProducts(parsedFilters.data);
        return res.json({
          ok: true,
          data: { products },
          requestId: req.requestId,
        });
      } catch (error) {
        return next(error);
      }
    },
  );

  router.post(
    "/",
    requireRoles("owner", "admin", "inventoryManager"),
    async (req, res, next) => {
      const parsedProduct = productInputSchema.safeParse(req.body);
      if (!parsedProduct.success) {
        return next(new ProductServiceError("INVALID_PRODUCT_INPUT"));
      }

      try {
        const product = await productService.createProduct(parsedProduct.data);
        return res.status(201).json({
          ok: true,
          data: { product },
          requestId: req.requestId,
        });
      } catch (error) {
        return next(error);
      }
    },
  );

const productUpdateSchema = z
  .object({
    sku: z.string().trim().min(1).optional(),
    name: z.string().trim().min(1).optional(),
    unit_price: unitPriceSchema.optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.sku !== undefined ||
      data.name !== undefined ||
      data.unit_price !== undefined,
    { message: "At least one updatable field is required." },
  );

  router.put(
    "/:id",
    requireRoles("owner", "admin", "inventoryManager"),
    async (req, res, next) => {
      if (!/^\d+$/.test(req.params.id)) {
        return next(new ProductServiceError("INVALID_PRODUCT_INPUT"));
      }
      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id) || id < 1) {
        return next(new ProductServiceError("INVALID_PRODUCT_INPUT"));
      }
      const parsedUpdate = productUpdateSchema.safeParse(req.body);
      if (!parsedUpdate.success) {
        return next(new ProductServiceError("INVALID_PRODUCT_INPUT"));
      }

      try {
        const product = await productService.updateProduct({
          id,
          ...parsedUpdate.data,
        });
        return res.json({
          ok: true,
          data: { product },
          requestId: req.requestId,
        });
      } catch (error) {
        if (error?.statusCode && error?.code) {
          return res.status(error.statusCode).json({
            ok: false,
            error: { code: error.code, message: error.message },
            requestId: req.requestId,
          });
        }
        return next(error);
      }
    },
  );

  router.delete(
    "/:id",
    requireRoles("owner", "admin", "inventoryManager"),
    async (req, res, next) => {
      if (!/^\d+$/.test(req.params.id)) {
        return next(new ProductServiceError("INVALID_PRODUCT_INPUT"));
      }
      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) {
        return next(new ProductServiceError("INVALID_PRODUCT_INPUT"));
      }

      try {
        const deleted = await productService.deleteProduct({
          id,
          userId: req.user?.id || null,
          performedBy: req.user?.username || null,
          actorRole: req.user?.role || null,
          strictAttribution: process.env.TBIMS_STRICT_ATTRIBUTION === "true" && Boolean(req.user?.role),
        });
        return res.json({
          ok: true,
          data: { product: deleted },
          requestId: req.requestId,
        });
      } catch (error) {
        if (error?.statusCode && error?.code) {
          return res.status(error.statusCode).json({
            ok: false,
            error: { code: error.code, message: error.message },
            requestId: req.requestId,
          });
        }
        return next(error);
      }
    },
  );

  return router;
}

export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 50;

const NORMALIZED_CODE_SQL =
  "btrim(regexp_replace(lower(p.stock_code), '[[:space:]]+', ' ', 'g'))";
const NORMALIZED_DESCRIPTION_SQL =
  "btrim(regexp_replace(lower(coalesce(p.description, '')), '[[:space:]]+', ' ', 'g'))";

const SORT_COLUMNS = Object.freeze({
  product_id: "p.product_id",
  stock_code: "p.stock_code",
  description: "p.description",
  unit_price: "p.unit_price",
  created_at: "p.created_at",
  available_qty: "i.available_qty",
  reserved_qty: "i.reserved_qty",
  updated_at: "i.updated_at",
});

export class ProductSearchInputError extends TypeError {}

function parseNonNegativeNumber(value, name) {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value)) {
    throw new TypeError(`${name} must be a non-negative number`);
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new TypeError(`${name} must be a non-negative number`);
  }

  return parsed;
}

function parseNonNegativeInteger(value, name) {
  const parsed = parseNonNegativeNumber(value, name);
  if (!Number.isSafeInteger(parsed)) {
    throw new TypeError(`${name} must be a non-negative integer`);
  }

  return parsed;
}

function parsePositiveInteger(value, name, maximum = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    throw new TypeError(`${name} must be a positive integer`);
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > maximum) {
    throw new TypeError(`${name} is out of range`);
  }

  return parsed;
}

function addCondition(conditions, values, sql, value) {
  values.push(value);
  conditions.push(sql.replace("?", `$${values.length}`));
}

export function buildProductSearchQuery(input = {}) {
  const conditions = [];
  const values = [];
  const rawQuery = input.q;
  const query =
    rawQuery === undefined || rawQuery.trim() === ""
      ? ""
      : rawQuery.trim().replace(/\s+/g, " ").toLowerCase();

  if (query) {
    values.push(query);
    const parameter = `$${values.length}`;
    conditions.push(
      `(position(${parameter} in ${NORMALIZED_CODE_SQL}) > 0 OR ` +
        `position(${parameter} in ${NORMALIZED_DESCRIPTION_SQL}) > 0)`
    );
  }

  if (input.stock_code !== undefined) {
    const stockCode = input.stock_code.trim().replace(/\s+/g, " ").toLowerCase();
    if (!stockCode) {
      throw new TypeError("stock_code must not be empty");
    }

    addCondition(conditions, values, `${NORMALIZED_CODE_SQL} = ?`, stockCode);
  }

  const numericFilters = [
    ["min_unit_price", "p.unit_price >=", parseNonNegativeNumber],
    ["max_unit_price", "p.unit_price <=", parseNonNegativeNumber],
    ["min_available_qty", "i.available_qty >=", parseNonNegativeInteger],
    ["max_available_qty", "i.available_qty <=", parseNonNegativeInteger],
    ["min_reserved_qty", "i.reserved_qty >=", parseNonNegativeInteger],
    ["max_reserved_qty", "i.reserved_qty <=", parseNonNegativeInteger],
  ];

  for (const [name, operator, parse] of numericFilters) {
    if (input[name] !== undefined) {
      addCondition(conditions, values, `${operator} ?`, parse(input[name], name));
    }
  }

  for (const [minimumName, maximumName] of [
    ["min_unit_price", "max_unit_price"],
    ["min_available_qty", "max_available_qty"],
    ["min_reserved_qty", "max_reserved_qty"],
  ]) {
    if (
      input[minimumName] !== undefined &&
      input[maximumName] !== undefined &&
      Number(input[minimumName]) > Number(input[maximumName])
    ) {
      throw new TypeError(`${minimumName} cannot exceed ${maximumName}`);
    }
  }

  const requestedSort = input.sortBy;
  if (
    requestedSort !== undefined &&
    !Object.prototype.hasOwnProperty.call(SORT_COLUMNS, requestedSort)
  ) {
    throw new TypeError("sortBy is not a supported product field");
  }

  const sortBy = requestedSort || "product_id";
  const sortOrder = input.sortOrder === undefined ? "asc" : input.sortOrder.toLowerCase();

  if (sortOrder !== "asc" && sortOrder !== "desc") {
    throw new TypeError("sortOrder must be 'asc' or 'desc'");
  }

  const pageSize =
    input.pageSize === undefined
      ? DEFAULT_PAGE_SIZE
      : parsePositiveInteger(input.pageSize, "pageSize", MAX_PAGE_SIZE);
  const maxPage = Math.floor(Number.MAX_SAFE_INTEGER / pageSize) + 1;
  const page = input.page === undefined ? 1 : parsePositiveInteger(input.page, "page", maxPage);
  const offset = (page - 1) * pageSize;
  const sortExpression = SORT_COLUMNS[sortBy];
  const orderBy = [`${sortExpression} ${sortOrder.toUpperCase()} NULLS LAST`];

  if (sortBy !== "product_id") {
    orderBy.push("p.product_id ASC");
  }

  if (!requestedSort && query) {
    orderBy.unshift(`CASE WHEN ${NORMALIZED_CODE_SQL} = $1 THEN 0 ELSE 1 END ASC`);
  }

  values.push(pageSize + 1, offset);

  const sql = `
        SELECT p.product_id, p.stock_code, p.description, p.unit_price, p.created_at,
               i.available_qty, i.reserved_qty, i.updated_at
        FROM products AS p
        LEFT JOIN inventory AS i ON i.product_id = p.product_id
        ${conditions.length ? `WHERE ${conditions.join("\n            AND ")}` : ""}
        ORDER BY ${orderBy.join(", ")}
        LIMIT $${values.length - 1}
        OFFSET $${values.length}
    `;

  return { sql, values, page, pageSize };
}

export async function searchProducts(pool, input = {}) {
  let search;
  try {
    search = buildProductSearchQuery(input);
  } catch (error) {
    if (error instanceof TypeError) {
      throw new ProductSearchInputError(error.message);
    }
    throw error;
  }

  const hasFilter =
    input.stock_code !== undefined ||
    [
      "min_unit_price",
      "max_unit_price",
      "min_available_qty",
      "max_available_qty",
      "min_reserved_qty",
      "max_reserved_qty",
    ].some((name) => input[name] !== undefined);
  const query = input.q?.trim() ?? "";

  if (!query && !hasFilter) {
    return {
      count: 0,
      products: [],
      page: search.page,
      pageSize: search.pageSize,
      hasMore: false,
    };
  }

  const result = await pool.query(search.sql, search.values);
  const hasMore = result.rows.length > search.pageSize;
  const products = hasMore ? result.rows.slice(0, search.pageSize) : result.rows;

  return {
    count: products.length,
    products,
    page: search.page,
    pageSize: search.pageSize,
    hasMore,
  };
}

export function createProductSearchHandler(pool) {
  return async (req, res) => {
    const input = req.query;

    if (input.q !== undefined && typeof input.q !== "string") {
      return res.status(400).json({
        status: "error",
        message: "Query parameter 'q' must be a string",
      });
    }

    if (input.stock_code !== undefined && typeof input.stock_code !== "string") {
      return res.status(400).json({
        status: "error",
        message: "Query parameter 'stock_code' must be a string",
      });
    }

    const stringParameters = [
      "min_unit_price",
      "max_unit_price",
      "min_available_qty",
      "max_available_qty",
      "min_reserved_qty",
      "max_reserved_qty",
      "sortBy",
      "sortOrder",
      "page",
      "pageSize",
    ];

    for (const name of stringParameters) {
      if (input[name] !== undefined && typeof input[name] !== "string") {
        return res.status(400).json({
          status: "error",
          message: `Query parameter '${name}' must be a string`,
        });
      }
    }

    try {
      const result = await searchProducts(pool, input);
      return res.json({
        status: "success",
        ...result,
      });
    } catch (error) {
      if (error instanceof ProductSearchInputError) {
        return res.status(400).json({
          status: "error",
          message: error.message,
        });
      }

      console.error("Product search failed:", error);

      return res.status(500).json({
        status: "error",
        message: "Product search failed",
      });
    }
  };
}

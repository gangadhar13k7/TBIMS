import pool from "./pool.js";

function parsePagination(pageRaw, limitRaw, defaultLimit = 25, maxLimit = 100) {
  const page = Math.max(1, Number.parseInt(pageRaw, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(limitRaw, 10) || defaultLimit));
  const offset = (page - 1) * limit;
  return { page, limit, offset };
}

export function createHistoricalOperations(databasePool = pool) {
  return {
    async getSummary() {
      const [tableCountsRes, lineStatsRes] = await Promise.all([
        databasePool.query(`
          SELECT
            (SELECT COUNT(*)::int FROM public.historical_customers) AS total_customers,
            (SELECT COUNT(*)::int FROM public.historical_products) AS total_products,
            (SELECT COUNT(*)::int FROM public.historical_invoices) AS total_invoices,
            (SELECT COUNT(*)::int FROM public.historical_invoices WHERE invoice_no LIKE 'C%') AS cancellation_invoices,
            (SELECT COUNT(*)::int FROM public.historical_invoices WHERE customer_id IS NULL) AS null_customer_invoices;
        `),
        databasePool.query(`
          SELECT
            COUNT(*)::int AS total_invoice_items,
            COUNT(*) FILTER (WHERE quantity < 0)::int AS negative_quantity_items,
            COUNT(*) FILTER (WHERE invoice_no LIKE 'C%')::int AS cancellation_items,
            COALESCE(SUM(CASE WHEN quantity > 0 AND invoice_no NOT LIKE 'C%' THEN quantity * unit_price ELSE 0 END), 0)::numeric(14,2)::text AS gross_sales_amount,
            COALESCE(SUM(CASE WHEN quantity < 0 OR invoice_no LIKE 'C%' THEN quantity * unit_price ELSE 0 END), 0)::numeric(14,2)::text AS cancellation_amount,
            COALESCE(SUM(quantity * unit_price), 0)::numeric(14,2)::text AS net_historical_sales
          FROM public.historical_invoice_items;
        `),
      ]);

      const counts = tableCountsRes.rows[0];
      const lines = lineStatsRes.rows[0];
      return {
        totalCustomers: counts.total_customers,
        totalProducts: counts.total_products,
        totalInvoices: counts.total_invoices,
        totalInvoiceItems: lines.total_invoice_items,
        cancellationInvoices: counts.cancellation_invoices,
        nullCustomerInvoices: counts.null_customer_invoices,
        negativeQuantityItems: lines.negative_quantity_items,
        cancellationItems: lines.cancellation_items,
        grossSalesAmount: lines.gross_sales_amount,
        cancellationAmount: lines.cancellation_amount,
        netHistoricalSales: lines.net_historical_sales,
      };
    },

    async listInvoices({ page, limit, invoiceNo = "", customerId = "", cancellation = "all" } = {}) {
      const pg = parsePagination(page, limit);
      const invFilter = typeof invoiceNo === "string" ? invoiceNo.trim() : "";
      const custFilter = typeof customerId === "string" ? customerId.trim() : "";
      const cancelMode = ["all", "only", "exclude"].includes(cancellation) ? cancellation : "all";

      const whereClauses = [];
      const params = [];

      if (invFilter) {
        params.push(`%${invFilter}%`);
        whereClauses.push(`hi.invoice_no ILIKE $${params.length}`);
      }
      if (custFilter) {
        if (custFilter.toUpperCase() === "NULL") {
          whereClauses.push(`hi.customer_id IS NULL`);
        } else {
          params.push(`%${custFilter}%`);
          whereClauses.push(`hi.customer_id ILIKE $${params.length}`);
        }
      }
      if (cancelMode === "only") {
        whereClauses.push(`hi.invoice_no LIKE 'C%'`);
      } else if (cancelMode === "exclude") {
        whereClauses.push(`hi.invoice_no NOT LIKE 'C%'`);
      }

      const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(" AND ")}` : "";

      const countRes = await databasePool.query(
        `SELECT COUNT(*)::int AS total FROM public.historical_invoices hi ${whereSql};`,
        params
      );
      const total = countRes.rows[0]?.total || 0;

      const listParams = [...params, pg.limit, pg.offset];
      const rowsRes = await databasePool.query(
        `WITH paged_invoices AS (
           SELECT
             hi.invoice_no,
             hi.invoice_date,
             hi.customer_id,
             hi.country
           FROM public.historical_invoices hi
           ${whereSql}
           ORDER BY hi.invoice_date DESC, hi.invoice_no DESC
           LIMIT $${params.length + 1} OFFSET $${params.length + 2}
         )
         SELECT
           pi.invoice_no,
           pi.invoice_date,
           pi.customer_id,
           pi.country,
           (pi.invoice_no LIKE 'C%') AS is_cancellation,
           COALESCE(COUNT(hii.historical_item_id), 0)::int AS item_count,
           COALESCE(SUM(hii.quantity), 0)::int AS total_quantity,
           COALESCE(SUM(hii.quantity * hii.unit_price), 0)::numeric(14,2)::text AS invoice_total
         FROM paged_invoices pi
         LEFT JOIN public.historical_invoice_items hii ON hii.invoice_no = pi.invoice_no
         GROUP BY pi.invoice_no, pi.invoice_date, pi.customer_id, pi.country
         ORDER BY pi.invoice_date DESC, pi.invoice_no DESC;`,
        listParams
      );

      return {
        invoices: rowsRes.rows.map((r) => ({
          invoiceNo: r.invoice_no,
          invoiceDate: r.invoice_date,
          customerId: r.customer_id,
          country: r.country,
          isCancellation: Boolean(r.is_cancellation),
          itemCount: r.item_count,
          totalQuantity: r.total_quantity,
          invoiceTotal: r.invoice_total,
        })),
        pagination: {
          page: pg.page,
          limit: pg.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / pg.limit)),
        },
      };
    },

    async getInvoiceByNo(invoiceNo) {
      const code = typeof invoiceNo === "string" ? invoiceNo.trim() : "";
      if (!code) return null;

      const headerRes = await databasePool.query(
        `SELECT invoice_no, invoice_date, customer_id, country, (invoice_no LIKE 'C%') AS is_cancellation
         FROM public.historical_invoices
         WHERE invoice_no = $1;`,
        [code]
      );
      if (headerRes.rows.length === 0) return null;
      const header = headerRes.rows[0];

      const itemsRes = await databasePool.query(
        `SELECT
           hii.historical_item_id,
           hii.stock_code,
           hp.description,
           hii.quantity,
           hii.unit_price::text AS unit_price,
           (hii.quantity * hii.unit_price)::numeric(14,2)::text AS line_total
         FROM public.historical_invoice_items hii
         LEFT JOIN public.historical_products hp ON hp.stock_code = hii.stock_code
         WHERE hii.invoice_no = $1
         ORDER BY hii.historical_item_id ASC;`,
        [code]
      );

      const items = itemsRes.rows.map((r) => ({
        historicalItemId: r.historical_item_id,
        stockCode: r.stock_code,
        description: r.description || "",
        quantity: r.quantity,
        unitPrice: r.unit_price,
        lineTotal: r.line_total,
      }));

      const totalQuantity = items.reduce((s, i) => s + Number(i.quantity), 0);
      const invoiceTotal = items.reduce((s, i) => s + Number(i.lineTotal), 0).toFixed(2);

      return {
        invoiceNo: header.invoice_no,
        invoiceDate: header.invoice_date,
        customerId: header.customer_id,
        country: header.country,
        isCancellation: Boolean(header.is_cancellation),
        itemCount: items.length,
        totalQuantity,
        invoiceTotal,
        items,
      };
    },

    async listCustomers({ page, limit, query = "" } = {}) {
      const pg = parsePagination(page, limit);
      const q = typeof query === "string" ? query.trim() : "";
      const params = [];
      let whereSql = "";
      if (q) {
        params.push(`%${q}%`);
        whereSql = `WHERE hc.customer_id ILIKE $1 OR hc.country ILIKE $1`;
      }

      const countRes = await databasePool.query(
        `SELECT COUNT(*)::int AS total FROM public.historical_customers hc ${whereSql};`,
        params
      );
      const total = countRes.rows[0]?.total || 0;

      const listRes = await databasePool.query(
        `SELECT
           hc.customer_id,
           hc.country,
           COUNT(DISTINCT hi.invoice_no)::int AS invoice_count
         FROM public.historical_customers hc
         LEFT JOIN public.historical_invoices hi ON hi.customer_id = hc.customer_id
         ${whereSql}
         GROUP BY hc.customer_id, hc.country
         ORDER BY invoice_count DESC, hc.customer_id ASC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2};`,
        [...params, pg.limit, pg.offset]
      );

      return {
        customers: listRes.rows.map((r) => ({
          customerId: r.customer_id,
          country: r.country,
          invoiceCount: r.invoice_count,
        })),
        pagination: {
          page: pg.page,
          limit: pg.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / pg.limit)),
        },
      };
    },

    async getCustomerById(customerId, { page, limit } = {}) {
      const id = typeof customerId === "string" ? customerId.trim() : "";
      if (!id) return null;

      const custRes = await databasePool.query(
        `SELECT customer_id, country FROM public.historical_customers WHERE customer_id = $1;`,
        [id]
      );
      if (custRes.rows.length === 0) return null;

      const invoicesResult = await this.listInvoices({ page, limit, customerId: id });
      return {
        customerId: custRes.rows[0].customer_id,
        country: custRes.rows[0].country,
        ...invoicesResult,
      };
    },

    async listProducts({ page, limit, query = "" } = {}) {
      const pg = parsePagination(page, limit);
      const q = typeof query === "string" ? query.trim() : "";
      const params = [];
      let whereSql = "";
      if (q) {
        params.push(`%${q}%`);
        whereSql = `WHERE hp.stock_code ILIKE $1 OR hp.description ILIKE $1`;
      }

      const countRes = await databasePool.query(
        `SELECT COUNT(*)::int AS total FROM public.historical_products hp ${whereSql};`,
        params
      );
      const total = countRes.rows[0]?.total || 0;

      const listRes = await databasePool.query(
        `SELECT
           hp.stock_code,
           hp.description,
           COUNT(hii.historical_item_id)::int AS line_count,
           COALESCE(SUM(hii.quantity), 0)::int AS net_quantity,
           COALESCE(SUM(hii.quantity * hii.unit_price), 0)::numeric(14,2)::text AS net_revenue
         FROM public.historical_products hp
         LEFT JOIN public.historical_invoice_items hii ON hii.stock_code = hp.stock_code
         ${whereSql}
         GROUP BY hp.stock_code, hp.description
         ORDER BY line_count DESC, hp.stock_code ASC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2};`,
        [...params, pg.limit, pg.offset]
      );

      return {
        products: listRes.rows.map((r) => ({
          stockCode: r.stock_code,
          description: r.description || "",
          lineCount: r.line_count,
          netQuantity: r.net_quantity,
          netRevenue: r.net_revenue,
        })),
        pagination: {
          page: pg.page,
          limit: pg.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / pg.limit)),
        },
      };
    },

    async getProductByCode(stockCode, { page, limit } = {}) {
      const code = typeof stockCode === "string" ? stockCode.trim() : "";
      if (!code) return null;

      const prodRes = await databasePool.query(
        `SELECT stock_code, description FROM public.historical_products WHERE stock_code = $1;`,
        [code]
      );
      if (prodRes.rows.length === 0) return null;

      const pg = parsePagination(page, limit, 25, 100);
      const [statsRes, linesRes] = await Promise.all([
        databasePool.query(
          `SELECT
             COUNT(*)::int AS line_count,
             COALESCE(SUM(quantity), 0)::int AS net_quantity,
             COALESCE(SUM(quantity * unit_price), 0)::numeric(14,2)::text AS net_revenue
           FROM public.historical_invoice_items
           WHERE stock_code = $1;`,
          [code]
        ),
        databasePool.query(
          `SELECT
             hii.historical_item_id,
             hii.invoice_no,
             hi.invoice_date,
             hi.customer_id,
             hii.quantity,
             hii.unit_price::text AS unit_price,
             (hii.quantity * hii.unit_price)::numeric(14,2)::text AS line_total
           FROM public.historical_invoice_items hii
           JOIN public.historical_invoices hi ON hi.invoice_no = hii.invoice_no
           WHERE hii.stock_code = $1
           ORDER BY hi.invoice_date DESC, hii.historical_item_id DESC
           LIMIT $2 OFFSET $3;`,
          [code, pg.limit, pg.offset]
        ),
      ]);

      const stats = statsRes.rows[0];
      return {
        stockCode: prodRes.rows[0].stock_code,
        description: prodRes.rows[0].description || "",
        lineCount: stats.line_count,
        netQuantity: stats.net_quantity,
        netRevenue: stats.net_revenue,
        items: linesRes.rows.map((r) => ({
          historicalItemId: r.historical_item_id,
          invoiceNo: r.invoice_no,
          invoiceDate: r.invoice_date,
          customerId: r.customer_id,
          quantity: r.quantity,
          unitPrice: r.unit_price,
          lineTotal: r.line_total,
        })),
        pagination: {
          page: pg.page,
          limit: pg.limit,
          total: stats.line_count,
          totalPages: Math.max(1, Math.ceil(stats.line_count / pg.limit)),
        },
      };
    },
  };
}

export const defaultHistoricalOperations = createHistoricalOperations();

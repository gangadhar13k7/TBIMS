/**
 * Keeps lock acquisition deterministic and limits locks to unique requested products.
 * @param {Array<{ product_id?: number, productId?: number }>} items
 * @returns {number[]}
 */
export function getOrderedProductIds(items) {
  const ids = items.map((item) => item.product_id ?? item.productId);
  return [...new Set(ids)].sort((a, b) => a - b);
}

/**
 * Aggregates duplicate product_id entries so stock checks and updates apply to
 * combined requested quantities in deterministic product_id ASC order.
 * @param {Array<{ product_id: number, stock_code: string, description: string, unit_price: string|number, requestedQty: number }>} resolvedItems
 */
export function aggregateItemsByProductId(resolvedItems) {
  const byId = new Map();
  for (const item of resolvedItems) {
    const existing = byId.get(item.product_id);
    if (existing) {
      existing.requestedQty += item.requestedQty;
    } else {
      byId.set(item.product_id, { ...item });
    }
  }
  return [...byId.values()].sort((a, b) => a.product_id - b.product_id);
}

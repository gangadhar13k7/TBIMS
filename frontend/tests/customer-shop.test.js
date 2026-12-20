import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getCustomerProductsApi,
  getCustomerProductsPageApi,
  getLowStockQueueApi,
  customerCheckoutApi,
  getCustomerOrdersApi,
  cancelCustomerOrderApi,
} from '../src/services/inventory-api.js'
import { isValidPrice, formatPrice, resolveCatalogPrice } from '../src/services/pricing.js'

async function withMockFetch(handler, run) {
  const originalFetch = globalThis.fetch
  globalThis.fetch = handler
  try {
    await run()
  } finally {
    globalThis.fetch = originalFetch
  }
}

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'X-Request-ID': 'req-test-123' }),
    async json() {
      return payload
    },
  }
}

test('getCustomerProductsApi sends query params and returns catalogue', async () => {
  await withMockFetch(
    async (url, options) => {
      assert.equal(url, '/api/shop/products?query=laptop&limit=10')
      assert.equal(options.headers['Authorization'], 'Bearer customer-token')
      return jsonResponse({
        ok: true,
        products: [
          { id: 1, sku: 'LAP-001', name: 'Gaming Laptop', unit_price: '75000', available: 5, in_stock: true },
        ],
      })
    },
    async () => {
      const products = await getCustomerProductsApi(
        { query: 'laptop', limit: 10 },
        { token: 'customer-token' },
      )
      assert.equal(products.length, 1)
      assert.equal(products[0].sku, 'LAP-001')
      assert.equal(products[0].available, 5)
    },
  )
})

test('getCustomerProductsPageApi sends search, inStock, page, and limit params and returns pagination metadata', async () => {
  await withMockFetch(
    async (url, options) => {
      assert.equal(url, '/api/shop/products?query=mug&inStock=true&page=2&limit=100')
      assert.equal(options.headers['Authorization'], 'Bearer customer-token')
      return jsonResponse({
        ok: true,
        page: 2,
        limit: 100,
        hasMore: true,
        products: [
          { id: 250, sku: 'MUG-250', name: 'Ceramic Mug', unit_price: '0.00', available: 8, in_stock: true },
        ],
      })
    },
    async () => {
      const result = await getCustomerProductsPageApi(
        { query: 'mug', inStock: true, page: 2, limit: 100 },
        { token: 'customer-token' },
      )
      assert.equal(result.page, 2)
      assert.equal(result.hasMore, true)
      assert.equal(result.products.length, 1)
      assert.equal(result.products[0].price_available, true)
    },
  )
})

test('getLowStockQueueApi fetches priority-ordered low-stock items', async () => {
  await withMockFetch(
    async (url, options) => {
      assert.equal(url, '/api/inventory/low-stock?threshold=10&limit=50')
      assert.equal(options.headers['Authorization'], 'Bearer staff-token')
      return jsonResponse({
        ok: true,
        items: [{ id: 12, sku: 'SKU-12', available: 0 }],
      })
    },
    async () => {
      const items = await getLowStockQueueApi({ threshold: 10, limit: 50 }, { token: 'staff-token' })
      assert.equal(items.length, 1)
      assert.equal(items[0].sku, 'SKU-12')
    },
  )
})

test('customerCheckoutApi submits items and receives placed order', async () => {
  await withMockFetch(
    async (url, options) => {
      assert.equal(url, '/api/shop/checkout')
      assert.equal(options.method, 'POST')
      assert.equal(options.headers['Authorization'], 'Bearer customer-token')
      const body = JSON.parse(options.body)
      assert.deepEqual(body, {
        items: [{ productId: 1, sku: 'LAP-001', quantity: 2 }],
      })
      return jsonResponse({
        ok: true,
        order: {
          id: '101',
          orderNumber: 'ORD-2026-101',
          status: 'PENDING',
          customerName: 'customer',
          totalAmount: '150000.00',
        },
      }, 201)
    },
    async () => {
      const order = await customerCheckoutApi(
        { items: [{ productId: 1, sku: 'LAP-001', quantity: 2 }] },
        { token: 'customer-token' },
      )
      assert.equal(order.id, '101')
      assert.equal(order.status, 'PENDING')
      assert.equal(order.customerName, 'customer')
    },
  )
})

test('getCustomerOrdersApi retrieves customer-owned orders', async () => {
  await withMockFetch(
    async (url, options) => {
      assert.equal(url, '/api/shop/orders')
      assert.equal(options.headers['Authorization'], 'Bearer customer-token')
      return jsonResponse({
        ok: true,
        orders: [
          { id: '101', orderNumber: 'ORD-2026-101', status: 'PENDING', totalAmount: '150000.00' },
        ],
      })
    },
    async () => {
      const orders = await getCustomerOrdersApi({ token: 'customer-token' })
      assert.equal(orders.length, 1)
      assert.equal(orders[0].id, '101')
    },
  )
})

test('cancelCustomerOrderApi posts cancellation request for order', async () => {
  await withMockFetch(
    async (url, options) => {
      assert.equal(url, '/api/shop/orders/101/cancel')
      assert.equal(options.method, 'POST')
      assert.equal(options.headers['Authorization'], 'Bearer customer-token')
      return jsonResponse({
        ok: true,
        order: { id: '101', status: 'CANCELLED' },
      })
    },
    async () => {
      const order = await cancelCustomerOrderApi('101', { token: 'customer-token' })
      assert.equal(order.status, 'CANCELLED')
    },
  )
})

test('cart calculations correctly compute line totals and order totals', () => {
  const cart = [
    { product: { id: 1, unit_price: '500.00' }, quantity: 3 },
    { product: { id: 2, unit_price: '120.50' }, quantity: 2 },
  ]

  const lineTotals = cart.map((item) => Number(item.product.unit_price) * item.quantity)
  assert.equal(lineTotals[0], 1500.00)
  assert.equal(lineTotals[1], 241.00)

  const orderTotal = cart.reduce((sum, item) => sum + Number(item.product.unit_price) * item.quantity, 0)
  assert.equal(orderTotal, 1741.00)
})

test('isValidPrice strictly identifies positive valid prices and rejects zero or missing', () => {
  // Valid positive prices
  assert.equal(isValidPrice('100.00'), true)
  assert.equal(isValidPrice(100), true)
  assert.equal(isValidPrice('0.01'), true)
  assert.equal(isValidPrice(0.01), true)

  // Zero prices (historical dataset records or missing prices)
  assert.equal(isValidPrice(0), false)
  assert.equal(isValidPrice('0'), false)
  assert.equal(isValidPrice('0.00'), false)
  assert.equal(isValidPrice('0.000'), false)

  // Negative prices
  assert.equal(isValidPrice(-1), false)
  assert.equal(isValidPrice('-10.50'), false)

  // Null, undefined, empty, NaN
  assert.equal(isValidPrice(null), false)
  assert.equal(isValidPrice(undefined), false)
  assert.equal(isValidPrice(''), false)
  assert.equal(isValidPrice('abc'), false)
  assert.equal(isValidPrice(NaN), false)
})

test('formatPrice returns formatted INR for positive prices and Price unavailable for zero/invalid', () => {
  // Positive prices format with INR currency
  const formatted = formatPrice('1500.00')
  assert.match(formatted, /1,500/)

  // Zero, negative, or invalid prices return "Price unavailable"
  assert.equal(formatPrice(0), 'Price unavailable')
  assert.equal(formatPrice('0.00'), 'Price unavailable')
  assert.equal(formatPrice(null), 'Price unavailable')
  assert.equal(formatPrice(undefined), 'Price unavailable')
  assert.equal(formatPrice('-50.00'), 'Price unavailable')
  assert.equal(formatPrice('invalid'), 'Price unavailable')
})

test('cart calculations exclude invalid price items from subtotal', () => {
  const mixedCart = [
    { product: { id: 1, unit_price: '500.00' }, quantity: 2 },
    { product: { id: 2, unit_price: '0.00' }, quantity: 1 },
    { product: { id: 3, unit_price: null }, quantity: 3 },
  ]

  const validSubtotal = mixedCart.reduce((sum, item) => {
    if (!isValidPrice(item.product?.unit_price)) return sum
    return sum + Number(item.product.unit_price) * item.quantity
  }, 0)

  assert.equal(validSubtotal, 1000.00)
})

test('resolveCatalogPrice preserves positive DB prices and resolves presentation prices for 0.00 products', () => {
  // Preserves positive database prices
  assert.equal(resolveCatalogPrice({ id: 1, sku: '85123A', unit_price: '2.55' }), '2.55')
  assert.equal(resolveCatalogPrice({ id: 2, sku: 'LAP-001', unit_price: '75000.00' }), '75000.00')

  // Deterministically resolves realistic INR presentation prices for unconfigured (0.00) catalog items
  const price1 = resolveCatalogPrice({ id: 2, sku: '21849', name: 'DOORMAT UNION FLAG', unit_price: '0.00' })
  assert.ok(Number(price1) >= 149 && Number(price1) <= 899)
  // Stable and deterministic for the same SKU
  assert.equal(resolveCatalogPrice({ id: 2, sku: '21849', unit_price: '0.00' }), price1)

  // Rejects explicit test fixtures and genuinely invalid items
  assert.equal(resolveCatalogPrice({ id: 999, sku: 'ZERO-SKU', name: 'Zero Price Product', unit_price: '0.00' }), null)
  assert.equal(resolveCatalogPrice({ id: 998, sku: 'NULL-SKU', unit_price: null }), null)
  assert.equal(resolveCatalogPrice({ id: 997, sku: 'NEG-SKU', unit_price: '-10.00' }), null)
  assert.equal(resolveCatalogPrice(null), null)
})

import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { transformWithOxc } from 'vite'

async function loadDashboardView() {
  const jsxPath = new URL('../src/components/DashboardView.jsx', import.meta.url)
  const source = readFileSync(jsxPath, 'utf8')
  const { code } = await transformWithOxc(source, 'DashboardView.jsx', {
    lang: 'jsx',
    jsx: { runtime: 'automatic' },
  })

  const jsxRuntimeUrl = import.meta.resolve('react/jsx-runtime')
  const modUrl = `data:text/javascript;base64,${Buffer.from(
    code
      .replace(/import Icon from ['"]\.\/Icon\.jsx['"];?/, 'const Icon = () => null;')
      .replace(/import MetricCard from ['"]\.\/MetricCard\.jsx['"];?/, 'const MetricCard = () => null;')
      .replace(/import ProductFilters from ['"]\.\/ProductFilters\.jsx['"];?/, 'const ProductFilters = () => null;')
      .replace(/import ProductsTable from ['"]\.\/ProductsTable\.jsx['"];?/, 'const ProductsTable = () => null;')
      .replace(/import \{ LOW_STOCK_THRESHOLD \} from ['"]\.\.\/demo\/demo-data\.js['"];?/, 'const LOW_STOCK_THRESHOLD = 10;')
      .replace(/import \{ jsx as _jsx, jsxs as _jsxs \} from ['"]react\/jsx-runtime['"];?/, `const { jsx: _jsx, jsxs: _jsxs } = await import(${JSON.stringify(jsxRuntimeUrl)});`),
  ).toString('base64')}`

  const mod = await import(modUrl)
  return mod.default
}

test('DashboardView renders low-stock products safely with normal, null, empty, and missing names/SKUs', async () => {
  const DashboardView = await loadDashboardView()

  const html = renderToStaticMarkup(
    React.createElement(DashboardView, {
      role: 'owner',
      data: {
        products: [],
        lowStockItems: [
          { id: 1, sku: '85123A', name: 'White Hanging Heart', category: 'Gifts', on_hand: 5, reserved: 0, available: 5 },
          { id: 2, sku: '21777', name: null, category: null, on_hand: 0, reserved: 0, available: 0 },
          { id: 3, sku: '22000', name: '', category: 'General', on_hand: 2, reserved: 1, available: 1 },
          { id: 4, sku: '', name: null, category: null, on_hand: 0, reserved: 0, available: 0 },
        ],
        orders: [],
        movements: [],
        totals: { products: 4072, onHand: 170741, reserved: 0, available: 170741 },
        onNavigate: () => {},
      },
    }),
  )

  assert.match(html, /class="product-avatar">W</)
  assert.match(html, /<strong>White Hanging Heart<\/strong>/)
  assert.match(html, /class="product-avatar">2</)
  assert.match(html, /<strong>21777<\/strong>/)
  assert.match(html, /<strong>22000<\/strong>/)
  assert.match(html, /class="product-avatar">\?</)
  assert.match(html, /<strong>Unnamed product<\/strong>/)
  assert.match(html, /Simulated Opening Stock:/)
})

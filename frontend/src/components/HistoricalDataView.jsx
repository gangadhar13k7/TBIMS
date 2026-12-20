import { useEffect, useState } from 'react'
import Icon from './Icon.jsx'
import {
  getHistoricalCustomerDetailApi,
  getHistoricalInvoiceDetailApi,
  getHistoricalProductDetailApi,
  getHistoricalSummaryApi,
  listHistoricalCustomersApi,
  listHistoricalInvoicesApi,
  listHistoricalProductsApi,
} from '../services/historical-api.js'

function formatCurrency(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return '—'
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(num)
}

function formatDate(value) {
  if (!value) return '—'
  return new Date(value).toLocaleString('en-IN', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export default function HistoricalDataView({ token, isLiveMode = false }) {
  const [activeTab, setActiveTab] = useState('invoices')
  const [summary, setSummary] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [retryKey, setRetryKey] = useState(0)

  const [invoiceSearch, setInvoiceSearch] = useState('')
  const [customerFilter, setCustomerFilter] = useState('')
  const [cancellationFilter, setCancellationFilter] = useState('all')
  const [invoicePage, setInvoicePage] = useState(1)
  const [invoicesData, setInvoicesData] = useState({ invoices: [], pagination: { page: 1, totalPages: 1, total: 0 } })
  const [selectedInvoice, setSelectedInvoice] = useState(null)

  const [customerQuery, setCustomerQuery] = useState('')
  const [customerPage, setCustomerPage] = useState(1)
  const [customersData, setCustomersData] = useState({ customers: [], pagination: { page: 1, totalPages: 1, total: 0 } })
  const [selectedCustomer, setSelectedCustomer] = useState(null)

  const [productQuery, setProductQuery] = useState('')
  const [productPage, setProductPage] = useState(1)
  const [productsData, setProductsData] = useState({ products: [], pagination: { page: 1, totalPages: 1, total: 0 } })
  const [selectedProduct, setSelectedProduct] = useState(null)

  useEffect(() => {
    if (!isLiveMode || !token) return
    const controller = new AbortController()
    getHistoricalSummaryApi(token, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setSummary(data)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [isLiveMode, token, retryKey])

  useEffect(() => {
    if (!isLiveMode || !token || activeTab !== 'invoices') return
    const controller = new AbortController()
    Promise.resolve()
      .then(() => {
        if (controller.signal.aborted) return null
        setLoading(true)
        setError(null)
        return listHistoricalInvoicesApi(token, {
          page: invoicePage,
          limit: 25,
          invoiceNo: invoiceSearch.trim(),
          customerId: customerFilter.trim(),
          cancellation: cancellationFilter,
          signal: controller.signal,
        })
      })
      .then((data) => {
        if (!controller.signal.aborted && data) setInvoicesData(data)
      })
      .catch((err) => {
        if (!controller.signal.aborted && err?.name !== 'AbortError') setError(err.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => {
      controller.abort()
    }
  }, [isLiveMode, token, activeTab, invoicePage, invoiceSearch, customerFilter, cancellationFilter, retryKey])

  useEffect(() => {
    if (!isLiveMode || !token || activeTab !== 'customers') return
    const controller = new AbortController()
    Promise.resolve()
      .then(() => {
        if (controller.signal.aborted) return null
        setLoading(true)
        setError(null)
        return listHistoricalCustomersApi(token, { page: customerPage, limit: 25, query: customerQuery.trim(), signal: controller.signal })
      })
      .then((data) => {
        if (!controller.signal.aborted && data) setCustomersData(data)
      })
      .catch((err) => {
        if (!controller.signal.aborted && err?.name !== 'AbortError') setError(err.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => {
      controller.abort()
    }
  }, [isLiveMode, token, activeTab, customerPage, customerQuery, retryKey])

  useEffect(() => {
    if (!isLiveMode || !token || activeTab !== 'products') return
    const controller = new AbortController()
    Promise.resolve()
      .then(() => {
        if (controller.signal.aborted) return null
        setLoading(true)
        setError(null)
        return listHistoricalProductsApi(token, { page: productPage, limit: 25, query: productQuery.trim(), signal: controller.signal })
      })
      .then((data) => {
        if (!controller.signal.aborted && data) setProductsData(data)
      })
      .catch((err) => {
        if (!controller.signal.aborted && err?.name !== 'AbortError') setError(err.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => {
      controller.abort()
    }
  }, [isLiveMode, token, activeTab, productPage, productQuery, retryKey])

  if (!isLiveMode) {
    return (
      <div className="table-state">
        <Icon name="database" size={21} />
        <strong>Historical dataset requires Live PostgreSQL mode</strong>
        <span>Sign in with a live backend connection to browse the 541,909 UCI historical invoice records.</span>
      </div>
    )
  }

  return (
    <div className="history-view">
      <div className="demo-banner demo-banner--live" role="status">
        <Icon name="database" size={18} />
        <div>
          <strong>UCI HISTORICAL SALES ARCHIVE — READ-ONLY NEON RECORDS</strong>
          <span className="demo-banner__detail">
            Separate from live warehouse inventory and live orders. Preserves all cancellations, negative quantities, duplicate lines, and NULL customer references.
          </span>
        </div>
      </div>

      {summary && (
        <section className="metrics-grid">
          <article className="metric-card">
            <span className="metric-card__label">Historical Invoices</span>
            <div className="metric-card__value-row"><strong>{summary.totalInvoices?.toLocaleString('en-IN')}</strong></div>
            <span className="metric-card__detail">{summary.cancellationInvoices?.toLocaleString('en-IN')} cancellations · {summary.nullCustomerInvoices?.toLocaleString('en-IN')} guest/NULL</span>
          </article>
          <article className="metric-card">
            <span className="metric-card__label">Historical Line Items</span>
            <div className="metric-card__value-row"><strong>{summary.totalInvoiceItems?.toLocaleString('en-IN')}</strong></div>
            <span className="metric-card__detail">{summary.negativeQuantityItems?.toLocaleString('en-IN')} negative-qty rows</span>
          </article>
          <article className="metric-card">
            <span className="metric-card__label">Historical Customers</span>
            <div className="metric-card__value-row"><strong>{summary.totalCustomers?.toLocaleString('en-IN')}</strong></div>
            <span className="metric-card__detail">{summary.totalProducts?.toLocaleString('en-IN')} historical StockCodes</span>
          </article>
          <article className="metric-card">
            <span className="metric-card__label">Net Historical Sales</span>
            <div className="metric-card__value-row"><strong>{formatCurrency(summary.netHistoricalSales)}</strong></div>
            <span className="metric-card__detail">Gross {formatCurrency(summary.grossSalesAmount)}</span>
          </article>
        </section>
      )}

      <div className="view-header-bar">
        <div className="tab-buttons">
          <button type="button" className={`tab-button ${activeTab === 'invoices' ? 'tab-button--active' : ''}`} onClick={() => { setActiveTab('invoices'); setSelectedInvoice(null) }}>
            Invoices
          </button>
          <button type="button" className={`tab-button ${activeTab === 'customers' ? 'tab-button--active' : ''}`} onClick={() => { setActiveTab('customers'); setSelectedCustomer(null) }}>
            Customers
          </button>
          <button type="button" className={`tab-button ${activeTab === 'products' ? 'tab-button--active' : ''}`} onClick={() => { setActiveTab('products'); setSelectedProduct(null) }}>
            Historical Products
          </button>
        </div>
      </div>

      {error && (
        <div className="table-state table-state--error" role="alert">
          <strong>Error</strong>
          <span>{error}</span>
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => setRetryKey((k) => k + 1)}>
            Retry
          </button>
        </div>
      )}

      {activeTab === 'invoices' && (
        <section className="panel-card">
          <div className="filter-group" style={{ marginBottom: '1rem', display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            <input
              type="search"
              className="text-input"
              placeholder="Search Invoice No (e.g. 536365 or C536379)"
              value={invoiceSearch}
              onChange={(e) => { setInvoiceSearch(e.target.value); setInvoicePage(1) }}
            />
            <input
              type="search"
              className="text-input"
              placeholder="Customer ID (or NULL)"
              value={customerFilter}
              onChange={(e) => { setCustomerFilter(e.target.value); setInvoicePage(1) }}
            />
            <select
              className="select-input select-input--compact"
              value={cancellationFilter}
              onChange={(e) => { setCancellationFilter(e.target.value); setInvoicePage(1) }}
            >
              <option value="all">All Invoices</option>
              <option value="only">Cancellations Only (C*)</option>
              <option value="exclude">Non-Cancellations Only</option>
            </select>
          </div>

          {selectedInvoice ? (
            <div>
              <button type="button" className="button button--secondary" onClick={() => setSelectedInvoice(null)} style={{ marginBottom: '1rem' }}>
                Back to Invoices
              </button>
              <h3>
                Invoice {selectedInvoice.invoiceNo}{' '}
                {selectedInvoice.isCancellation && <span className="status-badge status-badge--cancelled">CANCELLATION</span>}
              </h3>
              <p>
                Date: {formatDate(selectedInvoice.invoiceDate)} · Customer: {selectedInvoice.customerId || 'NULL (Unassigned)'} · Country: {selectedInvoice.country || '—'} · Total Qty: {selectedInvoice.totalQuantity} · Invoice Total: {formatCurrency(selectedInvoice.invoiceTotal)}
              </p>
              <div className="table-scroll">
                <table className="products-table">
                  <thead>
                    <tr>
                      <th>Item ID</th>
                      <th>StockCode</th>
                      <th>Description</th>
                      <th className="numeric">Quantity</th>
                      <th className="numeric">Unit Price</th>
                      <th className="numeric">Line Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedInvoice.items.map((item) => (
                      <tr key={item.historicalItemId}>
                        <td>{item.historicalItemId}</td>
                        <td><code>{item.stockCode}</code></td>
                        <td>{item.description || '—'}</td>
                        <td className={`numeric ${item.quantity < 0 ? 'qty-negative' : ''}`}>{item.quantity}</td>
                        <td className="numeric">{formatCurrency(item.unitPrice)}</td>
                        <td className={`numeric ${Number(item.lineTotal) < 0 ? 'qty-negative' : ''}`}>{formatCurrency(item.lineTotal)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <>
              <div className="table-scroll">
                <table className="products-table">
                  <thead>
                    <tr>
                      <th>Invoice No</th>
                      <th>Date</th>
                      <th>Customer ID</th>
                      <th>Country</th>
                      <th className="numeric">Items</th>
                      <th className="numeric">Total Qty</th>
                      <th className="numeric">Invoice Total</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading ? (
                      <tr><td colSpan={8}>Loading historical invoices...</td></tr>
                    ) : invoicesData.invoices.map((inv) => (
                      <tr key={inv.invoiceNo}>
                        <td>
                          <code>{inv.invoiceNo}</code>{' '}
                          {inv.isCancellation && <span className="status-badge status-badge--cancelled">C</span>}
                        </td>
                        <td>{formatDate(inv.invoiceDate)}</td>
                        <td>{inv.customerId || <em>NULL</em>}</td>
                        <td>{inv.country || '—'}</td>
                        <td className="numeric">{inv.itemCount}</td>
                        <td className={`numeric ${inv.totalQuantity < 0 ? 'qty-negative' : ''}`}>{inv.totalQuantity}</td>
                        <td className={`numeric ${Number(inv.invoiceTotal) < 0 ? 'qty-negative' : ''}`}>{formatCurrency(inv.invoiceTotal)}</td>
                        <td>
                          <button
                            type="button"
                            className="button button--secondary"
                            onClick={() => getHistoricalInvoiceDetailApi(token, inv.invoiceNo).then(setSelectedInvoice).catch((e) => setError(e.message))}
                          >
                            View Items
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="pagination-bar" style={{ marginTop: '0.75rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>Page {invoicesData.pagination.page} of {invoicesData.pagination.totalPages} ({invoicesData.pagination.total.toLocaleString('en-IN')} invoices)</span>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button type="button" className="button button--secondary" disabled={invoicePage <= 1} onClick={() => setInvoicePage((p) => Math.max(1, p - 1))}>Previous</button>
                  <button type="button" className="button button--secondary" disabled={invoicePage >= invoicesData.pagination.totalPages} onClick={() => setInvoicePage((p) => p + 1)}>Next</button>
                </div>
              </div>
            </>
          )}
        </section>
      )}

      {activeTab === 'customers' && (
        <section className="panel-card">
          <div className="filter-group" style={{ marginBottom: '1rem' }}>
            <input
              type="search"
              className="text-input"
              placeholder="Search Customer ID or Country"
              value={customerQuery}
              onChange={(e) => { setCustomerQuery(e.target.value); setCustomerPage(1) }}
            />
          </div>
          {selectedCustomer ? (
            <div>
              <button type="button" className="button button--secondary" onClick={() => setSelectedCustomer(null)} style={{ marginBottom: '1rem' }}>
                Back to Customers
              </button>
              <h3>Customer {selectedCustomer.customerId} ({selectedCustomer.country || '—'})</h3>
              <div className="table-scroll">
                <table className="products-table">
                  <thead>
                    <tr>
                      <th>Invoice No</th>
                      <th>Date</th>
                      <th className="numeric">Items</th>
                      <th className="numeric">Total Qty</th>
                      <th className="numeric">Invoice Total</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedCustomer.invoices.map((inv) => (
                      <tr key={inv.invoiceNo}>
                        <td><code>{inv.invoiceNo}</code></td>
                        <td>{formatDate(inv.invoiceDate)}</td>
                        <td className="numeric">{inv.itemCount}</td>
                        <td className="numeric">{inv.totalQuantity}</td>
                        <td className="numeric">{formatCurrency(inv.invoiceTotal)}</td>
                        <td>
                          <button
                            type="button"
                            className="button button--secondary"
                            onClick={() => { setActiveTab('invoices'); getHistoricalInvoiceDetailApi(token, inv.invoiceNo).then(setSelectedInvoice) }}
                          >
                            View Invoice
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <>
              <div className="table-scroll">
                <table className="products-table">
                  <thead>
                    <tr>
                      <th>Customer ID</th>
                      <th>Country</th>
                      <th className="numeric">Historical Invoices</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading ? (
                      <tr><td colSpan={4}>Loading customers...</td></tr>
                    ) : customersData.customers.map((c) => (
                      <tr key={c.customerId}>
                        <td><code>{c.customerId}</code></td>
                        <td>{c.country || '—'}</td>
                        <td className="numeric">{c.invoiceCount}</td>
                        <td>
                          <button
                            type="button"
                            className="button button--secondary"
                            onClick={() => getHistoricalCustomerDetailApi(token, c.customerId).then(setSelectedCustomer).catch((e) => setError(e.message))}
                          >
                            View Invoices
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="pagination-bar" style={{ marginTop: '0.75rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>Page {customersData.pagination.page} of {customersData.pagination.totalPages} ({customersData.pagination.total.toLocaleString('en-IN')} customers)</span>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button type="button" className="button button--secondary" disabled={customerPage <= 1} onClick={() => setCustomerPage((p) => Math.max(1, p - 1))}>Previous</button>
                  <button type="button" className="button button--secondary" disabled={customerPage >= customersData.pagination.totalPages} onClick={() => setCustomerPage((p) => p + 1)}>Next</button>
                </div>
              </div>
            </>
          )}
        </section>
      )}

      {activeTab === 'products' && (
        <section className="panel-card">
          <div className="filter-group" style={{ marginBottom: '1rem' }}>
            <input
              type="search"
              className="text-input"
              placeholder="Search StockCode or Description"
              value={productQuery}
              onChange={(e) => { setProductQuery(e.target.value); setProductPage(1) }}
            />
          </div>
          {selectedProduct ? (
            <div>
              <button type="button" className="button button--secondary" onClick={() => setSelectedProduct(null)} style={{ marginBottom: '1rem' }}>
                Back to Historical Products
              </button>
              <h3>{selectedProduct.stockCode} — {selectedProduct.description || '—'}</h3>
              <p>Lines: {selectedProduct.lineCount} · Net Historical Qty: {selectedProduct.netQuantity} · Net Revenue: {formatCurrency(selectedProduct.netRevenue)}</p>
              <div className="table-scroll">
                <table className="products-table">
                  <thead>
                    <tr>
                      <th>Invoice No</th>
                      <th>Date</th>
                      <th>Customer ID</th>
                      <th className="numeric">Qty</th>
                      <th className="numeric">Unit Price</th>
                      <th className="numeric">Line Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedProduct.items.map((item) => (
                      <tr key={item.historicalItemId}>
                        <td><code>{item.invoiceNo}</code></td>
                        <td>{formatDate(item.invoiceDate)}</td>
                        <td>{item.customerId || <em>NULL</em>}</td>
                        <td className="numeric">{item.quantity}</td>
                        <td className="numeric">{formatCurrency(item.unitPrice)}</td>
                        <td className="numeric">{formatCurrency(item.lineTotal)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <>
              <div className="table-scroll">
                <table className="products-table">
                  <thead>
                    <tr>
                      <th>StockCode</th>
                      <th>Description</th>
                      <th className="numeric">Line Count</th>
                      <th className="numeric">Net Units Sold</th>
                      <th className="numeric">Net Revenue</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading ? (
                      <tr><td colSpan={6}>Loading historical products...</td></tr>
                    ) : productsData.products.map((p) => (
                      <tr key={p.stockCode}>
                        <td><code>{p.stockCode}</code></td>
                        <td>{p.description || '—'}</td>
                        <td className="numeric">{p.lineCount}</td>
                        <td className="numeric">{p.netQuantity}</td>
                        <td className="numeric">{formatCurrency(p.netRevenue)}</td>
                        <td>
                          <button
                            type="button"
                            className="button button--secondary"
                            onClick={() => getHistoricalProductDetailApi(token, p.stockCode).then(setSelectedProduct).catch((e) => setError(e.message))}
                          >
                            View History
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="pagination-bar" style={{ marginTop: '0.75rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>Page {productsData.pagination.page} of {productsData.pagination.totalPages} ({productsData.pagination.total.toLocaleString('en-IN')} products)</span>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button type="button" className="button button--secondary" disabled={productPage <= 1} onClick={() => setProductPage((p) => Math.max(1, p - 1))}>Previous</button>
                  <button type="button" className="button button--secondary" disabled={productPage >= productsData.pagination.totalPages} onClick={() => setProductPage((p) => p + 1)}>Next</button>
                </div>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  )
}

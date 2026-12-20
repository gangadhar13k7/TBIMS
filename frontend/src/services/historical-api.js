import { ApiError } from './products-api.js'

let rawBase = (import.meta.env?.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '')
if (rawBase && !rawBase.includes('.') && !rawBase.startsWith('localhost')) {
  rawBase = `${rawBase}.onrender.com`
}
const API_BASE_URL = rawBase && !rawBase.startsWith('http://') && !rawBase.startsWith('https://')
  ? `https://${rawBase}`
  : rawBase

async function request(path, { token } = {}) {
  let response
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    })
  } catch {
    throw new ApiError('Could not reach the TBIMS API backend.', { code: 'NETWORK_ERROR' })
  }

  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }

  if (!response.ok) {
    throw new ApiError(
      payload?.error?.message || `API request failed with status ${response.status}.`,
      { status: response.status, code: payload?.error?.code }
    )
  }
  return payload
}

export function getHistoricalSummaryApi(token) {
  return request('/api/historical/summary', { token }).then((res) => res.summary)
}

export function listHistoricalInvoicesApi(token, { page = 1, limit = 25, invoiceNo = '', customerId = '', cancellation = 'all' } = {}) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit), cancellation })
  if (invoiceNo) params.set('invoiceNo', invoiceNo)
  if (customerId) params.set('customerId', customerId)
  return request(`/api/historical/invoices?${params.toString()}`, { token })
}

export function getHistoricalInvoiceDetailApi(token, invoiceNo) {
  return request(`/api/historical/invoices/${encodeURIComponent(invoiceNo)}`, { token }).then((res) => res.invoice)
}

export function listHistoricalCustomersApi(token, { page = 1, limit = 25, query = '' } = {}) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (query) params.set('query', query)
  return request(`/api/historical/customers?${params.toString()}`, { token })
}

export function getHistoricalCustomerDetailApi(token, customerId, { page = 1, limit = 25 } = {}) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) })
  return request(`/api/historical/customers/${encodeURIComponent(customerId)}?${params.toString()}`, { token }).then((res) => res.customer)
}

export function listHistoricalProductsApi(token, { page = 1, limit = 25, query = '' } = {}) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (query) params.set('query', query)
  return request(`/api/historical/products?${params.toString()}`, { token })
}

export function getHistoricalProductDetailApi(token, stockCode, { page = 1, limit = 25 } = {}) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) })
  return request(`/api/historical/products/${encodeURIComponent(stockCode)}?${params.toString()}`, { token }).then((res) => res.product)
}

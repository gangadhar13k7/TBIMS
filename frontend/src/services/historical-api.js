import { ApiError } from './products-api.js'

let rawBase = (import.meta.env?.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '')
if (rawBase && !rawBase.includes('.') && !rawBase.startsWith('localhost')) {
  rawBase = `${rawBase}.onrender.com`
}
const API_BASE_URL = rawBase && !rawBase.startsWith('http://') && !rawBase.startsWith('https://')
  ? `https://${rawBase}`
  : rawBase

const TRANSIENT_STATUS_CODES = new Set([502, 503, 504])

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The operation was aborted.', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      reject(new DOMException('The operation was aborted.', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function request(path, { token, signal, retries = 1 } = {}) {
  let response
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      signal,
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    })
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) {
      throw err
    }
    if (retries > 0) {
      await wait(350, signal)
      return request(path, { token, signal, retries: retries - 1 })
    }
    throw new ApiError('Could not reach the TBIMS API backend.', { code: 'NETWORK_ERROR' })
  }

  if (TRANSIENT_STATUS_CODES.has(response.status) && retries > 0) {
    await wait(350, signal)
    return request(path, { token, signal, retries: retries - 1 })
  }

  let payload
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

export function getHistoricalSummaryApi(token, { signal } = {}) {
  return request('/api/historical/summary', { token, signal }).then((res) => res.summary)
}

export function listHistoricalInvoicesApi(token, { page = 1, limit = 25, invoiceNo = '', customerId = '', cancellation = 'all', signal } = {}) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit), cancellation })
  if (invoiceNo) params.set('invoiceNo', invoiceNo)
  if (customerId) params.set('customerId', customerId)
  return request(`/api/historical/invoices?${params.toString()}`, { token, signal })
}

export function getHistoricalInvoiceDetailApi(token, invoiceNo, { signal } = {}) {
  return request(`/api/historical/invoices/${encodeURIComponent(invoiceNo)}`, { token, signal }).then((res) => res.invoice)
}

export function listHistoricalCustomersApi(token, { page = 1, limit = 25, query = '', signal } = {}) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (query) params.set('query', query)
  return request(`/api/historical/customers?${params.toString()}`, { token, signal })
}

export function getHistoricalCustomerDetailApi(token, customerId, { page = 1, limit = 25, signal } = {}) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) })
  return request(`/api/historical/customers/${encodeURIComponent(customerId)}?${params.toString()}`, { token, signal }).then((res) => res.customer)
}

export function listHistoricalProductsApi(token, { page = 1, limit = 25, query = '', signal } = {}) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (query) params.set('query', query)
  return request(`/api/historical/products?${params.toString()}`, { token, signal })
}

export function getHistoricalProductDetailApi(token, stockCode, { page = 1, limit = 25, signal } = {}) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) })
  return request(`/api/historical/products/${encodeURIComponent(stockCode)}?${params.toString()}`, { token, signal }).then((res) => res.product)
}

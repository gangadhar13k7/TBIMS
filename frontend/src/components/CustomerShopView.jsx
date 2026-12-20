import { useState, useMemo, useEffect, useRef } from 'react'
import Icon from './Icon.jsx'
import { isValidPrice, formatPrice } from '../services/pricing.js'

export { isValidPrice, formatPrice }

function CustomerShopView({
  products = [],
  loading = false,
  error = null,
  cart = [],
  onAddToCart,
  onNavigate,
  onSearchProducts = null,
  catalogPage = 1,
  hasMoreProducts = false,
}) {
  const [searchTerm, setSearchTerm] = useState('')
  const [inStockOnly, setInStockOnly] = useState(false)
  const [sortBy, setSortBy] = useState('default')
  const [selectedProduct, setSelectedProduct] = useState(null)
  const [itemQuantities, setItemQuantities] = useState({})
  const [addedNotice, setAddedNotice] = useState(null)
  const didMountRef = useRef(false)

  useEffect(() => {
    if (typeof onSearchProducts !== 'function') return
    if (!didMountRef.current) {
      didMountRef.current = true
      return
    }
    const timer = setTimeout(() => {
      onSearchProducts({ query: searchTerm, inStock: inStockOnly, page: 1 })
    }, 250)
    return () => clearTimeout(timer)
  }, [searchTerm, inStockOnly, onSearchProducts])

  // Filter and sort products
  const filteredProducts = useMemo(() => {
    let result = products.filter((p) => {
      // Stock filter
      if (inStockOnly && !(Number(p.available) > 0)) {
        return false
      }

      // Search filter
      const term = searchTerm.trim().toLowerCase()
      if (!term) return true

      const nameMatch = p.name ? p.name.toLowerCase().includes(term) : false
      const skuMatch = p.sku ? p.sku.toLowerCase().includes(term) : false
      return nameMatch || skuMatch
    })

    // Sorting
    if (sortBy === 'name-asc') {
      result = [...result].sort((a, b) => (a.name || '').localeCompare(b.name || ''))
    } else if (sortBy === 'name-desc') {
      result = [...result].sort((a, b) => (b.name || '').localeCompare(a.name || ''))
    } else if (sortBy === 'price-asc') {
      result = [...result].sort((a, b) => {
        const pA = isValidPrice(a.unit_price) ? Number(a.unit_price) : Infinity
        const pB = isValidPrice(b.unit_price) ? Number(b.unit_price) : Infinity
        return pA - pB
      })
    } else if (sortBy === 'price-desc') {
      result = [...result].sort((a, b) => {
        const pA = isValidPrice(a.unit_price) ? Number(a.unit_price) : -1
        const pB = isValidPrice(b.unit_price) ? Number(b.unit_price) : -1
        return pB - pA
      })
    } else if (sortBy === 'stock-desc') {
      result = [...result].sort((a, b) => (Number(b.available) || 0) - (Number(a.available) || 0))
    }

    return result
  }, [products, searchTerm, inStockOnly, sortBy])

  const getQuantity = (id) => itemQuantities[id] || 1

  const handleQuantityChange = (id, val, max) => {
    const parsed = parseInt(val, 10)
    if (isNaN(parsed) || parsed < 1) {
      setItemQuantities((prev) => ({ ...prev, [id]: 1 }))
    } else if (max && parsed > max) {
      setItemQuantities((prev) => ({ ...prev, [id]: max }))
    } else {
      setItemQuantities((prev) => ({ ...prev, [id]: parsed }))
    }
  }

  const handleAdd = (product) => {
    if (!isValidPrice(product.unit_price)) {
      return
    }
    const qty = getQuantity(product.id)
    onAddToCart(product, qty)
    setAddedNotice(`Added ${qty}x "${product.name}" to cart.`)
    setTimeout(() => setAddedNotice(null), 3500)
  }

  const handleClearFilters = () => {
    setSearchTerm('')
    setInStockOnly(false)
    setSortBy('default')
  }

  const totalCartCount = cart.reduce((sum, item) => sum + item.quantity, 0)

  return (
    <div className="customer-shop-view">
      {/* Retail Store Header */}
      <div className="customer-hero-card">
        <div>
          <h2>Online Retail Store</h2>
          <p>Browse our catalog of authentic merchandise, check stock, and place orders directly.</p>
        </div>
        <button
          type="button"
          className="button button--primary cart-shortcut-btn"
          onClick={() => onNavigate('cart')}
          aria-label={`View shopping cart with ${totalCartCount} items`}
        >
          <Icon name="cart" size={18} />
          <span>Shopping Cart ({totalCartCount})</span>
        </button>
      </div>

      {/* Cart Feedback Notification */}
      {addedNotice && (
        <div className="notice notice--success" role="status" style={{ marginTop: '16px' }}>
          <Icon name="check" size={18} />
          <span>{addedNotice}</span>
          <button
            type="button"
            className="link-button"
            onClick={() => onNavigate('cart')}
            style={{ marginLeft: '12px', fontWeight: 600 }}
          >
            View Cart &rarr;
          </button>
        </div>
      )}

      {/* Search & Filter Toolbar */}
      <div className="shop-toolbar">
        <div className="shop-search-bar">
          <div className="search-field">
            <Icon name="search" size={18} />
            <input
              type="text"
              placeholder="Search products by title or SKU..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              aria-label="Search products"
            />
            {searchTerm && (
              <button
                type="button"
                className="icon-button"
                onClick={() => setSearchTerm('')}
                aria-label="Clear search text"
              >
                <Icon name="close" size={16} />
              </button>
            )}
          </div>
        </div>

        <div className="shop-controls-bar">
          <div className="shop-results-count">
            Showing <strong>{filteredProducts.length}</strong> of <strong>{products.length}</strong> products
            {(searchTerm || inStockOnly) && (
              <button
                type="button"
                className="link-button reset-filter-btn"
                onClick={handleClearFilters}
              >
                Reset filters
              </button>
            )}
          </div>

          <div className="shop-filter-controls">
            <label className="checkbox-filter-label">
              <input
                type="checkbox"
                checked={inStockOnly}
                onChange={(e) => setInStockOnly(e.target.checked)}
              />
              <span>In stock only</span>
            </label>

            <div className="sort-control">
              <label htmlFor="shop-sort-select">Sort by:</label>
              <select
                id="shop-sort-select"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                className="shop-sort-select"
              >
                <option value="default">Default</option>
                <option value="name-asc">Name: A to Z</option>
                <option value="name-desc">Name: Z to A</option>
                <option value="price-asc">Price: Low to High</option>
                <option value="price-desc">Price: High to Low</option>
                <option value="stock-desc">Stock: High to Low</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      {/* Catalog Grid or Empty / Loading State */}
      {loading ? (
        <div className="table-state" style={{ marginTop: '30px' }}>
          <span className="spinner" />
          <strong>Loading store catalogue...</strong>
        </div>
      ) : error ? (
        <div className="table-state table-state--error" style={{ marginTop: '30px' }}>
          <Icon name="alert" size={24} />
          <strong>Failed to load store catalogue</strong>
          <span>{error.message || 'Please check backend connection.'}</span>
        </div>
      ) : filteredProducts.length === 0 ? (
        <div className="empty-state-notice" style={{ marginTop: '30px' }}>
          <Icon name="box" size={32} />
          <h3 style={{ margin: '12px 0 6px', fontSize: '17px', color: 'var(--text-primary, #0f172a)' }}>
            No products found
          </h3>
          <span>
            {searchTerm
              ? `No merchandise matched "${searchTerm}". Try checking for spelling or clear search filters.`
              : 'No items match the currently selected filter options.'}
          </span>
          <button
            type="button"
            className="button button--secondary"
            onClick={handleClearFilters}
            style={{ marginTop: '16px' }}
          >
            Clear Search &amp; Filters
          </button>
        </div>
      ) : (
        <div className="shop-grid">
          {filteredProducts.map((p) => {
            const isAvailable = Number(p.available) > 0
            const hasValidPrice = isValidPrice(p.unit_price)
            const currentQty = getQuantity(p.id)

            return (
              <div
                key={p.id}
                className={`shop-product-card ${!isAvailable ? 'card-out-of-stock' : ''}`}
              >
                <div className="card-header-row">
                  <span className="product-sku-pill" title={`SKU: ${p.sku}`}>
                    {p.sku}
                  </span>
                  <span
                    className={`status-badge ${
                      isAvailable ? 'status-badge--confirmed' : 'status-badge--cancelled'
                    }`}
                  >
                    {isAvailable ? `${p.available} in stock` : 'Out of Stock'}
                  </span>
                </div>

                <h3 className="card-product-title" title={p.name}>
                  {p.name}
                </h3>

                <div className="card-price-row">
                  {hasValidPrice ? (
                    <span className="price-tag">{formatPrice(p.unit_price)}</span>
                  ) : (
                    <span
                      className="price-tag price-tag--unavailable"
                      title="Pricing is unavailable for this item. Add to Cart is disabled."
                    >
                      Price unavailable
                    </span>
                  )}
                </div>

                <div className="card-actions-row">
                  {isAvailable && hasValidPrice ? (
                    <>
                      <div className="qty-stepper" aria-label="Select quantity">
                        <button
                          type="button"
                          className="stepper-btn"
                          disabled={currentQty <= 1}
                          onClick={() => handleQuantityChange(p.id, currentQty - 1, p.available)}
                          aria-label="Decrease quantity"
                        >
                          &minus;
                        </button>
                        <input
                          type="number"
                          min="1"
                          max={p.available}
                          value={currentQty}
                          onChange={(e) => handleQuantityChange(p.id, e.target.value, p.available)}
                          className="stepper-input"
                          aria-label="Item quantity"
                        />
                        <button
                          type="button"
                          className="stepper-btn"
                          disabled={currentQty >= p.available}
                          onClick={() => handleQuantityChange(p.id, currentQty + 1, p.available)}
                          aria-label="Increase quantity"
                        >
                          +
                        </button>
                      </div>

                      <button
                        type="button"
                        className="button button--primary button--compact"
                        onClick={() => handleAdd(p)}
                      >
                        <Icon name="cart" size={16} /> Add to Cart
                      </button>
                    </>
                  ) : isAvailable && !hasValidPrice ? (
                    <button
                      type="button"
                      className="button button--secondary button--compact"
                      disabled
                      title="This product cannot be purchased because its price is unavailable."
                    >
                      Price Unavailable
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="button button--secondary button--compact"
                      disabled
                    >
                      Out of Stock
                    </button>
                  )}

                  <button
                    type="button"
                    className="button button--secondary button--compact"
                    onClick={() => setSelectedProduct(p)}
                    title="View Product Details"
                  >
                    Details
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {typeof onSearchProducts === 'function' && (catalogPage > 1 || hasMoreProducts) && !loading && !error && (
        <div className="shop-pagination" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '12px', marginTop: '20px' }}>
          <button
            type="button"
            className="button button--secondary button--compact"
            disabled={catalogPage <= 1}
            onClick={() => onSearchProducts({ query: searchTerm, inStock: inStockOnly, page: catalogPage - 1 })}
          >
            Previous Page
          </button>
          <span className="muted-text" style={{ fontSize: '0.9rem' }}>Page {catalogPage}</span>
          <button
            type="button"
            className="button button--secondary button--compact"
            disabled={!hasMoreProducts}
            onClick={() => onSearchProducts({ query: searchTerm, inStock: inStockOnly, page: catalogPage + 1 })}
          >
            Next Page
          </button>
        </div>
      )}

      {/* Product Detail Modal */}
      {selectedProduct && (
        <div className="modal-backdrop" onClick={() => setSelectedProduct(null)}>
          <div className="modal-dialog modal-dialog--sm" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Product Details</h2>
              <button
                type="button"
                className="icon-button"
                onClick={() => setSelectedProduct(null)}
                aria-label="Close dialog"
              >
                <Icon name="close" size={18} />
              </button>
            </div>
            <div className="modal-body">
              <div style={{ marginBottom: '14px' }}>
                <span className="product-sku-pill">{selectedProduct.sku}</span>
                <h3 style={{ margin: '8px 0 6px', fontSize: '18px', color: 'var(--text-primary, #0f172a)' }}>
                  {selectedProduct.name}
                </h3>
                {isValidPrice(selectedProduct.unit_price) ? (
                  <p style={{ fontSize: '20px', fontWeight: 700, color: 'var(--brand-primary, #2563eb)', margin: 0 }}>
                    {formatPrice(selectedProduct.unit_price)}
                  </p>
                ) : (
                  <div className="notice notice--warning" style={{ marginTop: '8px' }}>
                    <Icon name="alert" size={16} />
                    <span>Price unavailable for this product. Online orders are disabled.</span>
                  </div>
                )}
              </div>

              <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '8px', fontSize: '13px', border: '1px solid #e2e8f0' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                  <span className="muted-text">Availability:</span>
                  <strong>
                    {Number(selectedProduct.available) > 0
                      ? `${selectedProduct.available} units available in warehouse`
                      : 'Out of Stock'}
                  </strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span className="muted-text">Standard Fulfillment:</span>
                  <span>1–3 business days</span>
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="button button--secondary"
                onClick={() => setSelectedProduct(null)}
              >
                Close
              </button>
              {Number(selectedProduct.available) > 0 && isValidPrice(selectedProduct.unit_price) && (
                <button
                  type="button"
                  className="button button--primary"
                  onClick={() => {
                    handleAdd(selectedProduct)
                    setSelectedProduct(null)
                  }}
                >
                  <Icon name="cart" size={16} /> Add to Cart
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default CustomerShopView

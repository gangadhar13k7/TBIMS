import { useState } from 'react'
import Icon from './Icon.jsx'
import { isValidPrice, formatPrice } from '../services/pricing.js'

function CustomerCartView({
  cart = [],
  onUpdateQuantity,
  onRemoveItem,
  onClearCart,
  onCheckout,
  onNavigate,
  waitlistAvailable = false,
}) {
  const [checkingOut, setCheckingOut] = useState(false)
  const [allowWaitlist, setAllowWaitlist] = useState(false)
  const [feedback, setFeedback] = useState(null)
  const [confirmedOrder, setConfirmedOrder] = useState(null)

  // Check if any item in cart has an invalid/missing/zero price
  const invalidPriceItems = cart.filter((item) => !isValidPrice(item.product?.unit_price))
  const hasInvalidPriceItems = invalidPriceItems.length > 0

  const subtotal = cart.reduce((sum, item) => {
    if (!isValidPrice(item.product?.unit_price)) return sum
    return sum + Number(item.product.unit_price) * item.quantity
  }, 0)

  const handleQuantityStep = (productId, newQty, max) => {
    if (newQty < 1) return
    if (max && newQty > max) return
    onUpdateQuantity(productId, newQty)
  }

  const handleCheckoutSubmit = async () => {
    if (cart.length === 0) return
    if (hasInvalidPriceItems) {
      setFeedback({
        type: 'error',
        message: 'Cannot checkout with items whose prices are unavailable. Please remove them from your cart to proceed.',
      })
      return
    }

    setCheckingOut(true)
    setFeedback(null)

    try {
      const order = await onCheckout(cart, { allowWaitlist: waitlistAvailable ? allowWaitlist : false })
      setConfirmedOrder(order)
      onClearCart()
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err.message || 'Failed to complete checkout. Please review quantities and try again.',
      })
    } finally {
      setCheckingOut(false)
    }
  }

  if (confirmedOrder) {
    const isWaitlisted = Boolean(confirmedOrder.waitlisted)
    const queuePositions = Array.isArray(confirmedOrder.queuePositions)
      ? confirmedOrder.queuePositions
      : []

    return (
      <div className="order-confirmation-card">
        <div className="confirmation-icon-circle">
          <Icon name={isWaitlisted ? 'history' : 'check'} size={32} />
        </div>
        <h2>{isWaitlisted ? 'Added to FIFO Waitlist!' : 'Order Placed Successfully!'}</h2>
        <p className="order-number-display">
          Order Reference: <strong>{confirmedOrder.orderNumber || `ORD-2026-${confirmedOrder.id}`}</strong>
        </p>
        <p className="confirmation-note">
          {isWaitlisted
            ? 'Stock is currently unavailable for one or more items. Your order has been queued in FIFO order and will be promoted automatically when stock becomes available.'
            : 'Your inventory items have been securely reserved in our warehouse. Our fulfillment team will process your order shortly.'}
        </p>
        {isWaitlisted && queuePositions.length > 0 && (
          <div className="notice notice--info" style={{ marginTop: '12px', textAlign: 'left' }}>
            <Icon name="history" size={16} />
            <span>
              Queue position{queuePositions.length > 1 ? 's' : ''}:{' '}
              {queuePositions
                .map((q) => `${q.sku || `Product #${q.productId}`}: #${q.queuePosition}`)
                .join(', ')}
            </span>
          </div>
        )}
        <div className="confirmation-actions">
          <button
            type="button"
            className="button button--primary"
            onClick={() => onNavigate('my-orders')}
          >
            <Icon name="receipt" size={17} /> View in My Orders
          </button>
          <button
            type="button"
            className="button button--secondary"
            onClick={() => {
              setConfirmedOrder(null)
              onNavigate('shop')
            }}
          >
            Continue Shopping
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="customer-cart-view">
      <div className="cart-header-row">
        <div>
          <h2>Your Shopping Cart ({cart.length} item{cart.length === 1 ? '' : 's'})</h2>
          <p>Review selected merchandise before confirming your reservation.</p>
        </div>
        {cart.length > 0 && (
          <button
            type="button"
            className="button button--secondary button--compact"
            onClick={onClearCart}
          >
            Clear Cart
          </button>
        )}
      </div>

      {hasInvalidPriceItems && (
        <div className="notice notice--warning" role="alert" style={{ marginTop: '14px' }}>
          <Icon name="alert" size={18} />
          <span>
            {invalidPriceItems.length === 1
              ? `"${invalidPriceItems[0].product.name}" has no valid retail price available.`
              : `${invalidPriceItems.length} items in your cart have no valid retail price available.`}{' '}
            Please remove {invalidPriceItems.length === 1 ? 'it' : 'them'} from your cart before proceeding to checkout.
          </span>
        </div>
      )}

      {feedback && (
        <div className={`notice notice--${feedback.type}`} role="alert" style={{ marginTop: '14px' }}>
          <Icon name={feedback.type === 'error' ? 'alert' : 'check'} size={18} />
          <span>{feedback.message}</span>
        </div>
      )}

      {cart.length === 0 ? (
        <div className="empty-cart-state">
          <div className="empty-cart-icon">
            <Icon name="cart" size={40} />
          </div>
          <h3>Your cart is empty</h3>
          <p>Browse our catalog to select products and reserve stock.</p>
          <button
            type="button"
            className="button button--primary"
            onClick={() => onNavigate('shop')}
            style={{ marginTop: '16px' }}
          >
            <Icon name="box" size={18} /> Browse Products
          </button>
        </div>
      ) : (
        <div className="cart-layout-grid" style={{ marginTop: '20px' }}>
          {/* Cart Items List */}
          <div className="cart-items-panel">
            <div className="table-scroll">
              <table className="products-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>SKU</th>
                    <th className="numeric">Unit Price</th>
                    <th style={{ textAlign: 'center' }}>Quantity</th>
                    <th className="numeric">Line Total</th>
                    <th style={{ textAlign: 'center' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {cart.map((item) => {
                    const priceValid = isValidPrice(item.product?.unit_price)
                    const lineTotal = priceValid
                      ? Number(item.product.unit_price) * item.quantity
                      : null
                    const maxStock = item.product?.available

                    return (
                      <tr
                        key={item.product.id}
                        className={!priceValid ? 'row-price-invalid' : ''}
                      >
                        <td>
                          <strong>{item.product.name}</strong>
                          {maxStock !== undefined && (
                            <small className="muted-text" style={{ display: 'block' }}>
                              {maxStock} available
                            </small>
                          )}
                          {!priceValid && (
                            <small className="error-text" style={{ display: 'block', color: '#dc2626' }}>
                              Price unavailable
                            </small>
                          )}
                        </td>
                        <td>
                          <span className="product-sku-pill">{item.product.sku}</span>
                        </td>
                        <td className="numeric">
                          {priceValid ? (
                            formatPrice(item.product.unit_price)
                          ) : (
                            <span className="price-tag--unavailable">Unavailable</span>
                          )}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <div className="qty-stepper" style={{ justifyContent: 'center' }}>
                            <button
                              type="button"
                              className="stepper-btn"
                              disabled={item.quantity <= 1 || checkingOut}
                              onClick={() => handleQuantityStep(item.product.id, item.quantity - 1, maxStock)}
                            >
                              &minus;
                            </button>
                            <input
                              type="number"
                              min="1"
                              max={maxStock}
                              value={item.quantity}
                              disabled={checkingOut}
                              onChange={(e) => {
                                const val = parseInt(e.target.value, 10)
                                if (!isNaN(val) && val >= 1) {
                                  handleQuantityStep(item.product.id, Math.min(val, maxStock || val), maxStock)
                                }
                              }}
                              className="stepper-input"
                            />
                            <button
                              type="button"
                              className="stepper-btn"
                              disabled={(maxStock && item.quantity >= maxStock) || checkingOut}
                              onClick={() => handleQuantityStep(item.product.id, item.quantity + 1, maxStock)}
                            >
                              +
                            </button>
                          </div>
                        </td>
                        <td className="numeric">
                          {priceValid ? (
                            <strong>{formatPrice(lineTotal)}</strong>
                          ) : (
                            <span className="muted-text">—</span>
                          )}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            className="icon-button"
                            title="Remove from cart"
                            disabled={checkingOut}
                            onClick={() => onRemoveItem(item.product.id)}
                            aria-label={`Remove ${item.product.name} from cart`}
                          >
                            <Icon name="close" size={16} />
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Cart Summary & Checkout */}
          <div className="cart-summary-card">
            <h3>Order Summary</h3>
            <div className="summary-row">
              <span>Items Total:</span>
              <span>{cart.reduce((s, i) => s + i.quantity, 0)} units</span>
            </div>
            <div className="summary-row">
              <span>Subtotal:</span>
              <span>{formatPrice(subtotal)}</span>
            </div>
            <div className="summary-row">
              <span>Taxes &amp; Delivery:</span>
              <span className="free-tag">FREE</span>
            </div>
            <div className="summary-divider" />
            <div className="summary-row total-row">
              <strong>Order Total:</strong>
              <strong className="total-amount">{formatPrice(subtotal)}</strong>
            </div>

            {waitlistAvailable ? (
              <label className="waitlist-checkbox-row" style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: '12px 0', fontSize: '0.9rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={allowWaitlist}
                  disabled={checkingOut}
                  onChange={(e) => setAllowWaitlist(e.target.checked)}
                />
                <span>Join FIFO waitlist if out of stock</span>
              </label>
            ) : (
              <div style={{ margin: '12px 0' }}>
                <label className="waitlist-checkbox-row" style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.9rem', opacity: 0.6, cursor: 'not-allowed' }}>
                  <input
                    type="checkbox"
                    checked={false}
                    disabled
                  />
                  <span>Join FIFO waitlist if out of stock</span>
                </label>
                <p className="muted-text" style={{ fontSize: '0.8rem', marginTop: '4px', marginBottom: 0 }}>
                  FIFO waitlist is currently unavailable. Only in-stock items can be ordered right now.
                </p>
              </div>
            )}

            <button
              type="button"
              className="button button--primary checkout-submit-btn"
              disabled={checkingOut || cart.length === 0 || hasInvalidPriceItems}
              onClick={handleCheckoutSubmit}
            >
              {checkingOut
                ? 'Reserving Stock & Placing Order…'
                : hasInvalidPriceItems
                ? 'Remove Unavailable Items to Checkout'
                : 'Proceed to Checkout'}
            </button>

            <div className="cart-trust-badge">
              <Icon name="lock" size={15} />
              <span>Real-time PostgreSQL atomic reservation guarantee</span>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default CustomerCartView

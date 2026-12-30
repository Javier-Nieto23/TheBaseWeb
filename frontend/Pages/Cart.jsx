import { useState } from 'react'
import { apiFetch } from '../api.js'
import logo from '../images/logo.png'
import './Cart.css'

const currencyFormatter = new Intl.NumberFormat('es-MX', {
  style: 'currency',
  currency: 'MXN',
})

function getCardName(item) {
  return item.card_name?.trim() || item.name
}

function getCartItemKey(item) {
  return `${item.inventory_type || 'card'}:${item.id}`
}

function getUnitUsdPrice(item) {
  if (item.inventory_type === 'sealed' || item.inventory_type === 'accessory') {
    return getUnitMxnPrice(item) === null ? null : 0
  }

  const selectedPriceUsd = item.foil ? item.foil_price : item.market_price
  if (selectedPriceUsd === null || selectedPriceUsd === undefined) {
    return null
  }

  const price = Number(selectedPriceUsd)
  return Number.isFinite(price) && price >= 0 ? price : null
}

function getUnitMxnPrice(item) {
  if (item.price_mxn === null || item.price_mxn === undefined) {
    return null
  }

  const price = Number(item.price_mxn)
  return Number.isFinite(price) && price >= 0 ? price : null
}

function Cart({ cartItems, onChangeQuantity, onClearCart, onContinueShopping, onRemoveItem }) {
  const [paymentNotice, setPaymentNotice] = useState('')
  const [checkoutDetails, setCheckoutDetails] = useState(null)
  const [checkoutLoading, setCheckoutLoading] = useState(false)
  const itemCount = cartItems.reduce((count, item) => count + item.cartQuantity, 0)
  const hasUnpricedItems = cartItems.some((item) => (
    item.inventory_type === 'sealed' || item.inventory_type === 'accessory'
      ? getUnitMxnPrice(item) === null
      : getUnitUsdPrice(item) === null
  ))
  const hasUnavailableMxnPrices = cartItems.some((item) => getUnitMxnPrice(item) === null)
  const subtotal = cartItems.reduce((sum, item) => {
    const unitPrice = getUnitMxnPrice(item)
    return unitPrice === null ? sum : sum + unitPrice * item.cartQuantity
  }, 0)

  async function prepareCheckout() {
    setCheckoutLoading(true)
    setPaymentNotice('')

    try {
      const response = await apiFetch('/api/payments/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: cartItems.map((item) => ({
            id: item.id,
            type: item.inventory_type || 'card',
            quantity: item.cartQuantity,
          })),
        }),
      })
      const contentType = response.headers.get('content-type') || ''
      if (!contentType.includes('application/json')) {
        if (response.status === 404) {
          throw new Error('La ruta de pagos no está disponible. Reinicia el backend con «npm run dev:backend» y vuelve a intentar.')
        }
        throw new Error(`El backend devolvió una respuesta inesperada (HTTP ${response.status}).`)
      }

      const data = await response.json()
      if (!response.ok) {
        throw new Error(data.error || 'No se pudo preparar el pago.')
      }

      setCheckoutDetails(data)
    } catch (error) {
      console.error('Checkout preparation failed:', error.message)
      setPaymentNotice(error.message || 'No se pudo preparar el pago. Inténtalo de nuevo.')
    } finally {
      setCheckoutLoading(false)
    }
  }

  return (
    <div className="cart-page">
      <header className="cart-topbar">
        <button
          aria-label="Volver a la tienda"
          className="cart-brand"
          onClick={onContinueShopping}
          type="button"
        >
          <img src={logo} alt="The Base" />
        </button>
        <button className="cart-back" onClick={onContinueShopping} type="button">
          <span aria-hidden="true">←</span> Seguir comprando
        </button>
      </header>

      <main className="cart-main">
        <div className="cart-heading">
          <div>
            <p className="cart-eyebrow">TU SELECCIÓN, A UN PASO</p>
            <h1>Tu carrito <span>{itemCount} {itemCount === 1 ? 'artículo' : 'artículos'}</span></h1>
          </div>
          {cartItems.length > 0 && (
            <button
              className="cart-clear"
              disabled={Boolean(checkoutDetails)}
              onClick={onClearCart}
              type="button"
            >
              Vaciar carrito
            </button>
          )}
        </div>

        {cartItems.length > 0 ? (
          <div className="cart-layout">
            <section aria-label="Artículos en el carrito" className="cart-items">
              {cartItems.map((item) => {
                const name = getCardName(item)
                const isSingle = item.inventory_type === 'card' || item.inventory_type === 'pokemon'
                const unitPrice = getUnitMxnPrice(item)
                const setName = item.set_name || item.set_id || item.expansion || item.set_code
                const image = item.image_large_url
                  || item.image_normal_url
                  || item.image_small_url
                  || item.image_url
                const canIncrease =
                  Number.isSafeInteger(item.quantity) &&
                  item.cartQuantity < item.quantity

                return (
                  <article className="cart-item" key={getCartItemKey(item)}>
                    <div className="cart-item-image">
                      {image ? (
                        <img src={image} alt={name} loading="lazy" decoding="async" />
                      ) : (
                        <span>Imagen no disponible</span>
                      )}
                    </div>
                    <div className="cart-item-details">
                      <div className="cart-item-copy">
                        <p>
                          {item.inventory_type === 'pokemon'
                            ? 'Pokémon TCG'
                            : item.inventory_type === 'accessory'
                              ? `Accesorio${item.sku ? ` · SKU ${item.sku}` : ''}`
                              : setName || item.tcg_name || 'Magic: The Gathering'}
                        </p>
                        <h2>{name}</h2>
                        <span>
                          {isSingle ? `${item.foil ? 'Foil' : 'Normal'} · ` : ''}
                          {item.product_type || item.rarity || item.type_line || 'Carta individual'}
                        </span>
                      </div>
                      <div className="cart-item-controls">
                        <div className="cart-quantity">
                          <button
                            aria-label={`Quitar una unidad de ${name}`}
                            disabled={Boolean(checkoutDetails) || item.cartQuantity <= 1}
                            onClick={() => onChangeQuantity(getCartItemKey(item), item.cartQuantity - 1)}
                            type="button"
                          >
                            −
                          </button>
                          <output aria-label={`Cantidad de ${name}`}>{item.cartQuantity}</output>
                          <button
                            aria-label={`Agregar una unidad de ${name}`}
                            disabled={Boolean(checkoutDetails) || !canIncrease}
                            onClick={() => onChangeQuantity(getCartItemKey(item), item.cartQuantity + 1)}
                            type="button"
                          >
                            +
                          </button>
                        </div>
                        <button
                          className="cart-remove"
                          disabled={Boolean(checkoutDetails)}
                          onClick={() => onRemoveItem(getCartItemKey(item))}
                          type="button"
                        >
                          Eliminar
                        </button>
                      </div>
                      <div className="cart-item-prices">
                        <span>
                          {unitPrice === null
                            ? 'Precio MXN no disponible'
                            : `${currencyFormatter.format(unitPrice)} c/u`}
                        </span>
                        <strong>
                          {unitPrice === null
                            ? 'No disponible'
                            : currencyFormatter.format(unitPrice * item.cartQuantity)}
                        </strong>
                      </div>
                    </div>
                  </article>
                )
              })}
            </section>

            <aside aria-label="Resumen del pedido" className="cart-summary">
              <p className="cart-summary-kicker">RESUMEN</p>
              <h2>Tu pedido</h2>
              <div className="cart-summary-row">
                <span>{hasUnavailableMxnPrices ? 'Subtotal' : `Subtotal (${itemCount})`}</span>
                <strong>
                  {hasUnavailableMxnPrices ? 'No disponible' : currencyFormatter.format(subtotal)}
                </strong>
              </div>
              <div className="cart-summary-total">
                <span>Total</span>
                <strong>
                  {hasUnavailableMxnPrices ? 'No disponible' : currencyFormatter.format(subtotal)}
                </strong>
              </div>
              {hasUnpricedItems && (
                <p className="cart-price-warning" role="status">
                  Hay artículos sin precio registrado. El total se confirmará antes del pago.
                </p>
              )}
              {checkoutDetails ? (
                <div className="cart-checkout-details">
                  {checkoutDetails.exchangeRate ? (
                    <p>
                      Tipo de cambio Banxico ({checkoutDetails.exchangeRateDate}):{' '}
                      <strong>1 USD = {Number(checkoutDetails.exchangeRate).toFixed(4)} MXN</strong>
                    </p>
                  ) : (
                    <p>Precio de los productos sellados establecido en MXN por The Base.</p>
                  )}
                  <p className="cart-checkout-converted">
                    Total a pagar <strong>{new Intl.NumberFormat('es-MX', {
                      style: 'currency',
                      currency: 'MXN',
                    }).format(Number(checkoutDetails.totalMxn))}</strong>
                  </p>
                  <button
                    className="cart-checkout"
                    onClick={() => window.location.assign(checkoutDetails.checkoutUrl)}
                    type="button"
                  >
                    Pagar con Mercado Pago <span aria-hidden="true">→</span>
                  </button>
                  <p className="cart-payment-notice">
                    Existencias reservadas por 30 minutos. No modifiques el carrito durante el pago.
                  </p>
                </div>
              ) : (
                <button
                  className="cart-checkout"
                  disabled={hasUnpricedItems || checkoutLoading}
                  onClick={prepareCheckout}
                  type="button"
                >
                  {checkoutLoading ? 'Preparando pago...' : 'Continuar al pago'}
                  {!checkoutLoading && <span aria-hidden="true">→</span>}
                </button>
              )}
              {paymentNotice && <p className="cart-payment-notice" role="status">{paymentNotice}</p>}
              <p className="cart-summary-note">
                Los precios de cartas se convierten a MXN con la regla de tienda y Banxico. Los productos sellados y accesorios usan su precio MXN.
              </p>
            </aside>
          </div>
        ) : (
          <section className="cart-empty">
            <span aria-hidden="true">✦</span>
            <h2>Tu carrito está esperando su próxima carta.</h2>
            <p>Explora el inventario y agrega tus favoritas para verlas aquí.</p>
            <button onClick={onContinueShopping} type="button">Explorar cartas</button>
          </section>
        )}
      </main>
    </div>
  )
}

export default Cart

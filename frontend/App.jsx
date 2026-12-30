import { useEffect, useRef, useState } from 'react'
import { apiFetch } from './api.js'
import Dashboard from './Pages/Dashboard.jsx'
import Cart from './Pages/Cart.jsx'
import Login from './Pages/Login.jsx'
import TcgAdmin from './Pages/TcgAdmin.jsx'

function getCartItemKey(item) {
  return `${item.inventory_type || 'card'}:${item.id}`
}

function App() {
  const [page, setPage] = useState('dashboard')
  const [signedIn, setSignedIn] = useState(false)
  const [signedInUser, setSignedInUser] = useState(null)
  const [isSigningOut, setIsSigningOut] = useState(false)
  const [isSignOutPending, setIsSignOutPending] = useState(false)
  const [authLoading, setAuthLoading] = useState(true)
  const [authError, setAuthError] = useState('')
  const [paymentNotice, setPaymentNotice] = useState('')
  const [cartItems, setCartItems] = useState([])
  const [pendingCartProduct, setPendingCartProduct] = useState(null)
  const cartItemsRef = useRef(cartItems)
  const paymentOrderId = new URLSearchParams(window.location.search).get('payment_order')
  const displayedPaymentNotice = !authLoading && paymentOrderId && !signedIn
    ? 'Inicia sesión para consultar el estado de tu pedido.'
    : paymentNotice

  useEffect(() => {
    let isActive = true

    async function restoreSession() {
      try {
        const response = await apiFetch('/api/auth/me')
        const data = await response.json()
        if (!response.ok) {
          throw new Error(data.error || 'No se pudo consultar la sesión.')
        }

        if (isActive) {
          setSignedIn(data.authenticated === true)
          setSignedInUser(data.user || null)
        }
      } catch (error) {
        console.error('Session restore failed:', error.message)
        if (isActive) {
          setSignedIn(false)
          setSignedInUser(null)
          setAuthError('No se pudo verificar la sesión. Puedes intentar iniciar sesión de nuevo.')
        }
      } finally {
        if (isActive) setAuthLoading(false)
      }
    }

    restoreSession()
    return () => {
      isActive = false
    }
  }, [])

  useEffect(() => {
    if (authLoading) return undefined

    const url = new URL(window.location.href)
    const orderId = url.searchParams.get('payment_order')
    if (!orderId || !signedIn) return undefined

    let isActive = true
    async function checkPaymentOrder() {
      try {
        const response = await apiFetch(`/api/payments/orders/${encodeURIComponent(orderId)}`)
        const data = await response.json()
        if (!response.ok) {
          throw new Error(data.error || 'No se pudo consultar el pedido.')
        }

        const messages = {
          paid: 'Pago confirmado. Gracias por tu compra.',
          pending: 'Tu pago sigue en proceso. El estado se actualizará cuando Mercado Pago lo confirme.',
          expired: 'El tiempo para pagar venció y las existencias reservadas se liberaron.',
          preference_failed: 'No se pudo completar el enlace de pago. Puedes volver a intentarlo.',
          refund_required: 'El pago requiere revisión y reembolso. Contacta a soporte si necesitas ayuda.',
          refunded: 'El pago fue reembolsado.',
        }
        if (isActive) {
          setPaymentNotice(messages[data.order?.status] || 'Se consultó el estado de tu pedido.')
          url.searchParams.delete('payment_order')
          window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`)
        }
      } catch (error) {
        console.error('Payment order lookup failed:', error.message)
        if (isActive) setPaymentNotice(error.message || 'No se pudo consultar el estado del pedido.')
      }
    }

    checkPaymentOrder()
    return () => {
      isActive = false
    }
  }, [authLoading, signedIn])

  function updateCartItems(nextItems) {
    cartItemsRef.current = nextItems
    setCartItems(nextItems)
  }

  function addToCart(product) {
    const stock = product.quantity
    const currentItems = cartItemsRef.current
    const productKey = getCartItemKey(product)
    const existingItem = currentItems.find((item) => getCartItemKey(item) === productKey)

    if (
      !Number.isSafeInteger(stock) ||
      stock < 1 ||
      (existingItem && existingItem.cartQuantity >= stock)
    ) {
      return false
    }

    const nextItems = existingItem
      ? currentItems.map((item) => (
        getCartItemKey(item) === productKey
          ? { ...item, cartQuantity: item.cartQuantity + 1 }
          : item
      ))
      : [...currentItems, { ...product, cartQuantity: 1 }]

    updateCartItems(nextItems)
    return true
  }

  function changeCartQuantity(productKey, quantity) {
    const currentItems = cartItemsRef.current
    const item = currentItems.find((cartItem) => getCartItemKey(cartItem) === productKey)
    if (!item) return

    const nextQuantity = Math.max(1, Math.min(item.quantity, quantity))
    updateCartItems(currentItems.map((cartItem) => (
      getCartItemKey(cartItem) === productKey
        ? { ...cartItem, cartQuantity: nextQuantity }
        : cartItem
    )))
  }

  function removeFromCart(productKey) {
    updateCartItems(cartItemsRef.current.filter((item) => getCartItemKey(item) !== productKey))
  }

  function clearCart() {
    updateCartItems([])
  }

  function requestAddToCart(product) {
    if (!signedIn) {
      setPendingCartProduct(product)
      setPage('login')
      return 'login-required'
    }

    return addToCart(product) ? 'added' : 'stock-limit'
  }

  function handleSignIn(user) {
    const pendingProduct = pendingCartProduct
    setPendingCartProduct(null)
    setSignedIn(true)
    setSignedInUser(user)
    setAuthError('')
    setPage('dashboard')
    if (pendingProduct) {
      addToCart(pendingProduct)
    }
  }

  async function handleSignOut() {
    setIsSignOutPending(true)
    try {
      const response = await apiFetch('/api/auth/logout', { method: 'POST' })
      if (!response.ok) {
        throw new Error('El servidor no pudo cerrar la sesión.')
      }

      setIsSigningOut(true)
      await new Promise((resolve) => window.setTimeout(resolve, 300))
      setSignedIn(false)
      setSignedInUser(null)
      setAuthError('')
      setPage('dashboard')
    } catch (error) {
      console.error('Sign-out failed:', error.message)
      setAuthError('No se pudo cerrar la sesión. Inténtalo de nuevo.')
    } finally {
      setIsSigningOut(false)
      setIsSignOutPending(false)
    }
  }

  function handleLoginBack() {
    setPendingCartProduct(null)
    setAuthError('')
    setPage('dashboard')
  }

  function clearAuthError() {
    setAuthError('')
  }

  if (authLoading) {
    return <main className="auth-loading" role="status">Comprobando tu sesión...</main>
  }

  if (page === 'login') {
    return <Login onBack={handleLoginBack} onSignIn={handleSignIn} />
  }

  if (page === 'cart') {
    return (
      <Cart
        cartItems={cartItems}
        onChangeQuantity={changeCartQuantity}
        onClearCart={clearCart}
        onContinueShopping={() => setPage('dashboard')}
        onRemoveItem={removeFromCart}
      />
    )
  }

  if (
    page === 'tcg-admin'
    && (signedInUser?.role === 'admin' || signedInUser?.role === 'cashier')
  ) {
    return <TcgAdmin currentUser={signedInUser} onBack={() => setPage('dashboard')} />
  }

  return (
    <Dashboard
      cartItems={cartItems}
      authError={authError}
      paymentNotice={displayedPaymentNotice}
      onAddToCart={requestAddToCart}
      onClearAuthError={clearAuthError}
      onOpenCart={() => setPage('cart')}
      onSignOut={handleSignOut}
      isSigningOut={isSigningOut}
      isSignOutPending={isSignOutPending}
      onSignIn={() => setPage('login')}
      signedInUser={signedInUser}
      signedIn={signedIn}
      onOpenAdmin={() => setPage('tcg-admin')}
    />
  )
}

export default App

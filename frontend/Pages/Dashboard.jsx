import { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../api.js'
import { getProductSearchIntent } from '../../shared/product-search.js'
import './Schedule.css'
import './WhatsAppHelp.css'
import gundamLogo from "../images/TCG's/Gundam Beta TCG Logo.avif"
import logo from '../images/logo.png'
import magicLogo from "../images/TCG's/gcYrmy5q9f.png"
import onePieceLogo from "../images/TCG's/ONE PIECE CARD GAME.png"
import pokemonLogo from "../images/TCG's/Pokemon_Juego_de_Cartas_Coleccionables.svg.webp"
import spiderManCard from '../images/images.jpg'
import riftboundLogo from "../images/TCG's/1600px-Riftbound_logo.png"
import yamatoCard from '../images/images (1).jpg'
import warhammerLogo from "../images/TCG's/Warhammer-logo.png"
import pikachuCard from '../images/hires.png'

const inventoryPageSize = 12
const currencyFormatter = new Intl.NumberFormat('es-MX', {
  style: 'currency',
  currency: 'MXN',
})

const communityImages = Object.entries(
  import.meta.glob('../images/HomeScreen/*.jpg', {
    eager: true,
    import: 'default',
  }),
)
  .sort(([firstPath], [secondPath]) => firstPath.localeCompare(secondPath))
  .map(([path, src], index) => ({
    path,
    src,
    alt: `Foto ${index + 1} de la comunidad The Base`,
  }))

const categories = ['Singles', 'Sellado', 'Commander', 'Accesorios']
const weeklySchedule = [
  {
    day: 'Lunes',
    abbreviation: 'LUN',
    events: [{
      game: 'Gundam Card Game',
      logo: gundamLogo,
      logoType: 'gundam',
      time: '7:30 PM',
    }],
  },
  {
    day: 'Martes',
    abbreviation: 'MAR',
    events: [
      { game: 'One Piece Card Game', logo: onePieceLogo, logoType: 'one-piece', time: '7:00 PM' },
      { game: 'Pokémon TCG', logo: pokemonLogo, logoType: 'pokemon', time: '7:00 PM' },
    ],
  },
  {
    day: 'Miércoles',
    abbreviation: 'MIÉ',
    events: [
      { game: 'One Piece Card Game', logo: onePieceLogo, logoType: 'one-piece', time: '7:30 PM' },
      { game: 'Warhammer 40,000', logo: warhammerLogo, logoType: 'warhammer', time: 'Todo el día' },
    ],
  },
  {
    day: 'Jueves',
    abbreviation: 'JUE',
    events: [
      { game: 'Magic: The Gathering', logo: magicLogo, logoType: 'magic', time: '6:00–10:00 PM' },
      { game: 'Riftbound', logo: riftboundLogo, time: '7:00 PM' },
      { game: 'Gundam Card Game', logo: gundamLogo, logoType: 'gundam', time: '7:30 PM' },
    ],
  },
  {
    day: 'Viernes',
    abbreviation: 'VIE',
    events: [
      { game: 'Magic: The Gathering', logo: magicLogo, logoType: 'magic', time: '6:00 PM–12:00 AM' },
      { game: 'Riftbound', logo: riftboundLogo, time: '7:30 PM' },
    ],
  },
  {
    day: 'Sábado',
    abbreviation: 'SÁB',
    events: [
      { game: 'One Piece Card Game', logo: onePieceLogo, logoType: 'one-piece', time: '6:00 PM' },
      { game: 'Pokémon TCG', logo: pokemonLogo, logoType: 'pokemon', time: '7:00 PM' },
      { game: 'Warhammer 40,000', logo: warhammerLogo, logoType: 'warhammer', time: 'Todo el día' },
      { game: 'Magic: The Gathering', logo: magicLogo, logoType: 'magic', time: 'Todo el día' },
    ],
  },
]
const heroCards = [
  { id: 'spider-man', name: 'Spider-Man', image: spiderManCard },
  { id: 'yamato', name: 'Yamato', image: yamatoCard },
  { id: 'pikachu', name: 'Pikachu', image: pikachuCard },
]

async function fetchInventoryPage(
  search,
  page,
  signal,
  productType,
  productCategory,
  cardGame,
  sealedGame,
) {
  const parameters = new URLSearchParams({
    page: String(page),
    limit: String(inventoryPageSize),
  })

  if (search) {
    parameters.set('search', search)
  }
  if (productType === 'sealed' && productCategory) {
    parameters.set('category', productCategory)
  }
  if (productType === 'sealed') {
    parameters.set('tcg', sealedGame)
  }
  const endpoint = productType === 'sealed'
    ? '/api/sealed-products'
    : productType === 'accessories'
      ? '/api/accessories'
      : cardGame === 'pokemon'
        ? '/api/pokemon-cards'
        : '/api/cards'
  const response = await apiFetch(`${endpoint}?${parameters}`, { signal })
  if (!response.ok) {
    throw new Error(`Product inventory request failed with status ${response.status}.`)
  }

  const data = await response.json()
  if (!Array.isArray(data.items) || !Number.isInteger(data.total)) {
    throw new Error('Inventory response has an invalid format.')
  }

  return data
}

function Icon({ name, size = 19 }) {
  const paths = {
    search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></>,
    bag: <><path d="M5 8h14l1 13H4L5 8Z" /><path d="M9 8V6a3 3 0 0 1 6 0v2" /></>,
    user: <><circle cx="12" cy="8" r="4" /><path d="M5 21a7 7 0 0 1 14 0" /></>,
    arrow: <><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></>,
    spark: <><path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" /><path d="m19 16 .9 2.1L22 19l-2.1.9L19 22l-.9-2.1L16 19l2.1-.9L19 16Z" /></>,
    check: <><path d="m5 12 4 4L19 6" /></>,
  }

  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name]}
    </svg>
  )
}

function InventoryCardImage({ card, name }) {
  const [hasError, setHasError] = useState(false)
  const smallImage = card.image_small_url || card.image_normal_url || card.image_url
  const normalImage =
    card.image_normal_url || card.image_large_url || card.image_small_url || card.image_url
  const largeImage =
    card.image_large_url || card.image_normal_url || card.image_small_url || card.image_url

  if (hasError || !largeImage) {
    return (
      <div className="inventory-card-placeholder" role="img" aria-label={`Imagen no disponible para ${name}`}>
        <Icon name="spark" size={28} />
        <span>Imagen no disponible</span>
      </div>
    )
  }

  return (
    <picture className="inventory-card-picture">
      {smallImage && <source media="(max-width: 600px)" srcSet={smallImage} />}
      {normalImage && <source media="(max-width: 1024px)" srcSet={normalImage} />}
      <img
        alt={name}
        decoding="async"
        loading="lazy"
        onError={() => setHasError(true)}
        src={largeImage}
      />
    </picture>
  )
}

function InventoryCard({ card, cartQuantity, onAdd }) {
  const name = card.card_name?.trim() || card.name
  const setName = card.inventory_type === 'accessory'
    ? card.sku ? `SKU ${card.sku}` : 'Accesorio'
    : card.set_name || card.set_id || card.expansion || card.set_code
  const setDetails = [setName, card.number || card.collector_number].filter(Boolean).join(' · ')
  const price = card.price_mxn === null || card.price_mxn === undefined
    ? null
    : Number(card.price_mxn)
  const quantity =
    Number.isSafeInteger(card.quantity) && card.quantity >= 0 ? card.quantity : null
  const isOutOfStock = quantity === 0
  const isSingle = card.inventory_type === 'card' || card.inventory_type === 'pokemon'
  const hasPrice = price !== null && Number.isFinite(price)
  const atStockLimit = quantity === null || cartQuantity >= quantity || !hasPrice

  return (
    <article className="product-card">
      <div className="product-image-wrap">
        <InventoryCardImage card={card} name={name} />
        <span className="product-badge">
          {isOutOfStock
            ? 'AGOTADA'
            : isSingle
              ? card.foil ? 'FOIL' : 'NORMAL'
              : card.inventory_type === 'accessory'
                ? 'ACCESORIO'
              : card.product_type || card.rarity || card.tcg_name || card.tcg || 'PRODUCTO'}
        </span>
        <button
          aria-label={
            isOutOfStock
              ? `${name}, agotada`
              : !hasPrice
                ? `Precio no disponible para ${name}`
                : atStockLimit
                ? `Límite de existencias alcanzado para ${name}`
                : `Agregar ${name} al carrito`
          }
          className="quick-add"
          disabled={atStockLimit}
          onClick={() => onAdd(card)}
          type="button"
        >
          +
        </button>
      </div>
      <div className="product-info">
        <p className="product-set">
          {setDetails || card.series || card.tcg_name || 'Magic: The Gathering'}
        </p>
        <h3 title={name}>{name}</h3>
        <div className="product-meta">
          <span>{card.product_type || card.type_line || card.rarity || card.tcg_name || card.tcg}</span>
          {price !== null && Number.isFinite(price)
            ? <strong>{currencyFormatter.format(price)}</strong>
            : <span className="price-unavailable">Precio MXN no disponible</span>}
        </div>
        <p className={`product-stock${isOutOfStock ? ' is-out-of-stock' : ''}`}>
          {quantity === null
            ? 'Cantidad por confirmar'
            : quantity === 0
              ? 'Sin unidades disponibles'
              : `${quantity} ${quantity === 1 ? 'unidad disponible' : 'unidades disponibles'}`}
        </p>
      </div>
    </article>
  )
}

function Dashboard({
  authError,
  cartItems,
  paymentNotice,
  onAddToCart,
  onClearAuthError,
  onOpenCart,
  onSignIn,
  onSignOut,
  isSigningOut,
  isSignOutPending,
  signedIn,
  signedInUser,
  onOpenAdmin,
}) {
  const [query, setQuery] = useState('')
  const [productType, setProductType] = useState('cards')
  const [cardGame, setCardGame] = useState('magic')
  const [sealedGame, setSealedGame] = useState('magic')
  const [productCategory, setProductCategory] = useState('')
  const [frontCardIndex, setFrontCardIndex] = useState(1)
  const [isSinglesMenuDismissed, setIsSinglesMenuDismissed] = useState(false)
  const [isSealedMenuDismissed, setIsSealedMenuDismissed] = useState(false)
  const [notice, setNotice] = useState('')
  const [inventoryCards, setInventoryCards] = useState([])
  const [inventoryTotal, setInventoryTotal] = useState(0)
  const [inventoryPage, setInventoryPage] = useState(1)
  const [inventoryLoading, setInventoryLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [inventoryError, setInventoryError] = useState('')
  const [reloadInventory, setReloadInventory] = useState(0)
  const loadMoreController = useRef(null)
  const cartCount = cartItems.reduce((count, item) => count + item.cartQuantity, 0)
  const cartQuantityById = new Map(
    cartItems.map((item) => [
      `${item.inventory_type || 'card'}:${item.id}`,
      item.cartQuantity,
    ]),
  )
  const searchIntent = getProductSearchIntent(query)
  const activeProductType = searchIntent?.productType || productType
  const activeProductCategory = searchIntent ? searchIntent.category : productCategory

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined

    const rotationInterval = window.setInterval(() => {
      setFrontCardIndex((currentIndex) => (currentIndex + 1) % heroCards.length)
    }, 5400)

    return () => window.clearInterval(rotationInterval)
  }, [])

  useEffect(() => {
    loadMoreController.current?.abort()
    const controller = new AbortController()
    const timeout = window.setTimeout(async () => {
      try {
        const data = await fetchInventoryPage(
          query.trim(),
          1,
          controller.signal,
          activeProductType,
          activeProductCategory,
          cardGame,
          sealedGame,
        )
        setInventoryCards(data.items)
        setInventoryTotal(data.total)
      } catch (error) {
        if (error.name === 'AbortError') {
          return
        }

        console.error('Failed to load product inventory:', error)
        setInventoryError('No se pudo cargar el inventario. Verifica que el backend esté activo.')
      } finally {
        if (!controller.signal.aborted) {
          setInventoryLoading(false)
        }
      }
    }, 250)

    return () => {
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [
    activeProductCategory,
    activeProductType,
    productCategory,
    cardGame,
    sealedGame,
    productType,
    query,
    reloadInventory,
  ])

  function selectProductType(nextProductType, nextProductCategory = '') {
    const nextSealedGame = nextProductCategory === 'commander' ? 'magic' : sealedGame
    if (
      searchIntent
      && (
        searchIntent.productType !== nextProductType
        || searchIntent.category !== nextProductCategory
      )
    ) {
      setQuery('')
    }
    if (
      productType === nextProductType
      && productCategory === nextProductCategory
      && sealedGame === nextSealedGame
    ) return
    loadMoreController.current?.abort()
    setProductType(nextProductType)
    setProductCategory(nextProductCategory)
    if (sealedGame !== nextSealedGame) setSealedGame(nextSealedGame)
    setInventoryPage(1)
    setInventoryLoading(true)
    setInventoryCards([])
    setInventoryTotal(0)
    setLoadingMore(false)
    setInventoryError('')
  }

  function selectCardGame(nextCardGame) {
    if (cardGame === nextCardGame) return
    loadMoreController.current?.abort()
    setCardGame(nextCardGame)
    setInventoryPage(1)
    setInventoryLoading(true)
    setInventoryCards([])
    setInventoryTotal(0)
    setLoadingMore(false)
    setInventoryError('')
  }

  function selectSealedGame(nextSealedGame) {
    if (sealedGame === nextSealedGame) return
    loadMoreController.current?.abort()
    setSealedGame(nextSealedGame)
    setInventoryPage(1)
    setInventoryLoading(true)
    setInventoryCards([])
    setInventoryTotal(0)
    setLoadingMore(false)
    setInventoryError('')
  }

  async function loadMoreCards() {
    const controller = new AbortController()
    const nextPage = inventoryPage + 1
    loadMoreController.current?.abort()
    loadMoreController.current = controller
    setLoadingMore(true)
    setInventoryError('')

    try {
      const data = await fetchInventoryPage(
        query.trim(),
        nextPage,
        controller.signal,
        activeProductType,
        activeProductCategory,
        cardGame,
        sealedGame,
      )
      setInventoryCards((currentCards) => [...currentCards, ...data.items])
      setInventoryPage(data.page)
      setInventoryTotal(data.total)
    } catch (error) {
      if (error.name === 'AbortError') {
        return
      }

      console.error('Failed to load more inventory products:', error)
      setInventoryError('No se pudieron cargar más productos. Inténtalo de nuevo.')
    } finally {
      if (loadMoreController.current === controller) {
        loadMoreController.current = null
        setLoadingMore(false)
      }
    }
  }

  function addToCart(product) {
    const result = onAddToCart(product)
    if (result === 'login-required') return

    const productName = product.card_name?.trim() || product.name
    setNotice(
      result === 'added'
        ? `${productName} se agregó a tu carrito`
        : `No hay más unidades disponibles de ${productName}`,
    )
    window.setTimeout(() => setNotice(''), 2600)
  }

  return (
    <div className="storefront">


      <header className="site-header">
        <a className="brand" href="#inicio" aria-label="The Base, inicio">
          <img className="brand-logo" src={logo} alt="" />
        </a>
        <nav className="main-nav" aria-label="Navegación principal">
          <a className="nav-active" href="#inicio">Inicio</a>
          <div
            className={`nav-dropdown${isSinglesMenuDismissed ? ' is-dismissed' : ''}`}
            onMouseLeave={() => setIsSinglesMenuDismissed(false)}
            onFocus={() => setIsSinglesMenuDismissed(false)}
          >
            <a
              href="#productos"
              onClick={() => {
                setIsSinglesMenuDismissed(true)
                selectProductType('cards')
              }}
            >
              Singles
            </a>
            <div className="nav-dropdown-menu" aria-label="Elegir juego de Singles">
              <button
                aria-pressed={cardGame === 'magic'}
                onClick={() => {
                  setIsSinglesMenuDismissed(true)
                  selectProductType('cards')
                  selectCardGame('magic')
                  document.getElementById('productos')?.scrollIntoView({ behavior: 'smooth' })
                }}
                type="button"
              >
                Magic: The Gathering
              </button>
              <button
                aria-pressed={cardGame === 'pokemon'}
                onClick={() => {
                  setIsSinglesMenuDismissed(true)
                  selectProductType('cards')
                  selectCardGame('pokemon')
                  document.getElementById('productos')?.scrollIntoView({ behavior: 'smooth' })
                }}
                type="button"
              >
                Pokémon
              </button>
            </div>
          </div>
          <div
            className={`nav-dropdown${isSealedMenuDismissed ? ' is-dismissed' : ''}`}
            onMouseLeave={() => setIsSealedMenuDismissed(false)}
            onFocus={() => setIsSealedMenuDismissed(false)}
          >
            <a
              href="#productos"
              onClick={() => {
                setIsSealedMenuDismissed(true)
                selectProductType('sealed')
              }}
            >
              Producto sellado
            </a>
            <div className="nav-dropdown-menu" aria-label="Elegir juego de producto sellado">
              <button
                aria-pressed={sealedGame === 'magic'}
                onClick={() => {
                  setIsSealedMenuDismissed(true)
                  selectProductType('sealed')
                  selectSealedGame('magic')
                  document.getElementById('productos')?.scrollIntoView({ behavior: 'smooth' })
                }}
                type="button"
              >
                Magic: The Gathering
              </button>
              <button
                aria-pressed={sealedGame === 'pokemon'}
                onClick={() => {
                  setIsSealedMenuDismissed(true)
                  selectProductType('sealed')
                  selectSealedGame('pokemon')
                  document.getElementById('productos')?.scrollIntoView({ behavior: 'smooth' })
                }}
                type="button"
              >
                Pokémon
              </button>
            </div>
          </div>
          <a href="#horarios">Horarios</a>
          <a href="#comunidad">Comunidad</a>
        </nav>
        <div className="header-actions">
          <form
            className="search-box"
            onSubmit={(event) => {
              event.preventDefault()
              document.getElementById('productos')?.scrollIntoView({ behavior: 'smooth' })
            }}
          >
            <Icon name="search" size={18} />
            <input
              aria-label="Buscar cartas o productos"
              onChange={(event) => {
                loadMoreController.current?.abort()
                setQuery(event.target.value)
                setInventoryCards([])
                setInventoryTotal(0)
                setInventoryPage(1)
                setInventoryLoading(true)
                setLoadingMore(false)
                setInventoryError('')
              }}
              maxLength={100}
              placeholder="Buscar cartas, singles, sobres o decks..."
              type="search"
              value={query}
            />
            <kbd>/</kbd>
          </form>
          <button
            aria-label={signedIn
              ? isSigningOut || isSignOutPending
                ? 'Cerrando sesión'
                : `Cerrar sesión de ${signedInUser?.fullName || signedInUser?.username || 'tu cuenta'}`
              : 'Ingresar'}
            className={`icon-button account-button${isSigningOut ? ' account-signing-out' : ''}`}
            disabled={isSigningOut || isSignOutPending}
            onClick={signedIn ? onSignOut : onSignIn}
            type="button"
          >
            <Icon name="user" />
            <span>
              {isSigningOut || isSignOutPending ? 'Cerrando sesión…' : signedIn ? 'Cerrar sesión' : 'Ingresar'}
            </span>
          </button>
          {(signedInUser?.role === 'admin' || signedInUser?.role === 'cashier') && (
            <button
              className="icon-button"
              onClick={onOpenAdmin}
              type="button"
            >
              {signedInUser.role === 'admin' ? 'Administrar TCG' : 'Punto de venta'}
            </button>
          )}
          <button
            aria-label={`Carrito, ${cartCount} productos`}
            className="icon-button cart-button"
            onClick={onOpenCart}
            type="button"
          >
            <Icon name="bag" />
            <span className="cart-count">{cartCount}</span>
          </button>
        </div>
      </header>

      {authError && (
        <div className="auth-session-message" role="alert">
          <span>{authError}</span>
          <button aria-label="Cerrar aviso" onClick={onClearAuthError} type="button">×</button>
        </div>
      )}
      {paymentNotice && (
        <div className="payment-session-message" role="status">
          {paymentNotice}
        </div>
      )}

      <main id="inicio">
        <section className="hero">
          <div className="hero-grain" />
          <div className="hero-copy">
            <p className="eyebrow"><span /> TU PRÓXIMA GRAN JUGADA COMIENZA AQUÍ</p>
            <h1>Encuentra tu<br /><em>leyenda.</em></h1>
            <p className="hero-description">
              Cartas que cuentan historias. Sets para abrir nuevos mundos.
              Todo lo que necesitas para tu próxima partida.
            </p>
            <div className="hero-actions">
              <a className="button button-gold" href="#productos">
                Explorar colección <Icon name="arrow" size={17} />
              </a>

            </div>
            <div className="hero-proof">
              <div aria-hidden="true" className="proof-avatars">
                <span className="proof-avatar">
                  <svg viewBox="0 0 40 40">
                    <circle cx="20" cy="20" r="20" fill="#c7d8d1" />
                    <path d="M4 40c1-8 7-12 16-12s15 4 16 12" fill="#4a6470" />
                    <path d="M11 18c0-8 4-12 10-12s9 5 9 12v4H11z" fill="#453b36" />
                    <ellipse cx="20" cy="20" rx="8" ry="10" fill="#d99d78" />
                    <path d="M12 17c1-8 5-11 10-11s8 3 9 9c-4-1-7-4-9-6-2 4-5 6-10 8" fill="#453b36" />
                    <path d="M17 21h.1m6 0h.1" stroke="#382d29" strokeLinecap="round" strokeWidth="1.5" />
                  </svg>
                </span>
                <span className="proof-avatar">
                  <svg viewBox="0 0 40 40">
                    <circle cx="20" cy="20" r="20" fill="#dfc5ae" />
                    <path d="M3 40c1-8 7-12 17-12s15 4 17 12" fill="#99724e" />
                    <path d="M10 19c0-9 4-13 10-13 7 0 11 5 10 14l-2 5H12z" fill="#292b32" />
                    <ellipse cx="20" cy="20" rx="8" ry="10" fill="#8d513a" />
                    <path d="M12 17c0-8 4-12 9-12 6 0 10 4 10 11-4-1-8-4-10-7-2 4-5 6-9 8" fill="#292b32" />
                    <path d="M17 21h.1m6 0h.1" stroke="#301d18" strokeLinecap="round" strokeWidth="1.5" />
                  </svg>
                </span>
                <span className="proof-avatar">
                  <svg viewBox="0 0 40 40">
                    <circle cx="20" cy="20" r="20" fill="#c9cbe0" />
                    <path d="M3 40c1-8 7-12 17-12s15 4 17 12" fill="#6a637f" />
                    <path d="M10 19c0-9 4-13 10-13 7 0 11 5 10 14l-2 5H12z" fill="#8d5b39" />
                    <ellipse cx="20" cy="20" rx="8" ry="10" fill="#efc49e" />
                    <path d="M12 17c0-8 4-12 9-12 6 0 10 4 10 11-4-1-8-4-10-7-2 4-5 6-9 8" fill="#8d5b39" />
                    <path d="M17 21h.1m6 0h.1" stroke="#382d29" strokeLinecap="round" strokeWidth="1.5" />
                  </svg>
                </span>
              </div>
              <p>+2400 coleccionistas encontraron su leyenda</p>
            </div>
          </div>
          <div
            aria-label="Cartas de Spider-Man, Yamato y Pikachu"
            className="hero-visual"
            role="img"
          >
            <div className="orbit orbit-one" />
            <div className="orbit orbit-two" />
            {heroCards.map((card, index) => {
              const leftCardIndex = (frontCardIndex + heroCards.length - 1) % heroCards.length
              const position = index === frontCardIndex
                ? 'center'
                : index === leftCardIndex
                  ? 'left'
                  : 'right'

              return (
                <div
                  aria-hidden="true"
                  className={`floating-card hero-card-slot hero-card-slot-${position} card-${card.id}`}
                  key={`${card.inventory_type || 'card'}:${card.id}`}
                >
                  <div className="hero-card-motion">
                    <img alt="" className="hero-card-image" src={card.image} />
                  </div>
                </div>
              )
            })}

          </div>

        </section>

        <section className="category-strip" id="colecciones">
          <div>
            <span className="section-kicker">ELIGE TU CAMINO</span>
            <h2>¿Qué estás buscando?</h2>
          </div>
          <div className="category-list">
            {categories.map((category, index) => (
              <button
                aria-pressed={
                  index === 2
                    ? activeProductCategory === 'commander'
                    : index === 3
                      ? activeProductType === 'accessories'
                      : undefined
                }
                className={`category-tile category-${index + 1}`}
                key={category}
                onClick={() => {
                  if (index === 0) selectProductType('cards')
                  if (index === 1) selectProductType('sealed')
                  if (index === 2) selectProductType('sealed', 'commander')
                  if (index === 3) selectProductType('accessories')
                  document.getElementById('productos')?.scrollIntoView({ behavior: 'smooth' })
                }}
                type="button"
              >
                <span className="category-symbol">{['✧', '▧', '♜', '◈'][index]}</span>
                <span><b>{category}</b><small>{['Cartas individuales', 'Booster boxes y más', 'Arma tu próximo deck', 'Todo para proteger'][index]}</small></span>
                <Icon name="arrow" size={16} />
              </button>
            ))}
          </div>
        </section>

        <section className="products-section" id="productos">
          <div className="section-heading">
            <div>
              <span className="section-kicker">
                {activeProductCategory === 'commander'
                  ? 'DECKS COMMANDER'
                  : activeProductType === 'sealed'
                    ? 'PRODUCTOS SELLADOS'
                    : activeProductType === 'accessories'
                      ? 'ACCESORIOS'
                      : cardGame === 'pokemon'
                        ? 'POKÉMON SINGLES'
                        : 'CARTAS EN INVENTARIO'}
              </span>
              <h2>
                {activeProductCategory === 'commander'
                  ? <>Encuentra tu próximo <em>deck Commander</em></>
                  : activeProductType === 'sealed'
                    ? <>Encuentra tu próximo <em>producto</em></>
                    : activeProductType === 'accessories'
                      ? <>Encuentra tus próximos <em>accesorios</em></>
                      : <>Encuentra tu próxima <em>carta</em></>}
              </h2>
            </div>

          </div>
          <div className="filter-row">
            <div aria-label="Tipo de producto" className="filter-tabs" role="group">
              <button
                aria-pressed={activeProductType === 'cards'}
                className={activeProductType === 'cards' ? 'filter-active' : ''}
                onClick={() => selectProductType('cards')}
                type="button"
              >
                Singles
              </button>
              <button
                aria-pressed={activeProductType === 'sealed'}
                className={activeProductType === 'sealed' ? 'filter-active' : ''}
                onClick={() => selectProductType('sealed')}
                type="button"
              >
                Sellado
              </button>
              <button
                aria-pressed={activeProductType === 'accessories'}
                className={activeProductType === 'accessories' ? 'filter-active' : ''}
                onClick={() => selectProductType('accessories')}
                type="button"
              >
                Accesorios
              </button>
            </div>
            {activeProductType !== 'accessories' && <label className="inventory-game-select">
              <span>{activeProductType === 'sealed' ? 'Producto sellado de' : 'Singles de'}</span>
              <select
                aria-label={`Selecciona el TCG de ${activeProductType === 'sealed' ? 'producto sellado' : 'Singles'}`}
                onChange={(event) => (
                  activeProductType === 'sealed'
                    ? selectSealedGame(event.target.value)
                    : selectCardGame(event.target.value)
                )}
                value={activeProductType === 'sealed' ? sealedGame : cardGame}
              >
                <option value="magic">Magic: The Gathering</option>
                <option value="pokemon">Pokémon</option>
              </select>
            </label>}
            <span aria-live="polite" className="result-count">
              {inventoryLoading
                ? 'Cargando productos...'
                : `${inventoryTotal} ${activeProductCategory === 'commander'
                  ? 'decks Commander'
                  : activeProductType === 'sealed'
                    ? 'productos'
                    : activeProductType === 'accessories'
                      ? 'accesorios'
                      : 'cartas'
                }`}
            </span>
          </div>
          {inventoryLoading ? (
            <div className="empty-results" role="status">
              <p>Cargando inventario...</p>
            </div>
          ) : inventoryError && inventoryCards.length === 0 ? (
            <div className="empty-results" role="alert">
              <Icon name="search" size={24} />
              <p>{inventoryError}</p>
              <button
                onClick={() => {
                  setInventoryLoading(true)
                  setInventoryError('')
                  setReloadInventory((count) => count + 1)
                }}
                type="button"
              >
                Reintentar
              </button>
            </div>
          ) : inventoryCards.length > 0 ? (
            <>
              <div className="product-grid">
                {inventoryCards.map((card) => (
                  <InventoryCard
                    cartQuantity={cartQuantityById.get(
                      `${card.inventory_type || 'card'}:${card.id}`,
                    ) || 0}
                    key={card.id}
                    card={card}
                    onAdd={addToCart}
                  />
                ))}
              </div>
              {inventoryError && (
                <div className="inventory-load-error" role="alert">
                  <span>{inventoryError}</span>
                  <button disabled={loadingMore} onClick={loadMoreCards} type="button">
                    Reintentar
                  </button>
                </div>
              )}
              {inventoryCards.length < inventoryTotal && (
                <button
                  className="inventory-load-more"
                  disabled={loadingMore}
                  onClick={loadMoreCards}
                  type="button"
                >
                  {loadingMore
                    ? 'Cargando...'
                    : `Cargar más ${activeProductType === 'cards' ? 'cartas' : 'productos'}`}
                </button>
              )}
            </>
          ) : (
            <div className="empty-results" role="status">
              <Icon name="search" size={24} />
              <p>
                {query.trim()
                  ? 'No encontramos productos con esa búsqueda.'
                  : activeProductCategory === 'commander'
                    ? 'Aún no hay decks Commander disponibles.'
                    : activeProductType === 'sealed'
                      ? 'Aún no hay productos sellados disponibles.'
                      : activeProductType === 'accessories'
                        ? 'Aún no hay accesorios disponibles.'
                        : cardGame === 'pokemon'
                          ? 'Aún no hay cartas Pokémon disponibles en el inventario.'
                          : 'Aún no hay cartas agregadas al inventario.'}
              </p>
              {query.trim() && (
                <button onClick={() => setQuery('')} type="button">
                  Limpiar búsqueda
                </button>
              )}
            </div>
          )}
        </section>

        <section className="schedule-section" id="horarios" aria-labelledby="schedule-title">
          <header className="schedule-heading">
            <span className="section-kicker">ENCUENTRA TU MESA</span>
            <h2 id="schedule-title">Horarios de juego</h2>
            <p>Una semana llena de partidas, comunidad y nuevos retos.</p>
          </header>
          <div className="schedule-list">
            {weeklySchedule.map(({ day, abbreviation, events }) => (
              <article className="schedule-day" key={day}>
                <h3>
                  <span className="schedule-day-abbreviation">{abbreviation}</span>
                  <span className="schedule-day-name">{day}</span>
                </h3>
                <ul className="schedule-events">
                  {events.map(({ game, logo: gameLogo, logoType, time }) => (
                    <li
                      className={`schedule-event${logoType === 'one-piece' ||
                        logoType === 'pokemon' ||
                        logoType === 'gundam'
                        ? ' schedule-event-spaced'
                        : ''
                        }`}
                      key={`${game}-${time}`}
                    >
                      <img
                        alt={game}
                        className={`schedule-logo${logoType ? ` schedule-logo-${logoType}` : ''}`}
                        src={gameLogo}
                      />
                      <span className="schedule-time">{time}</span>
                    </li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        </section>

        <section className="community-banner" id="comunidad">
          <div className="community-emblem"><span>✦</span></div>
          <div>
            <span className="section-kicker">MÁS QUE UNA TIENDA</span>
            <h2>El juego se disfruta <em>en comunidad.</em></h2>
            <p>Descubre eventos, comparte estrategias y encuentra a tu próximo compañero de mesa.</p>
          </div>
          <a className="button button-outline" href="https://www.facebook.com/thebasetcg/?locale=es_LA" target="_blank">Conócenos <Icon name="arrow" size={16} /></a>
          {communityImages.length > 0 && (
            <div
              aria-label="Galería de fotos de la comunidad The Base"
              aria-roledescription="carrusel"
              className="community-banner-gallery"
              role="region"
            >
              <div className="gallery-track-container">
                <div
                  className="gallery-track"
                  style={{ '--gallery-duration': `${communityImages.length * 4.5}s` }}
                >
                  {[0, 1].map((group) => (
                    <div
                      aria-hidden={group === 1}
                      className="gallery-group"
                      key={group}
                    >
                      {communityImages.map((image, index) => (
                        <figure className="gallery-card" key={image.path}>
                          <img
                            alt={group === 0 ? image.alt : ''}
                            aria-hidden={group === 1}
                            decoding="async"
                            loading="lazy"
                            src={image.src}
                          />
                        </figure>
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </section>
      </main>

      <footer className="site-footer">
        <a className="brand" href="#inicio" aria-label="The Base, inicio">
          <img className="brand-logo" src={logo} alt="" />
        </a>
        <p>Hecho para quienes viven el juego. <span>© 2026 The Base</span></p>
      </footer>
      <a
        aria-label="Solicitar ayuda por WhatsApp al 664 725 3499"
        className="whatsapp-help-button"
        href="https://wa.me/526647253499?text=Hola%2C%20necesito%20ayuda%20con%20The%20Base."
        rel="noopener noreferrer"
        target="_blank"
      >
        <span aria-hidden="true" className="whatsapp-help-icon">
          <svg viewBox="0 0 32 32" fill="currentColor">
            <path d="M16.02 3.2A12.78 12.78 0 0 0 5.14 22.68L3.5 28.5l5.97-1.57A12.8 12.8 0 1 0 16.02 3.2Zm0 23.35c-2.05 0-4.06-.55-5.82-1.6l-.42-.25-3.45.91.92-3.36-.27-.44a10.53 10.53 0 1 1 9.04 4.74Zm5.78-7.89c-.32-.16-1.9-.94-2.2-1.05-.3-.11-.51-.16-.72.16-.21.32-.83 1.05-1.02 1.27-.19.22-.38.24-.7.08-.32-.16-1.36-.5-2.59-1.6-.96-.86-1.6-1.92-1.79-2.24-.19-.32-.02-.49.14-.65.14-.14.32-.38.48-.57.16-.19.21-.32.32-.54.11-.22.05-.41-.03-.57-.08-.16-.72-1.73-.99-2.37-.26-.62-.52-.54-.72-.55h-.62c-.22 0-.57.08-.86.41-.3.32-1.13 1.1-1.13 2.67s1.16 3.1 1.32 3.32c.16.22 2.28 3.48 5.52 4.88.77.33 1.37.53 1.84.68.77.24 1.47.21 2.02.13.62-.09 1.9-.78 2.17-1.54.27-.76.27-1.41.19-1.54-.08-.13-.29-.21-.61-.38Z" />
          </svg>
        </span>
        <span>Ayuda por WhatsApp</span>
      </a>
      {notice && <div className="toast" role="status"><Icon name="check" size={17} />{notice}</div>}
    </div>
  )
}

export default Dashboard

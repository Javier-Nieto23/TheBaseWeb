import { useMemo, useState } from 'react'
import logo from '../images/logo.png'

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

const products = [
  {
    name: 'Sheoldred, the Apocalypse',
    set: 'Dominaria United · Mythic Rare',
    price: 64.9,
    category: 'Singles',
    art: 'sheoldred',
    badge: 'MÁS BUSCADA',
    color: 'Negra',
  },
  {
    name: 'The One Ring',
    set: 'The Lord of the Rings · Mythic Rare',
    price: 78.5,
    category: 'Singles',
    art: 'ring',
    badge: 'PRECIO ESPECIAL',
    color: 'Incolora',
  },
  {
    name: 'Modern Horizons 3',
    set: 'Play Booster · Caja de 30 sobres',
    price: 249.99,
    category: 'Sellado',
    art: 'horizon',
    badge: 'NUEVO LANZAMIENTO',
    color: 'Sellado',
  },
  {
    name: 'Commander Masters',
    set: 'Collector Booster · Sobre',
    price: 42.0,
    category: 'Sellado',
    art: 'commander',
    badge: 'ÚLTIMAS PIEZAS',
    color: 'Sellado',
  },
]

const categories = ['Todo', 'Singles', 'Sellado', 'Commander', 'Accesorios']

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

function ProductArtwork({ art }) {
  return (
    <div className={`product-art art-${art}`} aria-hidden="true">
      <div className="art-glow" />
      <div className="art-sigil">✦</div>
      <div className="art-caption">THE GATHERING</div>
      <div className="art-title">
        {art === 'sheoldred' && 'DOMINARIA'}
        {art === 'ring' && 'THE ONE RING'}
        {art === 'horizon' && 'HORIZONS III'}
        {art === 'commander' && 'COMMANDER'}
      </div>
      <div className="art-bottom-line" />
    </div>
  )
}

function ProductCard({ product, onAdd }) {
  return (
    <article className="product-card">
      <div className="product-image-wrap">
        <ProductArtwork art={product.art} />
        <span className="product-badge">{product.badge}</span>
        <button
          aria-label={`Agregar ${product.name} al carrito`}
          className="quick-add"
          onClick={() => onAdd(product)}
          type="button"
        >
          +
        </button>
      </div>
      <div className="product-info">
        <p className="product-set">{product.set}</p>
        <h3>{product.name}</h3>
        <div className="product-meta">
          <span>{product.color}</span>
          <strong>${product.price.toFixed(2)} <small>USD</small></strong>
        </div>
      </div>
    </article>
  )
}

function Dashboard({ signedIn, onSignIn }) {
  const [activeCategory, setActiveCategory] = useState('Todo')
  const [query, setQuery] = useState('')
  const [cartCount, setCartCount] = useState(0)
  const [notice, setNotice] = useState('')

  const filteredProducts = useMemo(() => {
    const search = query.trim().toLowerCase()
    return products.filter((product) => {
      const matchesCategory =
        activeCategory === 'Todo' ||
        activeCategory === product.category ||
        (activeCategory === 'Commander' && product.name.includes('Commander'))
      const matchesSearch =
        !search ||
        `${product.name} ${product.set} ${product.category}`
          .toLowerCase()
          .includes(search)
      return matchesCategory && matchesSearch
    })
  }, [activeCategory, query])

  function addToCart(product) {
    setCartCount((count) => count + 1)
    setNotice(`${product.name} se agregó a tu carrito`)
    window.setTimeout(() => setNotice(''), 2600)
  }

  return (
    <div className="storefront">
      <div className="announcement">
        <Icon name="spark" size={15} />
        <span>Envío gratis en pedidos mayores a $100 USD</span>
        <span className="announcement-divider">·</span>
        <span>Tu próxima carta favorita está aquí</span>
      </div>

      <header className="site-header">
        <a className="brand" href="#inicio" aria-label="The Base, inicio">
          <img className="brand-logo" src={logo} alt="" />
        </a>
        <nav className="main-nav" aria-label="Navegación principal">
          <a className="nav-active" href="#inicio">Inicio</a>
          <a href="#productos" onClick={() => setActiveCategory('Singles')}>Singles</a>
          <a href="#productos" onClick={() => setActiveCategory('Sellado')}>Producto sellado</a>
          <a href="#colecciones">Colecciones</a>
          <a href="#comunidad">Comunidad</a>
        </nav>
        <div className="header-actions">
          <label className="search-box">
            <Icon name="search" size={18} />
            <input
              aria-label="Buscar cartas o productos"
              onChange={(event) => {
                setQuery(event.target.value)
                document.getElementById('productos')?.scrollIntoView({ behavior: 'smooth' })
              }}
              placeholder="Buscar cartas, sets..."
              value={query}
            />
            <kbd>/</kbd>
          </label>
          <button className="icon-button account-button" onClick={onSignIn} type="button">
            <Icon name="user" />
            <span>{signedIn ? 'Mi cuenta' : 'Ingresar'}</span>
          </button>
          <button
            aria-label={`Carrito, ${cartCount} productos`}
            className="icon-button cart-button"
            onClick={() => setNotice(cartCount ? `Tienes ${cartCount} producto${cartCount > 1 ? 's' : ''} en tu carrito` : 'Tu carrito está vacío')}
            type="button"
          >
            <Icon name="bag" />
            <span className="cart-count">{cartCount}</span>
          </button>
        </div>
      </header>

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
              <a className="button button-quiet" href="#colecciones">Ver novedades</a>
            </div>
            <div className="hero-proof">
              <div className="proof-avatars"><span>✦</span><span>◈</span><span>◎</span></div>
              <p><strong>+2,400</strong> jugadores ya encontraron su carta</p>
            </div>
          </div>
          <div className="hero-visual" aria-label="Colección de cartas de Magic: The Gathering">
            <div className="orbit orbit-one" />
            <div className="orbit orbit-two" />
            <div className="floating-card card-back"><span>✦</span></div>
            <div className="floating-card card-left">
              <div className="mini-art art-commander"><span>✦</span></div>
              <div className="mini-lines" />
            </div>
            <div className="floating-card card-main">
              <div className="card-frame-top"><span>MYTHIC RARE</span><b>✧ ✧</b></div>
              <div className="card-main-art">
                <span className="card-art-symbol">✦</span>
                <span className="card-art-sun" />
              </div>
              <div className="card-main-copy">
                <b>THE GATHERING</b>
                <span>“La magia siempre encuentra el camino.”</span>
              </div>
            </div>
            <div className="floating-card card-right">
              <div className="mini-art art-horizon"><span>✺</span></div>
              <div className="mini-lines" />
            </div>
            <div className="hero-sticker"><span>✦</span><small>EL MULTIVERSO<br />TE ESPERA</small></div>
          </div>
          <div className="hero-index"><span>01</span> / 03 <i /></div>
        </section>

        <section className="category-strip" id="colecciones">
          <div>
            <span className="section-kicker">ELIGE TU CAMINO</span>
            <h2>¿Qué estás buscando?</h2>
          </div>
          <div className="category-list">
            {categories.slice(1).map((category, index) => (
              <button
                className={`category-tile category-${index + 1}`}
                key={category}
                onClick={() => {
                  setActiveCategory(category)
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
              <span className="section-kicker">SELECCIÓN DE LA SEMANA</span>
              <h2>Hallazgos <em>destacados</em></h2>
            </div>
            <a className="text-link" href="#productos" onClick={() => setActiveCategory('Todo')}>
              Ver toda la colección <Icon name="arrow" size={16} />
            </a>
          </div>
          <div className="filter-row">
            <div className="filter-tabs" aria-label="Filtrar productos">
              {categories.map((category) => (
                <button
                  aria-pressed={activeCategory === category}
                  className={activeCategory === category ? 'filter-active' : ''}
                  key={category}
                  onClick={() => setActiveCategory(category)}
                  type="button"
                >
                  {category}
                </button>
              ))}
            </div>
            <span className="result-count">{filteredProducts.length} productos</span>
          </div>
          {filteredProducts.length > 0 ? (
            <div className="product-grid">
              {filteredProducts.map((product) => (
                <ProductCard key={product.name} onAdd={addToCart} product={product} />
              ))}
            </div>
          ) : (
            <div className="empty-results">
              <Icon name="search" size={24} />
              <p>No encontramos productos con esa búsqueda.</p>
              <button onClick={() => { setQuery(''); setActiveCategory('Todo') }} type="button">Limpiar filtros</button>
            </div>
          )}
        </section>

        <section className="community-banner" id="comunidad">
          <div className="community-emblem"><span>✦</span></div>
          <div>
            <span className="section-kicker">MÁS QUE UNA TIENDA</span>
            <h2>El juego se disfruta <em>en comunidad.</em></h2>
            <p>Descubre eventos, comparte estrategias y encuentra a tu próximo compañero de mesa.</p>
          </div>
          <a className="button button-outline" href="mailto:hola@manamarket.example">Conócenos <Icon name="arrow" size={16} /></a>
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
                          <figcaption>
                            COMUNIDAD <span>·</span> {String(index + 1).padStart(2, '0')}
                          </figcaption>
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
        <a href="mailto:hola@manamarket.example">¿Necesitas ayuda?</a>
      </footer>
      {notice && <div className="toast" role="status"><Icon name="check" size={17} />{notice}</div>}
    </div>
  )
}

export default Dashboard

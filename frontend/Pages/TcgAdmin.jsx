import { useEffect, useState } from 'react'
import { apiFetch } from '../api.js'
import './TcgAdmin.css'

const productTypes = ['Booster Box', 'Booster Pack', 'Bundle', 'Deck', 'ETB', 'Otro']

async function fetchJson(path, options) {
  const response = await apiFetch(path, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(data.error || `La solicitud falló (HTTP ${response.status}).`)
  }
  return data
}

function normalizeSearchText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('es-MX')
}

function StockControls({ product, onSave, onToggle, busy }) {
  const [priceMxn, setPriceMxn] = useState(product.price_mxn || '')
  const [quantity, setQuantity] = useState(product.quantity ?? 0)

  return (
    <div className="tcg-stock-controls">
      <form
        className="tcg-stock-form"
        onSubmit={(event) => {
          event.preventDefault()
          onSave(product.id, priceMxn, Number(quantity))
        }}
      >
        <label>
          Precio MXN
          <input
            min="0.01"
            onChange={(event) => setPriceMxn(event.target.value)}
            required
            step="0.01"
            type="number"
            value={priceMxn}
          />
        </label>
        <label>
          Existencias
          <input
            min="0"
            onChange={(event) => setQuantity(event.target.value)}
            required
            step="1"
            type="number"
            value={quantity}
          />
        </label>
        <button disabled={busy} type="submit">
          {product.inventory_id ? 'Guardar stock' : 'Agregar al inventario'}
        </button>
      </form>
      {product.inventory_id && (
        <button
          className="tcg-availability-button"
          disabled={busy}
          onClick={() => onToggle(product.inventory_id, !product.active)}
          type="button"
        >
          {product.active ? 'Ocultar de la tienda' : 'Publicar en la tienda'}
        </button>
      )}
    </div>
  )
}

function PokemonStockControls({ card, onSave, busy }) {
  const [priceUsd, setPriceUsd] = useState(card.market_price || '')
  const [quantity, setQuantity] = useState(card.quantity ?? 0)

  return (
    <form
      className="pokemon-stock-form"
      onSubmit={(event) => {
        event.preventDefault()
        onSave(card.uuid, priceUsd, Number(quantity))
      }}
    >
      <label>
        Precio USD
        <input
          min="0.01"
          onChange={(event) => setPriceUsd(event.target.value)}
          required
          step="0.01"
          type="number"
          value={priceUsd}
        />
      </label>
      <label>
        Existencias
        <input
          min="0"
          onChange={(event) => setQuantity(event.target.value)}
          required
          step="1"
          type="number"
          value={quantity}
        />
      </label>
      <button disabled={busy} type="submit">
        {card.inventory_id ? 'Guardar stock' : 'Agregar al inventario'}
      </button>
    </form>
  )
}

function PokemonCatalogPanel() {
  const pageSize = 12
  const [search, setSearch] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [catalog, setCatalog] = useState([])
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [sync, setSync] = useState({ status: 'checking', running: false })

  async function loadCatalog(searchTerm = appliedSearch, pageNumber = page) {
    const parameters = new URLSearchParams({
      page: String(pageNumber),
      limit: String(pageSize),
    })
    if (searchTerm.trim()) parameters.set('search', searchTerm.trim())
    const data = await fetchJson(`/api/admin/pokemon/catalog?${parameters}`)
    setCatalog(data.items)
    setTotal(data.total)
    setPage(data.page)
  }

  useEffect(() => {
    let active = true
    async function loadInitialData() {
      try {
        const [statusResult, catalogResult] = await Promise.all([
          fetchJson('/api/admin/pokemon/catalog/sync-status'),
          fetchJson(`/api/admin/pokemon/catalog?limit=${pageSize}`),
        ])
        if (!active) return
        setSync(statusResult.sync)
        setCatalog(catalogResult.items)
        setTotal(catalogResult.total)
        setError('')
      } catch (requestError) {
        if (active) setError(requestError.message)
      } finally {
        if (active) setLoading(false)
      }
    }

    loadInitialData()
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (!sync.running) return undefined

    let active = true
    let timeout
    async function refreshStatus() {
      try {
        const data = await fetchJson('/api/admin/pokemon/catalog/sync-status')
        if (!active) return
        setSync(data.sync)
        if (
          !data.sync.running
          && (data.sync.status === 'updated' || data.sync.status === 'partial')
        ) {
          await loadCatalog('', 1)
          setAppliedSearch('')
          setSearch('')
        }
      } catch (requestError) {
        if (active) setError(requestError.message)
      }
      if (active && sync.running) timeout = window.setTimeout(refreshStatus, 2500)
    }

    timeout = window.setTimeout(refreshStatus, 1500)
    return () => {
      active = false
      window.clearTimeout(timeout)
    }
  }, [sync.running])

  async function searchCatalog(event) {
    event.preventDefault()
    setLoading(true)
    setError('')
    try {
      await loadCatalog(search, 1)
      setAppliedSearch(search)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setLoading(false)
    }
  }

  async function changePage(nextPage) {
    setLoading(true)
    setError('')
    try {
      await loadCatalog(appliedSearch, nextPage)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setLoading(false)
    }
  }

  async function saveInventory(uuid, priceUsd, quantity) {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await fetchJson('/api/admin/pokemon/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uuid, priceUsd: Number(priceUsd), quantity }),
      })
      await loadCatalog()
      setNotice('Precio en USD y existencias Pokémon guardados.')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSaving(false)
    }
  }

  async function synchronizeCatalog() {
    setError('')
    setNotice('')
    try {
      const data = await fetchJson('/api/admin/pokemon/catalog/sync', { method: 'POST' })
      setSync(data.sync)
      setNotice('Lote Pokémon iniciado. Si el catálogo no termina en este lote, la importación se reanudará automáticamente.')
    } catch (requestError) {
      setError(requestError.message)
    }
  }

  return (
    <section className="tcg-admin-panel pokemon-catalog-panel">
      <div className="tcg-admin-panel-heading">
        <p>SINGLES · POKÉMON</p>
        <h2>Catálogo de cartas Pokémon</h2>
        <span>
          JustTCG Free permite 20 registros por solicitud, 100 solicitudes al día y 1,000 al mes. El backend procesa hasta 25 páginas diarias, guarda el offset para reanudar la carga y después consulta cambios recientes. La lista de juegos también consume una solicitud al iniciar el proceso. Los precios Near Mint normal y foil son referencias; define el precio USD y las existencias para publicar cada carta.
          {sync.lastSyncedAt
            ? ` Última sincronización: ${new Date(sync.lastSyncedAt).toLocaleString('es-MX')} (${sync.lastCardCount} registros procesados).`
            : ' El catálogo aún no se ha sincronizado.'}
        </span>
      </div>
      {!sync.configured && (
        <p className="pokemon-catalog-warning" role="status">
          Añade JUSTTCG_API_KEY a las variables de entorno del backend para sincronizar.
        </p>
      )}
      {error && <div className="tcg-admin-message is-error" role="alert">{error}</div>}
      {notice && <div className="tcg-admin-message" role="status">{notice}</div>}
      {sync.status === 'error' && (
        <p className="tcg-sync-error" role="alert">
          La última sincronización falló: {sync.error || 'revisa los registros del backend.'}
        </p>
      )}
      {sync.nextOffset > 0 && (
        <p className="tcg-admin-message" role="status">
          Progreso guardado: {sync.nextOffset} de {sync.totalCount} registros; continuará en la próxima ventana diaria.
        </p>
      )}
      <div className="pokemon-catalog-actions">
        <button
          className="tcg-sync-button"
          disabled={!sync.configured || sync.running}
          onClick={synchronizeCatalog}
          type="button"
        >
          {sync.running
            ? `Importando ${sync.nextOffset || 0}/${sync.totalCount || '...'} registros...`
            : sync.nextOffset
              ? 'Continuar sincronización Pokémon'
              : 'Sincronizar Pokémon ahora'}
        </button>
        <form className="pokemon-catalog-search" onSubmit={searchCatalog}>
          <input
            aria-label="Buscar carta Pokémon"
            maxLength={100}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar carta o expansión"
            value={search}
          />
          <button disabled={loading} type="submit">Buscar</button>
        </form>
      </div>
      <p className="pokemon-catalog-count">
        {loading ? 'Cargando catálogo...' : `${total} cartas de referencia`}
      </p>
      {loading ? (
        <p className="tcg-admin-empty" role="status">Cargando cartas Pokémon...</p>
      ) : catalog.length === 0 ? (
        <p className="tcg-admin-empty">
          {sync.configured
            ? 'No se encontraron cartas; sincroniza el catálogo o prueba otra búsqueda.'
            : 'El catálogo aparecerá aquí después de configurar JustTCG y sincronizarlo.'}
        </p>
      ) : (
        <>
          <div className="pokemon-catalog-list">
            {catalog.map((card) => (
            <article className="pokemon-catalog-item" key={card.uuid}>
                <div className="tcg-admin-product-image">
                {card.image_url
                  ? <img alt="" loading="lazy" src={card.image_url} />
                  : <span>Sin imagen</span>}
                </div>
                <div className="tcg-admin-product-details">
                  <p>{card.set_name || 'Pokémon TCG'} · {card.rarity || 'Rareza sin dato'}</p>
                  <h3>{card.name}</h3>
                  <span>
                    {card.number || card.card_id || card.uuid}
                    {card.market_price ? ` · Precio actual: $${Number(card.market_price).toFixed(2)} USD` : ''}
                    {card.inventory_id ? ` · En inventario: ${card.quantity}` : ' · Aún no agregada al inventario'}
                  </span>
                </div>
                <PokemonStockControls card={card} busy={saving} onSave={saveInventory} />
              </article>
            ))}
          </div>
          {total > pageSize && (
            <div className="pokemon-catalog-pagination">
              <button disabled={loading || page <= 1} onClick={() => changePage(page - 1)} type="button">
                Anterior
              </button>
              <span>Página {page} de {Math.ceil(total / pageSize)}</span>
              <button
                disabled={loading || page >= Math.ceil(total / pageSize)}
                onClick={() => changePage(page + 1)}
                type="button"
              >
                Siguiente
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}

function TcgAdmin({ onBack }) {
  const [categories, setCategories] = useState([])
  const [catalog, setCatalog] = useState([])
  const [loading, setLoading] = useState(true)
  const [categoriesError, setCategoriesError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const [syncStatus, setSyncStatus] = useState({ running: false, status: 'checking' })
  const [editingId, setEditingId] = useState(null)
  const [referenceSearch, setReferenceSearch] = useState('')
  const [catalogForm, setCatalogForm] = useState({
    tcg: '',
    name: '',
    setName: '',
    productType: productTypes[0],
    description: '',
    imageUrl: '',
  })
  const searchTerms = normalizeSearchText(referenceSearch).trim().split(/\s+/).filter(Boolean)
  const visibleCatalog = searchTerms.length === 0
    ? catalog
    : catalog.filter((product) => {
      const searchableText = normalizeSearchText([
        product.name,
        product.set_name,
        product.product_type,
        product.tcg_name,
        product.external_product_id,
      ].join(' '))
      return searchTerms.every((term) => searchableText.includes(term))
    })

  async function loadCatalog() {
    const data = await fetchJson('/api/admin/tcg/catalog')
    setCatalog(data.items)
  }

  useEffect(() => {
    let active = true

    async function loadData() {
      setLoading(true)
      const [categoriesResult, catalogResult, syncResult] = await Promise.allSettled([
        fetchJson('/api/admin/tcg/categories'),
        fetchJson('/api/admin/tcg/catalog'),
        fetchJson('/api/admin/tcg/catalog/sync-status'),
      ])
      if (!active) return

      if (categoriesResult.status === 'fulfilled') {
        setCategories(categoriesResult.value.categories)
        setCategoriesError('')
        setCatalogForm((current) => ({
          ...current,
          tcg: current.tcg || categoriesResult.value.categories[0]?.id || '',
        }))
      } else {
        setCategoriesError(categoriesResult.reason.message)
      }

      if (catalogResult.status === 'fulfilled') {
        setCatalog(catalogResult.value.items)
        setError('')
      } else {
        setError(catalogResult.reason.message)
      }
      if (syncResult.status === 'fulfilled') {
        setSyncStatus(syncResult.value.sync)
      } else {
        setError(syncResult.reason.message)
      }
      setLoading(false)
    }

    loadData()
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (!syncStatus.running) return undefined

    let active = true
    let timeout
    async function refreshSyncStatus() {
      try {
        const data = await fetchJson('/api/admin/tcg/catalog/sync-status')
        if (!active) return
        setSyncStatus(data.sync)
        if (!data.sync.running && data.sync.status === 'updated') {
          await loadCatalog()
        }
      } catch (requestError) {
        if (active) setError(requestError.message)
      }

      if (active && syncStatus.running) {
        timeout = window.setTimeout(refreshSyncStatus, 2500)
      }
    }

    timeout = window.setTimeout(refreshSyncStatus, 1500)
    return () => {
      active = false
      window.clearTimeout(timeout)
    }
  }, [syncStatus.running])

  function resetForm() {
    setEditingId(null)
    setCatalogForm({
      tcg: categories[0]?.id || '',
      name: '',
      setName: '',
      productType: productTypes[0],
      description: '',
      imageUrl: '',
    })
  }

  async function submitCatalog(event) {
    event.preventDefault()
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const path = editingId
        ? `/api/admin/tcg/catalog/${editingId}`
        : '/api/admin/tcg/catalog'
      await fetchJson(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(catalogForm),
      })
      await loadCatalog()
      setNotice(editingId ? 'Producto actualizado en el catálogo.' : 'Producto agregado al catálogo.')
      resetForm()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSaving(false)
    }
  }

  function editCatalogItem(item) {
    setEditingId(item.id)
    setCatalogForm({
      tcg: item.tcg,
      name: item.name,
      setName: item.set_name || '',
      productType: item.product_type,
      description: item.description || '',
      imageUrl: item.image_url || '',
    })
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  async function saveInventory(catalogId, priceMxn, quantity) {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await fetchJson('/api/admin/tcg/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          catalogId,
          priceMxn: Number(priceMxn),
          quantity,
        }),
      })
      await loadCatalog()
      setNotice('Precio y existencias guardados.')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSaving(false)
    }
  }

  async function toggleAvailability(inventoryId, active) {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await fetchJson(`/api/admin/tcg/inventory/${inventoryId}/availability`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active }),
      })
      await loadCatalog()
      setNotice(active ? 'Producto publicado en la tienda.' : 'Producto oculto de la tienda.')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSaving(false)
    }
  }

  async function synchronizeCatalog() {
    setError('')
    setNotice('')
    try {
      const data = await fetchJson('/api/admin/tcg/catalog/sync', { method: 'POST' })
      setSyncStatus(data.sync)
      setNotice('Sincronización del catálogo iniciada.')
    } catch (requestError) {
      setError(requestError.message)
    }
  }

  return (
    <main className="tcg-admin-page">
      <header className="tcg-admin-header">
        <button className="tcg-admin-back" onClick={onBack} type="button">
          ← Volver a la tienda
        </button>
        <p>THE BASE · ADMINISTRACIÓN</p>
        <h1>Administración de inventario TCG</h1>
        <span>
          Administra las cartas Pokémon sincronizadas desde JustTCG y el catálogo de productos sellados de Magic.
        </span>
      </header>

      {categoriesError && (
        <div className="tcg-admin-message is-error" role="alert">
          No se pudo cargar la categoría de TCGCSV: {categoriesError}
        </div>
      )}
      {error && <div className="tcg-admin-message is-error" role="alert">{error}</div>}
      {notice && <div className="tcg-admin-message" role="status">{notice}</div>}

      <PokemonCatalogPanel />

      <section className="tcg-admin-panel">
        <div className="tcg-admin-panel-heading">
          <p>CATÁLOGO DE REFERENCIA</p>
          <h2>Sincronización del catálogo Magic</h2>
          <span>
            {syncStatus.running
              ? `Cargando grupo ${syncStatus.groupsProcessed || 0} de ${syncStatus.groupsTotal || '...'}; ${syncStatus.productsProcessed || 0} productos sellados encontrados.`
              : syncStatus.lastSyncedAt
                ? `Última sincronización: ${new Date(syncStatus.lastSyncedAt).toLocaleString('es-MX')}. ${syncStatus.lastProductCount} productos revisados.`
                : 'El catálogo aún no se ha sincronizado.'}
          </span>
        </div>
        <button
          className="tcg-sync-button"
          disabled={syncStatus.running}
          onClick={synchronizeCatalog}
          type="button"
        >
          {syncStatus.running ? 'Sincronizando...' : 'Sincronizar ahora'}
        </button>
        {syncStatus.status === 'error' && (
          <p className="tcg-sync-error" role="alert">
            La última sincronización falló: {syncStatus.error || 'revisa los registros del backend.'}
          </p>
        )}
      </section>

      <section className="tcg-admin-panel">
        <div className="tcg-admin-panel-heading">
          <p>CATÁLOGO MANUAL</p>
          <h2>{editingId ? 'Editar producto propio' : 'Agregar producto propio'}</h2>
          <span>Usa este formulario solo para productos que no estén disponibles en el catálogo de TCGCSV.</span>
        </div>
        <form className="tcg-catalog-form" onSubmit={submitCatalog}>
          <label>
            Categoría / TCG
            <select
              onChange={(event) => setCatalogForm({ ...catalogForm, tcg: event.target.value })}
              required
              value={catalogForm.tcg}
            >
              <option value="">Selecciona una categoría</option>
              {categories.map((category) => (
                <option key={category.id} value={category.id}>{category.name}</option>
              ))}
            </select>
          </label>
          <label>
            Nombre del producto
            <input
              maxLength={255}
              onChange={(event) => setCatalogForm({ ...catalogForm, name: event.target.value })}
              required
              value={catalogForm.name}
            />
          </label>
          <label>
            Tipo de producto
            <select
              onChange={(event) => setCatalogForm({ ...catalogForm, productType: event.target.value })}
              required
              value={catalogForm.productType}
            >
              {productTypes.map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          </label>
          <label>
            Set / edición
            <input
              maxLength={255}
              onChange={(event) => setCatalogForm({ ...catalogForm, setName: event.target.value })}
              value={catalogForm.setName}
            />
          </label>
          <label className="tcg-form-wide">
            URL HTTPS de imagen externa
            <input
              maxLength={2048}
              onChange={(event) => setCatalogForm({ ...catalogForm, imageUrl: event.target.value })}
              placeholder="https://..."
              type="url"
              value={catalogForm.imageUrl}
            />
            <small>La imagen se carga desde ese proveedor; no se sube ni almacena en The Base.</small>
          </label>
          <label className="tcg-form-wide">
            Descripción
            <textarea
              maxLength={5000}
              onChange={(event) => setCatalogForm({ ...catalogForm, description: event.target.value })}
              rows={3}
              value={catalogForm.description}
            />
          </label>
          <div className="tcg-form-actions">
            <button disabled={saving || categories.length === 0} type="submit">
              {saving ? 'Guardando...' : editingId ? 'Guardar cambios' : 'Agregar al catálogo'}
            </button>
            {editingId && (
              <button className="tcg-button-secondary" onClick={resetForm} type="button">
                Cancelar edición
              </button>
            )}
          </div>
        </form>
      </section>

      <section className="tcg-admin-panel">
        <div className="tcg-admin-panel-heading">
          <p>INVENTARIO VENDIBLE</p>
          <h2>Productos de referencia</h2>
          <span>Define el precio en MXN y las existencias. El stock se descuenta al iniciar el pago y se restaura si la reserva vence o falla.</span>
        </div>
        <label className="tcg-reference-search">
          <span>Buscar producto de referencia</span>
          <input
            aria-label="Buscar producto sellado de referencia"
            autoComplete="off"
            maxLength={100}
            onChange={(event) => setReferenceSearch(event.target.value)}
            placeholder="Nombre, edición, TCGCSV..."
            type="search"
            value={referenceSearch}
          />
        </label>
        {loading ? (
          <p className="tcg-admin-empty" role="status">Cargando catálogo...</p>
        ) : catalog.length === 0 ? (
          <p className="tcg-admin-empty">Aún no hay productos. Agrega el primero arriba.</p>
        ) : visibleCatalog.length === 0 ? (
          <p className="tcg-admin-empty" role="status">No se encontraron productos de referencia con ese filtro.</p>
        ) : (
          <div className="tcg-admin-products">
            {visibleCatalog.map((product) => (
              <article className="tcg-admin-product" key={product.id}>
                <div className="tcg-admin-product-image">
                  {product.image_url
                    ? <img alt="" loading="lazy" src={product.image_url} />
                    : <span>Sin imagen</span>}
                </div>
                <div className="tcg-admin-product-details">
                  <p>{product.tcg_name} · {product.product_type}</p>
                  <h3>{product.name}</h3>
                  {product.set_name && <span>{product.set_name}</span>}
                  {product.external_product_id ? (
                    <>
                      <span>
                        TCGCSV #{product.external_product_id}
                        {product.market_price_usd !== null && product.market_price_usd !== undefined
                          ? ` · Mercado: ${new Intl.NumberFormat('en-US', {
                            style: 'currency',
                            currency: 'USD',
                          }).format(Number(product.market_price_usd))}`
                          : ' · Sin precio de mercado'}
                      </span>
                      {product.product_url && (
                        <a
                          className="tcg-edit-button"
                          href={product.product_url}
                          rel="noreferrer"
                          target="_blank"
                        >
                          Ver referencia externa
                        </a>
                      )}
                    </>
                  ) : (
                    <button
                      className="tcg-edit-button"
                      onClick={() => editCatalogItem(product)}
                      type="button"
                    >
                      Editar referencia
                    </button>
                  )}
                </div>
                <StockControls
                  busy={saving}
                  onSave={saveInventory}
                  onToggle={toggleAvailability}
                  product={product}
                />
              </article>
            ))}
          </div>
        )}
      </section>
    </main>
  )
}

export default TcgAdmin

import { useEffect, useState } from 'react'
import { apiFetch } from '../api.js'
import logo from '../images/logo.png'
import './TcgAdmin.css'

const productTypes = ['Booster Box', 'Booster Pack', 'Bundle', 'Deck', 'ETB', 'Otro']
const mxnFormatter = new Intl.NumberFormat('es-MX', {
  style: 'currency',
  currency: 'MXN',
})

async function fetchJson(path, options) {
  const response = await apiFetch(path, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(data.error || `La solicitud falló (HTTP ${response.status}).`)
  }
  return data
}

function StockControls({ product, onSave, onToggle, busy }) {
  const [priceMxn, setPriceMxn] = useState(product.price_mxn || '')
  const [quantity, setQuantity] = useState(product.quantity ?? 0)
  const [barcode, setBarcode] = useState(product.barcode || '')

  return (
    <div className="tcg-stock-controls">
      <form
        className="tcg-stock-form"
        onSubmit={(event) => {
          event.preventDefault()
          onSave(product.id, priceMxn, Number(quantity), barcode)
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
        <label>
          Código de barras
          <input
            autoComplete="off"
            maxLength={100}
            onChange={(event) => setBarcode(event.target.value)}
            value={barcode}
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

function formatReferencePrice(price) {
  if (price === null || price === undefined || !Number.isFinite(Number(price))) {
    return 'Sin precio de referencia'
  }
  return `$${Number(price).toFixed(2)} USD`
}

function VariantStockForm({
  cardId,
  foil,
  inventoryId,
  onSave,
  price,
  quantity,
  saving,
}) {
  const [stock, setStock] = useState(quantity ?? 0)
  const hasReferencePrice = price !== null
    && price !== undefined
    && Number.isFinite(Number(price))

  return (
    <form
      className="tcg-single-variant-form"
      onSubmit={(event) => {
        event.preventDefault()
        onSave(cardId, foil, Number(stock))
      }}
    >
      <div className="tcg-single-variant-heading">
        <strong>{foil ? 'Foil' : 'Normal'}</strong>
        <span>{formatReferencePrice(price)}</span>
      </div>
      <label>
        Existencias
        <input
          max="1000000"
          min="0"
          onChange={(event) => setStock(event.target.value)}
          required
          step="1"
          type="number"
          value={stock}
        />
      </label>
      <button disabled={saving || (!hasReferencePrice && Number(stock) > 0)} type="submit">
        {inventoryId ? 'Guardar' : 'Agregar'}
      </button>
    </form>
  )
}

function SingleVariantStockControls({
  cardId,
  foilInventoryId,
  foilPrice,
  foilQuantity,
  normalInventoryId,
  normalPrice,
  normalQuantity,
  onSave,
  saving,
}) {
  return (
    <div className="tcg-single-stock-list">
      <VariantStockForm
        key={`${cardId}:normal:${normalQuantity ?? 0}`}
        cardId={cardId}
        foil={false}
        inventoryId={normalInventoryId}
        onSave={onSave}
        price={normalPrice}
        quantity={normalQuantity}
        saving={saving}
      />
      <VariantStockForm
        key={`${cardId}:foil:${foilQuantity ?? 0}`}
        cardId={cardId}
        foil
        inventoryId={foilInventoryId}
        onSave={onSave}
        price={foilPrice}
        quantity={foilQuantity}
        saving={saving}
      />
    </div>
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
          await loadCatalog('', 1, 'all')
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

  async function saveInventory(uuid, foil, quantity) {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await fetchJson('/api/admin/pokemon/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uuid, foil, quantity }),
      })
      await loadCatalog()
      setNotice(`Existencias de la variante ${foil ? 'Foil' : 'Normal'} guardadas.`)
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
          JustTCG Free permite 20 registros por solicitud, 100 solicitudes al día y 1,000 al mes. El backend procesa hasta 25 páginas diarias, guarda el offset para reanudar la carga y después consulta cambios recientes. La lista de juegos también consume una solicitud al iniciar el proceso. Los precios Near Mint normal y foil son referencias; las existencias de cada variante se administran por separado.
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
                  <span>{card.number || card.card_id || card.uuid}</span>
                </div>
                <SingleVariantStockControls
                  cardId={card.uuid}
                  foilInventoryId={card.foil_inventory_id}
                  foilPrice={card.foil_price}
                  foilQuantity={card.foil_quantity}
                  normalInventoryId={card.normal_inventory_id}
                  normalPrice={card.market_price}
                  normalQuantity={card.normal_quantity}
                  onSave={saveInventory}
                  saving={saving}
                />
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

function MagicCatalogPanel() {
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

  async function loadCatalog(searchTerm = appliedSearch, pageNumber = page) {
    const parameters = new URLSearchParams({
      page: String(pageNumber),
      limit: String(pageSize),
    })
    if (searchTerm.trim()) parameters.set('search', searchTerm.trim())
    const data = await fetchJson(`/api/admin/magic/catalog?${parameters}`)
    setCatalog(data.items)
    setTotal(data.total)
    setPage(data.page)
  }

  useEffect(() => {
    let active = true
    async function loadInitialCatalog() {
      try {
        const data = await fetchJson(`/api/admin/magic/catalog?limit=${pageSize}`)
        if (!active) return
        setCatalog(data.items)
        setTotal(data.total)
        setPage(data.page)
      } catch (requestError) {
        if (active) setError(requestError.message)
      } finally {
        if (active) setLoading(false)
      }
    }

    loadInitialCatalog()
    return () => {
      active = false
    }
  }, [])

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

  async function saveInventory(externalId, foil, quantity) {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await fetchJson('/api/admin/magic/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ externalId, foil, quantity }),
      })
      await loadCatalog()
      setNotice(`Existencias de la variante ${foil ? 'Foil' : 'Normal'} guardadas.`)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="tcg-admin-panel">
      <div className="tcg-admin-panel-heading">
        <p>SINGLES · MAGIC</p>
        <h2>Catálogo de cartas Magic</h2>
        <span>
          Administra por separado las existencias normales y foil. Cada variante usa el precio de referencia correspondiente de Scryfall.
        </span>
      </div>
      {error && <div className="tcg-admin-message is-error" role="alert">{error}</div>}
      {notice && <div className="tcg-admin-message" role="status">{notice}</div>}
      <div className="pokemon-catalog-actions">
        <form className="pokemon-catalog-search" onSubmit={searchCatalog}>
          <input
            aria-label="Buscar carta Magic"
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
        <p className="tcg-admin-empty" role="status">Cargando cartas Magic...</p>
      ) : catalog.length === 0 ? (
        <p className="tcg-admin-empty">No se encontraron cartas; sincroniza el catálogo o prueba otra búsqueda.</p>
      ) : (
        <>
          <div className="pokemon-catalog-list">
            {catalog.map((card) => (
              <article className="pokemon-catalog-item" key={card.external_id}>
                <div className="tcg-admin-product-image">
                  {card.image_normal_url || card.image_url
                    ? <img alt="" loading="lazy" src={card.image_normal_url || card.image_url} />
                    : <span>Sin imagen</span>}
                </div>
                <div className="tcg-admin-product-details">
                  <p>{card.set_name || 'Magic: The Gathering'} · {card.rarity || 'Rareza sin dato'}</p>
                  <h3>{card.name}</h3>
                  <span>{card.collector_number || card.external_id}</span>
                </div>
                <SingleVariantStockControls
                  cardId={card.external_id}
                  foilInventoryId={card.foil_inventory_id}
                  foilPrice={card.foil_price}
                  foilQuantity={card.foil_quantity}
                  normalInventoryId={card.normal_inventory_id}
                  normalPrice={card.market_price}
                  normalQuantity={card.normal_quantity}
                  onSave={saveInventory}
                  saving={saving}
                />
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

const emptyAccessory = {
  sku: '',
  barcode: '',
  name: '',
  description: '',
  imageUrl: '',
  priceMxn: '',
  quantity: 0,
  active: true,
}

function AccessoriesPanel() {
  const pageSize = 12
  const [catalog, setCatalog] = useState([])
  const [search, setSearch] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editingId, setEditingId] = useState(null)
  const [form, setForm] = useState(emptyAccessory)

  async function loadCatalog(searchTerm = appliedSearch, pageNumber = page) {
    const parameters = new URLSearchParams({
      page: String(pageNumber),
      limit: String(pageSize),
    })
    if (searchTerm.trim()) parameters.set('search', searchTerm.trim())
    const data = await fetchJson(`/api/admin/accessories?${parameters}`)
    setCatalog(data.items)
    setTotal(data.total)
    setPage(data.page)
  }

  useEffect(() => {
    let active = true
    async function loadInitialCatalog() {
      try {
        const data = await fetchJson(`/api/admin/accessories?limit=${pageSize}`)
        if (!active) return
        setCatalog(data.items)
        setTotal(data.total)
        setPage(data.page)
      } catch (requestError) {
        if (active) setError(requestError.message)
      } finally {
        if (active) setLoading(false)
      }
    }

    loadInitialCatalog()
    return () => {
      active = false
    }
  }, [])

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

  function editAccessory(accessory) {
    setEditingId(accessory.id)
    setForm({
      sku: accessory.sku,
      barcode: accessory.barcode || '',
      name: accessory.name,
      description: accessory.description || '',
      imageUrl: accessory.image_url || '',
      priceMxn: accessory.price_mxn,
      quantity: accessory.quantity,
      active: accessory.active,
    })
  }

  async function saveAccessory(event) {
    event.preventDefault()
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await fetchJson(
        editingId ? `/api/admin/accessories/${editingId}` : '/api/admin/accessories',
        {
          method: editingId ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...form, priceMxn: Number(form.priceMxn), quantity: Number(form.quantity) }),
        },
      )
      await loadCatalog()
      setEditingId(null)
      setForm(emptyAccessory)
      setNotice(editingId ? 'Accesorio actualizado.' : 'Accesorio agregado al inventario.')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="tcg-admin-panel accessory-admin-panel">
      <div className="tcg-admin-panel-heading">
        <p>CATÁLOGO DE ACCESORIOS</p>
        <h2>{editingId ? 'Editar accesorio' : 'Agregar accesorio'}</h2>
        <span>El precio se administra en MXN. Los accesorios activos aparecen en el POS y en la tienda en línea.</span>
      </div>
      {error && <div className="tcg-admin-message is-error" role="alert">{error}</div>}
      {notice && <div className="tcg-admin-message" role="status">{notice}</div>}
      <form className="tcg-catalog-form accessory-form" onSubmit={saveAccessory}>
        <label>
          SKU
          <input
            autoComplete="off"
            maxLength={80}
            onChange={(event) => setForm({ ...form, sku: event.target.value })}
            required
            value={form.sku}
          />
        </label>
        <label>
          Código de barras
          <input
            autoComplete="off"
            maxLength={100}
            onChange={(event) => setForm({ ...form, barcode: event.target.value })}
            value={form.barcode}
          />
        </label>
        <label>
          Nombre del producto
          <input
            maxLength={255}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
            required
            value={form.name}
          />
        </label>
        <label>
          Precio MXN
          <input
            min="0.01"
            onChange={(event) => setForm({ ...form, priceMxn: event.target.value })}
            required
            step="0.01"
            type="number"
            value={form.priceMxn}
          />
        </label>
        <label>
          Existencias
          <input
            max="1000000"
            min="0"
            onChange={(event) => setForm({ ...form, quantity: event.target.value })}
            required
            step="1"
            type="number"
            value={form.quantity}
          />
        </label>
        <label className="tcg-form-wide">
          URL HTTPS de imagen
          <input
            maxLength={2048}
            onChange={(event) => setForm({ ...form, imageUrl: event.target.value })}
            type="url"
            value={form.imageUrl}
          />
        </label>
        <label className="tcg-form-wide">
          Descripción
          <textarea
            maxLength={5000}
            onChange={(event) => setForm({ ...form, description: event.target.value })}
            rows={3}
            value={form.description}
          />
        </label>
        <label className="accessory-active-toggle">
          <input
            checked={form.active}
            onChange={(event) => setForm({ ...form, active: event.target.checked })}
            type="checkbox"
          />
          Publicar en la tienda y POS
        </label>
        <div className="tcg-form-actions">
          <button disabled={saving} type="submit">
            {saving ? 'Guardando...' : editingId ? 'Guardar cambios' : 'Agregar accesorio'}
          </button>
          {editingId && (
            <button
              className="tcg-button-secondary"
              onClick={() => {
                setEditingId(null)
                setForm(emptyAccessory)
              }}
              type="button"
            >
              Cancelar
            </button>
          )}
        </div>
      </form>
      <div className="accessory-catalog-heading">
        <h3>Inventario de accesorios</h3>
        <form className="tcg-reference-search" onSubmit={searchCatalog}>
          <label>
            <span>Buscar por nombre o SKU</span>
            <input
              maxLength={100}
              onChange={(event) => setSearch(event.target.value)}
              type="search"
              value={search}
            />
          </label>
          <button disabled={loading} type="submit">Buscar</button>
        </form>
      </div>
      {loading ? (
        <p className="tcg-admin-empty" role="status">Cargando accesorios...</p>
      ) : catalog.length === 0 ? (
        <p className="tcg-admin-empty">
          {appliedSearch ? 'No se encontraron accesorios.' : 'Aún no hay accesorios registrados.'}
        </p>
      ) : (
        <div className="tcg-admin-products">
          {catalog.map((accessory) => (
            <article className="tcg-admin-product" key={accessory.id}>
              <div className="tcg-admin-product-image">
                {accessory.image_url
                  ? <img alt="" loading="lazy" src={accessory.image_url} />
                  : <span>Sin imagen</span>}
              </div>
              <div className="tcg-admin-product-details">
                <p>SKU {accessory.sku}{accessory.barcode ? ` · Código ${accessory.barcode}` : ''} · {accessory.active ? 'Publicado' : 'Oculto'}</p>
                <h3>{accessory.name}</h3>
                {accessory.description && <span>{accessory.description}</span>}
                <span>{mxnFormatter.format(Number(accessory.price_mxn))} · {accessory.quantity} unidades</span>
              </div>
              <button
                className="tcg-edit-button"
                onClick={() => editAccessory(accessory)}
                type="button"
              >
                Editar accesorio
              </button>
            </article>
          ))}
        </div>
      )}
      {!loading && total > pageSize && (
        <div className="pokemon-catalog-pagination">
          <button disabled={page <= 1} onClick={() => changePage(page - 1)} type="button">
            Anterior
          </button>
          <span>Página {page} de {Math.ceil(total / pageSize)} · {total} accesorios</span>
          <button
            disabled={page >= Math.ceil(total / pageSize)}
            onClick={() => changePage(page + 1)}
            type="button"
          >
            Siguiente
          </button>
        </div>
      )}
    </section>
  )
}

function CashierManagementPanel() {
  const [search, setSearch] = useState('')
  const [users, setUsers] = useState([])
  const [loading, setLoading] = useState(true)
  const [savingId, setSavingId] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function loadUsers(searchTerm = '') {
    const parameters = new URLSearchParams()
    if (searchTerm.trim()) parameters.set('search', searchTerm.trim())
    const data = await fetchJson(`/api/admin/cashiers?${parameters}`)
    setUsers(data.items)
  }

  useEffect(() => {
    let active = true
    async function loadInitialUsers() {
      try {
        const data = await fetchJson('/api/admin/cashiers')
        if (active) setUsers(data.items)
      } catch (requestError) {
        if (active) setError(requestError.message)
      } finally {
        if (active) setLoading(false)
      }
    }

    loadInitialUsers()
    return () => {
      active = false
    }
  }, [])

  async function searchUsers(event) {
    event.preventDefault()
    setLoading(true)
    setError('')
    try {
      await loadUsers(search)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setLoading(false)
    }
  }

  async function setCashierRole(user, enabled) {
    setSavingId(user.id)
    setError('')
    setNotice('')
    try {
      const data = await fetchJson(`/api/admin/cashiers/${user.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      })
      setUsers((current) => current.map((item) => (
        item.id === user.id ? data.user : item
      )))
      setNotice(enabled
        ? `${user.full_name} ahora puede usar el POS.`
        : `Se revocó el acceso de ${user.full_name} al POS.`)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSavingId(null)
    }
  }

  return (
    <section className="tcg-admin-panel cashier-management-panel">
      <div className="tcg-admin-panel-heading">
        <p>PERSONAL AUTORIZADO</p>
        <h2>Administrar cajeros</h2>
        <span>Autoriza cuentas existentes. El rol Cajero solo permite abrir caja y registrar ventas, no editar inventario.</span>
      </div>
      {error && <div className="tcg-admin-message is-error" role="alert">{error}</div>}
      {notice && <div className="tcg-admin-message" role="status">{notice}</div>}
      <form className="tcg-reference-search" onSubmit={searchUsers}>
        <label>
          <span>Buscar usuario o correo</span>
          <input
            autoComplete="off"
            maxLength={100}
            onChange={(event) => setSearch(event.target.value)}
            type="search"
            value={search}
          />
        </label>
        <button disabled={loading} type="submit">Buscar</button>
      </form>
      {loading ? (
        <p className="tcg-admin-empty" role="status">Cargando usuarios...</p>
      ) : users.length === 0 ? (
        <p className="tcg-admin-empty">No hay cuentas coincidentes.</p>
      ) : (
        <div className="cashier-user-list">
          {users.map((user) => (
            <article className="cashier-user-row" key={user.id}>
              <div>
                <strong>{user.full_name}</strong>
                <span>{user.username} · {user.email || 'Sin correo'}</span>
              </div>
              <button
                disabled={savingId === user.id}
                onClick={() => setCashierRole(user, user.role !== 'cashier')}
                type="button"
              >
                {user.role === 'cashier' ? 'Revocar acceso POS' : 'Autorizar como cajero'}
              </button>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}

function SaleReceipt({ receipt, onPrint }) {
  return (
    <section className="pos-receipt">
      <div className="pos-receipt-heading">
        <p>THE BASE · COMPROBANTE DE VENTA</p>
        <h2>Ticket #{receipt.ticketNumber}</h2>
        <span>{new Date(receipt.createdAt).toLocaleString('es-MX')}</span>
        <span>Cajero: {receipt.cashier}</span>
      </div>
      <div className="pos-receipt-items">
        {receipt.items.map((item, index) => (
          <div className="pos-receipt-row" key={`${item.type}-${item.title}-${index}`}>
            <span>{item.quantity} × {item.title}{item.foil ? ' · Foil' : ''}</span>
            <strong>{mxnFormatter.format(Number(item.totalMxn))}</strong>
          </div>
        ))}
      </div>
      <div className="pos-receipt-total">
        <span>Total de venta</span>
        <strong>{mxnFormatter.format(Number(receipt.totalMxn))}</strong>
      </div>
      <div className="pos-receipt-items">
        {Object.entries(receipt.payments)
          .filter(([, amount]) => Number(amount) > 0)
          .map(([method, amount]) => (
            <div className="pos-receipt-row" key={method}>
              <span>
                {{ cash_mxn: 'Efectivo MXN', cash_usd: 'Efectivo USD', card: 'Tarjeta', transfer: 'Transferencia' }[method]}
                {method === 'card' && receipt.cardLastFour ? ` · termina en ${receipt.cardLastFour}` : ''}
              </span>
              <strong>
                {method === 'cash_usd'
                  ? `$${Number(amount).toFixed(2)} USD`
                  : mxnFormatter.format(Number(amount))}
              </strong>
            </div>
          ))}
      </div>
      {Number(receipt.changeMxn) > 0 && (
        <div className="pos-receipt-total">
          <span>Cambio entregado en MXN</span>
          <strong>{mxnFormatter.format(Number(receipt.changeMxn))}</strong>
        </div>
      )}
      {receipt.exchangeRate && (
        <p className="pos-receipt-rate">
          Tipo de cambio {receipt.exchangeRateSource === 'manual' ? 'manual' : 'Banxico'}
          {receipt.exchangeRateDate ? ` (${receipt.exchangeRateDate})` : ''}: 1 USD = {Number(receipt.exchangeRate).toFixed(4)} MXN
        </p>
      )}
      <button className="pos-print-button" onClick={onPrint} type="button">Imprimir comprobante</button>
    </section>
  )
}

function ClosingReceipt({ receipt, onPrint, onDismiss }) {
  return (
    <section className="pos-receipt pos-closing-receipt">
      <div className="pos-receipt-heading">
        <p>THE BASE · CORTE FINAL DE CAJA</p>
        <h2>Ticket de corte</h2>
        <span>{new Date(receipt.closedAt).toLocaleString('es-MX')}</span>
        <span>Cajero: {receipt.cashier}</span>
      </div>
      <div className="pos-receipt-total">
        <span>Ventas realizadas</span>
        <strong>{receipt.salesCount}</strong>
      </div>
      <div className="pos-receipt-total">
        <span>Total de ventas</span>
        <strong>{mxnFormatter.format(receipt.salesTotalMxn)}</strong>
      </div>
      <h3>Saldo esperado y conteo físico</h3>
      <div className="pos-receipt-row">
        <span>MXN esperado / contado</span>
        <strong>{mxnFormatter.format(Number(receipt.expectedMxn))} / {mxnFormatter.format(Number(receipt.countedMxn))}</strong>
      </div>
      <div className="pos-receipt-row">
        <span>Diferencia MXN</span>
        <strong>{mxnFormatter.format(Number(receipt.differenceMxn))}</strong>
      </div>
      <div className="pos-receipt-row">
        <span>USD esperado / contado</span>
        <strong>${Number(receipt.expectedUsd).toFixed(2)} / ${Number(receipt.countedUsd).toFixed(2)} USD</strong>
      </div>
      <div className="pos-receipt-row">
        <span>Diferencia USD</span>
        <strong>${Number(receipt.differenceUsd).toFixed(2)} USD</strong>
      </div>
      <h3>Retiros registrados</h3>
      <div className="pos-receipt-row">
        <span>MXN</span><strong>{mxnFormatter.format(receipt.withdrawals.MXN || 0)}</strong>
      </div>
      <div className="pos-receipt-row">
        <span>USD</span><strong>${Number(receipt.withdrawals.USD || 0).toFixed(2)} USD</strong>
      </div>
      <div className="pos-receipt-actions">
        <button className="pos-print-button" onClick={onPrint} type="button">Imprimir corte</button>
        <button className="tcg-button-secondary" onClick={onDismiss} type="button">Cerrar ticket</button>
      </div>
    </section>
  )
}

function PointOfSalePanel({ view = 'pos' }) {
  const pageSize = 24
  const [register, setRegister] = useState(null)
  const [catalog, setCatalog] = useState([])
  const [catalogCategory, setCatalogCategory] = useState('all')
  const [search, setSearch] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [registerLoading, setRegisterLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [cart, setCart] = useState([])
  const openingMxn = '300'
  const [exchangeRateMode, setExchangeRateMode] = useState('banxico')
  const [manualExchangeRate, setManualExchangeRate] = useState('')
  const [banxicoRate, setBanxicoRate] = useState(null)
  const [rateError, setRateError] = useState('')
  const [rateLoading, setRateLoading] = useState(false)
  const [cashMxn, setCashMxn] = useState('')
  const [cashUsd, setCashUsd] = useState('')
  const [cardPayment, setCardPayment] = useState('')
  const [cardLastFour, setCardLastFour] = useState('')
  const [transfer, setTransfer] = useState('')
  const [paymentMethods, setPaymentMethods] = useState(['cash_mxn'])
  const [paymentOpen, setPaymentOpen] = useState(false)
  const [saleReceipt, setSaleReceipt] = useState(null)
  const [closingReceipt, setClosingReceipt] = useState(null)
  const [countedMxn, setCountedMxn] = useState('')
  const [countedUsd, setCountedUsd] = useState('')

  async function loadCatalog(
    searchTerm = appliedSearch,
    pageNumber = page,
    category = catalogCategory,
  ) {
    const parameters = new URLSearchParams({
      page: String(pageNumber),
      limit: String(pageSize),
      category,
    })
    if (searchTerm.trim()) parameters.set('search', searchTerm.trim())
    const data = await fetchJson(`/api/pos/catalog?${parameters}`)
    setCatalog(data.items)
    setPage(data.page)
    setTotal(data.total)
  }

  async function refreshRegister() {
    const data = await fetchJson('/api/pos/register')
    setRegister(data.register)
    return data.register
  }

  useEffect(() => {
    let active = true
    async function loadInitialData() {
      try {
        const data = await fetchJson('/api/pos/register')
        if (!active) return
        setRegister(data.register)
        if (data.register) {
          const parameters = new URLSearchParams({
            page: '1',
            limit: String(pageSize),
            category: 'all',
          })
          const catalogData = await fetchJson(`/api/pos/catalog?${parameters}`)
          if (!active) return
          setCatalog(catalogData.items)
          setPage(catalogData.page)
          setTotal(catalogData.total)
        }
      } catch (requestError) {
        if (active) setError(requestError.message)
      } finally {
        if (active) {
          setLoading(false)
          setRegisterLoading(false)
        }
      }
    }

    loadInitialData()
    return () => {
      active = false
    }
  }, [])

  const registerId = register?.id
  useEffect(() => {
    if (!registerId || exchangeRateMode !== 'banxico') return undefined
    let active = true
    async function loadRate() {
      setRateLoading(true)
      setRateError('')
      try {
        const data = await fetchJson('/api/pos/exchange-rate')
        if (active) setBanxicoRate(data)
      } catch (requestError) {
        if (active) {
          setBanxicoRate(null)
          setRateError(requestError.message)
        }
      } finally {
        if (active) setRateLoading(false)
      }
    }

    loadRate()
    return () => {
      active = false
    }
  }, [exchangeRateMode, registerId])

  const effectiveRate = exchangeRateMode === 'manual'
    ? Number(manualExchangeRate)
    : Number(banxicoRate?.rate)
  const rateIsValid = Number.isFinite(effectiveRate) && effectiveRate > 0
  const cartLines = cart.map((item) => {
    const isSingle = item.inventory_type === 'card' || item.inventory_type === 'pokemon'
    const unitPriceCents = isSingle
      ? rateIsValid
        ? Number(item.price_usd) < 1
          ? 1000
          : Math.round(Number(item.price_usd) * effectiveRate * 100)
        : null
      : Math.round(Number(item.price_mxn) * 100)
    return { ...item, unitPriceCents }
  })
  const totalCents = cartLines.reduce((sum, item) => (
    item.unitPriceCents === null ? null : sum === null ? null : sum + item.unitPriceCents * item.cartQuantity
  ), 0)
  const cashMxnCents = Math.round((Number(cashMxn) || 0) * 100)
  const cashUsdCents = Math.round((Number(cashUsd) || 0) * 100)
  const cardCents = Math.round((Number(cardPayment) || 0) * 100)
  const transferCents = Math.round((Number(transfer) || 0) * 100)
  const usdInMxnCents = rateIsValid ? Math.round(cashUsdCents * effectiveRate) : 0
  const remainingCashCents = totalCents === null
    ? null
    : totalCents - cardCents - transferCents
  const changeCents = remainingCashCents === null
    ? null
    : Math.max(0, cashMxnCents + usdInMxnCents - remainingCashCents)
  const isSingleSale = cart.some((item) => item.inventory_type === 'card' || item.inventory_type === 'pokemon')
  const needsRate = isSingleSale || cashUsdCents > 0
  const pendingWithdrawal = Boolean(
    register?.withdrawal_required?.MXN || register?.withdrawal_required?.USD,
  )
  const enoughPayment = totalCents !== null
    && cardCents + transferCents <= totalCents
    && cashMxnCents + usdInMxnCents >= totalCents - cardCents - transferCents
  const changeAvailable = changeCents !== null
    && changeCents <= Math.round(Number(register?.balance_mxn || 0) * 100) + cashMxnCents

  async function openRegister(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const data = await fetchJson('/api/pos/register/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ openingMxn: Number(openingMxn) }),
      })
      setRegister(data.register)
      await loadCatalog('', 1)
      setNotice('Caja abierta con MXN $300.00 de fondo.')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
      setLoading(false)
      setRegisterLoading(false)
    }
  }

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

  async function selectCatalogCategory(category) {
    setCatalogCategory(category)
    setLoading(true)
    setError('')
    try {
      await loadCatalog(appliedSearch, 1, category)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setLoading(false)
    }
  }

  function togglePaymentMethod(method) {
    const selected = paymentMethods.includes(method)
    if (method === 'cash_mxn' && selected && paymentMethods.length === 1) return
    const clearInput = {
      cash_mxn: () => setCashMxn(''),
      cash_usd: () => setCashUsd(''),
      card: () => {
        setCardPayment('')
        setCardLastFour('')
      },
      transfer: () => setTransfer(''),
    }[method]
    if (selected) clearInput()
    setPaymentMethods((current) => (
      selected ? current.filter((item) => item !== method) : [...current, method]
    ))
  }

  function addToSale(product) {
    setCart((current) => {
      const existing = current.find((item) => (
        item.id === product.id && item.inventory_type === product.inventory_type
      ))
      if (!existing) return [...current, { ...product, cartQuantity: 1 }]
      if (existing.cartQuantity >= existing.quantity) return current
      return current.map((item) => (
        item.id === product.id && item.inventory_type === product.inventory_type
          ? { ...item, cartQuantity: item.cartQuantity + 1 }
          : item
      ))
    })
  }

  function changeSaleQuantity(product, quantity) {
    setCart((current) => (
      quantity < 1
        ? current.filter((item) => !(
          item.id === product.id && item.inventory_type === product.inventory_type
        ))
        : current.map((item) => (
          item.id === product.id && item.inventory_type === product.inventory_type
            ? { ...item, cartQuantity: Math.min(quantity, item.quantity) }
            : item
        ))
    ))
  }

  async function completeSale(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const receipt = await fetchJson('/api/pos/sales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: cart.map((item) => ({
            id: item.id,
            type: item.inventory_type,
            quantity: item.cartQuantity,
          })),
          payments: {
            cash_mxn: Number(cashMxn) || 0,
            cash_usd: Number(cashUsd) || 0,
            card: Number(cardPayment) || 0,
            transfer: Number(transfer) || 0,
          },
          cardLastFour,
          exchangeRateMode,
          manualExchangeRate: exchangeRateMode === 'manual' ? Number(manualExchangeRate) : null,
        }),
      })
      setSaleReceipt(receipt)
      setClosingReceipt(null)
      setCart([])
      setCashMxn('')
      setCashUsd('')
      setCardPayment('')
      setCardLastFour('')
      setTransfer('')
      setPaymentMethods(['cash_mxn'])
      setPaymentOpen(false)
      setNotice(`Venta #${receipt.ticketNumber} registrada.`)
      try {
        await Promise.all([refreshRegister(), loadCatalog()])
      } catch (refreshError) {
        setError(`La venta #${receipt.ticketNumber} se registró, pero no se pudo actualizar la pantalla: ${refreshError.message}`)
      }
    } catch (requestError) {
      setError(requestError.message)
      try {
        await refreshRegister()
      } catch (refreshError) {
        setError(`${requestError.message} No se pudo actualizar el saldo de caja: ${refreshError.message}`)
      }
    } finally {
      setBusy(false)
    }
  }

  async function registerWithdrawal(currency) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const data = await fetchJson('/api/pos/register/withdraw', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currency }),
      })
      setRegister(data.register)
      setNotice(`Retiro ${currency} registrado. El saldo se dejó en ${currency === 'MXN' ? '$300.00 MXN' : '$15.00 USD'}.`)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  async function closeRegister(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const receipt = await fetchJson('/api/pos/register/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          countedMxn: Number(countedMxn) || 0,
          countedUsd: Number(countedUsd) || 0,
        }),
      })
      setSaleReceipt(null)
      setClosingReceipt(receipt)
      setRegister(null)
      setCart([])
      setNotice('Corte final registrado. La caja quedó cerrada.')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  const printReceipt = () => window.print()
  const formatMoney = (cents) => cents === null ? '—' : mxnFormatter.format(cents / 100)

  return (
    <section className={`pos-panel ${view === 'catalog' ? 'is-catalog-view' : ''}`}>
      {error && <div className="tcg-admin-message is-error" role="alert">{error}</div>}
      {notice && <div className="tcg-admin-message" role="status">{notice}</div>}
      {saleReceipt && <SaleReceipt receipt={saleReceipt} onPrint={printReceipt} />}
      {closingReceipt && (
        <ClosingReceipt
          onDismiss={() => setClosingReceipt(null)}
          onPrint={printReceipt}
          receipt={closingReceipt}
        />
      )}
      {registerLoading ? (
        <p className="tcg-admin-empty" role="status">Consultando tu caja...</p>
      ) : !register ? (
        <form className="pos-open-card" onSubmit={openRegister}>
          <span className="pos-kicker">APERTURA DE CAJA</span>
          <h3>Inicia tu turno</h3>
          <p>La apertura requiere exactamente MXN $300.00. No se requiere fondo inicial en dólares.</p>
          <label>
            Fondo inicial MXN
            <input min="300" readOnly type="number" value={openingMxn} />
          </label>
          <button disabled={busy} type="submit">
            {busy ? 'Abriendo caja...' : 'Abrir caja con $300 MXN'}
          </button>
        </form>
      ) : (
        <>
          <div className="pos-register-overview">
            <div><span>Fondo MXN</span><strong>{mxnFormatter.format(Number(register.balance_mxn))}</strong></div>
            <div><span>Fondo USD</span><strong>${Number(register.balance_usd).toFixed(2)}</strong></div>
            <div><span>Ventas del turno</span><strong>{register.sales_count} · {mxnFormatter.format(register.sales_total_mxn)}</strong></div>
            <div><span>Turno iniciado</span><strong>{new Date(register.opened_at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}</strong></div>
          </div>
          {pendingWithdrawal && (
            <div className="pos-withdrawal-alert" role="alert">
              <strong>Retiro obligatorio antes de continuar</strong>
              {register.withdrawal_required.MXN && (
                <p>Retira {mxnFormatter.format(Number(register.balance_mxn) - 300)} y deja $300 MXN.
                  <button disabled={busy} onClick={() => registerWithdrawal('MXN')} type="button">Registrar retiro MXN</button>
                </p>
              )}
              {register.withdrawal_required.USD && (
                <p>Retira ${(Number(register.balance_usd) - 15).toFixed(2)} USD y deja $15.
                  <button disabled={busy} onClick={() => registerWithdrawal('USD')} type="button">Registrar retiro USD</button>
                </p>
              )}
            </div>
          )}
          <div className="pos-workspace">
            <div className="pos-catalog-column">
              {view === 'pos' && (
                <section className="pos-hero">
                  <div className="pos-hero-copy">
                    <span>THE BASE · TU TIENDA TCG DE CONFIANZA</span>
                    <h1>Punto de Venta <em>The Base</em></h1>
                    <p>Juega. Colecciona. Vende. Todo lo que necesitas para tu tienda TCG en un solo lugar.</p>
                    <div className="pos-hero-chips"><span>Singles</span><span>Producto sellado</span><span>Accesorios</span></div>
                  </div>
                  <div aria-hidden="true" className="pos-hero-orbit">
                    <span>TCG</span><i>✦</i><b>★</b>
                  </div>
                </section>
              )}
              <section className="pos-catalog">
                <div className="pos-catalog-topline">
                  <div>
                    <span className="pos-kicker">{view === 'catalog' ? 'CATÁLOGO' : 'CATÁLOGO EN VENTA'}</span>
                    <h2>{view === 'catalog' ? 'Explora productos' : 'Productos disponibles'}</h2>
                  </div>
                  <span>{total} productos con existencias</span>
                </div>
                <form className="pos-universal-search" onSubmit={searchCatalog} role="search">
                  <span aria-hidden="true">⌕</span>
                  <input
                    aria-label="Buscar por nombre, código de barras, número de carta o expansión"
                    autoComplete="off"
                    autoFocus={view === 'catalog'}
                    maxLength={100}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Buscar cartas, productos o códigos..."
                    type="search"
                    value={search}
                  />
                  <kbd>Enter</kbd>
                  <button disabled={loading} type="submit">Buscar</button>
                </form>
                <div aria-label="Categorías de TCG" className="pos-tcg-categories" role="tablist">
                  {[
                    { id: 'all', label: 'Todos', mark: '✦' },
                    { id: 'pokemon', label: 'Pokémon', mark: '◉' },
                    { id: 'magic', label: 'Magic', mark: '♠' },
                    { id: 'onepiece', label: 'One Piece', mark: '☠' },
                    { id: 'gundam', label: 'Gundam', mark: '✧' },
                    { id: 'other', label: 'Otros TCG', mark: '▧' },
                  ].map((category) => (
                    <button
                      aria-selected={catalogCategory === category.id}
                      className={catalogCategory === category.id ? 'is-active' : ''}
                      key={category.id}
                      onClick={() => selectCatalogCategory(category.id)}
                      role="tab"
                      type="button"
                    >
                      <span aria-hidden="true">{category.mark}</span>{category.label}
                    </button>
                  ))}
                </div>
                {loading ? (
                  <p className="tcg-admin-empty" role="status">Cargando catálogo...</p>
                ) : catalog.length === 0 ? (
                  <p className="tcg-admin-empty">
                    No hay productos disponibles en esta categoría. Revisa otras colecciones o actualiza el inventario.
                  </p>
                ) : (
                  <div className="pos-product-grid">
                    {catalog.map((product) => {
                      const isSingle = product.inventory_type === 'card' || product.inventory_type === 'pokemon'
                      const price = isSingle
                        ? rateIsValid
                          ? Number(product.price_usd) < 1 ? 10 : Number(product.price_usd) * effectiveRate
                          : null
                        : Number(product.price_mxn)
                      const cartItem = cart.find((item) => (
                        item.id === product.id && item.inventory_type === product.inventory_type
                      ))
                      const isAvailable = Number(product.quantity) > 0
                      return (
                        <article className="pos-product-card" key={`${product.inventory_type}:${product.id}`}>
                          <div className="pos-product-card-image">
                            {product.image_url
                              ? <img alt={product.name} loading="lazy" src={product.image_url} />
                              : <span>Imagen no disponible</span>}
                            <span className={`pos-product-kind kind-${product.inventory_type}`}>
                              {product.inventory_type === 'sealed' ? 'Sellado' : isSingle ? 'Single' : 'Accesorio'}
                            </span>
                            <span className={`pos-stock-badge ${isAvailable ? '' : 'is-empty'}`}>
                              {isAvailable ? `${product.quantity} disponibles` : 'Agotado'}
                            </span>
                          </div>
                          <div className="pos-product-card-details">
                            <span>{product.tcg_name || product.sku || 'The Base'}{product.set_name ? ` · ${product.set_name}` : ''}</span>
                            <h3>{product.name}{product.foil ? ' · Foil' : ''}</h3>
                            <div className="pos-product-card-footer">
                              <strong>{price === null ? 'Tipo de cambio pendiente' : mxnFormatter.format(price)}</strong>
                              <button
                                aria-label={`Agregar ${product.name} al carrito`}
                                disabled={!isAvailable || cartItem?.cartQuantity >= product.quantity}
                                onClick={() => addToSale(product)}
                                type="button"
                              >
                                {cartItem ? `Agregado · ${cartItem.cartQuantity}` : '+ Agregar'}
                              </button>
                            </div>
                          </div>
                        </article>
                      )
                    })}
                  </div>
                )}
                {!loading && total > pageSize && (
                  <div className="pokemon-catalog-pagination">
                    <button disabled={page <= 1} onClick={() => changePage(page - 1)} type="button">Anterior</button>
                    <span>Página {page} de {Math.ceil(total / pageSize)}</span>
                    <button disabled={page >= Math.ceil(total / pageSize)} onClick={() => changePage(page + 1)} type="button">Siguiente</button>
                  </div>
                )}
              </section>
            </div>
            <aside aria-label="Carrito de compra" className="pos-checkout">
              <div className="pos-cart-heading">
                <div><span>THE BASE · VENTA</span><h2>Carrito de compra</h2></div>
                <span>{cart.reduce((sum, item) => sum + item.cartQuantity, 0)}</span>
              </div>
              {cart.length === 0 ? (
                <div className="pos-empty-cart"><span>▱</span><strong>Tu carrito está vacío</strong><p>Agrega cartas o productos para iniciar la venta.</p></div>
              ) : (
                <div className="pos-sale-lines">
                  {cartLines.map((item) => (
                    <article className="pos-sale-line" key={`${item.inventory_type}:${item.id}`}>
                      <div className="pos-sale-line-image">
                        {item.image_url ? <img alt="" loading="lazy" src={item.image_url} /> : <span>TCG</span>}
                      </div>
                      <div className="pos-sale-line-copy">
                        <strong>{item.name}{item.foil ? ' · Foil' : ''}</strong>
                        <span>{item.unitPriceCents === null ? 'Tipo de cambio pendiente' : mxnFormatter.format(item.unitPriceCents / 100)}</span>
                        <div className="pos-sale-quantity">
                          <button aria-label={`Restar ${item.name}`} onClick={() => changeSaleQuantity(item, item.cartQuantity - 1)} type="button">−</button>
                          <output>{item.cartQuantity}</output>
                          <button
                            aria-label={`Sumar ${item.name}`}
                            disabled={item.cartQuantity >= item.quantity}
                            onClick={() => changeSaleQuantity(item, item.cartQuantity + 1)}
                            type="button"
                          >+</button>
                          <button aria-label={`Eliminar ${item.name}`} className="pos-remove-item" onClick={() => changeSaleQuantity(item, 0)} type="button">×</button>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              )}
              {cart.some((item) => item.inventory_type === 'card' || item.inventory_type === 'pokemon') && (
                <details className="pos-rate-settings">
                  <summary>Tipo de cambio para Singles</summary>
                  <label className="pos-rate-select">
                    Modo de conversión
                    <select onChange={(event) => setExchangeRateMode(event.target.value)} value={exchangeRateMode}>
                      <option value="banxico">Banxico FIX automático</option>
                      <option value="manual">Capturar tipo manual</option>
                    </select>
                  </label>
                  {exchangeRateMode === 'manual' ? (
                    <label className="pos-rate-select">
                      1 USD equivale a MXN
                      <input min="0.000001" onChange={(event) => setManualExchangeRate(event.target.value)} required={needsRate} step="0.000001" type="number" value={manualExchangeRate} />
                    </label>
                  ) : (
                    <p className="pos-rate-display">
                      {rateLoading ? 'Consultando Banxico…' : rateIsValid ? `1 USD = ${effectiveRate.toFixed(4)} MXN${banxicoRate?.date ? ` · ${banxicoRate.date}` : ''}` : 'Tipo de cambio Banxico no disponible'}
                    </p>
                  )}
                  {rateError && exchangeRateMode === 'banxico' && <p className="pos-rate-error" role="alert">{rateError}</p>}
                </details>
              )}
              <div className="pos-cart-totals">
                <div><span>Subtotal</span><strong>{formatMoney(totalCents)}</strong></div>
                <div className="pos-cart-total"><span>Total</span><strong>{formatMoney(totalCents)}</strong></div>
              </div>
              <button
                className="pos-complete-sale"
                disabled={busy || pendingWithdrawal || !cart.length || totalCents === null || (needsRate && !rateIsValid)}
                onClick={() => setPaymentOpen(true)}
                type="button"
              >
                ▣ &nbsp; Cobrar <span>→</span>
              </button>
              {changeCents > 0 && !changeAvailable && <p className="pos-rate-error">No hay suficiente MXN para entregar el cambio seleccionado.</p>}
              <p className="pos-inventory-note">El inventario se descuenta al confirmar y registrar la venta.</p>
            </aside>
          </div>
          <section className="pos-closing-card">
            <div><span className="pos-kicker">CIERRE DE TURNO</span><h3>Corte final de caja</h3><p>Cuenta físicamente MXN y USD. El ticket mostrará el saldo esperado y cualquier diferencia.</p></div>
            <form onSubmit={closeRegister}>
              <label>MXN contado<input min="0" onChange={(event) => setCountedMxn(event.target.value)} required step="0.01" type="number" value={countedMxn} /></label>
              <label>USD contado<input min="0" onChange={(event) => setCountedUsd(event.target.value)} required step="0.01" type="number" value={countedUsd} /></label>
              <button disabled={busy} type="submit">Cerrar caja y generar ticket</button>
            </form>
          </section>
        </>
      )}
      {paymentOpen && (
        <div className="pos-payment-overlay" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !busy) setPaymentOpen(false)
        }}>
          <form aria-labelledby="pos-payment-title" aria-modal="true" className="pos-payment-modal" onSubmit={completeSale} role="dialog">
            <button aria-label="Cerrar cobro" className="pos-modal-close" disabled={busy} onClick={() => setPaymentOpen(false)} type="button">×</button>
            <span className="pos-kicker">CONFIRMA EL COBRO</span>
            <h2 id="pos-payment-title">¿Cómo pagará el cliente?</h2>
            <p>Selecciona una o más formas de pago. El cambio se entrega siempre en pesos.</p>
            <div className="pos-payment-methods">
              {[
                { id: 'cash_mxn', label: 'Efectivo MXN', icon: '$' },
                { id: 'cash_usd', label: 'Efectivo USD', icon: '＄' },
                { id: 'card', label: 'Tarjeta', icon: '▣' },
                { id: 'transfer', label: 'Transferencia', icon: '⇄' },
              ].map((method) => (
                <button
                  aria-pressed={paymentMethods.includes(method.id)}
                  className={paymentMethods.includes(method.id) ? 'is-active' : ''}
                  key={method.id}
                  onClick={() => togglePaymentMethod(method.id)}
                  type="button"
                ><span>{method.icon}</span>{method.label}</button>
              ))}
            </div>
            <div className="pos-tender-grid">
              {paymentMethods.includes('cash_mxn') && <label>Efectivo MXN<input min="0" onChange={(event) => setCashMxn(event.target.value)} step="0.01" type="number" value={cashMxn} /></label>}
              {paymentMethods.includes('cash_usd') && <label>Efectivo USD<input min="0" onChange={(event) => setCashUsd(event.target.value)} step="0.01" type="number" value={cashUsd} /></label>}
              {paymentMethods.includes('card') && (
                <>
                  <label>Tarjeta (MXN)<input min="0" onChange={(event) => setCardPayment(event.target.value)} step="0.01" type="number" value={cardPayment} /></label>
                  <label>Últimos 4 dígitos del ticket<input autoComplete="off" inputMode="numeric" maxLength={4} onChange={(event) => setCardLastFour(event.target.value.replace(/\D/g, '').slice(0, 4))} pattern="\d{4}" placeholder="0000" required={Number(cardPayment) > 0} value={cardLastFour} /></label>
                </>
              )}
              {paymentMethods.includes('transfer') && <label>Transferencia (MXN)<input min="0" onChange={(event) => setTransfer(event.target.value)} step="0.01" type="number" value={transfer} /></label>}
            </div>
            <div className="pos-payment-summary">
              <span>Total de venta</span><strong>{formatMoney(totalCents)}</strong>
              <span>Restante en efectivo</span><strong>{formatMoney(remainingCashCents)}</strong>
              <span>Cambio en MXN</span><strong>{formatMoney(changeCents)}</strong>
            </div>
            {!enoughPayment && <p className="pos-rate-error" role="alert">El pago recibido todavía no cubre el total.</p>}
            {!changeAvailable && changeCents > 0 && <p className="pos-rate-error" role="alert">No hay suficiente fondo MXN para entregar este cambio.</p>}
            <div className="pos-modal-actions">
              <button className="tcg-button-secondary" disabled={busy} onClick={() => setPaymentOpen(false)} type="button">Volver al carrito</button>
              <button className="pos-complete-sale" disabled={
                busy || pendingWithdrawal || !cart.length || totalCents === null
                || (needsRate && !rateIsValid) || !enoughPayment || !changeAvailable
                || (cardCents > 0 && !/^\d{4}$/.test(cardLastFour))
              } type="submit">{busy ? 'Procesando...' : 'Confirmar venta'}</button>
            </div>
          </form>
        </div>
      )}
    </section>
  )
}

function SalesHistoryPanel() {
  const [sales, setSales] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    fetchJson('/api/pos/sales')
      .then((data) => {
        if (active) setSales(data.sales)
      })
      .catch((requestError) => {
        if (active) setError(requestError.message)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  return (
    <section className="tcg-admin-panel pos-management-panel">
      <div className="pos-management-heading">
        <span className="pos-kicker">HISTORIAL DE CAJA</span>
        <h2>Ventas recientes</h2>
        <p>Consulta tickets, métodos de pago y referencias de terminal.</p>
      </div>
      {error && <div className="tcg-admin-message is-error" role="alert">{error}</div>}
      {loading ? <p className="tcg-admin-empty">Cargando ventas...</p> : sales.length === 0 ? (
        <p className="tcg-admin-empty">Todavía no hay ventas registradas.</p>
      ) : (
        <div className="pos-history-list">
          {sales.map((sale) => (
            <article className="pos-history-row" key={sale.id}>
              <div className="pos-history-ticket">
                <span>Ticket #{sale.ticket_number}</span>
                <small>{new Date(sale.created_at).toLocaleString('es-MX')} · {sale.cashier}</small>
              </div>
              <div className="pos-history-items">
                {sale.items.map((item, index) => (
                  <span key={`${sale.id}-${item.title}-${index}`}>
                    {item.quantity} × {item.title}{item.foil ? ' · Foil' : ''}
                  </span>
                ))}
              </div>
              <div className="pos-history-payments">
                {sale.payments.map((payment) => (
                  <span key={`${sale.id}-${payment.method}`}>
                    {payment.method === 'card'
                      ? `Tarjeta ···· ${payment.card_last_four || '----'}`
                      : { cash_mxn: 'Efectivo MXN', cash_usd: 'Efectivo USD', transfer: 'Transferencia' }[payment.method]}
                  </span>
                ))}
              </div>
              <strong>{mxnFormatter.format(Number(sale.total_mxn))}</strong>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}

function PosReportsPanel() {
  const [report, setReport] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    fetchJson('/api/pos/reports')
      .then((data) => {
        if (active) setReport(data)
      })
      .catch((requestError) => {
        if (active) setError(requestError.message)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  return (
    <section className="tcg-admin-panel pos-management-panel">
      <div className="pos-management-heading">
        <span className="pos-kicker">RENDIMIENTO</span>
        <h2>Reportes de venta</h2>
        <p>Resumen de ventas de hoy y acumuladas por forma de pago.</p>
      </div>
      {error && <div className="tcg-admin-message is-error" role="alert">{error}</div>}
      {loading ? <p className="tcg-admin-empty">Preparando reporte...</p> : report && (
        <>
          <div className="pos-report-cards">
            <article><span>Ventas de hoy</span><strong>{report.today_sales_count}</strong></article>
            <article><span>Ingreso de hoy</span><strong>{mxnFormatter.format(Number(report.today_sales_total_mxn))}</strong></article>
            <article><span>Ventas acumuladas</span><strong>{report.sales_count}</strong></article>
            <article><span>Ingreso acumulado</span><strong>{mxnFormatter.format(Number(report.sales_total_mxn))}</strong></article>
          </div>
          <div className="pos-report-tenders">
            <h3>Ingresos por forma de pago</h3>
            {Object.entries({
              cash_mxn: 'Efectivo MXN',
              cash_usd: 'Efectivo USD (convertido a MXN)',
              card: 'Tarjeta',
              transfer: 'Transferencia',
            }).map(([method, label]) => (
              <div key={method}><span>{label}</span><strong>{mxnFormatter.format(Number(report.payments[method] || 0))}</strong></div>
            ))}
          </div>
        </>
      )}
    </section>
  )
}

function TcgAdmin({ currentUser, onBack }) {
  const sealedCatalogPageSize = 12
  const isAdmin = currentUser.role === 'admin'
  const [activeSection, setActiveSection] = useState('pos')
  const [activeInventorySection, setActiveInventorySection] = useState('singles')
  const [categories, setCategories] = useState([])
  const [catalog, setCatalog] = useState([])
  const [catalogTotal, setCatalogTotal] = useState(0)
  const [catalogPage, setCatalogPage] = useState(1)
  const [loading, setLoading] = useState(isAdmin)
  const [categoriesError, setCategoriesError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const [syncStatus, setSyncStatus] = useState({ running: false, status: 'checking' })
  const [editingId, setEditingId] = useState(null)
  const [referenceSearch, setReferenceSearch] = useState('')
  const [appliedReferenceSearch, setAppliedReferenceSearch] = useState('')
  const [catalogForm, setCatalogForm] = useState({
    tcg: '',
    name: '',
    setName: '',
    productType: productTypes[0],
    description: '',
    imageUrl: '',
  })
  async function loadCatalog(searchTerm = appliedReferenceSearch, pageNumber = catalogPage) {
    const parameters = new URLSearchParams({
      page: String(pageNumber),
      limit: String(sealedCatalogPageSize),
    })
    if (searchTerm.trim()) parameters.set('search', searchTerm.trim())
    const data = await fetchJson(`/api/admin/tcg/catalog?${parameters}`)
    setCatalog(data.items)
    setCatalogTotal(data.total)
    setCatalogPage(data.page)
  }

  useEffect(() => {
    if (!isAdmin) return undefined
    let active = true

    async function loadData() {
      setLoading(true)
      const [categoriesResult, catalogResult, syncResult] = await Promise.allSettled([
        fetchJson('/api/admin/tcg/categories'),
        fetchJson(`/api/admin/tcg/catalog?limit=${sealedCatalogPageSize}`),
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
        setCatalogTotal(catalogResult.value.total)
        setCatalogPage(catalogResult.value.page)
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
  }, [isAdmin])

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

  async function searchReferenceCatalog(event) {
    event.preventDefault()
    setLoading(true)
    setError('')
    try {
      await loadCatalog(referenceSearch, 1)
      setAppliedReferenceSearch(referenceSearch)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setLoading(false)
    }
  }

  async function changeSealedCatalogPage(nextPage) {
    setLoading(true)
    setError('')
    try {
      await loadCatalog(appliedReferenceSearch, nextPage)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setLoading(false)
    }
  }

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

  async function saveInventory(catalogId, priceMxn, quantity, barcode) {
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
          barcode,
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

  const sectionTitles = {
    pos: 'Punto de Venta',
    catalog: 'Catálogo',
    inventory: 'Inventario',
    sales: 'Ventas',
    reports: 'Reportes',
    settings: 'Configuración',
  }
  const sidebarItems = [
    { id: 'pos', label: 'Punto de Venta', icon: '▣' },
    { id: 'catalog', label: 'Catálogo', icon: '▦' },
    ...(isAdmin ? [{ id: 'inventory', label: 'Inventario', icon: '▤' }] : []),
    { id: 'sales', label: 'Ventas', icon: '▧' },
    { id: 'reports', label: 'Reportes', icon: '▥' },
    ...(isAdmin ? [{ id: 'settings', label: 'Configuración', icon: '⚙' }] : []),
  ]

  return (
    <main className="tcg-admin-page">
      <aside className="tcg-admin-sidebar">
        <button aria-label="The Base" className="tcg-admin-brand" onClick={() => setActiveSection('pos')} type="button">
          <img alt="The Base" src={logo} />
        </button>
        <nav aria-label="Secciones de TCGAdmin" className="tcg-admin-nav">
          {sidebarItems.map((item) => (
            <button
              aria-current={activeSection === item.id ? 'page' : undefined}
              className={activeSection === item.id ? 'is-active' : ''}
              key={item.id}
              onClick={() => setActiveSection(item.id)}
              type="button"
            >
              <span aria-hidden="true">{item.icon}</span>{item.label}
            </button>
          ))}
        </nav>
        <div className="tcg-sidebar-promo">
          <span>✦</span>
          <strong>La experiencia TCG empieza aquí.</strong>
          <p>Colecciona. Juega. Comparte.</p>
        </div>
        <div className="tcg-sidebar-footer">THE BASE · TCG STORE</div>
      </aside>
      <div className="tcg-admin-main">
        <header className="tcg-admin-topbar">
          <div className="tcg-admin-topbar-title">
            <button className="tcg-admin-back" onClick={onBack} type="button">← Tienda</button>
            <span>{sectionTitles[activeSection]}</span>
          </div>
          <div className="tcg-admin-user">
            <span className="tcg-admin-avatar">{(currentUser.fullName || currentUser.username || 'U').slice(0, 1).toUpperCase()}</span>
            <span>{currentUser.fullName || currentUser.username}</span>
          </div>
        </header>
        <div className="tcg-admin-content">
          {activeSection === 'inventory' && isAdmin && (
            <>
              {categoriesError && <div className="tcg-admin-message is-error" role="alert">No se pudo cargar la categoría TCGCSV: {categoriesError}</div>}
              {error && <div className="tcg-admin-message is-error" role="alert">{error}</div>}
              {notice && <div className="tcg-admin-message" role="status">{notice}</div>}
              <nav aria-label="Categorías de inventario" className="tcg-inventory-nav">
                {[
                  { id: 'singles', label: 'Singles' },
                  { id: 'sealed', label: 'Producto sellado' },
                  { id: 'accessories', label: 'Accesorios' },
                ].map((item) => (
                  <button
                    aria-pressed={activeInventorySection === item.id}
                    className={activeInventorySection === item.id ? 'is-active' : ''}
                    key={item.id}
                    onClick={() => setActiveInventorySection(item.id)}
                    type="button"
                  >{item.label}</button>
                ))}
              </nav>
            </>
          )}

          {activeSection === 'inventory' && activeInventorySection === 'singles' && (
            <div className="tcg-admin-section-content">
              <PokemonCatalogPanel />
              <MagicCatalogPanel />
            </div>
          )}
          {activeSection === 'inventory' && activeInventorySection === 'sealed' && (
            <div className="tcg-admin-section-content">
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
                <form className="tcg-reference-search" onSubmit={searchReferenceCatalog}>
                  <label>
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
                  <button disabled={loading} type="submit">Buscar</button>
                </form>
                {loading ? (
                  <p className="tcg-admin-empty" role="status">Cargando catálogo...</p>
                ) : catalogTotal === 0 ? (
                  <p className="tcg-admin-empty" role="status">
                    {appliedReferenceSearch
                      ? 'No se encontraron productos de referencia con ese filtro.'
                      : 'Aún no hay productos. Agrega el primero arriba.'}
                  </p>
                ) : (
                  <div className="tcg-admin-products">
                    {catalog.map((product) => (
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
                {!loading && catalogTotal > sealedCatalogPageSize && (
                  <div className="tcg-inventory-pagination">
                    <button
                      disabled={catalogPage <= 1}
                      onClick={() => changeSealedCatalogPage(catalogPage - 1)}
                      type="button"
                    >
                      Anterior
                    </button>
                    <span>
                      Página {catalogPage} de {Math.ceil(catalogTotal / sealedCatalogPageSize)} · {catalogTotal} productos
                    </span>
                    <button
                      disabled={catalogPage >= Math.ceil(catalogTotal / sealedCatalogPageSize)}
                      onClick={() => changeSealedCatalogPage(catalogPage + 1)}
                      type="button"
                    >
                      Siguiente
                    </button>
                  </div>
                )}
              </section>
            </div>
          )}
          {(activeSection === 'pos' || activeSection === 'catalog') && (
            <PointOfSalePanel view={activeSection} />
          )}
          {activeSection === 'inventory' && activeInventorySection === 'accessories' && <AccessoriesPanel />}
          {activeSection === 'sales' && <SalesHistoryPanel />}
          {activeSection === 'reports' && <PosReportsPanel />}
          {activeSection === 'settings' && isAdmin && (
            <div className="tcg-admin-settings">
              <CashierManagementPanel />
              <section className="tcg-admin-panel">
                <div className="tcg-admin-panel-heading">
                  <p>REGLAS DE CAJA</p>
                  <h2>Parámetros del turno</h2>
                  <span>El fondo inicial es $300 MXN. Al alcanzar $3,000 MXN se registra un retiro para dejar $300; en USD el umbral es $50 y se dejan $15. El cambio se entrega en MXN.</span>
                </div>
              </section>
            </div>
          )}
        </div>
      </div>
    </main>
  )
}

export default TcgAdmin

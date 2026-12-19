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

function TcgAdmin({ onBack }) {
  const [games, setGames] = useState([])
  const [catalog, setCatalog] = useState([])
  const [loading, setLoading] = useState(true)
  const [gamesError, setGamesError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [catalogForm, setCatalogForm] = useState({
    tcg: '',
    name: '',
    setName: '',
    productType: productTypes[0],
    description: '',
    imageUrl: '',
  })

  async function loadCatalog() {
    const data = await fetchJson('/api/admin/tcg/catalog')
    setCatalog(data.items)
  }

  useEffect(() => {
    let active = true

    async function loadData() {
      setLoading(true)
      const [gamesResult, catalogResult] = await Promise.allSettled([
        fetchJson('/api/admin/tcg/games'),
        fetchJson('/api/admin/tcg/catalog'),
      ])
      if (!active) return

      if (gamesResult.status === 'fulfilled') {
        setGames(gamesResult.value.games)
        setGamesError('')
        setCatalogForm((current) => ({
          ...current,
          tcg: current.tcg || gamesResult.value.games[0]?.id || '',
        }))
      } else {
        setGamesError(gamesResult.reason.message)
      }

      if (catalogResult.status === 'fulfilled') {
        setCatalog(catalogResult.value.items)
        setError('')
      } else {
        setError(catalogResult.reason.message)
      }
      setLoading(false)
    }

    loadData()
    return () => {
      active = false
    }
  }, [])

  function resetForm() {
    setEditingId(null)
    setCatalogForm({
      tcg: games[0]?.id || '',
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

  return (
    <main className="tcg-admin-page">
      <header className="tcg-admin-header">
        <button className="tcg-admin-back" onClick={onBack} type="button">
          ← Volver a la tienda
        </button>
        <p>THE BASE · ADMINISTRACIÓN</p>
        <h1>Catálogo de producto sellado</h1>
        <span>
          JustTCG proporciona la lista de juegos; la información del producto, la imagen y el precio se capturan aquí.
        </span>
      </header>

      {gamesError && (
        <div className="tcg-admin-message is-error" role="alert">
          No se pudo consultar la lista de juegos: {gamesError}
        </div>
      )}
      {error && <div className="tcg-admin-message is-error" role="alert">{error}</div>}
      {notice && <div className="tcg-admin-message" role="status">{notice}</div>}

      <section className="tcg-admin-panel">
        <div className="tcg-admin-panel-heading">
          <p>CATÁLOGO DE REFERENCIA</p>
          <h2>{editingId ? 'Editar producto' : 'Agregar producto sellado'}</h2>
        </div>
        <form className="tcg-catalog-form" onSubmit={submitCatalog}>
          <label>
            Juego / TCG
            <select
              onChange={(event) => setCatalogForm({ ...catalogForm, tcg: event.target.value })}
              required
              value={catalogForm.tcg}
            >
              <option value="">Selecciona un juego</option>
              {games.map((game) => (
                <option key={game.id} value={game.id}>{game.name}</option>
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
            <button disabled={saving || games.length === 0} type="submit">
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
        {loading ? (
          <p className="tcg-admin-empty" role="status">Cargando catálogo...</p>
        ) : catalog.length === 0 ? (
          <p className="tcg-admin-empty">Aún no hay productos. Agrega el primero arriba.</p>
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
                  <button
                    className="tcg-edit-button"
                    onClick={() => editCatalogItem(product)}
                    type="button"
                  >
                    Editar referencia
                  </button>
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

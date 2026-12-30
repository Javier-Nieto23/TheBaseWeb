const sealedSearchTerms = new Set([
  'box',
  'boxes',
  'booster',
  'boosters',
  'bundle',
  'bundles',
  'caja',
  'cajas',
  'case',
  'cases',
  'commander',
  'deck',
  'decks',
  'display',
  'displays',
  'kit',
  'kits',
  'mazo',
  'mazos',
  'pack',
  'packs',
  'paquete',
  'paquetes',
  'precon',
  'precons',
  'producto',
  'productos',
  'sealed',
  'sellada',
  'selladas',
  'sellado',
  'sellados',
  'sobre',
  'sobres',
])

const singleSearchTerms = new Set([
  'card',
  'cards',
  'carta',
  'cartas',
  'individual',
  'individuales',
  'single',
  'singles',
])

const accessorySearchTerms = new Set([
  'accessory',
  'accessories',
  'accesorio',
  'accesorios',
  'binder',
  'binders',
  'fundas',
  'protector',
  'protectores',
  'sleeve',
  'sleeves',
])

const categorySearchTerms = new Set([
  ...singleSearchTerms,
  ...accessorySearchTerms,
  'producto',
  'productos',
  'sealed',
  'sellada',
  'selladas',
  'sellado',
  'sellados',
])

const searchStopWords = new Set(['a', 'al', 'con', 'de', 'del', 'el', 'en', 'la', 'las', 'los', 'of', 'the', 'y'])

const searchTermAliases = new Map([
  ['caja', ['box', 'case']],
  ['cajas', ['box', 'case']],
  ['mazo', ['deck']],
  ['mazos', ['deck']],
  ['paquete', ['booster', 'pack']],
  ['paquetes', ['booster', 'pack']],
  ['precon', ['deck']],
  ['precons', ['deck']],
  ['sobre', ['booster', 'pack']],
  ['sobres', ['booster', 'pack']],
])

function tokenizeSearch(search) {
  return (search.normalize('NFC').match(/[\p{L}\p{N}]+/gu) || []).map((value) => ({
    value,
    normalized: value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(),
  }))
}

export function getProductSearchIntent(search) {
  const terms = tokenizeSearch(search)
  const normalizedTerms = terms.map((term) => term.normalized)
  const hasSealedTerm = normalizedTerms.some((term) => sealedSearchTerms.has(term))
  const hasSingleTerm = normalizedTerms.some((term) => singleSearchTerms.has(term))
  const hasAccessoryTerm = normalizedTerms.some((term) => accessorySearchTerms.has(term))

  if (!hasSealedTerm && !hasSingleTerm && !hasAccessoryTerm) return null

  const isCommanderSearch = normalizedTerms.includes('commander')
    && (normalizedTerms.includes('deck') || normalizedTerms.length === 1)
  const productType = hasAccessoryTerm
    ? 'accessories'
    : hasSealedTerm
      ? 'sealed'
      : 'cards'

  return {
    productType,
    category: productType === 'sealed' && isCommanderSearch ? 'commander' : '',
  }
}

export function getSearchTermGroups(search) {
  const terms = tokenizeSearch(search)
  if (terms.length === 0 && search.trim()) return [[search.trim()]]
  const relevantTerms = terms.filter((term) => !searchStopWords.has(term.normalized))
  const termsToSearch = relevantTerms.length > 0 ? relevantTerms : terms

  return termsToSearch
    .filter((term) => !categorySearchTerms.has(term.normalized))
    .map((term) => searchTermAliases.get(term.normalized) || [term.value])
}

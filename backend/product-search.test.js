import assert from 'node:assert/strict'
import test from 'node:test'
import { getProductSearchIntent, getSearchTermGroups } from '../shared/product-search.js'

test('search intent recognizes sealed product and singles terms', () => {
  assert.deepEqual(getProductSearchIntent('sobres de Dominaria'), {
    productType: 'sealed',
    category: '',
  })
  assert.deepEqual(getProductSearchIntent('cartas Lightning Bolt'), {
    productType: 'cards',
    category: '',
  })
  assert.deepEqual(getProductSearchIntent('Commander Deck'), {
    productType: 'sealed',
    category: 'commander',
  })
  assert.deepEqual(getProductSearchIntent('fundas Dragon Shield'), {
    productType: 'accessories',
    category: '',
  })
  assert.equal(getProductSearchIntent('Lightning Bolt'), null)
})

test('search terms remove category words and expand Spanish sealed synonyms', () => {
  assert.deepEqual(getSearchTermGroups('accesorios fundas Dragon Shield'), [
    ['Dragon'],
    ['Shield'],
  ])
  assert.deepEqual(getSearchTermGroups('producto sellado'), [])
  assert.deepEqual(getSearchTermGroups('sobre Dominaria'), [
    ['booster', 'pack'],
    ['Dominaria'],
  ])
  assert.deepEqual(getSearchTermGroups('sobres de Dominaria'), [
    ['booster', 'pack'],
    ['Dominaria'],
  ])
  assert.deepEqual(getSearchTermGroups('cartas Lightning Bolt'), [
    ['Lightning'],
    ['Bolt'],
  ])
  assert.deepEqual(getSearchTermGroups('café'), [['café']])
})

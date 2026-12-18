const oneDollarInCents = 100
const underOneDollarPriceInMxnCents = 1000

export function toCents(value) {
  if (value === null || value === undefined || value === '') return null
  const amount = Number(value)
  if (!Number.isFinite(amount) || amount < 0) return null
  const cents = Math.round(amount * 100)
  return Number.isSafeInteger(cents) ? cents : null
}

export function fromCents(cents) {
  return (cents / 100).toFixed(2)
}

export function convertUsdPriceToMxnCents(usdPrice, exchangeRate) {
  const usdCents = toCents(usdPrice)
  if (usdCents === null) return null
  if (usdCents < oneDollarInCents) return underOneDollarPriceInMxnCents

  const rate = Number(exchangeRate)
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error('A valid Banxico exchange rate is required for prices of 1 USD or more.')
  }

  const mxnCents = Math.round(usdCents * rate)
  return Number.isSafeInteger(mxnCents) ? mxnCents : null
}

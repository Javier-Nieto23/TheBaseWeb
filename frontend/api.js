const apiBaseUrl = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '')

export function apiFetch(path, options = {}) {
  return fetch(`${apiBaseUrl}${path}`, {
    credentials: 'include',
    ...options,
  })
}

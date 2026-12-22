export function apiFetch(path, options = {}) {
  return fetch(path, {
    credentials: 'include',
    ...options,
  })
}

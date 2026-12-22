import { apiDelete, apiFetch, apiGet, apiPost, apiPut } from '../../shared/api/client'

// Every Books call answers JSON; an error answer carries { error } with a sentence the admin can read.
async function read<T>(response: Response, fallback: string): Promise<T> {
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(body?.error || fallback)
  return body as T
}

export const booksGet = async <T>(path: string, fallback = 'Could not load.') => read<T>(await apiGet(`/api/books${path}`), fallback)
export const booksPost = async <T>(path: string, body: unknown = {}, fallback = 'Could not save.') => read<T>(await apiPost(`/api/books${path}`, body), fallback)
export const booksPut = async <T>(path: string, body: unknown, fallback = 'Could not save.') => read<T>(await apiPut(`/api/books${path}`, body), fallback)
export const booksDelete = async <T>(path: string, fallback = 'Could not delete.') => read<T>(await apiDelete(`/api/books${path}`), fallback)

// A photo or PDF travels as the raw body of the request
export async function booksUpload<T>(path: string, file: Blob, fallback = 'Could not send the file.') {
  return read<T>(await apiFetch(`/api/books${path}`, { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file }), fallback)
}

export async function booksBlob(path: string, fallback = 'Could not load the file.') {
  const response = await apiGet(`/api/books${path}`)
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(body?.error || fallback)
  }
  return response.blob()
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(new Error('Could not read the file.'))
    reader.readAsDataURL(file)
  })
}

export const query = (params: Record<string, string | null | undefined>) => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value) search.set(key, value)
  const text = search.toString()
  return text ? `?${text}` : ''
}

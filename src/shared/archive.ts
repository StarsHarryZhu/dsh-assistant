/** The settings row carries paths and results for workspace ZIP operations. */
export type ArchiveRequest =
  | { readonly action: 'import'; readonly nonce: string; readonly folder: string; readonly file: string }
  | { readonly action: 'export'; readonly nonce: string; readonly folder: string; readonly personId: string }

export type ArchiveResult =
  | { readonly nonce: string; readonly personId: string }
  | { readonly nonce: string; readonly file: string }
  | { readonly nonce: string; readonly error: string }

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined
}

export function readArchiveRequest(value: unknown): ArchiveRequest | undefined {
  const data = record(value)
  if (data === undefined) return
  const { nonce, folder, action, file, personId } = data
  if (typeof nonce !== 'string' || !/^[a-z0-9]{12}$/iu.test(nonce) || typeof folder !== 'string' || !folder) return
  if (action === 'import' && typeof file === 'string' && file) return { action, nonce, folder, file }
  if (action === 'export' && typeof personId === 'string' && personId) return { action, nonce, folder, personId }
}

export function readArchiveResult(value: unknown): ArchiveResult | undefined {
  const data = record(value)
  if (data === undefined || typeof data.nonce !== 'string') return
  const { nonce, personId, file, error } = data
  if (typeof personId === 'string') return { nonce, personId }
  if (typeof file === 'string') return { nonce, file }
  if (typeof error === 'string') return { nonce, error }
}

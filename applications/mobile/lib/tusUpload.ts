/**
 * A small tus 1.0 client for sending one file to a Storyteller server's
 * /api/v2/books/upload endpoint (or another tus endpoint, such as the one
 * for audio versions), the same endpoints the web app's uploader uses. The file is read and sent in chunks so a large readaloud never sits in
 * memory whole.
 */

export type ChunkReader = {
  size: number
  read(length: number): Promise<Uint8Array<ArrayBuffer>>
  close(): void
}

export type TusUploadOptions = {
  /** Server base URL, already routed (see routeServerUrl). */
  baseUrl: string
  token: string | null
  reader: ChunkReader
  metadata: Record<string, string>
  chunkSize: number
  onProgress?: (fraction: number) => void
  fetchImpl?: typeof fetch
  /** The tus endpoint; the book upload endpoint when not given. */
  path?: string
}

export class TusUploadError extends Error {
  constructor(
    message: string,
    public readonly status: number | null,
  ) {
    super(message)
    this.name = "TusUploadError"
  }
}

const TUS_VERSION = "1.0.0"
const UPLOAD_PATH = "/api/v2/books/upload"

function base64(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function encodeTusMetadata(metadata: Record<string, string>): string {
  return Object.entries(metadata)
    .map(([key, value]) => `${key} ${base64(value)}`)
    .join(",")
}

async function errorText(response: Response): Promise<string> {
  const body = await response.text().catch(() => "")
  return body.trim() || `${response.status} ${response.statusText}`.trim()
}

export async function tusUpload({
  baseUrl,
  token,
  reader,
  metadata,
  chunkSize,
  onProgress,
  fetchImpl = fetch,
  path = UPLOAD_PATH,
}: TusUploadOptions): Promise<void> {
  const headers: Record<string, string> = { "Tus-Resumable": TUS_VERSION }
  if (token) headers["Authorization"] = `Bearer ${token}`

  const createResponse = await fetchImpl(new URL(path, baseUrl), {
    method: "POST",
    headers: {
      ...headers,
      "Upload-Length": String(reader.size),
      "Upload-Metadata": encodeTusMetadata(metadata),
    },
    credentials: "omit",
  })
  if (createResponse.status !== 201) {
    throw new TusUploadError(
      await errorText(createResponse),
      createResponse.status,
    )
  }

  // The server builds Location from forwarded headers, which may name a host
  // this phone can't reach (a relay or a proxy). Keep only the upload id and
  // send the chunks to the address the POST went to.
  const location = createResponse.headers.get("Location") ?? ""
  const uploadId = location.split("?")[0]?.split("/").filter(Boolean).pop()
  if (!uploadId) {
    throw new TusUploadError("Server did not return an upload address", null)
  }
  const uploadUrl = new URL(`${path}/${encodeURIComponent(uploadId)}`, baseUrl)

  let offset = 0
  onProgress?.(0)
  // An empty file still needs one PATCH so the server finishes the upload.
  do {
    const chunk = await reader.read(Math.min(chunkSize, reader.size - offset))
    const response = await fetchImpl(uploadUrl, {
      method: "PATCH",
      headers: {
        ...headers,
        "Upload-Offset": String(offset),
        "Content-Type": "application/offset+octet-stream",
      },
      body: chunk,
      credentials: "omit",
    })
    if (response.status !== 204 && response.status !== 200) {
      throw new TusUploadError(await errorText(response), response.status)
    }
    const nextOffset = Number(response.headers.get("Upload-Offset"))
    if (!Number.isFinite(nextOffset) || nextOffset !== offset + chunk.length) {
      throw new TusUploadError("Server lost track of the upload", null)
    }
    offset = nextOffset
    onProgress?.(reader.size ? offset / reader.size : 1)
  } while (offset < reader.size)
}

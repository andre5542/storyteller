import { createWriteStream } from "node:fs"
import { rm } from "node:fs/promises"
import { Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import { type ReadableStream as WebReadableStream } from "node:stream/web"

import { type Catalog, catalogUrl } from "./catalogs"

const MAX_REDIRECTS = 5
const USER_AGENT = "Storyteller"

export class CatalogFetchError extends Error {
  constructor(
    message: string,
    /** HTTP status to answer the client with. */
    readonly status: number,
  ) {
    super(message)
  }
}

/**
 * Fetch from a catalog, following redirects only while they stay on the
 * catalog's own hosts.
 */
async function fetchOnCatalog(
  catalog: Catalog,
  url: string,
  accept: string,
  signal: AbortSignal,
): Promise<{ response: Response; url: string }> {
  const start = catalogUrl(catalog, url)
  if (!start) {
    throw new CatalogFetchError(`Not a ${catalog.title} address`, 400)
  }
  let current: URL = start

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response: Response = await fetch(current, {
      headers: { Accept: accept, "User-Agent": USER_AGENT },
      redirect: "manual",
      cache: "no-store",
      signal,
    })

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel()
      const location: string | null = response.headers.get("location")
      const next: URL | null = location
        ? catalogUrl(catalog, new URL(location, current).toString())
        : null
      if (!next) {
        throw new CatalogFetchError(
          `${catalog.title} redirected outside the catalog`,
          502,
        )
      }
      current = next
      continue
    }

    if (!response.ok) {
      await response.body?.cancel()
      throw new CatalogFetchError(
        `${catalog.title} answered ${response.status}`,
        response.status === 404 ? 404 : 502,
      )
    }

    return { response, url: current.toString() }
  }

  throw new CatalogFetchError(`${catalog.title} redirected too many times`, 502)
}

function byteLimit(maxBytes: number) {
  let seen = 0
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      seen += chunk.length
      if (seen > maxBytes) {
        callback(new CatalogFetchError("File is too large", 413))
        return
      }
      callback(null, chunk)
    },
  })
}

function bodyStream(response: Response) {
  if (!response.body) throw new CatalogFetchError("Empty response", 502)
  return Readable.fromWeb(response.body as WebReadableStream<Uint8Array>)
}

/** Fetch a feed as text. Returns the final address after redirects. */
export async function fetchCatalogText(
  catalog: Catalog,
  url: string,
  { maxBytes, timeoutMs }: { maxBytes: number; timeoutMs: number },
): Promise<{ text: string; url: string }> {
  const signal = AbortSignal.timeout(timeoutMs)
  const { response, url: finalUrl } = await fetchOnCatalog(
    catalog,
    url,
    "application/atom+xml, application/xml;q=0.9, */*;q=0.1",
    signal,
  )

  const chunks: Buffer[] = []
  await pipeline(
    bodyStream(response),
    byteLimit(maxBytes),
    async function (source: AsyncIterable<Buffer>) {
      for await (const chunk of source) chunks.push(chunk)
    },
    { signal },
  )
  return { text: Buffer.concat(chunks).toString("utf-8"), url: finalUrl }
}

/**
 * Download a file from a catalog to `destination`. Removes a partial file on
 * failure. Returns the final address after redirects.
 */
export async function downloadFromCatalog(
  catalog: Catalog,
  url: string,
  destination: string,
  { maxBytes, timeoutMs }: { maxBytes: number; timeoutMs: number },
): Promise<{ url: string; contentType: string | null }> {
  const signal = AbortSignal.timeout(timeoutMs)
  const { response, url: finalUrl } = await fetchOnCatalog(
    catalog,
    url,
    "application/epub+zip, */*;q=0.1",
    signal,
  )

  const declared = Number(response.headers.get("content-length"))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel()
    throw new CatalogFetchError("File is too large", 413)
  }

  try {
    await pipeline(
      bodyStream(response),
      byteLimit(maxBytes),
      createWriteStream(destination),
      { signal },
    )
  } catch (e) {
    await rm(destination, { force: true })
    throw e
  }

  return { url: finalUrl, contentType: response.headers.get("content-type") }
}

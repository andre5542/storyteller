import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { catalogUrl, getCatalog } from "@/catalogs/catalogs"
import {
  CatalogFetchError,
  downloadFromCatalog,
  fetchCatalogText,
} from "@/catalogs/fetchCatalog"

// eslint-disable-next-line @typescript-eslint/no-non-null-assertion
const gutenberg = getCatalog("gutenberg")!
const limits = { maxBytes: 1024, timeoutMs: 5_000 }

function respond(
  routes: Record<string, () => Response>,
): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((input: URL | string) => {
    const handler = routes[input.toString()]
    return Promise.resolve(
      handler ? handler() : new Response(null, { status: 404 }),
    )
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

const redirect = (location: string) =>
  new Response(null, { status: 302, headers: { location } })

describe("catalogUrl", () => {
  it("accepts only https addresses on the catalog's hosts", () => {
    expect(
      catalogUrl(gutenberg, "https://www.gutenberg.org/ebooks/1.opds"),
    ).not.toBeNull()
    expect(catalogUrl(gutenberg, "https://GUTENBERG.org/x")).not.toBeNull()
    for (const url of [
      "http://www.gutenberg.org/ebooks/1.opds",
      "https://www.gutenberg.org.evil.test/",
      "https://evil.test/?https://www.gutenberg.org/",
      "https://user:pw@www.gutenberg.org/",
      "https://www.gutenberg.org:8443/",
      "https://127.0.0.1/",
      "not a url",
    ]) {
      expect(catalogUrl(gutenberg, url), url).toBeNull()
    }
  })
})

describe("fetching from a catalog", () => {
  let dir: string

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "catalog-test-"))
  })
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("follows redirects that stay on the catalog", async () => {
    respond({
      "https://www.gutenberg.org/a": () => redirect("/b"),
      "https://www.gutenberg.org/b": () => new Response("<feed/>"),
    })
    const result = await fetchCatalogText(
      gutenberg,
      "https://www.gutenberg.org/a",
      limits,
    )
    expect(result).toEqual({
      text: "<feed/>",
      url: "https://www.gutenberg.org/b",
    })
  })

  it("refuses redirects that leave the catalog", async () => {
    const fetchMock = respond({
      "https://www.gutenberg.org/a": () =>
        redirect("http://169.254.169.254/latest"),
    })
    await expect(
      fetchCatalogText(gutenberg, "https://www.gutenberg.org/a", limits),
    ).rejects.toMatchObject({ status: 502 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("never fetches addresses off the catalog", async () => {
    const fetchMock = respond({})
    await expect(
      fetchCatalogText(gutenberg, "https://evil.test/", limits),
    ).rejects.toBeInstanceOf(CatalogFetchError)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("stops reading a feed past the size limit", async () => {
    respond({
      "https://www.gutenberg.org/big": () => new Response("x".repeat(2048)),
    })
    await expect(
      fetchCatalogText(gutenberg, "https://www.gutenberg.org/big", limits),
    ).rejects.toMatchObject({ status: 413 })
  })

  it("downloads a file and removes it when it's too large", async () => {
    respond({
      "https://www.gutenberg.org/ok.epub": () =>
        new Response("PK\u0003\u0004 data"),
      "https://www.gutenberg.org/big.epub": () =>
        new Response("x".repeat(4096)),
    })

    const ok = join(dir, "ok.epub")
    await downloadFromCatalog(
      gutenberg,
      "https://www.gutenberg.org/ok.epub",
      ok,
      limits,
    )
    expect(await readFile(ok, "utf-8")).toBe("PK\u0003\u0004 data")

    const big = join(dir, "big.epub")
    await expect(
      downloadFromCatalog(
        gutenberg,
        "https://www.gutenberg.org/big.epub",
        big,
        limits,
      ),
    ).rejects.toMatchObject({ status: 413 })
    await expect(stat(big)).rejects.toThrow()
  })

  it("passes on a missing page as not found", async () => {
    respond({})
    await expect(
      fetchCatalogText(gutenberg, "https://www.gutenberg.org/nope", limits),
    ).rejects.toMatchObject({ status: 404 })
  })
})

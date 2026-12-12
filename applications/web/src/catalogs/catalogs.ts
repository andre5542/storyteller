/**
 * Public book catalogs that the server can browse and import from.
 *
 * Every request the server makes on a user's behalf goes to one of these
 * hosts only, so a client can't point the server at an arbitrary address.
 */
export type Catalog = {
  id: string
  title: string
  /** The feed shown when a catalog is first opened. */
  rootUrl: string
  /** Feed of results for a search. */
  searchUrl: (query: string) => string
  /** https hosts the server may fetch feeds, covers and books from. */
  hosts: readonly string[]
}

const GUTENBERG: Catalog = {
  id: "gutenberg",
  title: "Project Gutenberg",
  // Most downloaded books first. Gutenberg serves OPDS 1 (Atom) here; its
  // OPDS 2 feed is still in testing, and the Atom one is due to retire in 2027.
  rootUrl: "https://www.gutenberg.org/ebooks/search.opds/?sort_order=downloads",
  searchUrl: (query) => {
    const url = new URL("https://www.gutenberg.org/ebooks/search.opds/")
    url.searchParams.set("query", query)
    return url.toString()
  },
  hosts: ["www.gutenberg.org", "gutenberg.org"],
}

export const CATALOGS: readonly Catalog[] = [GUTENBERG]

export function getCatalog(id: string): Catalog | null {
  return CATALOGS.find((catalog) => catalog.id === id) ?? null
}

/**
 * Parse `url` and check that it's an https address on one of the catalog's
 * hosts. Returns null otherwise.
 */
export function catalogUrl(catalog: Catalog, url: string): URL | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== "https:") return null
  if (parsed.username || parsed.password || parsed.port) return null
  if (!catalog.hosts.includes(parsed.hostname.toLowerCase())) return null
  return parsed
}

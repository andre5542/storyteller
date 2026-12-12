import xmldom, { type Element } from "@xmldom/xmldom"

const { DOMParser } = xmldom

const ATOM_NS = "http://www.w3.org/2005/Atom"
const DC_NS = "http://purl.org/dc/terms/"

const ACQUISITION_REL = "http://opds-spec.org/acquisition"
const IMAGE_REL = "http://opds-spec.org/image"
const THUMBNAIL_REL = "http://opds-spec.org/image/thumbnail"

const SUMMARY_MAX_LENGTH = 2000

const ELEMENT_NODE = 1

/** Links in an entry that point somewhere other than the entry itself. */
const NOT_NAVIGATION_RELS = new Set([
  "self",
  "up",
  "start",
  "next",
  "previous",
  "prev",
  "first",
  "last",
  "search",
  "related",
])

export type CatalogEntry = {
  id: string
  title: string
  authors: string[]
  summary: string | null
  language: string | null
  coverUrl: string | null
  thumbnailUrl: string | null
  /** The feed to open for this entry: a list of books, or one book's page. */
  navigationUrl: string | null
  /** EPUB downloads, best first. Empty when the entry isn't a book. */
  epubUrls: string[]
}

export type CatalogFeed = {
  title: string
  url: string
  entries: CatalogEntry[]
  nextUrl: string | null
  previousUrl: string | null
}

export class OpdsParseError extends Error {}

function childrenNS(parent: Element, ns: string, name: string): Element[] {
  const found: Element[] = []
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (node.nodeType !== ELEMENT_NODE) continue
    const element = node as Element
    if (element.namespaceURI === ns && element.localName === name) {
      found.push(element)
    }
  }
  return found
}

function text(element: Element | undefined): string {
  return (element?.textContent ?? "").replace(/\s+/g, " ").trim()
}

function resolve(href: string | null, base: string): string | null {
  if (!href) return null
  try {
    const url = new URL(href, base)
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.toString()
      : null
  } catch {
    return null
  }
}

type Link = { rel: string; type: string; href: string }

function links(parent: Element, base: string): Link[] {
  const found: Link[] = []
  for (const link of childrenNS(parent, ATOM_NS, "link")) {
    const href = resolve(link.getAttribute("href"), base)
    if (!href) continue
    found.push({
      // A link with no rel is an alternate in Atom
      rel: link.getAttribute("rel") || "alternate",
      type: (link.getAttribute("type") ?? "").toLowerCase(),
      href,
    })
  }
  return found
}

function isOpdsFeedLink(link: Link) {
  return link.type.startsWith("application/atom+xml")
}

function isEpubLink(link: Link) {
  return (
    link.rel.startsWith(ACQUISITION_REL) &&
    link.type.startsWith("application/epub+zip")
  )
}

/** EPUB 3 first: Storyteller converts EPUB 2 on import, but needn't. */
function rankEpub(href: string) {
  return /epub3/i.test(href) ? 0 : /noimages/i.test(href) ? 2 : 1
}

function parseEntry(entry: Element, base: string): CatalogEntry {
  const entryLinks = links(entry, base)

  const epubUrls = entryLinks
    .filter(isEpubLink)
    .map((link) => link.href)
    .filter((href, i, all) => all.indexOf(href) === i)
    .sort((a, b) => rankEpub(a) - rankEpub(b))

  const navigation = entryLinks.find(
    (link) => isOpdsFeedLink(link) && !NOT_NAVIGATION_RELS.has(link.rel),
  )

  const summaryText =
    text(childrenNS(entry, ATOM_NS, "summary")[0]) ||
    text(childrenNS(entry, ATOM_NS, "content")[0])

  const authors = childrenNS(entry, ATOM_NS, "author")
    .map((author) => text(childrenNS(author, ATOM_NS, "name")[0]))
    .filter(Boolean)

  const title = text(childrenNS(entry, ATOM_NS, "title")[0])

  return {
    id: text(childrenNS(entry, ATOM_NS, "id")[0]) || navigation?.href || title,
    title,
    authors,
    summary: summaryText ? summaryText.slice(0, SUMMARY_MAX_LENGTH) : null,
    language: text(childrenNS(entry, DC_NS, "language")[0]) || null,
    coverUrl: entryLinks.find((link) => link.rel === IMAGE_REL)?.href ?? null,
    thumbnailUrl:
      entryLinks.find((link) => link.rel === THUMBNAIL_REL)?.href ?? null,
    navigationUrl: navigation?.href ?? null,
    epubUrls,
  }
}

/**
 * Parse an OPDS 1 (Atom) catalog feed. Relative links are resolved against
 * `url`, the address the feed was fetched from.
 */
export function parseOpdsAtom(xml: string, url: string): CatalogFeed {
  const source = xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml
  const errors: { fatal: string | null } = { fatal: null }
  let doc
  try {
    doc = new DOMParser({
      onError: (level, message) => {
        if (level === "fatalError") errors.fatal ??= message
      },
    }).parseFromString(source, "text/xml")
  } catch (e) {
    throw new OpdsParseError(e instanceof Error ? e.message : String(e))
  }

  const feed = doc.documentElement
  if (
    errors.fatal ||
    !feed ||
    feed.namespaceURI !== ATOM_NS ||
    feed.localName !== "feed"
  ) {
    throw new OpdsParseError(errors.fatal ?? "Not an Atom feed")
  }

  const feedLinks = links(feed, url)

  return {
    title: text(childrenNS(feed, ATOM_NS, "title")[0]),
    url,
    entries: childrenNS(feed, ATOM_NS, "entry").map((entry) =>
      parseEntry(entry, url),
    ),
    nextUrl: feedLinks.find((link) => link.rel === "next")?.href ?? null,
    previousUrl:
      feedLinks.find((link) => link.rel === "previous" || link.rel === "prev")
        ?.href ?? null,
  }
}

import { describe, expect, it } from "vitest"

import { catalogUrl, getCatalog } from "@/catalogs/catalogs"
import { parseOpdsAtom } from "@/catalogs/opdsAtom"

import { isAtomFeed, loadRecorded, recorded } from "./recordedCatalogs"

// Every saved response from a catalog this server offers.
const feeds = loadRecorded().filter(
  (response) => getCatalog(response.catalog) && isAtomFeed(response),
)

describe("recorded catalog feeds", () => {
  it.each(feeds.map((response) => [response.name, response] as const))(
    "reads %s",
    (_name, response) => {
      const catalog = getCatalog(response.catalog)!
      const feed = parseOpdsAtom(
        response.body.toString("utf-8"),
        response.finalUrl,
      )
      expect(feed.entries.length).toBeGreaterThan(0)

      // The server only fetches from the catalog's own hosts.
      const links = [
        feed.nextUrl,
        feed.previousUrl,
        ...feed.entries.flatMap((entry) => [
          entry.navigationUrl,
          entry.coverUrl,
          entry.thumbnailUrl,
          ...entry.epubUrls,
        ]),
      ].filter((link): link is string => link !== null)
      expect(links.filter((link) => !catalogUrl(catalog, link))).toEqual([])

      // Every row has a title and somewhere to go.
      const dead = feed.entries.filter(
        (entry) =>
          !entry.title ||
          (entry.navigationUrl === null && entry.epubUrls.length === 0),
      )
      expect(dead).toEqual([])
    },
  )

  it("covers Project Gutenberg's list, second page and book page", () => {
    expect(feeds.map((response) => response.name).sort()).toEqual([
      "book-entry",
      "popular",
      "popular-page-2",
    ])
    const list = recorded("gutenberg", "popular")
    expect(list.url).toBe(getCatalog("gutenberg")!.rootUrl)
    const page = parseOpdsAtom(list.body.toString("utf-8"), list.finalUrl)
    expect(page.entries).toHaveLength(25)
    expect(page.entries[0]?.title).toBe("Pride and Prejudice")
    expect(page.nextUrl).toBe(recorded("gutenberg", "popular-page-2").url)
  })
})

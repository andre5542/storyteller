import { type EpubNavigator } from "@readium/navigator"
import { Locator, LocatorLocations } from "@readium/shared"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { goToPlace, pageForProgression, readerMovedOn } from "@/reader/landing"

const SCREEN = 1000

/**
 * A chapter whose layout changes shortly after it is shown, as when the
 * reader's font size reaches it, and a navigator that turns to a page the way
 * Readium's ColumnSnapper does. `pages` and `pageOfId` are before and after.
 */
function chapter({
  pages,
  pageOfId,
}: {
  pages: [number, number]
  pageOfId: [number, number]
}) {
  let laidOut = 0
  const root = {
    scrollLeft: 0,
    get scrollWidth() {
      return (pages[laidOut] ?? 1) * SCREEN
    },
    getAttribute: () => `layout ${laidOut}`,
  }
  const win = {
    innerWidth: SCREEN,
    innerHeight: 800,
    getComputedStyle: () => ({ direction: "ltr" }),
    document: {
      documentElement: root,
      scrollingElement: root,
      fonts: { status: "loaded" },
      getElementById: (id: string) => (id === "K219" ? {} : null),
      body: {},
      // No text in this one: a progression is then a share of the scrolling.
      createTreeWalker: () => ({ nextNode: () => null }),
    },
  }
  const wentTo: Locator[] = []
  const navigator = {
    currentLocator: { href: "ch2.xhtml" },
    _cframes: [{ iframe: { contentWindow: win } }],
    go(locator: Locator, _animated: boolean, done: (ok: boolean) => void) {
      wentTo.push(locator)
      const progression = locator.locations.progression ?? 0
      const left = locator.locations.fragments[0]
        ? (pageOfId[laidOut] ?? 0) * SCREEN
        : progression * (root.scrollWidth - SCREEN)
      root.scrollLeft = left + 1 - ((left + 1) % SCREEN)
      done(true)
    },
  } as unknown as EpubNavigator

  return {
    navigator,
    wentTo,
    page: () => root.scrollLeft / SCREEN,
    layOut: () => (laidOut = 1),
  }
}

const place = (locations: { progression?: number; fragments?: string[] }) =>
  new Locator({
    href: "ch2.xhtml",
    type: "application/xhtml+xml",
    locations: new LocatorLocations(locations),
  })

const opening = { animated: false, paged: true, laidOut: false }

describe("goToPlace", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal("NodeFilter", { SHOW_TEXT: 4 })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("follows a paragraph that moves to the next page as the chapter is laid out", async () => {
    const ch = chapter({ pages: [2, 3], pageOfId: [0, 1] })

    const went = goToPlace(
      ch.navigator,
      place({ progression: 0.6, fragments: ["K219"] }),
      opening,
    )
    await vi.advanceTimersByTimeAsync(40)
    expect(ch.page()).toBe(0)
    ch.layOut()
    await vi.advanceTimersByTimeAsync(3000)

    expect(await went).toBe(true)
    expect(ch.page()).toBe(1)
  })

  it("follows a progression too", async () => {
    const ch = chapter({ pages: [1, 3], pageOfId: [0, 0] })

    const went = goToPlace(ch.navigator, place({ progression: 1 }), opening)
    ch.layOut()
    await vi.advanceTimersByTimeAsync(3000)

    expect(await went).toBe(true)
    expect(ch.page()).toBe(2)
  })

  it("leaves a reader who turned the page in the meantime alone", async () => {
    const ch = chapter({ pages: [2, 3], pageOfId: [0, 1] })

    const went = goToPlace(
      ch.navigator,
      place({ fragments: ["K219"] }),
      opening,
    )
    readerMovedOn()
    await vi.advanceTimersByTimeAsync(3000)

    expect(await went).toBe(true)
    expect(ch.wentTo).toHaveLength(1)
  })

  it("does not wait in a chapter that is already on screen", async () => {
    const ch = chapter({ pages: [2, 3], pageOfId: [0, 1] })
    ch.layOut()

    await goToPlace(ch.navigator, place({ fragments: ["K219"] }), {
      ...opening,
      laidOut: true,
    })

    expect(ch.page()).toBe(1)
    expect(ch.wentTo).toHaveLength(1)
  })
})

describe("pageForProgression", () => {
  it("opens the page the web reader saved, whatever text it holds", () => {
    const wrong = () => 0
    for (const pages of [2, 3, 7, 40]) {
      for (let page = 0; page < pages; page++) {
        expect(pageForProgression(page / (pages - 1), pages, wrong)).toBe(page)
      }
    }
  })

  it("looks for the text another device was at", () => {
    // 80% of the text is on the second of two pages, not 80% of the way there.
    expect(pageForProgression(0.8, 2, () => 1)).toBe(1)
    expect(pageForProgression(0.43, 2, () => 0)).toBe(0)
  })

  it("stays within the chapter", () => {
    expect(pageForProgression(0.99, 3, () => 5)).toBe(2)
    expect(pageForProgression(0.4, 1, () => 5)).toBe(0)
    expect(pageForProgression(0.4, 3, () => null)).toBe(0)
  })
})

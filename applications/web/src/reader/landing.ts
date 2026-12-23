import { type EpubNavigator } from "@readium/navigator"
import { type Locator, getCssSelector, getHtmlId } from "@readium/shared"

/** How long the pages must stay the same before they count as laid out. */
const QUIET_MS = 150
const CHECK_EVERY_MS = 30
/** A page that keeps changing (a slow web font) must not hold up reading. */
const GIVE_UP_MS = 2000

/** Room for rounding when a progression is compared with a page's own. */
const SAME_PLACE = 1e-4

/**
 * The page that holds a progression, from 0.
 *
 * Two kinds of progression get here. The web reader saves how far it has
 * scrolled, so its last page is 1 and page 2 of 3 is 0.5: those are exactly a
 * page, and that page opens again. The other devices save the share of the
 * chapter's text before the place, which is not the share of the scrolling, so
 * `pageOfText` looks for that text.
 */
export function pageForProgression(
  progression: number,
  pages: number,
  pageOfText: (progression: number) => number | null,
): number {
  if (pages <= 1) return 0

  const scrolled = progression * (pages - 1)
  const nearest = Math.round(scrolled)
  if (Math.abs(progression - nearest / (pages - 1)) < SAME_PLACE) return nearest

  const page = pageOfText(progression) ?? Math.floor(scrolled)
  return Math.min(Math.max(page, 0), pages - 1)
}

/** The page with the character at this share of the chapter's text. */
export function pageOfText(win: Window, progression: number): number | null {
  const doc = win.document
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
  const texts: Text[] = []
  let length = 0
  while (walker.nextNode()) {
    const text = walker.currentNode as Text
    texts.push(text)
    length += text.data.length
  }

  let left = Math.floor(progression * length)
  for (const text of texts) {
    if (left >= text.data.length) {
      left -= text.data.length
      continue
    }
    // The space between two paragraphs has no box: the next text has one.
    const range = doc.createRange()
    range.setStart(text, left)
    range.setEnd(text, text.data.length)
    const box = range.getClientRects()[0]
    if (box) return pageOfBox(win, box)
    left = 0
  }
  return null
}

function pageOfBox(win: Window, box: DOMRect): number {
  const scrolled = Math.abs(scroller(win).scrollLeft)
  // Right to left, the pages go on to the left.
  const fromStart = isRightToLeft(win) ? win.innerWidth - box.right : box.left
  return Math.floor((scrolled + fromStart + 1) / win.innerWidth)
}

function isRightToLeft(win: Window) {
  return win.getComputedStyle(win.document.documentElement).direction === "rtl"
}

function scroller(win: Window) {
  return win.document.scrollingElement ?? win.document.documentElement
}

/**
 * Waits until the chapter's pages stop changing. A chapter is shown before the
 * reader's own font size and margins reach it, and these change which page a
 * paragraph is on.
 */
export async function waitForSettledPages(win: Window): Promise<void> {
  const giveUpAt = Date.now() + GIVE_UP_MS
  let last = ""
  let since = Date.now()
  while (Date.now() < giveUpAt) {
    const root = win.document.documentElement
    const now = [
      scroller(win).scrollWidth,
      win.innerWidth,
      win.innerHeight,
      root.getAttribute("style"),
      win.document.fonts.status,
    ].join()
    if (now !== last) {
      last = now
      since = Date.now()
    } else if (
      win.document.fonts.status !== "loading" &&
      Date.now() - since >= QUIET_MS
    ) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, CHECK_EVERY_MS))
  }
}

/** The same place, worded so that Readium turns to the page that holds it. */
function onItsPage(locator: Locator, win: Window): Locator {
  const id = getHtmlId(locator.locations)
  if (id && win.document.getElementById(id)) return locator
  if (locator.text?.highlight || getCssSelector(locator.locations)) {
    return locator
  }
  const progression = locator.locations.progression
  if (!progression) return locator

  const pages = Math.round(scroller(win).scrollWidth / win.innerWidth)
  if (pages <= 1) return locator
  const page = pageForProgression(progression, pages, (share) =>
    pageOfText(win, share),
  )
  return locator.copyWithLocations({ progression: page / (pages - 1) })
}

const go = (navigator: EpubNavigator, locator: Locator, animated: boolean) =>
  new Promise<boolean>((resolve) => {
    navigator.go(locator, animated, resolve)
  })

const shownWindow = (navigator: EpubNavigator) =>
  navigator._cframes[0]?.iframe.contentWindow ?? null

let latest = 0

/** The reader turned a page: don't take them back to where they came in. */
export function readerMovedOn() {
  latest += 1
}

/**
 * Goes to a place in a chapter that may not be on screen yet.
 *
 * Readium turns to the page once, as soon as the chapter is there. When the
 * chapter's layout changes after that, the page number stays and the text on it
 * doesn't, so the reader could be left on the chapter's first page. In pages,
 * this turns to the place again once the layout has settled.
 *
 * `paged` is false for the scrolling layouts, which follow their own path.
 * `laidOut` is true when the chapter was already on screen.
 */
export async function goToPlace(
  navigator: EpubNavigator,
  locator: Locator,
  options: { animated: boolean; paged: boolean; laidOut: boolean },
): Promise<boolean> {
  const { animated, paged, laidOut } = options
  const mine = ++latest

  const shown = shownWindow(navigator)
  if (paged && laidOut && shown) {
    return go(navigator, onItsPage(locator, shown), animated)
  }

  if (!(await go(navigator, locator, animated))) return false
  if (!paged) return true

  const win = shownWindow(navigator)
  if (!win) return true
  const before = navigator.currentLocator.href
  await waitForSettledPages(win)

  // Someone went elsewhere in the meantime: leave them there.
  if (
    mine !== latest ||
    shownWindow(navigator) !== win ||
    navigator.currentLocator.href !== before
  ) {
    return true
  }
  await go(navigator, onItsPage(locator, win), false)
  return true
}

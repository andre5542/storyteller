import assert from "node:assert/strict"
import { test } from "vitest"

import { type ServerBookList, isLibraryLoading } from "./libraryLoading"

const waiting: ServerBookList = {
  bookCount: undefined,
  failed: false,
  offline: false,
}

void test("loading until the phone's own books have been read", () => {
  assert.equal(
    isLibraryLoading({
      bookCount: undefined,
      isReading: true,
      servers: undefined,
    }),
    true,
  )
})

void test("books on the phone show whatever the server is doing", () => {
  for (const server of [waiting, { ...waiting, failed: true }]) {
    assert.equal(
      isLibraryLoading({ bookCount: 3, isReading: false, servers: [server] }),
      false,
    )
  }
  // A refresh of the list doesn't hide the books already on screen
  assert.equal(
    isLibraryLoading({ bookCount: 3, isReading: true, servers: [waiting] }),
    false,
  )
})

void test("an empty phone without a server is empty", () => {
  assert.equal(
    isLibraryLoading({ bookCount: 0, isReading: false, servers: [] }),
    false,
  )
})

void test("first sync: loading until the server's books are saved", () => {
  const first = (server: ServerBookList) =>
    isLibraryLoading({ bookCount: 0, isReading: false, servers: [server] })

  assert.equal(first(waiting), true)
  assert.equal(first({ ...waiting, bookCount: 12 }), true)
  assert.equal(first({ ...waiting, bookCount: 0 }), false)
})

void test("a server that fails or can't be reached isn't waited for", () => {
  const library = { bookCount: 0, isReading: false }
  const failed = { ...waiting, failed: true }
  const offline = { ...waiting, offline: true }

  assert.equal(isLibraryLoading({ ...library, servers: [failed] }), false)
  assert.equal(isLibraryLoading({ ...library, servers: [offline] }), false)
  // Another server may still answer
  assert.equal(
    isLibraryLoading({ ...library, servers: [offline, waiting] }),
    true,
  )
})

void test("a failed read of the phone's books doesn't load forever", () => {
  assert.equal(
    isLibraryLoading({ bookCount: undefined, isReading: false, servers: [] }),
    false,
  )
})

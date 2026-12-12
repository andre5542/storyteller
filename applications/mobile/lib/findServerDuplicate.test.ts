import { describe, expect, it } from "vitest"

import { findServerDuplicate } from "./findServerDuplicate"

const server = [
  {
    uuid: "1",
    title: "Pride and Prejudice",
    authors: [{ name: "Jane Austen" }],
  },
  { uuid: "2", title: "Les Misérables", authors: [{ name: "Victor Hugo" }] },
  { uuid: "3", title: "Untitled", authors: [] },
]

describe("findServerDuplicate", () => {
  it("matches the same title and author, ignoring case and punctuation", () => {
    expect(
      findServerDuplicate(server, {
        title: "pride & prejudice",
        authors: [{ name: "JANE AUSTEN" }],
      }),
    ).toBeNull()
    expect(
      findServerDuplicate(server, {
        title: "Pride and Prejudice!",
        authors: [{ name: "jane austen" }],
      })?.uuid,
    ).toBe("1")
  })

  it("ignores accents", () => {
    expect(
      findServerDuplicate(server, {
        title: "Les Miserables",
        authors: [{ name: "Victor Hugo" }],
      })?.uuid,
    ).toBe("2")
  })

  it("treats a different author as a different book", () => {
    expect(
      findServerDuplicate(server, {
        title: "Pride and Prejudice",
        authors: [{ name: "Someone Else" }],
      }),
    ).toBeNull()
  })

  it("matches on title alone when either side has no authors", () => {
    expect(
      findServerDuplicate(server, {
        title: "Untitled",
        authors: [{ name: "A" }],
      })?.uuid,
    ).toBe("3")
  })
})

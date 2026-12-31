import { describe, expect, it } from "vitest"

import { spokenFragmentAt } from "@/reader/spokenPlace"

const TEN = "ten chars." // 9 without the space
const sentence = (n: number) => `<span id="s${n}">${TEN}</span> `
const html = `<html><head><title>${TEN.repeat(50)}</title></head><body>
<!-- <span id="s9">not this</span> --><style>p { margin: ${"0 ".repeat(200)} }</style>
<h1 id='title'>${TEN}</h1>
<p id="p1">${sentence(0)}${sentence(1)}</p>
<p id="p2" class="x">${sentence(2)}${sentence(3)}</p></body></html>`
// The title and four sentences: each is a fifth of the text
const spoken = ["s0", "s1", "s2", "s3"]

describe("spokenFragmentAt", () => {
  it("keeps the sentence that the place names", () => {
    expect(spokenFragmentAt(html, spoken, { fragment: "s2" })).toBe("s2")
  })

  it("finds the sentence by how much of the chapter comes before it", () => {
    expect(spokenFragmentAt(html, spoken, { progression: 0.2 })).toBe("s0")
    expect(spokenFragmentAt(html, spoken, { progression: 0.41 })).toBe("s1")
    expect(spokenFragmentAt(html, spoken, { progression: 0.79 })).toBe("s2")
    expect(spokenFragmentAt(html, spoken, { progression: 1 })).toBe("s3")
  })

  it("starts at the first sentence before any is spoken", () => {
    expect(spokenFragmentAt(html, spoken, { progression: 0.1 })).toBe("s0")
    expect(spokenFragmentAt(html, spoken, {})).toBe("s0")
  })

  it("goes to the first sentence of a paragraph that the place names", () => {
    const place = { fragment: "p2", progression: 0 }
    expect(spokenFragmentAt(html, spoken, place)).toBe("s2")
  })

  it("goes by how far when the named id is not in the chapter", () => {
    const place = { fragment: "gone", progression: 0.65 }
    expect(spokenFragmentAt(html, spoken, place)).toBe("s2")
  })

  it("is null in a chapter without audio", () => {
    expect(spokenFragmentAt(html, [], { progression: 0.5 })).toBe(null)
    expect(spokenFragmentAt("<p>x</p>", ["s0"], { progression: 0 })).toBe(null)
  })
})

import assert from "node:assert/strict"

import { describe, test } from "vitest"

import { type Highlight } from "@/database/highlights"
import { type UUID } from "@/uuid"

import { readerHighlights } from "./readerHighlights"

describe("readerHighlights", () => {
  test("passes no null fields to the reader", () => {
    const highlight = {
      uuid: "6b0c2f1e-1111-4222-8333-944445555666" as UUID,
      bookUuid: "0b4c4a4e-1111-4222-8333-944445555666" as UUID,
      color: "yellow",
      locator: {
        href: "OEBPS/ch1.xhtml",
        type: "application/xhtml+xml",
        locations: { progression: 0 },
        text: { highlight: "Quixotically" },
      },
      dirty: "false",
      modifiedAt: null,
      note: null,
      style: null,
      createdAt: "2026-12-16T00:00:00.000Z",
      updatedAt: "2026-12-16T00:00:00.000Z",
    } as Highlight

    const [drawn] = readerHighlights([highlight])

    assert.deepEqual(drawn, {
      uuid: highlight.uuid,
      color: "yellow",
      locator: highlight.locator,
    })
    assert.ok(Object.values(drawn ?? {}).every((value) => value !== null))
  })

  test("draws nothing before the highlights load", () => {
    assert.deepEqual(readerHighlights(undefined), [])
  })
})

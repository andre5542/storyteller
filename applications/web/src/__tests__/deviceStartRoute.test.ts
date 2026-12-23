import assert from "node:assert"

import { NextRequest } from "next/server"
import { describe, it } from "vitest"

import { setupTestDb } from "@/__tests__/harness/testDb"
import { POST } from "@/app/api/v2/device/start/route"
import { getSettings, updateSettings } from "@/database/settings"
import { getRequestOrigin } from "@/deviceAuthorization"

type StartResponse = {
  verification_uri: string
  verification_uri_complete: string
  qr_svg_url: string
}

// `node server.js` builds request URLs from the address it listens on, which
// is HOSTNAME=0.0.0.0 in the Docker image.
function startRequest(headers: Record<string, string>) {
  return new NextRequest("http://0.0.0.0:8001/api/v2/device/start", {
    method: "POST",
    headers,
  })
}

async function start(headers: Record<string, string>) {
  const response = await POST(startRequest(headers))
  return (await response.json()) as StartResponse
}

describe("POST /api/v2/device/start", () => {
  it("gives a device the address it reached the server at", async () => {
    using _testDb = setupTestDb()
    const body = await start({ Host: "storyteller.local:8001" })

    assert.strictEqual(
      body.verification_uri,
      "http://storyteller.local:8001/device",
    )
    assert.ok(
      body.verification_uri_complete.startsWith(
        "http://storyteller.local:8001/device?device_code=",
      ),
    )
    assert.ok(
      body.qr_svg_url.startsWith(
        "http://storyteller.local:8001/api/v2/device/qr/",
      ),
    )
  })

  it("never gives out the address the server listens on", async () => {
    using _testDb = setupTestDb()
    await updateSettings({
      ...(await getSettings()),
      webUrl: "https://books.example.com",
    })
    const cases: Record<string, string>[] = [{}, { Host: "0.0.0.0:8001" }]
    for (const headers of cases) {
      const body = await start(headers)
      assert.strictEqual(
        body.verification_uri,
        "https://books.example.com/device",
      )
    }
  })
})

describe("getRequestOrigin", () => {
  it("prefers the browser's Origin", () => {
    assert.strictEqual(
      getRequestOrigin(
        startRequest({
          Origin: "https://books.example.com",
          Host: "storyteller.local:8001",
        }),
      ),
      "https://books.example.com",
    )
  })

  it("uses what a reverse proxy forwards", () => {
    assert.strictEqual(
      getRequestOrigin(
        startRequest({
          Host: "storyteller:8001",
          "X-Forwarded-Host": "books.example.com, inner.example.com",
          "X-Forwarded-Proto": "https, http",
        }),
      ),
      "https://books.example.com",
    )
  })

  it("falls back on a header that is no address", () => {
    assert.strictEqual(
      getRequestOrigin(startRequest({ Host: "not a host" })),
      "http://0.0.0.0:8001",
    )
  })
})

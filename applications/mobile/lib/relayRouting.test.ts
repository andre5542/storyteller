import assert from "node:assert/strict"

import { describe, test } from "vitest"

import { relayLocalPorts, routeThroughRelay } from "./relayRouting"

const config = {
  enabled: true,
  shareLocal: true,
  useInApp: true,
  ports: [8001, 5758],
}

const running = {
  state: "Running",
  forwards: [
    { listen: "127.0.0.1:8001", listening: true },
    { listen: "0.0.0.0:5758", listening: true },
  ],
}

describe("relayLocalPorts", () => {
  test("lists the forwarded ports while the relay is connected", () => {
    assert.deepEqual(relayLocalPorts(config, running), [8001, 5758])
  })

  test("is empty unless the relay is connected and the switch is on", () => {
    assert.deepEqual(
      relayLocalPorts({ ...config, useInApp: false }, running),
      [],
    )
    assert.deepEqual(
      relayLocalPorts({ ...config, enabled: false }, running),
      [],
    )
    assert.deepEqual(
      relayLocalPorts({ ...config, shareLocal: false }, running),
      [],
    )
    for (const state of ["Stopped", "Starting", "NeedsLogin", "Error"]) {
      assert.deepEqual(relayLocalPorts(config, { ...running, state }), [])
    }
  })

  test("skips ports that failed to open", () => {
    assert.deepEqual(
      relayLocalPorts(config, {
        state: "Running",
        forwards: [
          { listen: "127.0.0.1:8001", listening: false },
          { listen: "127.0.0.1:5758", listening: true },
        ],
      }),
      [5758],
    )
  })
})

describe("routeThroughRelay", () => {
  const ports = [8001, 5758]

  test("switches a server on a forwarded port to 127.0.0.1", () => {
    assert.equal(
      routeThroughRelay("http://storyteller.local:8001/", ports),
      "http://127.0.0.1:8001/",
    )
    assert.equal(
      routeThroughRelay("http://100.101.102.103:8001", ports),
      "http://127.0.0.1:8001/",
    )
    assert.equal(
      routeThroughRelay("HTTP://Inspiron5675:8001/api/v2?x=1", ports),
      "http://127.0.0.1:8001/api/v2?x=1",
    )
  })

  test("leaves everything else alone", () => {
    for (const url of [
      // Relay not connected
      ["http://storyteller.local:8001/", []],
      // Port not forwarded, or the default port
      ["http://storyteller.local:9000/", ports],
      ["http://storyteller.local/", ports],
      // TLS would not match 127.0.0.1
      ["https://storyteller.local:8001/", ports],
      // Already local
      ["http://127.0.0.1:8001/", ports],
      ["http://localhost:8001/", ports],
      // Not a URL
      ["storyteller.local:8001", ports],
    ] as const) {
      assert.equal(routeThroughRelay(url[0], url[1]), url[0])
    }
  })

  test("keeps an IPv6 server's path", () => {
    assert.equal(
      routeThroughRelay("http://[fd7a:115c::1]:8001/", ports),
      "http://127.0.0.1:8001/",
    )
  })
})

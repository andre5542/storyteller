import assert from "node:assert/strict"

import { describe, test } from "vitest"

import { NO_ROUTE, relayRoute, routeThroughRelay } from "./relayRouting"

const config = {
  enabled: true,
  shareLocal: true,
  useInApp: true,
  target: "desktop.tail1234.ts.net",
  ports: [8001, 5758],
}

const running = {
  state: "Running",
  forwards: [
    { listen: "127.0.0.1:8001", listening: true },
    { listen: "0.0.0.0:5758", listening: true },
  ],
}

describe("relayRoute", () => {
  test("lists the forwarded ports and the server's names while connected", () => {
    assert.deepEqual(relayRoute(config, running), {
      ports: [8001, 5758],
      hosts: ["storyteller.local", "desktop.tail1234.ts.net", "desktop"],
    })
  })

  test("takes the host from an IP or host:port target", () => {
    assert.deepEqual(
      relayRoute({ ...config, target: "100.101.102.103" }, running).hosts,
      ["storyteller.local", "100.101.102.103"],
    )
    assert.deepEqual(
      relayRoute({ ...config, target: " Desktop:8001 " }, running).hosts,
      ["storyteller.local", "desktop"],
    )
  })

  test("is empty unless the relay is connected and the switch is on", () => {
    assert.equal(relayRoute({ ...config, useInApp: false }, running), NO_ROUTE)
    assert.equal(relayRoute({ ...config, enabled: false }, running), NO_ROUTE)
    assert.equal(
      relayRoute({ ...config, shareLocal: false }, running),
      NO_ROUTE,
    )
    for (const state of ["Stopped", "Starting", "NeedsLogin", "Error"]) {
      assert.equal(relayRoute(config, { ...running, state }), NO_ROUTE)
    }
  })

  test("skips ports that failed to open", () => {
    assert.deepEqual(
      relayRoute(config, {
        state: "Running",
        forwards: [
          { listen: "127.0.0.1:8001", listening: false },
          { listen: "127.0.0.1:5758", listening: true },
        ],
      }).ports,
      [5758],
    )
    assert.equal(
      relayRoute(config, {
        state: "Running",
        forwards: [{ listen: "127.0.0.1:8001", listening: false }],
      }),
      NO_ROUTE,
    )
  })
})

describe("routeThroughRelay", () => {
  const route = relayRoute(config, running)

  test("switches the relay's server to 127.0.0.1", () => {
    assert.equal(
      routeThroughRelay("http://storyteller.local:8001/", route),
      "http://127.0.0.1:8001/",
    )
    assert.equal(
      routeThroughRelay("HTTP://Storyteller.Local.:8001/api/v2?x=1", route),
      "http://127.0.0.1:8001/api/v2?x=1",
    )
    assert.equal(
      routeThroughRelay("http://desktop:8001", route),
      "http://127.0.0.1:8001/",
    )
    assert.equal(
      routeThroughRelay("http://desktop.tail1234.ts.net:5758/", route),
      "http://127.0.0.1:5758/",
    )
  })

  test("matches an IPv6 target with or without brackets", () => {
    const v6 = relayRoute({ ...config, target: "fd7a:115c::1" }, running)
    assert.equal(
      routeThroughRelay("http://[fd7a:115c::1]:8001/", v6),
      "http://127.0.0.1:8001/",
    )
  })

  test("leaves every other server alone, even on a forwarded port", () => {
    for (const [url, r] of [
      // Relay not connected
      ["http://storyteller.local:8001/", NO_ROUTE],
      // Another server on the same port: the relay doesn't lead there
      ["http://friend.example.org:8001/", route],
      ["http://192.168.50.20:8001/", route],
      ["http://100.64.9.9:8001/", route],
      // Port not forwarded, or the default port
      ["http://storyteller.local:9000/", route],
      ["http://storyteller.local/", route],
      // TLS would not match 127.0.0.1
      ["https://storyteller.local:8001/", route],
      // Already local
      ["http://127.0.0.1:8001/", route],
      ["http://localhost:8001/", route],
      // Not a URL
      ["storyteller.local:8001", route],
    ] as const) {
      assert.equal(routeThroughRelay(url, r), url)
    }
  })
})

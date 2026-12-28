import { createRequire } from "node:module"
import { dirname, join } from "node:path"

import { expect, it } from "vitest"

const web = join(import.meta.dirname, "../../package.json")

// The ratings chart is drawn by the app inside a container from web-ui. The two
// share recharts' context only when they load the same copy of it, and a second
// copy appears when their react-is versions differ.
it("shares one copy of recharts with web-ui", () => {
  const fromWeb = createRequire(web)
  const fromWebUi = createRequire(
    join(dirname(web), "../../libraries/web-ui/package.json"),
  )

  expect(fromWebUi.resolve("recharts")).toBe(fromWeb.resolve("recharts"))
})

/**
 * Real catalog responses, saved on December 22, 2026 by CrossInk's
 * scripts/capture_opds_fixtures.py (run with --user-agent Storyteller, so
 * they are what this server is answered). Each fixture is <name>.body plus
 * <name>.json in fixtures/<catalog id>/.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

export type RecordedResponse = {
  catalog: string
  name: string
  url: string
  finalUrl: string
  status: number | null
  contentType: string
  body: Buffer
}

export const FIXTURE_DIR = join(import.meta.dirname, "fixtures")

type Meta = {
  url: string
  final_url: string
  status?: number
  content_type?: string
}

export function loadRecorded(catalog?: string): RecordedResponse[] {
  if (!existsSync(FIXTURE_DIR)) return []
  const catalogs = catalog
    ? [catalog]
    : readdirSync(FIXTURE_DIR, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
  const found: RecordedResponse[] = []
  for (const id of catalogs) {
    const dir = join(FIXTURE_DIR, id)
    if (!existsSync(dir)) continue
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith(".json")) continue
      const name = file.slice(0, -".json".length)
      const meta = JSON.parse(readFileSync(join(dir, file), "utf-8")) as Meta
      found.push({
        catalog: id,
        name,
        url: meta.url,
        finalUrl: meta.final_url,
        status: meta.status ?? null,
        contentType: meta.content_type ?? "",
        body: readFileSync(join(dir, `${name}.body`)),
      })
    }
  }
  return found
}

export function recorded(catalog: string, name: string): RecordedResponse {
  const found = loadRecorded(catalog).find((r) => r.name === name)
  if (!found) throw new Error(`No recorded ${catalog}/${name}`)
  return found
}

/** A saved OPDS 1 feed the server would parse. */
export function isAtomFeed(response: RecordedResponse) {
  return (
    response.status === 200 &&
    response.name !== "search-description" &&
    response.name !== "download-start" &&
    /atom\+xml|application\/xml|text\/xml/.test(response.contentType)
  )
}

import { BADGE_FACET_SECTIONS } from "@/facet-sections"
import { type ShelfFilterIssue } from "@/shelves"
import { useGetLibraryCountsQuery } from "@/store/api"

export type CountResult = {
  count: number | undefined
  isLoading: boolean
  issues?: ShelfFilterIssue[]
}

export type LibraryCounts = Record<string, CountResult>

const NAV_FACET_KEYS = ["books", ...BADGE_FACET_SECTIONS] as const

export function useLibraryCounts(): LibraryCounts {
  // The sidebar stays mounted across pages, so without these the counts are
  // only as fresh as the last book event this tab happened to receive.
  const { data, isLoading } = useGetLibraryCountsQuery(undefined, {
    refetchOnFocus: true,
    refetchOnReconnect: true,
  })

  const result: LibraryCounts = {}

  for (const key of NAV_FACET_KEYS) {
    result[key] = { count: data?.[key], isLoading }
  }

  for (const [uuid, count] of Object.entries(data?.collections ?? {})) {
    result[`collection:${uuid}`] = { count, isLoading }
  }

  for (const [uuid, count] of Object.entries(data?.shelves ?? {})) {
    result[`shelf:${uuid}`] = { count, isLoading }
  }

  for (const [uuid, issues] of Object.entries(data?.shelfIssues ?? {})) {
    result[`shelf:${uuid}`] = { count: undefined, isLoading, issues }
  }

  return result
}

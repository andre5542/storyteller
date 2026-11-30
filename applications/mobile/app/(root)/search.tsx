import { useState } from "react"

import { LIBRARY_SORTS } from "@/components/BookBrowser"
import { BookGrid } from "@/components/BookGrid"
import { Input } from "@/components/ui/input"
import { useBookSearch } from "@/hooks/useBookSearch"

export default function SearchScreen() {
  const [search, setSearch] = useState("")

  const results = useBookSearch(search)

  return (
    <BookGrid
      title="Search"
      books={results}
      refreshable={false}
      sorts={["default", ...LIBRARY_SORTS]}
      defaultSortLabel="Best match"
      sortKey="search"
      emptyText={
        search.trim() ? "No matching books." : "Type to search your library."
      }
      header={
        <Input
          className="mx-safe-or-4 mb-2 w-auto"
          accessibilityLabel="Search books"
          autoFocus
          maxFontSizeMultiplier={2}
          value={search}
          onChangeText={setSearch}
          placeholder="Search"
          returnKeyType="search"
        />
      }
    />
  )
}

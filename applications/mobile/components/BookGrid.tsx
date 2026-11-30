import { type ReactNode } from "react"

import { type BookWithRelations } from "@/database/books"
import { type BookSort } from "@/lib/library"

import { BookBrowser } from "./BookBrowser"
import { BookScreen } from "./BookScreen"

interface Props {
  title: string
  books: readonly BookWithRelations[]
  header?: ReactNode
  refreshable?: boolean
  /** See BookBrowser: the first sort is the default */
  sorts?: readonly BookSort[]
  defaultSortLabel?: string
  sortKey?: string
  showFilters?: boolean
  emptyText?: string
}

export function BookGrid({ title, ...browserProps }: Props) {
  return (
    <BookScreen title={title}>
      <BookBrowser {...browserProps} />
    </BookScreen>
  )
}

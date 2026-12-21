import { type Permission } from "@/database/users"
import * as icon from "@/icons"
import { type StyledIcon } from "@/icons"
import {
  SIDEBAR_BUILTINS,
  type SidebarBuiltinGroup,
  type SidebarBuiltinKey,
} from "@/sidebar-builtins"

export type SidebarGroup = SidebarBuiltinGroup

type AppSidebarLabelKey =
  | "home"
  | "books"
  | "alignmentQuality"
  | "readingStats"
  | "syncLog"
  | "highlights"
type LibraryLabelKey =
  | "Series.plain"
  | "Authors.plain"
  | "Narrators.plain"
  | "Translators.plain"
  | "Tags.plain"
  | "PublicationYear.plain"
  | "Rating.plain"
  | "Status.plain"
  | "Formats.plain"
  | "AudiobookKinds.plain"
  | "Languages.plain"
  | "Identifier.plain"

type BuiltinMetaBase = {
  icon: StyledIcon
  href: string
  countKey?: string
  permission?: Permission
}

type BuiltinMeta =
  | (BuiltinMetaBase & { labelNs: "AppSidebar"; labelKey: AppSidebarLabelKey })
  | (BuiltinMetaBase & { labelNs: "LibraryPage"; labelKey: LibraryLabelKey })

export type BuiltinSidebarItem = BuiltinMeta & {
  key: string
  group: SidebarGroup
}

const BUILTIN_META = {
  home: {
    icon: icon.Home,
    href: "/",
    labelNs: "AppSidebar",
    labelKey: "home",
  },
  books: {
    icon: icon.BookAlt,
    href: "/books",
    countKey: "books",
    labelNs: "AppSidebar",
    labelKey: "books",
  },
  "alignment-quality": {
    icon: icon.ReportAnalytics,
    href: "/quality",
    permission: "bookProcess",
    labelNs: "AppSidebar",
    labelKey: "alignmentQuality",
  },
  "reading-stats": {
    icon: icon.ChartBar,
    href: "/stats",
    labelNs: "AppSidebar",
    labelKey: "readingStats",
  },
  "sync-log": {
    icon: icon.History,
    href: "/stats/sync-log",
    labelNs: "AppSidebar",
    labelKey: "syncLog",
  },
  highlights: {
    icon: icon.Highlight,
    href: "/highlights",
    labelNs: "AppSidebar",
    labelKey: "highlights",
  },
  series: {
    icon: icon.List,
    href: "/series",
    countKey: "series",
    labelNs: "LibraryPage",
    labelKey: "Series.plain",
  },
  authors: {
    icon: icon.User,
    href: "/authors",
    countKey: "authors",
    labelNs: "LibraryPage",
    labelKey: "Authors.plain",
  },
  narrators: {
    icon: icon.Microphone2,
    href: "/narrators",
    countKey: "narrators",
    labelNs: "LibraryPage",
    labelKey: "Narrators.plain",
  },
  translators: {
    icon: icon.Language,
    href: "/translators",
    countKey: "translators",
    labelNs: "LibraryPage",
    labelKey: "Translators.plain",
  },
  tags: {
    icon: icon.Tag,
    href: "/tags",
    countKey: "tags",
    labelNs: "LibraryPage",
    labelKey: "Tags.plain",
  },
  "publication-years": {
    icon: icon.Calendar,
    href: "/publication-years",
    countKey: "publicationYears",
    labelNs: "LibraryPage",
    labelKey: "PublicationYear.plain",
  },
  ratings: {
    icon: icon.Star,
    href: "/ratings",
    countKey: "ratings",
    labelNs: "LibraryPage",
    labelKey: "Rating.plain",
  },
  statuses: {
    icon: icon.CircleCheck,
    href: "/statuses",
    countKey: "statuses",
    labelNs: "LibraryPage",
    labelKey: "Status.plain",
  },
  formats: {
    icon: icon.Stack,
    href: "/formats",
    labelNs: "LibraryPage",
    labelKey: "Formats.plain",
  },
  "audio-kinds": {
    icon: icon.Headphones,
    href: "/audio-kinds",
    labelNs: "LibraryPage",
    labelKey: "AudiobookKinds.plain",
  },
  languages: {
    icon: icon.Language,
    href: "/languages",
    labelNs: "LibraryPage",
    labelKey: "Languages.plain",
  },
  identifiers: {
    icon: icon.Link,
    href: "/identifiers",
    countKey: "identifiers",
    labelNs: "LibraryPage",
    labelKey: "Identifier.plain",
  },
} as const satisfies Record<SidebarBuiltinKey, BuiltinMeta>

export const BUILTIN_SIDEBAR_ITEMS: BuiltinSidebarItem[] = SIDEBAR_BUILTINS.map(
  (b) => ({
    key: b.key,
    group: b.group,
    ...BUILTIN_META[b.key],
  }),
)

export const BUILTIN_SIDEBAR_MAP: Record<string, BuiltinSidebarItem> =
  Object.fromEntries(BUILTIN_SIDEBAR_ITEMS.map((item) => [item.key, item]))

export const COLLECTION_ICON = icon.Book
export const SHELF_ICON = icon.Bookmark

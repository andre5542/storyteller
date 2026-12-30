import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { type ReactNode, createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, test, vi } from "vitest"

import { type ServerConnection } from "@/store/slices/serverConnectionSlice"

/**
 * What the home screen says at launch, before and after the books are read.
 * Everything native is stubbed; the queries answer what each test sets here.
 */
const { queries, stub } = vi.hoisted(() => {
  const pending = {
    data: undefined as unknown[] | undefined,
    isLoading: true,
    isFetching: true,
    isError: false,
  }
  return {
    queries: {
      pending,
      books: pending,
      servers: pending,
      serverBooks: pending,
      connections: {} as Record<string, ServerConnection>,
    },
    /** A component that renders only its children */
    stub: ({ children }: { children?: ReactNode }) => children ?? null,
  }
})

vi.mock("react-native", () => ({
  ActivityIndicator: () => "[spinner]",
  Image: stub,
  Pressable: stub,
  RefreshControl: stub,
  ScrollView: stub,
  TouchableOpacity: stub,
  View: stub,
}))
vi.mock("expo-document-picker", () => ({}))
vi.mock("expo-router", () => ({
  Link: stub,
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({}),
  useRouter: () => ({}),
}))
vi.mock("expo-status-bar", () => ({ StatusBar: stub }))
vi.mock("lucide-react-native", () => ({ EllipsisVertical: stub }))
vi.mock("@/components/BookBrowser", () => ({ LIBRARY_SORTS: [] }))
vi.mock("@/components/BookGrid", () => ({ BookGrid: stub }))
vi.mock("@/components/MiniPlayerWidget", () => ({ MiniPlayerWidget: stub }))
vi.mock("@/components/ServerConnectionIndicator", () => ({
  ServerConnectionIndicator: stub,
}))
vi.mock("@/components/Shelf", () => ({
  Shelf: ({ label, books }: { label: string; books: unknown[] }) =>
    books.length ? `[${label}: ${books.length}]` : null,
}))
vi.mock("@/components/ui/Group", () => ({ Group: stub }))
vi.mock("@/components/ui/button", () => ({ Button: stub }))
vi.mock("@/components/ui/icon", () => ({ Icon: stub }))
vi.mock("@/components/ui/input", () => ({ Input: stub }))
vi.mock("@/components/ui/menu", () => ({ Menu: stub }))
vi.mock("@/components/ui/text", () => ({ Text: stub }))
vi.mock("@/hooks/useCatalogServer", () => ({ useCatalogServer: () => null }))
vi.mock("@/hooks/useColorTheme", () => ({ useColorTheme: () => ({}) }))
vi.mock("@/hooks/useLibraryPrefs", () => ({ preloadLibraryPrefs: () => {} }))
vi.mock("@/store/actions", () => ({}))
vi.mock("@/store/appState", () => ({
  useAppDispatch: () => () => {},
  useAppSelector: (selector: (state: unknown) => unknown) =>
    selector({ serverConnection: queries.connections }),
}))
vi.mock("@/store/localApi", () => ({
  useListBooksQuery: () => queries.books,
  useListCollectionsQuery: () => queries.pending,
  useListServersQuery: () => queries.servers,
}))
vi.mock("@/store/serverApi", () => ({
  serverApi: {
    endpoints: { listBooks: { select: () => () => queries.serverBooks } },
  },
}))

// The logo is loaded with require(), which only Metro understands for images
createRequire(import.meta.url).extensions[".png"] = () => {}

const { default: Home } = await import("../app/(root)/index")

const NO_BOOKS = "You don’t have any books available, yet!"
const LOADING = "Loading your books…"

const SERVER = { uuid: "server-1" }

function answered(data: unknown[]) {
  return { data, isLoading: false, isFetching: false, isError: false }
}

function book(uuid: string) {
  return {
    uuid,
    title: uuid,
    createdAt: "2026-12-01 10:00:00",
    authors: [],
    narrators: [],
    creators: [],
    series: [],
    collections: [],
    tags: [],
  }
}

const home = () => renderToStaticMarkup(createElement(Home))

beforeEach(() => {
  queries.books = queries.pending
  queries.servers = queries.pending
  queries.serverBooks = queries.pending
  queries.connections = {}
})

void test("launch: says it's loading, not that there are no books", () => {
  for (const servers of [
    queries.pending,
    answered([SERVER]),
    // No server: books imported on the phone are still being read
    answered([]),
  ]) {
    queries.servers = servers
    assert.ok(!home().includes(NO_BOOKS))
    assert.ok(home().includes(LOADING))
  }
})

void test("the phone's books show without waiting for the server", () => {
  queries.books = answered([book("a"), book("b")])
  queries.servers = answered([SERVER])

  assert.ok(home().includes("[Recently added: 2]"))
  assert.ok(!home().includes(NO_BOOKS))
  assert.ok(!home().includes(LOADING))
})

void test("first sync: loading until the server's books are on the phone", () => {
  queries.books = answered([])
  queries.servers = answered([SERVER])
  assert.ok(home().includes(LOADING))
  assert.ok(!home().includes(NO_BOOKS))

  queries.serverBooks = answered([book("a")])
  assert.ok(home().includes(LOADING))
  assert.ok(!home().includes(NO_BOOKS))
})

void test("an empty library still says so", () => {
  queries.books = answered([])

  queries.servers = answered([])
  assert.ok(home().includes(NO_BOOKS))
  assert.ok(!home().includes(LOADING))

  queries.servers = answered([SERVER])
  queries.serverBooks = answered([])
  assert.ok(home().includes(NO_BOOKS))
  assert.ok(!home().includes(LOADING))
})

void test("an empty phone doesn't wait for a server it can't reach", () => {
  queries.books = answered([])
  queries.servers = answered([SERVER])
  queries.connections = {
    [SERVER.uuid]: {
      status: "unreachable",
      checkedAt: 1,
      lastConnectedAt: null,
      error: "Timed out",
    },
  }

  assert.ok(home().includes(NO_BOOKS))
  assert.ok(!home().includes(LOADING))
})

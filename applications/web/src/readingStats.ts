// Reading and listening stats derived from progression_history.
//
// The server writes at most one history point per book every 5 minutes
// (see upsertProgression), so these numbers describe *which days* someone
// read or listened, not how long. Everything here is pure so it can run in
// the browser with the reader's own time zone.

export type HistoryPoint = {
  bookUuid: string
  /** Epoch milliseconds */
  modified: number
  progression: number
  deviceName: string
  sourceFormat: string | null
}

export type DayCount = { date: string; points: number }

export type BookStats = {
  bookUuid: string
  activeDays: number
  firstDate: string
  lastDate: string
  lastModified: number
  startProgression: number
  latestProgression: number
}

export type GroupStats = { key: string; activeDays: number; lastDate: string }

export type ReadingStats = {
  totalActiveDays: number
  activeDaysLast30: number
  currentStreak: number
  longestStreak: number
  longestStreakEnd: string | null
  /** One entry per calendar day, oldest first, ending today */
  calendar: DayCount[]
  books: BookStats[]
  devices: GroupStats[]
  formats: GroupStats[]
  booksFinished: number
}

export const FINISHED_PROGRESSION = 0.98

function dayKeyFormatter(timeZone: string) {
  // en-CA formats as YYYY-MM-DD, which also sorts lexically
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
}

/** Shift a YYYY-MM-DD key by whole days without touching time zones */
export function addDays(dayKey: string, days: number): string {
  const [y, m, d] = dayKey.split("-").map(Number) as [number, number, number]
  const date = new Date(Date.UTC(y, m - 1, d + days))
  return date.toISOString().slice(0, 10)
}

function streakEndingAt(days: Set<string>, end: string): number {
  let length = 0
  let cursor = end
  while (days.has(cursor)) {
    length++
    cursor = addDays(cursor, -1)
  }
  return length
}

function groupStats(byKey: Map<string, Set<string>>): GroupStats[] {
  return [...byKey.entries()]
    .map(([key, days]) => ({
      key,
      activeDays: days.size,
      lastDate: [...days].sort().at(-1) ?? "",
    }))
    .sort(
      (a, b) =>
        b.lastDate.localeCompare(a.lastDate) || b.activeDays - a.activeDays,
    )
}

function addTo(map: Map<string, Set<string>>, key: string, day: string) {
  let set = map.get(key)
  if (!set) {
    set = new Set()
    map.set(key, set)
  }
  set.add(day)
}

export function computeReadingStats(
  points: HistoryPoint[],
  {
    timeZone,
    now = Date.now(),
    calendarDays = 365,
  }: { timeZone: string; now?: number; calendarDays?: number },
): ReadingStats {
  const toDay = dayKeyFormatter(timeZone)
  const today = toDay.format(now)

  const sorted = [...points].sort((a, b) => a.modified - b.modified)

  const pointsByDay = new Map<string, number>()
  const daysByDevice = new Map<string, Set<string>>()
  const daysByFormat = new Map<string, Set<string>>()
  const daysByBook = new Map<string, Set<string>>()
  const books = new Map<string, BookStats>()

  for (const point of sorted) {
    const day = toDay.format(point.modified)
    pointsByDay.set(day, (pointsByDay.get(day) ?? 0) + 1)
    addTo(daysByDevice, point.deviceName, day)
    addTo(daysByFormat, point.sourceFormat ?? "unknown", day)
    addTo(daysByBook, point.bookUuid, day)

    const book = books.get(point.bookUuid)
    if (!book) {
      books.set(point.bookUuid, {
        bookUuid: point.bookUuid,
        activeDays: 0,
        firstDate: day,
        lastDate: day,
        lastModified: point.modified,
        startProgression: point.progression,
        latestProgression: point.progression,
      })
    } else {
      book.lastDate = day
      book.lastModified = point.modified
      book.latestProgression = point.progression
    }
  }

  for (const [uuid, days] of daysByBook) {
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    books.get(uuid)!.activeDays = days.size
  }

  const activeDays = new Set(pointsByDay.keys())

  let longestStreak = 0
  let longestStreakEnd: string | null = null
  for (const day of [...activeDays].sort()) {
    // Only count from the last day of each run
    if (activeDays.has(addDays(day, 1))) continue
    const length = streakEndingAt(activeDays, day)
    if (length > longestStreak) {
      longestStreak = length
      longestStreakEnd = day
    }
  }

  // A streak is still alive if the last active day was today or yesterday
  const currentStreak = activeDays.has(today)
    ? streakEndingAt(activeDays, today)
    : streakEndingAt(activeDays, addDays(today, -1))

  const thirtyDaysAgo = addDays(today, -29)
  let activeDaysLast30 = 0
  for (const day of activeDays) {
    if (day >= thirtyDaysAgo && day <= today) activeDaysLast30++
  }

  const calendar: DayCount[] = []
  for (let i = calendarDays - 1; i >= 0; i--) {
    const date = addDays(today, -i)
    calendar.push({ date, points: pointsByDay.get(date) ?? 0 })
  }

  const bookList = [...books.values()].sort(
    (a, b) => b.lastModified - a.lastModified,
  )

  return {
    totalActiveDays: activeDays.size,
    activeDaysLast30,
    currentStreak,
    longestStreak,
    longestStreakEnd,
    calendar,
    books: bookList,
    devices: groupStats(daysByDevice),
    formats: groupStats(daysByFormat),
    booksFinished: bookList.filter(
      (b) => b.latestProgression >= FINISHED_PROGRESSION,
    ).length,
  }
}

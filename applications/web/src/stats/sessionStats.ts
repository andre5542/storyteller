// Fork addition: turns reading and listening sessions from every device into
// one set of stats. Pure functions, so the page, the app and the tests all
// get the same numbers from the same sessions.

import {
  type SessionFormat,
  type SessionKind,
} from "@/schemas/v3/readingSessions.ts"

/**
 * The user setting that holds how many minutes of reading or listening a day
 * needs to count toward the streak.
 */
export const STREAK_MINIMUM_SETTING = "statsStreakMinimumMinutes"
export const DEFAULT_STREAK_MINIMUM_MINUTES = 5

export type StatsSession = {
  bookUuid: string
  kind: SessionKind
  format: SessionFormat
  deviceName: string
  started: number
  ended: number
  seconds: number
  utcOffset: number | null
}

export type StatsOptions = {
  /** The time to count "today" from, in milliseconds */
  now: number
  /**
   * The reader's time zone (IANA name), for sessions that didn't send their
   * own offset from UTC. Defaults to UTC.
   */
  timeZone?: string
  /** Minutes a day needs to count toward the streak */
  streakMinimumMinutes: number
}

export type TimeSplit = {
  readSeconds: number
  listenSeconds: number
  totalSeconds: number
}

export type DayStats = TimeSplit & {
  /** Local date, YYYY-MM-DD */
  date: string
  sessions: number
  streakDay: boolean
}

export type BookStats = TimeSplit & {
  bookUuid: string
  title: string | null
  sessions: number
  averageSessionSeconds: number
  firstDate: string
  lastDate: string
  devices: string[]
  /** Seconds per format: ebook, audiobook, readaloud */
  formats: Partial<Record<SessionFormat, number>>
}

export type DeviceStats = TimeSplit & {
  deviceName: string
  sessions: number
}

export type StatsSummary = {
  today: TimeSplit & { date: string }
  week: TimeSplit & { start: string }
  allTime: TimeSplit & { sessions: number; days: number }
  streak: {
    current: number
    longest: number
    minimumMinutes: number
    /** Whether today already counts toward the streak */
    todayCounts: boolean
  }
  days: DayStats[]
  books: BookStats[]
  devices: DeviceStats[]
  /** Seconds started in each local hour, 0 to 23 */
  hours: number[]
  /** Seconds per local weekday, Monday first */
  weekdays: number[]
}

type LocalParts = {
  date: string
  dayNumber: number
  hour: number
  weekday: number
}

const MS_PER_DAY = 24 * 60 * 60 * 1000

function pad(value: number) {
  return String(value).padStart(2, "0")
}

function partsFromShiftedDate(shifted: Date): LocalParts {
  const year = shifted.getUTCFullYear()
  const month = shifted.getUTCMonth() + 1
  const day = shifted.getUTCDate()
  const dayNumber = Math.floor(Date.UTC(year, month - 1, day) / MS_PER_DAY)
  return {
    date: `${year}-${pad(month)}-${pad(day)}`,
    dayNumber,
    hour: shifted.getUTCHours(),
    // getUTCDay is Sunday first; Monday first here
    weekday: (shifted.getUTCDay() + 6) % 7,
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function zoneFormatter(timeZone: string) {
  let formatter = formatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
    formatters.set(timeZone, formatter)
  }
  return formatter
}

/** Whether a time zone name is one this server knows */
export function isValidTimeZone(timeZone: string) {
  try {
    zoneFormatter(timeZone)
    return true
  } catch {
    return false
  }
}

/** Local date, hour and weekday of a moment, by offset or time zone */
export function localParts(
  time: number,
  utcOffset: number | null,
  timeZone: string,
): LocalParts {
  if (utcOffset !== null) {
    return partsFromShiftedDate(new Date(time + utcOffset * 60_000))
  }
  const values: Record<string, number> = {}
  for (const part of zoneFormatter(timeZone).formatToParts(new Date(time))) {
    if (part.type !== "literal") values[part.type] = Number(part.value)
  }
  const shifted = Date.UTC(
    values["year"] ?? 1970,
    (values["month"] ?? 1) - 1,
    values["day"] ?? 1,
    values["hour"] ?? 0,
    values["minute"] ?? 0,
    values["second"] ?? 0,
  )
  return partsFromShiftedDate(new Date(shifted))
}

function dateFromDayNumber(dayNumber: number) {
  const date = new Date(dayNumber * MS_PER_DAY)
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}

function emptySplit(): TimeSplit {
  return { readSeconds: 0, listenSeconds: 0, totalSeconds: 0 }
}

function addTime(split: TimeSplit, kind: SessionKind, seconds: number) {
  if (kind === "read") split.readSeconds += seconds
  else split.listenSeconds += seconds
  split.totalSeconds += seconds
}

/**
 * The seconds each session adds once overlaps between sessions are taken
 * out, so a minute with two devices open is counted once. Sessions are
 * taken in order of their start; a later session only adds the part of its
 * time that no earlier session covered.
 */
export function trimOverlaps<T extends StatsSession>(
  sessions: T[],
): { session: T; seconds: number }[] {
  const sorted = [...sessions].sort(
    (a, b) => a.started - b.started || a.ended - b.ended,
  )
  // Covered time is a run of disjoint blocks. Sessions come in order of
  // start, so only the end of the last block can overlap the next session.
  let lastEnd = -Infinity
  return sorted.map((session) => {
    const wallSeconds = Math.max(0, (session.ended - session.started) / 1000)
    const overlapSeconds =
      Math.max(0, Math.min(session.ended, lastEnd) - session.started) / 1000
    const uncovered = Math.max(0, wallSeconds - overlapSeconds)
    const seconds =
      overlapSeconds > 0
        ? Math.round(Math.min(session.seconds, uncovered))
        : session.seconds

    lastEnd = Math.max(lastEnd, session.ended)
    return { session, seconds }
  })
}

/** Builds every number the stats page shows from a user's sessions */
export function summarizeSessions(
  sessions: StatsSession[],
  titles: Record<string, string>,
  options: StatsOptions,
): StatsSummary {
  const timeZone = options.timeZone ?? "UTC"
  const minimumSeconds = Math.max(0, options.streakMinimumMinutes) * 60
  const today = localParts(options.now, null, timeZone)
  const weekStart = today.dayNumber - today.weekday

  const todaySplit = emptySplit()
  const weekSplit = emptySplit()
  const allTime = emptySplit()
  const days = new Map<number, DayStats>()
  const books = new Map<
    string,
    BookStats & { firstDay: number; lastDay: number; deviceSet: Set<string> }
  >()
  const devices = new Map<string, DeviceStats>()
  const hours = Array.from({ length: 24 }, () => 0)
  const weekdays = Array.from({ length: 7 }, () => 0)
  let counted = 0

  for (const { session, seconds } of trimOverlaps(sessions)) {
    // A session counts toward the day it started on, where the reader was
    const local = localParts(session.started, session.utcOffset, timeZone)
    counted++

    addTime(allTime, session.kind, seconds)
    if (local.dayNumber === today.dayNumber) {
      addTime(todaySplit, session.kind, seconds)
    }
    if (local.dayNumber >= weekStart && local.dayNumber <= today.dayNumber) {
      addTime(weekSplit, session.kind, seconds)
    }

    let day = days.get(local.dayNumber)
    if (!day) {
      day = { date: local.date, sessions: 0, streakDay: false, ...emptySplit() }
      days.set(local.dayNumber, day)
    }
    day.sessions++
    addTime(day, session.kind, seconds)

    let book = books.get(session.bookUuid)
    if (!book) {
      book = {
        bookUuid: session.bookUuid,
        title: titles[session.bookUuid] ?? null,
        sessions: 0,
        averageSessionSeconds: 0,
        firstDate: local.date,
        lastDate: local.date,
        firstDay: local.dayNumber,
        lastDay: local.dayNumber,
        devices: [],
        deviceSet: new Set(),
        formats: {},
        ...emptySplit(),
      }
      books.set(session.bookUuid, book)
    }
    book.sessions++
    addTime(book, session.kind, seconds)
    book.formats[session.format] = (book.formats[session.format] ?? 0) + seconds
    book.deviceSet.add(session.deviceName)
    if (local.dayNumber < book.firstDay) {
      book.firstDay = local.dayNumber
      book.firstDate = local.date
    }
    if (local.dayNumber > book.lastDay) {
      book.lastDay = local.dayNumber
      book.lastDate = local.date
    }

    let device = devices.get(session.deviceName)
    if (!device) {
      device = { deviceName: session.deviceName, sessions: 0, ...emptySplit() }
      devices.set(session.deviceName, device)
    }
    device.sessions++
    addTime(device, session.kind, seconds)

    hours[local.hour] = (hours[local.hour] ?? 0) + seconds
    weekdays[local.weekday] = (weekdays[local.weekday] ?? 0) + seconds
  }

  // A day with no time at all never counts, even with a minimum of zero
  for (const day of days.values()) {
    day.streakDay = day.totalSeconds > 0 && day.totalSeconds >= minimumSeconds
  }

  const streakDays = [...days.entries()]
    .filter(([, day]) => day.streakDay)
    .map(([dayNumber]) => dayNumber)
    .sort((a, b) => a - b)

  let longest = 0
  let run = 0
  let previous = -Infinity
  for (const dayNumber of streakDays) {
    run = dayNumber === previous + 1 ? run + 1 : 1
    longest = Math.max(longest, run)
    previous = dayNumber
  }

  // The streak is still alive today if yesterday counted, even before today
  // reaches the minimum.
  const streakSet = new Set(streakDays)
  const todayCounts = streakSet.has(today.dayNumber)
  let current = 0
  let cursor = todayCounts ? today.dayNumber : today.dayNumber - 1
  while (streakSet.has(cursor)) {
    current++
    cursor--
  }

  return {
    today: { date: today.date, ...todaySplit },
    week: { start: dateFromDayNumber(weekStart), ...weekSplit },
    allTime: { ...allTime, sessions: counted, days: days.size },
    streak: {
      current,
      longest,
      minimumMinutes: options.streakMinimumMinutes,
      todayCounts,
    },
    days: [...days.entries()].sort(([a], [b]) => a - b).map(([, day]) => day),
    books: [...books.values()]
      .map(
        ({ firstDay: _firstDay, lastDay: _lastDay, deviceSet, ...book }) => ({
          ...book,
          devices: [...deviceSet].sort(),
          averageSessionSeconds: book.sessions
            ? Math.round(book.totalSeconds / book.sessions)
            : 0,
        }),
      )
      .sort((a, b) => b.lastDate.localeCompare(a.lastDate)),
    devices: [...devices.values()].sort(
      (a, b) => b.totalSeconds - a.totalSeconds,
    ),
    hours,
    weekdays,
  }
}

import { type AudiobookListEntry } from "@storyteller/web/src/database/audiobookVersions"

export type VoiceFormat = "audiobook" | "readaloud"

/**
 * One audio version's download kept on this phone. The one in use sits where
 * the app always keeps a book's files (folder null); the others wait in
 * their own folder until that voice is picked again.
 */
export type VoiceDownload = {
  format: VoiceFormat
  /** The version's uuid on the server when it was downloaded */
  uuid: string
  /** Its length, which still finds it if the server swapped uuids */
  duration: number | null
  folder: string | null
}

const SAME_DURATION_SECONDS = 2

function sameDuration(a: number | null, b: number | null) {
  return a === null || b === null || Math.abs(a - b) <= SAME_DURATION_SECONDS
}

/**
 * The server's entry for a kept download. Making another version the main
 * audiobook gives the old main one a new uuid and the new main one the old
 * main uuid, so a uuid whose length no longer matches is looked up by its
 * length instead.
 */
export function findVoiceEntry(
  download: Pick<VoiceDownload, "uuid" | "duration">,
  audiobooks: AudiobookListEntry[],
): AudiobookListEntry | undefined {
  const byUuid = audiobooks.find((entry) => entry.uuid === download.uuid)
  if (byUuid && sameDuration(byUuid.duration, download.duration)) return byUuid
  if (download.duration === null) return byUuid

  const byDuration = audiobooks.filter(
    (entry) =>
      entry.duration !== null &&
      sameDuration(entry.duration, download.duration),
  )
  return byDuration.length === 1 ? byDuration[0] : undefined
}

/**
 * Whether the server no longer has a kept download's version at all: no
 * entry with its uuid and none with its length. A download that matches
 * more than one entry is not gone, only unsure, and is kept.
 */
export function voiceIsGone(
  download: Pick<VoiceDownload, "uuid" | "duration">,
  audiobooks: AudiobookListEntry[],
) {
  if (audiobooks.some((entry) => entry.uuid === download.uuid)) return false
  if (download.duration === null) return true
  return !audiobooks.some(
    (entry) =>
      entry.duration !== null &&
      sameDuration(entry.duration, download.duration),
  )
}

export type VoiceStep = {
  format: VoiceFormat
  /** Move the download in use aside, kept as this voice */
  park: { uuid: string; duration: number | null } | null
  /** Throw away the download in use: its voice is gone from the server */
  discard: boolean
  /** Bring this kept download back into use */
  restore: VoiceDownload | null
}

/**
 * What switching the book to `target` does to each format's downloads. A
 * format already showing the target voice, or with nothing to change, gets
 * no step. `legacy` names the voice of a download made before downloads were
 * kept per voice.
 */
export function planVoiceSwitch(options: {
  downloads: VoiceDownload[]
  audiobooks: AudiobookListEntry[]
  target: AudiobookListEntry
  downloaded: Record<VoiceFormat, boolean>
  legacy: Record<VoiceFormat, AudiobookListEntry | undefined>
}): VoiceStep[] {
  const { downloads, audiobooks, target, downloaded, legacy } = options
  const steps: VoiceStep[] = []

  for (const format of ["audiobook", "readaloud"] as const) {
    const activeRecord = downloads.find(
      (download) => download.format === format && download.folder === null,
    )
    const activeEntry = downloaded[format]
      ? activeRecord
        ? findVoiceEntry(activeRecord, audiobooks)
        : legacy[format]
      : undefined

    if (downloaded[format] && activeEntry?.uuid === target.uuid) continue

    const restore =
      downloads.find(
        (download) =>
          download.format === format &&
          download.folder !== null &&
          findVoiceEntry(download, audiobooks)?.uuid === target.uuid,
      ) ?? null

    // A download whose version can't be told apart from another one stays
    // on the phone under the version it was recorded as
    const unsure =
      downloaded[format] &&
      !activeEntry &&
      !!activeRecord &&
      !voiceIsGone(activeRecord, audiobooks)
    const park =
      downloaded[format] && activeEntry
        ? { uuid: activeEntry.uuid, duration: activeEntry.duration }
        : unsure && activeRecord
          ? { uuid: activeRecord.uuid, duration: activeRecord.duration }
          : null
    const discard = downloaded[format] && !activeEntry && !unsure

    if (!park && !discard && !restore) continue
    steps.push({ format, park, discard, restore })
  }

  return steps
}

/** Kept downloads whose voice the server no longer lists */
export function orphanedVoiceDownloads(
  downloads: VoiceDownload[],
  audiobooks: AudiobookListEntry[],
): VoiceDownload[] {
  return downloads.filter(
    (download) => download.folder !== null && voiceIsGone(download, audiobooks),
  )
}

/** Whether a voice's read-aloud can be downloaded */
export function voiceHasReadaloud(entry: AudiobookListEntry | undefined) {
  return !!entry?.aligned
}

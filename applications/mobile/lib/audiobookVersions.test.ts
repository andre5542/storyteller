import { type AudiobookListEntry } from "@storyteller/web/src/database/audiobookVersions"
import { describe, expect, it } from "vitest"

import type { UUID } from "@/uuid"

import {
  audioVersionUploadMetadata,
  audioVersionUploadPath,
  audiobookVersionLabel,
  audiobookVersionToRequest,
  chosenAudiobookVersion,
  serverAudiobooks,
} from "./audiobookVersions"
import { getDownloadUrl } from "./downloadUrl"

const main: AudiobookListEntry = {
  uuid: "11111111-1111-1111-1111-111111111111" as UUID,
  label: null,
  kind: "narrated",
  primary: true,
  duration: 3 * 3600 + 5 * 60,
  fileSize: 100,
  aligned: true,
}
const tts: AudiobookListEntry = {
  uuid: "22222222-2222-2222-2222-222222222222" as UUID,
  label: "Kokoro",
  kind: "tts",
  primary: false,
  duration: 45 * 60,
  fileSize: 50,
  aligned: false,
}

describe("serverAudiobooks", () => {
  it("treats a server without audio versions as having only the main one", () => {
    expect(serverAudiobooks({})).toEqual([])
    expect(serverAudiobooks(undefined)).toEqual([])
    expect(serverAudiobooks({ audiobooks: [main, tts] })).toEqual([main, tts])
  })
})

describe("chosenAudiobookVersion", () => {
  it("uses the saved choice when the server still has it", () => {
    expect(chosenAudiobookVersion([main, tts], tts.uuid)).toBe(tts)
  })

  it("falls back to the main audiobook", () => {
    expect(chosenAudiobookVersion([main, tts], null)).toBe(main)
    expect(chosenAudiobookVersion([main, tts], "gone")).toBe(main)
    expect(chosenAudiobookVersion([], "gone")).toBeUndefined()
  })
})

describe("audiobookVersionToRequest", () => {
  it("asks for a saved version only while the server still lists it", () => {
    expect(audiobookVersionToRequest([main, tts], tts.uuid)).toBe(tts.uuid)
    // Removed on the server, or a server without audio versions
    expect(audiobookVersionToRequest([main], tts.uuid)).toBeNull()
    expect(audiobookVersionToRequest([], tts.uuid)).toBeNull()
    // The main audiobook is the plain request
    expect(audiobookVersionToRequest([main, tts], main.uuid)).toBeNull()
    expect(audiobookVersionToRequest([main, tts], null)).toBeNull()
  })
})

describe("audiobookVersionLabel", () => {
  it("names each version with its kind and length", () => {
    expect(audiobookVersionLabel(main, 0)).toBe(
      "Main audiobook (narrated, 3 h 05 min)",
    )
    expect(audiobookVersionLabel(tts, 1)).toBe(
      "Kokoro (text to speech, 45 min)",
    )
    expect(
      audiobookVersionLabel(
        { ...tts, label: null, kind: null, duration: null },
        2,
      ),
    ).toBe("Version 3")
  })
})

describe("getDownloadUrl", () => {
  it("only asks for a version when one was chosen", () => {
    expect(getDownloadUrl("https://s.example", "b", "audiobook")).toBe(
      "https://s.example/api/v2/books/b/files?format=audiobook",
    )
    expect(
      getDownloadUrl("https://s.example", "b", "audiobook", tts.uuid),
    ).toBe(
      `https://s.example/api/v2/books/b/files?format=audiobook&audiobook=${tts.uuid}`,
    )
    expect(getDownloadUrl("https://s.example", "b", "ebook", tts.uuid)).toBe(
      "https://s.example/api/v2/books/b/files?format=ebook",
    )
  })
})

describe("audio version uploads", () => {
  it("sends each file with the batch, label and kind", () => {
    expect(audioVersionUploadPath("abc")).toBe(
      "/api/v2/books/abc/audiobooks/upload",
    )
    expect(
      audioVersionUploadMetadata({
        filename: "01.mp3",
        label: " Kokoro ",
        kind: "tts",
        batchId: "b1",
        totalFiles: 2,
      }),
    ).toEqual({
      filename: "01.mp3",
      batchId: "b1",
      totalAudioFiles: "2",
      label: "Kokoro",
      kind: "tts",
    })
    expect(
      audioVersionUploadMetadata({
        filename: "book.m4b",
        label: "  ",
        kind: null,
        batchId: "b2",
        totalFiles: 1,
      }),
    ).toEqual({ filename: "book.m4b", batchId: "b2", totalAudioFiles: "1" })
  })
})

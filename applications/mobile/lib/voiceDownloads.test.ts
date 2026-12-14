import assert from "node:assert/strict"
import { test } from "vitest"

import { type AudiobookListEntry } from "@storyteller/web/src/database/audiobookVersions"

import {
  findVoiceEntry,
  orphanedVoiceDownloads,
  planVoiceSwitch,
  type VoiceDownload,
} from "./voiceDownloads"

function entry(
  uuid: string,
  duration: number,
  primary = false,
  aligned = false,
): AudiobookListEntry {
  return {
    uuid: uuid as AudiobookListEntry["uuid"],
    label: null,
    kind: "tts",
    primary,
    duration,
    fileSize: null,
    aligned,
  }
}

const bella = entry("bella", 35040, true, true)
const heart = entry("heart", 34020)
const audiobooks = [bella, heart]

const none = { audiobook: false, readaloud: false }

test("finds a kept download by its uuid", () => {
  assert.equal(
    findVoiceEntry({ uuid: "heart", duration: 34020 }, audiobooks),
    heart,
  )
})

test("finds a kept download by its length after the server swapped uuids", () => {
  // After making heart the main audiobook, heart has the main uuid
  const swapped = [entry("bella", 34020, true), entry("new", 35040)]
  assert.equal(
    findVoiceEntry({ uuid: "bella", duration: 35040 }, swapped)?.uuid,
    "new",
  )
})

test("moves the voice in use aside and leaves room for the new one", () => {
  const downloads: VoiceDownload[] = [
    { format: "audiobook", uuid: "bella", duration: 35040, folder: null },
  ]
  assert.deepEqual(
    planVoiceSwitch({
      downloads,
      audiobooks,
      target: heart,
      downloaded: { audiobook: true, readaloud: false },
      legacy: { audiobook: undefined, readaloud: undefined },
    }),
    [
      {
        format: "audiobook",
        park: { uuid: "bella", duration: 35040 },
        discard: false,
        restore: null,
      },
    ],
  )
})

test("brings back what was kept for the picked voice", () => {
  const kept: VoiceDownload = {
    format: "readaloud",
    uuid: "bella",
    duration: 35040,
    folder: "kept",
  }
  const steps = planVoiceSwitch({
    downloads: [kept],
    audiobooks,
    target: bella,
    downloaded: none,
    legacy: { audiobook: undefined, readaloud: undefined },
  })
  assert.deepEqual(steps, [
    { format: "readaloud", park: null, discard: false, restore: kept },
  ])
})

test("treats downloads from before as the voice they were made from", () => {
  const steps = planVoiceSwitch({
    downloads: [],
    audiobooks,
    target: bella,
    downloaded: { audiobook: true, readaloud: true },
    legacy: { audiobook: heart, readaloud: bella },
  })
  assert.deepEqual(steps, [
    {
      format: "audiobook",
      park: { uuid: "heart", duration: 34020 },
      discard: false,
      restore: null,
    },
  ])
})

test("throws away a download whose voice is gone", () => {
  const steps = planVoiceSwitch({
    downloads: [
      { format: "audiobook", uuid: "gone", duration: 100, folder: null },
    ],
    audiobooks,
    target: heart,
    downloaded: { audiobook: true, readaloud: false },
    legacy: { audiobook: undefined, readaloud: undefined },
  })
  assert.deepEqual(steps, [
    { format: "audiobook", park: null, discard: true, restore: null },
  ])
})

test("lists kept downloads of voices the server no longer has", () => {
  const gone: VoiceDownload = {
    format: "audiobook",
    uuid: "gone",
    duration: 100,
    folder: "x",
  }
  assert.deepEqual(orphanedVoiceDownloads([gone], audiobooks), [gone])
})

void test("keeps a download that matches two versions of the same length", () => {
  const twinA = { ...entry("a", 3600), primary: true }
  const twinB = entry("b", 3601)
  const active = {
    format: "audiobook" as const,
    uuid: "old",
    duration: 3600,
    folder: null,
  }
  assert.deepEqual(
    planVoiceSwitch({
      downloads: [active],
      audiobooks: [twinA, twinB],
      target: twinB,
      downloaded: { audiobook: true, readaloud: false },
      legacy: { audiobook: undefined, readaloud: undefined },
    }),
    [
      {
        format: "audiobook",
        park: { uuid: "old", duration: 3600 },
        discard: false,
        restore: null,
      },
    ],
  )
  const kept = { ...active, folder: "f" }
  assert.deepEqual(orphanedVoiceDownloads([kept], [twinA, twinB]), [])
})

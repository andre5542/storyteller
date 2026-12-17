import { NextResponse } from "next/server"

import { ctcDeviceCapabilities } from "@storyteller/ghost-story/constants"

import { type ServerCapabilities } from "@/apiModels"
import { withUser } from "@/auth/auth"
import { env } from "@/env"
import { ANNOTATION_API_VERSION } from "@/schemas/v3/annotations"
import { STATS_API_VERSION } from "@/schemas/v3/readingSessions"

export const dynamic = "force-dynamic"

export const GET = withUser(() => {
  const capabilities: ServerCapabilities = {
    ctcDevices: ctcDeviceCapabilities(env.STORYTELLER_WHISPER_VARIANT),
    annotations: { version: ANNOTATION_API_VERSION },
    stats: { version: STATS_API_VERSION },
  }

  return NextResponse.json(capabilities, {
    headers: {
      "Cache-Control": "private, no-store",
    },
  })
})

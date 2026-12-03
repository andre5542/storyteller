import { describe, expect, it } from "vitest"

import { acceptQuality, etagMatches, outputFormat } from "@/images/negotiate"

const WEBP = "image/webp"
const AVIF = "image/avif"

describe("acceptQuality", () => {
  it("uses the most specific range", () => {
    expect(acceptQuality("image/*;q=0.5, image/webp;q=0.2", WEBP)).toBe(0.2)
    expect(acceptQuality("*/*;q=0.1, image/*;q=0.5", WEBP)).toBe(0.5)
    expect(acceptQuality("*/*;q=0.1", WEBP)).toBe(0.1)
  })

  it("is 0 when nothing matches", () => {
    expect(acceptQuality("image/jpeg, image/png", WEBP)).toBe(0)
  })
})

describe("outputFormat", () => {
  it("keeps the default without an Accept header", () => {
    expect(outputFormat(null, null, WEBP)).toBeUndefined()
    expect(outputFormat("", null, WEBP)).toBeUndefined()
  })

  it("always uses JPEG for format=jpeg", () => {
    expect(outputFormat("image/webp", "jpeg", WEBP)).toBe("jpeg")
  })

  it("keeps WebP for browsers", () => {
    expect(
      outputFormat(
        "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        null,
        WEBP,
      ),
    ).toBeUndefined()
    expect(outputFormat("image/*,*/*;q=0.8", null, WEBP)).toBeUndefined()
    expect(outputFormat("*/*", null, WEBP)).toBeUndefined()
  })

  it("uses JPEG for clients that only list JPEG and PNG (CrossInk)", () => {
    expect(outputFormat("image/jpeg, image/png", null, WEBP)).toBe("jpeg")
  })

  it("honors q-values", () => {
    // Refused WebP used to count as accepted because it was listed
    expect(outputFormat("image/webp;q=0, image/jpeg", null, WEBP)).toBe("jpeg")
    expect(outputFormat("image/jpeg, */*;q=0.1", null, WEBP)).toBe("jpeg")
    expect(
      outputFormat("image/webp;q=0.9, image/jpeg;q=0.5", null, WEBP),
    ).toBeUndefined()
    // Neither is acceptable: keep the default rather than fail
    expect(outputFormat("image/png", null, WEBP)).toBeUndefined()
  })

  it("checks AVIF sources against AVIF, not WebP", () => {
    expect(outputFormat("image/webp, image/jpeg", null, AVIF)).toBe("jpeg")
    expect(outputFormat("image/avif, image/jpeg", null, AVIF)).toBeUndefined()
  })
})

describe("etagMatches", () => {
  it("matches strong, weak, listed and wildcard tags", () => {
    expect(etagMatches('"a-1"', '"a-1"')).toBe(true)
    expect(etagMatches('W/"a-1"', '"a-1"')).toBe(true)
    expect(etagMatches('"b", "a-1"', '"a-1"')).toBe(true)
    expect(etagMatches("*", '"a-1"')).toBe(true)
    expect(etagMatches('"a-1-jpeg"', '"a-1"')).toBe(false)
    expect(etagMatches(null, '"a-1"')).toBe(false)
  })
})

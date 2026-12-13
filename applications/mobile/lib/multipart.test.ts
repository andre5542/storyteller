import { describe, expect, it } from "vitest"

import { encodeMultipart } from "./multipart"

describe("encodeMultipart", () => {
  it("encodes a file part a standard form parser can read", async () => {
    const image = new Uint8Array([0xff, 0xd8, 0x00, 0x0d, 0x0a, 0xff, 0xd9])
    const { body, contentType } = encodeMultipart([
      {
        name: "textCover",
        filename: "cover.jpg",
        type: "image/jpeg",
        data: image,
      },
      { name: "note", value: "hello" },
    ])

    // the app's FormData type lacks get(); the test runs on Node's
    const form = (await new Response(body, {
      headers: { "Content-Type": contentType },
    }).formData()) as unknown as {
      get(name: string): unknown
      getAll(name: string): unknown[]
    }

    const cover = form.get("textCover")
    expect(cover).toBeInstanceOf(Blob)
    expect((cover as File).name).toBe("cover.jpg")
    expect((cover as File).type).toBe("image/jpeg")
    expect(new Uint8Array(await (cover as File).arrayBuffer())).toEqual(image)
    expect(form.get("note")).toBe("hello")
    expect(form.getAll("fields")).toEqual([])
  })
})

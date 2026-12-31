import assert from "node:assert"

import { describe, it } from "vitest"

import { languageGroup, normalizeLanguage } from "@/metadata/language"

describe("normalizeLanguage", () => {
  it("maps the provider spellings we actually see", () => {
    assert.strictEqual(normalizeLanguage("english"), "en")
    assert.strictEqual(normalizeLanguage("English"), "en")
    assert.strictEqual(normalizeLanguage("french"), "fr")
  })

  it("keeps a region when the name carries one", () => {
    assert.strictEqual(normalizeLanguage("American English"), "en-US")
    assert.strictEqual(normalizeLanguage("British English"), "en-GB")
    assert.strictEqual(normalizeLanguage("Brazilian Portuguese"), "pt-BR")
  })

  it("understands endonyms", () => {
    assert.strictEqual(normalizeLanguage("Nederlands"), "nl")
    assert.strictEqual(normalizeLanguage("Français"), "fr")
  })

  it("understands French language names", () => {
    assert.strictEqual(normalizeLanguage("Allemand"), "de")
  })

  it("canonicalizes tags that are already codes", () => {
    assert.strictEqual(normalizeLanguage("EN"), "en")
    assert.strictEqual(normalizeLanguage("en-us"), "en-US")
    assert.strictEqual(normalizeLanguage("en_US"), "en-US")
    assert.strictEqual(normalizeLanguage("de-DE"), "de-DE")
  })

  it("passes through anything it cannot place", () => {
    assert.strictEqual(normalizeLanguage("Klingon"), "Klingon")
  })

  it("treats blank input as no language", () => {
    assert.strictEqual(normalizeLanguage(""), null)
    assert.strictEqual(normalizeLanguage("   "), null)
    assert.strictEqual(normalizeLanguage(null), null)
    assert.strictEqual(normalizeLanguage(undefined), null)
  })
})

describe("languageGroup", () => {
  it("drops region and script", () => {
    assert.strictEqual(languageGroup("en-US"), "en")
    assert.strictEqual(languageGroup("EN_gb"), "en")
    assert.strictEqual(languageGroup("fr-CA"), "fr")
    assert.strictEqual(languageGroup("zh-Hant"), "zh")
  })

  it("maps three-letter codes and names to the same group", () => {
    assert.strictEqual(languageGroup("eng"), "en")
    assert.strictEqual(languageGroup("English"), "en")
    assert.strictEqual(languageGroup("fre"), "fr")
    assert.strictEqual(languageGroup("fra"), "fr")
    assert.strictEqual(languageGroup("French"), "fr")
  })

  it("recognises French names of languages", () => {
    assert.strictEqual(languageGroup("Français"), "fr")
    assert.strictEqual(languageGroup("francais"), "fr")
    assert.strictEqual(languageGroup("Anglais"), "en")
  })

  it("treats blank and undetermined languages as none", () => {
    assert.strictEqual(languageGroup(null), null)
    assert.strictEqual(languageGroup(""), null)
    assert.strictEqual(languageGroup("und"), null)
    assert.strictEqual(languageGroup("UND"), null)
    assert.strictEqual(languageGroup("mul"), null)
  })

  it("keeps an unrecognised value as its own lowercased group", () => {
    assert.strictEqual(languageGroup("Klingon"), "klingon")
  })
})

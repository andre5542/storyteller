"use client"

import { useLocale } from "next-intl"
import { useMemo } from "react"

import { LibraryPage } from "@v3/_/components/library/LibraryPage"
import { librarySections } from "@v3/_/components/library/library-sections"
import { useCommon, useTranslation } from "@v3/_/hooks/use-translation"

import { FACET_SECTION_REGISTRY, type FacetSection } from "@/facet-sections"
import { AUDIOBOOK_KIND_VALUES, FORMAT_VALUES } from "@/fields"
import { COMMON_LANGUAGE_GROUPS } from "@/metadata/language"

/** "en" as "English", in the reader's own language */
function languageLabels(locale: string): Record<string, string> {
  let names: Intl.DisplayNames
  try {
    names = new Intl.DisplayNames([locale], { type: "language" })
  } catch {
    return {}
  }
  return Object.fromEntries(
    COMMON_LANGUAGE_GROUPS.flatMap((code) => {
      const name = names.of(code)
      return name ? [[code, name]] : []
    }),
  )
}

export function SectionPageClient({ section }: { section: FacetSection }) {
  const t = useTranslation("LibraryPage")
  const c = useCommon()
  const locale = useLocale()
  const languageItemLabels = useMemo(() => languageLabels(locale), [locale])

  const def = FACET_SECTION_REGISTRY[section]
  const sectionDef = librarySections[section]

  const title = t(`${def.labelBase}.by` as "Series.by")
  const noneLabel = def.none
    ? t(`${def.labelBase}.none` as "Series.none")
    : undefined

  if (section === "formats") {
    /* oxlint-disable typescript/no-unnecessary-type-assertion -- tsgolint treats the cast as unnecessary but it still narrows the type */
    const itemLabels = Object.fromEntries(
      FORMAT_VALUES.map((value) => [
        value,
        c.plain(
          `fields.options.format.${value}` as "fields.options.format.ebook",
        ),
      ]),
    )
    /* oxlint-enable typescript/no-unnecessary-type-assertion */

    return (
      <LibraryPage
        title={title}
        section={sectionDef}
        itemLabels={itemLabels}
        defaultSidebarSort="count"
      />
    )
  }

  if (section === "audiobookKinds") {
    const itemLabels = Object.fromEntries(
      AUDIOBOOK_KIND_VALUES.map((value) => [
        value,
        c.plain(`fields.options.audiobookKind.${value}`),
      ]),
    )

    return (
      <LibraryPage
        title={title}
        section={sectionDef}
        itemLabels={itemLabels}
        noneLabel={noneLabel}
        defaultSidebarSort="count"
      />
    )
  }

  if (section === "languages") {
    return (
      <LibraryPage
        title={title}
        section={sectionDef}
        itemLabels={languageItemLabels}
        noneLabel={noneLabel}
        defaultSidebarSort="count"
      />
    )
  }

  return (
    <LibraryPage title={title} section={sectionDef} noneLabel={noneLabel} />
  )
}

"use client"

import { useFormatter } from "next-intl"

import { useTranslation } from "@v3/_/hooks/use-translation"

import { useGetServerDetailsQuery } from "@/store/api"

import { SettingsCard, SettingsSection } from "./shared"

export function ServerVersionSection() {
  const t = useTranslation("SettingsPage.tabs.server.sections.version")
  const { dateTime } = useFormatter()
  const { data: details } = useGetServerDetailsQuery()

  const rows = [
    { label: t("version"), value: details?.version ?? null },
    { label: t("commit"), value: details?.commit ?? null },
    {
      label: t("buildDate"),
      value: details?.buildDate
        ? dateTime(new Date(details.buildDate), {
            dateStyle: "medium",
            timeStyle: "short",
          })
        : null,
    },
  ]

  return (
    <SettingsSection id="version">
      <SettingsCard title={t("title")}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
          {rows.map((row) => (
            <div key={row.label} className="contents">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd className="font-mono">{row.value ?? t("unknown")}</dd>
            </div>
          ))}
        </dl>
      </SettingsCard>
    </SettingsSection>
  )
}

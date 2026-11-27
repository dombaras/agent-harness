"use client";

import { FlaskConical, Globe, Route as RouteIcon, Server, Smartphone } from "lucide-react";
import { useTranslations, useLocale } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@/lib/format-date";
import type { TestingLayer, TestingLayerKey } from "@/lib/testing-health";

const LAYER_ICONS: Record<TestingLayerKey, typeof FlaskConical> = {
  "static-unit": FlaskConical,
  api: Server,
  routes: RouteIcon,
  "web-e2e": Globe,
  "device-e2e": Smartphone,
};

function formatTimestamp(value: string | undefined, locale: string): string | null {
  return formatDateTime(value, locale);
}

function formatDuration(ms: number | undefined): string | null {
  if (typeof ms !== "number" || ms < 0) return null;
  if (ms < 1000) return `${ms} ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

/**
 * One testing layer's two independent halves — what is running now vs the last
 * recorded result — with progressive disclosure of phase-level failures. Native
 * `<details>` keeps the disclosure keyboard accessible; logical CSS properties
 * keep it RTL-safe (Hebrew is the RTL locale).
 */
export function LayerCard({ layer }: { layer: TestingLayer }) {
  const t = useTranslations("Superadmin");
  const locale = useLocale();
  const Icon = LAYER_ICONS[layer.layer] ?? FlaskConical;

  const label =
    layer.layer === "static-unit"
      ? t("testingHealth.labels.staticUnit")
      : layer.layer === "api"
        ? t("testingHealth.labels.api")
        : layer.layer === "routes"
          ? t("testingHealth.labels.routes")
          : layer.layer === "web-e2e"
            ? t("testingHealth.labels.webE2e")
            : t("testingHealth.labels.deviceE2e");

  const verdictLabel =
    layer.last.verdict === "pass"
      ? t("testingHealth.verdicts.pass")
      : layer.last.verdict === "fail"
        ? t("testingHealth.verdicts.fail")
        : t("testingHealth.verdicts.unknown");
  const verdictVariant =
    layer.last.verdict === "fail" ? "destructive" : layer.last.verdict === "pass" ? "default" : "secondary";

  const recordedAt = formatTimestamp(layer.last.recordedAt, locale);
  const duration = formatDuration(layer.last.durationMs);
  const runningStarted = formatTimestamp(layer.running.startedAt, locale);
  const failures = layer.last.failures;

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 pb-2">
        <div className="flex items-center gap-2">
          <Icon className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
          <CardTitle className="text-base">{label}</CardTitle>
        </div>
        <Badge variant={verdictVariant}>{verdictLabel}</Badge>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span
            aria-hidden="true"
            className={cn("h-2 w-2 rounded-full", layer.running.active ? "bg-primary" : "bg-muted-foreground/40")}
          />
          <span className="font-medium">
            {layer.running.active ? t("testingHealth.running") : t("testingHealth.inactive")}
          </span>
          {runningStarted ? (
            <span className="text-muted-foreground">
              {t("testingHealth.startedAt", { time: runningStarted })}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
          <span>{t("testingHealth.lastState")}</span>
          {recordedAt ? (
            <span>{t("testingHealth.recorded", { time: recordedAt })}</span>
          ) : (
            <span>{t("testingHealth.notObserved")}</span>
          )}
          {duration ? <span>{t("testingHealth.duration", { duration })}</span> : null}
        </div>

        {failures.length > 0 ? (
          <details className="rounded-md border bg-muted/30 p-3">
            <summary className="cursor-pointer font-medium">
              {t("testingHealth.failures", { count: failures.length })}
            </summary>
            <ul className="mt-3 space-y-3">
              {failures.map((failure, index) => (
                <li key={`${failure.signature}-${index}`} className="space-y-1">
                  <p className="font-medium">{failure.name}</p>
                  {failure.signature ? (
                    <p className="text-xs text-muted-foreground">
                      {t("testingHealth.signature", { signature: failure.signature })}
                    </p>
                  ) : null}
                  {failure.reason ? (
                    <p className="break-words whitespace-pre-wrap text-xs text-muted-foreground">{failure.reason}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </CardContent>
    </Card>
  );
}

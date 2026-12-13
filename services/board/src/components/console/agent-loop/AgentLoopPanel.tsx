"use client";

/* Thin mode-switched wrapper for the separated Dev loop & Heal loop workspaces (F-173).
 *
 * Shares a single `useAgentLoop` polling lifecycle across both top-level views so
 * switching between `Dev loop` and `Heal loop` is instantaneous with zero
 * cross-loop UI bleed.
 */

import { useEffect } from "react";
import { Button, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { DevLoopWorkspace } from "./DevLoopWorkspace";
import { HealLoopWorkspace } from "./HealLoopWorkspace";
import { DevPanelSkeleton, HealPanelSkeleton, LoadFailedCard } from "./PanelStates";
import type { FeatureActions, LoopCounts } from "./types";
import { deriveActionGate, EMPTY_HEAL, EMPTY_OPERATIONS, useAgentLoop } from "./useAgentLoop";

export function AgentLoopPanel({
  mode,
  onSelectFeature,
  onInspectInDev,
  onInspectInHeal,
  onOpenBoard,
  onOpenTesting,
  focusFeature,
  onFocusFeatureHandled,
  focusHealId,
  onFocusHealHandled,
  onCountsChange,
  onDevItemChange,
  onHealItemChange,
}: {
  mode: "dev" | "heal";
  onSelectFeature?: (feature: string) => void;
  onInspectInDev?: (feature: string) => void;
  onInspectInHeal?: (healId: string) => void;
  onOpenBoard?: () => void;
  onOpenTesting?: () => void;
  focusFeature?: string | null;
  onFocusFeatureHandled?: () => void;
  focusHealId?: string | null;
  onFocusHealHandled?: () => void;
  onCountsChange?: (counts: LoopCounts) => void;
  /** Dev drawer open item, mirrored into `?item=` by the shell. */
  onDevItemChange?: (id: string | null) => void;
  /** Heal drawer open item, mirrored into `?item=` by the shell. */
  onHealItemChange?: (id: string | null) => void;
}) {
  const t = S.agentLoop;
  const {
    data,
    loading,
    refreshing,
    error,
    busyKey,
    preview,
    refresh,
    reload,
    runAction,
    runPreview,
    clearPreview,
  } = useAgentLoop();

  useEffect(() => {
    if (!data || !onCountsChange) return;
    const heal = data.heal ?? EMPTY_HEAL;
    const devActive = data.factory.stations
      .filter((station) => station.key !== "intake")
      .reduce((sum, station) => sum + station.items.length, 0);
    onCountsChange({
      devActive,
      healOpen: heal.openCount,
      healBlocked: heal.blockedCount,
    });
  }, [data, onCountsChange]);

  if (loading && !data) {
    return mode === "dev" ? <DevPanelSkeleton /> : <HealPanelSkeleton />;
  }
  if (!data) {
    return <LoadFailedCard message={error ?? t.loadFailed} onRetry={reload} />;
  }

  const heal = data.heal ?? EMPTY_HEAL;
  const operations = data.operations ?? EMPTY_OPERATIONS;
  const featureActions: FeatureActions = {
    gate: deriveActionGate(data),
    busyKey,
    onAction: (action, feature) => void runAction(action, feature),
    onSelectFeature,
    onInspectHeal: onInspectInHeal,
  };

  return (
    <div className="c-stack">
      {data.limitation ? (
        <div className="c-alert c-alert--amber" role="status">
          <Icon name="alert" />
          <div>
            <p style={{ fontWeight: 600 }}>{t.limitationTitle}</p>
            <p className="c-small">{t.limitationBody}</p>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="c-alert c-alert--danger" role="alert">
          <Icon name="alert" />
          <p style={{ flex: 1 }}>{error}</p>
          <Button size="sm" variant="outline" onClick={refresh}>
            {t.retry}
          </Button>
        </div>
      ) : null}

      {mode === "dev" ? (
        <DevLoopWorkspace
          data={data}
          operations={operations}
          actions={featureActions}
          busyKey={busyKey}
          refreshing={refreshing}
          preview={preview}
          onControl={(control) => void runAction(control.key)}
          onPreview={() => void runPreview()}
          onClearPreview={clearPreview}
          onRefresh={refresh}
          onOpenBoard={onOpenBoard}
          focusFeature={focusFeature}
          onFocusFeatureHandled={onFocusFeatureHandled}
          onItemChange={onDevItemChange}
        />
      ) : (
        <HealLoopWorkspace
          data={data}
          heal={heal}
          actions={featureActions}
          busyKey={busyKey}
          refreshing={refreshing}
          onControl={(control) => void runAction(control.key)}
          onRefresh={refresh}
          onInspectInDev={onInspectInDev}
          onOpenTesting={onOpenTesting}
          focusHealId={focusHealId}
          onFocusHealHandled={onFocusHealHandled}
          onItemChange={onHealItemChange}
        />
      )}
    </div>
  );
}

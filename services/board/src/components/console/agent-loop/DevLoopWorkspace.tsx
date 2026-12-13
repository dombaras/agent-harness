"use client";

/* Dedicated Dev Loop control room (F-173, F-175 Slice 1, Slice 2).
 *
 * Four questions in reading order: Is it running? -> What needs me? -> What is
 * it doing? -> What happens next? A calm header, a bounded needs-you inbox, and
 * a run list with stage tracks carry the surface; the queue, recent activity and
 * the full operator dock stay collapsed below the fold. The shared
 * WorkItemDrawer holds every per-feature detail.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { S } from "@/components/console/strings";
import type { AgentLoopResponse, AgentOperations, ControlState } from "@/lib/agent-loop";
import type { FactoryBoardRow, FactoryItem, FactoryStationKey } from "@/lib/agent-loop-factory";
import { LoopHeader } from "./LoopHeader";
import { LoopWorkspace } from "./LoopWorkspace";
import { NeedsYou } from "./NeedsYou";
import { OperationsDock, type OperationsDockTab } from "./OperationsDock";
import { IdleEmptyCard } from "./PanelStates";
import { QueuePanel } from "./QueuePanel";
import { RecentActivity } from "./RecentActivity";
import { RunList } from "./RunList";
import type { PreviewState } from "./preview";
import type { FeatureActions } from "./types";
import { WorkItemDrawer } from "./WorkItemDrawer";

export function DevLoopWorkspace({
  data,
  operations,
  actions,
  busyKey,
  refreshing,
  preview,
  onControl,
  onPreview,
  onClearPreview,
  onRefresh,
  onOpenBoard,
  focusFeature,
  onFocusFeatureHandled,
  onItemChange,
}: {
  data: AgentLoopResponse;
  operations: AgentOperations;
  actions: FeatureActions;
  busyKey: string | null;
  refreshing: boolean;
  preview: PreviewState;
  onControl: (control: ControlState) => void;
  onPreview: () => void;
  onClearPreview: () => void;
  onRefresh: () => void;
  onOpenBoard?: () => void;
  focusFeature?: string | null;
  onFocusFeatureHandled?: () => void;
  /** Reports the open work item so the shell can mirror it into `?item=`. */
  onItemChange?: (id: string | null) => void;
}) {
  const [selectedFeature, setSelectedFeature] = useState<string | null>(null);
  const [dockTab, setDockTab] = useState<OperationsDockTab>("timeline");
  const dockDetailsRef = useRef<HTMLDetailsElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);

  /** Single open/close path so every drawer transition updates the URL state. */
  const selectItem = useCallback(
    (next: string | null) => {
      setSelectedFeature(next);
      onItemChange?.(next);
    },
    [onItemChange],
  );

  useEffect(() => {
    if (!focusFeature) return;
    const needle = focusFeature.toUpperCase();
    const known =
      data.factory.stations.some((station) =>
        station.items.some((entry) => entry.feature.toUpperCase() === needle),
      ) || data.factory.intake.rows.some((row) => row.id.toUpperCase() === needle);
    // A stale or cross-loop `?item=` id must not open an empty drawer.
    if (known) selectItem(focusFeature);
    else onItemChange?.(null);
    onFocusFeatureHandled?.();
  }, [data.factory.intake.rows, data.factory.stations, focusFeature, onFocusFeatureHandled, onItemChange, selectItem]);

  const devTimeline = useMemo(
    () => data.timeline.filter((entry) => entry.lane === "orchestrator" || entry.lane === "run-loop"),
    [data.timeline],
  );

  const intakeStation = data.factory.stations.find((station) => station.key === "intake");
  const activeCount = data.factory.stations
    .filter((station) => station.key !== "intake")
    .reduce((sum, station) => sum + station.items.length, 0);
  const intakeCount = data.factory.intake.rows.length + (intakeStation?.items.length ?? 0);
  const completelyIdle = data.localArtifactsAvailable && activeCount === 0 && intakeCount === 0;

  const resumeControl = data.controls.find((entry) => entry.key === "orchestrator-resume");
  const runControl = data.controls.find((entry) => entry.key === "orchestrator-run");

  const inspected = useMemo<{
    item: FactoryItem | null;
    intakeRow: FactoryBoardRow | null;
    stationKey: FactoryStationKey | null;
  }>(() => {
    if (!selectedFeature) return { item: null, intakeRow: null, stationKey: null };
    const needle = selectedFeature.toUpperCase();
    for (const station of data.factory.stations) {
      const found = station.items.find((entry) => entry.feature.toUpperCase() === needle);
      if (found) {
        const matchedRow =
          data.factory.intake.rows.find((row) => row.id.toUpperCase() === needle) ?? null;
        return { item: found, intakeRow: matchedRow, stationKey: station.key };
      }
    }
    const intakeRow = data.factory.intake.rows.find((row) => row.id.toUpperCase() === needle) ?? null;
    return { item: null, intakeRow, stationKey: "intake" };
  }, [data.factory.intake.rows, data.factory.stations, selectedFeature]);

  /** Reveal the collapsed operator dock at a specific tab. */
  const openDock = (tab: OperationsDockTab) => {
    setDockTab(tab);
    const details = dockDetailsRef.current;
    if (details && !details.open) details.open = true;
    window.requestAnimationFrame(() =>
      dockRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }),
    );
  };

  const enrichedActions: FeatureActions = {
    ...actions,
    onInspectFeature: selectItem,
  };

  return (
    <>
      <LoopWorkspace
        ariaLabel={S.agentLoop.devCommand.title}
        header={
          <LoopHeader
            data={data}
            busyKey={busyKey}
            refreshing={refreshing}
            preview={preview}
            onControl={onControl}
            onPreview={onPreview}
            onClearPreview={onClearPreview}
            onRefresh={onRefresh}
            onOpenLiveLog={() => openDock("runnerLog")}
            onOpenCapacity={() => openDock("capacity")}
            onSelectFeature={actions.onSelectFeature}
          />
        }
        needsYou={
          <NeedsYou
            attention={data.factory.attention}
            actions={enrichedActions}
            resumeControl={resumeControl}
            onControl={onControl}
            onOpenCapacity={() => openDock("capacity")}
          />
        }
      >
        {completelyIdle ? (
          <IdleEmptyCard
            onPreview={data.localArtifactsAvailable ? onPreview : undefined}
            previewLoading={preview.loading}
            onOpenBoard={onOpenBoard}
          />
        ) : (
          <>
            <RunList
              stations={data.factory.stations}
              actions={enrichedActions}
              onOpen={selectItem}
            />
            <QueuePanel
              intake={data.factory.intake}
              station={intakeStation}
              actions={enrichedActions}
              preview={preview}
              runControl={runControl}
              onControl={onControl}
              onPreview={onPreview}
              onInspectFeature={selectItem}
            />
          </>
        )}

        <RecentActivity timeline={devTimeline} />

        <details className="c-details" ref={dockDetailsRef}>
          <summary>{S.agentLoop.controlRoom.details}</summary>
          <div className="c-details-body">
            <div ref={dockRef}>
              <OperationsDock
                activeTab={dockTab}
                onSelectTab={setDockTab}
                timeline={devTimeline}
                operations={operations}
                health={data.factory.health}
                budget={data.budget}
                localArtifactsAvailable={data.localArtifactsAvailable}
                onStartPreview={data.localArtifactsAvailable ? onPreview : undefined}
              />
            </div>
          </div>
        </details>
      </LoopWorkspace>

      <WorkItemDrawer
        selection={
          selectedFeature
            ? {
                mode: "dev",
                feature: selectedFeature,
                item: inspected.item,
                intakeRow: inspected.intakeRow,
                stationKey: inspected.stationKey,
                attention: data.factory.attention,
                localArtifactsAvailable: data.localArtifactsAvailable,
              }
            : null
        }
        actions={enrichedActions}
        onClose={() => selectItem(null)}
      />
    </>
  );
}

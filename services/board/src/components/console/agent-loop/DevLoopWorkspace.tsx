"use client";

/* Dedicated Dev Loop Mission Control Workspace (F-173).
 *
 * Zero Heal bleed: owns its own 1-row Command Bar, conditional Attention Strip,
 * collapsible Intake Rail beside the 5-Station horizontal Pipeline, slide-over
 * Feature Inspector Drawer, and 3-tab Bottom Operations Dock.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentLoopResponse, AgentOperations, ControlState } from "@/lib/agent-loop";
import type { FactoryBoardRow, FactoryItem, FactoryStationKey } from "@/lib/agent-loop-factory";
import { AttentionList } from "./AttentionList";
import { DevCommandBar } from "./DevCommandBar";
import { DevPipelineBoard } from "./DevPipelineBoard";
import { FeatureInspectorDrawer } from "./FeatureInspectorDrawer";
import { IntakeRail } from "./IntakeRail";
import { OperationsDock, type OperationsDockTab } from "./OperationsDock";
import { IdleEmptyCard } from "./PanelStates";
import type { PreviewState } from "./preview";
import type { FeatureActions } from "./types";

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
}) {
  const [selectedFeature, setSelectedFeature] = useState<string | null>(null);
  const [dockTab, setDockTab] = useState<OperationsDockTab>("timeline");
  const [intakeCollapsed, setIntakeCollapsed] = useState(false);
  const dockRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!focusFeature) return;
    setSelectedFeature(focusFeature);
    onFocusFeatureHandled?.();
  }, [focusFeature, onFocusFeatureHandled]);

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

  const scrollDockTo = (tab: OperationsDockTab) => {
    setDockTab(tab);
    dockRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  const enrichedActions: FeatureActions = {
    ...actions,
    onInspectFeature: setSelectedFeature,
  };

  return (
    <div className="c-stack">
      <DevCommandBar
        data={data}
        busyKey={busyKey}
        refreshing={refreshing}
        preview={preview}
        runnerLogActive={dockTab === "runnerLog"}
        onControl={onControl}
        onPreview={onPreview}
        onClearPreview={onClearPreview}
        onToggleRunnerLog={() => scrollDockTo(dockTab === "runnerLog" ? "timeline" : "runnerLog")}
        onRefresh={onRefresh}
        onSelectFeature={actions.onSelectFeature}
      />

      <AttentionList
        attention={data.factory.attention}
        actions={enrichedActions}
        onOpenCapacity={() => scrollDockTo("capacity")}
      />

      {completelyIdle ? (
        <IdleEmptyCard
          onPreview={data.localArtifactsAvailable ? onPreview : undefined}
          previewLoading={preview.loading}
          onOpenBoard={onOpenBoard}
        />
      ) : (
        <div className={`c-workspace-split${intakeCollapsed ? " c-workspace-split--collapsed" : ""}`}>
          <IntakeRail
            intake={data.factory.intake}
            station={intakeStation}
            actions={enrichedActions}
            collapsed={intakeCollapsed}
            onToggleCollapse={() => setIntakeCollapsed((prev) => !prev)}
            onInspectFeature={setSelectedFeature}
          />
          <DevPipelineBoard
            stations={data.factory.stations}
            attention={data.factory.attention}
            actions={enrichedActions}
            onInspectFeature={setSelectedFeature}
          />
        </div>
      )}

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

      <FeatureInspectorDrawer
        feature={selectedFeature}
        item={inspected.item}
        intakeRow={inspected.intakeRow}
        stationKey={inspected.stationKey}
        attention={data.factory.attention}
        localArtifactsAvailable={data.localArtifactsAvailable}
        actions={enrichedActions}
        onClose={() => setSelectedFeature(null)}
      />
    </div>
  );
}

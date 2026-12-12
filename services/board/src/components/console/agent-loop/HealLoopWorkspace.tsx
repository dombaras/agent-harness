"use client";

/* Dedicated Heal Loop Workspace (F-173).
 *
 * Owns its own 1-row Command Bar + Safety Guards, 6-pill Source Freshness
 * Strip, Dev-Loop Handoff Queue with live Dev-station jump badges, 4-column
 * Fix Items Board, Slide-Over Heal Detail Drawer, HHI/SLO Scorecard, and
 * Heal/Nightly/Feedback lanes & timeline.
 */

import { useEffect, useMemo, useState } from "react";
import { Button, Card, CardContent, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { AgentLoopResponse, ControlState, HealItemView, HealView } from "@/lib/agent-loop";
import { HealBoard } from "./HealBoard";
import { HealCommandBar } from "./HealCommandBar";
import { HealDetailDrawer } from "./HealDetailDrawer";
import { HealHandoffQueue } from "./HealHandoffQueue";
import { HealScorecardCard } from "./HealScorecard";
import { LanesSection } from "./LanesSection";
import { SourceFreshnessStrip } from "./SourceFreshnessStrip";
import { TimelineCard } from "./TimelineQueueCards";
import type { FeatureActions } from "./types";

export function HealLoopWorkspace({
  data,
  heal,
  actions,
  busyKey,
  refreshing,
  onControl,
  onRefresh,
  onInspectInDev,
  onOpenTesting,
  focusHealId,
  onFocusHealHandled,
}: {
  data: AgentLoopResponse;
  heal: HealView;
  actions: FeatureActions;
  busyKey: string | null;
  refreshing: boolean;
  onControl: (control: ControlState) => void;
  onRefresh: () => void;
  onInspectInDev?: (feature: string) => void;
  onOpenTesting?: () => void;
  focusHealId?: string | null;
  onFocusHealHandled?: () => void;
}) {
  const t = S.agentLoop.heal;
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    if (!focusHealId) return;
    setSelectedId(focusHealId);
    onFocusHealHandled?.();
  }, [focusHealId, onFocusHealHandled]);

  const healLanes = useMemo(
    () => data.lanes.filter((lane) => lane.lane === "heal" || lane.lane === "feedback" || lane.lane === "nightly"),
    [data.lanes],
  );
  const healTimeline = useMemo(
    () =>
      data.timeline.filter(
        (entry) => entry.lane === "heal" || entry.lane === "feedback" || entry.lane === "nightly",
      ),
    [data.timeline],
  );

  const selectedItem = useMemo<HealItemView | null>(() => {
    if (!selectedId) return null;
    const needle = selectedId.toLowerCase();
    return (
      heal.items.find((entry) => entry.id.toLowerCase() === needle) ??
      (heal.handoffQueue ?? []).find((entry) => entry.id.toLowerCase() === needle) ??
      null
    );
  }, [heal.handoffQueue, heal.items, selectedId]);

  const sources = heal.sources ?? [];
  const handoffQueue = heal.handoffQueue ?? [];

  return (
    <div className="c-stack">
      <HealCommandBar
        heal={heal}
        controls={data.controls}
        localArtifactsAvailable={data.localArtifactsAvailable}
        busyKey={busyKey}
        refreshing={refreshing}
        onControl={onControl}
        onRefresh={onRefresh}
      />

      {sources.length > 0 ? <SourceFreshnessStrip sources={sources} /> : null}

      {!heal.available ? (
        <Card>
          <CardContent className="c-stack" style={{ alignItems: "center", textAlign: "center", padding: "36px 20px" }}>
            <Icon name="wrench" />
            <p style={{ margin: 0, fontWeight: 600, fontSize: 15 }}>{t.unavailable}</p>
            <p className="c-small c-muted" style={{ margin: 0, maxWidth: 460 }}>
              {t.unavailableHint}
            </p>
            <div className="c-row" style={{ justifyContent: "center" }}>
              <Button size="sm" variant="outline" disabled={refreshing} onClick={onRefresh}>
                <Icon name="refresh" className={refreshing ? "c-spin" : undefined} />
                {S.agentLoop.refresh}
              </Button>
              {onOpenTesting ? (
                <Button size="sm" variant="outline" onClick={onOpenTesting}>
                  <Icon name="flask" />
                  {t.openTesting}
                </Button>
              ) : null}
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          <HealHandoffQueue
            items={handoffQueue}
            actions={actions}
            onInspectHeal={(item) => setSelectedId(item.id)}
            onInspectInDev={onInspectInDev}
          />

          {heal.items.length === 0 ? (
            <Card>
              <CardContent className="c-stack" style={{ alignItems: "center", textAlign: "center", padding: "32px 20px" }}>
                <Icon name="check-circle" />
                <p style={{ margin: 0, fontWeight: 600, fontSize: 15 }}>{t.emptyTitle}</p>
                <p className="c-small c-muted" style={{ margin: 0 }}>
                  {t.emptyHint}
                </p>
                {onOpenTesting ? (
                  <Button size="sm" variant="outline" onClick={onOpenTesting}>
                    <Icon name="flask" />
                    {t.openTesting}
                  </Button>
                ) : null}
              </CardContent>
            </Card>
          ) : (
            <HealBoard
              items={heal.items}
              onInspect={(item) => setSelectedId(item.id)}
              onSelectFeature={actions.onSelectFeature}
              onInspectInDev={onInspectInDev}
            />
          )}

          <HealScorecardCard scorecard={heal.scorecard} metrics={data.metrics} />
        </>
      )}

      {healLanes.length > 0 ? <LanesSection lanes={healLanes} /> : null}

      <TimelineCard timeline={healTimeline} />

      <HealDetailDrawer
        item={selectedItem}
        actions={actions}
        onClose={() => setSelectedId(null)}
        onInspectInDev={onInspectInDev}
      />
    </div>
  );
}

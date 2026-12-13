"use client";

/* Shared WorkItem drawer shell (F-175 Slice 2).
 *
 * One drawer for both loops: the five tabs are fixed (Overview, History, Docs,
 * Workspace, Logs) and only their labels and panes change with the mode. Docs
 * and Logs mount on demand, so neither the artifact fetch nor the 200-line log
 * tail runs until an operator opens that tab.
 */

import { useEffect, useState } from "react";
import { Drawer } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { HealItemView } from "@/lib/agent-loop";
import type { ArtifactKey } from "@/lib/agent-loop-artifacts";
import { FeatureArtifactsTab } from "./FeatureArtifactsTab";
import { RunnerLogView } from "./RunnerLogView";
import {
  deriveDevFacts,
  DevDrawerHeader,
  DevHistoryTab,
  DevOverviewTab,
  DevQuickActions,
  DevWorkspaceTab,
  type DevWorkItem,
} from "./WorkItemDevTabs";
import {
  HealDocsTab,
  HealDrawerHeader,
  HealHistoryTab,
  HealOverviewTab,
  HealSignalTab,
  HealWorkspaceTab,
} from "./WorkItemHealTabs";
import type { FeatureActions } from "./types";

/** Fixed tab order shared by both loops. */
export const WORK_ITEM_TABS = ["overview", "history", "docs", "workspace", "logs"] as const;
export type WorkItemTab = (typeof WORK_ITEM_TABS)[number];

/** What the drawer currently shows: one Dev feature or one Heal fix. */
export type WorkItemSelection = ({ mode: "dev" } & DevWorkItem) | { mode: "heal"; item: HealItemView };

function selectionKey(selection: WorkItemSelection | null): string | null {
  if (!selection) return null;
  return selection.mode === "dev" ? selection.feature : selection.item.id;
}

export function WorkItemDrawer({
  selection,
  actions,
  onClose,
  onInspectInDev,
}: {
  selection: WorkItemSelection | null;
  actions: FeatureActions;
  onClose: () => void;
  onInspectInDev?: (feature: string) => void;
}) {
  const w = S.agentLoop.workItem;
  const [tab, setTab] = useState<WorkItemTab>("overview");
  const [selectedArtifact, setSelectedArtifact] = useState<ArtifactKey>("intent");
  const key = selectionKey(selection);

  // A different work item always starts back on Overview with the first doc.
  useEffect(() => {
    setTab("overview");
    setSelectedArtifact("intent");
  }, [key]);

  const mode = selection?.mode ?? "dev";
  const labels = w.tabs[mode];
  const facts = selection?.mode === "dev" ? deriveDevFacts(selection) : null;

  const openDocs = (artifact: ArtifactKey) => {
    setSelectedArtifact(artifact);
    setTab("docs");
  };

  const headerBadge =
    selection?.mode === "dev" && facts ? (
      <DevDrawerHeader work={selection} facts={facts} actions={actions} onClose={onClose} />
    ) : selection?.mode === "heal" ? (
      <HealDrawerHeader item={selection.item} />
    ) : null;

  return (
    <Drawer
      open={Boolean(selection)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={
        selection?.mode === "heal" ? (
          selection.item.title
        ) : (
          <span className="c-mono">{selection?.mode === "dev" ? selection.feature : ""}</span>
        )
      }
      subtitle={
        selection?.mode === "heal"
          ? `${selection.item.id}${selection.item.signature ? ` · ${selection.item.signature}` : ""}`
          : facts?.title || undefined
      }
      headerBadge={headerBadge}
    >
      {selection ? (
        <>
          {selection.mode === "dev" && facts ? (
            <DevQuickActions work={selection} facts={facts} actions={actions} onClose={onClose} />
          ) : null}

          <div className="c-tabs-bar" role="tablist" aria-label={w.tablist}>
            {WORK_ITEM_TABS.map((tabId) => (
              <button
                key={tabId}
                type="button"
                role="tab"
                className="c-tab-btn"
                aria-selected={tab === tabId}
                onClick={() => setTab(tabId)}
              >
                {labels[tabId]}
              </button>
            ))}
          </div>

          {selection.mode === "dev" && facts ? (
            <>
              {tab === "overview" ? (
                <DevOverviewTab work={selection} facts={facts} onOpenDocs={openDocs} />
              ) : null}
              {tab === "history" ? <DevHistoryTab item={selection.item} /> : null}
              {tab === "docs" ? (
                <FeatureArtifactsTab
                  feature={selection.feature}
                  initialKey={selectedArtifact}
                  localArtifactsAvailable={selection.localArtifactsAvailable}
                />
              ) : null}
              {tab === "workspace" ? <DevWorkspaceTab item={selection.item} /> : null}
              {tab === "logs" ? (
                <div className="c-stack c-stack--sm">
                  <p className="c-small c-muted" style={{ margin: 0 }}>
                    {w.devLogsHint}
                  </p>
                  <RunnerLogView localArtifactsAvailable={selection.localArtifactsAvailable} />
                </div>
              ) : null}
            </>
          ) : null}

          {selection.mode === "heal" ? (
            <>
              {tab === "overview" ? <HealOverviewTab item={selection.item} /> : null}
              {tab === "history" ? <HealHistoryTab item={selection.item} /> : null}
              {tab === "docs" ? <HealDocsTab item={selection.item} /> : null}
              {tab === "workspace" ? (
                <HealWorkspaceTab
                  item={selection.item}
                  actions={actions}
                  onClose={onClose}
                  onInspectInDev={onInspectInDev}
                />
              ) : null}
              {tab === "logs" ? <HealSignalTab item={selection.item} /> : null}
            </>
          ) : null}
        </>
      ) : null}
    </Drawer>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import { clearToken } from "@/app/console/actions";
import { DevelopmentPanel } from "@/components/console/DevelopmentPanel";
import { AgentLoopPanel } from "@/components/console/agent-loop/AgentLoopPanel";
import type { LoopCounts } from "@/components/console/agent-loop/types";
import { TestingHealthPanel } from "@/components/console/testing/TestingHealthPanel";
import { consoleFetch, readJson, startVisibilityPoll } from "@/components/console/api";
import { S } from "@/components/console/strings";
import { Toaster } from "@/components/console/toast";
import type { BacklogBoard, BoardAction } from "@/components/console/backlog/types";

const BOARD_POLL_MS = 60_000;

export type ConsoleView = "board" | "dev" | "heal" | "testing";

const TABS: { id: ConsoleView; label: string }[] = [
  { id: "board", label: S.shell.tabs.board },
  { id: "dev", label: S.shell.tabs.dev },
  { id: "heal", label: S.shell.tabs.heal },
  { id: "testing", label: S.shell.tabs.testing },
];

/** Update `?view=` in the address bar without full navigation or losing token safety. */
function syncUrlView(nextView: ConsoleView): void {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete("token");
    url.searchParams.set("view", nextView);
    window.history.replaceState(null, "", `${url.pathname}?${url.searchParams.toString()}${url.hash}`);
  } catch {
    /* ignore history errors in restricted browser contexts */
  }
}

/** Client shell for `/console`: one project, four views over the same cookie.
 *  The server page already validated the token and set the HttpOnly
 *  `board_token` cookie; `project`/`root` are display values only, and every
 *  panel fetch is same-origin so the cookie travels implicitly. */
export function ConsoleShell({
  project,
  root,
  initialView = "board",
}: {
  project: string;
  root: string;
  initialView?: ConsoleView;
}) {
  const [view, setView] = useState<ConsoleView>(initialView);
  const [board, setBoard] = useState<BacklogBoard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [boardFocus, setBoardFocus] = useState<string | null>(null);
  const [devFocusFeature, setDevFocusFeature] = useState<string | null>(null);
  const [healFocusId, setHealFocusId] = useState<string | null>(null);
  const [loopCounts, setLoopCounts] = useState<LoopCounts | null>(null);

  const switchView = useCallback((nextView: ConsoleView) => {
    setView(nextView);
    syncUrlView(nextView);
  }, []);

  /** Jump to a feature row on the Board tab. Cleared once Board consumes it. */
  const selectFeature = useCallback(
    (feature: string) => {
      setBoardFocus(feature);
      switchView("board");
    },
    [switchView],
  );
  const clearBoardFocus = useCallback(() => setBoardFocus(null), []);

  /** Jump from Heal loop into Dev loop and open FeatureInspectorDrawer. */
  const inspectInDev = useCallback(
    (feature: string) => {
      setDevFocusFeature(feature);
      switchView("dev");
    },
    [switchView],
  );
  const clearDevFocus = useCallback(() => setDevFocusFeature(null), []);

  /** Jump from Dev loop into Heal loop and open HealDetailDrawer. */
  const inspectInHeal = useCallback(
    (healId: string) => {
      setHealFocusId(healId);
      switchView("heal");
    },
    [switchView],
  );
  const clearHealFocus = useCallback(() => setHealFocusId(null), []);

  const loadBoard = useCallback(async (background = false) => {
    if (!background) setLoading(true);
    try {
      const response = await consoleFetch("/api/console/board");
      setBoard(await readJson<BacklogBoard>(response));
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : S.shell.boardLoadFailed);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(() => void loadBoard(false), 0);
    const stopPolling = startVisibilityPoll({ intervalMs: BOARD_POLL_MS, poll: () => void loadBoard(true) });
    return () => {
      stopPolling();
      window.clearTimeout(initial);
    };
  }, [loadBoard]);

  const applyBoard = async (response: Response) => {
    const payload = await readJson<{ board?: BacklogBoard }>(response);
    if (payload.board) setBoard(payload.board);
  };

  const onAction = async (payload: BoardAction): Promise<boolean> => {
    if (!payload.id) throw new Error("That row has no id.");
    const { action, id, ...rest } = payload;
    const response = await consoleFetch(`/api/console/items/${encodeURIComponent(id)}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(rest),
    });
    await applyBoard(response);
    return true;
  };

  const onCreate = async (payload: BoardAction) => {
    const response = await consoleFetch("/api/console/items", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    await applyBoard(response);
    return true;
  };

  const wideMain = view === "dev" || view === "heal";

  return (
    <div className="c-app">
      <header className="c-topbar">
        <div className="c-brand">
          {project}
          <small>{root}</small>
        </div>
        <nav className="c-nav" aria-label="Console views">
          {TABS.map((tab) => {
            const devBadge = tab.id === "dev" && loopCounts && loopCounts.devActive > 0 ? loopCounts.devActive : null;
            const healBadge = tab.id === "heal" && loopCounts && loopCounts.healOpen > 0 ? loopCounts.healOpen : null;
            const healDanger = tab.id === "heal" && Boolean(loopCounts && loopCounts.healBlocked > 0);
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={view === tab.id ? "page" : undefined}
                onClick={() => switchView(tab.id)}
              >
                <span>{tab.label}</span>
                {devBadge !== null ? <span className="c-nav-count">{devBadge}</span> : null}
                {healBadge !== null ? (
                  <span className={`c-nav-count${healDanger ? " c-nav-count--danger" : ""}`}>{healBadge}</span>
                ) : null}
              </button>
            );
          })}
        </nav>
        <div className="c-topbar-actions">
          <form action={clearToken}>
            <button className="c-linkbtn" type="submit">
              {S.shell.switchToken}
            </button>
          </form>
        </div>
      </header>

      <main className={`c-main${wideMain ? " c-main--wide" : ""}`}>
        {view === "board" ? (
          <DevelopmentPanel
            board={board}
            loading={loading}
            error={error}
            retry={() => void loadBoard(false)}
            onAction={onAction}
            onCreate={onCreate}
            focusId={boardFocus}
            onFocusHandled={clearBoardFocus}
          />
        ) : null}
        {view === "dev" || view === "heal" ? (
          <AgentLoopPanel
            mode={view}
            onSelectFeature={selectFeature}
            onInspectInDev={inspectInDev}
            onInspectInHeal={inspectInHeal}
            onOpenBoard={() => switchView("board")}
            onOpenTesting={() => switchView("testing")}
            focusFeature={devFocusFeature}
            onFocusFeatureHandled={clearDevFocus}
            focusHealId={healFocusId}
            onFocusHealHandled={clearHealFocus}
            onCountsChange={setLoopCounts}
          />
        ) : null}
        {view === "testing" ? <TestingHealthPanel /> : null}
      </main>

      <Toaster />
    </div>
  );
}

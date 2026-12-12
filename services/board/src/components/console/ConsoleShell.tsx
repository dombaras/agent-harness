"use client";

import { useCallback, useEffect, useState } from "react";
import { clearToken } from "@/app/console/actions";
import { DevelopmentPanel } from "@/components/console/DevelopmentPanel";
import { AgentLoopPanel } from "@/components/console/agent-loop/AgentLoopPanel";
import { TestingHealthPanel } from "@/components/console/testing/TestingHealthPanel";
import { consoleFetch, readJson, startVisibilityPoll } from "@/components/console/api";
import { S } from "@/components/console/strings";
import { Toaster } from "@/components/console/toast";
import type { BacklogBoard, BoardAction } from "@/components/console/backlog/types";

const BOARD_POLL_MS = 60_000;

type View = "board" | "testing" | "loop";
export type ConsoleView = View;

const TABS: { id: View; label: string }[] = [
  { id: "board", label: S.shell.tabs.board },
  { id: "testing", label: S.shell.tabs.testing },
  { id: "loop", label: S.shell.tabs.loop },
];

/** Client shell for `/console`: one project, three views over the same cookie.
 *  The server page already validated the token and set the HttpOnly
 *  `board_token` cookie; `project`/`root` are display values only, and every
 *  panel fetch is same-origin so the cookie travels implicitly. */
export function ConsoleShell({ project, root, initialView = "board" }: { project: string; root: string; initialView?: View }) {
  const [view, setView] = useState<View>(initialView);
  const [board, setBoard] = useState<BacklogBoard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [boardFocus, setBoardFocus] = useState<string | null>(null);

  /** Agent-loop feature ids jump to the same row on the board. The focus id is
   *  cleared once the board consumes it, so re-selecting the same feature works. */
  const selectFeature = useCallback((feature: string) => {
    setBoardFocus(feature);
    setView("board");
  }, []);
  const clearBoardFocus = useCallback(() => setBoardFocus(null), []);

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

  return (
    <div className="c-app">
      <header className="c-topbar">
        <div className="c-brand">
          {project}
          <small>{root}</small>
        </div>
        <nav className="c-nav" aria-label="Console views">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-current={view === tab.id ? "page" : undefined}
              onClick={() => setView(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>
        <div className="c-topbar-actions">
          <form action={clearToken}>
            <button className="c-linkbtn" type="submit">
              {S.shell.switchToken}
            </button>
          </form>
        </div>
      </header>

      <main className="c-main">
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
        {view === "testing" ? <TestingHealthPanel /> : null}
        {view === "loop" ? <AgentLoopPanel onSelectFeature={selectFeature} /> : null}
      </main>

      <Toaster />
    </div>
  );
}

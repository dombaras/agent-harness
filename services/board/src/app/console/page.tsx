import Link from "next/link";
import { readAgentLoop } from "@/lib/agent-loop";
import { board as readBoard } from "@/lib/board";
import { projectForToken } from "@/lib/console-auth";
import { projectRoot } from "@/lib/projects";
import { readTestingHealth } from "@/lib/testing-health";
import type { BacklogBoard } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const panel: React.CSSProperties = {
  background: "#fff",
  border: "1px solid #e5e5e5",
  borderRadius: 10,
  padding: "1rem 1.25rem",
  marginBottom: "1rem",
};
const table: React.CSSProperties = { borderCollapse: "collapse", width: "100%", fontSize: 14 };
const th: React.CSSProperties = { textAlign: "left", padding: "4px 8px", borderBottom: "1px solid #e5e5e5" };
const td: React.CSSProperties = { padding: "4px 8px", borderBottom: "1px solid #f0f0f0", verticalAlign: "top" };
const muted: React.CSSProperties = { color: "#666", fontSize: 13 };

function TokenForm() {
  return (
    <main style={{ maxWidth: 520, margin: "4rem auto", padding: "0 1rem" }}>
      <h1 style={{ fontSize: 22 }}>Harness console</h1>
      <p style={muted}>Enter a board token to open the console for its project.</p>
      <form method="get" action="/console" style={{ display: "flex", gap: 8 }}>
        <input
          name="token"
          type="password"
          placeholder="board token"
          autoComplete="off"
          style={{ flex: 1, padding: "8px 10px", border: "1px solid #ccc", borderRadius: 6 }}
        />
        <button type="submit" style={{ padding: "8px 14px", borderRadius: 6, border: 0, background: "#111", color: "#fff" }}>
          Open
        </button>
      </form>
    </main>
  );
}

function Notice({ title, detail }: { title: string; detail: string }) {
  return (
    <main style={{ maxWidth: 760, margin: "3rem auto", padding: "0 1rem" }}>
      <h1 style={{ fontSize: 22 }}>{title}</h1>
      <p style={muted}>{detail}</p>
      <p>
        <Link href="/console">Try another token</Link>
      </p>
    </main>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={panel}>
      <h2 style={{ fontSize: 17, marginTop: 0 }}>{title}</h2>
      {children}
    </section>
  );
}

function BoardTable({ backlog }: { backlog: BacklogBoard }) {
  const rows = [
    ...backlog.inprogress.map((item) => ({ status: "in progress", ...item })),
    ...backlog.queued.map((item) => ({ status: "queued", ...item })),
    ...backlog.open.map((item) => ({ status: "open", ...item })),
    ...backlog.frozen.map((item) => ({ status: "frozen", ...item })),
  ];
  if (rows.length === 0) return <p style={muted}>The board has no active rows.</p>;
  return (
    <table style={table}>
      <thead>
        <tr>
          <th style={th}>id</th>
          <th style={th}>status</th>
          <th style={th}>epic</th>
          <th style={th}>task</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id}>
            <td style={td}>{row.id}</td>
            <td style={td}>{row.status}</td>
            <td style={td}>{row.epic}</td>
            <td style={td}>{row.task}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default async function ConsolePage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  if (!token) return <TokenForm />;

  const project = projectForToken(token);
  if (!project) return <Notice title="Unknown token" detail="That token is not in BOARD_TOKENS." />;

  const root = projectRoot(project);
  if (!root) {
    return (
      <Notice
        title={`No root for ${project}`}
        detail="Add the project to BOARD_PROJECT_ROOTS or ~/.config/agent-harness/projects.json, then reload."
      />
    );
  }

  let backlog: BacklogBoard | null = null;
  let boardError: string | null = null;
  try {
    backlog = await readBoard(project);
  } catch (error) {
    boardError = error instanceof Error ? error.message : "board unavailable";
  }
  const testing = await readTestingHealth(root);
  const loop = await readAgentLoop(root);

  return (
    <main style={{ maxWidth: 980, margin: "2rem auto", padding: "0 1rem" }}>
      <header style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
        <div>
          <h1 style={{ fontSize: 24, marginBottom: 4 }}>{project} console</h1>
          <p style={{ ...muted, marginTop: 0 }}>{root}</p>
        </div>
        <Link href="/console">Switch token</Link>
      </header>

      <Section title="Development board">
        {boardError ? <p style={muted}>Board API unavailable: {boardError}</p> : backlog ? <BoardTable backlog={backlog} /> : null}
      </Section>

      <Section title="Testing health">
        {testing.limitation ? (
          <p style={muted}>{testing.limitation.message}</p>
        ) : (
          <>
            <p style={muted}>
              {testing.summary.layersWithData}/{testing.summary.layersTotal} layers with data · {testing.summary.runningCount} running ·{" "}
              {testing.summary.lastFailCount} failing
            </p>
            <table style={table}>
              <thead>
                <tr>
                  <th style={th}>layer</th>
                  <th style={th}>running</th>
                  <th style={th}>last</th>
                </tr>
              </thead>
              <tbody>
                {testing.layers.map((layer) => (
                  <tr key={layer.layer}>
                    <td style={td}>{layer.layer}</td>
                    <td style={td}>{layer.running.active ? layer.running.kind ?? "yes" : "—"}</td>
                    <td style={td}>{layer.last.verdict}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </Section>

      <Section title="Agent loop">
        {loop.limitation ? (
          <p style={muted}>{loop.limitation.message}</p>
        ) : (
          <>
            <p style={muted}>
              {loop.verdict.overall} — {loop.verdict.reason}
            </p>
            <table style={table}>
              <thead>
                <tr>
                  <th style={th}>lane</th>
                  <th style={th}>status</th>
                  <th style={th}>last result</th>
                  <th style={th}>detail</th>
                </tr>
              </thead>
              <tbody>
                {loop.lanes.map((lane) => (
                  <tr key={lane.lane}>
                    <td style={td}>{lane.lane}</td>
                    <td style={td}>{lane.stale ? `${lane.status} (stale)` : lane.status}</td>
                    <td style={td}>{lane.lastResult}</td>
                    <td style={td}>{lane.detail ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p style={muted}>
              Orchestrator: {loop.orchestrator.status}
              {loop.orchestrator.paused ? ` (paused: ${loop.orchestrator.reason ?? "operator"})` : ""} · controls:{" "}
              {loop.controls.filter((control) => control.available).map((control) => control.key).join(", ") || "none available"}
            </p>
          </>
        )}
      </Section>
    </main>
  );
}

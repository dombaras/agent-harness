import Link from "next/link";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { S } from "@/components/console/strings";
import { projectForToken } from "@/lib/console-auth";
import { projectRoot } from "@/lib/projects";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function TokenForm() {
  return (
    <main className="c-gate" style={{ margin: "72px auto" }}>
      <h1 style={{ fontSize: 22 }}>{S.shell.tokenTitle}</h1>
      <p className="c-muted">{S.shell.tokenBody}</p>
      <form method="get" action="/console">
        <input
          className="c-input"
          name="token"
          type="password"
          placeholder={S.shell.tokenPlaceholder}
          autoComplete="off"
          aria-label={S.shell.tokenPlaceholder}
        />
        <button className="c-btn" type="submit">
          {S.shell.tokenOpen}
        </button>
      </form>
    </main>
  );
}

function Notice({ title, detail }: { title: string; detail: string }) {
  return (
    <main className="c-notice">
      <h1>{title}</h1>
      <p className="c-muted">{detail}</p>
      <p>
        <Link href="/console">{S.shell.tryAnother}</Link>
      </p>
    </main>
  );
}

export default async function ConsolePage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  if (!token) return <TokenForm />;

  const project = projectForToken(token);
  if (!project) return <Notice title={S.shell.unknownToken} detail={S.shell.unknownTokenDetail} />;

  const root = projectRoot(project);
  if (!root) return <Notice title={S.shell.noRoot} detail={S.shell.noRootDetail} />;

  return <ConsoleShell token={token} project={project} root={root} />;
}

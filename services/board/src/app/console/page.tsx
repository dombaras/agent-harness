import Link from "next/link";
import { cookies } from "next/headers";
import { setToken } from "@/app/console/actions";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { S } from "@/components/console/strings";
import { projectForToken } from "@/lib/console-auth";
import { projectRoot } from "@/lib/projects";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const TOKEN_COOKIE = "board_token";

/** Token entry: the form posts to a server action that exchanges the raw token
 *  for the HttpOnly `board_token` cookie, so the secret never stays in the URL. */
function TokenForm() {
  return (
    <main className="c-gate">
      <h1 style={{ fontSize: 22 }}>{S.shell.tokenTitle}</h1>
      <p className="c-muted">{S.shell.tokenBody}</p>
      <form action={setToken}>
        <input
          className="c-input"
          name="token"
          type="password"
          placeholder={S.shell.tokenPlaceholder}
          autoComplete="off"
          aria-label={S.shell.tokenPlaceholder}
          required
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

export default async function ConsolePage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const token = (await cookies()).get(TOKEN_COOKIE)?.value;
  const project = projectForToken(token);

  if (!project) {
    if (error === "unknown-token") {
      return <Notice title={S.shell.unknownToken} detail={S.shell.unknownTokenDetail} />;
    }
    return <TokenForm />;
  }

  const root = projectRoot(project);
  if (!root) return <Notice title={S.shell.noRoot} detail={S.shell.noRootDetail} />;

  return <ConsoleShell project={project} root={root} />;
}

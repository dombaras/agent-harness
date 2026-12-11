import { NextIntlClientProvider } from "next-intl";
import { getServerSessionUser } from "@/lib/server-session";
import { getScopedMessages, PAGE_MESSAGES } from "@/lib/page-messages";
import { AgentLoopView } from "./agent-loop-view";

/** F-399 — superadmin agent-loop tab with a page-scoped catalog. */
export default async function AgentLoopPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const [, messages] = await Promise.all([
    getServerSessionUser(),
    getScopedMessages(locale, PAGE_MESSAGES.agentLoop),
  ]);

  return (
    <NextIntlClientProvider messages={messages} locale={locale}>
      <AgentLoopView />
    </NextIntlClientProvider>
  );
}

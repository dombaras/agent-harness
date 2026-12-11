import { NextIntlClientProvider } from "next-intl";
import { getServerSessionUser } from "@/lib/server-session";
import { getScopedMessages, PAGE_MESSAGES } from "@/lib/page-messages";
import { TestingHealthView } from "./testing-view";

/** F-383 (PR-D-02) — server-side guard + page-scoped catalog. */
export default async function TestingPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const [, messages] = await Promise.all([
    getServerSessionUser(),
    getScopedMessages(locale, PAGE_MESSAGES.testing),
  ]);

  return (
    <NextIntlClientProvider messages={messages} locale={locale}>
      <TestingHealthView />
    </NextIntlClientProvider>
  );
}

"use client";

import { useTranslations } from "next-intl";
import { type SessionUser } from "@/components/SessionAuthProvider";
import { TestingHealthPanel } from "@/components/superadmin/testing/TestingHealthPanel";
import { requireSuperAdmin } from "@/components/superadmin/AuthScreens";

function TestingHealthDashboard({ currentUser }: { currentUser: SessionUser }) {
  const t = useTranslations("Superadmin");
  return (
    <div className="space-y-8">
      <header>
        <p className="text-sm text-muted-foreground">{t("signedInAs", { name: currentUser.name })}</p>
        <h1 className="text-3xl font-bold tracking-tight">{t("testingHealth.title")}</h1>
        <p className="text-muted-foreground">{t("testingHealth.subtitle")}</p>
      </header>
      <TestingHealthPanel />
    </div>
  );
}

export const TestingHealthView = requireSuperAdmin(TestingHealthDashboard);

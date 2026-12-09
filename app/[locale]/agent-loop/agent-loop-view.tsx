"use client";

import { useTranslations } from "next-intl";
import { type SessionUser } from "@/components/SessionAuthProvider";
import { AgentLoopPanel } from "@/components/superadmin/agent-loop/AgentLoopPanel";
import { requireSuperAdmin } from "@/components/superadmin/AuthScreens";

function AgentLoopDashboard({ currentUser }: { currentUser: SessionUser }) {
  const t = useTranslations("Superadmin");
  return (
    <div className="space-y-8">
      <header>
        <p className="text-sm text-muted-foreground">{t("signedInAs", { name: currentUser.name })}</p>
        <h1 className="text-3xl font-bold tracking-tight">{t("agentLoop.title")}</h1>
        <p className="text-muted-foreground">{t("agentLoop.subtitle")}</p>
      </header>
      <AgentLoopPanel />
    </div>
  );
}

export const AgentLoopView = requireSuperAdmin(AgentLoopDashboard);

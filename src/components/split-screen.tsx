"use client";

import { useState } from "react";
import { MessageSquareText, FileText, Check, Layers3 } from "lucide-react";
import { cn } from "@/lib/utils";
import { STAGES, useProjectStore } from "@/store/project";

interface SplitScreenProps {
  left: React.ReactNode;
  right: React.ReactNode;
}

export default function SplitScreen({ left, right }: SplitScreenProps) {
  const [mobileTab, setMobileTab] = useState<"chat" | "doc">("chat");
  const { activeStage, setActiveStage, completedStages, appName } = useProjectStore();

  return (
    <main className="workspace-shell">
      <aside className="workspace-rail" aria-label="Navigasi proyek">
        <div className="workspace-brand" aria-label="Project Architect">
          <div className="workspace-brand-mark"><Layers3 size={19} strokeWidth={2.25} /></div>
          <div className="workspace-brand-copy">
            <strong>PROJECT / ARCHITECT</strong>
            <span>DESIGN YOUR NEXT MOVE</span>
          </div>
        </div>
        <div className="workspace-rail-label">WORKSPACE / 01</div>
        <div className="workspace-project-card">
          <div className="workspace-project-avatar">{(appName || "New project").slice(0, 1).toUpperCase()}</div>
          <div className="min-w-0">
            <span className="workspace-project-eyebrow">CURRENT PROJECT</span>
            <strong className="workspace-project-name">{appName || "Untitled project"}</strong>
          </div>
        </div>
        <div className="workspace-rail-label workspace-section-label">BLUEPRINT / STAGES</div>
        <nav className="workspace-stage-list" aria-label="Tahapan proyek">
          {STAGES.map((stage) => (
            <button key={stage.id} type="button" onClick={() => setActiveStage(stage.id)}
              aria-current={activeStage === stage.id ? "step" : undefined}
              className={cn("workspace-stage", activeStage === stage.id && "is-active")}>
              <span className="workspace-stage-number">{String(stage.id + 1).padStart(2, "0")}</span>
              <span className="workspace-stage-name">{stage.label}</span>
              {completedStages.includes(stage.id) && <Check size={14} aria-label="Selesai" />}
            </button>
          ))}
        </nav>
        <div className="workspace-rail-footer">
          <span>PROJECT PROGRESS</span>
          <strong>{completedStages.length} / 6</strong>
          <div className="workspace-meter"><div style={{ width: `${(completedStages.length / 6) * 100}%` }} /></div>
          <small>Built with intent, not guesswork.</small>
        </div>
      </aside>

      <section className="workspace-main">
        <div className="workspace-topbar">
          <div className="workspace-breadcrumb">
            <span>WORKSPACE</span><span className="workspace-slash">/</span>
            <strong>{appName || "New project"}</strong><span className="workspace-slash">/</span>
            <span>{STAGES[activeStage].label}</span>
          </div>
          <span className="workspace-topbar-meta"><span className="workspace-live-dot" /> LOCAL WORKSPACE</span>
        </div>
        <div className="workspace-panels">
          <div className={cn("workspace-chat", mobileTab !== "chat" && "mobile-hidden")}>{left}</div>
          <div className={cn("workspace-document", mobileTab !== "doc" && "mobile-hidden")}>{right}</div>
        </div>
      </section>

      <nav className="workspace-mobile-tabs" aria-label="Tampilan">
        <button type="button" className={mobileTab === "chat" ? "is-selected" : ""} onClick={() => setMobileTab("chat")}>
          <MessageSquareText size={18} /> <span>Diskusi</span>
        </button>
        <button type="button" className={mobileTab === "doc" ? "is-selected" : ""} onClick={() => setMobileTab("doc")}>
          <FileText size={18} /> <span>Dokumen</span>
        </button>
      </nav>
    </main>
  );
}

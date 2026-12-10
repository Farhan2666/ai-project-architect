"use client";

import { useMemo, useState, useRef, useCallback, useEffect } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useProjectStore, STAGES, type StageData, type StageId } from "@/store/project";
import { useApiKeyStore } from "@/store/api-key";
import { setDocumentData } from "@/lib/db";
import { useToast } from "@/components/toast";
import { ErrorBoundary } from "@/components/error-boundary";
import { FileText, Download, Edit3, Eye, Trash2, Upload, RefreshCw, RotateCcw, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { compileToTXT, compileToHTML, extractCompetitiveAnalysis } from "@/utils/sanitize";

const BACKUP_KEY = "ai-project-architect-backup";
const BACKUP_INTERVAL = 60000;

function autoBackup() {
  try {
    const state = useProjectStore.getState();
    const payload = JSON.stringify({
      appName: state.appName,
      stages: state.stages,
      document: state.document,
      completedStages: state.completedStages,
      activeStage: state.activeStage,
      backedUpAt: new Date().toISOString(),
    });
    localStorage.setItem(BACKUP_KEY, payload);
  } catch {
    // silent
  }
}

async function restoreFromAutoBackup(): Promise<boolean> {
  try {
    const raw = localStorage.getItem(BACKUP_KEY);
    if (!raw) return false;
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object") return false;
    if (!data.stages || typeof data.stages !== "object") return false;
    useProjectStore.setState({
      appName: data.appName || "",
      stages: data.stages as unknown as StageData,
      document: data.document || "",
      completedStages: (data.completedStages || []) as unknown as StageId[],
      activeStage: (data.activeStage ?? 0) as StageId,
    });
    await setDocumentData(data.document || "");
    return true;
  } catch {
    return false;
  }
}

function validateBackupSchema(data: unknown): data is {
  appName: string;
  stages: Record<string, Record<string, string>>;
  document: string;
  completedStages: number[];
  activeStage: number;
} {
  if (!data || typeof data !== "object") return false;
  const obj = data as Record<string, unknown>;
  if (typeof obj.appName !== "string") return false;
  if (!obj.stages || typeof obj.stages !== "object") return false;
  if (typeof obj.document !== "string") return false;
  if (!Array.isArray(obj.completedStages)) return false;
  if (!Number.isInteger(obj.activeStage) || (obj.activeStage as number) < 0 || (obj.activeStage as number) > 5) return false;
  if (!(obj.completedStages as unknown[]).every((stage) => Number.isInteger(stage) && (stage as number) >= 0 && (stage as number) <= 5)) return false;
  for (const key of ["brand","prd","srs","sdd","ux","tasks"]) {
    const stage = (obj.stages as Record<string, unknown>)[key];
    if (!stage || typeof stage !== "object" || Array.isArray(stage)) return false;
    if (!Object.values(stage).every((value) => typeof value === "string")) return false;
  }
  return true;
}

export default function DocumentPanel() {
  const { activeStage, document: docContent, stages, appName, setDocument, setActiveStage, reset } = useProjectStore();
  const { apiKey } = useApiKeyStore();
  const { show } = useToast();
  const stageInfo = STAGES[activeStage];
  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState("");
  const [lastBackup, setLastBackup] = useState<string | null>(null);
  const importRef = useRef<HTMLInputElement>(null);

  const hasData = Object.values(stages).some((s) => Object.keys(s).length > 0) || docContent.length > 0;

  const stageDataEntries = useMemo(() => {
    const keys = ["brand", "prd", "srs", "sdd", "ux", "tasks"] as const;
    return keys.map((key, i) => ({
      stage: STAGES[i],
      data: stages[key],
      hasData: Object.keys(stages[key]).length > 0,
    }));
  }, [stages]);

  const startAutoBackup = useCallback(() => {
    autoBackup();
    const interval = setInterval(autoBackup, BACKUP_INTERVAL);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const cleanup = startAutoBackup();
    const savedBackup = localStorage.getItem(BACKUP_KEY);
    if (savedBackup) {
      try {
        const parsed = JSON.parse(savedBackup);
        queueMicrotask(() => setLastBackup(parsed.backedUpAt || null));
      } catch {
        // ignore
      }
    }
    return cleanup;
  }, [startAutoBackup]);

  const handleExport = async (format: "md" | "cursorrules" | "txt" | "html" | "pdf") => {
    const fullDoc = generateFullDocument(stages as unknown as Record<string, Record<string, string>>, appName, docContent);

    if (format === "txt") {
      const txt = compileToTXT(stages as unknown as Record<string, Record<string, string>>, appName, docContent);
      downloadBlob(txt, "text/plain", appName ? `${appName.toLowerCase().replace(/\s+/g, "-")}-brief.txt` : "project-brief.txt");
      show("Exported as .txt");
      return;
    }
    if (format === "html") {
      const html = compileToHTML(stages as unknown as Record<string, Record<string, string>>, appName, docContent);
      downloadBlob(html, "text/html", appName ? `${appName.toLowerCase().replace(/\s+/g, "-")}-brief.html` : "project-brief.html");
      show("Exported as .html");
      return;
    }
    if (format === "pdf") {
      try {
        const { default: jsPDF } = await import("jspdf");
        const doc = new jsPDF({ unit: "mm", format: "a4" });
        const title = appName || "AI Project Architect Brief";
        doc.setFontSize(18);
        doc.text(title, 20, 20);
        doc.setFontSize(10);
        doc.text(`Generated: ${new Date().toISOString().split("T")[0]}`, 20, 28);

        const keys = ["brand", "prd", "srs", "sdd", "ux", "tasks"];
        const stageLabels = ["Brand & Identity", "PRD", "SRS", "SDD", "UI/UX Flow", "Task Breakdown"];
        let yOffset = 36;

        for (let i = 0; i < keys.length; i++) {
          const data = stages[keys[i] as keyof StageData];
          const summary = data["summary"];
          const entries = Object.entries(data);
          if (entries.length > 0) {
            if (yOffset > 270) {
              doc.addPage();
              yOffset = 20;
            }
            doc.setFontSize(14);
            doc.text(stageLabels[i], 20, yOffset);
            yOffset += 8;
            doc.setFontSize(10);
            if (summary) {
              const lines = doc.splitTextToSize(summary, 170);
              doc.text(lines, 20, yOffset);
              yOffset += lines.length * 5;
            } else {
              for (const [k, v] of entries) {
                if (yOffset > 270) {
                  doc.addPage();
                  yOffset = 20;
                }
                const line = `${k}: ${v}`;
                const lines = doc.splitTextToSize(line, 170);
                doc.text(lines, 20, yOffset);
                yOffset += lines.length * 5;
              }
            }
            yOffset += 6;
          }
        }

        const caSection = extractCompetitiveAnalysis(docContent);
        if (caSection) {
          if (yOffset > 250) { doc.addPage(); yOffset = 20; }
          doc.setFontSize(14);
          doc.text("Competitive Analysis", 20, yOffset);
          yOffset += 8;
          doc.setFontSize(10);
          const caText = caSection.replace(/^## 🔍 Competitive Analysis\s*/, "");
          const lines = doc.splitTextToSize(caText, 170);
          doc.text(lines, 20, yOffset);
        }

        doc.save(appName ? `${appName.toLowerCase().replace(/\s+/g, "-")}-brief.pdf` : "project-brief.pdf");
        show("Exported as .pdf");
      } catch {
        show("PDF export gagal.", "error");
      }
      return;
    }

    const ext = format === "cursorrules" ? ".cursorrules" : ".md";
    const filename = appName
      ? `${appName.toLowerCase().replace(/\s+/g, "-")}-brief${ext}`
      : `project-brief${ext}`;

    downloadBlob(fullDoc, "text/plain", filename);
    show(`Exported as ${ext}`);
  };

  const handleBackup = () => {
    const { completedStages } = useProjectStore.getState();
    const payload = JSON.stringify(
      { appName, stages, document: docContent, completedStages, activeStage, exportedAt: new Date().toISOString() },
      null,
      2,
    );
    downloadBlob(
      payload,
      "application/json",
      appName
        ? `${appName.toLowerCase().replace(/\s+/g, "-")}.fictify`
        : "project.fictify",
    );
    show("Backup saved (.fictify)");
  };

  const handleImport = () => {
    importRef.current?.click();
  };

  const handleRestoreAutoBackup = async () => {
    const success = await restoreFromAutoBackup();
    if (success) {
      show("Auto-backup restored!");
      // Zustand already updates all subscribed components; do not reload during persistence.
    } else {
      show("No auto-backup found", "error");
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
        const text = evt.target?.result as string;
        const data = JSON.parse(text);
        if (!validateBackupSchema(data)) {
          show("Invalid backup file format", "error");
          return;
        }
        useProjectStore.setState({
          appName: data.appName || "",
          stages: data.stages as unknown as StageData,
          document: data.document || "",
          completedStages: (data.completedStages || []) as unknown as StageId[],
          activeStage: (data.activeStage ?? 0) as StageId,
        });
        await setDocumentData(data.document || "");
        show("Backup berhasil dipulihkan.");
      } catch {
        show("Failed to parse backup file", "error");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const handleEdit = () => {
    setEditText(docContent);
    setIsEditing(true);
  };

  const handleSaveEdit = () => {
    setDocument(editText);
    setIsEditing(false);
    show("Document updated");
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setEditText("");
  };

  const handleClear = () => {
    setDocument("");
    show("Document cleared");
  };

  const handleReset = () => {
    if (!confirm("Reset seluruh project? Semua stage dan dokumen akan hilang.")) return;
    localStorage.removeItem(BACKUP_KEY);
    reset();
    show("Project reset");
  };

  function downloadBlob(content: string, mime: string, filename: string) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = window.document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  const [openDropdown, setOpenDropdown] = useState<"export" | "more" | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setOpenDropdown(null);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const toggleDropdown = (name: "export" | "more") => {
    setOpenDropdown(openDropdown === name ? null : name);
  };

  const EXPORT_FORMATS = [
    { key: "md" as const, label: "Markdown", icon: ".md" },
    { key: "txt" as const, label: "Plain Text", icon: ".txt" },
    { key: "html" as const, label: "HTML", icon: ".html" },
    { key: "pdf" as const, label: "PDF", icon: ".pdf" },
    { key: "cursorrules" as const, label: "Cursor Rules", icon: ".cursor" },
  ];

  const MORE_ACTIONS = [
    { key: "backup", label: "Backup (.fictify)", icon: Download },
    { key: "import", label: "Restore from file", icon: Upload },
    { key: "restore", label: "Restore auto-backup", icon: RefreshCw },
    { key: "clear", label: "Clear document", icon: Trash2 },
    { key: "reset", label: "Reset project", icon: RotateCcw, danger: true },
  ] as const;

  const runMoreAction = (key: (typeof MORE_ACTIONS)[number]["key"]) => {
    switch (key) {
      case "backup": handleBackup(); break;
      case "import": handleImport(); break;
      case "restore": void handleRestoreAutoBackup(); break;
      case "clear": handleClear(); break;
      case "reset": handleReset(); break;
    }
  };

  return (
    <ErrorBoundary>
      <div className="flex flex-col h-full max-md:pb-0">
        <header className="border-b border-[#cbd2c5] px-4 md:px-5 py-3 md:py-4 bg-[#f5f5ed]">
          <div className="flex items-center justify-between gap-1 md:gap-2">
            <div className="min-w-0 flex-1">
              <h2 className="text-sm md:text-base font-semibold text-[#243629] flex items-center gap-2">
                <FileText className="w-4 h-4 shrink-0 text-[#517454]" />
                <span className="truncate leading-tight">Blueprint <span className="font-normal opacity-60">/ Dokumen</span></span>
              </h2>
              <p className="text-[10px] md:text-[11px] text-[#627266] truncate leading-tight">
                Tahap {activeStage + 1}/6: <span className="text-[#466c49]">{stageInfo.label}</span>
                {lastBackup && <span className="ml-1.5 opacity-50 hidden md:inline">Auto-saved</span>}
              </p>
            </div>
            {hasData && (
              <div className="flex items-center gap-0.5 md:gap-1 shrink-0" ref={dropdownRef}>
                {isEditing ? (
                  <>
                    <button onClick={handleSaveEdit} className="text-xs px-3 py-2 rounded-lg bg-[#365e40] text-white flex items-center gap-1 transition-colors shrink-0">
                      <Eye className="w-3 h-3" />
                      <span className="hidden md:inline">Save</span>
                    </button>
                    <button onClick={handleCancelEdit} className="text-xs px-3 py-2 rounded-lg bg-[#e2e9df] text-[#36553b] transition-colors shrink-0">
                      Cancel
                    </button>
                  </>
                ) : (
                  <>
                    {/*
                     * DESKTOP: all buttons visible
                     * MOBILE: only Edit + 2 dropdowns (Export + More)
                     */}
                    <button onClick={handleEdit} className="p-2 rounded-lg bg-[#e4ebdd] hover:bg-[#d5e1d2] text-[#406449] transition-colors shrink-0" title="Edit document">
                      <Edit3 className="w-3.5 h-3.5 md:w-4 md:h-4" />
                    </button>

                    {/* Backup/Restore — desktop only */}
                    <button onClick={handleBackup} className="hidden md:flex p-2 rounded-lg bg-[#e4ebdd] hover:bg-[#d5e1d2] text-[#406449] transition-colors shrink-0" title="Backup (.fictify)">
                      <Download className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={handleImport} className="hidden md:flex p-2 rounded-lg bg-[#e4ebdd] hover:bg-[#d5e1d2] text-[#406449] transition-colors shrink-0" title="Restore from backup">
                      <Upload className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={handleRestoreAutoBackup} className="hidden md:flex p-2 rounded-lg bg-[#e4ebdd] hover:bg-[#d5e1d2] text-[#406449] transition-colors shrink-0" title="Restore auto-backup">
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={handleClear} className="hidden md:flex p-2 rounded-lg bg-[#e4ebdd] hover:bg-[#d5e1d2] text-[#406449] transition-colors shrink-0" title="Clear document">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={handleReset} className="hidden md:flex p-2 rounded-lg bg-[#f4e4e0] hover:bg-[#edd3cb] text-[#a13c33] transition-colors shrink-0" title="Reset seluruh project">
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>

                    {/* Export dropdown */}
                    <div className="relative">
                      <button
                        onClick={() => toggleDropdown("export")}
                        className="px-2.5 py-2 rounded-lg bg-[#355a3d] hover:bg-[#254a2e] text-white flex items-center gap-1.5 transition-colors shrink-0 whitespace-nowrap"
                      >
                        <Download className="w-3 h-3 md:w-3.5 md:h-3.5" />
                        <span className="hidden md:inline text-[11px]">Export</span>
                        <ChevronDown className={`w-2 h-2 md:w-2.5 md:h-2.5 transition-transform ${openDropdown === "export" ? "rotate-180" : ""}`} />
                      </button>
                      {openDropdown === "export" && (
                        <div className="absolute right-0 top-full mt-1 z-50 min-w-[145px] bg-[#fffef9] border border-[#c8d1c3] rounded-lg shadow-xl overflow-hidden">
                          {EXPORT_FORMATS.map((fmt, idx) => (
                            <button
                              key={fmt.key}
                              onClick={() => { handleExport(fmt.key); setOpenDropdown(null); }}
                              className="w-full flex items-center gap-2 px-3 py-2.5 text-xs text-[#35503a] hover:bg-[#e6eee2] transition-colors text-left"
                              style={{ animationDelay: `${idx * 0.04}s` }}
                            >
                              <span className="font-mono text-[#5a765a] w-8">{fmt.icon}</span>
                              <span className="hidden md:inline">{fmt.label}</span>
                              <span className="md:hidden">{fmt.icon}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* More actions dropdown (mobile only) */}
                    <div className="relative md:hidden">
                      <button
                        onClick={() => toggleDropdown("more")}
                        className="p-2 rounded-lg bg-[#e1e9dc] hover:bg-[#d3e1d0] text-[#3a5e42] transition-colors shrink-0"
                        title="More actions"
                      >
                        <ChevronDown className={`w-3.5 h-3.5 transition-transform ${openDropdown === "more" ? "rotate-180" : ""}`} />
                      </button>
                      {openDropdown === "more" && (
                        <div className="absolute right-0 top-full mt-1 z-50 min-w-[160px] bg-[#fffef9] border border-[#c8d1c3] rounded-lg shadow-xl overflow-hidden">
                          {MORE_ACTIONS.map((act, idx) => {
                            const Icon = act.icon;
                            return (
                              <button
                                key={act.label}
                                onClick={() => { runMoreAction(act.key); setOpenDropdown(null); }}
                                className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs transition-all duration-200 text-left fade-in ${
                                  ("danger" in act && act.danger)
                                    ? "text-red-400 hover:text-red-300 hover:bg-red-950/30"
                                    : "text-[#39523b] hover:bg-[#e4ede0]"
                                }`}
                                style={{ animationDelay: `${idx * 0.04}s` }}
                              >
                                <Icon className="w-3.5 h-3.5 shrink-0" />
                                {act.label}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </header>

        <div className="flex items-center gap-2 px-4 md:px-5 py-3 border-b border-[#d2d8ca] bg-[#f1f2e9] overflow-x-auto scrollbar-none">
          {STAGES.map((s) => {
            const entry = stageDataEntries[s.id];
            const isComplete = entry?.hasData;
            return (
              <button
                key={s.id}
                onClick={() => setActiveStage(s.id)}
                className={cn(
                  "h-7 md:h-8 min-w-7 md:min-w-8 rounded-md flex items-center justify-center text-[10px] font-semibold transition-colors shrink-0",
                  s.id === activeStage
                    ? "bg-[#375b3f] text-white"
                    : isComplete
                    ? "bg-[#d6e4cf] text-[#345b3a] hover:bg-[#c9ddc1] border border-[#b4c7ad]"
                    : "bg-[#e4e7db] text-[#7d8b7a] hover:bg-[#d8e2d2]"
                )}
                title={s.label}
                aria-label={`Tahap ${s.id + 1}: ${s.label}`}
                aria-current={activeStage === s.id ? "step" : undefined}
              >
                {s.id + 1}
              </button>
            );
          })}
        </div>

        <input ref={importRef} type="file" accept=".fictify,.json" onChange={handleFileChange} className="hidden" />

          <div className="flex-1 min-h-0 overflow-y-auto p-4 md:p-7 bg-[#e9e7de]">
          {!apiKey && !hasData ? (
            <div className="flex items-center justify-center h-full fade-in">
              <div className="text-center">
                <div className="w-12 h-12 mx-auto mb-3 rounded-xl bg-[#dce4d5] border border-[#c1d1b8] flex items-center justify-center">
                  <FileText className="w-6 h-6 text-[#587558]" />
                </div>
                <p className="text-sm text-[#6e7d71]">Atur API Key untuk memulai.</p>
              </div>
            </div>
          ) : !hasData ? (
            <div className="flex items-center justify-center h-full fade-in">
              <div className="text-center max-w-sm">
                <div className="w-14 h-14 mx-auto mb-5 rounded-xl bg-[#dae2d3] border border-[#bccab6] flex items-center justify-center">
                  <FileText className="w-6 h-6 text-[#617e60]" />
                </div>
                <p className="text-lg font-semibold text-[#2d4030] mb-2">Dokumen masih kosong</p>
                <p className="text-sm text-[#657367] leading-relaxed">
                  Mulai percakapan di panel kiri. Dokumen akan muncul di sini secara real-time.
                </p>
              </div>
            </div>
          ) : isEditing ? (
            <textarea
              value={editText}
              onChange={(e) => setEditText(e.target.value)}
              className="w-full h-full min-h-[300px] bg-[#fffef9] border border-[#ccd4c8] rounded-md p-5 text-sm text-[#293b2e] font-mono leading-relaxed outline-none resize-none"
            />
          ) : (
            <article className="prose prose-sm max-w-none fade-in">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{docContent}</ReactMarkdown>
            </article>
          )}
        </div>
      </div>
    </ErrorBoundary>
  );
}

function generateFullDocument(
  stages: Record<string, Record<string, string>>,
  appName: string,
  docContent: string = ""
): string {
  const title = appName || "AI Project Architect Brief";
  const now = new Date().toISOString().split("T")[0];
  const stageLabels = ["Brand & Identity", "PRD", "SRS", "SDD", "UI/UX Flow", "Task Breakdown"];
  const keys = ["brand", "prd", "srs", "sdd", "ux", "tasks"];
  let doc = `# ${title}\n\n**Generated:** ${now}\n\n---\n\n`;

  keys.forEach((key, i) => {
    const data = stages[key];
    const summary = data["summary"];
    if (summary) {
      doc += `## ${stageLabels[i]}\n\n${summary}\n\n---\n\n`;
    } else {
      const entries = Object.entries(data);
      if (entries.length > 0) {
        doc += `## ${stageLabels[i]}\n\n`;
        entries.forEach(([k, v]) => {
          doc += `- **${k}:** ${v}\n`;
        });
        doc += `\n---\n\n`;
      }
    }
  });

  const caSection = extractCompetitiveAnalysis(docContent);
  if (caSection) {
    doc += `\n${caSection}\n\n---\n\n`;
  }

  return doc;
}

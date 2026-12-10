"use client";

import { useRef, useEffect, useState, useCallback } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";
import { useApiKeyStore } from "@/store/api-key";
import { useProjectStore, STAGES, type StageId } from "@/store/project";
import { Send, Loader2, Key, ChevronRight, Mic, MicOff, Sparkles, Zap } from "lucide-react";
import { useToast } from "@/components/toast";
import { useWebResearchStore } from "@/store/web-research";
import { makeCompactStageRequest } from "@/lib/generation-resilience";
import { assessStageQuality, buildRepairRequest, getStageRequest, compactEvidence, STAGE_KEYS } from "@/lib/context-engine";

function getMessageDisplayContent(m: UIMessage): string {
  const rawText = m.parts.filter((part) => part.type === "text").map((part) => part.text).join("");

  if (rawText.startsWith('[MODE MAGIC] Ide kasarku: "')) {
    const match = rawText.match(/^\[MODE MAGIC\] Ide kasarku: "([\s\S]*?)"\n\nTugasmu:/);
    if (match && match[1]) {
      return "✨ **Magic Expand** _" + match[1] + "_";
    }
  }
  return rawText;
}

const STAGE_SUGGESTIONS: Record<StageId, string[]> = {
  0: ["Minimalist & Clean", "Dark Mode & Premium", "Playful & Colorful", "Corporate & Professional"],
  1: ["MVP Features Only", "User-Centric Flow", "Focus on Performance", "Mobile-First Approach"],
  2: ["Handle Edge Cases", "Strong Validation Rules", "Role-Based Access", "Error Recovery Flow"],
  3: ["REST API Design", "PostgreSQL + Prisma", "Microservices Split", "Monorepo Structure"],
  4: ["Screen-by-Screen Flow", "Navigation Flow", "Key Interactions", "Modal & Overlays"],
  5: ["Create Sprints", "Kanban Board Structure", "Setup Database First", "Prioritize Auth Logic"],
};

declare global {
  interface Window {
    SpeechRecognition: new () => SpeechRecognition;
    webkitSpeechRecognition: new () => SpeechRecognition;
  }
}

interface SpeechRecognition extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
}

interface SpeechRecognitionEvent {
  results: SpeechRecognitionResultList;
}

interface SpeechRecognitionResultList {
  length: number;
  [index: number]: SpeechRecognitionResult;
}

interface SpeechRecognitionResult {
  isFinal: boolean;
  [index: number]: SpeechRecognitionAlternative;
}

interface SpeechRecognitionAlternative {
  transcript: string;
  confidence: number;
}

// Detect provider errors that may happen after a successful HTTP 200.
async function readPlainStream(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let fullText = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    fullText += decoder.decode(value, { stream: true });
  }
  // Flush decoder
  fullText += decoder.decode();
  const marker = "[[APA_GENERATION_ERROR]]";
  const errorAt = fullText.indexOf(marker);
  if (errorAt !== -1) {
    const detail = fullText.slice(errorAt + marker.length).trim();
    throw new Error(detail || "Provider AI gagal saat mengirim respons.");
  }
  return fullText.trim();
}

const IDEA_STORAGE_KEY = "ai-project-architect-last-idea";

export default function ChatPanel() {
  const { apiKey, provider, openModal } = useApiKeyStore();
  const store = useProjectStore();
  const { activeStage, completedStages, markStageComplete, nextStage, appName, setAppName, updateStageData, appendDocument, isStageComplete, setActiveStage } = store;
  const { show } = useToast();
  const { enabled: webResearchEnabled, setEnabled: setWebResearchEnabled } = useWebResearchStore();
  const [webStatus, setWebStatus] = useState<"checking" | "ready" | "unavailable">("checking");
  const [diagnosticBusy, setDiagnosticBusy] = useState(false);
  const [diagnosticMessage, setDiagnosticMessage] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/web-status", { cache: "no-store", signal: controller.signal })
      .then((response) => response.ok ? response.json() : { available: false })
      .then((body: { available?: boolean }) => {
        if (controller.signal.aborted) return;
        const ready = body.available === true;
        setWebStatus(ready ? "ready" : "unavailable");
        if (!ready) useWebResearchStore.getState().setEnabled(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setWebStatus("unavailable");
        useWebResearchStore.getState().setEnabled(false);
      });
    return () => controller.abort();
  }, []);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const lastSpeechIndexRef = useRef(0);
  const isGeneratingDocRef = useRef(false);
  const [input, setInput] = useState("");
  const [isListening, setIsListening] = useState(false);
  const [hasMicSupport] = useState(() => typeof window !== "undefined" && !!(window.SpeechRecognition || window.webkitSpeechRecognition));
  // State untuk fitur Auto Generate All
  const [isAutoRunning, setIsAutoRunning] = useState(false);
  const [autoError, setAutoError] = useState<string | null>(null);
  const [hasSavedIdea, setHasSavedIdea] = useState(() => typeof window !== "undefined" && Boolean(window.localStorage.getItem(IDEA_STORAGE_KEY)));
  const [autoProgress, setAutoProgress] = useState<{ current: number; label: string } | null>(null);
  const stageInfo = STAGES[activeStage];
  const suggestions = STAGE_SUGGESTIONS[activeStage];

  const isLoadingRef = useRef(false);

  // BUG FIX #1: kirim `stage` di body agar server pakai system prompt yang benar
  const { messages, sendMessage, regenerate, status, error } = useChat({
    id: `stage-${activeStage}`,
    transport: new DefaultChatTransport({
      api: "/api/chat",
      headers: () => {
        const s = useApiKeyStore.getState();
        return {
          "x-api-key": s.apiKey,
          "x-provider": s.provider,
          "x-base-url": s.baseURL,
          "x-model": s.model,
        };
      },
      body: () => {
        const currentStage = useProjectStore.getState().activeStage;
        const { stages, appName: currentName } = useProjectStore.getState();
        const summaries: Record<string, string> = {};
        for (const key of STAGE_KEYS.slice(0, currentStage)) {
          const summary = stages[key]?.summary;
          if (summary) summaries[key] = summary;
        }
        const body: Record<string, unknown> = {
          stage: currentStage, projectName: currentName,
          previousStageSummaries: summaries,
          webSearch: useWebResearchStore.getState().enabled,
        };
        return body;
      },
    }),
    onFinish: (result) => {
      const s = useProjectStore.getState().activeStage;
      const info = STAGES[s];
      const stageKey = ["brand", "prd", "srs", "sdd", "ux", "tasks"][s];
      const text = result.message.parts
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("")
        .trim();

      if (!text) return;

      if (s === 0) {
        const lines = text.split("\n");
        for (const line of lines) {
          const match = line.match(/(?:app|application|project)\s*(?:name)?[:\-–]\s*(.+)/i);
          if (match) setAppName(match[1].trim());
        }
      }

      if (isGeneratingDocRef.current) {
        const { document: currentDoc } = useProjectStore.getState();
        const stageHeading = `\n\n## ${info.label}`;
        if (!currentDoc.includes(stageHeading)) {
          appendDocument(`${stageHeading}\n\n${text}`);
        } else {
          appendDocument(`\n\n${text}`);
        }
        updateStageData(stageKey as "brand" | "prd" | "srs" | "sdd" | "ux" | "tasks", "summary", text);
        markStageComplete(s);
        // BUG FIX #2: reset flag setelah doc selesai agar pesan berikutnya tidak auto-append
        isGeneratingDocRef.current = false;
      } else {
        updateStageData(stageKey as "brand" | "prd" | "srs" | "sdd" | "ux" | "tasks", "summary", text);
      }
    },
  });

  const isLoading = status === "streaming" || status === "submitted";
  useEffect(() => { isLoadingRef.current = isLoading; }, [isLoading]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKey) { openModal(); return; }
    if (!input.trim() || isLoading) return;
    const msg = input.trim();
    setInput("");
    sendMessage({ text: msg });
  };

  const handleChipClick = useCallback(
    (text: string) => {
      if (!apiKey) { openModal(); return; }
      if (isLoadingRef.current) return;
      sendMessage({ text });
    },
    [apiKey, sendMessage, openModal],
  );

  const toggleListening = useCallback(() => {
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
      return;
    }
    const SpeechRecognitionAPI = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognitionAPI) return;
    const recognition = new SpeechRecognitionAPI();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = typeof navigator !== "undefined" ? (navigator.language.startsWith("id") ? "id-ID" : navigator.language) : "en-US";
    recognition.onresult = (event: SpeechRecognitionEvent) => {
      const start = lastSpeechIndexRef.current;
      let newText = "";
      for (let i = start; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) {
          newText += (newText ? " " : "") + result[0].transcript;
          lastSpeechIndexRef.current = i + 1;
        }
      }
      if (newText) setInput((prev) => prev + (prev ? " " : "") + newText);
    };
    recognition.onend = () => setIsListening(false);
    recognition.onerror = () => setIsListening(false);
    recognitionRef.current = recognition;
    recognition.start();
    setIsListening(true);
  }, [isListening]);

  useEffect(() => {
    return () => { recognitionRef.current?.stop(); };
  }, []);

  const handleGenerateDoc = () => {
    isGeneratingDocRef.current = true;
    sendMessage({ text: "Tolong rangkum semua hasil diskusi kita di atas ke dalam format dokumen final untuk tahap ini. Jangan tambahkan basa-basi, langsung berikan format markdown." });
  };

  const handleMagicExpand = () => {
    if (!input.trim()) return;
    const prompt = '[MODE MAGIC] Ide kasarku: "' + input + '"\n\nTugasmu: Kembangkan ide kasar ini secara mandiri! Analisis pasar, cari tahu aplikasi kompetitor sejenis, temukan kelebihan dan kekurangan mereka, lalu kembangkan ide kasarku ini menjadi konsep aplikasi yang jauh lebih baik dengan fitur-fitur pembeda (Unique Selling Proposition) yang inovatif.';
    sendMessage({ text: prompt });
    setInput("");
  };

  const handleAutoGenerateAll = useCallback(async (resume = false) => {
    const project = useProjectStore.getState();
    const existingSummaries = Object.fromEntries(
      STAGE_KEYS.filter((key) => !!project.stages[key]?.summary)
        .map((key) => [key, project.stages[key].summary])
    ) as Record<string, string>;
    // Older projects never stored their original idea. Recover the most useful
    // available brief rather than forcing the user to repeat five successful stages.
    const ideaText = resume
      ? (localStorage.getItem(IDEA_STORAGE_KEY) ||
          existingSummaries.prd?.slice(0, 2_000) ||
          existingSummaries.brand?.slice(0, 2_000) || project.appName)
      : input.trim();
    if (!ideaText || !apiKey || isAutoRunning) return;

    if (!resume && project.document.trim() && !window.confirm("Dokumen lama sudah ada. Auto Generate akan menambahkan konten baru ke dokumen tersebut. Lanjutkan?")) return;
    if (!resume) { localStorage.setItem(IDEA_STORAGE_KEY, ideaText.slice(0, 8_000)); setHasSavedIdea(true); }
    setIsAutoRunning(true);
    setAutoError(null);
    if (!resume) setInput("");

    const stageKeys = STAGE_KEYS;
    const { apiKey: key, provider: prov, baseURL: burl, model: mdl } = useApiKeyStore.getState();

    // Market notes are optional; do not repeat market research while resuming.
    if (!resume && webStatus === "ready" && useWebResearchStore.getState().enabled) setAutoProgress({ current: 0, label: "Riset kompetitor dan pasar" });

    let competitiveContext = "";
    // Optional web research runs only when its backend is configured and enabled.
    // Do not spend extra model calls on unsourced competitor guesses.
    const webReady = webStatus === "ready" && useWebResearchStore.getState().enabled;
    if (!resume && webReady) try {
      const compRes = await fetch("/api/generate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": key,
          "x-provider": prov,
          "x-base-url": burl || "",
          "x-model": mdl,
        },
        body: JSON.stringify({
          stage: -1,
          webSearch: useWebResearchStore.getState().enabled,
          webQuery: `${ideaText.slice(0, 180)} aplikasi serupa kompetitor fitur harga alternatif`,
          prompt: `Kamu adalah Market Research Analyst ahli. Lakukan riset mendalam untuk ide aplikasi berikut: "${ideaText}"

PENTING: Jika bukti hasil pencarian web disediakan oleh server, gunakan hanya sumber tersebut dan sertakan URL yang relevan. Jika tidak ada, jangan mengklaim sudah browsing; tandai hal yang perlu diverifikasi.

Tugasmu (langsung, tanpa basa-basi):
1. **Identifikasi sampai 3 kompetitor yang kamu ketahui** yang sudah ada di pasar (sebutkan nama aslinya, bukan contoh fiktif)
2. Untuk tiap kompetitor analisis:
   - Kelebihan utama mereka
   - Celah yang belum mereka isi dengan baik
3. **Unique Selling Proposition (USP)** yang bisa membuat aplikasi ini jauh lebih unggul
4. **Target market underserved** yang paling potensial

Format output Markdown rapi, sertakan bagian Sumber jika bukti web tersedia. Jika pencarian belum aktif, jelaskan bahwa ini analisis awal berdasarkan pengetahuan model. Pisahkan asumsi dari fakta yang didukung sumber.`,
        }),
      });

      if (compRes.ok) {
        competitiveContext = (await readPlainStream(compRes)).slice(0, 5_000);
        if (competitiveContext) {
          appendDocument(`\n\n## 🔍 Competitive Analysis\n\n${competitiveContext}`);
          show("✅ Riset kompetitor selesai, mulai generate dokumen...");
        } else {
          show("⚠️ Riset kompetitor kosong, lanjut generate dokumen.", "error");
        }
      } else {
        const errBody = await compRes.json().catch(() => ({}));
        show(`⚠️ Riset kompetitor gagal (${errBody.error || compRes.status}), lanjut tanpa konteks kompetitor.`, "error");
      }
    } catch (e) {
      show(`⚠️ Network error saat riset kompetitor: ${e instanceof Error ? e.message : String(e)}`, "error");
    }

    // ─── PHASE 1–6: Generate 6 Stage Documents ───────────────────────────────
    const generatedSummaries: Record<string, string> = resume ? { ...existingSummaries } : {};
    let generatedCount = resume ? STAGE_KEYS.filter((key) => !!existingSummaries[key]).length : 0;
    let failureReason: string | null = null;

    for (let i = 0; i < stageKeys.length; i++) {
      const stageKey = stageKeys[i];
      if (resume && existingSummaries[stageKey]) continue;
      const stageLabel = STAGES[i].label;
      setAutoProgress({ current: i + 1, label: stageLabel });
      setActiveStage(i as StageId);

      // Keep the prompt short; the server adds budgeted previous-stage evidence.
      const stagePrompt = getStageRequest(i, ideaText);

      try {
        let fullText = "";
        let stageRequestError = "";
        // Single automatic retry for empty responses and transient stream errors.
        // The second attempt uses less context, which helps smaller AI models.
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const res = await fetch("/api/generate", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-api-key": key,
                "x-provider": prov,
                "x-base-url": burl || "",
                "x-model": mdl,
              },
              body: JSON.stringify({
                stage: i,
                prompt: attempt === 0 ? stagePrompt : makeCompactStageRequest(i, ideaText),
                previousStageSummaries: generatedSummaries,
                projectName: useProjectStore.getState().appName,
                marketNotes: attempt === 0 ? competitiveContext : "",
                compactMode: attempt > 0,
              }),
            });
            if (!res.ok) {
              const body = await res.json().catch(() => ({}));
              stageRequestError = body.error || `HTTP ${res.status}`;
              if ([400, 401, 403, 429].includes(res.status)) break;
              continue;
            }
            fullText = await readPlainStream(res);
            if (fullText) break;
            stageRequestError = "Provider mengirim respons kosong.";
          } catch (error) {
            stageRequestError = error instanceof Error ? error.message : String(error);
            if (/kuota|rate.?limit|saldo|api key|401|403|429|filter konten|tidak ditemukan|tidak kompatibel/i.test(stageRequestError)) break;
          }
          if (attempt === 0) {
            setAutoProgress({ current: i + 1, label: `${stageLabel} — mencoba ulang dengan konteks ringkas` });
          }
        }
        if (!fullText) {
          failureReason = `${stageLabel}: ${stageRequestError || "Tidak ada teks dari provider."}`;
          break;
        }

        if (fullText) {
          const firstPass = assessStageQuality(i, fullText, generatedSummaries);
          // Limit self-review to one additional call, only for meaningful omissions.
          if (firstPass.needsRepair) {
            setAutoProgress({ current: i + 1, label: `${stageLabel} — pemeriksaan kualitas` });
            try {
              const repaired = await fetch("/api/generate", {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "x-api-key": key, "x-provider": prov,
                  "x-base-url": burl || "", "x-model": mdl,
                },
                body: JSON.stringify({
                  stage: i,
                  prompt: buildRepairRequest(i, ideaText, fullText, firstPass),
                  previousStageSummaries: generatedSummaries,
                  projectName: useProjectStore.getState().appName,
                  marketNotes: competitiveContext,
                }),
              });
              if (repaired.ok) {
                const candidate = await readPlainStream(repaired);
                if (candidate && assessStageQuality(i, candidate, generatedSummaries).score >= firstPass.score) fullText = candidate;
              }
            } catch {
              // Keep original content if the optional repair fails.
            }
          }
          const report = assessStageQuality(i, fullText, generatedSummaries);
          if (report.missing.length) show(`${stageLabel}: periksa ${report.missing.slice(0, 2).join(", ")}.`, "error");
          generatedSummaries[stageKey] = fullText;
          updateStageData(stageKey, "summary", fullText);
          markStageComplete(i as StageId);
          generatedCount += 1;
          appendDocument(`\n\n## ${stageLabel}\n\n${fullText}`);
          show(`✅ ${stageLabel} selesai (${i + 1}/6)`);

          if (i === 0) {
            const nameMatch = fullText.match(/(?:nama app(?:likasi)?|app name|project name|nama proyek)[:\s*#*]+([^\n*#]+)/i);
            if (nameMatch) setAppName(nameMatch[1].trim().replace(/[*_`#]/g, "").trim());
          }
        }
      } catch (e) {
        failureReason = `Error pada ${stageLabel}: ${e instanceof Error ? e.message : String(e)}`;
        show(failureReason, "error");
        break;
      }
    }

    setIsAutoRunning(false);
    setAutoProgress(null);
    if (generatedCount === stageKeys.length) {
      setActiveStage(0 as StageId);
    }
    if (generatedCount === stageKeys.length) {
      show("Seluruh 6 tahap selesai. Dokumen siap diperiksa.");
    } else {
      const reason = failureReason || "Generasi berhenti sebelum semua tahap selesai.";
      setAutoError(`${generatedCount}/6 tahap selesai. ${reason}`);
      show(`Berhenti pada ${generatedCount}/6 tahap. Data tersimpan; gunakan Lanjutkan untuk mencoba tahap berikutnya.`, "error");
    }
  }, [input, apiKey, isAutoRunning, updateStageData, markStageComplete, appendDocument, setAppName, setActiveStage, show]);

  const handleDiagnose = async () => {
    if (diagnosticBusy || !apiKey) return;
    setDiagnosticBusy(true);
    setDiagnosticMessage("");
    const key = useApiKeyStore.getState();
    try {
      const result = await fetch("/api/diagnose", {
        method: "POST",
        headers: {
          "x-api-key": key.apiKey,
          "x-provider": key.provider,
          "x-model": key.model,
          "x-base-url": key.baseURL || "",
        },
      });
      const data: { ok?: boolean; message?: string } = await result.json();
      setDiagnosticMessage(data.message || (result.ok ? "Tes selesai." : "Gagal menghubungi server."));
    } catch {
      setDiagnosticMessage("Tidak bisa menghubungi server. Periksa koneksi internet lalu coba lagi.");
    } finally {
      setDiagnosticBusy(false);
    }
  };

  const noKey = !apiKey;

  return (
    <div className={cn("flex flex-col h-full max-md:pb-14", isLoading && "shimmer-border")}>
      <header className="border-b border-[#3b493e] p-4 md:p-5">
        <div className="flex items-center justify-between">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold text-white/90 truncate flex items-center gap-2">
              <span className="text-[#e6ecd9]">Studio <span className="font-normal text-[#9cae9c]">/ Diskusi</span></span>
            </h1>
            <p className="text-xs text-white/50 truncate">
              {appName ? `${appName} — ` : ""}
              {isAutoRunning && autoProgress
                ? `⚡ Auto-generating ${autoProgress.current}/6: ${autoProgress.label}...`
                : `TAHAP ${String(activeStage + 1).padStart(2, "0")} / 06 · ${stageInfo.label}`}
            </p>
          </div>
          <button
            onClick={openModal}
            className="shrink-0 ml-2 w-8 h-8 rounded-xl flex items-center justify-center text-white/50 hover:text-white hover:bg-white/5 transition-all duration-200 hover:scale-105 active:scale-95"
            title={`API Key: ${provider}`}
          >
            <Key className="w-4 h-4" />
          </button>
        </div>
      </header>

      <div className="flex items-center justify-between gap-3 border-b border-[#344238] px-4 py-2.5">
        <div className="min-w-0">
          <p className="text-xs font-medium text-[#dce6d8]">Riset internet</p>
          <p className="text-[10px] text-[#8da392]">
            {webStatus === "checking" ? "Memeriksa sambungan pencarian..."
              : webStatus === "unavailable" ? "Belum tersambung ke Brave Search di Vercel"
              : "Opsional · pencarian sungguhan dengan sumber"}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={webResearchEnabled}
          aria-label="Aktifkan riset internet"
          onClick={() => setWebResearchEnabled(!webResearchEnabled)}
          disabled={isAutoRunning || isLoading || webStatus !== "ready"}
          title={webStatus === "unavailable" ? "Tambahkan BRAVE_SEARCH_API_KEY ke Vercel untuk mengaktifkan pencarian." : undefined}
          className={cn(
            "flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors disabled:opacity-40",
            webResearchEnabled
              ? "border-[#a4c094] bg-[#c3d5a5] text-[#1e3122]"
              : "border-[#526252] bg-[#26332a] text-[#c2d0be]"
          )}
        >
          {webStatus === "checking" ? "Memeriksa" : webStatus === "unavailable" ? "Belum siap" : webResearchEnabled ? "Web aktif" : "Web mati"}
        </button>
      </div>

      {autoError && !isAutoRunning && (
        <div role="alert" className="mx-4 mt-3 rounded-lg border border-amber-700/40 bg-amber-900/20 px-3 py-2 text-xs text-amber-200">
          <p>{autoError}</p>
          <button
            type="button"
            onClick={() => void handleDiagnose()}
            disabled={diagnosticBusy || !apiKey}
            className="mt-2 rounded-md border border-amber-400/40 px-3 py-2 font-medium text-amber-100 disabled:opacity-50"
          >
            {diagnosticBusy ? "Memeriksa model..." : "Tes koneksi model"}
          </button>
          {diagnosticMessage && <p className="mt-2 text-xs text-amber-100">{diagnosticMessage}</p>}
        </div>
      )}
      {!isAutoRunning && !isLoading && apiKey && completedStages.length < 6 && (completedStages.length > 0 || hasSavedIdea) && (
        <div className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-lg border border-[#53674c] bg-[#2c3a2f] px-3 py-3">
          <span className="text-xs text-[#d4e3cb]">{completedStages.length === 0 ? "Pembuatan belum berhasil. Coba lagi dari tahap pertama tanpa mengetik ide ulang." : `${completedStages.length}/6 tahap selesai. Lanjutkan tanpa mengulang hasil sebelumnya.`}</span>
          <button type="button" onClick={() => void handleAutoGenerateAll(true)}
            className="shrink-0 rounded-lg bg-[#c2d8aa] px-3 py-2 text-xs font-semibold text-[#1c2c21]">
            {completedStages.length === 0 ? "Coba lagi" : "Lanjutkan"}
          </button>
        </div>
      )}

      {/* Progress bar saat Auto Generate berjalan */}
      {isAutoRunning && autoProgress && (
        <div className="px-4 py-2 border-b border-white/5 bg-yellow-500/5">
          <div className="flex items-center gap-2 mb-1">
            <Zap className="w-3 h-3 text-[#c9dcb6] animate-pulse" />
            <span className="text-xs text-[#c9dcb6] font-medium">
              {autoProgress.current === 0
                ? `⟳ ${autoProgress.label}`
                : `Auto Generate ${autoProgress.current}/6: ${autoProgress.label}`}
            </span>
            <span className="text-xs text-white/40 ml-auto">
              {autoProgress.current === 0 ? "Riset dulu..." : `${autoProgress.current}/6`}
            </span>
          </div>
          <div className="h-1 bg-white/10 rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                autoProgress.current === 0
                  ? "bg-[#a9c89b] animate-pulse w-1/4"
                  : "bg-[#a9c89b]"
              }`}
              style={autoProgress.current > 0 ? { width: `${(autoProgress.current / 6) * 100}%` } : {}}
            />
          </div>
        </div>
      )}

      {noKey ? (
        <div className="flex-1 flex items-center justify-center p-4">
          <button
            onClick={openModal}
            className="flex flex-col items-center gap-3 text-white/50 hover:text-white/80 transition-colors"
          >
            <Key className="w-10 h-10" />
            <p className="text-sm font-medium">Hubungkan API Key untuk memulai</p>
          </button>
        </div>
      ) : (
        <>
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {messages.length === 0 && !isAutoRunning && (
              <div className="flex items-center justify-center h-full fade-in">
                <div className="text-center max-w-sm">
                  <div className="w-12 h-12 mx-auto mb-5 rounded-xl bg-[#354537] border border-[#52674e] flex items-center justify-center">
                    <Sparkles className="w-5 h-5 text-[#c4d8ae]" />
                  </div>
                  <p className="text-xl font-semibold tracking-tight text-[#e8edde] mb-2">{stageInfo.label}</p>
                  <p className="text-xs text-white/40 leading-relaxed">
                    {activeStage === 0 && "Tentukan identitas dan arah visual produkmu."}
                    {activeStage === 1 && "Susun masalah pengguna dan kebutuhan produk."}
                    {activeStage === 2 && "Rinci perilaku sistem dan aturan bisnis."}
                    {activeStage === 3 && "Rancang arsitektur yang siap diimplementasikan."}
                    {activeStage === 4 && "Petakan alur dan interaksi setiap layar."}
                    {activeStage === 5 && "Pecah rancangan menjadi pekerjaan yang jelas."}
                  </p>
                  <p className="text-xs text-[#b7c7ae] mt-5" style={{ animationDelay: "0.2s" }}>
                    Mulai dengan ide singkat, atau pilih Auto Generate untuk menyusun keenam tahap.
                  </p>
                </div>
              </div>
            )}

            {isAutoRunning && (
              <div className="flex items-center justify-center h-full fade-in">
                <div className="text-center glass-panel rounded-2xl px-8 py-6">
                  <div className="w-14 h-14 mx-auto mb-3 rounded-xl bg-[#344537] border border-[#586b55] flex items-center justify-center">
                    <Zap className="w-7 h-7 text-[#c9dcb6] animate-pulse" />
                  </div>
                  <p className="text-sm text-white/80 font-medium">Sedang generate semua bagian...</p>
                  <p className="text-xs text-white/40 mt-1">
                    {autoProgress ? `${autoProgress.current}/6 — ${autoProgress.label}` : "Memulai..."}
                  </p>
                  {autoProgress && autoProgress.current > 0 && (
                    <div className="flex gap-1.5 justify-center mt-3">
                      {Array.from({ length: 6 }).map((_, i) => (
                        <div
                          key={i}
                          className={`w-2 h-2 rounded-full transition-all duration-300 ${
                            i < autoProgress.current
                              ? "bg-[#bfd8a6] scale-100"
                              : i === autoProgress.current
                              ? "bg-[#d7e7c3] scale-125 dot-bounce"
                              : "bg-white/10 scale-75"
                          }`}
                        />
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {!isAutoRunning && messages
              .filter((m) => m.role !== "system")
              .map((m, idx) => (
                <div key={m.id} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"} message-enter`} style={{ animationDelay: `${Math.min(idx * 0.05, 0.3)}s` }}>
                  <div
                    className={`max-w-[85%] rounded-xl px-4 py-3 text-sm leading-relaxed ${
                      m.role === "user"
                        ? "bg-[#344537] text-[#f0f5e9] border border-[#566c58]"
                        : "bg-[#25322a] text-[#e2e8df] border border-[#38483b]"
                    }`}
                  >
                    <article className="prose prose-sm prose-invert max-w-none break-words">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>
                        {getMessageDisplayContent(m)}
                      </ReactMarkdown>
                    </article>
                  </div>
                </div>
              ))}

            {isLoading && (
              <div className="flex justify-start message-enter">
                <div className="bg-[#25322a] rounded-xl px-4 py-3 flex items-center gap-2.5 text-sm text-white/50 border border-white/5">
                  <div className="flex gap-1">
                    <div className="w-1.5 h-1.5 rounded-full bg-[#c2d8ad] dot-bounce" style={{ animationDelay: "0s" }} />
                    <div className="w-1.5 h-1.5 rounded-full bg-[#c2d8ad] dot-bounce" style={{ animationDelay: "0.15s" }} />
                    <div className="w-1.5 h-1.5 rounded-full bg-[#c2d8ad] dot-bounce" style={{ animationDelay: "0.3s" }} />
                  </div>
                  <span className="text-xs">Thinking...</span>
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {error && (
            <div className="mx-4 mb-2 px-4 py-2 bg-red-950/50 border border-red-500/20 text-red-300 text-xs rounded-xl flex items-center justify-between gap-2">
              <span className="flex-1 truncate">{error.message}</span>
              <button
                onClick={() => regenerate()}
                className="shrink-0 text-xs font-medium text-red-200 hover:text-white transition-colors"
              >
                Retry
              </button>
            </div>
          )}

          {messages.filter((m) => m.role !== "system").length > 0 && !isLoading && !isAutoRunning && (
            <div className="flex justify-end px-4 pb-1 gap-2">
              <button
                onClick={handleGenerateDoc}
                className="text-xs px-3 py-2 bg-[#c3d5a5] hover:bg-[#d8e6c1] rounded-lg text-[#203020] font-semibold transition-colors"
              >
                Finalisasi & Buat Dokumen
              </button>
              {/* BUG FIX #3: Next Stage muncul sampai stage 4→5, bukan berhenti di stage 4 */}
              {isStageComplete(activeStage) && activeStage < 5 && (
                <button
                  onClick={() => nextStage()}
                  className="text-xs text-white/50 hover:text-white/80 flex items-center gap-1 transition-colors"
                >
                  Next: {STAGES[activeStage + 1].label}
                  <ChevronRight className="w-3 h-3" />
                </button>
              )}
            </div>
          )}

          <div className="px-4 pb-2">
            <div className="flex overflow-x-auto whitespace-nowrap gap-2 scrollbar-none pb-2 px-1">
              {suggestions.map((chip, idx) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => handleChipClick(chip)}
                  disabled={isAutoRunning}
                  className="bg-[#28352b] hover:bg-[#354838] border border-[#425145] text-[#d0deca] rounded-lg px-3.5 py-2 text-xs font-medium transition-colors shrink-0 disabled:opacity-30"
                  style={{ animationDelay: `${idx * 0.06}s` }}
                >
                  {chip}
                </button>
              ))}
            </div>
          </div>

          <div className="px-4 pb-4">
            <form onSubmit={handleSubmit} className="flex items-center gap-2 bg-[#121b16] border border-[#435447] rounded-xl px-3 py-2.5 glow-on-focus transition-colors">
              <input
                ref={inputRef}
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={isAutoRunning ? "Auto generating..." : isLoading ? "AI is responding..." : "Ketik ide app kamu..."}
                disabled={isLoading || isAutoRunning}
                className="flex-1 bg-transparent text-sm text-white/90 placeholder-white/30 outline-none min-w-0 disabled:opacity-50"
              />
              {hasMicSupport && !isAutoRunning && (
                <button
                  type="button"
                  onClick={toggleListening}
                  className={cn(
                    "shrink-0 w-8 h-8 rounded-lg flex items-center justify-center transition-all duration-200",
                    isListening
                      ? "text-red-400 bg-red-500/10 shadow-lg shadow-red-500/20"
                      : "text-white/40 hover:text-white/70 hover:bg-white/5",
                  )}
                  title={isListening ? "Stop listening" : "Voice input"}
                >
                  {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                </button>
              )}
              {/* Tombol ⚡ Auto Generate All */}
              <button
                type="button"
                onClick={() => void handleAutoGenerateAll(false)}
                disabled={isLoading || isAutoRunning || !input.trim()}
                className="shrink-0 w-9 h-9 rounded-lg bg-[#344431] hover:bg-[#455942] text-[#d3e5b7] flex items-center justify-center disabled:opacity-30 transition-colors"
                title="⚡ Auto Generate: ketik ide app → generate semua 6 bagian sekaligus"
              >
                {isAutoRunning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4" />}
              </button>
              {/* Tombol ✨ Magic Expand */}
              <button
                type="button"
                onClick={handleMagicExpand}
                disabled={isLoading || isAutoRunning || !input.trim()}
                className="shrink-0 w-9 h-9 rounded-lg bg-[#30413b] hover:bg-[#40564e] text-[#c9dcd0] flex items-center justify-center disabled:opacity-30 transition-colors"
                title="Magic Expand (Kembangkan Ide Kasar)"
              >
                <Sparkles className="w-4 h-4" />
              </button>
              <button
                type="submit"
                disabled={isLoading || isAutoRunning || !input.trim()}
                className="shrink-0 w-9 h-9 rounded-lg bg-[#c2d8aa] hover:bg-[#d1e2bc] text-[#1c2c21] flex items-center justify-center disabled:opacity-30 transition-colors"
              >
                {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              </button>
            </form>
          </div>
        </>
      )}
    </div>
  );
}

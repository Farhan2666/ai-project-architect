import { streamText } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { getPipelineSystemPrompt } from "@/utils/pipeline";
import { buildProjectContext, getSafeSummaries } from "@/lib/context-engine";
import { rateLimit } from "@/lib/rate-limit";
import { getProviderConfig, type AIProvider } from "@/lib/provider-registry";
import { searchWeb, buildWebEvidence, WebSearchError } from "@/lib/web-research";
import { diagnoseProviderError, diagnoseEmptyOutput, makeCompactSystemPrompt } from "@/lib/generation-resilience";

// This endpoint deliberately streams visible errors as a final marker.
// The provider may fail *after* HTTP 200; a raw toTextStreamResponse can appear empty.
const STREAM_ERROR = "[[APA_GENERATION_ERROR]]";

export async function POST(req: Request) {
  try {
    const apiKey = req.headers.get("x-api-key") || "";
    const provider = req.headers.get("x-provider") || "openai";
    const baseURL = req.headers.get("x-base-url") || undefined;
    const model = req.headers.get("x-model") || "gpt-4o";

    const { prompt, stage, previousStageSummaries, projectName, marketNotes, compactMode, webSearch, webQuery } = await req.json();

    if (stage !== undefined && (!Number.isInteger(stage) || stage < -1 || stage > 5)) {
      return Response.json({ error: "Stage tidak valid" }, { status: 400 });
    }
    if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 100_000) {
      return new Response(JSON.stringify({ error: "Prompt diperlukan" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (!apiKey) {
      return new Response(JSON.stringify({ error: "API Key diperlukan" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const ip = req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "unknown";
    const { allowed, remaining } = await rateLimit(ip, apiKey.slice(0, 8));

    if (!allowed) {
      return new Response(JSON.stringify({ error: "Too many requests. Silakan tunggu sebentar." }), {
        status: 429,
        headers: { "Content-Type": "application/json", "X-RateLimit-Remaining": "0" },
      });
    }

    const config = getProviderConfig(provider as AIProvider);
    const effectiveBaseURL = baseURL || config.baseURL || undefined;
    const modelName = model || config.defaultModel;

    // Untuk competitive analysis (stage -1 atau undefined), pakai system prompt umum
    // Untuk stage 0–5, pakai system prompt spesifik per stage
    // Gunakan isMagicMode = true agar AI langsung menghasilkan dokumen final tanpa interaksi
    const stageIndex = typeof stage === "number" ? stage : 0;
    const summaries = getSafeSummaries(previousStageSummaries);
    let evidence = "";
    if (webSearch === true && stageIndex === -1) {
      try {
        const query = typeof webQuery === "string" && webQuery.trim() ? webQuery.slice(0, 280) : prompt.slice(0, 230);
        evidence = buildWebEvidence(query, await searchWeb(query));
      } catch (error) {
        if (error instanceof WebSearchError) {
          return Response.json({ error: error.message }, { status: error.status });
        }
        throw error;
      }
    }
    const systemPrompt = (compactMode === true && stageIndex >= 0
      ? makeCompactSystemPrompt(stageIndex)
      : getPipelineSystemPrompt(stageIndex, true, summaries)) +
      (evidence ? "\n\n" + evidence : "") +
      (stageIndex === -1
        ? (webSearch === true ? "\n\nGunakan hanya hasil pencarian web terlampir sebagai sumber eksternal. Jika kosong, jelaskan bahwa tidak ada hasil yang dapat diverifikasi. Cantumkan judul dan URL dari sumber yang benar-benar tersedia pada bagian Sumber. Jangan mengarang verifikasi." : "\n\nTidak ada alat browsing di endpoint ini. Jangan mengarang kompetitor atau angka pasar; tandai asumsi dan hal yang perlu diverifikasi.")
        : "\n\n" + buildProjectContext({
            stage: stageIndex,
            summaries,
            appName: typeof projectName === "string" ? projectName.slice(0, 120) : "",
            marketNotes: typeof marketNotes === "string" ? marketNotes.slice(0, 2_000) : "",
            maxChars: compactMode === true ? 1_700 : 7_000,
          }) +
          "\n\nPemeriksaan kualitas internal: pastikan setiap bagian spesifik, konsisten dengan tahap sebelumnya, punya contoh konkret dan ID yang stabil. " +
          "Jangan mengubah keputusan yang telah ditetapkan tanpa alasan; bedakan fakta dan asumsi.");

    let llmModel;
    if (config.sdkType === "anthropic") {
      const client = createAnthropic({ apiKey, baseURL: effectiveBaseURL });
      llmModel = client(modelName);
    } else if (config.sdkType === "gemini") {
      const client = createGoogleGenerativeAI({ apiKey, baseURL: effectiveBaseURL });
      llmModel = client(modelName);
    } else {
      const client = createOpenAI({ apiKey, baseURL: effectiveBaseURL });
      llmModel = client.chat(modelName);
    }

    const result = streamText({
      model: llmModel,
      system: systemPrompt,
      messages: [{ role: "user", content: prompt }],
    });

    // Forward text while preserving provider errors that occur mid-stream.
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        let receivedText = false;
        let failed = false;
        let hadReasoning = false;
        let finishReason: string | undefined;
        try {
          for await (const part of result.fullStream) {
            if (part.type === "text-delta") {
              if (part.text) {
                receivedText = true;
                controller.enqueue(encoder.encode(part.text));
              }
            } else if (part.type === "reasoning-delta") {
              hadReasoning = true;
            } else if (part.type === "finish-step") {
              finishReason = part.finishReason;
            } else if (part.type === "error") {
              failed = true;
              const diagnostic = diagnoseProviderError(part.error);
              console.warn("Generation provider failure", { provider, stageIndex, code: diagnostic.code });
              controller.enqueue(encoder.encode("\n" + STREAM_ERROR + diagnostic.message));
              break;
            }
          }
          if (!receivedText && !failed) {
            const diagnostic = diagnoseEmptyOutput(finishReason, hadReasoning);
            console.warn("Generation finished without text", { provider, stageIndex, finishReason, hadReasoning, code: diagnostic.code });
            controller.enqueue(encoder.encode("\n" + STREAM_ERROR + diagnostic.message));
          }
        } catch (error) {
          const diagnostic = diagnoseProviderError(error);
          console.warn("Generation stream failed", { provider, stageIndex, code: diagnostic.code });
          controller.enqueue(encoder.encode("\n" + STREAM_ERROR + diagnostic.message));
        } finally {
          controller.close();
        }
      },
    });

    return new Response(body, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-RateLimit-Remaining": String(remaining),
      },
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "Unknown error";
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}

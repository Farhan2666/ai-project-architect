import { streamText } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { getPipelineSystemPrompt } from "@/utils/pipeline";
import { rateLimit } from "@/lib/rate-limit";
import { getProviderConfig, type AIProvider } from "@/lib/provider-registry";
import { createDiagnosableTextStream, classifyProviderFailure } from "@/lib/provider-diagnostics";

// Endpoint khusus untuk Auto Generate All
// Menggunakan toTextStreamResponse() sehingga client bisa baca plain text
// (lebih simpel dari toUIMessageStreamResponse yang butuh parsing protokol khusus)
export async function POST(req: Request) {
  try {
    const apiKey = req.headers.get("x-api-key") || "";
    const provider = req.headers.get("x-provider") || "openai";
    const baseURL = req.headers.get("x-base-url") || undefined;
    const model = req.headers.get("x-model") || "gpt-4o";

    const { prompt, stage, previousStageSummaries } = await req.json();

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
    const systemPrompt = getPipelineSystemPrompt(stageIndex, true, previousStageSummaries);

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
      maxRetries: 0,
      onError({ error }) {
        const diagnostic = classifyProviderFailure(error);
        console.warn("Generation request failed", { provider, model: modelName, stage: stageIndex, issue: diagnostic.code });
      },
    });

    // AI SDK toTextStreamResponse() discards provider error events. Use the
    // full stream so HTTP-200 failures are visible to the browser.
    return new Response(
      createDiagnosableTextStream(result.fullStream),
      {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "X-RateLimit-Remaining": String(remaining),
        },
      },
    );
  } catch (e: unknown) {
    const diagnostic = classifyProviderFailure(e);
    console.warn("Generation handler failed", { issue: diagnostic.code });
    return new Response(JSON.stringify({ error: diagnostic.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}

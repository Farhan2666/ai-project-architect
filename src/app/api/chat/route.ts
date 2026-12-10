import { streamText } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { getPipelineSystemPrompt } from "@/utils/pipeline";
import { rateLimit } from "@/lib/rate-limit";
import { getProviderConfig, type AIProvider } from "@/lib/provider-registry";
import { classifyProviderFailure } from "@/lib/provider-diagnostics";

type ClientMessage = { role?: string; content?: string; parts?: Array<{ type?: string; text?: string }> };

export async function POST(req: Request) {
  try {
    const apiKey = req.headers.get("x-api-key") || "";
    const provider = req.headers.get("x-provider") || "openai";
    const baseURL = req.headers.get("x-base-url") || undefined;
    const model = req.headers.get("x-model") || "gpt-4o";

    const { messages, stage, previousStageSummaries } = await req.json();

    if (!Array.isArray(messages) || messages.length > 150) {
      return Response.json({ error: "Riwayat pesan tidak valid atau terlalu panjang." }, { status: 400 });
    }
    if (stage !== undefined && (!Number.isInteger(stage) || stage < 0 || stage > 5)) {
      return Response.json({ error: "Stage tidak valid." }, { status: 400 });
    }

    // Never accept a client-supplied system role.
    const coreMessages = (messages as ClientMessage[])
      .filter((message) => message && (message.role === "user" || message.role === "assistant"))
      .map((message) => ({
        role: message.role as "user" | "assistant",
        content: message.parts?.filter((part) => part.type === "text")
          .map((part) => part.text ?? "").join("") ?? message.content ?? "",
      }));
    if (coreMessages.some((message) => message.content.length > 50_000)) {
      return Response.json({ error: "Pesan terlalu panjang." }, { status: 400 });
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
      return new Response(JSON.stringify({ error: "Too many requests. Silakan tunggu." }), {
        status: 429,
        headers: { "Content-Type": "application/json", "X-RateLimit-Remaining": "0" },
      });
    }

    const config = getProviderConfig(provider as AIProvider);
    const effectiveBaseURL = baseURL || config.baseURL || undefined;
    const modelName = model || config.defaultModel;
    const lastUserMsg = coreMessages.filter((m: { role: string }) => m.role === "user").pop()?.content ?? "";
    const isMagicMode = lastUserMsg.startsWith("[MODE MAGIC]");

    // BUG FIX: gunakan stage dari client (bukan hardcode 0)
    const activeStage = typeof stage === "number" ? stage : 0;
    const systemPrompt = getPipelineSystemPrompt(activeStage, isMagicMode, previousStageSummaries);

    // Inject context dari stage sebelumnya saat di stage 5 (Task Breakdown)
    let fullSystem = systemPrompt;
    if (activeStage === 5 && previousStageSummaries && Object.keys(previousStageSummaries).length > 0) {
      const stageNames: Record<string, string> = {
        brand: "Brand & Identity",
        prd: "PRD (Product Requirements)",
        srs: "SRS (System Requirements)",
        sdd: "SDD (System Design)",
        ux: "UI/UX Flow",
      };
      const contextLines = Object.entries(previousStageSummaries as Record<string, string>)
        .filter(([, summary]) => summary?.trim())
        .map(([key, summary]) => `### ${stageNames[key] || key}\n${summary}`)
        .join("\n\n");

      if (contextLines) {
        fullSystem +=
          `\n\n---\n## KONTEKS DARI STAGE SEBELUMNYA\n` +
          `Gunakan ringkasan berikut sebagai referensi untuk membuat task breakdown yang akurat:\n\n${contextLines}`;
      }
    }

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
      system: fullSystem,
      messages: coreMessages,
      maxRetries: 0,
      onError({ error }) {
        const diagnostic = classifyProviderFailure(error);
        console.warn("Chat provider failure", { provider, model: modelName, issue: diagnostic.code });
      },
    });

    // Without onError, the AI SDK hides the reason behind "An error occurred".
    const response = result.toUIMessageStreamResponse({
      onError: (error) => classifyProviderFailure(error).message,
    });
    const headers = new Headers(response.headers);
    headers.set("X-RateLimit-Remaining", String(remaining));

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch (e: unknown) {
    const diagnostic = classifyProviderFailure(e);
    console.warn("Chat request failed", { issue: diagnostic.code });
    return new Response(JSON.stringify({ error: diagnostic.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}

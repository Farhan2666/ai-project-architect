import { streamText } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { getPipelineSystemPrompt } from "@/utils/pipeline";
import { buildProjectContext, getSafeSummaries, trimChatHistory } from "@/lib/context-engine";
import { rateLimit } from "@/lib/rate-limit";
import { getProviderConfig, type AIProvider } from "@/lib/provider-registry";
import { searchWeb, buildWebEvidence, WebSearchError } from "@/lib/web-research";

type ClientMessage = { role?: string; content?: string; parts?: Array<{ type?: string; text?: string }> };

export async function POST(req: Request) {
  try {
    const apiKey = req.headers.get("x-api-key") || "";
    const provider = req.headers.get("x-provider") || "openai";
    const baseURL = req.headers.get("x-base-url") || undefined;
    const model = req.headers.get("x-model") || "gpt-4o";

    const { messages, stage, previousStageSummaries, projectName, webSearch } = await req.json();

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
    const summaries = getSafeSummaries(previousStageSummaries);
    const systemPrompt = getPipelineSystemPrompt(activeStage, isMagicMode, summaries);

    const projectContext = buildProjectContext({
      stage: activeStage,
      appName: typeof projectName === "string" ? projectName.slice(0, 120) : "",
      summaries,
      maxChars: 7_000,
    });
    let evidence = "";
    if (webSearch === true) {
      const query = isMagicMode
        ? (lastUserMsg.match(/Ide kasarku:\s*"([^"]+)"/)?.[1] || lastUserMsg)
        : lastUserMsg;
      try {
        evidence = buildWebEvidence(query, await searchWeb(query));
      } catch (error) {
        if (error instanceof WebSearchError) {
          return Response.json({ error: error.message }, { status: error.status });
        }
        throw error;
      }
    }
    const fullSystem = systemPrompt + "\n\n" + projectContext +
      (webSearch === true ? "\n\n" + evidence : "") +
      "\n\nKONTROL KUALITAS: Bedakan keputusan pengguna, asumsi, dan rekomendasi. " +
      "Gunakan terminologi dan ID fitur konsisten. Jangan menebak data atau mengklaim browsing tanpa sumber. " +
      "Jika informasi kurang, tanyakan satu pertanyaan paling penting.";
    const boundedHistory = trimChatHistory(coreMessages, 15_000, 18);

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
      messages: boundedHistory,
    });

    const response = result.toUIMessageStreamResponse();
    const headers = new Headers(response.headers);
    headers.set("X-RateLimit-Remaining", String(remaining));

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "Unknown error";
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}

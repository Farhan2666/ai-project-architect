import { generateText } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { getProviderConfig, type AIProvider } from "@/lib/provider-registry";
import { diagnoseProviderError, diagnoseEmptyOutput } from "@/lib/generation-resilience";
import { rateLimit } from "@/lib/rate-limit";

export const maxDuration = 30;

/**
 * Opt-in, low-cost provider check, independent of Auto Generate and Brave Search.
 * Only sends a short synthetic prompt; it never transmits private project content.
 */
export async function POST(req: Request) {
  try {
    const apiKey = req.headers.get("x-api-key") || "";
    const provider = (req.headers.get("x-provider") || "openai") as AIProvider;
    const model = (req.headers.get("x-model") || "").trim();
    const baseURL = req.headers.get("x-base-url") || "";
    if (!apiKey) return Response.json({ ok: false, message: "API Key belum terbuka. Buka menu API Key dahulu." }, { status: 400 });
    if (!model) return Response.json({ ok: false, message: "Pilih model AI terlebih dahulu." }, { status: 400 });

    const ip = req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "unknown";
    const limit = await rateLimit(ip, apiKey.slice(0, 8));
    if (!limit.allowed) return Response.json({ ok: false, message: "Terlalu banyak percobaan. Coba lagi setelah batas pulih." }, { status: 429 });

    const config = getProviderConfig(provider);
    const url = baseURL || config.baseURL || undefined;
    const chosen = config.sdkType === "anthropic"
      ? createAnthropic({ apiKey, baseURL: url })(model)
      : config.sdkType === "gemini"
        ? createGoogleGenerativeAI({ apiKey, baseURL: url })(model)
        : createOpenAI({ apiKey, baseURL: url }).chat(model);

    const response = await generateText({
      model: chosen,
      prompt: "Balas dengan satu kata: SIAP",
      maxOutputTokens: 80,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(20_000),
    });
    if (!response.text.trim()) {
      const reason = diagnoseEmptyOutput(response.finishReason, Boolean(response.reasoningText));
      return Response.json({ ok: false, code: reason.code, message: reason.message }, { status: 200, headers: { "Cache-Control": "no-store" } });
    }
    return Response.json({
      ok: true,
      message: "Model berhasil terhubung dan menghasilkan teks. Generasi dokumen panjang tetap bergantung pada kuota serta batas token model.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const diagnostic = diagnoseProviderError(error);
    console.warn("Provider connectivity check failed", { code: diagnostic.code });
    return Response.json({
      ok: false,
      code: diagnostic.code,
      message: diagnostic.message,
    }, { status: 200, headers: { "Cache-Control": "no-store" } });
  }
}

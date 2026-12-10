/**
 * Narrow, safe diagnostics for BYOK provider failures.
 * Never return raw provider errors to the browser: they may contain secrets,
 * request bodies, account IDs, or URLs with credentials.
 */
export type ProviderIssue =
  | "rate-limit" | "invalid-key" | "model-unavailable"
  | "context-exceeded" | "timeout" | "provider-unavailable" | "unknown";

export interface ProviderDiagnostic {
  code: ProviderIssue;
  message: string;
}

export const STREAM_ERROR_MARKER = "[[APA_GENERATION_ERROR]]";

export function classifyProviderFailure(error: unknown): ProviderDiagnostic {
  const record = error && typeof error === "object"
    ? error as { status?: unknown; statusCode?: unknown; message?: unknown; responseBody?: unknown; cause?: unknown }
    : {};
  const status = Number(record.statusCode ?? record.status);
  const description = [
    record.message, record.responseBody,
    record.cause && typeof record.cause === "object"
      ? (record.cause as { message?: unknown }).message : "",
    error instanceof Error ? error.message : "",
  ].filter((value): value is string => typeof value === "string").join(" ").toLowerCase();

  if (status === 429 || /rate.?limit|quota|resource.exhausted|insufficient.credit|billing|insufficient.balance|too many requests/.test(description))
    return { code: "rate-limit", message: "Kuota atau batas permintaan provider AI tercapai. Periksa saldo atau limit model, lalu coba lagi." };
  if (status === 401 || status === 403 || /invalid.api.key|unauthoriz|authenticat|permission.denied|incorrect.api.key/.test(description))
    return { code: "invalid-key", message: "API Key ditolak atau tidak memiliki izin memakai model yang dipilih. Periksa provider dan API Key." };
  if (status === 404 || /model.not.found|model does not exist|unknown model|no endpoints found|model is not available|unsupported.model/.test(description))
    return { code: "model-unavailable", message: "Model tidak tersedia pada provider ini. Periksa nama model di pengaturan API Key." };
  if (status === 413 || /context.length|context.window|maximum.context|too many tokens|prompt is too long|token.limit|input.tokens/.test(description))
    return { code: "context-exceeded", message: "Batas konteks model terlampaui. Gunakan ide lebih singkat atau model dengan konteks lebih besar." };
  if (status === 408 || status === 504 || /timed.out|timeout|aborted|econnreset|socket hang up|connection closed/.test(description))
    return { code: "timeout", message: "Provider AI tidak merespons sebelum koneksi terputus. Periksa koneksi atau coba lagi." };
  if (status >= 500 || /overloaded|temporarily.unavailable|service unavailable/.test(description))
    return { code: "provider-unavailable", message: "Layanan model AI sedang bermasalah. Coba lagi atau pilih model lain." };
  return { code: "unknown", message: "Provider AI gagal merespons. Periksa kuota, nama model, dan API Key sebelum mencoba lagi." };
}

export function describeEmptyGeneration(finishReason: string, hadReasoning: boolean): string {
  if (finishReason === "length")
    return "Batas token output model habis sebelum dokumen terbentuk. Coba model dengan batas output lebih besar.";
  if (finishReason === "content-filter")
    return "Provider menolak menampilkan hasil karena kebijakan konten.";
  if (hadReasoning)
    return "Model menghasilkan penalaran tetapi tidak mengirim teks jawaban. Pilih model yang bisa menghasilkan teks biasa atau ubah pengaturannya.";
  return "Model menyelesaikan permintaan tanpa teks. Pastikan model mendukung chat dan memiliki kuota output.";
}

interface TextStreamPart {
  type: string;
  text?: string;
  error?: unknown;
  finishReason?: string;
}

/**
 * Adapt the AI SDK fullStream into a plain-text stream. Unlike toTextStreamResponse,
 * this preserves a safe error marker when the provider fails after HTTP 200.
 */
export function createDiagnosableTextStream(
  parts: AsyncIterable<TextStreamPart>,
  onFailure?: (code: ProviderIssue | "empty") => void,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let wroteText = false;
      let failed = false;
      let hadReasoning = false;
      let finishReason = "";
      const fail = (message: string, code: ProviderIssue | "empty") => {
        failed = true;
        onFailure?.(code);
        controller.enqueue(encoder.encode("\n" + STREAM_ERROR_MARKER + message));
      };
      try {
        for await (const part of parts) {
          if (part.type === "text-delta" && part.text) {
            wroteText = true;
            controller.enqueue(encoder.encode(part.text));
          } else if (part.type === "reasoning-delta" || part.type === "reasoning-start") {
            hadReasoning = true;
          } else if (part.type === "finish-step" || part.type === "finish") {
            finishReason = part.finishReason || finishReason;
          } else if (part.type === "error") {
            const diagnostic = classifyProviderFailure(part.error);
            fail(diagnostic.message, diagnostic.code);
            break;
          }
        }
        if (!wroteText && !failed)
          fail(describeEmptyGeneration(finishReason, hadReasoning), "empty");
      } catch (error) {
        if (!failed) {
          const diagnostic = classifyProviderFailure(error);
          fail(diagnostic.message, diagnostic.code);
        }
      } finally {
        controller.close();
      }
    },
  });
}

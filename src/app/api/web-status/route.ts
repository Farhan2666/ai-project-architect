import { isWebSearchConfigured } from "@/lib/web-research";

export const dynamic = "force-dynamic";

/** Public capability flag only: never expose search credentials. */
export async function GET() {
  return Response.json(
    { available: isWebSearchConfigured() },
    { headers: { "Cache-Control": "private, no-store, max-age=0" } },
  );
}

// Same-origin Solana RPC proxy. The browser sends JSON-RPC to /api/rpc and this forwards it to the
// RPC in SOLANA_RPC_UPSTREAM, a server-only variable, so a provider API key never ships in client code.
const MAX_BODY = 256 * 1024; // a signed transaction is under 2 KB, so this only stops abuse
const MAX_BATCH = 25;

export async function POST(req: Request) {
  const upstream = process.env.SOLANA_RPC_UPSTREAM;
  if (!upstream) return Response.json({ error: "RPC proxy is not configured" }, { status: 503 });
  const body = await req.text();
  if (body.length > MAX_BODY) return Response.json({ error: "Request too large" }, { status: 413 });
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return Response.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (Array.isArray(parsed) && parsed.length > MAX_BATCH) return Response.json({ error: "Batch too large" }, { status: 413 });
  try {
    const res = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body, cache: "no-store" });
    return new Response(res.body, {
      status: res.status,
      headers: { "content-type": res.headers.get("content-type") ?? "application/json", "cache-control": "no-store" },
    });
  } catch {
    return Response.json({ error: "Upstream RPC unreachable" }, { status: 502 });
  }
}

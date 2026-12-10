// Outbound HTTP kill switch for BACKEND_MODE=disabled.
//
// The disabled API handler already has no path to Supabase, Anthropic or
// Resend. This is the second, independent guarantee: replace the global
// fetch — which every one of those integrations (including the Anthropic
// SDK) uses — with one that refuses every request. If a future change ever
// wires a call in by mistake, it fails loudly in the logs instead of
// quietly reaching a production service from a staging container.

export class OutboundBlockedError extends Error {}

//
// One narrow exception: `allowOrigins`. The private payment page brokers to
// its billing upstream (EcoDeMarq or the ops app, chosen by PAY_UPSTREAM; see
// worker/lib/pay.ts), which is a separate service with its own credentials,
// not one of the audit backends. When payments are configured, exactly that
// origin is allowed through; everything else is still refused.
export function blockOutboundFetch(onBlocked?: (url: string) => void, allowOrigins: string[] = []): () => void {
  const original = globalThis.fetch;
  const allowed = new Set(allowOrigins);
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    let host = '';
    try {
      const u = new URL(url);
      host = u.host;
      if (allowed.has(u.origin)) return original(input, init);
    } catch {
      // Unparseable; still blocked.
    }
    onBlocked?.(host);
    throw new OutboundBlockedError(`Outbound request blocked (backend disabled): ${host || 'invalid URL'}`);
  };
  return () => {
    globalThis.fetch = original;
  };
}

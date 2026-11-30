// Outbound HTTP kill switch for BACKEND_MODE=disabled.
//
// The disabled API handler already has no path to Supabase, Anthropic or
// Resend. This is the second, independent guarantee: replace the global
// fetch — which every one of those integrations (including the Anthropic
// SDK) uses — with one that refuses every request. If a future change ever
// wires a call in by mistake, it fails loudly in the logs instead of
// quietly reaching a production service from a staging container.

export class OutboundBlockedError extends Error {}

export function blockOutboundFetch(onBlocked?: (url: string) => void): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = async (input: string | URL | Request): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    let host = '';
    try {
      host = new URL(url).host;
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

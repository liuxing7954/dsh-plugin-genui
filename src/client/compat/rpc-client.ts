declare const __GENUI_MODULE_URL__: string | undefined;

const RPC_TIMEOUT_MS = 30_000;

export function apiUrl(p: string): string {
  try {
    const loc =
      typeof window !== "undefined" && window.location?.href
        ? window.location.href
        : "http://localhost/";
    const page = new URL(loc);
    const modSrc =
      typeof __GENUI_MODULE_URL__ !== "undefined" && __GENUI_MODULE_URL__
        ? __GENUI_MODULE_URL__
        : page.href;
    const moduleUrl = new URL(modSrc, page);

    let base: URL;
    const marker = moduleUrl.pathname.indexOf("/plugins/");
    if (moduleUrl.origin === page.origin && marker >= 0) {
      base = new URL(moduleUrl.pathname.slice(0, marker + 1), page);
    } else {
      const declared = typeof document !== "undefined" ? document.baseURI : undefined;
      const candidate = declared ? new URL(declared, page) : null;
      base = candidate && candidate.origin === page.origin ? candidate : page;
      base = new URL(base.href);
      if (!base.pathname.endsWith("/")) base.pathname += "/";
    }
    base.search = "";
    base.hash = "";
    if (!p.startsWith("/") || p.startsWith("//")) return p;
    return new URL(p.slice(1), base).toString();
  } catch {
    return p;
  }
}

export async function callGenUiRpc<TIn, TOut>(method: string, input: TIn): Promise<TOut> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
  try {
    const response = await fetch(apiUrl("/genui/api"), {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ method, input }),
      signal: controller.signal,
    });

    const text = await response.text().catch(() => "");
    let parsed: { ok?: boolean; data?: TOut; error?: string } | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as { ok?: boolean; data?: TOut; error?: string };
      } catch {
        parsed = null;
      }
    }

    if (!response.ok || !parsed || parsed.ok !== true) {
      const message =
        parsed?.error ||
        (text && text.length < 240 ? text : "") ||
        `RPC ${method} failed with HTTP ${response.status}`;
      throw new Error(message);
    }

    return parsed.data as TOut;
  } finally {
    clearTimeout(timer);
  }
}

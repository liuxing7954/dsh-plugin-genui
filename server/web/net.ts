// The plugin's one way onto the network: GET over https to public addresses
// only. Every hop of a redirect is checked again, and the address check runs
// inside the connection's own DNS lookup, so the address that was checked is
// the address connected to (no DNS-rebinding window). Bodies are capped and
// requests time out; failures are values with a short reason, never throws.
//
// Overseas sites (OSM, Wikimedia Commons, Photon) are often unreachable from
// mainland China without a proxy. When one is configured (environment, or the
// macOS system settings) the request is tunnelled with HTTP CONNECT; a proxy
// that cannot be reached falls back to the direct, address-checked path.
import { execFileSync } from "node:child_process";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import {
  request as httpRequest,
  type IncomingHttpHeaders,
  type RequestOptions as HttpRequestOptions,
} from "node:http";
import { Agent, request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { isPublicAddress } from "./address";

/** Names this plugin to every service, as their usage policies require. */
export const USER_AGENT = "bb-plugin-genui/0.1 (Generative UI plugin for bb; https://getbb.app)";

const MAX_REDIRECTS = 5;
/** A connection that goes quiet this long is dropped, whatever the overall deadline. */
const IDLE_MS = 6_000;
/** How long a macOS system proxy setting is trusted before scutil is asked again. */
const SYSTEM_PROXY_TTL_MS = 60_000;
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1"] as const;

export interface GetOptions {
  /** The Accept header. */
  readonly accept: string;
  readonly maxBytes: number;
  /** Deadline for the whole request, redirects included. */
  readonly timeoutMs: number;
  /** Extra request headers (conditional-request validators). */
  readonly headers?: Readonly<Record<string, string>>;
  /** Skip any configured proxy and connect directly (domestic services). */
  readonly directOnly?: boolean;
}

export type Fetched =
  | {
      readonly ok: true;
      /** 200, or 304 when validators were sent and still hold (empty body). */
      readonly status: 200 | 304;
      /** The final URL after redirects. */
      readonly url: string;
      readonly headers: IncomingHttpHeaders;
      readonly body: Buffer;
    }
  | { readonly ok: false; readonly error: string };

class Refused extends Error {}

/** Resolves like dns.lookup, but fails unless every address is public. */
const publicLookup = ((hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
  dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses: LookupAddress[]) => {
    if (error) {
      callback(error);
      return;
    }
    if (addresses.length === 0 || addresses.some((entry) => !isPublicAddress(entry.address))) {
      callback(new Refused(`${hostname} is not on the public internet`));
      return;
    }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
}) as unknown as LookupFunction;

const agent = new Agent({ keepAlive: true, maxSockets: 6, lookup: publicLookup });

/** Why `url` may not be fetched, or null when it may. */
export function refusal(url: URL): string | null {
  if (url.protocol !== "https:") return "only https links can be fetched";
  if (url.username !== "" || url.password !== "") return "links with credentials can't be fetched";
  if (url.port !== "") return "only the standard https port is allowed";
  const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  if (host === "") return "the link has no host";
  if (isIP(host) !== 0 && !isPublicAddress(host)) return `${host} is not on the public internet`;
  return null;
}

/** The proxy-related environment variables, in the order they are consulted. */
export interface ProxyEnv {
  readonly HTTPS_PROXY?: string;
  readonly https_proxy?: string;
  readonly ALL_PROXY?: string;
  readonly all_proxy?: string;
  readonly NO_PROXY?: string;
  readonly no_proxy?: string;
}

interface SystemProxy {
  readonly at: number;
  readonly value: URL | null;
}

let systemProxyCache: SystemProxy | null = null;

function bareHost(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function normalizeNoProxyEntry(entry: string): string {
  let value = entry.trim().toLowerCase();
  if (value === "") return "";
  if (value === "*") return "*";
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end > 0 ? value.slice(1, end) : "";
  }
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/\/.*$/, "");
  // One colon is host:port; several mean an IPv6 literal.
  if (value.split(":").length === 2) value = value.slice(0, value.indexOf(":"));
  return value.replace(/^\*\.?/, "").replace(/^\./, "");
}

function noProxyEntries(env: ProxyEnv): string[] {
  const raw = env.NO_PROXY ?? env.no_proxy ?? "";
  const entries = raw
    .split(",")
    .map(normalizeNoProxyEntry)
    .filter((entry) => entry !== "");
  return [...LOCAL_HOSTS, ...entries];
}

function bypassed(host: string, entries: readonly string[]): boolean {
  const name = bareHost(host).toLowerCase();
  if (name === "") return false;
  for (const entry of entries) {
    if (entry === "*") return true;
    if (name === entry) return true;
    if (name.endsWith(`.${entry}`)) return true;
  }
  return false;
}

function configuredProxy(env: ProxyEnv): string {
  for (const name of ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"] as const) {
    const value = env[name];
    if (value !== undefined && value.trim() !== "") return value.trim();
  }
  return "";
}

/** The macOS system HTTPS proxy, cached for a minute; null when there is none. */
function systemProxy(): URL | null {
  const now = Date.now();
  if (systemProxyCache !== null && now - systemProxyCache.at < SYSTEM_PROXY_TTL_MS) {
    return systemProxyCache.value;
  }
  let value: URL | null = null;
  try {
    const out = execFileSync("scutil", ["--proxy"], { timeout: 1_000, encoding: "utf8" });
    const enabled = /HTTPSEnable\s*:\s*1\b/.test(out);
    const host = /HTTPSProxy\s*:\s*(\S+)/.exec(out)?.[1];
    const port = /HTTPSPort\s*:\s*(\d+)/.exec(out)?.[1];
    if (enabled && host !== undefined && port !== undefined) {
      value = new URL(`http://${bareHost(host)}:${port}`);
    }
  } catch {
    value = null;
  }
  systemProxyCache = { at: now, value };
  return value;
}

/** The proxy to use for `targetHost`, or null to connect directly. */
export function resolveProxyUrl(
  targetHost: string,
  env: ProxyEnv = process.env,
  platform: string = process.platform,
): URL | null {
  if (targetHost === "" || bypassed(targetHost, noProxyEntries(env))) return null;
  const configured = configuredProxy(env);
  if (configured !== "") {
    try {
      const url = new URL(configured.includes("://") ? configured : `http://${configured}`);
      return url.protocol === "http:" || url.protocol === "https:" ? url : null;
    } catch {
      return null;
    }
  }
  if (platform === "darwin") return systemProxy();
  return null;
}

type Hop =
  | { readonly kind: "redirect"; readonly location: string | undefined }
  | { readonly kind: "done"; readonly status: 200 | 304; readonly headers: IncomingHttpHeaders; readonly body: Buffer }
  | { readonly kind: "failed"; readonly error: string }
  /** The tunnel to the proxy could not be opened; the caller may try directly. */
  | { readonly kind: "proxy-failed"; readonly error: string };

function failure(cause: unknown, deadline: AbortSignal): string {
  if (deadline.aborted) return "the request timed out";
  if (cause instanceof Refused) return cause.message;
  const code = typeof cause === "object" && cause !== null && "code" in cause ? String(cause.code) : "";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "the host could not be found";
  if (code === "ECONNREFUSED" || code === "ECONNRESET" || code === "EHOSTUNREACH") return "the host could not be reached";
  if (code.startsWith("ERR_TLS") || code.includes("CERT")) return "the host's certificate was not accepted";
  return cause instanceof Error ? cause.message : String(cause);
}

/** Undoes a Content-Encoding a server applied despite `Accept-Encoding: identity`, within the size cap. */
function decode(body: Buffer, encoding: string | undefined, maxBytes: number): Buffer {
  const options = { maxOutputLength: maxBytes };
  switch ((encoding ?? "identity").trim().toLowerCase()) {
    case "identity":
    case "":
      return body;
    case "gzip":
    case "x-gzip":
      return gunzipSync(body, options);
    case "deflate":
      return inflateSync(body, options);
    case "br":
      return brotliDecompressSync(body, options);
    default:
      throw new Error(`unsupported content encoding ${encoding}`);
  }
}

/** One GET with the shared response rules, over whatever connection `extra` sets up. */
function perform(url: URL, extra: HttpRequestOptions, options: GetOptions, deadline: AbortSignal): Promise<Hop> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (result: Hop) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };
    const req = httpsRequest(
      url.href,
      {
        method: "GET",
        signal: deadline,
        timeout: IDLE_MS,
        ...extra,
        headers: {
          "user-agent": USER_AGENT,
          accept: options.accept,
          "accept-encoding": "identity",
          ...options.headers,
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && status !== 304) {
          res.resume();
          settle({ kind: "redirect", location: res.headers.location });
          return;
        }
        if (status !== 200 && status !== 304) {
          res.resume();
          settle({ kind: "failed", error: `the server answered ${status}` });
          return;
        }
        const declared = Number(res.headers["content-length"]);
        const tooLarge = `the response is over the ${Math.round(options.maxBytes / 1024 / 1024)} MB limit`;
        if (Number.isFinite(declared) && declared > options.maxBytes) {
          res.destroy();
          settle({ kind: "failed", error: tooLarge });
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > options.maxBytes) {
            res.destroy();
            settle({ kind: "failed", error: tooLarge });
          } else {
            chunks.push(chunk);
          }
        });
        res.on("end", () => {
          try {
            const body = decode(Buffer.concat(chunks), res.headers["content-encoding"], options.maxBytes);
            settle({ kind: "done", status: status === 304 ? 304 : 200, headers: res.headers, body });
          } catch (cause) {
            settle({ kind: "failed", error: failure(cause, deadline) });
          }
        });
        res.on("error", (cause) => settle({ kind: "failed", error: failure(cause, deadline) }));
        res.on("close", () => settle({ kind: "failed", error: "the connection closed early" }));
      },
    );
    req.on("timeout", () => req.destroy(new Error("the host stopped responding")));
    req.on("error", (cause) => settle({ kind: "failed", error: failure(cause, deadline) }));
    req.end();
  });
}

/** Opens CONNECT host:443 through `proxy`, then TLS over that tunnel. */
function openTunnel(proxy: URL, host: string, deadline: AbortSignal): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const secure = proxy.protocol === "https:";
    const port = proxy.port === "" ? (secure ? 443 : 80) : Number(proxy.port);
    const authority = `${host}:443`;
    const headers: Record<string, string> = { host: authority };
    if (proxy.username !== "" || proxy.password !== "") {
      const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
      headers["proxy-authorization"] = `Basic ${Buffer.from(credentials).toString("base64")}`;
    }
    let settled = false;
    const fail = (cause: unknown) => {
      if (settled) return;
      settled = true;
      reject(cause instanceof Error ? cause : new Error(String(cause)));
    };
    const requestOptions: HttpRequestOptions = {
      host: bareHost(proxy.hostname),
      port,
      method: "CONNECT",
      path: authority,
      headers,
      signal: deadline,
      timeout: IDLE_MS,
      ...(secure ? { servername: bareHost(proxy.hostname) } : {}),
    };
    const req = (secure ? httpsRequest : httpRequest)(requestOptions);
    req.on("connect", (res, socket: TLSSocket, head: Buffer) => {
      const status = res.statusCode ?? 0;
      if (status !== 200) {
        socket.destroy();
        fail(new Error(`the proxy answered CONNECT with ${status}`));
        return;
      }
      if (head.length > 0) socket.unshift(head);
      const tls = tlsConnect({ socket, servername: host, ALPNProtocols: ["http/1.1"] });
      tls.setTimeout(IDLE_MS, () => tls.destroy(new Error("the host stopped responding")));
      tls.once("secureConnect", () => {
        if (settled) {
          tls.destroy();
          return;
        }
        settled = true;
        resolve(tls);
      });
      tls.once("error", fail);
    });
    req.on("timeout", () => req.destroy(new Error("the proxy stopped responding")));
    req.on("error", fail);
    req.end();
  });
}

async function proxiedHop(url: URL, proxy: URL, options: GetOptions, deadline: AbortSignal): Promise<Hop> {
  const host = bareHost(url.hostname);
  let socket: TLSSocket;
  try {
    socket = await openTunnel(proxy, host, deadline);
  } catch (cause) {
    return { kind: "proxy-failed", error: failure(cause, deadline) };
  }
  if (deadline.aborted) {
    socket.destroy();
    return { kind: "failed", error: "the request timed out" };
  }
  // `perform` runs over the established TLS socket; the agent is only a
  // transport shim whose createConnection hands that socket back.
  const tunnel = new Agent({ keepAlive: false });
  (tunnel as unknown as { createConnection: () => TLSSocket }).createConnection = () => socket;
  socket.once("close", () => tunnel.destroy());
  return perform(url, { agent: tunnel }, options, deadline);
}

function hop(url: URL, options: GetOptions, deadline: AbortSignal): Promise<Hop> {
  const proxy = options.directOnly === true ? null : resolveProxyUrl(url.hostname);
  if (proxy === null) {
    return perform(url, { agent, lookup: publicLookup }, options, deadline);
  }
  return proxiedHop(url, proxy, options, deadline).then((result) => {
    if (result.kind !== "proxy-failed" || deadline.aborted) return result;
    // A proxy that failed before any request left it must not disable the
    // plugin on machines where the direct route works.
    return perform(url, { agent, lookup: publicLookup }, options, deadline);
  });
}

/** GETs `input` under the rules above. */
export async function safeGet(input: string, options: GetOptions): Promise<Fetched> {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, error: "the link is not a valid URL" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  const deadline = controller.signal;
  try {
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      const refused = refusal(url);
      if (refused !== null) return { ok: false, error: refused };
      const result = await hop(url, options, deadline);
      if (result.kind === "failed" || result.kind === "proxy-failed") return { ok: false, error: result.error };
      if (result.kind === "done") {
        return { ok: true, status: result.status, url: url.href, headers: result.headers, body: result.body };
      }
      if (result.location === undefined) return { ok: false, error: "a redirect had no destination" };
      try {
        url = new URL(result.location, url);
      } catch {
        return { ok: false, error: "a redirect pointed at an invalid URL" };
      }
    }
    return { ok: false, error: "too many redirects" };
  } finally {
    clearTimeout(timer);
  }
}

import dns from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import { config } from '../config';

// Faixas que uma tool http jamais deve alcançar (loopback, rede interna, link-local/metadata de nuvem, etc.).
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, prefix, 'ipv4');
blocked.addAddress('::', 'ipv6');
blocked.addAddress('::1', 'ipv6');
blocked.addSubnet('fc00::', 7, 'ipv6');
blocked.addSubnet('fe80::', 10, 'ipv6');
blocked.addSubnet('ff00::', 8, 'ipv6');

export function isBlockedIp(address: string): boolean {
  const kind = isIP(address);
  if (kind === 0) return true;
  if (kind === 6) {
    // IPv4 mapeado em IPv6 (::ffff:10.0.0.1): valida o IPv4 embutido.
    const mapped = address.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return blocked.check(mapped[1], 'ipv4');
    return blocked.check(address, 'ipv6');
  }
  return blocked.check(address, 'ipv4');
}

export function hostAllowed(hostname: string, allowedHosts: string[]): boolean {
  const host = hostname.toLowerCase();
  return allowedHosts.some((raw) => {
    const pattern = raw.toLowerCase().trim();
    if (pattern.startsWith('*.')) return host.endsWith(pattern.slice(1)) && host.length > pattern.length - 1;
    return host === pattern;
  });
}

/** Verificação prévia (best effort) para clientes que não passam pelo nosso `safeFetch`, como o transporte MCP. */
export async function assertPublicUrl(rawUrl: string): Promise<void> {
  if (config.HTTP_TOOL_ALLOW_PRIVATE) return;
  const url = new URL(rawUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('apenas URLs http/https são permitidas');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host }] : await dns.promises.lookup(host, { all: true });
  if (addresses.some((a) => isBlockedIp(a.address))) throw new Error(`destino bloqueado (IP privado/reservado): ${host}`);
}

// Valida o IP no momento da conexão (fecha a janela de DNS rebinding entre a checagem e o connect).
const agent = new Agent({
  connect: {
    lookup(hostname: string, options: dns.LookupOptions, callback: (...args: any[]) => void) {
      dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
        if (err) return callback(err);
        const list = addresses as dns.LookupAddress[];
        if (!config.HTTP_TOOL_ALLOW_PRIVATE) {
          const bad = list.find((a) => isBlockedIp(a.address));
          if (bad) return callback(new Error(`destino bloqueado (IP privado/reservado): ${hostname}`));
        }
        if (options.all) return callback(null, list);
        return callback(null, list[0].address, list[0].family);
      });
    },
  },
});

/** O undici reporta quase tudo como "fetch failed"; o motivo real (DNS, conexão recusada, bloqueio) está em `cause`. */
export function unwrapFetchError(err: unknown): Error {
  if (!(err instanceof Error)) return new Error(String(err));
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return err;
  const cause = err.cause as (Error & { code?: string }) | undefined;
  if (cause?.message) return new Error(cause.code && !cause.message.includes(cause.code) ? `${cause.message} (${cause.code})` : cause.message);
  return err;
}

export interface SafeFetchInit {
  method: string;
  headers?: Record<string, string>;
  body?: string;
  allowedHosts: string[];
  timeoutMs: number;
  signal?: AbortSignal;
  maxBytes?: number;
}

export interface SafeFetchResult {
  status: number;
  contentType: string | null;
  body: string;
  truncated: boolean;
}

export async function safeFetch(rawUrl: string, init: SafeFetchInit): Promise<SafeFetchResult> {
  const maxBytes = init.maxBytes ?? 1_000_000;
  let url = new URL(rawUrl);
  let method = init.method;
  let body = init.body;

  for (let hop = 0; hop <= 3; hop += 1) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('apenas URLs http/https são permitidas');
    if (url.username || url.password) throw new Error('URL com credenciais embutidas não é permitida');
    if (!hostAllowed(url.hostname, init.allowedHosts)) throw new Error(`host "${url.hostname}" não está em allowed_hosts`);
    const bare = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(bare) && !config.HTTP_TOOL_ALLOW_PRIVATE && isBlockedIp(bare)) throw new Error('destino bloqueado (IP privado/reservado)');

    const signal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(init.timeoutMs)]) : AbortSignal.timeout(init.timeoutMs);
    let res;
    try {
      res = await undiciFetch(url, { method, headers: init.headers, body, redirect: 'manual', dispatcher: agent, signal });
    } catch (err) {
      throw unwrapFetchError(err);
    }

    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location')!, url);
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method !== 'GET' && method !== 'HEAD')) { method = 'GET'; body = undefined; }
      await res.body?.cancel();
      continue;
    }

    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    if (res.body) {
      for await (const chunk of res.body) {
        const buf = Buffer.from(chunk as Uint8Array);
        if (size + buf.length > maxBytes) { chunks.push(buf.subarray(0, maxBytes - size)); truncated = true; await res.body.cancel(); break; }
        chunks.push(buf);
        size += buf.length;
      }
    }
    return { status: res.status, contentType: res.headers.get('content-type'), body: Buffer.concat(chunks).toString('utf8'), truncated };
  }
  throw new Error('redirecionamentos demais');
}

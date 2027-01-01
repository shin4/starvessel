// Local preview only. The daemon checks both the saved URL and the request independently.
export function inspectEndpoint(raw: string) {
  const baseUrl = raw.trim();
  const authority = /^https?:\/\/([^/]+)/i.exec(baseUrl)?.[1];
  if (!authority || /[\s\p{Cc}\\@?#]/u.test(baseUrl) || authority.endsWith(':')) return null;
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  const name = url.hostname;
  if (url.port === '0') return null;
  // Don't silently expand abbreviated IPv4 addresses, encoded names or non-ASCII hosts.
  if (!name.startsWith('[') && (name !== authority.split(':')[0].toLowerCase()
    || !name.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(part)))) return null;
  const [a, b] = name.split('.').map(Number);
  const v4 = /^\d+\.\d+\.\d+\.\d+$/.test(name);
  const local = name === 'localhost' || name === '[::1]' || (v4 && a === 127);
  const privateIp = /^\[f[cd][0-9a-f]{2}:/.test(name)
    || (v4 && (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)));
  const mode = url.protocol === 'https:' ? 'https' : local ? 'local' : privateIp ? 'lan' : 'blocked';
  // An explicit port keeps a key saved for HTTPS from following a change to HTTP's default port.
  const binding = url.port ? url.host : `${name}:${url.protocol === 'https:' ? 443 : 80}`;
  return { baseUrl, host: url.host, binding, mode };
}

export function getAppUrl(): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '');
  if (configured) return configured;
  if (typeof window !== 'undefined') return window.location.origin;
  return '';
}

export function getPublicAppUrl(fallbackOrigin?: string): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '');
  if (configured) return configured;
  if (fallbackOrigin) return fallbackOrigin.replace(/\/$/, '');
  return '';
}

const TRUSTED_HOST_PATTERNS = [
  /^localhost(:\d+)?$/i,
  /^127\.0\.0\.1(:\d+)?$/,
  /^[a-z0-9-]+\.up\.railway\.app$/i,
];

function isTrustedHost(host: string): boolean {
  return TRUSTED_HOST_PATTERNS.some((pattern) => pattern.test(host));
}

/**
 * Origen para construir enlaces de correo (verificación / recuperación).
 * Prioriza NEXT_PUBLIC_APP_URL; solo acepta x-forwarded-host si pertenece a un host de confianza.
 */
export function getSafeRequestOrigin(request: Request): string | undefined {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '');
  if (configured) return configured;

  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  if (forwardedHost && isTrustedHost(forwardedHost)) {
    const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
    const safeProto = proto === 'http' || proto === 'https' ? proto : 'https';
    return `${safeProto}://${forwardedHost}`;
  }

  try {
    const url = new URL(request.url);
    if (isTrustedHost(url.host)) return url.origin;
  } catch {
    // ignorar
  }
  return undefined;
}

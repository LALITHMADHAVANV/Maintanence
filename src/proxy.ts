import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import {
  checkRateLimit,
  rateLimitHeaders,
  resolveRateLimitPolicy,
} from '@/lib/infra/rateLimiter';

const ALLOWED_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';

function getClientIp(request: NextRequest): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return (
    request.headers.get('x-real-ip')?.trim() ||
    request.headers.get('cf-connecting-ip')?.trim() ||
    'unknown-client'
  );
}

function applyGatewayHeaders(
  headers: Headers,
  requestId: string,
  extraHeaders?: Record<string, string>
): void {
  headers.set('X-Request-Id', requestId);
  headers.set('X-Gateway-Layer', 'maintenance-api-gateway');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'SAMEORIGIN');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      headers.set(key, value);
    }
  }
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const requestId = request.headers.get('x-request-id') || crypto.randomUUID();
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-request-id', requestId);
  requestHeaders.set('x-forwarded-proto', request.nextUrl.protocol.replace(':', '') || 'https');

  // 1. Reverse Proxy: rewrite /api/gateway/* -> /api/* and /:company/api/* -> /api/*
  let effectivePath = pathname;
  let rewriteUrl: URL | null = null;

  if (pathname.startsWith('/api/gateway/')) {
    effectivePath = `/api/${pathname.slice('/api/gateway/'.length)}`;
    rewriteUrl = new URL(`${effectivePath}${search}`, request.url);
  } else {
    const tenantApiMatch = pathname.match(/^\/([^/]+)\/api\/(.*)$/);
    if (tenantApiMatch) {
      const companySlug = tenantApiMatch[1];
      effectivePath = `/api/${tenantApiMatch[2]}`;
      requestHeaders.set('x-company-slug', companySlug);
      rewriteUrl = new URL(`${effectivePath}${search}`, request.url);
    }
  }

  // 2. API Gateway: CORS preflight & Rate Limiting on /api/*
  let rateHeaders: Record<string, string> | undefined;
  if (effectivePath.startsWith('/api/')) {
    if (request.method === 'OPTIONS') {
      const preflight = new NextResponse(null, { status: 204 });
      applyGatewayHeaders(preflight.headers, requestId, {
        'Access-Control-Allow-Methods': ALLOWED_METHODS,
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-Company-Slug',
        'Access-Control-Max-Age': '86400',
      });
      return preflight;
    }

    const policy = resolveRateLimitPolicy(effectivePath);
    if (policy) {
      const clientIp = getClientIp(request);
      const result = checkRateLimit(clientIp, policy);
      rateHeaders = rateLimitHeaders(result);
      if (!result.allowed) {
        const limited = NextResponse.json(
          {
            error: 'Too many requests. Please slow down and try again shortly.',
            policy: result.policy,
            retryAfterSeconds: result.retryAfterSeconds,
          },
          { status: 429 }
        );
        applyGatewayHeaders(limited.headers, requestId, rateHeaders);
        return limited;
      }
    }
  }

  const response = rewriteUrl
    ? NextResponse.rewrite(rewriteUrl, { request: { headers: requestHeaders } })
    : NextResponse.next({ request: { headers: requestHeaders } });

  applyGatewayHeaders(response.headers, requestId, rateHeaders);
  return response;
}

export const config = {
  matcher: [
    '/api/:path*',
    '/:company/api/:path*',
  ],
};

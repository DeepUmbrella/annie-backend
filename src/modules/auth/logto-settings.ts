import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import type { Request } from 'express';

const callbackPath = '/api/v1/auth/callback';

function requiredValue(config: ConfigService, name: string): string {
  const value = config.get<string>(name)?.trim();
  if (!value) throw new Error(`${name} is required when Logto is enabled`);
  return value;
}

function validUrl(value: string, name: string, allowLocalHttp = false): URL {
  const url = new URL(value);
  const localHosts = ['localhost', '127.0.0.1', '[::1]'];
  const localHttp =
    allowLocalHttp &&
    url.protocol === 'http:' &&
    localHosts.includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !localHttp) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      `${name} requires an HTTPS URL with no credentials, search, or fragment`,
    );
  }
  return url;
}

export function getLogtoSettings(config: ConfigService) {
  if (config.get<string>('ANNIE_LOGTO_ENABLED') !== 'true') return null;

  const allowLocalHttp = config.get<string>('NODE_ENV') !== 'production';
  const issuer = validUrl(
    requiredValue(config, 'ANNIE_LOGTO_ISSUER'),
    'ANNIE_LOGTO_ISSUER',
  );
  const callback = validUrl(
    requiredValue(config, 'ANNIE_LOGTO_CALLBACK_URL'),
    'ANNIE_LOGTO_CALLBACK_URL',
    allowLocalHttp,
  );
  const frontend = validUrl(
    requiredValue(config, 'ANNIE_LOGTO_FRONTEND_ORIGIN'),
    'ANNIE_LOGTO_FRONTEND_ORIGIN',
    allowLocalHttp,
  );
  const cookieSecret = requiredValue(config, 'ANNIE_LOGTO_COOKIE_SECRET');
  if (
    callback.pathname !== callbackPath ||
    frontend.pathname !== '/' ||
    cookieSecret.length < 32
  ) {
    throw new Error(
      'Logto requires the documented callback path, frontend origin, and a cookie secret of at least 32 characters',
    );
  }

  const secure = callback.protocol === 'https:';
  const prefix = secure ? '__Host-' : '';
  return {
    issuer,
    callback,
    frontendOrigin: frontend.origin,
    appId: requiredValue(config, 'ANNIE_LOGTO_APP_ID'),
    appSecret: requiredValue(config, 'ANNIE_LOGTO_APP_SECRET'),
    cookieSecret,
    sessionCookie: `${prefix}annie_session`,
    transactionCookie: `${prefix}annie_oidc`,
    cookieOptions: {
      httpOnly: true,
      secure,
      sameSite: 'lax' as const,
      path: '/',
    },
  };
}

export function readCookie(request: Request, name: string): string | undefined {
  const prefix = `${name}=`;
  const cookie = request.headers.cookie
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  return cookie?.slice(prefix.length);
}

export function sessionTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function requireAnnieOrigin(
  request: Request,
  frontendOrigin: string,
): void {
  if (request.headers.origin !== frontendOrigin) {
    throw new ForbiddenException('请求来源无效');
  }
}

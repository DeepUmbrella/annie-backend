import { compare } from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import {
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import type { Configuration, UserInfoResponse } from 'openid-client';
import { matchesInitialOwner } from '../feedback/initial-owner';
import { PrismaService } from '../../common/database/prisma.service';
import {
  getCasdoorSettings,
  readCookie,
  requireAnnieOrigin,
  sessionTokenHash,
} from './casdoor-settings';

const transactionSeconds = 10 * 60;
const sessionMilliseconds = 7 * 24 * 60 * 60 * 1000;

type LoginTransaction = {
  state: string;
  nonce: string;
  verifier: string;
  returnUrl: string;
};

class AccountLinkRequired extends Error {}

@Injectable()
export class CasdoorAuthService {
  readonly settings: ReturnType<typeof getCasdoorSettings>;
  private readonly logger = new Logger(CasdoorAuthService.name);
  private clientConfiguration?: Promise<Configuration>;

  constructor(
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {
    this.settings = getCasdoorSettings(config);
  }

  async begin(
    response: Response,
    mode: 'login' | 'register',
    returnTo: unknown,
  ) {
    const settings = this.requireSettings();
    const client = await import('openid-client');
    const configuration = await this.getClientConfiguration();
    const transaction: LoginTransaction = {
      state: client.randomState(),
      nonce: client.randomNonce(),
      verifier: client.randomPKCECodeVerifier(),
      returnUrl: this.safeReturnUrl(returnTo, settings.frontendOrigin),
    };

    const authorization = client.buildAuthorizationUrl(configuration, {
      redirect_uri: settings.callback.href,
      response_type: 'code',
      scope: 'openid profile email',
      code_challenge: await client.calculatePKCECodeChallenge(
        transaction.verifier,
      ),
      code_challenge_method: 'S256',
      state: transaction.state,
      nonce: transaction.nonce,
    });
    if (mode === 'register') authorization.pathname = '/signup/oauth/authorize';

    const proof = this.jwt.sign(transaction, {
      secret: settings.cookieSecret,
      algorithm: 'HS256',
      audience: settings.appId,
      expiresIn: transactionSeconds,
    });
    response.cookie(settings.transactionCookie, proof, {
      ...settings.cookieOptions,
      maxAge: transactionSeconds * 1000,
    });
    response.redirect(authorization.href);
  }

  async complete(request: Request, response: Response) {
    const settings = this.requireSettings();
    const proof = readCookie(request, settings.transactionCookie);
    response.clearCookie(settings.transactionCookie, settings.cookieOptions);

    try {
      if (!proof) throw new Error('Missing login transaction');
      const transaction = this.jwt.verify<LoginTransaction>(proof, {
        secret: settings.cookieSecret,
        algorithms: ['HS256'],
        audience: settings.appId,
      });
      const callback = new URL(settings.callback);
      callback.search = new URL(request.originalUrl, settings.callback).search;

      const client = await import('openid-client');
      const configuration = await this.getClientConfiguration();
      const tokens = await client.authorizationCodeGrant(
        configuration,
        callback,
        {
          expectedState: transaction.state,
          expectedNonce: transaction.nonce,
          pkceCodeVerifier: transaction.verifier,
          idTokenExpected: true,
        },
      );
      const claims = tokens.claims();
      if (
        !claims?.sub ||
        claims.iss !== settings.issuer.origin ||
        claims.email_verified !== true
      ) {
        throw new Error('Verified Casdoor identity required');
      }

      const identity = {
        casdoorIssuer: claims.iss,
        casdoorSubject: claims.sub,
      };
      let profile: Promise<UserInfoResponse> | undefined;
      const loadProfile = () =>
        (profile ??= client.fetchUserInfo(
          configuration,
          tokens.access_token,
          claims.sub,
        ));
      const account =
        (await this.findAccount(identity)) ??
        (await this.createAccount(identity, loadProfile));
      const initialOwner = await matchesInitialOwner(
        this.config.get<string>('FEEDBACK_INITIAL_OWNER_EMAIL'),
        account.email,
        { email: claims.email, email_verified: claims.email_verified },
        loadProfile,
      );
      await this.startSession(request, response, account.id, initialOwner);
      response.redirect(transaction.returnUrl);
    } catch (error) {
      const code =
        error instanceof AccountLinkRequired
          ? 'account_link_required'
          : 'auth_failed';
      this.logger.warn(`Casdoor callback ended with ${code}`);
      response.redirect(
        new URL(`/login?error=${code}`, settings.frontendOrigin).href,
      );
    }
  }

  // Existing blog users can still sign in before their separate identity is linked.
  async loginUnlinked(
    request: Request,
    response: Response,
    email: string,
    password: string,
  ) {
    const settings = this.requireSettings();
    if (this.config.get<string>('ANNIE_LEGACY_BRIDGE') !== 'true')
      throw new NotFoundException();
    requireAnnieOrigin(request, settings.frontendOrigin);
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, casdoorIssuer: true, passwordHash: true },
    });
    if (
      !user?.passwordHash ||
      user.casdoorIssuer ||
      !(await compare(password, user.passwordHash))
    ) {
      throw new UnauthorizedException(
        '邮箱或密码错误，已关联账号请使用统一登录',
      );
    }
    await this.startSession(request, response, user.id);
    return { ok: true };
  }

  private async startSession(
    request: Request,
    response: Response,
    userId: string,
    initialOwner = false,
  ) {
    const settings = this.requireSettings();
    const sessionToken = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + sessionMilliseconds);
    const previousToken = readCookie(request, settings.sessionCookie);

    await this.prisma.$transaction([
      this.prisma.session.deleteMany({
        where: {
          OR: [
            { userId, expiresAt: { lte: new Date() } },
            ...(previousToken
              ? [{ token: sessionTokenHash(previousToken) }]
              : []),
          ],
        },
      }),
      this.prisma.session.create({
        data: {
          userId,
          token: sessionTokenHash(sessionToken),
          expiresAt,
        },
      }),
      // Insert only. A returning first owner must never undo a handoff.
      ...(initialOwner
        ? [
            this.prisma.feedbackOwner.createMany({
              data: [{ id: 1, userId }],
              skipDuplicates: true,
            }),
          ]
        : []),
    ]);
    response.cookie(settings.sessionCookie, sessionToken, {
      ...settings.cookieOptions,
      maxAge: sessionMilliseconds,
    });
  }

  async logout(request: Request, response: Response) {
    const settings = this.requireSettings();
    requireAnnieOrigin(request, settings.frontendOrigin);
    const token = readCookie(request, settings.sessionCookie);
    if (token)
      await this.prisma.session.deleteMany({
        where: { token: sessionTokenHash(token) },
      });
    response.clearCookie(settings.sessionCookie, settings.cookieOptions);

    const fallback = `${settings.frontendOrigin}/`;
    try {
      const client = await import('openid-client');
      const configuration = await this.getClientConfiguration();
      const endSession = client.buildEndSessionUrl(configuration, {
        client_id: settings.appId,
        post_logout_redirect_uri: fallback,
      });
      return { redirectUrl: endSession.href };
    } catch {
      this.logger.warn('Casdoor end-session URL is unavailable');
      return { redirectUrl: fallback };
    }
  }

  private requireSettings() {
    if (!this.settings) throw new NotFoundException();
    return this.settings;
  }

  private getClientConfiguration() {
    const settings = this.requireSettings();
    this.clientConfiguration ??= import('openid-client')
      .then((client) =>
        client.discovery(
          settings.issuer,
          settings.appId,
          settings.appSecret,
          client.ClientSecretBasic(settings.appSecret),
          { execute: [client.enableNonRepudiationChecks] },
        ),
      )
      .catch((error: unknown) => {
        this.clientConfiguration = undefined;
        throw error;
      });
    return this.clientConfiguration;
  }

  private safeReturnUrl(value: unknown, origin: string) {
    const fallback = `${origin}/`;
    if (
      typeof value !== 'string' ||
      value.length > 1024 ||
      !value.startsWith('/') ||
      value.startsWith('//') ||
      /[\\\s]/u.test(value)
    ) {
      return fallback;
    }
    const url = new URL(value, origin);
    return url.origin === origin && url.href.length <= 1024
      ? url.href
      : fallback;
  }

  private findAccount(identity: {
    casdoorIssuer: string;
    casdoorSubject: string;
  }) {
    return this.prisma.user.findUnique({
      where: { casdoorIssuer_casdoorSubject: identity },
      select: { id: true, email: true },
    });
  }

  private async createAccount(
    identity: { casdoorIssuer: string; casdoorSubject: string },
    loadProfile: () => Promise<{
      email?: string;
      email_verified?: boolean;
      preferred_username?: string;
      name?: string;
    }>,
  ) {
    const profile = await loadProfile();
    if (!profile.email || profile.email_verified !== true) {
      throw new Error('Casdoor must provide a verified email');
    }
    const email = profile.email.trim().toLowerCase();
    const collision = await this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: {
        casdoorIssuer: true,
        casdoorSubject: true,
        id: true,
        email: true,
      },
    });
    if (collision) {
      if (
        collision.casdoorIssuer === identity.casdoorIssuer &&
        collision.casdoorSubject === identity.casdoorSubject
      ) {
        return collision;
      }
      throw new AccountLinkRequired();
    }

    const name =
      (!profile.preferred_username?.includes('@') &&
        profile.preferred_username
          ?.replace(/[^a-zA-Z0-9_-]/g, '')
          .slice(0, 24)) ||
      'user';
    const username = `${name}-${randomBytes(8).toString('hex')}`;
    try {
      return await this.prisma.user.create({
        data: {
          ...identity,
          email,
          username,
          profile: { create: { displayName: profile.name } },
        },
        select: { id: true, email: true },
      });
    } catch (error) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== 'P2002'
      )
        throw error;

      const account = await this.findAccount(identity);
      if (account) return account;
      throw new AccountLinkRequired();
    }
  }
}

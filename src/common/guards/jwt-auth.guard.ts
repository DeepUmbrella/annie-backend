import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import {
  getCasdoorSettings,
  readCookie,
  requireAnnieOrigin,
  sessionTokenHash,
} from '../../modules/auth/casdoor-settings';
import { PrismaService } from '../database/prisma.service';

type AuthUser = { userId: string; email: string; role: string };
type AuthRequest = Request & { user?: AuthUser };

@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly casdoor: ReturnType<typeof getCasdoorSettings>;

  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.casdoor = getCasdoorSettings(config);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthRequest>();
    if (this.casdoor) {
      const token = readCookie(request, this.casdoor.sessionCookie);
      if (!token) throw new UnauthorizedException('请先登录');
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        requireAnnieOrigin(request, this.casdoor.frontendOrigin);
      }

      const session = await this.prisma.session.findUnique({
        where: { token: sessionTokenHash(token) },
        select: {
          expiresAt: true,
          user: { select: { id: true, email: true, role: true } },
        },
      });
      if (!session || session.expiresAt <= new Date()) {
        throw new UnauthorizedException('登录已过期');
      }
      request.user = {
        userId: session.user.id,
        email: session.user.email,
        role: session.user.role,
      };
      return true;
    }

    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      throw new UnauthorizedException('未提供认证令牌');
    }

    try {
      request.user = this.jwtService.verify<AuthUser>(authHeader.substring(7));
      return true;
    } catch {
      throw new UnauthorizedException('无效或过期的令牌');
    }
  }
}

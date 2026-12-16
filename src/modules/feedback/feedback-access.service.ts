import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FeedbackMailService } from './feedback-mail.service';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/database/prisma.service';
import { getCasdoorSettings } from '../auth/casdoor-settings';

@Injectable()
export class FeedbackAccessService {
  private readonly issuer: string | undefined;

  constructor(
    private readonly db: PrismaService,
    config: ConfigService,
    private readonly mail: FeedbackMailService,
  ) {
    this.issuer = getCasdoorSettings(config)?.issuer.origin;
  }

  async summary(userId: string) {
    const access = await this.db.feedbackOwner.findUnique({ where: { id: 1 } });
    const active = access?.expiresAt && access.expiresAt > new Date();
    if (!this.issuer || !access || access.userId !== userId) {
      return {
        owner: false,
        invited: Boolean(
          this.issuer && active && access?.successorId === userId,
        ),
      };
    }
    const [pending, retrying] = await Promise.all([
      this.db.feedback.count({ where: { status: 'PENDING' } }),
      this.db.feedback.count({
        where: { notifyAt: { not: null }, attempts: { gt: 0 } },
      }),
    ]);
    return {
      owner: true,
      pending,
      mailEnabled: this.mail.enabled,
      retrying,
      successorId: active ? access.successorId : null,
    };
  }

  // Hold the owner row for the duration of an administrative operation. A
  // concurrent acceptance must finish before or after the entire operation.
  async asOwner<T>(
    userId: string,
    action: (tx: Prisma.TransactionClient) => Promise<T>,
  ) {
    if (!this.issuer) throw new ForbiddenException('请使用统一登录');
    return this.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ user_id: string }[]>`
        SELECT user_id FROM feedback_owner WHERE id = 1 FOR SHARE`;
      if (!userId || rows[0]?.user_id !== userId)
        throw new ForbiddenException('仅反馈负责人可操作');
      return action(tx);
    });
  }

  async invite(userId: string, successorId: string) {
    if (userId === successorId)
      throw new BadRequestException('请指定另一位用户');
    if (!this.issuer) throw new ForbiddenException();
    return this.db.$transaction(async (tx) => {
      const current = await tx.feedbackOwner.findUnique({ where: { id: 1 } });
      if (!userId || current?.userId !== userId) throw new ForbiddenException();
      const successor = await tx.user.findFirst({
        where: {
          id: successorId,
          casdoorIssuer: this.issuer,
          casdoorSubject: { not: null },
        },
        select: { id: true },
      });
      if (!successor)
        throw new BadRequestException('请填写已通过统一登录进入主站的用户 ID');
      const result = await tx.feedbackOwner.updateMany({
        where: {
          id: 1,
          userId,
          OR: [{ successorId: null }, { expiresAt: { lte: new Date() } }],
        },
        data: {
          successorId,
          expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
        },
      });
      if (!result.count)
        throw new ConflictException('交接状态已变化，请刷新后重试');
      return { ok: true };
    });
  }

  async cancel(userId: string) {
    if (!this.issuer || !userId) throw new ForbiddenException();
    const result = await this.db.feedbackOwner.updateMany({
      where: { id: 1, userId },
      data: { successorId: null, expiresAt: null },
    });
    if (!result.count) throw new ForbiddenException();
    return { ok: true };
  }

  async accept(userId: string) {
    if (!this.issuer || !userId) throw new ForbiddenException();
    const result = await this.db.feedbackOwner.updateMany({
      where: {
        id: 1,
        successorId: userId,
        expiresAt: { gt: new Date() },
        successor: {
          casdoorIssuer: this.issuer,
          casdoorSubject: { not: null },
        },
      },
      data: { userId, successorId: null, expiresAt: null },
    });
    if (!result.count) throw new ForbiddenException('交接邀请不存在或已过期');
    return { ok: true };
  }
}

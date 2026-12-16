import {
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/database/prisma.service';
import { FeedbackAccessService } from './feedback-access.service';
import {
  ListFeedbackDto,
  SubmitFeedbackDto,
  UpdateFeedbackDto,
} from './dto/feedback.dto';

const fields = {
  id: true,
  app: true,
  category: true,
  subject: true,
  message: true,
  createdAt: true,
  status: true,
  replies: {
    orderBy: { createdAt: 'asc' },
    select: { id: true, message: true, createdAt: true },
  },
} as const satisfies Prisma.FeedbackSelect;
const pageSize = 10;

@Injectable()
export class FeedbackService {
  constructor(
    private readonly db: PrismaService,
    private readonly access: FeedbackAccessService,
  ) {}

  submitFeedback(userId: string, dto: SubmitFeedbackDto) {
    return this.db.$transaction(async (tx) => {
      // Serialize the quota check for simultaneous requests from one account.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
      const recent = await tx.feedback.count({
        where: { userId, createdAt: { gte: new Date(Date.now() - 60_000) } },
      });
      if (recent >= 5)
        throw new HttpException(
          '提交过于频繁，请稍后再试',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      return tx.feedback.create({
        data: { ...dto, userId, notifyAt: new Date() },
        select: fields,
      });
    });
  }

  list(userId: string, query: ListFeedbackDto, manage = false) {
    const read = async (db: Prisma.TransactionClient) => {
      const where = {
        userId: manage ? undefined : userId,
        app: query.app,
        status: query.status,
      };
      const items = await db.feedback.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: pageSize,
        skip: (query.page - 1) * pageSize,
        select: manage
          ? { ...fields, user: { select: { username: true } } }
          : fields,
      });
      const total = await db.feedback.count({ where });
      return { items, total, pageSize };
    };
    return manage ? this.access.asOwner(userId, read) : read(this.db);
  }

  update(userId: string, id: string, dto: UpdateFeedbackDto) {
    return this.access.asOwner(userId, async (tx) => {
      const result = await tx.feedback.updateMany({
        where: { id },
        data: { status: dto.status },
      });
      if (!result.count) throw new NotFoundException('反馈不存在');
      if (dto.reply) {
        await tx.feedbackReply.create({
          data: { feedbackId: id, authorId: userId, message: dto.reply },
        });
      }
      return tx.feedback.findUniqueOrThrow({ where: { id }, select: fields });
    });
  }
}

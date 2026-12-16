import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isEmail } from 'class-validator';
import { createTransport } from 'nodemailer';
import { PrismaService } from '../../common/database/prisma.service';
import { getCasdoorSettings } from '../auth/casdoor-settings';

function mailSettings(config: ConfigService) {
  const login = getCasdoorSettings(config);
  const host = config.get<string>('FEEDBACK_SMTP_HOST');
  const user = config.get<string>('FEEDBACK_SMTP_USER');
  const pass = config.get<string>('FEEDBACK_SMTP_PASSWORD');
  const port = Number(config.get<string>('FEEDBACK_SMTP_PORT') || 465);
  if (
    !login ||
    !host ||
    !user ||
    !isEmail(user) ||
    !pass ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    return null;
  return {
    issuer: login.issuer.origin,
    url: new URL('/feedback/manage', login.frontendOrigin).href,
    from: user,
    smtp: createTransport({
      host,
      port,
      secure: true,
      auth: { user, pass },
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 15000,
      disableFileAccess: true,
      disableUrlAccess: true,
    }),
  };
}

@Injectable()
export class FeedbackMailService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FeedbackMailService.name);
  private readonly settings: ReturnType<typeof mailSettings>;
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(
    private readonly db: PrismaService,
    config: ConfigService,
  ) {
    this.settings = mailSettings(config);
  }

  get enabled() {
    return this.settings !== null;
  }

  onModuleInit() {
    if (!this.settings) {
      this.logger.warn('反馈邮件未启用，待发通知会保存在数据库中');
      return;
    }
    this.timer = setInterval(() => void this.deliver(), 15_000);
    this.timer.unref();
    void this.deliver();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
    this.settings?.smtp.close();
  }

  // notifyAt doubles as a lease. Crashes leave work available for a later poll.
  // Batch submissions to avoid sending a burst of mail to one recipient.
  async deliver() {
    const settings = this.settings;
    if (!settings || this.busy) return;
    this.busy = true;
    try {
      const due = await this.db.feedback.findMany({
        where: { notifyAt: { lte: new Date() } },
        orderBy: { notifyAt: 'asc' },
        take: 50,
        select: { id: true },
      });
      if (!due.length) return;
      const lease = new Date(Date.now() + 120_000);
      const batch = await this.db.feedback.updateManyAndReturn({
        where: {
          id: { in: due.map((item) => item.id) },
          notifyAt: { lte: new Date() },
        },
        data: { notifyAt: lease },
        select: { id: true, attempts: true },
      });
      if (!batch.length) return;
      const where = {
        id: { in: batch.map((item) => item.id) },
        notifyAt: lease,
      };
      const access = await this.db.feedbackOwner.findUnique({
        where: { id: 1 },
        select: {
          owner: {
            select: { email: true, casdoorIssuer: true, casdoorSubject: true },
          },
        },
      });
      const owner = access?.owner;
      if (
        !owner?.casdoorSubject ||
        owner.casdoorIssuer !== settings.issuer ||
        !isEmail(owner.email)
      )
        return;
      try {
        // Do not forward free-form user content or expose the submitter's address.
        await settings.smtp.sendMail({
          from: settings.from,
          to: owner.email,
          subject: 'Linany 收到新的反馈',
          text: `有 ${batch.length} 条新反馈，请登录主站查看并处理。\n\n${settings.url}`,
        });
      } catch {
        const attempts = Math.max(...batch.map((item) => item.attempts));
        const delay = Math.min(3600, 60 * 2 ** attempts);
        await this.db.feedback.updateMany({
          where,
          data: {
            attempts: { increment: 1 },
            notifyAt: new Date(Date.now() + delay * 1000),
          },
        });
        this.logger.warn(`反馈邮件发送失败，将在 ${delay} 秒后重试`);
        return;
      }
      await this.db.feedback.updateMany({ where, data: { notifyAt: null } });
    } catch {
      this.logger.error('反馈通知任务未完成，稍后重试');
    } finally {
      this.busy = false;
    }
  }
}

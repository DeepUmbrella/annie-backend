import { ForbiddenException, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport } from 'nodemailer';
import { PrismaService } from '../../common/database/prisma.service';
import { SubmitFeedbackDto } from './dto/feedback.dto';
import { FeedbackAccessService } from './feedback-access.service';
import { FeedbackMailService } from './feedback-mail.service';
import { FeedbackService } from './feedback.service';

jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));

const issuer = 'https://login.example.test';
const config = new ConfigService({
  ANNIE_CASDOOR_ENABLED: 'true',
  ANNIE_CASDOOR_ISSUER: issuer,
  ANNIE_CASDOOR_CALLBACK_URL: 'https://api.example.test/api/v1/auth/callback',
  ANNIE_CASDOOR_FRONTEND_ORIGIN: 'https://portal.example.test',
  ANNIE_CASDOOR_APP_ID: 'test',
  ANNIE_CASDOOR_APP_SECRET: 'test',
  ANNIE_CASDOOR_COOKIE_SECRET: 'x'.repeat(32),
  FEEDBACK_SMTP_HOST: 'localhost',
  FEEDBACK_SMTP_PORT: '465',
  FEEDBACK_SMTP_USER: 'notify@example.test',
  FEEDBACK_SMTP_PASSWORD: 'test',
});

function setup() {
  const sendMail = jest.fn();
  (createTransport as jest.Mock).mockReturnValue({ sendMail });
  const db = {
    $queryRaw: jest.fn().mockResolvedValue([{ user_id: 'owner' }]),
    $transaction: jest.fn(),
    feedback: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn<Promise<unknown[]>, [unknown]>().mockResolvedValue([]),
      create: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      updateManyAndReturn: jest.fn(),
      findUniqueOrThrow: jest.fn(),
    },
    feedbackOwner: { findUnique: jest.fn(), updateMany: jest.fn() },
    feedbackReply: { create: jest.fn() },
  };
  db.$transaction.mockImplementation((callback: (tx: unknown) => unknown) =>
    callback(db),
  );
  const prisma = db as unknown as PrismaService;
  const mail = new FeedbackMailService(prisma, config);
  const access = new FeedbackAccessService(prisma, config, mail);
  const service = new FeedbackService(prisma, access);
  return { db, mail, sendMail, access, service };
}

describe('feedback center', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const validate = (body: Record<string, unknown>) =>
    pipe.transform(body, { metatype: SubmitFeedbackDto, type: 'body' });
  const draft = { subject: '问题', message: '详情' };

  it('preserves older submissions and rejects forged ownership, whitespace and unknown apps', async () => {
    await expect(validate(draft)).resolves.toMatchObject({
      app: 'portal',
      category: 'other',
    });
    for (const invalid of [
      { userId: 'another' },
      { message: '  ' },
      { app: 'unlisted' },
      { category: 'unknown' },
    ]) {
      await expect(validate({ ...draft, ...invalid })).rejects.toMatchObject({
        status: 400,
      });
    }
  });

  it('saves the notification with the feedback and enforces a per-account quota', async () => {
    const { db, service, sendMail } = setup();
    const data = Object.assign(new SubmitFeedbackDto(), draft);
    await service.submitFeedback('user', data);
    expect(db.feedback.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'user',
          notifyAt: expect.any(Date) as Date,
        }) as object,
      }),
    );
    expect(sendMail).not.toHaveBeenCalled();
    db.feedback.count.mockResolvedValue(5);
    await expect(service.submitFeedback('user', data)).rejects.toMatchObject({
      status: 429,
    });
  });

  it('isolates the personal list, including for the owner', async () => {
    const { db, service } = setup();
    await service.list('owner', { page: 1 });
    const query = db.feedback.findMany.mock.calls[0][0] as {
      where: { userId: string };
      select: Record<string, unknown>;
    };
    expect(query.where.userId).toBe('owner');
    expect(query.select).not.toHaveProperty('user');
    expect(query.select).not.toHaveProperty('email');
  });

  it('requires live ownership for reads and writes even after a handoff', async () => {
    const { db, service } = setup();
    await service.update('owner', 'one', {
      status: 'RESOLVED',
      reply: '处理完成',
    });
    expect(db.feedbackReply.create).toHaveBeenCalledWith({
      data: { authorId: 'owner', message: '处理完成', feedbackId: 'one' },
    });
    db.$queryRaw.mockResolvedValue([{ user_id: 'new' }]);
    await expect(service.list('owner', { page: 1 }, true)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      service.update('owner', 'one', { status: 'PENDING' }),
    ).rejects.toThrow(ForbiddenException);
    expect(db.feedback.updateMany).toHaveBeenCalledTimes(1);
  });

  it('does not grant access until a named, unexpired invitation is accepted', async () => {
    const { db, access } = setup();
    db.feedbackOwner.findUnique.mockResolvedValue({
      userId: 'owner',
      successorId: 'next',
      expiresAt: new Date(Date.now() + 10000),
    });
    expect(await access.summary('next')).toEqual({
      owner: false,
      invited: true,
    });
    db.feedbackOwner.updateMany.mockResolvedValue({ count: 0 });
    await expect(access.accept('other')).rejects.toThrow(ForbiddenException);
    expect(db.feedbackOwner.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        successorId: 'other',
        expiresAt: { gt: expect.any(Date) as Date },
      }) as object,
      data: { userId: 'other', successorId: null, expiresAt: null },
    });
  });

  it('retries transient mail failures with the new owner and no feedback contents', async () => {
    const { db, mail, sendMail } = setup();
    db.feedback.findMany.mockResolvedValue([{ id: 'one' }]);
    db.feedback.updateManyAndReturn.mockResolvedValue([
      { id: 'one', attempts: 0 },
    ]);
    const owner = {
      email: 'before@example.test',
      casdoorIssuer: issuer,
      casdoorSubject: 'initial',
    };
    db.feedbackOwner.findUnique
      .mockResolvedValueOnce({ owner })
      .mockResolvedValueOnce({
        owner: {
          ...owner,
          email: 'after@example.test',
          casdoorSubject: 'next',
        },
      });
    sendMail
      .mockRejectedValueOnce(new Error('test connection loss'))
      .mockResolvedValueOnce({});
    await mail.deliver();
    expect(db.feedback.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          attempts: { increment: 1 },
          notifyAt: expect.any(Date) as Date,
        },
      }),
    );
    await mail.deliver();
    expect(sendMail).toHaveBeenLastCalledWith({
      from: 'notify@example.test',
      to: 'after@example.test',
      subject: 'Linany 收到新的反馈',
      text: '有 1 条新反馈，请登录主站查看并处理。\n\nhttps://portal.example.test/feedback/manage',
    });
    expect(db.feedback.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { notifyAt: null } }),
    );
  });
});

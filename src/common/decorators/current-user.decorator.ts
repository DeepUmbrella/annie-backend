import {
  createParamDecorator,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) => {
    const { user } = ctx
      .switchToHttp()
      .getRequest<{ user?: { userId?: string } }>();
    if (typeof user?.userId !== 'string' || !user.userId)
      throw new UnauthorizedException('请先登录');
    return user.userId;
  },
);

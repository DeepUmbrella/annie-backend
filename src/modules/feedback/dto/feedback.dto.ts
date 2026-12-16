import { Transform, Type } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { FeedbackStatus } from '@prisma/client';

export const applications = {
  portal: 'Linany 门户',
  annie: 'Annie 对话',
  rooms: '海克斯麻将',
  blog: '博客',
  docs: '开发者文档',
  other: '其他应用',
};
export const categories = {
  issue: '问题反馈',
  feature: '功能建议',
  experience: '体验优化',
  other: '其他',
};

const trimmed = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

export class SubmitFeedbackDto {
  // Older portal builds may still send these fields.
  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @IsIn(Object.keys(applications))
  app = 'portal';

  @IsIn(Object.keys(categories))
  category = 'other';

  @trimmed()
  @IsString()
  @Length(1, 120)
  subject!: string;

  @trimmed()
  @IsString()
  @Length(1, 4000)
  message!: string;
}

export class UpdateFeedbackDto {
  @IsEnum(FeedbackStatus)
  status!: FeedbackStatus;

  @ValidateIf((_, value) => value !== undefined)
  @trimmed()
  @IsString()
  @Length(1, 4000)
  reply?: string;
}

export class ListFeedbackDto {
  @IsOptional()
  @IsEnum(FeedbackStatus)
  status?: FeedbackStatus;

  @IsOptional()
  @IsIn(Object.keys(applications))
  app?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page = 1;
}

export class InviteDto {
  @IsUUID()
  userId!: string;
}

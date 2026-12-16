import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { FeedbackService } from './feedback.service';
import { FeedbackAccessService } from './feedback-access.service';
import {
  applications,
  categories,
  InviteDto,
  ListFeedbackDto,
  SubmitFeedbackDto,
  UpdateFeedbackDto,
} from './dto/feedback.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@Controller('feedback')
export class FeedbackOptionsController {
  @Get('options')
  options() {
    return { applications, categories };
  }
}

@Controller('feedback')
@UseGuards(JwtAuthGuard)
export class FeedbackController {
  constructor(
    private readonly feedback: FeedbackService,
    private readonly access: FeedbackAccessService,
  ) {}

  @Post()
  submit(@CurrentUser() userId: string, @Body() dto: SubmitFeedbackDto) {
    return this.feedback.submitFeedback(userId, dto);
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  mine(@CurrentUser() userId: string, @Query() query: ListFeedbackDto) {
    return this.feedback.list(userId, query);
  }

  @Get('access')
  @Header('Cache-Control', 'private, no-store')
  permissions(@CurrentUser() userId: string) {
    return this.access.summary(userId);
  }

  @Get('manage')
  @Header('Cache-Control', 'private, no-store')
  manage(@CurrentUser() userId: string, @Query() query: ListFeedbackDto) {
    return this.feedback.list(userId, query, true);
  }

  @Post('handoff')
  invite(@CurrentUser() userId: string, @Body() dto: InviteDto) {
    return this.access.invite(userId, dto.userId);
  }

  @Delete('handoff')
  cancel(@CurrentUser() userId: string) {
    return this.access.cancel(userId);
  }

  @Post('handoff/accept')
  accept(@CurrentUser() userId: string) {
    return this.access.accept(userId);
  }

  @Put(':id')
  update(
    @CurrentUser() userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateFeedbackDto,
  ) {
    return this.feedback.update(userId, id, dto);
  }
}

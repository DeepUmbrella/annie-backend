import { Module } from '@nestjs/common';
import {
  FeedbackController,
  FeedbackOptionsController,
} from './feedback.controller';
import { FeedbackService } from './feedback.service';
import { FeedbackAccessService } from './feedback-access.service';
import { FeedbackMailService } from './feedback-mail.service';
import { DatabaseModule } from '../../common/database/database.module';

@Module({
  imports: [DatabaseModule],
  controllers: [FeedbackController, FeedbackOptionsController],
  providers: [FeedbackService, FeedbackAccessService, FeedbackMailService],
})
export class FeedbackModule {}

import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminKeyGuard } from '../managers/admin-key.guard';
import { PhoneOrder } from '../orders/phone-order.entity';
import { CallLog } from './call-log.entity';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

@Module({
  imports: [TypeOrmModule.forFeature([CallLog, PhoneOrder])],
  controllers: [ReportsController],
  providers: [ReportsService, AdminKeyGuard],
  exports: [ReportsService],
})
export class ReportsModule {}

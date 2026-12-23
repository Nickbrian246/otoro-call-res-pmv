import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminKeyGuard } from '../managers/admin-key.guard';
import { PhoneOrder } from '../orders/phone-order.entity';
import { CallLog } from './call-log.entity';
import { CallbackMark } from './callback-mark.entity';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { MissedCallsService } from './missed-calls.service';
import { OrdersModule } from '../orders/orders.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([CallLog, PhoneOrder, CallbackMark]),
    OrdersModule,
  ],
  controllers: [ReportsController],
  providers: [ReportsService, MissedCallsService, AdminKeyGuard],
  exports: [ReportsService, MissedCallsService],
})
export class ReportsModule {}

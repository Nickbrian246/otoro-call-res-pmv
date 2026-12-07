import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Customer } from '../customers/customer.entity';
import { OrderEvents } from './order-events';
import { OrdersService } from './orders.service';
import { PhoneOrder } from './phone-order.entity';
import { PrintJob } from './print-job.entity';
import { PrintJobsService } from './print-jobs.service';
import { TicketAdminController } from './ticket-admin.controller';
import { AdminKeyGuard } from '../managers/admin-key.guard';

@Module({
  imports: [TypeOrmModule.forFeature([PhoneOrder, Customer, PrintJob])],
  controllers: [TicketAdminController],
  providers: [OrdersService, OrderEvents, PrintJobsService, AdminKeyGuard],
  exports: [OrdersService, OrderEvents, PrintJobsService],
})
export class OrdersModule {}

import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Customer } from '../customers/customer.entity';
import { OrderEvents } from './order-events';
import { OrdersService } from './orders.service';
import { PhoneOrder } from './phone-order.entity';
import { PrintJob } from './print-job.entity';
import { PrintJobsService } from './print-jobs.service';

@Module({
  imports: [TypeOrmModule.forFeature([PhoneOrder, Customer, PrintJob])],
  providers: [OrdersService, OrderEvents, PrintJobsService],
  exports: [OrdersService, OrderEvents, PrintJobsService],
})
export class OrdersModule {}

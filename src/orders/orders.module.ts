import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Customer } from '../customers/customer.entity';
import { OrdersService } from './orders.service';
import { PhoneOrder } from './phone-order.entity';

@Module({
  imports: [TypeOrmModule.forFeature([PhoneOrder, Customer])],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}

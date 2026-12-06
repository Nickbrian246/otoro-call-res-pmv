import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminKeyGuard } from '../managers/admin-key.guard';
import { MenuModule } from '../menu/menu.module';
import { OrdersModule } from '../orders/orders.module';
import { PhoneOrder } from '../orders/phone-order.entity';
import { Customer } from './customer.entity';
import { CustomersController } from './customers.controller';
import { CustomersService } from './customers.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Customer, PhoneOrder]),
    MenuModule,
    OrdersModule,
  ],
  controllers: [CustomersController],
  providers: [CustomersService, AdminKeyGuard],
  exports: [CustomersService],
})
export class CustomersModule {}

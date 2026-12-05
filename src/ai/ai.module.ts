import { Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module';
import { MenuModule } from '../menu/menu.module';
import { OrdersModule } from '../orders/orders.module';
import { AiService } from './ai.service';

@Module({
  imports: [MenuModule, OrdersModule, CustomersModule],
  providers: [AiService],
  exports: [AiService],
})
export class AiModule {}

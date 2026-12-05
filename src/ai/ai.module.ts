import { Module } from '@nestjs/common';
import { MenuModule } from '../menu/menu.module';
import { OrdersModule } from '../orders/orders.module';
import { AiService } from './ai.service';

@Module({
  imports: [MenuModule, OrdersModule],
  providers: [AiService],
  exports: [AiService],
})
export class AiModule {}

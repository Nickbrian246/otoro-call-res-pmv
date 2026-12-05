import { Controller, Get, Module } from '@nestjs/common';
import { MenuModule } from '../menu/menu.module';
import { OrdersModule } from '../orders/orders.module';
import { AssistantController } from './assistant.controller';
import { ToolSecretGuard } from './tool-secret.guard';

@Controller()
class HealthController {
  @Get('health')
  health() {
    return { status: 'ok' };
  }
}

@Module({
  imports: [MenuModule, OrdersModule],
  controllers: [AssistantController, HealthController],
  providers: [ToolSecretGuard],
})
export class AssistantModule {}

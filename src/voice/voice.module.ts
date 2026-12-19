import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { ManagersModule } from '../managers/managers.module';
import { TelnyxModule } from '../telnyx/telnyx.module';
import { CallSessionsService } from './call-sessions.service';
import { DevChatServer } from './dev-chat.server';
import { DevOrdersController } from './dev-orders.controller';
import { MenuModule } from '../menu/menu.module';
import { OrdersModule } from '../orders/orders.module';
import { VoiceController } from './voice.controller';
import { RealtimeGateway } from './realtime/realtime.gateway';
import { VadGateway } from './vad.gateway';
import { ReportsModule } from '../reports/reports.module';

@Module({
  imports: [
    AiModule,
    ManagersModule,
    TelnyxModule,
    MenuModule,
    OrdersModule,
    ReportsModule,
  ],
  controllers: [VoiceController, DevOrdersController],
  providers: [CallSessionsService, DevChatServer, RealtimeGateway, VadGateway],
})
export class VoiceModule {}

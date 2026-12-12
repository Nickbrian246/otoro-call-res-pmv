import { Module } from '@nestjs/common';
import { AdminKeyGuard } from '../managers/admin-key.guard';
import { ManagersModule } from '../managers/managers.module';
import { TelnyxModule } from '../telnyx/telnyx.module';
import { ForwardingController } from './forwarding.controller';
import { ForwardingService } from './forwarding.service';

@Module({
  imports: [TelnyxModule, ManagersModule],
  controllers: [ForwardingController],
  providers: [ForwardingService, AdminKeyGuard],
})
export class ForwardingModule {}

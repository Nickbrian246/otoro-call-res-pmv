import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CustomersModule } from '../customers/customers.module';
import { AdminKeyGuard } from '../managers/admin-key.guard';
import { OrdersModule } from '../orders/orders.module';
import { ReportsModule } from '../reports/reports.module';
import { DeviceAuthGuard } from './device-auth.guard';
import { DevicePairing, DeviceSession, DeviceUser } from './device.entities';
import { DevicesAdminController } from './devices-admin.controller';
import { DevicesAuthService } from './devices-auth.service';
import {
  DevicesController,
  DevicesLoginController,
} from './devices.controller';
import { DevicesGateway } from './devices.gateway';

@Module({
  imports: [
    TypeOrmModule.forFeature([DeviceSession, DevicePairing, DeviceUser]),
    OrdersModule,
    CustomersModule,
    ReportsModule,
  ],
  // El de login va primero: sus rutas (/devices/pair, /devices/login) no llevan token.
  controllers: [
    DevicesLoginController,
    DevicesController,
    DevicesAdminController,
  ],
  providers: [
    DevicesAuthService,
    DeviceAuthGuard,
    DevicesGateway,
    AdminKeyGuard,
  ],
})
export class DevicesModule {}

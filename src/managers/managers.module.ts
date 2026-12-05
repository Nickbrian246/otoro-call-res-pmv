import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminKeyGuard } from './admin-key.guard';
import { ManagerContact } from './manager-contact.entity';
import { ManagersController } from './managers.controller';
import { ManagersService } from './managers.service';

@Module({
  imports: [TypeOrmModule.forFeature([ManagerContact])],
  controllers: [ManagersController],
  providers: [ManagersService, AdminKeyGuard],
  exports: [ManagersService],
})
export class ManagersModule {}

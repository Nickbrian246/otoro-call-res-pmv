import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminKeyGuard } from '../managers/admin-key.guard';
import { MenuAdminController } from './menu-admin.controller';
import { MenuAdminService } from './menu-admin.service';
import { MenuPriceChange } from './menu-price-change.entity';
import { MenuItem } from './menu.entities';
import { MenuService } from './menu.service';

@Module({
  imports: [TypeOrmModule.forFeature([MenuItem, MenuPriceChange])],
  controllers: [MenuAdminController],
  providers: [MenuService, MenuAdminService, AdminKeyGuard],
  exports: [MenuService],
})
export class MenuModule {}

import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminKeyGuard } from '../managers/admin-key.guard';
import { MenuAdminController } from './menu-admin.controller';
import { MenuAdminService } from './menu-admin.service';
import { MenuPriceChange } from './menu-price-change.entity';
import { MenuCategory, MenuItem } from './menu.entities';
import { CategoriesService } from './categories.service';
import { MenuService } from './menu.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([MenuItem, MenuCategory, MenuPriceChange]),
  ],
  controllers: [MenuAdminController],
  providers: [MenuService, MenuAdminService, CategoriesService, AdminKeyGuard],
  exports: [MenuService],
})
export class MenuModule {}

import { existsSync, readFileSync } from 'node:fs';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import env from './config/env';
import { DevicesModule } from './devices/devices.module';
import { ForwardingModule } from './forwarding/forwarding.module';
import { LocationsModule } from './locations/locations.module';
import { VoiceModule } from './voice/voice.module';

const RDS_CA = '/app/certs/rds-global-bundle.pem';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [env] }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get<string>('db.host'),
        port: config.get<number>('db.port'),
        username: config.get<string>('db.user'),
        password: config.get<string>('db.password'),
        database: config.get<string>('db.name'),
        // RDS exige SSL. Si la imagen trae el certificado de Amazon RDS, se verifica contra él.
        ssl: config.get<boolean>('db.ssl')
          ? existsSync(RDS_CA)
            ? { ca: readFileSync(RDS_CA, 'utf8') }
            : { rejectUnauthorized: false }
          : false,
        autoLoadEntities: true,
        // En desarrollo TypeORM crea/actualiza las tablas solo. En producción usar migraciones.
        synchronize: !config.get<boolean>('isProduction'),
      }),
    }),
    LocationsModule,
    VoiceModule,
    DevicesModule,
    ForwardingModule,
  ],
})
export class AppModule {}

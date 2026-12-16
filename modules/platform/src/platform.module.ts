import { Global, Module } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import { AuthGuard } from './auth.guard.js';
import { RolesGuard } from './roles.guard.js';
import { AuditService } from './audit.service.js';
import { PlatformController } from './platform.controllers.js';

@Global()
@Module({
  controllers: [PlatformController],
  providers: [AuthService, AuthGuard, RolesGuard, AuditService],
  exports: [AuthService, AuthGuard, RolesGuard, AuditService],
})
export class PlatformModule {}

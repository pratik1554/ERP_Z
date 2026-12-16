import { Global, Module } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import { AuthGuard } from './auth.guard.js';
import { RolesGuard } from './roles.guard.js';
import { AuditService } from './audit.service.js';
import { PlatformController } from './platform.controllers.js';
import { IdentityController } from './identity.controller.js';
import { OidcService } from './oidc.service.js';

@Global()
@Module({
  controllers: [PlatformController, IdentityController],
  providers: [AuthService, AuthGuard, RolesGuard, AuditService, OidcService],
  exports: [AuthService, AuthGuard, RolesGuard, AuditService],
})
export class PlatformModule {}

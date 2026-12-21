import { Body, Controller, Get, Headers, Inject, Injectable, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import { APP_POOL, idempotent, withTenantTransaction } from '@erp/db';
import { entityParamsSchema } from '@erp/contracts';
import { CurrentAuth, Roles } from '@erp/platform';
import { mapDatabaseError, newId, requestHash } from '@erp/kernel';
import {
  createEmployeeRequestSchema,
  createLeaveRequestRequestSchema,
  decideLeaveRequestSchema,
  employeeSchema,
  generatePayrollRequestSchema,
  leaveListQuerySchema,
  leaveRequestSchema,
  payrollRunSchema,
  postPayrollRequestSchema,
  updateEmployeeRequestSchema,
  type AuthContext,
  type CreateEmployeeRequest,
  type CreateLeaveRequestRequest,
  type DecideLeaveRequest,
  type GeneratePayrollRequest,
  type LeaveListQuery,
  type PostPayrollRequest,
  type UpdateEmployeeRequest,
} from '@erp/contracts';
import type { Pool } from 'pg';
import type { FastifyRequest } from 'fastify';

class EmployeeDto extends createZodDto(employeeSchema) {}
class CreateEmployeeDto extends createZodDto(createEmployeeRequestSchema) {}
class UpdateEmployeeDto extends createZodDto(updateEmployeeRequestSchema) {}
class LeaveDto extends createZodDto(leaveRequestSchema) {}
class CreateLeaveDto extends createZodDto(createLeaveRequestRequestSchema) {}
class DecideLeaveDto extends createZodDto(decideLeaveRequestSchema) {}
class LeaveQueryDto extends createZodDto(leaveListQuerySchema) {}
class PayrollRunDto extends createZodDto(payrollRunSchema) {}
class GeneratePayrollDto extends createZodDto(generatePayrollRequestSchema) {}
class PostPayrollDto extends createZodDto(postPayrollRequestSchema) {}
class EntityParamsDto extends createZodDto(entityParamsSchema) {}

@Injectable()
export class HrService {
  constructor(@Inject(APP_POOL) private readonly pool: Pool) {}

  async listEmployees(auth: AuthContext) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const { rows } = await client.query(
        `SELECT id, code, name, email, phone, department, designation, joined_date,
                monthly_gross, status, is_active, version, created_at, updated_at
         FROM hrms.employees ORDER BY code`,
      );
      return rows.map((r) => employeeSchema.parse({
        id: r.id, code: r.code, name: r.name, email: r.email, phone: r.phone,
        department: r.department, designation: r.designation,
        joinedDate: String(r.joined_date).slice(0, 10), monthlyGross: String(r.monthly_gross),
        status: r.status, isActive: r.is_active, version: Number(r.version),
        createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(),
      }));
    }).catch(mapDatabaseError);
  }

  async createEmployee(auth: AuthContext, input: CreateEmployeeRequest, key: string | undefined, correlation: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) =>
      idempotent(client,
        { tenantId: auth.tenantId, actorId: auth.userId, key, hash: requestHash({ method: 'POST', path: '/api/v1/hrms/employees', tenantId: auth.tenantId, body: input }) },
        async () => {
          const { rows } = await client.query(
            'SELECT hrms.create_employee($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) AS employee',
            [newId(), auth.tenantId, auth.userId, input.code.toUpperCase(), input.name, input.email, input.phone,
             input.department, input.designation, input.joinedDate, input.monthlyGross, newId(), correlation, newId()],
          );
          return employeeSchema.parse(rows[0].employee);
        },
        (raw) => employeeSchema.parse(raw),
      ),
    ).catch(mapDatabaseError);
  }

  async updateEmployee(auth: AuthContext, id: string, input: UpdateEmployeeRequest, key: string | undefined, correlation: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) =>
      idempotent(client,
        { tenantId: auth.tenantId, actorId: auth.userId, key, hash: requestHash({ method: 'PATCH', path: `/api/v1/hrms/employees/${id}`, tenantId: auth.tenantId, body: input }) },
        async () => {
          const { rows } = await client.query(
            'SELECT hrms.update_employee($1,$2,$3,$4,$5::jsonb,$6,$7,$8) AS employee',
            [auth.tenantId, auth.userId, id, input.expectedVersion, JSON.stringify(input), newId(), correlation, newId()],
          );
          return employeeSchema.parse(rows[0].employee);
        },
        (raw) => employeeSchema.parse(raw),
      ),
    ).catch(mapDatabaseError);
  }

  async listLeave(auth: AuthContext, query: LeaveListQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const { rows } = await client.query(
        `SELECT hrms.leave_json($1, l.id) AS document FROM hrms.leave_requests l
         WHERE ($2::text IS NULL OR l.status = $2) ORDER BY l.created_at DESC, l.id DESC LIMIT $3 OFFSET $4`,
        [auth.tenantId, query.status ?? null, query.limit ?? 50, query.offset ?? 0],
      );
      return rows.map((r) => leaveRequestSchema.parse(r.document));
    }).catch(mapDatabaseError);
  }

  async createLeave(auth: AuthContext, input: CreateLeaveRequestRequest, key: string | undefined, correlation: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) =>
      idempotent(client,
        { tenantId: auth.tenantId, actorId: auth.userId, key, hash: requestHash({ method: 'POST', path: '/api/v1/hrms/leave-requests', tenantId: auth.tenantId, body: input }) },
        async () => {
          const { rows } = await client.query(
            'SELECT hrms.create_leave_request($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS document',
            [newId(), auth.tenantId, auth.userId, input.employeeId, input.leaveType, input.fromDate, input.toDate, input.reason, newId(), correlation, newId()],
          );
          return leaveRequestSchema.parse(rows[0].document);
        },
        (raw) => leaveRequestSchema.parse(raw),
      ),
    ).catch(mapDatabaseError);
  }

  async decideLeave(auth: AuthContext, id: string, input: DecideLeaveRequest, key: string | undefined, correlation: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) =>
      idempotent(client,
        { tenantId: auth.tenantId, actorId: auth.userId, key, hash: requestHash({ method: 'POST', path: `/api/v1/hrms/leave-requests/${id}/decide`, tenantId: auth.tenantId, body: input }) },
        async () => {
          const { rows } = await client.query(
            'SELECT hrms.decide_leave($1,$2,$3,$4,$5,$6,$7,$8) AS document',
            [auth.tenantId, auth.userId, id, input.decision === 'approve', input.reason, newId(), correlation, newId()],
          );
          return leaveRequestSchema.parse(rows[0].document);
        },
        (raw) => leaveRequestSchema.parse(raw),
      ),
    ).catch(mapDatabaseError);
  }

  async listPayroll(auth: AuthContext) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const { rows } = await client.query(
        'SELECT hrms.run_json($1, r.id) AS run FROM hrms.payroll_runs r ORDER BY r.month DESC LIMIT 50',
        [auth.tenantId],
      );
      return rows.map((r) => payrollRunSchema.parse(r.run));
    }).catch(mapDatabaseError);
  }

  async generatePayroll(auth: AuthContext, input: GeneratePayrollRequest, key: string | undefined, correlation: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) =>
      idempotent(client,
        { tenantId: auth.tenantId, actorId: auth.userId, key, hash: requestHash({ method: 'POST', path: '/api/v1/hrms/payroll-runs', tenantId: auth.tenantId, body: input }) },
        async () => {
          const { rows } = await client.query(
            'SELECT hrms.generate_payroll($1,$2,$3,$4,$5,$6,$7) AS run',
            [newId(), auth.tenantId, auth.userId, input.month, newId(), correlation, newId()],
          );
          return payrollRunSchema.parse(rows[0].run);
        },
        (raw) => payrollRunSchema.parse(raw),
      ),
    ).catch(mapDatabaseError);
  }

  async postPayroll(auth: AuthContext, id: string, input: PostPayrollRequest, key: string | undefined, correlation: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) =>
      idempotent(client,
        { tenantId: auth.tenantId, actorId: auth.userId, key, hash: requestHash({ method: 'POST', path: `/api/v1/hrms/payroll-runs/${id}/post`, tenantId: auth.tenantId, body: input }) },
        async () => {
          const { rows } = await client.query(
            'SELECT hrms.post_payroll($1,$2,$3,$4,$5,$6) AS run',
            [auth.tenantId, auth.userId, id, input.payDate, correlation, newId()],
          );
          return payrollRunSchema.parse(rows[0].run);
        },
        (raw) => payrollRunSchema.parse(raw),
      ),
    ).catch(mapDatabaseError);
  }
}

@ApiTags('HR & payroll')
@ApiBearerAuth()
@Controller('hrms')
export class HrController {
  constructor(private readonly hr: HrService) {}

  @Get('employees')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [EmployeeDto] })
  employees(@CurrentAuth() auth: AuthContext) { return this.hr.listEmployees(auth); }

  @Post('employees')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 201, type: EmployeeDto })
  createEmployee(
    @CurrentAuth() auth: AuthContext, @Body() body: CreateEmployeeDto,
    @Headers('idempotency-key') key: string | undefined, @Req() req: FastifyRequest,
  ) { return this.hr.createEmployee(auth, body as CreateEmployeeRequest, key, req.correlationId ?? newId()); }

  @Patch('employees/:id')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: EmployeeDto })
  updateEmployee(
    @CurrentAuth() auth: AuthContext, @Param() params: EntityParamsDto, @Body() body: UpdateEmployeeDto,
    @Headers('idempotency-key') key: string | undefined, @Req() req: FastifyRequest,
  ) { return this.hr.updateEmployee(auth, params.id, body as UpdateEmployeeRequest, key, req.correlationId ?? newId()); }

  @Get('leave-requests')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [LeaveDto] })
  leaveRequests(@CurrentAuth() auth: AuthContext, @Query() query: LeaveQueryDto) {
    return this.hr.listLeave(auth, query as LeaveListQuery);
  }

  @Post('leave-requests')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 201, type: LeaveDto })
  createLeave(
    @CurrentAuth() auth: AuthContext, @Body() body: CreateLeaveDto,
    @Headers('idempotency-key') key: string | undefined, @Req() req: FastifyRequest,
  ) { return this.hr.createLeave(auth, body as CreateLeaveRequestRequest, key, req.correlationId ?? newId()); }

  @Post('leave-requests/:id/decide')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: LeaveDto })
  decideLeave(
    @CurrentAuth() auth: AuthContext, @Param() params: EntityParamsDto, @Body() body: DecideLeaveDto,
    @Headers('idempotency-key') key: string | undefined, @Req() req: FastifyRequest,
  ) { return this.hr.decideLeave(auth, params.id, body as DecideLeaveRequest, key, req.correlationId ?? newId()); }

  @Get('payroll-runs')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [PayrollRunDto] })
  payrollRuns(@CurrentAuth() auth: AuthContext) { return this.hr.listPayroll(auth); }

  @Post('payroll-runs')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 201, type: PayrollRunDto })
  generatePayroll(
    @CurrentAuth() auth: AuthContext, @Body() body: GeneratePayrollDto,
    @Headers('idempotency-key') key: string | undefined, @Req() req: FastifyRequest,
  ) { return this.hr.generatePayroll(auth, body as GeneratePayrollRequest, key, req.correlationId ?? newId()); }

  @Post('payroll-runs/:id/post')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: PayrollRunDto })
  postPayroll(
    @CurrentAuth() auth: AuthContext, @Param() params: EntityParamsDto, @Body() body: PostPayrollDto,
    @Headers('idempotency-key') key: string | undefined, @Req() req: FastifyRequest,
  ) { return this.hr.postPayroll(auth, params.id, body as PostPayrollRequest, key, req.correlationId ?? newId()); }
}

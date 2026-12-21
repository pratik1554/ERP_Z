import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { CurrentAuth, Roles } from '@erp/platform';
import { newId } from '@erp/kernel';
import { DomainError } from '@erp/kernel';
import {
  accountSchema,
  rateInputSchema,
  reportingRateSchema,
  rateBookSchema,
  balanceSheetQuerySchema,
  balanceSheetSchema,
  createAccountRequestSchema,
  createFiscalPeriodRequestSchema,
  entityParamsSchema,
  fiscalPeriodParamsSchema,
  fiscalPeriodSchema,
  journalEntrySchema,
  journalIdParamsSchema,
  journalListQuerySchema,
  periodActionRequestSchema,
  postJournalRequestSchema,
  postJournalResponseSchema,
  profitAndLossQuerySchema,
  profitAndLossSchema,
  reverseJournalRequestSchema,
  trialBalanceQuerySchema,
  trialBalanceSchema,
  updateAccountRequestSchema,
  type AuthContext,
  type BalanceSheetQuery,
  type CreateAccountRequest,
  type CreateFiscalPeriodRequest,
  type JournalListQuery,
  type PeriodActionRequest,
  type PostJournalRequest,
  type ProfitAndLossQuery,
  type ReverseJournalRequest,
  type TrialBalanceQuery,
  type UpdateAccountRequest,
} from '@erp/contracts';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import type { FastifyRequest } from 'fastify';
import { FinanceService } from './finance.service.js';

class PostJournalRequestDto extends createZodDto(postJournalRequestSchema) {}
class ReverseJournalRequestDto extends createZodDto(reverseJournalRequestSchema) {}
class JournalIdParamsDto extends createZodDto(journalIdParamsSchema) {}
class JournalListQueryDto extends createZodDto(journalListQuerySchema) {}
class TrialBalanceQueryDto extends createZodDto(trialBalanceQuerySchema) {}
class PostJournalResponseDto extends createZodDto(postJournalResponseSchema) {}
class JournalEntryDto extends createZodDto(journalEntrySchema) {}
class AccountDto extends createZodDto(accountSchema) {}
class CreateAccountRequestDto extends createZodDto(createAccountRequestSchema) {}
class UpdateAccountRequestDto extends createZodDto(updateAccountRequestSchema) {}
class EntityParamsDto extends createZodDto(entityParamsSchema) {}
class TrialBalanceDto extends createZodDto(trialBalanceSchema) {}
class CreateFiscalPeriodRequestDto extends createZodDto(createFiscalPeriodRequestSchema) {}
class PeriodActionRequestDto extends createZodDto(periodActionRequestSchema) {}
class FiscalPeriodParamsDto extends createZodDto(fiscalPeriodParamsSchema) {}
class FiscalPeriodDto extends createZodDto(fiscalPeriodSchema) {}
class RateInputDto extends createZodDto(rateInputSchema) {}
class RateBookDto extends createZodDto(rateBookSchema) {}
class ReportingRateDto extends createZodDto(reportingRateSchema) {}
class ProfitAndLossQueryDto extends createZodDto(profitAndLossQuerySchema) {}
class ProfitAndLossDto extends createZodDto(profitAndLossSchema) {}
class BalanceSheetQueryDto extends createZodDto(balanceSheetQuerySchema) {}
class BalanceSheetDto extends createZodDto(balanceSheetSchema) {}

@ApiTags('finance')
@ApiBearerAuth()
@Controller()
export class FinanceController {
  constructor(private readonly finance: FinanceService) {}

  @Get('accounts')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [AccountDto] })
  accounts(@CurrentAuth() auth: AuthContext) {
    return this.finance.listAccounts(auth);
  }

  @Post('accounts')
  @Roles('tenant_admin')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 201, type: AccountDto })
  createAccount(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateAccountRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.finance.createAccount(
      auth,
      body as CreateAccountRequest,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Patch('accounts/:id')
  @Roles('tenant_admin')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: AccountDto })
  updateAccount(
    @CurrentAuth() auth: AuthContext,
    @Param() params: EntityParamsDto,
    @Body() body: UpdateAccountRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.finance.updateAccount(
      auth,
      params.id,
      body as UpdateAccountRequest,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Post('journals')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiHeader({ name: 'X-Tenant-ID', required: false })
  @Roles('tenant_admin', 'accountant')
  @ZodResponse({ status: 201, type: PostJournalResponseDto })
  postJournal(
    @CurrentAuth() auth: AuthContext,
    @Body() body: PostJournalRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.finance.postJournal(
      auth,
      body as PostJournalRequest,
      idempotencyKey,
      request.correlationId ?? newId(),
    );
  }

  @Get('journals')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [JournalEntryDto] })
  journals(@CurrentAuth() auth: AuthContext, @Query() query: JournalListQueryDto) {
    return this.finance.listJournals(auth, query as JournalListQuery);
  }

  @Get('journals/:id')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: JournalEntryDto })
  async journal(@CurrentAuth() auth: AuthContext, @Param() params: JournalIdParamsDto) {
    const journal = await this.finance.getJournal(auth, params.id);
    if (!journal) {
      throw new DomainError(404, 'JOURNAL_NOT_FOUND', 'Journal entry not found');
    }
    return journal;
  }

  @Post('journals/:id/reverse')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiHeader({ name: 'X-Tenant-ID', required: false })
  @Roles('tenant_admin', 'accountant')
  @ZodResponse({ status: 201, type: PostJournalResponseDto })
  reverse(
    @CurrentAuth() auth: AuthContext,
    @Param() params: JournalIdParamsDto,
    @Body() body: ReverseJournalRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.finance.reverseJournal(
      auth,
      params.id,
      body as ReverseJournalRequest,
      idempotencyKey,
      request.correlationId ?? newId(),
    );
  }

  @Get('trial-balance')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: TrialBalanceDto })
  trialBalance(@CurrentAuth() auth: AuthContext, @Query() query: TrialBalanceQueryDto) {
    return this.finance.getTrialBalance(auth, (query as TrialBalanceQuery).asOf);
  }

  @Get('periods')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [FiscalPeriodDto] })
  periods(@CurrentAuth() auth: AuthContext) {
    return this.finance.listPeriods(auth);
  }

  @Post('periods')
  @Roles('tenant_admin')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 201, type: FiscalPeriodDto })
  createPeriod(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateFiscalPeriodRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.finance.createPeriod(
      auth,
      body as CreateFiscalPeriodRequest,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Post('periods/:id/close')
  @Roles('tenant_admin')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: FiscalPeriodDto })
  closePeriod(
    @CurrentAuth() auth: AuthContext,
    @Param() params: FiscalPeriodParamsDto,
    @Body() body: PeriodActionRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.finance.setPeriodStatus(
      auth,
      params.id,
      'hard_closed',
      (body as PeriodActionRequest).reason,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Post('periods/:id/reopen')
  @Roles('tenant_admin')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: FiscalPeriodDto })
  reopenPeriod(
    @CurrentAuth() auth: AuthContext,
    @Param() params: FiscalPeriodParamsDto,
    @Body() body: PeriodActionRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.finance.setPeriodStatus(
      auth,
      params.id,
      'open',
      (body as PeriodActionRequest).reason,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Get('reports/rates')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: RateBookDto })
  rates(@CurrentAuth() auth: AuthContext) {
    return this.finance.listRates(auth);
  }

  @Post('reports/rates')
  @Roles('tenant_admin')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ZodResponse({ status: 201, type: ReportingRateDto })
  recordRate(
    @CurrentAuth() auth: AuthContext,
    @Body() input: RateInputDto,
    @Headers('idempotency-key') key: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.finance.recordRate(auth, input, key, request.correlationId ?? newId());
  }

  @Get('reports/profit-and-loss')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: ProfitAndLossDto })
  profitAndLoss(@CurrentAuth() auth: AuthContext, @Query() query: ProfitAndLossQueryDto) {
    return this.finance.getProfitAndLoss(auth, query as ProfitAndLossQuery);
  }

  @Get('reports/balance-sheet')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: BalanceSheetDto })
  balanceSheet(@CurrentAuth() auth: AuthContext, @Query() query: BalanceSheetQueryDto) {
    return this.finance.getBalanceSheet(auth, query as BalanceSheetQuery);
  }
}

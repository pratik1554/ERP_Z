import { z } from 'zod';
import { positiveMoneySchema, unsignedMoneySchema } from './money.js';
import { expectedVersionField } from './master-data.js';

const codePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/;

export const employeeStatusSchema = z.enum(['active', 'on_leave', 'terminated']);

export const employeeSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  email: z.email().nullable(),
  phone: z.string().nullable(),
  department: z.string().nullable(),
  designation: z.string().nullable(),
  joinedDate: z.iso.date(),
  monthlyGross: unsignedMoneySchema,
  status: employeeStatusSchema,
  isActive: z.boolean(),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  idempotentReplay: z.boolean().optional(),
});

export const createEmployeeRequestSchema = z.object({
  code: z.string().trim().regex(codePattern, 'Use 1-20 letters, digits, hyphens or underscores'),
  name: z.string().trim().min(1).max(160),
  email: z.email().max(254).nullable(),
  phone: z.string().trim().max(30).nullable(),
  department: z.string().trim().max(80).nullable(),
  designation: z.string().trim().max(80).nullable(),
  joinedDate: z.iso.date(),
  monthlyGross: unsignedMoneySchema,
});

export const updateEmployeeRequestSchema = z.object({
  ...expectedVersionField,
  name: z.string().trim().min(1).max(160).optional(),
  email: z.email().max(254).nullable().optional(),
  phone: z.string().trim().max(30).nullable().optional(),
  department: z.string().trim().max(80).nullable().optional(),
  designation: z.string().trim().max(80).nullable().optional(),
  monthlyGross: unsignedMoneySchema.optional(),
  status: employeeStatusSchema.optional(),
  isActive: z.boolean().optional(),
});

export const leaveTypeSchema = z.enum(['annual', 'sick', 'casual', 'other']);
export const leaveStatusSchema = z.enum(['pending', 'approved', 'rejected']);

export const leaveRequestSchema = z.object({
  id: z.uuid(),
  employeeId: z.uuid(),
  employeeName: z.string(),
  leaveType: leaveTypeSchema,
  fromDate: z.iso.date(),
  toDate: z.iso.date(),
  workdays: z.number().int().positive(),
  reason: z.string(),
  status: leaveStatusSchema,
  decidedBy: z.uuid().nullable(),
  decisionReason: z.string().nullable(),
  createdAt: z.iso.datetime(),
  idempotentReplay: z.boolean().optional(),
});

export const createLeaveRequestRequestSchema = z
  .object({
    employeeId: z.uuid(),
    leaveType: leaveTypeSchema,
    fromDate: z.iso.date(),
    toDate: z.iso.date(),
    reason: z.string().trim().min(3).max(500),
  })
  .superRefine((input, ctx) => {
    if (input.toDate < input.fromDate) {
      ctx.addIssue({ code: 'custom', path: ['toDate'], message: 'End date must not be before start date' });
    }
  });

export const decideLeaveRequestSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  reason: z.string().trim().max(500).nullable(),
});

export const leaveListQuerySchema = z.object({
  status: leaveStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(2147483647).optional(),
});

export const payslipSchema = z.object({
  id: z.uuid(),
  employeeId: z.uuid(),
  employeeCode: z.string(),
  employeeName: z.string(),
  gross: unsignedMoneySchema,
  pf: unsignedMoneySchema,
  esi: unsignedMoneySchema,
  professionalTax: unsignedMoneySchema,
  tds: unsignedMoneySchema,
  net: unsignedMoneySchema,
});

export const payrollStatusSchema = z.enum(['draft', 'posted']);

export const payrollRunSchema = z.object({
  id: z.uuid(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  payDate: z.iso.date().nullable(),
  status: payrollStatusSchema,
  grossTotal: unsignedMoneySchema,
  pfTotal: unsignedMoneySchema,
  esiTotal: unsignedMoneySchema,
  ptTotal: unsignedMoneySchema,
  tdsTotal: unsignedMoneySchema,
  netTotal: unsignedMoneySchema,
  journalEntryId: z.uuid().nullable(),
  postedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  payslips: z.array(payslipSchema),
  idempotentReplay: z.boolean().optional(),
});

export const generatePayrollRequestSchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM'),
});

export const postPayrollRequestSchema = z.object({
  payDate: z.iso.date(),
});

export type Employee = z.infer<typeof employeeSchema>;
export type CreateEmployeeRequest = z.infer<typeof createEmployeeRequestSchema>;
export type UpdateEmployeeRequest = z.infer<typeof updateEmployeeRequestSchema>;
export type LeaveRequest = z.infer<typeof leaveRequestSchema>;
export type CreateLeaveRequestRequest = z.infer<typeof createLeaveRequestRequestSchema>;
export type DecideLeaveRequest = z.infer<typeof decideLeaveRequestSchema>;
export type LeaveListQuery = z.infer<typeof leaveListQuerySchema>;
export type Payslip = z.infer<typeof payslipSchema>;
export type PayrollRun = z.infer<typeof payrollRunSchema>;
export type GeneratePayrollRequest = z.infer<typeof generatePayrollRequestSchema>;
export type PostPayrollRequest = z.infer<typeof postPayrollRequestSchema>;

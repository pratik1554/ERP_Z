export interface FieldViolation {
  path: string;
  code: string;
  message: string;
}

export class DomainError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly violations: FieldViolation[] = [],
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export const databaseErrorCodes: Record<string, { status: number; detail: string }> = {
  TREASURY_ACCESS: { status: 403, detail: 'Only administrators can add accounts. Auditors have read-only access.' },
  TREASURY_INVALID: { status: 422, detail: 'Check statement dates, reference and transaction direction.' },
  TREASURY_DUPLICATE: { status: 409, detail: 'Account code or transfer reference already used.' },
  TREASURY_SEQUENCE: { status: 409, detail: 'Finish the open statement first. Continue from the prior closing date and balance. The first opening must equal the prior book balance.' },
  TREASURY_TOTAL: { status: 422, detail: 'Opening balance plus signed transactions must equal the closing balance.' },
  TREASURY_MATCH: { status: 409, detail: 'Choose an unused line of the same signed amount. Only unmatched drafts can be discarded.' },
  TREASURY_CLOSED: { status: 409, detail: 'Select an open statement for this account.' },
  TREASURY_INCOMPLETE: { status: 409, detail: 'Match every statement row and resolve the difference before finalizing.' },
  MEMBER_ADMIN_REQUIRED: { status: 403, detail: 'Only an administrator can manage users' },
  SELF_CHANGE_FORBIDDEN: { status: 403, detail: 'You cannot change your own access or reset your own account here' },
  MEMBER_NOT_FOUND: { status: 404, detail: 'No eligible user found in this tenant' },
  YEAR_LOCKED: { status: 409, detail: 'Use Year-end to reopen the year and reverse its closing entry.' },
  YEAR_CHANGED: { status: 409, detail: 'The year changed. Refresh and review the new balances.' },
  YEAR_BLOCKED: { status: 422, detail: 'Resolve the year-end checks before proceeding.' },
  CLOSED_PERIOD: { status: 422, detail: 'The business date is not in an open fiscal period' },
  PERIOD_NOT_FOUND: { status: 422, detail: 'No fiscal period contains the business date' },
  UNBALANCED_JOURNAL: { status: 422, detail: 'Total debits must equal total credits and be greater than zero' },
  INVALID_ACCOUNT: { status: 422, detail: 'One or more accounts are invalid or inactive' },
  INVALID_LINES: { status: 422, detail: 'Journal lines are invalid' },
  INVALID_CURRENCY: { status: 422, detail: 'Currency must match the tenant base currency in this slice' },
  JOURNAL_NOT_FOUND: { status: 404, detail: 'Journal entry not found' },
  JOURNAL_ALREADY_REVERSED: { status: 409, detail: 'Journal entry has already been reversed' },
  INVALID_REVERSAL: { status: 422, detail: 'Reversal lines must exactly mirror the original journal' },
  IDEMPOTENCY_CONFLICT: { status: 409, detail: 'The idempotency key was already used with a different request' },
  IDEMPOTENCY_KEY_REQUIRED: { status: 400, detail: 'Supply an Idempotency-Key of up to 128 characters' },
  TENANT_CONTEXT_REQUIRED: { status: 500, detail: 'Tenant database context is missing or invalid' },
  TENANT_NOT_FOUND: { status: 404, detail: 'Tenant not found' },
  ACTOR_NOT_MEMBER: { status: 403, detail: 'The actor is not a member of the tenant' },
  PERIOD_ADMIN_REQUIRED: { status: 403, detail: 'Only a tenant administrator can manage fiscal periods' },
  PERIOD_OVERLAP: { status: 409, detail: 'The fiscal period overlaps an existing period' },
  PERIOD_ALREADY_EXISTS: { status: 409, detail: 'The fiscal period already exists' },
  INVALID_PERIOD_RANGE: { status: 422, detail: 'The fiscal period range is invalid' },
  INVALID_PERIOD_TRANSITION: { status: 422, detail: 'The requested fiscal-period status transition is not permitted' },
  PERIOD_STATUS_UNCHANGED: { status: 409, detail: 'The fiscal period is already in the requested status' },
  EARLIER_PERIOD_OPEN: { status: 422, detail: 'All earlier fiscal periods must be hard closed first' },
  LATER_PERIOD_CLOSED: { status: 422, detail: 'A later fiscal period is closed; reopen it first' },
  CHECKPOINT_ADMIN_REQUIRED: { status: 403, detail: 'Only a tenant administrator can create audit checkpoints' },
  INVALID_CHECKPOINT_DOCUMENT: { status: 422, detail: 'The audit checkpoint document is invalid' },
  INVALID_CHECKPOINT_SIGNATURE: { status: 422, detail: 'The audit checkpoint signature is malformed' },
  CHECKPOINT_SEQUENCE_CONFLICT: { status: 409, detail: 'The audit checkpoint sequence changed while it was being signed' },
  CHECKPOINT_HASH_MISMATCH: { status: 409, detail: 'The audit checkpoint hash does not match the signed document' },
  CHECKPOINT_SNAPSHOT_STALE: { status: 409, detail: 'The audit chain changed while the checkpoint was being signed' },
  AUDIT_CHECKPOINT_APPEND_ONLY: { status: 403, detail: 'Audit checkpoints are append-only' },
  AUDIT_EVENTS_APPEND_ONLY: { status: 403, detail: 'Audit events are append-only' },
  OUTBOX_EVENT_NOT_FOUND: { status: 404, detail: 'Outbox event not found' },
  INVENTORY_WRITE_FORBIDDEN: { status: 403, detail: 'Only administrators and accountants can modify inventory' },
  WAREHOUSE_EXISTS: { status: 409, detail: 'A warehouse with this code already exists' },
  ITEM_EXISTS: { status: 409, detail: 'An item with this SKU already exists' },
  INVALID_WAREHOUSE: { status: 422, detail: 'One or more warehouses are invalid or inactive' },
  INVALID_ITEM: { status: 422, detail: 'One or more items are invalid or inactive' },
  INVALID_STOCK_LINES: { status: 422, detail: 'Stock entry lines are invalid' },
  STOCK_OPENING_REQUIRED: { status: 422, detail: 'An opening valuation is required for existing stock in this warehouse' },
  STOCK_VALUE_RANGE: { status: 422, detail: 'Stock valuation exceeds the supported decimal range' },
  STOCK_DATE_ORDER: { status: 422, detail: 'Stock cannot be posted before the latest movement for this item and warehouse' },
  INSUFFICIENT_STOCK: { status: 422, detail: 'The warehouse does not have enough stock for this entry' },
  PROCUREMENT_WRITE_FORBIDDEN: { status: 403, detail: 'Only administrators and accountants can modify procurement' },
  SUPPLIER_EXISTS: { status: 409, detail: 'A supplier with this code already exists' },
  SUPPLIER_NOT_FOUND: { status: 404, detail: 'Supplier not found' },
  SUPPLIER_INACTIVE: { status: 422, detail: 'The supplier is inactive' },
  PURCHASE_ORDER_NOT_FOUND: { status: 404, detail: 'Purchase order not found' },
  INVALID_EXPECTED_DATE: { status: 422, detail: 'Expected date must not be before the order date' },
  INVALID_PURCHASE_ORDER_LINES: { status: 422, detail: 'Purchase order lines are invalid' },
  PURCHASE_ORDER_NOT_DRAFT: { status: 409, detail: 'Only draft purchase orders can be approved' },
  PURCHASE_ORDER_NOT_CANCELLABLE: { status: 409, detail: 'Only draft or approved purchase orders can be cancelled' },
  PURCHASE_ORDER_NOT_APPROVED: { status: 422, detail: 'Purchase order must be approved before receiving' },
  PURCHASE_ORDER_NOT_RECEIVABLE: { status: 409, detail: 'The purchase order cannot receive more goods in its current status' },
  INVALID_RECEIPT_LINES: { status: 422, detail: 'Goods receipt lines are invalid' },
  OVER_RECEIPT: { status: 422, detail: 'Received quantity exceeds the remaining purchase-order quantity' },
  SALES_WRITE_FORBIDDEN: { status: 403, detail: 'Only administrators and accountants can modify sales' },
  CUSTOMER_EXISTS: { status: 409, detail: 'A customer with this code already exists' },
  CUSTOMER_NOT_FOUND: { status: 404, detail: 'Customer not found' },
  CUSTOMER_INACTIVE: { status: 422, detail: 'The customer is inactive' },
  SALES_ORDER_NOT_FOUND: { status: 404, detail: 'Sales order not found' },
  INVALID_SALES_ORDER_LINES: { status: 422, detail: 'Sales order lines are invalid' },
  SALES_ORDER_NOT_DRAFT: { status: 409, detail: 'Only draft sales orders can be approved' },
  SALES_ORDER_NOT_CANCELLABLE: { status: 409, detail: 'Only draft or approved sales orders can be cancelled' },
  SALES_ORDER_NOT_APPROVED: { status: 422, detail: 'Sales order must be approved before shipping' },
  SALES_ORDER_NOT_SHIPPABLE: { status: 409, detail: 'The sales order cannot ship more goods in its current status' },
  INVALID_SHIPMENT_LINES: { status: 422, detail: 'Shipment lines are invalid' },
  OVER_SHIPMENT: { status: 422, detail: 'Shipped quantity exceeds the remaining sales-order quantity' },
  GOODS_RECEIPT_NOT_FOUND: { status: 404, detail: 'Goods receipt not found' },
  GOODS_RECEIPT_ALREADY_INVOICED: { status: 409, detail: 'This goods receipt has already been invoiced' },
  AP_DATE_ORDER: { status: 422, detail: 'The posting date precedes its source document' },
  INVALID_SUPPLIER_REFERENCE: { status: 422, detail: 'Enter the invoice number from the supplier' },
  SUPPLIER_REFERENCE_EXISTS: { status: 409, detail: 'This supplier invoice number is already posted' },
  GRNI_NOT_MATCHED: { status: 422, detail: 'No matching unreversed credit to 2100 was found for this goods receipt' },
  INVALID_PAYMENT_AMOUNT: { status: 422, detail: 'Enter a positive payment amount with up to six decimal places' },
  PAYMENT_OVERPAYMENT: { status: 422, detail: 'Payment exceeds the outstanding invoice amount' },
  INVOICE_HAS_PAYMENTS: { status: 409, detail: 'An invoice with supplier payments cannot be cancelled' },
  SHIPMENT_NOT_FOUND: { status: 404, detail: 'Shipment not found' },
  SECOND_APPROVER_REQUIRED: { status: 403, detail: 'A different user must approve this order under company policy' },
  CREDIT_LIMIT_EXCEEDED: { status: 409, detail: 'Invoice exceeds the customer credit limit. Collect payment or review the limit.' },
  SHIPMENT_ALREADY_INVOICED: { status: 409, detail: 'This shipment has already been invoiced' },
  INVALID_DUE_DATE: { status: 422, detail: 'Due date must not be before the invoice date' },
  ADJUSTMENT_FORBIDDEN: { status: 403, detail: 'Only administrators and accountants can post adjustments' },
  INVALID_ADJUSTMENT: { status: 422, detail: 'Invalid adjustment quantity, amount or reason' },
  ADJUSTMENT_SOURCE_NOT_FOUND: { status: 404, detail: 'Source line not found' },
  ADJUSTMENT_SOURCE_CHANGED: { status: 409, detail: 'The invoice changed. Refresh the source lines before posting' },
  ADJUSTMENT_DATE: { status: 422, detail: 'Choose a date on or after the source, adjustments and related payments' },
  NOT_RETURNABLE: { status: 422, detail: 'For a service line, issue a financial note' },
  RETURN_EXCEEDS_SOURCE: { status: 422, detail: 'The quantity exceeds the remaining returnable quantity' },
  RETURN_COST_MISSING: { status: 422, detail: 'The original stock valuation is missing or reversed' },
  NOTE_EXCEEDS_SOURCE: { status: 422, detail: 'The note exceeds the remaining invoiced line amount' },
  INVOICE_HAS_ADJUSTMENTS: { status: 409, detail: 'An adjusted invoice cannot be cancelled' },
  TAX_ADMIN_REQUIRED: { status: 403, detail: 'Only tenant administrators can manage tax rates' },
  TAX_CODE_EXISTS: { status: 409, detail: 'This tax code already exists. Schedule a rate on the existing code.' },
  INVALID_TAX_CODE: { status: 422, detail: 'Choose an active tax code for this tenant' },
  TAX_RATE_MISSING: { status: 422, detail: 'The selected code has no tax rate on the invoice date' },
  TAX_RATE_OVERLAP: { status: 409, detail: 'The effective dates overlap an existing tax rate' },
  TAX_RATE_RANGE: { status: 422, detail: 'Check the rate and effective dates. A replacement must start after the open rate.' },
  TAX_REVERSAL_DATE: { status: 422, detail: 'Tax reversal cannot precede the invoice date' },
  TAX_RATE_USED: { status: 409, detail: 'An invoice already uses this rate on or after the requested change date' },
  MASTER_VERSION_CONFLICT: { status: 409, detail: 'This record changed since you loaded it. Refresh and review the latest values.' },
  ACCOUNT_EXISTS: { status: 409, detail: 'An account with this code already exists' },
  ACCOUNT_NOT_FOUND: { status: 404, detail: 'Account not found' },
  ITEM_NOT_FOUND: { status: 404, detail: 'Item not found' },
  WAREHOUSE_NOT_FOUND: { status: 404, detail: 'Warehouse not found' },
  ACCOUNT_ADMIN_REQUIRED: { status: 403, detail: 'Only tenant administrators can manage the chart of accounts' },
  TENANT_ADMIN_REQUIRED: { status: 403, detail: 'Only tenant administrators can change the tenant profile' },
  INVALID_INVOICE_LINES: { status: 422, detail: 'Invoice lines must total more than zero' },
  ACCOUNT_MAPPING_MISSING: { status: 422, detail: 'The tenant chart of accounts is missing a required standard account' },
  INVOICE_NOT_FOUND: { status: 404, detail: 'Invoice not found' },
  INVOICE_NOT_POSTED: { status: 409, detail: 'Only a posted invoice can receive payment' },
  INVOICE_NOT_CANCELLABLE: { status: 409, detail: 'Only a posted invoice can be cancelled' },
  INVOICE_HAS_RECEIPTS: { status: 409, detail: 'An invoice with customer receipts cannot be cancelled' },
  INVALID_RECEIPT_AMOUNT: { status: 422, detail: 'Receipt amount must be greater than zero' },
  RECEIPT_OVERPAYMENT: { status: 422, detail: 'Receipt exceeds the outstanding invoice amount' },
  HR_WRITE_FORBIDDEN: { status: 403, detail: 'Only administrators and accountants can manage HR and payroll' },
  EMPLOYEE_EXISTS: { status: 409, detail: 'An employee with this code already exists' },
  EMPLOYEE_NOT_FOUND: { status: 404, detail: 'Employee not found' },
  INVALID_EMPLOYEE: { status: 422, detail: 'Invalid employee salary or details' },
  LEAVE_NOT_FOUND: { status: 404, detail: 'Leave request not found' },
  LEAVE_NOT_PENDING: { status: 409, detail: 'Only a pending leave request can be decided' },
  INVALID_LEAVE_DATES: { status: 422, detail: 'Leave dates must be a valid range containing at least one working day' },
  PAYROLL_EXISTS: { status: 409, detail: 'A payroll run already exists for this month' },
  PAYROLL_NOT_FOUND: { status: 404, detail: 'Payroll run not found' },
  PAYROLL_NOT_POSTABLE: { status: 409, detail: 'Only a draft payroll run with a positive gross total can be posted' },
  INVALID_PAYROLL_MONTH: { status: 422, detail: 'Payroll month must use YYYY-MM format' },
  MANUFACTURING_WRITE_FORBIDDEN: { status: 403, detail: 'Only administrators and accountants can manage manufacturing' },
  INVALID_BOM_LINES: { status: 422, detail: 'BOM requires a valid finished item and at least one valid component line' },
  BOM_NOT_FOUND: { status: 404, detail: 'Bill of materials not found' },
  INVALID_PRODUCTION_ORDER: { status: 422, detail: 'Invalid production order quantity, warehouse or reason' },
  PRODUCTION_ORDER_NOT_FOUND: { status: 404, detail: 'Production order not found' },
  PRODUCTION_NOT_PLANNED: { status: 409, detail: 'Only a planned production order can be started' },
  PRODUCTION_NOT_IN_PROGRESS: { status: 409, detail: 'Only an in-progress production order can be completed' },
  PRODUCTION_NOT_CANCELLABLE: { status: 409, detail: 'Only a planned production order can be cancelled' },
  INSUFFICIENT_COMPONENTS: { status: 422, detail: 'Not enough component stock in the warehouse' },
  INVALID_COMPLETION: { status: 422, detail: 'Completion requires a positive good quantity, non-negative scrap, a date on or after start, and good + scrap equal to the ordered quantity' },
};

export function isDatabaseError(error: unknown): error is { code: string; message: string } {
  return typeof error === 'object' && error !== null && 'code' in error && 'message' in error;
}

export function mapDatabaseError(error: unknown): never {
  if (isDatabaseError(error)) {
    const code = error.message.trim().split('\n')[0] ?? '';
    const mapped = databaseErrorCodes[code];
    if (mapped) {
      throw new DomainError(mapped.status, code, mapped.detail);
    }
    if (error.code === '23505') {
      throw new DomainError(409, 'UNIQUE_CONSTRAINT_VIOLATION', 'The operation conflicts with an existing record');
    }
    if (error.code === '23P01') {
      throw new DomainError(409, 'PERIOD_OVERLAP', 'The fiscal period overlaps an existing period');
    }
    if (error.code === '42501') {
      throw new DomainError(403, 'DATABASE_PERMISSION_DENIED', 'The operation is not permitted');
    }
    // Lock waits and idle-in-transaction limits are session settings on the
    // application roles. A timed-out write is safe to retry: nothing committed.
    if (error.code === '55P03' || error.code === '25P03') {
      throw new DomainError(503, 'DATABASE_BUSY', 'The database is busy. Retry the request');
    }
    if (error.code === '57014') {
      throw new DomainError(503, 'STATEMENT_TIMEOUT', 'The database statement timed out. Retry the request');
    }
  }
  throw error;
}

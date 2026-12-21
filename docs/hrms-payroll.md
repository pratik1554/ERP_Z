# HR & payroll

Migration `022_hrms.ts` adds employees, leave requests and a monthly payroll
run that posts one balanced journal. Open **HR & Payroll** in the workspace.

## Employees

- Unique employee code, name, contact details, department, designation, joined
  date, monthly gross and status (`active`, `on_leave`, `terminated`).
- Updates require the loaded `expectedVersion`; stale writes return
  `409 MASTER_VERSION_CONFLICT`. Every change is audited with before/after
  snapshots.

## Leave

- Types: annual, sick, casual, other.
- Working days are counted Monday–Friday in the database; a range with no
  working days is rejected.
- Requests start `pending` and can be approved or rejected once
  (`LEAVE_NOT_PENDING` afterwards). Leave balances are not tracked yet — the
  approved record is the source of truth for absence reporting.

## Payroll

Generate a run for a month (`YYYY-MM`) to snapshot payslips for every active
employee who joined on or before month-end. Simplified statutory deductions
(FY2024-25 new-regime parameters, stated assumptions):

- **PF:** 12% of gross, capped at ₹1,800/month.
- **ESI:** 0.75% when gross ≤ ₹21,000.
- **Professional tax:** ₹200 when gross ≥ ₹7,500.
- **TDS:** annualised slabs with the ₹75,000 standard deduction and the
  section 87A rebate up to ₹7 lakh taxable income, divided by 12 and capped so
  net pay never goes below zero.

Posting a draft run debits **5400 Salaries and wages** for the gross total and
credits **2050 PF payable**, **2060 ESI payable**, **2070 Professional tax
payable**, **2080 TDS payable** and **1010 Operating bank** for the net. One
run exists per month and can be posted once; retries replay the stored result.

Boundaries: no attendance pro-rating, loans/advances, arrears, overtime or
statutory filing yet — gross is the employee's monthly gross as maintained.

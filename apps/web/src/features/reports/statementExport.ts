import type { BalanceSheet, ProfitAndLoss } from '@erp/contracts';

export function statementRows(report: ProfitAndLoss | BalanceSheet) {
  const income = 'revenue' in report;
  const accounts = income
    ? [...report.revenue, ...report.expenses]
    : [...report.assets, ...report.liabilities, ...report.equity];
  return [
    ['Report', income ? 'Profit and loss' : 'Balance sheet'],
    income ? ['From', report.from, 'To', report.to] : ['As of', report.asOf],
    ['Currency', report.currency, 'Base', report.baseCurrency, 'Rate method', report.rateMethod],
    ['Type', 'Code', 'Account', 'Amount'],
    ...accounts.map((r) => [r.type, r.code, r.name, r.amount]),
    [],
    ...Object.entries(report.totals).map(([key, value]) => [key, value]),
    ...(!income
      ? [
          ['Current earnings', report.currentEarnings],
          ['Balanced', report.balanced ? 'Yes' : 'No'],
        ]
      : []),
    [],
    ['Effective from', 'Target units per base unit', 'Source', 'Recorded at', 'Rate ID'],
    ...report.rates.map((r) => [r.effectiveFrom, r.rate, r.source, r.recordedAt, r.id]),
  ];
}

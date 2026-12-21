import { type BankWorkspace } from '@erp/contracts';

export type Report = NonNullable<BankWorkspace['report']>;
export type Line = Report['rows'][number];
export type Dialog =
  'account' | 'transfer' | 'import' | 'match' | 'fee' | 'interest' | 'discard' | 'finalize';
export const label = (a: BankWorkspace['accounts'][number]) => a.code + ' · ' + a.name;

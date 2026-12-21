import { useState } from 'react';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type JournalEntry, type PostJournalRequest, type PostJournalResponse } from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { usePostingKey } from '../../utils/idempotency';
import { yearEnd } from '../../utils/dates';

export function useLedgerWorkspace(tenantId: string) {
  const queryClient = useQueryClient();
  const [proof, setProof] = useState<PostJournalResponse>();
  const [inspectTarget, setInspectTarget] = useState<JournalEntry>();
  const [reverseTarget, setReverseTarget] = useState<JournalEntry>();
  const [asOfDraft, setAsOfDraft] = useState(yearEnd);
  const [asOf, setAsOf] = useState(yearEnd);
  const postKey = usePostingKey();
  const reverseKey = usePostingKey();

  const invalidateFinance = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['trial-balance'] }),
      queryClient.invalidateQueries({ queryKey: ['journals'] }),
      queryClient.invalidateQueries({ queryKey: ['profit-and-loss'] }),
      queryClient.invalidateQueries({ queryKey: ['balance-sheet'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-integrity'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-events'] }),
    ]);
  };

  const accountsQuery = useQuery({
    queryKey: ['accounts', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/accounts');
      if (error) throw error;
      return data;
    },
  });

  const trialBalanceQuery = useQuery({
    queryKey: ['trial-balance', tenantId, asOf],
    queryFn: async () => {
      const { data, error } = await api.GET('/trial-balance', {
        params: { query: { asOf } },
      });
      if (error) throw error;
      return data;
    },
  });

  const journalsQuery = useQuery({
    queryKey: ['journals', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/journals', {
        params: { query: { limit: 25 } },
      });
      if (error) throw error;
      return data;
    },
  });

  const postMutation = useMutation({
    mutationFn: async (input: PostJournalRequest) => {
      const { data, error } = await api.POST('/journals', {
        params: { header: { 'Idempotency-Key': postKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      postKey.rotate();
      setProof(data);
      await invalidateFinance();
      notifications.show({
        color: 'green',
        title: 'Journal posted',
        message: `Entry ${data.journal.entryNumber} is balanced`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Posting failed', message: errorMessage(error) });
    },
  });

  const reverseMutation = useMutation({
    mutationFn: async (input: { journal: JournalEntry; businessDate: string; reason: string }) => {
      const { data, error } = await api.POST('/journals/{id}/reverse', {
        params: {
          path: { id: input.journal.id },
          header: { 'Idempotency-Key': reverseKey.current() },
        },
        body: { businessDate: input.businessDate, reason: input.reason },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      reverseKey.rotate();
      setReverseTarget(undefined);
      setProof(data);
      await invalidateFinance();
      notifications.show({
        color: 'green',
        title: 'Journal reversed',
        message: `Reversal entry ${data.journal.entryNumber} was created`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Reversal failed', message: errorMessage(error) });
    },
  });

  const accounts = accountsQuery.data ?? [];
  const trialBalance = trialBalanceQuery.data;
  const journals = journalsQuery.data ?? [];
  const reversedEntryIds = new Set(
    journals.flatMap((journal) => (journal.reversesEntryId ? [journal.reversesEntryId] : [])),
  );

  return {
    proof,
    inspectTarget,
    setInspectTarget,
    reverseTarget,
    setReverseTarget,
    asOfDraft,
    setAsOfDraft,
    asOf,
    setAsOf,
    accountsQuery,
    trialBalanceQuery,
    journalsQuery,
    postMutation,
    reverseMutation,
    accounts,
    trialBalance,
    journals,
    reversedEntryIds,
  };
}

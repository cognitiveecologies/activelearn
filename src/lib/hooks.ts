import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import * as api from './api.ts';
import type { Settings } from '../../shared/types.ts';

/** React Query wrappers over api.ts. Nothing else calls fetch. */

function refreshEverything(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: ['state'] });
  void client.invalidateQueries({ queryKey: ['decks'] });
  // Prefix match: catches every ['deck', id] regardless of which deck.
  void client.invalidateQueries({ queryKey: ['deck'] });
  void client.invalidateQueries({ queryKey: ['triage'] });
  void client.invalidateQueries({ queryKey: ['items'] });
}

export const useAppState = () => useQuery({ queryKey: ['state'], queryFn: api.getState });
export const useHealth = () =>
  useQuery({ queryKey: ['health'], queryFn: api.getHealth, refetchOnWindowFocus: true });
export const useDecks = () => useQuery({ queryKey: ['decks'], queryFn: api.getDecks });

export const useDeck = (id: string | undefined) =>
  useQuery({ queryKey: ['deck', id], queryFn: () => api.getDeck(id!), enabled: Boolean(id) });

export const useItems = (params: Record<string, string | number | undefined>) =>
  useQuery({ queryKey: ['items', params], queryFn: () => api.getItems(params) });

export const useTriage = (filter: api.TriageFilter = {}, limit = 200) =>
  useQuery({ queryKey: ['triage', filter, limit], queryFn: () => api.getTriage(filter, limit) });

export const useTriageCount = (filter: api.TriageFilter = {}) =>
  useQuery({ queryKey: ['triage', 'count', filter], queryFn: () => api.getTriageCount(filter) });

export const useTrends = (params: { window?: string; classId?: string; deckId?: string }) =>
  useQuery({ queryKey: ['trends', params], queryFn: () => api.getTrends(params) });

export function useCreateDeck() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => api.createDeck(body),
    onSuccess: () => refreshEverything(client),
  });
}

export function useCreateUnit() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { deckId: string; name: string }) => api.createUnit(body),
    onSuccess: () => refreshEverything(client),
  });
}

export function useRenameUnit() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (args: { id: string; name: string }) => api.renameUnit(args.id, args.name),
    onSuccess: () => refreshEverything(client),
  });
}

export function useDeleteUnit() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteUnit(id),
    onSuccess: () => refreshEverything(client),
  });
}

export function useImportCsv() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: Parameters<typeof api.importCsv>[0]) => api.importCsv(body),
    onSuccess: () => refreshEverything(client),
  });
}

export function useTriageDecision() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (args: { id: string; action: 'promote' | 'reject'; edits?: Record<string, unknown> }) => {
      if (args.action === 'promote') await api.promoteCandidate(args.id, args.edits);
      else await api.rejectCandidate(args.id);
    },
    onSuccess: () => refreshEverything(client),
  });
}

export function useBulkTriage() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (args: { ids?: string[]; all?: boolean; filter?: api.TriageFilter; action: 'promote' | 'reject' }) =>
      args.all ? api.bulkTriageAll(args.action, args.filter) : api.bulkTriage(args.ids ?? [], args.action),
    onSuccess: () => refreshEverything(client),
  });
}

export function useSaveSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<Settings>) => api.saveSettings(patch),
    onSuccess: () => refreshEverything(client),
  });
}

export function useSyncClasses() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => api.syncClasses(),
    onSuccess: () => refreshEverything(client),
  });
}

export function useItemAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (args: { id: string; action: 'reset' | 'archive' }) => {
      if (args.action === 'reset') await api.resetItem(args.id);
      else await api.archiveItem(args.id);
    },
    onSuccess: () => refreshEverything(client),
  });
}

export function useExtractProse() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: Parameters<typeof api.extractFromProse>[0]) => api.extractFromProse(body),
    onSuccess: () => refreshEverything(client),
  });
}

export function useDraftQuickAdd() {
  return useMutation({ mutationFn: (body: Parameters<typeof api.draftQuickAdd>[0]) => api.draftQuickAdd(body) });
}

export function useSaveQuickAdd() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: Parameters<typeof api.saveQuickAdd>[0]) => api.saveQuickAdd(body),
    onSuccess: () => refreshEverything(client),
  });
}

export function useCreateDomain() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api.createDomain(name),
    onSuccess: () => refreshEverything(client),
  });
}

export function useRenameDomain() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (args: { id: string; name: string }) => api.renameDomain(args.id, args.name),
    onSuccess: () => refreshEverything(client),
  });
}

export function useDeleteDomain() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteDomain(id),
    onSuccess: () => refreshEverything(client),
  });
}

/** Move a deck into a domain, or out of one (null = unsorted). */
export function useMoveDeck() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (args: { id: string; domainId: string | null }) => api.updateDeck(args.id, { domainId: args.domainId }),
    onSuccess: () => refreshEverything(client),
  });
}

/* The document parser */

const RUNNING = new Set(['surveying', 'synthesizing', 'writing']);

export const useParseJobs = () =>
  useQuery({
    queryKey: ['parse-jobs'],
    queryFn: api.getParseJobs,
    refetchInterval: (query) => (query.state.data?.some((j) => RUNNING.has(j.status)) ? 4000 : false),
  });

/** Polls while the job is working, and stops once it waits on the learner or is done. */
export const useParseJob = (id: string | undefined) =>
  useQuery({
    queryKey: ['parse-job', id],
    queryFn: () => api.getParseJob(id!),
    enabled: Boolean(id),
    refetchInterval: (query) => (query.state.data && RUNNING.has(query.state.data.status) ? 2000 : false),
  });

export function useParseAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (args: { id: string; action: 'start' | 'resume' | 'cancel' }) =>
      args.action === 'start'
        ? api.startParseJob(args.id)
        : args.action === 'resume'
          ? api.resumeParseJob(args.id)
          : api.cancelParseJob(args.id),
    onSuccess: (job) => {
      client.setQueryData(['parse-job', job.id], job);
      void client.invalidateQueries({ queryKey: ['parse-jobs'] });
    },
  });
}

export function useConfirmParse() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (args: { id: string; confirmation: Parameters<typeof api.confirmParseJob>[1] }) =>
      api.confirmParseJob(args.id, args.confirmation),
    onSuccess: (job) => {
      client.setQueryData(['parse-job', job.id], job);
      refreshEverything(client);
      void client.invalidateQueries({ queryKey: ['parse-jobs'] });
    },
  });
}

export function usePrepareDocument() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (args: { file: File } | { text: string; sourceName: string | null }) =>
      'file' in args ? api.uploadDocument(args.file) : api.prepareText(args.text, args.sourceName),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['parse-jobs'] }),
  });
}

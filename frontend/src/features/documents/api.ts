import { api, qs } from '@/api/api';

export type IndexedFolder = {
  path: string; status: 'waiting' | 'indexing' | 'ready'; done: number; total: number; files: number; damaged: boolean; note: string; at: string | null;
}; // prettier-ignore
export type Overview = {
  folders: IndexedFolder[]; not_indexed: string[]; failed: { path: string; name: string; error: string }[];
  last: { looked: number; changed: number; skipped: number; failed: number }; meaning: string; revision: number;
}; // prettier-ignore
export type Source = { number: number; id: number; name: string; path: string; folder: string; place: string; modified: string; text: string; marks: [number, number][] }; // prettier-ignore
export type Answer = {
  id: string; question: string; at: string; found: boolean; claims: { text: string; source: number | null }[]; sources: Source[]; clashes: string[]; why: string;
}; // prettier-ignore
export type Side = { quote: string; name: string; path: string; modified: string; chunk: number };
export type Contradiction = {
  id: string;
  topic: string;
  a: Side;
  b: Side;
  choice: '' | 'a' | 'b' | 'ignored';
  at: string;
};
export type Passage = { parts: { id: number; text: string }[]; chunk: number; name: string; path: string; parent: string; modified: string; place: string }; // prettier-ignore
export type Quality = {
  questions: { id: string; question: string; expected: string }[];
  runs: {
    id: number;
    at: string;
    score: number;
    results: Record<string, boolean>;
    setup: string;
    changed: string;
  }[];
};

export const documentsApi = api.injectEndpoints({
  endpoints: (b) => ({
    documents: b.query<Overview, void>({ query: () => '/documents', providesTags: ['Documents'] }),
    indexFolder: b.mutation<{ job: number }, { folder: string; repair?: boolean }>({
      query: (body) => ({ url: '/documents/index', method: 'POST', body }),
      invalidatesTags: ['Documents', 'Jobs'],
    }),
    dropIndex: b.mutation<unknown, string>({
      query: (folder) => ({ url: `/documents/index${qs({ folder })}`, method: 'DELETE' }),
      invalidatesTags: ['Documents'],
    }),
    answers: b.query<{ items: Answer[] }, void>({
      query: () => '/documents/answers',
      providesTags: [{ type: 'Documents', id: 'answers' }, 'Folders'],
    }),
    ask: b.mutation<Answer, string>({
      query: (question) => ({ url: '/documents/ask', method: 'POST', body: { question }, timeout: 180_000 }),
      invalidatesTags: (r) =>
        r ? [{ type: 'Documents', id: 'answers' }, { type: 'Documents', id: 'clashes' }, 'Usage'] : [],
    }),
    passage: b.query<Passage, number>({
      query: (id) => `/documents/passages/${id}`,
      providesTags: ['Documents'],
    }),
    contradictions: b.query<{ items: Contradiction[] }, void>({
      query: () => '/documents/contradictions',
      providesTags: [{ type: 'Documents', id: 'clashes' }, 'Folders'],
    }),
    decide: b.mutation<unknown, { id: string; choice: Contradiction['choice'] }>({
      query: ({ id, choice }) => ({
        url: `/documents/contradictions/${id}`,
        method: 'PUT',
        body: { choice },
      }),
      invalidatesTags: [{ type: 'Documents', id: 'clashes' }],
    }),
    quality: b.query<Quality, void>({
      query: () => '/documents/quality',
      providesTags: [{ type: 'Documents', id: 'quality' }],
    }),
    addQuestion: b.mutation<unknown, { question: string; expected: string }>({
      query: (body) => ({ url: '/documents/questions', method: 'POST', body }),
      invalidatesTags: (r) => (r ? [{ type: 'Documents', id: 'quality' }] : []),
    }),
    dropQuestion: b.mutation<unknown, string>({
      query: (id) => ({ url: `/documents/questions/${id}`, method: 'DELETE' }),
      invalidatesTags: [{ type: 'Documents', id: 'quality' }],
    }),
    runQuestions: b.mutation<Quality, void>({
      query: () => ({ url: '/documents/quality/run', method: 'POST', timeout: 120_000 }),
      invalidatesTags: [{ type: 'Documents', id: 'quality' }],
    }),
  }),
});
export const {
  useDocumentsQuery, useIndexFolderMutation, useDropIndexMutation, useAnswersQuery, useAskMutation, usePassageQuery, useContradictionsQuery,
  useDecideMutation, useQualityQuery, useAddQuestionMutation, useDropQuestionMutation, useRunQuestionsMutation,
} = documentsApi; // prettier-ignore

/* Sends files piece by piece, outside any screen, so an upload goes on while the user works elsewhere. */
import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { asProblem, call } from '@/api/http';
import { uploadsApi, type Upload } from '@/features/uploads/api';
import type { AppThunk } from './index';

const uploads = createSlice({
  name: 'uploads',
  /** Bytes the backend has, for uploads running in this window. */
  initialState: {} as Record<string, number>,
  reducers: {
    moved(state, a: PayloadAction<{ id: string; received: number }>) {
      state[a.payload.id] = a.payload.received;
    },
    left(state, a: PayloadAction<string>) {
      delete state[a.payload];
    },
  },
});
const { moved, left } = uploads.actions;
export default uploads.reducer;

const PIECE = 1024 * 1024;
const files = new Map<string, File>();
const running = new Map<string, AbortController>();
export const hasFile = (id: string) => files.has(id);
const refresh = uploadsApi.util.invalidateTags(['Uploads', 'Jobs', 'Status', 'Documents', 'Files']);

const send =
  (u: Upload): AppThunk<Promise<void>> =>
  async (dispatch) => {
    const file = files.get(u.id);
    if (!file || running.has(u.id)) return;
    const control = new AbortController();
    running.set(u.id, control);
    let at = u.received;
    let tries = 0;
    dispatch(moved({ id: u.id, received: at }));
    while (at < file.size) {
      try {
        const r = await call(`/uploads/${u.id}?offset=${at}`, {
          method: 'PUT',
          body: file.slice(at, at + PIECE),
          signal: control.signal,
          timeout: 60_000,
        });
        at = ((await r.json()) as Upload).received;
        tries = 0;
        dispatch(moved({ id: u.id, received: at }));
      } catch (e) {
        const p = asProblem(e);
        // The backend knows best how much it has.
        if (p.code === 'wrong_offset') at = Number(p.details?.['received'] ?? 0);
        else if ((p.kind === 'offline' || p.kind === 'slow') && ++tries <= 5)
          await new Promise((x) => setTimeout(x, 1000 * tries));
        else break;
      }
    }
    running.delete(u.id);
    if (at >= file.size) files.delete(u.id);
    dispatch(left(u.id));
    dispatch(refresh);
  };

/** Returns the uploads, also those the backend refused. */
export const addFiles =
  (list: File[]): AppThunk<Promise<Upload[]>> =>
  async (dispatch) => {
    const out: Upload[] = [];
    for (const file of list) {
      const r = await dispatch(
        uploadsApi.endpoints.startUpload.initiate({ name: file.name, size: file.size }),
      );
      if (!r.data) throw asProblem(r.error);
      out.push(r.data);
      if (r.data.status !== 'uploading') continue;
      files.set(r.data.id, file);
      void dispatch(send(r.data));
    }
    return out;
  };
export const pauseUpload =
  (id: string): AppThunk<Promise<void>> =>
  async (dispatch) => {
    running.get(id)?.abort();
    await dispatch(uploadsApi.endpoints.pauseUpload.initiate(id));
  };
/** After a reload the browser no longer has the file, so the user picks it once more. */
export const resumeUpload =
  (u: Upload, file?: File): AppThunk<boolean> =>
  (dispatch) => {
    if (file && (file.name !== u.name || file.size !== u.size)) return false;
    if (file) files.set(u.id, file);
    void dispatch(send(u));
    return true;
  };
export const cancelUpload =
  (id: string): AppThunk<Promise<void>> =>
  async (dispatch) => {
    running.get(id)?.abort();
    files.delete(id);
    await dispatch(uploadsApi.endpoints.cancelUpload.initiate(id));
  };

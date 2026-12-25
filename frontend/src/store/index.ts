import { combineReducers, configureStore, type ThunkAction, type UnknownAction } from '@reduxjs/toolkit';
import { useCallback } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { api } from '@/api/api';
import live from './live';
import session, { toast, type Toast } from './session';
import uploads from './uploads';

const reducer = combineReducers({ session, live, uploads, [api.reducerPath]: api.reducer });
export type State = ReturnType<typeof reducer>;

export const makeStore = () => configureStore({ reducer, middleware: (d) => d().concat(api.middleware) });
export const store = makeStore();
export type Store = ReturnType<typeof makeStore>;
export type Dispatch = Store['dispatch'];
export type AppThunk<R = void> = ThunkAction<R, State, unknown, UnknownAction>;
export const useAppDispatch = useDispatch.withTypes<Dispatch>();
export const useAppSelector = useSelector.withTypes<State>();

export function useToast() {
  const dispatch = useAppDispatch();
  return useCallback(
    (tone: Toast['tone'], text: string, more?: { link: string; action: string }) =>
      void dispatch(toast({ tone, text, ...more })),
    [dispatch],
  );
}

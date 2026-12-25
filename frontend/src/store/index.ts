import { combineReducers, configureStore } from '@reduxjs/toolkit';
import { useDispatch, useSelector } from 'react-redux';
import { api } from '@/api/api';
import session, { toast, type Toast } from './session';

const reducer = combineReducers({ session, [api.reducerPath]: api.reducer });
export type State = ReturnType<typeof reducer>;

export const makeStore = () => configureStore({ reducer, middleware: (d) => d().concat(api.middleware) });
export const store = makeStore();
export type Store = ReturnType<typeof makeStore>;
export type Dispatch = Store['dispatch'];
export const useAppDispatch = useDispatch.withTypes<Dispatch>();
export const useAppSelector = useSelector.withTypes<State>();

export function useToast() {
  const dispatch = useAppDispatch();
  return (tone: Toast['tone'], text: string, more?: { link: string; action: string }) =>
    void dispatch(toast({ tone, text, ...more }));
}

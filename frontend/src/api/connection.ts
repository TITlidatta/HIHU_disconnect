/* Where the backend is, and the token. The token lives in sessionStorage: it survives a reload,
   is gone when the tab closes, is never shared with other tabs, and never enters Redux, a URL or a log. */
const ADDRESS = 'lumi.address';
const TOKEN = 'lumi.token';

const servedByLumi = () => location.port !== '5173' && ['127.0.0.1', 'localhost'].includes(location.hostname);
export const defaultAddress = () => (servedByLumi() ? location.host : '127.0.0.1:8000');
export const getAddress = () => localStorage.getItem(ADDRESS) ?? defaultAddress();
export const getToken = () => sessionStorage.getItem(TOKEN);
export function saveConnection(address: string, token: string) {
  localStorage.setItem(ADDRESS, address);
  sessionStorage.setItem(TOKEN, token);
}
export const forgetToken = () => sessionStorage.removeItem(TOKEN);

/** Lumi is local only: any other host is refused before a request is made. */
export const isLocalAddress = (address: string) => /^(127\.0\.0\.1|localhost):\d{2,5}$/.test(address);

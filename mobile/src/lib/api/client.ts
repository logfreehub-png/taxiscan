import AsyncStorage from "@react-native-async-storage/async-storage";
import { API_URL } from "./config";

const ACCESS_KEY = "tn_access";
const REFRESH_KEY = "tn_refresh";

// Token xotirada ham saqlanadi — har so'rovda AsyncStorage o'qimaslik uchun
let accessTokenCache: string | null = null;

export async function getAccessToken(): Promise<string | null> {
  if (accessTokenCache) return accessTokenCache;
  accessTokenCache = await AsyncStorage.getItem(ACCESS_KEY);
  return accessTokenCache;
}

export async function setTokens(access: string, refresh?: string) {
  accessTokenCache = access;
  await AsyncStorage.setItem(ACCESS_KEY, access);
  if (refresh) await AsyncStorage.setItem(REFRESH_KEY, refresh);
}

export async function clearTokens() {
  accessTokenCache = null;
  await AsyncStorage.multiRemove([ACCESS_KEY, REFRESH_KEY]);
}

/**
 * Server "session_revoked" qaytarsa (akkauntga boshqa qurilmadan kirilgan) —
 * ilova ildizida ro'yxatdan o'tgan tutqich chaqiriladi va foydalanuvchi chiqariladi.
 */
let sessionRevokedHandler: ((message: string) => void) | null = null;
export function onSessionRevoked(fn: ((message: string) => void) | null) {
  sessionRevokedHandler = fn;
}
function checkRevoked(status: number, data: any) {
  if (status === 401 && data && typeof data === "object" && data.code === "session_revoked") {
    sessionRevokedHandler?.(data.detail || "Akkauntingizga boshqa qurilmadan kirildi.");
  }
}

export class ApiError extends Error {
  status: number;
  data: any;
  constructor(status: number, data: any) {
    super(typeof data === "string" ? data : data?.detail || `HTTP ${status}`);
    this.status = status;
    this.data = data;
  }
}

interface Options {
  method?: string;
  body?: any;
  auth?: boolean;
  headers?: Record<string, string>;
  /** So'rov shu vaqtdan oshsa bekor qilinadi (ms). Standart — 30 s. */
  timeoutMs?: number;
  /** Tashqaridan bekor qilish (masalan, eskirgan narx so'rovi). */
  signal?: AbortSignal;
}

/** Standart so'rov muddati — avval cheksiz edi (server javob bermasa ekran abadiy "yuklanmoqda"). */
export const DEFAULT_TIMEOUT_MS = 30_000;

/** So'rov bekor qilinganmi (timeout emas, chaqiruvchining o'zi bekor qilgan). */
export function isAbortError(e: any): boolean {
  return e instanceof ApiError && e.status === -1;
}

/** fetch + timeout + tashqi bekor qilish. */
async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<Response> {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener("abort", onAbort);
  }
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } catch {
    if (timedOut) {
      throw new ApiError(0, { detail: "Server javob bermadi. Qaytadan urinib ko'ring." });
    }
    if (signal?.aborted) throw new ApiError(-1, { detail: "Bekor qilindi" });
    // Tarmoq xatosi (backend o'chiq yoki IP noto'g'ri)
    throw new ApiError(0, { detail: "Serverga ulanib bo'lmadi. Internetni tekshiring." });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function api<T = any>(path: string, options: Options = {}): Promise<T> {
  const { auth = true, headers = {}, method = "GET", body, timeoutMs = DEFAULT_TIMEOUT_MS, signal } = options;

  const finalHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    ...headers,
  };

  if (auth) {
    const token = await getAccessToken();
    if (token) finalHeaders.Authorization = `Bearer ${token}`;
  }

  const url = path.startsWith("http") ? path : `${API_URL}${path}`;

  const res = await fetchWithTimeout(
    url,
    {
      method,
      headers: finalHeaders,
      body: body != null ? JSON.stringify(body) : undefined,
    },
    timeoutMs,
    signal
  );

  let data: any = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!res.ok) {
    if (auth) checkRevoked(res.status, data);
    throw new ApiError(res.status, data);
  }
  return data as T;
}

export const apiGet = <T = any>(path: string, opts?: Options) =>
  api<T>(path, { ...opts, method: "GET" });

export const apiPost = <T = any>(path: string, body?: any, opts?: Options) =>
  api<T>(path, { ...opts, method: "POST", body });

export const apiPatch = <T = any>(path: string, body?: any, opts?: Options) =>
  api<T>(path, { ...opts, method: "PATCH", body });

export const apiDelete = <T = any>(path: string, opts?: Options) =>
  api<T>(path, { ...opts, method: "DELETE" });

/** Multipart (FormData) yuborish — masalan avatar rasm. Content-Type ni o'rnatmaymiz. */
export async function apiUpload<T = any>(
  path: string,
  form: FormData,
  method: "POST" | "PATCH" = "PATCH"
): Promise<T> {
  const url = path.startsWith("http") ? path : `${API_URL}${path}`;
  const token = await getAccessToken();
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  // Rasm yuklash sekin tarmoqda uzoqroq davom etishi mumkin
  const res = await fetchWithTimeout(url, { method, headers, body: form }, 60_000);

  let data: any = null;
  const text = await res.text();
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  if (!res.ok) {
    checkRevoked(res.status, data);
    throw new ApiError(res.status, data);
  }
  return data as T;
}

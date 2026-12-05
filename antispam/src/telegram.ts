export class TelegramError extends Error {
  constructor(public code: string, public retryAfter = 0) { super(code); }
}
export type TelegramCall = <T = unknown>(method: string, data?: Record<string, unknown>) => Promise<T>;
export function telegram(token: string): TelegramCall {
  return async <T>(method: string, data: Record<string, unknown> = {}): Promise<T> => {
    let response: Response;
    try {
      response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(data),
        signal: AbortSignal.timeout(7000), redirect: 'error'
      });
    } catch { throw new TelegramError('network_or_timeout'); }
    let payload: {ok?: boolean; result?: T; error_code?: number; parameters?: {retry_after?: number}};
    try { payload = await response.json() as typeof payload; }
    catch { throw new TelegramError(`http_${response.status}_invalid_json`); }
    if (!response.ok || payload.ok !== true) {
      const code = payload.error_code ?? response.status;
      throw new TelegramError(`telegram_${code}`, Number(payload.parameters?.retry_after ?? 0));
    }
    return payload.result as T;
  };
}
export function safeCode(error: unknown): string {
  return error instanceof TelegramError ? error.code : 'internal_error';
}

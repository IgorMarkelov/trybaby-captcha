export class TelegramError extends Error {
  constructor(public code: string, public retryAfter = 0) { super(code); }
}
export type TelegramCall = <T = unknown>(method: string, data?: Record<string, unknown>) => Promise<T>;
export function telegram(token: string): TelegramCall {
  return async <T>(method: string, data: Record<string, unknown> = {}): Promise<T> => {
    let response: Response;
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), method === 'answerChatJoinRequestQuery' ? 3500 : 7000);
    try {
      response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(data),
        signal: controller.signal, redirect: 'manual'
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : '';
      const reason = controller.signal.aborted ? 'timeout'
        : /network connection lost|connection reset|ECONNRESET/i.test(detail) ? 'connection_lost'
        : /DNS|ENOTFOUND|resolve host/i.test(detail) ? 'dns'
        : /TLS|SSL|certificate/i.test(detail) ? 'tls'
        : /redirect/i.test(detail) ? 'redirect'
        : /invalid URL|parse URL/i.test(detail) ? 'invalid_url'
        : /refused|disallowed|blocked/i.test(detail) ? 'connection_refused_or_blocked'
        : 'other_fetch_error';
      console.error(JSON.stringify({
        status: 'telegram_fetch_error', method, reason,
        elapsed_ms: Date.now() - started,
        token_format_ok: /^\d+:[A-Za-z0-9_-]+$/.test(token)
      }));
      throw new TelegramError('network_or_timeout');
    } finally { clearTimeout(timer); }
    if (response.status >= 300 && response.status < 400) {
      console.error(JSON.stringify({
        status: 'telegram_unexpected_redirect',
        method,
        http_status: response.status
      }));
      throw new TelegramError(`telegram_${response.status}`);
    }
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

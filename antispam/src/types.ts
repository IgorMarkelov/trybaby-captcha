// Minimal structural subset of the Workers D1 API used by this project.
export interface Statement {
  bind(...values: (string | number | null)[]): Statement;
  run(): Promise<{success: boolean; meta: {changes?: number}}>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{results: T[]}>;
}
export interface Database { prepare(sql: string): Statement }
export interface Env {
  DB: Database; BOT_TOKEN: string; WEBHOOK_SECRET: string;
  TRUSTED_MAIN_LINK: string; TRUSTED_MODAL_LINK: string;
  GROUP_ID: string; GROUP_USERNAME: string; BOT_ID: string; BOT_USERNAME: string;
  APPROVAL_MODE: string; REPORT_TZ: string; RETENTION_DAYS: string;
}
export interface User { id: number; is_bot?: boolean }
export interface Chat { id: number; type?: string; username?: string }
export interface Invite {
  invite_link?: string; creator?: User; name?: string;
  creates_join_request?: boolean; is_revoked?: boolean;
}
export interface RequestEvent { chat: Chat; from: User; date: number; invite_link?: Invite; query_id?: string }
export interface Member { user: User; status: string; is_member?: boolean; can_invite_users?: boolean }
export interface MemberEvent {
  chat: Chat; from: User; date: number; old_chat_member: Member; new_chat_member: Member;
  invite_link?: Invite; via_join_request?: boolean; via_chat_folder_invite_link?: boolean;
}
export interface Message { chat: Chat; from?: User; date: number; text?: string }
export interface Update { update_id: number; chat_join_request?: RequestEvent; chat_member?: MemberEvent; message?: Message }
export type Source = 'main' | 'modal' | 'other' | 'unknown';

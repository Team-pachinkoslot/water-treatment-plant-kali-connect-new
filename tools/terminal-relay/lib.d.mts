// lib.mjs の型(ルートの typecheck とテスト用)
export declare const LIMITS: Readonly<{
  maxConnections: number; idleMs: number; maxSessionMs: number; maxInputBytes: number; maxFrameBytes: number;
  minCols: number; maxCols: number; minRows: number; maxRows: number;
}>;
export declare const DEFAULTS: Readonly<{ sshPort: number; sshUser: string; relayPort: number; allowedOrigin: string; userPrefix: string; maxSessions: number }>;
export type RelayAuthMode = "none" | "token";
export declare const AUTH_MODES: readonly RelayAuthMode[];
export declare const AUTH_TIMEOUT_MS: number;
export declare const RELAY_TOKEN_PURPOSE: string;
export declare const USER_ID_PATTERN: RegExp;
export declare const TOKEN_SECRET_MIN_BYTES: number;
export interface RelayAuthConfig {
  readonly mode: RelayAuthMode;
  readonly maxSessions: number;
  readonly allowedUsers: readonly string[];
  readonly userPrefix: string;
  readonly tokenSecret?: Buffer;
}
export interface RelayConfig {
  readonly ssh: { readonly host: string; readonly port: number; readonly username: string; readonly privateKey: Buffer; readonly keyPath: string };
  readonly relay: { readonly host: "127.0.0.1"; readonly port: number; readonly allowedOrigins: readonly string[] };
  readonly auth?: RelayAuthConfig;
  readonly knownHostsPath: string;
}
export type LoadConfigResult = { ok: true; config: RelayConfig } | { ok: false; errors: string[] };
export declare function parseAllowedOrigins(value: string | undefined, errors?: string[]): string[];
export declare function loadConfig(env: Record<string, string | undefined>, deps: { readFile: (path: string) => Buffer; defaultKnownHostsPath: string }): LoadConfigResult;
export declare function isOriginAllowed(origin: unknown, allowedOrigins: readonly string[]): boolean;
export declare function parseAllowedUsers(value: string | undefined, errors?: string[]): string[];
export declare function labUsername(prefix: string, userId: string): string | null;
export type RelayTokenResult = { ok: true; userId: string; jti: string; exp: number } | { ok: false; reason: string };
export declare function verifyRelayToken(secret: unknown, token: unknown, now?: number): RelayTokenResult;
export declare class UsedTokenStore {
  constructor(max?: number);
  readonly size: number;
  tryUse(jti: string, expiresAt: number, now?: number): boolean;
}
export declare class AuthBackoff {
  constructor(options?: { windowMs?: number; baseMs?: number; maxMs?: number; limit?: number; max?: number });
  penalty(key: string, now?: number): number;
  fail(key: string, now?: number): number;
  blocked(key: string, now?: number): boolean;
  reset(key: string): void;
}
export type ClientMessage = { type: "input"; data: string } | { type: "resize"; cols: number; rows: number } | { type: "auth"; token: string };
export declare function parseClientMessage(raw: unknown, isBinary?: boolean): { ok: true; message: ClientMessage } | { ok: false; reason: string };
export declare function outputMessage(data: string): string;
export declare function statusMessage(state: "online" | "offline" | "error", message?: string): string;
export declare class ConnectionLimiter {
  constructor(max?: number);
  readonly max: number;
  readonly active: number;
  tryAcquire(): boolean;
  release(): void;
}
export declare class SessionTimers {
  constructor(options: { idleMs?: number; maxMs?: number; onExpire: (reason: "idle" | "max") => void; timers?: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout } });
  touch(): void;
  stop(): void;
}
export declare function hostKeyFingerprint(key: Buffer): string;
export declare function verifyHostKey(store: { read(): Record<string, string>; write(value: Record<string, string>): void }, hostId: string, fingerprint: string): "recorded" | "trusted" | "mismatch";
export declare function describeSshError(error: unknown, target: { host: string; port: number; username: string }): string;

// users.mjs の型(typecheck とテスト用)
export interface LabUser { readonly id: string; readonly name: string; readonly passwordHash: string }
export interface ScryptOptions { cost?: number; blockSize?: number; parallelization?: number; keyLength?: number; saltBytes?: number }
export declare const USER_ID_PATTERN: RegExp;
export declare const MAX_USERS: number;
export declare const PASSWORD_MIN_LENGTH: number;
export declare const SCRYPT_DEFAULTS: Readonly<{ cost: number; blockSize: number; parallelization: number; keyLength: number; saltBytes: number }>;
export declare function hashPassword(password: string, options?: ScryptOptions): string;
export type ParsedPasswordHash =
  | { ok: true; cost: number; blockSize: number; parallelization: number; salt: Buffer; key: Buffer }
  | { ok: false; reason: string };
export declare function parsePasswordHash(value: unknown): ParsedPasswordHash;
export declare function verifyPassword(passwordHash: unknown, password: unknown): boolean;
export declare function dummyPasswordHash(options?: ScryptOptions): string;
export declare function parseLabUsers(raw: unknown): { ok: true; users: LabUser[] } | { ok: false; errors: string[] };

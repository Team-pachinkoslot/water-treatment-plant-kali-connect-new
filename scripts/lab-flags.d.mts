// lab-flags.mjs の型(typecheck とテスト用)
export declare const PLACEHOLDER: string;
export declare const USER_FILES: readonly { to: string; from: string; stage?: string }[];
export declare const NO_LISTING_DIRS: readonly string[];
export declare function stage5Answer(log: string): { ip: string; time: string };
export declare function buildUserFiles(options: { secret: string | Buffer; userId: string; read: (path: string) => string }): Record<string, string>;
export declare function resolveUserIds(options: { argument: string | undefined; env: Record<string, string | undefined> }): string[];

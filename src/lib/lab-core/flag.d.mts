// flag.mjs の型(typecheck とテスト用)
export declare const FLAG_HEX_LENGTH: number;
export declare const FLAG_PATTERN: RegExp;
export declare const FLAG_MAX_LENGTH: number;
export declare const SECRET_MIN_BYTES: number;
export declare function secretBytes(secret: string | Buffer, name?: string): Buffer;
export declare function labFlag(secret: string | Buffer, userId: string, stageId: string): string;
export declare function flagMatches(expected: string, submitted: unknown): boolean;

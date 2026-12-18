export interface HeaderPair {
  key: string;
  value: string;
}

export interface HeaderRule {
  source: string;
  headers: HeaderPair[];
}

export interface CspOptions {
  enforce: boolean;
  reportUri?: string;
}

export declare const SENSITIVE_SOURCES: readonly string[];

export declare function contentSecurityPolicy(options: { nonce: string; reportUri?: string }): string;

export declare function cspHeaderFor(options: { nonce: string } & CspOptions): HeaderPair;

export declare function baseHeaders(options: { production: boolean }): HeaderPair[];

export declare function sensitiveHeaders(): HeaderPair[];

export declare function headerRules(env?: Record<string, string | undefined>): HeaderRule[];

export declare function cspOptionsFrom(env?: Record<string, string | undefined>): CspOptions;

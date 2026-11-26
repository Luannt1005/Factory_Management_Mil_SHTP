/**
 * Server settings from the environment (.env.local). Connection details and secrets are never
 * written in the code: a missing value is reported by name (never by value) in the server log.
 */

/** First non-empty value among the names, or '' (logged once) */
export function readEnv(names: string[], label: string): string {
    for (const name of names) {
        const value = process.env[name];
        if (value && value.trim() !== '') return value;
    }
    console.error(`[${label}] Missing setting: set ${names.join(' or ')} in .env.local`);
    return '';
}

/** Port number from the environment, or the default */
export function readPort(names: string[], fallback: number): number {
    for (const name of names) {
        const port = parseInt(process.env[name] || '', 10);
        if (Number.isFinite(port) && port > 0) return port;
    }
    return fallback;
}

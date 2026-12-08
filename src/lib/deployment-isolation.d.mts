export const WMS_PRODUCTION_REF: string
export const WMS_STAGING_REF: string
export function isOnpremDatabase(url: URL, onpremSystem: string | undefined, environment: string | undefined): boolean
export function onpremOrigin(rawUrl: string | undefined, env?: Record<string, string | undefined>): string | null
export function assertDeploymentIsolation(system: string | undefined, supabaseUrl: string | undefined, environment: string | undefined, onpremSystem?: string): void
export function wmsRouteAllowed(path: string, method: string): boolean

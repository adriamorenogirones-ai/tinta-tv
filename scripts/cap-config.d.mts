export const ENV_NAME: string;
export type WebUrlResult = { ok: true; origin: string; startPath: string; url: string } | { ok: false; error: string };
export function validateWebUrl(raw: unknown): WebUrlResult;
export function buildConfigs(
  template: Record<string, unknown>,
  validated: WebUrlResult | null,
): { config: Record<string, any>; local: Record<string, any> };
export function run(io: {
  env?: Record<string, string | undefined>;
  root?: string;
  log?: (m: string) => void;
  error?: (m: string) => void;
}): number;

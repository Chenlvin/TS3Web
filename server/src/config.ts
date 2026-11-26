import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export interface GatewayConfig {
  port: number;
  host: string;
  maxSessions: number;
  publicDir: string;
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export const config: GatewayConfig = {
  port: envNumber("PORT", 3050),
  host: process.env.HOST ?? "127.0.0.1",
  maxSessions: envNumber("MAX_SESSIONS", 20),
  publicDir: process.env.PUBLIC_DIR
    ? resolve(process.cwd(), process.env.PUBLIC_DIR)
    : resolve(here, "../../web/dist"),
};


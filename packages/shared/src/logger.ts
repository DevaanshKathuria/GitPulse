import pino, { type Logger } from "pino";

export type { Logger };

export const createLogger = (name: string): Logger => {
  return pino({
    name,
    level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "production" ? "info" : "debug")
  });
};

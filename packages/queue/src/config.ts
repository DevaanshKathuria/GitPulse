import type { JobsOptions } from "bullmq";

export { getRedisConnection, isRedisAvailable } from "@gitpulse/shared";

export const defaultJobOptions: JobsOptions = {
  attempts: 3,
  backoff: {
    type: "exponential",
    delay: 2000
  },
  removeOnComplete: 100,
  removeOnFail: 500
};

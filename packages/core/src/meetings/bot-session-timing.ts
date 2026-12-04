import { Duration } from "effect";

export const botSessionTiming = {
  heartbeatEvery: Duration.seconds(10),
  lostAfterSilence: Duration.seconds(45),
  wakeEvery: Duration.seconds(15),
  readyWithin: Duration.minutes(2),
  restartBudget: { restarts: 3, within: Duration.minutes(15) },
  killAfterStop: Duration.seconds(60),
  transcriptionTimeout: Duration.hours(2),
  chunkLength: Duration.seconds(30),
} as const;

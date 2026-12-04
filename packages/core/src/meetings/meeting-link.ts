import { DateTime, Duration } from "effect";

export const AD_HOC_REUSE_WINDOW = Duration.minutes(60);

export const adHocReuseSince = (now: DateTime.Utc): DateTime.Utc =>
  DateTime.subtractDuration(now, AD_HOC_REUSE_WINDOW);

import * as Cloudflare from "@alchemy.run/cloudflare";

export const RecordingsBucket = Cloudflare.R2.Bucket("Recordings");

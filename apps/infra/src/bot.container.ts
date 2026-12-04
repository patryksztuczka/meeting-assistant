import * as Cloudflare from "@alchemy.run/cloudflare";

export class BotContainer extends Cloudflare.Container<BotContainer>()("BotContainer", {
  schedulingPolicy: "durable_object",
  context: `${import.meta.dirname}/../../bot`,
}) {}

import { cn } from "@meeting-assistant/ui/lib/utils";

export const Wordmark = ({ className }: { readonly className?: string }) => (
  <span className={cn("font-display leading-none", className)}>
    meeting-assistant
    <span className="text-brand">.</span>
  </span>
);

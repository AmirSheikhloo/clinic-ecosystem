import { IconTooltip } from "@/components/ui/IconTooltip";

type Props = {
  channel?: string | null;
  className?: string;
};

export function BookingChannelIndicator({ channel, className = "" }: Props) {
  if (channel !== "ONLINE_WEB" && channel !== "ONLINE_BOT") return null;
  const web = channel === "ONLINE_WEB";
  return (
    <IconTooltip
      className={`ds-channel-chip ${className}`.trim()}
      icon={web ? "globe" : "bot"}
      description={web ? "نوبت از طریق سایت گرفته شده است." : "نوبت از طریق ربات گرفته شده است."}
      aria-label={web ? "رزرو از طریق سایت" : "رزرو از طریق ربات"}
      data-testid={web ? "channel-web" : "channel-bot"}
      data-channel={channel}
      tooltipTestId="booking-channel-tooltip"
      tone="info"
    />
  );
}

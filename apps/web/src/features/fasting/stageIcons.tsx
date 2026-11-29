import { BatteryMedium, Flame, RefreshCw, ShieldAlert, Sparkles, TrendingDown, Utensils, Zap, type LucideIcon } from "lucide-react";

/** One icon per fasting stage, used on the timer ring, the current-stage card and the timeline. */
export const STAGE_ICONS: Record<string, LucideIcon> = {
  fed: Utensils,
  post_absorptive: TrendingDown,
  glycogen: BatteryMedium,
  metabolic_switch: RefreshCw,
  fat_burning: Flame,
  ketosis: Zap,
  autophagy: Sparkles,
  extended: ShieldAlert,
};

export const stageIcon = (key: string): LucideIcon => STAGE_ICONS[key] ?? Flame;

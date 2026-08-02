import type { Resource } from '@shared/types';
import { PLAYER_COLORS } from '@shared/config';

/** Resource swatches mirror the terrain that produces them. */
export const RESOURCE_COLOR: Record<Resource, string> = {
  lumber: 'var(--t-lumber)',
  brick: 'var(--t-brick)',
  wool: 'var(--t-wool)',
  grain: 'var(--t-grain)',
  ore: 'var(--t-ore)',
};

/** Short labels for the tight resource cards, where "Lumber" will not fit. */
export const RESOURCE_SHORT: Record<Resource, string> = {
  lumber: 'Wood',
  brick: 'Brick',
  wool: 'Wool',
  grain: 'Grain',
  ore: 'Ore',
};

export function seatColor(colorIndex: number): string {
  return PLAYER_COLORS[colorIndex % PLAYER_COLORS.length].hex;
}

export function seatName(colorIndex: number): string {
  return PLAYER_COLORS[colorIndex % PLAYER_COLORS.length].name;
}

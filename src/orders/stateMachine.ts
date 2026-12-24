import type { Role } from "../auth/tokens.js";
import { AppError, forbidden } from "../common/error.js";

export const STATUSES = ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED", "CANCELLED"] as const;
export type Status = (typeof STATUSES)[number];

// from -> to -> roles allowed to make that move
const TRANSITIONS: Record<Status, Partial<Record<Status, Role[]>>> = {
  PLACED: { ACCEPTED: ["restaurant", "admin"], CANCELLED: ["customer", "restaurant", "admin"] },
  ACCEPTED: { READY: ["restaurant", "admin"], CANCELLED: ["restaurant", "admin"] },
  READY: { PICKED_UP: ["rider", "admin"], CANCELLED: ["admin"] },
  PICKED_UP: { DELIVERED: ["rider", "admin"] },
  DELIVERED: {},
  CANCELLED: {},
};

export function assertTransition(from: Status, to: Status, role: Role) {
  const roles = TRANSITIONS[from][to];
  if (!roles) throw new AppError(409, "ILLEGAL_TRANSITION", `Cannot go from ${from} to ${to}`);
  if (!roles.includes(role)) throw forbidden(`A ${role} cannot move an order from ${from} to ${to}`);
}

export const isFinal = (status: Status) => status === "DELIVERED" || status === "CANCELLED";

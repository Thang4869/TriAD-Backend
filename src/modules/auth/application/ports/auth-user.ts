import { Role } from "@shared/types/roles";

export interface AuthUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  password: string | null;
  role: Role;
  isVerified: boolean;
  isSuspended?: boolean;
  deletedAt?: Date | null;
  tokenVersion?: number;
  is2FAEnabled: boolean;
  totpSecret: string | null;
  phone: string | null;
  createdAt: Date;
  updatedAt: Date;
}

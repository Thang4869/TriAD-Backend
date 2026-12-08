import { Role } from "@shared/types/roles";

export interface AuthSessionUser {
  id: string;
  email: string;
  role: Role;
  isVerified: boolean;
  isSuspended?: boolean;
  deletedAt?: Date | null;
  tokenVersion?: number;
}

export interface AuthSessionUserPort {
  findById(id: string): Promise<AuthSessionUser | null>;
}
